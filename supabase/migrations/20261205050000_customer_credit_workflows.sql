ALTER TABLE public.credit_ledger_entries ADD COLUMN IF NOT EXISTS cashier_session_id uuid REFERENCES public.cashier_sessions(id);
CREATE INDEX credit_ledger_cashier_session_idx ON public.credit_ledger_entries(cashier_session_id) WHERE cashier_session_id IS NOT NULL;
CREATE INDEX credit_ledger_customer_history_idx ON public.credit_ledger_entries(customer_id, created_at DESC, id DESC);
CREATE INDEX sale_transaction_customer_history_idx
  ON public.sale_transactions(credit_customer_id, sale_date DESC, id DESC) WHERE credit_customer_id IS NOT NULL;

CREATE FUNCTION public.update_credit_customer(p_customer_id uuid, p_name text, p_phone text, p_credit_limit numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=auth.uid() AND is_active AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE='42501';
  END IF;
  IF coalesce(btrim(p_name),'') = '' OR (p_credit_limit IS NOT NULL AND
    (NOT (p_credit_limit BETWEEN 0 AND 9999999999.99) OR round(p_credit_limit,2) <> p_credit_limit)) THEN
    RAISE EXCEPTION 'Enter a customer name and valid credit limit';
  END IF;
  UPDATE public.credit_customers SET name=btrim(p_name), phone=nullif(btrim(p_phone),''),
    credit_limit=p_credit_limit, updated_at=now() WHERE id=p_customer_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer not found'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.update_credit_customer(uuid,text,text,numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_credit_customer(uuid,text,text,numeric) TO authenticated;

DROP FUNCTION IF EXISTS public.cashier_record_credit_payment(uuid,uuid,uuid,jsonb,text);
CREATE FUNCTION public.cashier_record_credit_payment(
  p_session_id uuid, p_terminal_id uuid, p_customer_id uuid, p_payments jsonb,
  p_request_id uuid, p_note text DEFAULT NULL
) RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_previous public.credit_ledger_entries%ROWTYPE;
  v_balance numeric;
  v_total numeric;
  v_count integer;
  v_cash_count integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=auth.uid() AND is_active AND role='staff') THEN
    RAISE EXCEPTION 'Active cashier required' USING ERRCODE='42501';
  END IF;
  IF p_request_id IS NULL OR jsonb_typeof(p_payments) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'A collection ID and payment details are required';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_payments) AS part(method text, amount numeric)
    WHERE method IS NULL OR method NOT IN ('cash','seylan','dfcc') OR amount IS NULL
      OR NOT (amount > 0 AND amount <= 9999999999.99) OR round(amount,2) <> amount) THEN
    RAISE EXCEPTION 'Enter a valid amount and payment method';
  END IF;
  SELECT sum(amount),count(*),count(*) FILTER (WHERE method='cash') INTO v_total,v_count,v_cash_count
    FROM jsonb_to_recordset(p_payments) AS part(method text, amount numeric);
  IF v_count NOT IN (1,2) OR (v_count=2 AND v_cash_count<>1) THEN
    RAISE EXCEPTION 'Choose one method or cash plus one card';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  SELECT * INTO v_previous FROM public.credit_ledger_entries WHERE id=p_request_id;
  IF FOUND THEN
    IF v_previous.recorded_by=auth.uid() AND v_previous.cashier_session_id=p_session_id
      AND v_previous.customer_id=p_customer_id AND v_previous.entry_type='payment'
      AND v_previous.payment_breakdown=p_payments AND v_previous.note IS NOT DISTINCT FROM nullif(btrim(p_note),'')
      AND EXISTS (SELECT 1 FROM public.cashier_sessions WHERE id=p_session_id AND terminal_id=p_terminal_id) THEN
      RETURN v_previous.balance_after;
    END IF;
    RAISE EXCEPTION 'This collection ID already belongs to another payment';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day',0));
  PERFORM id FROM public.cashier_sessions WHERE id=p_session_id AND cashier_id=auth.uid()
    AND terminal_id=p_terminal_id AND status='active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active cashier session required' USING ERRCODE='42501'; END IF;

  UPDATE public.credit_customers SET outstanding_balance=outstanding_balance-v_total,updated_at=now()
    WHERE id=p_customer_id AND is_active AND outstanding_balance>=v_total RETURNING outstanding_balance INTO v_balance;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment exceeds the active customer balance'; END IF;
  INSERT INTO public.credit_ledger_entries(id,customer_id,entry_type,amount,balance_after,payment_method,payment_breakdown,note,recorded_by,cashier_session_id)
  VALUES(p_request_id,p_customer_id,'payment',v_total,v_balance,CASE WHEN v_count=1 THEN p_payments->0->>'method' ELSE 'split' END,
    p_payments,nullif(btrim(p_note),''),auth.uid(),p_session_id);
  RETURN v_balance;
END;
$$;
REVOKE ALL ON FUNCTION public.cashier_record_credit_payment(uuid,uuid,uuid,jsonb,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cashier_record_credit_payment(uuid,uuid,uuid,jsonb,uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.cashier_session_expected_cash(p_session_id uuid)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_value numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.cashier_sessions s JOIN public.profiles p ON p.id=auth.uid()
    WHERE s.id=p_session_id AND p.is_active AND (s.cashier_id=auth.uid() OR p.role IN ('manager','admin','super_admin'))) THEN
    RAISE EXCEPTION 'Not authorized to view drawer expectation' USING ERRCODE='42501';
  END IF;
  SELECT round(s.opening_cash
    + coalesce((SELECT sum(p.amount) FROM public.sale_transaction_payments p
      JOIN public.sale_transactions t ON t.id=p.transaction_id
      WHERE t.cashier_session_id=s.id AND t.status='completed' AND p.method='cash'),0)
    + coalesce((SELECT sum(CASE c.movement_type WHEN 'cash_in' THEN c.amount ELSE -c.amount END)
      FROM public.cash_movements c WHERE c.session_id=s.id),0)
    + coalesce((SELECT sum(CASE
        WHEN l.payment_breakdown IS NOT NULL THEN coalesce((SELECT sum((part->>'amount')::numeric)
          FROM jsonb_array_elements(l.payment_breakdown) part WHERE part->>'method'='cash'),0)
        WHEN l.payment_method='cash' THEN l.amount ELSE 0 END)
      FROM public.credit_ledger_entries l WHERE l.entry_type='payment'
        AND (l.cashier_session_id=s.id OR (l.cashier_session_id IS NULL AND l.recorded_by=s.cashier_id
          AND l.created_at>=s.opened_at AND l.created_at<=coalesce(s.closed_at,now())
          -- A legacy payment can be assigned only if exactly one drawer was open.
          AND NOT EXISTS (SELECT 1 FROM public.cashier_sessions other
            WHERE other.cashier_id=s.cashier_id AND other.id<>s.id
              AND l.created_at>=other.opened_at AND l.created_at<=coalesce(other.closed_at,now()))))),0), 2)
  INTO v_value FROM public.cashier_sessions s WHERE s.id=p_session_id;
  RETURN v_value;
END;
$$;
NOTIFY pgrst, 'reload schema';
