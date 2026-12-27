-- Run in the Supabase SQL Editor. To list the open staff drawers, run
-- the following SELECT on its own, then set v_requested_drawer below.
-- SELECT p.full_name AS cashier, s.id AS drawer_id, s.opened_at
-- FROM public.cashier_sessions s JOIN public.profiles p ON p.id = s.cashier_id
-- WHERE s.status = 'active' AND p.role = 'staff' AND p.is_active
-- ORDER BY s.opened_at DESC;
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.cashier_sessions
  ADD COLUMN IF NOT EXISTS multi_terminal_test_until timestamptz;

DO $setup$
DECLARE
  v_requested_drawer uuid := '18ccd463-7eb9-4ccb-b8a7-648b7ef02d32'; -- Staff 2
  v_drawer public.cashier_sessions;
  v_match_count integer;
  v_candidates text;
  v_rpc record;
  v_source text;
  v_updated text;
  -- Match drawer predicates, leaving UPDATE SET terminal_id assignments intact.
  v_pattern constant text := '(\m(?:WHERE|AND)\s+)((s\.)?terminal_id\s*=\s*p_terminal_id)\M';
  v_replacement constant text := '\1(\2 OR (\3multi_terminal_test_until > statement_timestamp() AND EXISTS (SELECT 1 FROM public.pos_terminals AS test_terminal WHERE test_terminal.id = p_terminal_id AND test_terminal.last_user_id = auth.uid())))';
  v_check_count integer;
BEGIN
  SELECT count(*), string_agg(format('%s (%s)', p.full_name, s.id), E'\n' ORDER BY p.full_name, s.id)
    INTO v_match_count, v_candidates
  FROM public.cashier_sessions s JOIN public.profiles p ON p.id = s.cashier_id
  WHERE s.status = 'active' AND p.role = 'staff' AND p.is_active
    AND (v_requested_drawer IS NULL OR s.id = v_requested_drawer);
  IF v_match_count = 0 THEN
    RAISE EXCEPTION 'No matching open staff drawer. Check v_requested_drawer and confirm the drawer is open.';
  ELSIF v_match_count > 1 THEN
    RAISE EXCEPTION 'Found % open staff drawers. Set v_requested_drawer to the drawer you are testing.', v_match_count
      USING DETAIL = v_candidates;
  END IF;

  SELECT s.* INTO STRICT v_drawer
  FROM public.cashier_sessions s JOIN public.profiles p ON p.id = s.cashier_id
  WHERE s.status = 'active' AND p.role = 'staff' AND p.is_active
    AND (v_requested_drawer IS NULL OR s.id = v_requested_drawer)
  FOR UPDATE OF s;

  -- Preserve the deployed bodies and their grants. Abort if an RPC has a
  -- different terminal check from the versions this script supports.
  FOR v_rpc IN SELECT * FROM (VALUES
    ('public.pos_complete_operation(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)', 1),
    ('public.pos_complete_operation_internal(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)', 1),
    ('public.pos_sync_damage_operation_v2(uuid,timestamptz,jsonb,uuid,uuid)', 1),
    ('public.record_cash_movement(uuid,uuid,text,numeric,text)', 1),
    ('public.cashier_record_credit_payment(uuid,uuid,uuid,jsonb,uuid,text)', 2),
    ('public.close_cashier_session(uuid,uuid,numeric)', 1),
    ('public.close_cashier_session_with_count(uuid,uuid,jsonb)', 1)
  ) AS rpc(signature, expected_checks)
  LOOP
    v_source := pg_get_functiondef(v_rpc.signature::regprocedure);
    IF strpos(v_source, 'multi_terminal_test_until') > 0 THEN
      CONTINUE;
    END IF;
    SELECT count(*) INTO v_check_count FROM regexp_matches(v_source, v_pattern, 'gi');
    IF v_check_count <> v_rpc.expected_checks THEN
      RAISE EXCEPTION 'Unexpected terminal checks in % (expected %, found %)',
        v_rpc.signature, v_rpc.expected_checks, v_check_count;
    END IF;
    v_updated := regexp_replace(v_source, v_pattern, v_replacement, 'gi');
    EXECUTE v_updated;
  END LOOP;

  UPDATE public.cashier_sessions SET multi_terminal_test_until = statement_timestamp() + interval '2 hours'
  WHERE id = v_drawer.id;
  RAISE NOTICE 'Shared-terminal testing enabled for drawer % for two hours', v_drawer.id;
END;
$setup$;

CREATE OR REPLACE FUNCTION public.get_active_cashier_session(p_terminal_id uuid)
RETURNS SETOF public.cashier_sessions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_session public.cashier_sessions;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid()
      AND is_active AND role IN ('staff', 'admin', 'super_admin')
  ) THEN
    RAISE EXCEPTION 'Active Cashier account required' USING ERRCODE = '42501';
  END IF;
  PERFORM public.register_pos_terminal(p_terminal_id, NULL);
  FOR v_session IN
    SELECT s.* FROM public.cashier_sessions s
    WHERE s.cashier_id = auth.uid() AND s.status = 'active'
      AND (s.terminal_id = p_terminal_id OR s.multi_terminal_test_until > statement_timestamp())
  LOOP
    -- Existing POS clients expect the response terminal to match their
    -- device. Keep the actual opening terminal on the stored drawer row.
    v_session.terminal_id := p_terminal_id;
    RETURN NEXT v_session;
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- To end testing before it expires, run this separately:
-- UPDATE public.cashier_sessions SET multi_terminal_test_until = NULL
-- WHERE multi_terminal_test_until IS NOT NULL;
