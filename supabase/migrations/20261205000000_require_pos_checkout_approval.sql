CREATE TABLE public.pos_checkout_approvals (
  operation_id uuid PRIMARY KEY,
  cashier_id uuid NOT NULL REFERENCES public.profiles(id),
  approved_by uuid NOT NULL REFERENCES public.profiles(id),
  approved_at timestamptz NOT NULL DEFAULT now(),
  checkout jsonb NOT NULL
);
ALTER TABLE public.pos_checkout_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_checkout_approvals FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.approve_pos_checkout(p_checkout jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cashier uuid;
  v_id uuid := (p_checkout->>'p_client_operation_id')::uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager', 'admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;

  SELECT s.cashier_id INTO v_cashier FROM public.cashier_sessions s
  JOIN public.profiles p ON p.id = s.cashier_id
  WHERE s.id = (p_checkout->>'p_cashier_session_id')::uuid
    AND s.terminal_id = (p_checkout->>'p_terminal_id')::uuid
    AND s.status = 'active' AND p.is_active AND p.role = 'staff';
  IF v_cashier IS NULL OR v_id IS NULL THEN RAISE EXCEPTION 'An active cashier session and bill are required'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  -- Normalize the timestamp to the same representation used by checkout.
  p_checkout := jsonb_set(p_checkout, '{p_created_at}', to_jsonb((p_checkout->>'p_created_at')::timestamptz));
  INSERT INTO public.pos_checkout_approvals(operation_id, cashier_id, approved_by, checkout)
  VALUES (v_id, v_cashier, auth.uid(), p_checkout)
  ON CONFLICT (operation_id) DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM public.pos_checkout_approvals
    WHERE operation_id = v_id AND cashier_id = v_cashier AND checkout = p_checkout) THEN
    RAISE EXCEPTION 'An approval already exists for a different bill';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.approve_pos_checkout(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_pos_checkout(jsonb) TO authenticated;

ALTER FUNCTION public.pos_complete_operation(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)
  RENAME TO pos_complete_operation_internal;
REVOKE ALL ON FUNCTION public.pos_complete_operation_internal(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.pos_complete_operation(
  p_client_operation_id uuid, p_kind text,
  p_sale_items jsonb DEFAULT '[]', p_return_items jsonb DEFAULT '[]',
  p_bottles jsonb DEFAULT '[]', p_payments jsonb DEFAULT '[]',
  p_discount_amount numeric DEFAULT 0, p_cash_received numeric DEFAULT NULL,
  p_credit_customer_id uuid DEFAULT NULL, p_terminal_id uuid DEFAULT NULL,
  p_cashier_session_id uuid DEFAULT NULL, p_created_at timestamptz DEFAULT now()
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_existing public.sale_transactions%ROWTYPE;
  v_checkout jsonb;
  v_credit_payment boolean := coalesce(p_payments @> '[{"method":"credit"}]'::jsonb, false);
  v_bill_id uuid;
BEGIN
  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND OR NOT v_actor.is_active OR v_actor.role NOT IN ('staff', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Active POS account required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_operation_id::text, 0));
  SELECT * INTO v_existing FROM public.sale_transactions WHERE client_operation_id = p_client_operation_id;
  IF FOUND THEN
    IF v_existing.cashier_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Operation belongs to another cashier'; END IF;
    IF v_existing.status <> 'completed' THEN RAISE EXCEPTION 'This bill is already in the legacy transaction workflow'; END IF;
    RETURN v_existing.id;
  END IF;

  IF v_actor.role = 'staff' AND (
    p_kind IN ('return', 'exchange', 'bottle_purchase') OR p_return_items <> '[]'::jsonb
    OR p_bottles <> '[]'::jsonb OR p_discount_amount > 0 OR v_credit_payment
  ) THEN
    v_checkout := jsonb_build_object(
      'p_client_operation_id', p_client_operation_id, 'p_kind', p_kind,
      'p_sale_items', p_sale_items, 'p_return_items', p_return_items, 'p_bottles', p_bottles,
      'p_payments', p_payments, 'p_discount_amount', p_discount_amount, 'p_cash_received', p_cash_received,
      'p_credit_customer_id', p_credit_customer_id, 'p_terminal_id', p_terminal_id,
      'p_cashier_session_id', p_cashier_session_id, 'p_created_at', p_created_at
    );
    IF NOT EXISTS (SELECT 1 FROM public.pos_checkout_approvals WHERE operation_id = p_client_operation_id
      AND cashier_id = auth.uid() AND checkout = v_checkout) THEN
      RAISE EXCEPTION 'Manager approval required for this bill';
    END IF;
  END IF;

  IF p_credit_customer_id IS NOT NULL AND NOT v_credit_payment
    AND NOT EXISTS (SELECT 1 FROM public.credit_customers WHERE id = p_credit_customer_id AND is_active) THEN
    RAISE EXCEPTION 'Credit customer is not active';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF v_actor.role = 'staff' THEN
    PERFORM id FROM public.cashier_sessions WHERE id = p_cashier_session_id
      AND cashier_id = auth.uid() AND terminal_id = p_terminal_id AND status = 'active' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ACTIVE_CASHIER_SESSION_REQUIRED' USING ERRCODE = '42501'; END IF;
  END IF;

  PERFORM set_config('app.inventory_reason', CASE p_kind
    WHEN 'return' THEN 'POS return' WHEN 'exchange' THEN 'POS exchange' ELSE 'POS sale' END, true);
  PERFORM set_config('app.inventory_reference', p_client_operation_id::text, true);
  v_bill_id := public.pos_complete_operation_internal(p_client_operation_id, p_kind, p_sale_items, p_return_items,
    p_bottles, p_payments, p_discount_amount, p_cash_received, CASE WHEN v_credit_payment THEN p_credit_customer_id END, p_terminal_id,
    p_cashier_session_id, p_created_at);
  IF p_credit_customer_id IS NOT NULL AND NOT v_credit_payment THEN
    UPDATE public.sale_transactions SET credit_customer_id = p_credit_customer_id WHERE id = v_bill_id;
  END IF;
  RETURN v_bill_id;
END;
$$;
REVOKE ALL ON FUNCTION public.pos_complete_operation(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_complete_operation(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)
  TO authenticated;
NOTIFY pgrst, 'reload schema';
