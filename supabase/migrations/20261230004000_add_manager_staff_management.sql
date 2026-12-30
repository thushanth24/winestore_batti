BEGIN;

CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE private.manager_staff_account_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES public.profiles(id),
  target_id uuid NOT NULL REFERENCES public.profiles(id),
  action text NOT NULL CHECK (action IN ('created', 'updated', 'activated', 'deactivated', 'pin_changed', 'pin_disabled')),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.manager_staff_account_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.manager_staff_account_audit FROM PUBLIC, anon, authenticated;

CREATE TABLE private.manager_staff_pin_attempts (
  manager_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  failures integer NOT NULL DEFAULT 0
);
ALTER TABLE private.manager_staff_pin_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.manager_staff_pin_attempts FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.manager_list_staff_accounts()
RETURNS TABLE (id uuid, email text, full_name text, is_active boolean, pin_enabled boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active AND p.role = 'manager') THEN
    RAISE EXCEPTION 'Manager access required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT p.id, p.email, p.full_name, p.is_active, p.pin_enabled
  FROM public.profiles p WHERE p.role = 'staff' OR p.id = auth.uid()
  ORDER BY (p.id = auth.uid()) DESC, lower(p.full_name), p.id;
END;
$$;

CREATE FUNCTION public.manager_manage_staff_account(p_target_id uuid, p_action text, p_full_name text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor_id uuid := auth.uid();
  target public.profiles%ROWTYPE;
  next_active boolean;
BEGIN
  PERFORM 1 FROM public.profiles p WHERE p.id = actor_id AND p.is_active AND p.role = 'manager' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Manager access required' USING ERRCODE = '42501'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('create', 'update', 'activate', 'deactivate') THEN
    RAISE EXCEPTION 'Invalid account action';
  END IF;

  SELECT p.* INTO target FROM public.profiles p WHERE p.id = p_target_id FOR UPDATE;
  IF NOT FOUND OR (target.role <> 'staff' AND NOT (target.id = actor_id AND p_action = 'update')) THEN
    RAISE EXCEPTION 'Managers can manage staff or edit their own name' USING ERRCODE = '42501';
  END IF;

  IF p_action = 'create' AND (
    EXISTS (SELECT 1 FROM private.manager_staff_account_audit audit WHERE audit.target_id = target.id)
    OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = target.id AND u.raw_app_meta_data->>'staff_created_by' = actor_id::text)
  ) THEN
    RAISE EXCEPTION 'This account cannot be finalized' USING ERRCODE = '42501';
  END IF;
  IF p_action IN ('create', 'update') AND coalesce(btrim(p_full_name), '') = '' THEN
    RAISE EXCEPTION 'Enter a name';
  END IF;
  IF p_action = 'deactivate' AND EXISTS (
    SELECT 1 FROM public.cashier_sessions session WHERE session.cashier_id = target.id AND session.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Close the staff member’s active cash drawer before deactivating the account';
  END IF;

  next_active := CASE p_action WHEN 'create' THEN true WHEN 'activate' THEN true
    WHEN 'deactivate' THEN false ELSE target.is_active END;
  UPDATE public.profiles SET
    full_name = CASE WHEN p_action IN ('create', 'update') THEN btrim(p_full_name) ELSE full_name END,
    is_active = next_active
  WHERE id = target.id;
  INSERT INTO private.manager_staff_account_audit (actor_id, target_id, action)
  VALUES (actor_id, target.id, CASE p_action WHEN 'create' THEN 'created' WHEN 'activate' THEN 'activated'
    WHEN 'deactivate' THEN 'deactivated' ELSE 'updated' END);
END;
$$;

-- This project uses the deployed four-digit sign-in policy for every role.
CREATE FUNCTION public.manager_manage_staff_pin(p_target_id uuid, p_pin text, p_current_pin text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor_id uuid := auth.uid();
  target public.profiles%ROWTYPE;
  attempts private.manager_staff_pin_attempts%ROWTYPE;
  started_at timestamptz := clock_timestamp();
BEGIN
  PERFORM 1 FROM public.profiles p WHERE p.id = actor_id AND p.is_active AND p.role = 'manager' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Manager access required' USING ERRCODE = '42501'; END IF;
  IF to_regprocedure('public.resolve_pin_login_secure(text,text)') IS NULL
     OR to_regprocedure('public.resolve_cashier_pin_secure(text,text,uuid)') IS NOT NULL THEN
    RETURN 'unsupported_policy';
  END IF;
  SELECT p.* INTO target FROM public.profiles p WHERE p.id = p_target_id FOR UPDATE;
  IF NOT FOUND OR (target.role <> 'staff' AND target.id <> actor_id) OR (target.id = actor_id AND p_pin IS NULL) THEN
    RAISE EXCEPTION 'Managers can change staff PINs or replace their own PIN' USING ERRCODE = '42501';
  END IF;
  IF p_pin IS NOT NULL AND p_pin !~ '^[0-9]{4}$' THEN RETURN 'invalid_format'; END IF;

  IF p_pin IS NOT NULL THEN
    INSERT INTO private.manager_staff_pin_attempts (manager_id, window_started_at) VALUES (actor_id, started_at)
    ON CONFLICT (manager_id) DO NOTHING;
    SELECT a.* INTO attempts FROM private.manager_staff_pin_attempts a WHERE a.manager_id = actor_id FOR UPDATE;
    IF attempts.window_started_at <= started_at - interval '5 minutes' THEN
      UPDATE private.manager_staff_pin_attempts SET window_started_at = started_at, failures = 0 WHERE manager_id = actor_id;
    ELSIF attempts.failures >= 5 THEN
      RETURN 'rate_limited';
    END IF;

    IF target.id = actor_id AND target.pin_enabled AND (
      p_current_pin IS NULL OR p_current_pin !~ '^[0-9]{4}$' OR NOT EXISTS (
        SELECT 1 FROM auth.users u WHERE u.id = actor_id
        AND u.encrypted_password = extensions.crypt(p_current_pin, u.encrypted_password)
      )
    ) THEN
      UPDATE private.manager_staff_pin_attempts SET failures = failures + 1 WHERE manager_id = actor_id;
      RETURN 'incorrect_current_pin';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('winestore-staff-pin-updates', 0));
    IF EXISTS (
      SELECT 1 FROM auth.users u JOIN public.profiles p ON p.id = u.id
      WHERE p.id <> target.id AND p.pin_enabled
        AND u.encrypted_password = extensions.crypt(p_pin, u.encrypted_password)
    ) THEN
      UPDATE private.manager_staff_pin_attempts SET failures = failures + 1 WHERE manager_id = actor_id;
      RETURN 'unavailable_pin';
    END IF;
  END IF;

  UPDATE auth.users SET encrypted_password = extensions.crypt(
    coalesce(p_pin, gen_random_uuid()::text), extensions.gen_salt('bf')
  ) WHERE id = target.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account sign-in record not found'; END IF;
  UPDATE public.profiles SET pin_enabled = (p_pin IS NOT NULL) WHERE id = target.id;
  INSERT INTO private.manager_staff_account_audit (actor_id, target_id, action)
  VALUES (actor_id, target.id, CASE WHEN p_pin IS NULL THEN 'pin_disabled' ELSE 'pin_changed' END);
  RETURN 'saved';
END;
$$;

REVOKE ALL ON FUNCTION public.manager_list_staff_accounts(), public.manager_manage_staff_account(uuid,text,text),
  public.manager_manage_staff_pin(uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.manager_list_staff_accounts(), public.manager_manage_staff_account(uuid,text,text),
  public.manager_manage_staff_pin(uuid,text,text) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
