-- Run on the testing database to let staff use their own drawer on any
-- number of registered devices. Run disable-shared-drawer-test.sql to end testing.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.cashier_sessions
  ADD COLUMN IF NOT EXISTS multi_terminal_test_until timestamptz;

CREATE OR REPLACE FUNCTION public.enable_shared_drawer_for_new_staff_session()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = NEW.cashier_id AND role = 'staff' AND is_active
  ) THEN
    NEW.multi_terminal_test_until := 'infinity'::timestamptz;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enable_shared_drawer_for_new_staff_session() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER enable_shared_drawer_for_new_staff_session
  BEFORE INSERT ON public.cashier_sessions
  FOR EACH ROW EXECUTE FUNCTION public.enable_shared_drawer_for_new_staff_session();

DO $setup$
DECLARE
  v_rpc record;
  v_source text;
  v_updated text;
  -- Match drawer predicates, leaving UPDATE SET terminal_id assignments intact.
  v_pattern constant text := '(\m(?:WHERE|AND)\s+)((s\.)?terminal_id\s*=\s*p_terminal_id)\M';
  v_replacement constant text := '\1(\2 OR (\3multi_terminal_test_until > statement_timestamp() AND EXISTS (SELECT 1 FROM public.pos_terminals AS test_terminal WHERE test_terminal.id = p_terminal_id AND test_terminal.last_user_id = auth.uid())))';
  v_check_count integer;
BEGIN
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
    SELECT count(*) INTO v_check_count
    FROM regexp_matches(v_source, '\mmulti_terminal_test_until\s*>\s*statement_timestamp\(\)', 'gi');
    IF v_check_count = v_rpc.expected_checks THEN
      CONTINUE; -- A previous test run already patched these checks.
    ELSIF v_check_count <> 0 THEN
      RAISE EXCEPTION 'Incomplete shared-drawer checks in %', v_rpc.signature;
    END IF;
    SELECT count(*) INTO v_check_count FROM regexp_matches(v_source, v_pattern, 'gi');
    IF v_check_count <> v_rpc.expected_checks THEN
      RAISE EXCEPTION 'Unexpected terminal checks in % (expected %, found %)',
        v_rpc.signature, v_rpc.expected_checks, v_check_count;
    END IF;
    v_updated := regexp_replace(v_source, v_pattern, v_replacement, 'gi');
    EXECUTE v_updated;
  END LOOP;

END;
$setup$;

UPDATE public.cashier_sessions s
SET multi_terminal_test_until = 'infinity'::timestamptz
FROM public.profiles p
WHERE p.id = s.cashier_id AND p.role = 'staff' AND p.is_active AND s.status = 'active'
  AND s.multi_terminal_test_until IS DISTINCT FROM 'infinity'::timestamptz;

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
    ORDER BY (s.terminal_id = p_terminal_id) DESC, s.opened_at DESC, s.id
    LIMIT 1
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
