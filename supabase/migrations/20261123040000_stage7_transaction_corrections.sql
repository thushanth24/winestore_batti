-- Stage 7: originals are never edited or deleted. A linked negative transaction
-- reverses stock, financial, payment, credit and legacy reporting effects.
ALTER TABLE public.sale_transactions DROP CONSTRAINT IF EXISTS sale_transactions_kind_check;
ALTER TABLE public.sale_transactions ADD CONSTRAINT sale_transactions_kind_check
  CHECK (kind IN ('sale','return','bottle_purchase','exchange','damage','reversal'));
ALTER TABLE public.sale_transactions ADD COLUMN correction_state text NOT NULL DEFAULT 'none'
  CHECK (correction_state IN ('none','reversed','replacement'));

ALTER TABLE public.credit_ledger_entries DROP CONSTRAINT IF EXISTS credit_ledger_entries_entry_type_check;
ALTER TABLE public.credit_ledger_entries ADD CONSTRAINT credit_ledger_entries_entry_type_check
  CHECK (entry_type IN ('sale','payment','adjustment'));
ALTER TABLE public.credit_ledger_entries DROP CONSTRAINT IF EXISTS credit_ledger_entries_check;
ALTER TABLE public.credit_ledger_entries ADD CONSTRAINT credit_ledger_entries_check CHECK (
  (entry_type='sale' AND sale_transaction_id IS NOT NULL AND payment_method IS NULL)
  OR (entry_type='payment' AND sale_transaction_id IS NULL AND payment_method IS NOT NULL)
  OR (entry_type='adjustment' AND sale_transaction_id IS NOT NULL AND payment_method IS NULL)
);

CREATE TABLE public.transaction_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  original_transaction_id uuid NOT NULL UNIQUE REFERENCES public.sale_transactions(id),
  reversal_transaction_id uuid NOT NULL UNIQUE REFERENCES public.sale_transactions(id),
  replacement_transaction_id uuid REFERENCES public.sale_transactions(id),
  correction_type text NOT NULL CHECK (correction_type IN ('reversal','correction')),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 3),
  performed_by uuid NOT NULL REFERENCES public.profiles(id),
  performed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.transaction_corrections ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Managers read corrections" ON public.transaction_corrections FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.is_active
    AND p.role IN ('manager','admin','super_admin')));
REVOKE INSERT,UPDATE,DELETE ON public.transaction_corrections FROM authenticated;
GRANT SELECT ON public.transaction_corrections TO authenticated;

CREATE OR REPLACE FUNCTION public.reverse_completed_transaction(
  p_original_transaction_id uuid, p_reason text,
  p_correction_type text DEFAULT 'reversal', p_replacement_transaction_id uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_actor public.profiles%ROWTYPE; v_original public.sale_transactions%ROWTYPE;
  v_reversal uuid; v_credit numeric(12,2); v_customer public.credit_customers%ROWTYPE;
BEGIN
  SELECT * INTO v_actor FROM public.profiles WHERE id=auth.uid();
  IF NOT FOUND OR NOT v_actor.is_active OR v_actor.role NOT IN ('manager','admin','super_admin') THEN
    RAISE EXCEPTION 'Manager or Administrator access required' USING ERRCODE='42501';
  END IF;
  IF p_correction_type NOT IN ('reversal','correction') OR length(btrim(coalesce(p_reason,'')))<3 THEN
    RAISE EXCEPTION 'A correction type and reason are required';
  END IF;
  SELECT * INTO v_original FROM public.sale_transactions
    WHERE id=p_original_transaction_id FOR UPDATE;
  IF NOT FOUND OR v_original.status<>'completed' OR v_original.kind IN ('reversal','damage')
     OR v_original.correction_state<>'none' THEN RAISE EXCEPTION 'Transaction is not reversible'; END IF;
  IF p_replacement_transaction_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.sale_transactions WHERE id=p_replacement_transaction_id
      AND status='completed' AND correction_state='none' AND id<>p_original_transaction_id
  ) THEN RAISE EXCEPTION 'Replacement transaction must be completed'; END IF;

  -- A reversed return removes stock. Refuse if later sales consumed it.
  IF EXISTS (SELECT 1 FROM public.products p JOIN (
      SELECT product_id,sum(CASE WHEN line_type='sale' THEN quantity ELSE -quantity END)::integer delta
      FROM public.sale_transaction_items WHERE transaction_id=v_original.id GROUP BY product_id
    ) x ON x.product_id=p.id WHERE p.current_stock+x.delta<0) THEN
    RAISE EXCEPTION 'Reversal would make stock negative';
  END IF;

  INSERT INTO public.sale_transactions(cashier_id,kind,status,total,gross_total,return_total,bottle_credit,
    discount_amount,sale_date,confirmed_by,confirmed_at,client_operation_id,terminal_id,cashier_session_id,
    payment_method,correction_state)
  VALUES(v_original.cashier_id,'reversal','completed',-v_original.total,0,
    0,0,0,
    (now() AT TIME ZONE 'Asia/Colombo')::date,auth.uid(),now(),gen_random_uuid(),
    v_original.terminal_id,NULL,v_original.payment_method,'replacement') RETURNING id INTO v_reversal;

  INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type)
    SELECT v_reversal,product_id,quantity,unit_price,line_type FROM public.sale_transaction_items
    WHERE transaction_id=v_original.id;
  INSERT INTO public.sale_transaction_payments(transaction_id,method,amount)
    SELECT v_reversal,method,-amount FROM public.sale_transaction_payments WHERE transaction_id=v_original.id;
  INSERT INTO public.sales(product_id,quantity,revenue,sale_date)
    SELECT product_id,-CASE WHEN line_type='sale' THEN quantity ELSE -quantity END,
      -CASE WHEN line_type='sale' THEN quantity*unit_price ELSE -(quantity*unit_price) END,
      (now() AT TIME ZONE 'Asia/Colombo')::date
    FROM public.sale_transaction_items WHERE transaction_id=v_original.id;
  UPDATE public.products p SET current_stock=p.current_stock+x.delta,updated_at=now()
    FROM (SELECT product_id,sum(CASE WHEN line_type='sale' THEN quantity ELSE -quantity END)::integer delta
      FROM public.sale_transaction_items WHERE transaction_id=v_original.id GROUP BY product_id) x
    WHERE p.id=x.product_id;

  INSERT INTO public.bottles(type,unit,price,quantity,date,user_id,operation_type)
    SELECT type,unit,unit_price,quantity,(now() AT TIME ZONE 'Asia/Colombo')::date,auth.uid(),'remove'
    FROM public.sale_transaction_bottles WHERE transaction_id=v_original.id;

  SELECT coalesce(sum(amount),0) INTO v_credit FROM public.sale_transaction_payments
    WHERE transaction_id=v_original.id AND method='credit';
  IF v_credit>0 AND v_original.credit_customer_id IS NOT NULL THEN
    SELECT * INTO v_customer FROM public.credit_customers WHERE id=v_original.credit_customer_id FOR UPDATE;
    UPDATE public.credit_customers SET outstanding_balance=greatest(0,outstanding_balance-v_credit),updated_at=now()
      WHERE id=v_customer.id;
    INSERT INTO public.credit_ledger_entries(customer_id,entry_type,amount,balance_after,sale_transaction_id,note,recorded_by)
    VALUES(v_customer.id,'adjustment',v_credit,greatest(0,v_customer.outstanding_balance-v_credit),v_reversal,
      'Reversal of transaction '||v_original.id::text,auth.uid());
  END IF;

  UPDATE public.sale_transactions SET correction_state='reversed' WHERE id=v_original.id;
  IF p_replacement_transaction_id IS NOT NULL THEN
    UPDATE public.sale_transactions SET correction_state='replacement' WHERE id=p_replacement_transaction_id;
  END IF;
  INSERT INTO public.transaction_corrections(original_transaction_id,reversal_transaction_id,
    replacement_transaction_id,correction_type,reason,performed_by)
  VALUES(v_original.id,v_reversal,p_replacement_transaction_id,p_correction_type,btrim(p_reason),auth.uid());
  RETURN v_reversal;
END;
$$;
REVOKE ALL ON FUNCTION public.reverse_completed_transaction(uuid,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reverse_completed_transaction(uuid,text,text,uuid) TO authenticated;

-- Legacy restoration changed stock without a transaction reversal. Retire the
-- callable path; historical restoration rows remain untouched.
DO $$ BEGIN
  IF to_regprocedure('public.handle_sales_restoration(uuid,uuid,integer,uuid)') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.handle_sales_restoration(uuid,uuid,integer,uuid) FROM authenticated;
  END IF;
END $$;

