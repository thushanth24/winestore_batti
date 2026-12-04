-- Correct defects found during the pre-staging integration review. This stays
-- additive so an environment that already received stages 2-10 can be repaired
-- without editing its migration history.

-- Adjustment entries are append-only financial corrections and intentionally
-- carry neither a payment method nor a payment breakdown.
ALTER TABLE public.credit_ledger_entries
  DROP CONSTRAINT IF EXISTS credit_ledger_entries_payment_breakdown_check;
ALTER TABLE public.credit_ledger_entries
  ADD CONSTRAINT credit_ledger_entries_payment_breakdown_check CHECK (
    (entry_type IN ('sale', 'adjustment') AND payment_breakdown IS NULL)
    OR
    (entry_type = 'payment' AND payment_breakdown IS NOT NULL
      AND jsonb_typeof(payment_breakdown) = 'array')
  );

-- A correction must name a replacement; a plain reversal must not. A completed
-- replacement transaction can participate in only one correction chain.
ALTER TABLE public.transaction_corrections
  ADD CONSTRAINT transaction_corrections_replacement_shape_check CHECK (
    (correction_type = 'reversal' AND replacement_transaction_id IS NULL)
    OR
    (correction_type = 'correction' AND replacement_transaction_id IS NOT NULL)
  );
CREATE UNIQUE INDEX transaction_corrections_replacement_unique
  ON public.transaction_corrections(replacement_transaction_id)
  WHERE replacement_transaction_id IS NOT NULL;

-- Do not raise after writing the rate-limit event: an exception would roll the
-- audit row back. Return a non-secret outcome to the service Edge Function.
DROP FUNCTION public.resolve_cashier_pin_secure(text,text,uuid);
CREATE FUNCTION public.resolve_cashier_pin_secure(
  p_pin text, p_client_key text, p_terminal_id uuid
) RETURNS TABLE(user_id uuid, email text, outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, auth, extensions AS $$
DECLARE v_match uuid; v_email text; v_recent integer;
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;
  IF p_client_key IS NULL OR length(p_client_key) < 16 OR p_terminal_id IS NULL THEN
    RAISE EXCEPTION 'Invalid authentication context';
  END IF;

  SELECT count(*) INTO v_recent FROM public.authentication_audit
  WHERE client_key = p_client_key AND occurred_at >= now() - interval '1 minute';
  IF v_recent >= 20 THEN
    INSERT INTO public.authentication_audit(event_type, client_key, terminal_id, reason)
    VALUES ('pin_rate_limited', p_client_key, p_terminal_id, 'request_rate_limit');
    RETURN QUERY SELECT NULL::uuid, NULL::text, 'rate_limited'::text;
    RETURN;
  END IF;

  IF p_pin IS NULL OR p_pin !~ '^[0-9]{6}$' THEN
    INSERT INTO public.authentication_audit(event_type, client_key, terminal_id, reason)
    VALUES ('pin_failure', p_client_key, p_terminal_id, 'invalid_format');
    RETURN QUERY SELECT NULL::uuid, NULL::text, 'invalid'::text;
    RETURN;
  END IF;

  SELECT c.user_id, u.email INTO v_match, v_email
  FROM public.cashier_pin_credentials c
  JOIN public.profiles p ON p.id = c.user_id
  JOIN auth.users u ON u.id = c.user_id
  WHERE p.role = 'staff' AND p.is_active AND p.pin_enabled
    AND c.pin_hash = extensions.crypt(p_pin, c.pin_hash)
  LIMIT 1;

  IF v_match IS NULL THEN
    INSERT INTO public.authentication_audit(event_type, client_key, terminal_id, reason)
    VALUES ('pin_failure', p_client_key, p_terminal_id, 'incorrect_or_inactive');
    RETURN QUERY SELECT NULL::uuid, NULL::text, 'invalid'::text;
    RETURN;
  END IF;

  INSERT INTO public.authentication_audit(user_id, event_type, client_key, terminal_id)
  VALUES (v_match, 'pin_success', p_client_key, p_terminal_id);
  RETURN QUERY SELECT v_match, v_email, 'success'::text;
END;
$$;
REVOKE ALL ON FUNCTION public.resolve_cashier_pin_secure(text,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_cashier_pin_secure(text,text,uuid) TO service_role;

-- Store one coherent credit-payment ledger entry with a validated breakdown.
-- This satisfies the existing ledger contract and prevents duplicate methods.
CREATE OR REPLACE FUNCTION public.cashier_record_credit_payment(
  p_session_id uuid,p_terminal_id uuid,p_customer_id uuid,p_payments jsonb,p_note text DEFAULT NULL
) RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  v_customer public.credit_customers%ROWTYPE;
  v_total numeric;
  v_running numeric;
  v_payment_count integer;
  v_method_count integer;
  v_cash_count integer;
  v_card_count integer;
  v_summary_method text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.cashier_sessions s JOIN public.profiles p ON p.id=s.cashier_id
    WHERE s.id=p_session_id AND s.cashier_id=auth.uid() AND s.terminal_id=p_terminal_id
      AND s.status='active' AND p.is_active) THEN
    RAISE EXCEPTION 'Active Cashier session required' USING ERRCODE='42501';
  END IF;
  IF p_payments IS NULL OR jsonb_typeof(p_payments)<>'array' OR jsonb_array_length(p_payments)=0 OR EXISTS(
    SELECT 1 FROM jsonb_array_elements(p_payments) x
    WHERE x->>'method' NOT IN ('cash','seylan','dfcc') OR (x->>'amount')::numeric<=0
  ) THEN RAISE EXCEPTION 'Valid payment breakdown required'; END IF;

  SELECT coalesce(sum((x->>'amount')::numeric),0),count(*),count(distinct x->>'method'),
    count(*) FILTER (WHERE x->>'method'='cash'),
    count(*) FILTER (WHERE x->>'method' IN ('seylan','dfcc'))
  INTO v_total,v_payment_count,v_method_count,v_cash_count,v_card_count
  FROM jsonb_array_elements(p_payments) x;
  IF v_payment_count>2 OR v_method_count<>v_payment_count OR
     (v_payment_count=2 AND (v_cash_count<>1 OR v_card_count<>1)) THEN
    RAISE EXCEPTION 'Use one method or cash plus one card';
  END IF;

  SELECT * INTO v_customer FROM public.credit_customers
    WHERE id=p_customer_id AND is_active FOR UPDATE;
  IF NOT FOUND OR v_total>v_customer.outstanding_balance THEN
    RAISE EXCEPTION 'Payment exceeds active customer balance';
  END IF;

  v_running:=v_customer.outstanding_balance-v_total;
  v_summary_method:=CASE WHEN v_payment_count=1 THEN p_payments->0->>'method' ELSE 'split' END;
  UPDATE public.credit_customers SET outstanding_balance=v_running,updated_at=now() WHERE id=p_customer_id;
  INSERT INTO public.credit_ledger_entries(customer_id,entry_type,amount,balance_after,payment_method,
    payment_breakdown,note,recorded_by)
  VALUES(p_customer_id,'payment',v_total,v_running,v_summary_method,p_payments,nullif(btrim(p_note),''),auth.uid());
  INSERT INTO public.operational_audit(event_type,actor_id,subject_type,subject_id,terminal_id,cashier_session_id,details)
  VALUES('credit_collection',auth.uid(),'credit_customer',p_customer_id::text,p_terminal_id,p_session_id,
    jsonb_build_object('amount',v_total,'payments',p_payments));
  RETURN v_running;
END;
$$;

-- Count the cash component of split credit collections in the drawer. Legacy
-- single-method rows remain supported as a fallback.
CREATE OR REPLACE FUNCTION public.cashier_session_expected_cash(p_session_id uuid)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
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
    + coalesce((SELECT sum(c.amount) FILTER (WHERE c.movement_type='cash_in')
      FROM public.cash_movements c WHERE c.session_id=s.id),0)
    - coalesce((SELECT sum(c.amount) FILTER (WHERE c.movement_type='cash_out')
      FROM public.cash_movements c WHERE c.session_id=s.id),0)
    + coalesce((SELECT sum(CASE
        WHEN l.payment_breakdown IS NOT NULL THEN coalesce((SELECT sum((part->>'amount')::numeric)
          FROM jsonb_array_elements(l.payment_breakdown) part WHERE part->>'method'='cash'),0)
        WHEN l.payment_method='cash' THEN l.amount ELSE 0 END)
      FROM public.credit_ledger_entries l
      WHERE l.entry_type='payment' AND l.recorded_by=s.cashier_id
        AND l.created_at>=s.opened_at AND l.created_at<=coalesce(s.closed_at,now())),0),2)
  INTO v_value FROM public.cashier_sessions s WHERE s.id=p_session_id;
  RETURN v_value;
END;
$$;

