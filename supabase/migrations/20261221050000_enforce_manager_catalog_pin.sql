CREATE TABLE public.manager_catalog_unlocks (
  manager_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  session_id text NOT NULL,
  pin_updated_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (manager_id, session_id)
);

CREATE TABLE public.manager_catalog_pin_attempts (
  manager_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  window_started_at timestamptz NOT NULL,
  failures integer NOT NULL CHECK (failures BETWEEN 0 AND 5)
);

ALTER TABLE public.manager_catalog_unlocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.manager_catalog_pin_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.manager_catalog_unlocks, public.manager_catalog_pin_attempts FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.manager_catalog_unlocked()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(public.get_user_role(auth.uid()) IN ('admin', 'super_admin'), false)
    OR (COALESCE(public.get_user_role(auth.uid()) = 'manager', false)
      AND NOT EXISTS (
        SELECT 1 FROM public.app_settings setting
        WHERE setting.key = 'manager_lock_pin' AND coalesce(btrim(setting.value), '') <> ''
          AND NOT EXISTS (
            SELECT 1 FROM public.manager_catalog_unlocks unlock
            WHERE unlock.manager_id = auth.uid()
              AND unlock.session_id = nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'session_id'
              AND unlock.pin_updated_at = setting.updated_at AND unlock.expires_at > now()
          )
      ));
$$;

CREATE FUNCTION public.unlock_manager_catalog(p_pin text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid := auth.uid();
  v_session text := nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'session_id';
  v_pin text;
  v_version timestamptz;
  v_attempt public.manager_catalog_pin_attempts%ROWTYPE;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF public.get_user_role(v_user) IS DISTINCT FROM 'manager' THEN
    RAISE EXCEPTION 'Manager access required' USING ERRCODE = '42501';
  END IF;
  SELECT value, updated_at INTO v_pin, v_version FROM public.app_settings
  WHERE key = 'manager_lock_pin' AND coalesce(btrim(value), '') <> '';
  IF NOT FOUND THEN RETURN 'unlocked'; END IF;
  IF coalesce(v_session, '') = '' THEN
    RAISE EXCEPTION 'Sign in again to unlock Catalog' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.manager_catalog_pin_attempts(manager_id, window_started_at, failures)
  VALUES (v_user, v_now, 0) ON CONFLICT (manager_id) DO NOTHING;
  SELECT * INTO v_attempt FROM public.manager_catalog_pin_attempts
  WHERE manager_id = v_user FOR UPDATE;
  IF v_attempt.window_started_at <= v_now - interval '5 minutes' THEN
    v_attempt.window_started_at := v_now;
    v_attempt.failures := 0;
  ELSIF v_attempt.failures >= 5 THEN
    RETURN 'rate_limited';
  END IF;
  IF p_pin IS NULL OR p_pin !~ '^[0-9]{4,8}$' OR p_pin <> btrim(v_pin) THEN
    UPDATE public.manager_catalog_pin_attempts
    SET window_started_at = v_attempt.window_started_at, failures = v_attempt.failures + 1
    WHERE manager_id = v_user;
    RETURN 'invalid';
  END IF;

  DELETE FROM public.manager_catalog_pin_attempts WHERE manager_id = v_user;
  DELETE FROM public.manager_catalog_unlocks WHERE manager_id = v_user AND expires_at <= v_now;
  INSERT INTO public.manager_catalog_unlocks(manager_id, session_id, pin_updated_at, expires_at)
  VALUES (v_user, v_session, v_version, v_now + interval '30 minutes')
  ON CONFLICT (manager_id, session_id) DO UPDATE SET
    pin_updated_at = excluded.pin_updated_at, expires_at = excluded.expires_at;
  RETURN 'unlocked';
END;
$$;

CREATE OR REPLACE FUNCTION public.set_manager_lock_pin(p_pin text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT COALESCE(public.get_user_role(auth.uid()) IN ('admin', 'super_admin'), false) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;
  IF p_pin IS NULL OR btrim(p_pin) !~ '^[0-9]{4,8}$' THEN
    RAISE EXCEPTION 'PIN must be 4 to 8 digits';
  END IF;
  INSERT INTO public.app_settings (key, value, updated_at, updated_by)
  VALUES ('manager_lock_pin', btrim(p_pin), clock_timestamp(), auth.uid())
  ON CONFLICT (key) DO UPDATE
  SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_manager_lock_pin(p_pin text)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.unlock_manager_catalog(p_pin) = 'unlocked';
$$;

REVOKE ALL ON FUNCTION public.manager_catalog_unlocked(), public.unlock_manager_catalog(text),
  public.verify_manager_lock_pin(text), public.set_manager_lock_pin(text), public.manager_lock_pin_is_set()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.manager_catalog_unlocked(), public.unlock_manager_catalog(text),
  public.verify_manager_lock_pin(text), public.set_manager_lock_pin(text), public.manager_lock_pin_is_set()
  TO authenticated;

-- Stock, POS and reporting still read the catalog through their existing policies.
CREATE POLICY "Require Manager PIN for catalog inserts" ON public.products AS RESTRICTIVE
  FOR INSERT TO authenticated WITH CHECK (
    public.get_user_role(auth.uid()) IS DISTINCT FROM 'manager' OR public.manager_catalog_unlocked()
  );
CREATE POLICY "Require Manager PIN for catalog updates" ON public.products AS RESTRICTIVE
  FOR UPDATE TO authenticated WITH CHECK (
    public.get_user_role(auth.uid()) IS DISTINCT FROM 'manager' OR public.manager_catalog_unlocked()
  );
CREATE POLICY "Require Manager PIN for catalog image uploads" ON storage.objects AS RESTRICTIVE
  FOR INSERT TO authenticated WITH CHECK (
    bucket_id <> 'bar-products' OR public.get_user_role(auth.uid()) IS DISTINCT FROM 'manager'
      OR public.manager_catalog_unlocked()
  );
CREATE POLICY "Require Manager PIN for catalog image updates" ON storage.objects AS RESTRICTIVE
  FOR UPDATE TO authenticated USING (
    bucket_id <> 'bar-products' OR public.get_user_role(auth.uid()) IS DISTINCT FROM 'manager'
      OR public.manager_catalog_unlocked()
  ) WITH CHECK (
    bucket_id <> 'bar-products' OR public.get_user_role(auth.uid()) IS DISTINCT FROM 'manager'
      OR public.manager_catalog_unlocked()
  );
NOTIFY pgrst, 'reload schema';
