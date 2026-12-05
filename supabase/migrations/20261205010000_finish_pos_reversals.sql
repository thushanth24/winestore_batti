ALTER TABLE public.credit_ledger_entries DROP CONSTRAINT IF EXISTS credit_ledger_entries_payment_breakdown_check;
ALTER TABLE public.credit_ledger_entries ADD CONSTRAINT credit_ledger_entries_payment_breakdown_check CHECK (
  (entry_type IN ('sale', 'adjustment') AND payment_breakdown IS NULL)
  OR (entry_type = 'payment' AND payment_breakdown IS NOT NULL AND jsonb_typeof(payment_breakdown) = 'array')
);

CREATE OR REPLACE FUNCTION public.reverse_completed_transaction(
  p_original_transaction_id uuid, p_reason text,
  p_correction_type text DEFAULT 'reversal', p_replacement_transaction_id uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_actor public.profiles%ROWTYPE; v_original public.sale_transactions%ROWTYPE;
  v_reversal uuid; v_credit numeric(12,2); v_customer public.credit_customers%ROWTYPE;
  v_session uuid; v_day date; v_credit_posted_at timestamptz;
BEGIN
  SELECT * INTO v_actor FROM public.profiles WHERE id=auth.uid();
  IF NOT FOUND OR NOT v_actor.is_active OR v_actor.role NOT IN ('manager','admin','super_admin') THEN
    RAISE EXCEPTION 'Manager or Administrator access required' USING ERRCODE='42501';
  END IF;
  IF p_correction_type IS NULL OR p_correction_type NOT IN ('reversal','correction')
     OR length(btrim(coalesce(p_reason,'')))<3
     OR (p_correction_type = 'correction') <> (p_replacement_transaction_id IS NOT NULL) THEN
    RAISE EXCEPTION 'A correction type and reason are required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  v_day := public.resolve_open_business_date((now() AT TIME ZONE 'Asia/Colombo')::date);
  -- Lock both bills in the same order before checking correction eligibility.
  PERFORM id FROM public.sale_transactions WHERE id IN (p_original_transaction_id, p_replacement_transaction_id)
    ORDER BY id FOR UPDATE;
  SELECT * INTO v_original FROM public.sale_transactions
    WHERE id=p_original_transaction_id FOR UPDATE;
  IF NOT FOUND OR v_original.status<>'completed' OR v_original.kind IN ('reversal','damage')
     OR v_original.correction_state<>'none' THEN RAISE EXCEPTION 'Transaction is not reversible'; END IF;
  IF p_replacement_transaction_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.sale_transactions WHERE id=p_replacement_transaction_id
      AND status='completed' AND correction_state='none' AND id<>p_original_transaction_id
  ) THEN RAISE EXCEPTION 'Replacement transaction must be completed'; END IF;

  -- Cash effects must be recorded in an open drawer, where they can be counted.
  IF EXISTS (SELECT 1 FROM public.sale_transaction_payments WHERE transaction_id=v_original.id AND method='cash' AND amount<>0) THEN
    SELECT id INTO v_session FROM public.cashier_sessions WHERE id=v_original.cashier_session_id
      AND status='active' FOR UPDATE;
    IF v_session IS NULL THEN RAISE EXCEPTION 'Cash reversals require the original drawer to be open'; END IF;
  END IF;

  -- Use the same product lock order as checkout before checking stock again.
  PERFORM id FROM public.products WHERE id IN (
    SELECT product_id FROM public.sale_transaction_items WHERE transaction_id=v_original.id
  ) ORDER BY id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.products p JOIN (
      SELECT product_id,sum(CASE WHEN line_type='sale' THEN quantity ELSE -quantity END)::integer delta
      FROM public.sale_transaction_items WHERE transaction_id=v_original.id GROUP BY product_id
    ) x ON x.product_id=p.id WHERE p.current_stock+x.delta<0) THEN
    RAISE EXCEPTION 'Reversal would make stock negative';
  END IF;

  SELECT coalesce(sum(amount),0) INTO v_credit FROM public.sale_transaction_payments
    WHERE transaction_id=v_original.id AND method='credit';
  IF v_credit>0 THEN
    SELECT * INTO v_customer FROM public.credit_customers WHERE id=v_original.credit_customer_id FOR UPDATE;
    SELECT max(created_at) INTO v_credit_posted_at FROM public.credit_ledger_entries
      WHERE sale_transaction_id=v_original.id AND entry_type='sale';
    IF v_customer.id IS NULL OR v_credit_posted_at IS NULL OR v_customer.outstanding_balance<v_credit
       OR EXISTS (SELECT 1 FROM public.credit_ledger_entries WHERE customer_id=v_customer.id
         AND entry_type='payment' AND created_at>=v_credit_posted_at) THEN
      RAISE EXCEPTION 'This credit sale requires repayment reconciliation before reversal';
    END IF;
  END IF;

  INSERT INTO public.sale_transactions(cashier_id,kind,status,total,gross_total,return_total,bottle_credit,
    discount_amount,sale_date,confirmed_by,confirmed_at,client_operation_id,terminal_id,cashier_session_id,
    payment_method,correction_state,credit_customer_id)
  VALUES(v_original.cashier_id,'reversal','completed',-v_original.total,coalesce(v_original.return_total,0),
    coalesce(v_original.gross_total,0),0,0,
    v_day,auth.uid(),now(),gen_random_uuid(),
    v_original.terminal_id,v_session,v_original.payment_method,'replacement',v_original.credit_customer_id) RETURNING id INTO v_reversal;

  INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type)
    SELECT v_reversal,product_id,quantity,unit_price,CASE WHEN line_type='sale' THEN 'return' ELSE 'sale' END
    FROM public.sale_transaction_items
    WHERE transaction_id=v_original.id;
  INSERT INTO public.sale_transaction_payments(transaction_id,method,amount)
    SELECT v_reversal,method,-amount FROM public.sale_transaction_payments WHERE transaction_id=v_original.id;
  INSERT INTO public.sales(product_id,quantity,revenue,sale_date)
    SELECT product_id,-CASE WHEN line_type='sale' THEN quantity ELSE -quantity END,
      -CASE WHEN line_type='sale' THEN quantity*unit_price ELSE -(quantity*unit_price) END,
      v_day
    FROM public.sale_transaction_items WHERE transaction_id=v_original.id;
  PERFORM set_config('app.inventory_reason', 'Sale reversal', true);
  PERFORM set_config('app.inventory_reference', v_original.id::text, true);
  UPDATE public.products p SET current_stock=p.current_stock+x.delta,updated_at=now()
    FROM (SELECT product_id,sum(CASE WHEN line_type='sale' THEN quantity ELSE -quantity END)::integer delta
      FROM public.sale_transaction_items WHERE transaction_id=v_original.id GROUP BY product_id) x
    WHERE p.id=x.product_id;

  INSERT INTO public.bottles(type,unit,price,quantity,date,user_id,operation_type)
    SELECT type,unit,unit_price,quantity,v_day,auth.uid(),'clear'
    FROM public.sale_transaction_bottles WHERE transaction_id=v_original.id;

  IF v_credit>0 THEN
    UPDATE public.credit_customers SET outstanding_balance=outstanding_balance-v_credit,updated_at=now()
      WHERE id=v_customer.id;
    INSERT INTO public.credit_ledger_entries(customer_id,entry_type,amount,balance_after,sale_transaction_id,note,recorded_by)
    VALUES(v_customer.id,'adjustment',v_credit,v_customer.outstanding_balance-v_credit,v_reversal,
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

