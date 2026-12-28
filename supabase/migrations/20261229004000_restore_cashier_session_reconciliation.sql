BEGIN;

CREATE OR REPLACE FUNCTION public.reconcile_cashier_session(
  p_session_id uuid,
  p_actual_cash numeric,
  p_note text
) RETURNS public.cashier_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_session public.cashier_sessions%ROWTYPE;
BEGIN
  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND OR NOT v_actor.is_active OR v_actor.role NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Management access required' USING ERRCODE = '42501';
  END IF;

  IF p_actual_cash IS NULL OR p_actual_cash < 0 OR nullif(btrim(p_note), '') IS NULL THEN
    RAISE EXCEPTION 'Actual cash and reconciliation note are required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  SELECT * INTO v_session
  FROM public.cashier_sessions
  WHERE id = p_session_id AND status IN ('active', 'pending_reconciliation')
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This drawer has already been closed';
  END IF;

  IF v_session.status = 'active' THEN
    v_session.expected_cash := public.cashier_session_expected_cash(p_session_id);
  END IF;

  UPDATE public.cashier_sessions
  SET status = 'closed',
      actual_cash = p_actual_cash,
      expected_cash = v_session.expected_cash,
      cash_difference = p_actual_cash - v_session.expected_cash,
      reconciled_by = auth.uid(),
      closed_by = auth.uid(),
      reconciliation_note = btrim(p_note),
      closed_at = coalesce(closed_at, now())
  WHERE id = p_session_id
  RETURNING * INTO v_session;

  RETURN v_session;
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_cashier_session(uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reconcile_cashier_session(uuid, numeric, text) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
