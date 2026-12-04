-- Keep PIN-to-email resolution behind an Edge Function. The previous RPC was
-- callable anonymously and disclosed an email for every guessed valid PIN.
REVOKE ALL ON FUNCTION public.resolve_pin_login(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_pin_login(TEXT) TO service_role;

CREATE TABLE IF NOT EXISTS public.pin_login_rate_limits (
  client_key TEXT PRIMARY KEY,
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pin_login_rate_limits_updated_at_idx
  ON public.pin_login_rate_limits (updated_at);

ALTER TABLE public.pin_login_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.pin_login_rate_limits FROM PUBLIC, anon, authenticated;

-- A PIN must identify exactly one account. Checking the existing bcrypt
-- hashes avoids storing a second, deterministic PIN hash that could be cheaply
-- enumerated if the application schema were ever exposed.
CREATE OR REPLACE FUNCTION public.admin_set_staff_pin(p_user_id UUID, p_pin TEXT)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
BEGIN
  IF public.get_user_role(auth.uid()) <> 'super_admin' THEN
    RAISE EXCEPTION 'Only super admins can set a PIN';
  END IF;

  IF p_pin !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION 'PIN must be exactly 4 digits';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM auth.users existing_user
    JOIN public.profiles existing_profile ON existing_profile.id = existing_user.id
    WHERE existing_user.id <> p_user_id
      AND existing_profile.pin_enabled
      AND existing_user.encrypted_password = extensions.crypt(p_pin, existing_user.encrypted_password)
  ) THEN
    RAISE EXCEPTION 'This PIN is already assigned to another user';
  END IF;

  UPDATE auth.users
  SET encrypted_password = extensions.crypt(p_pin, extensions.gen_salt('bf'))
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found';
  END IF;

  UPDATE public.profiles
  SET pin_enabled = true
  WHERE id = p_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_staff_pin(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_staff_pin(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.resolve_pin_login_secure(p_pin TEXT, p_client_key TEXT)
RETURNS TABLE(email TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_rate public.pin_login_rate_limits%ROWTYPE;
  v_user RECORD;
  v_match_email TEXT;
  v_match_count INTEGER := 0;
BEGIN
  IF p_pin !~ '^[0-9]{4}$' OR p_client_key IS NULL OR length(p_client_key) < 16 THEN
    RETURN;
  END IF;

  DELETE FROM public.pin_login_rate_limits
  WHERE updated_at < now() - interval '1 day';

  INSERT INTO public.pin_login_rate_limits (client_key)
  VALUES (p_client_key)
  ON CONFLICT (client_key) DO NOTHING;

  SELECT * INTO v_rate
  FROM public.pin_login_rate_limits
  WHERE client_key = p_client_key
  FOR UPDATE;

  IF v_rate.locked_until IS NOT NULL AND v_rate.locked_until > now() THEN
    RAISE EXCEPTION 'PIN_LOGIN_LOCKED';
  END IF;

  IF v_rate.locked_until IS NOT NULL AND v_rate.locked_until <= now() THEN
    UPDATE public.pin_login_rate_limits
    SET failed_attempts = 0,
        window_started_at = now(),
        locked_until = NULL,
        updated_at = now()
    WHERE client_key = p_client_key;
    v_rate.failed_attempts := 0;
    v_rate.window_started_at := now();
  END IF;

  IF v_rate.window_started_at < now() - interval '5 minutes' THEN
    UPDATE public.pin_login_rate_limits
    SET failed_attempts = 0,
        window_started_at = now(),
        locked_until = NULL,
        updated_at = now()
    WHERE client_key = p_client_key;
    v_rate.failed_attempts := 0;
  END IF;

  FOR v_user IN
    SELECT auth_user.email, auth_user.encrypted_password
    FROM auth.users auth_user
    JOIN public.profiles profile ON profile.id = auth_user.id
    WHERE profile.is_active AND profile.pin_enabled
  LOOP
    IF v_user.encrypted_password = extensions.crypt(p_pin, v_user.encrypted_password) THEN
      v_match_count := v_match_count + 1;
      v_match_email := v_user.email;
    END IF;
  END LOOP;

  IF v_match_count > 1 THEN
    RAISE EXCEPTION 'PIN_DUPLICATE_CONFIGURATION';
  END IF;

  IF v_match_count = 1 THEN
    DELETE FROM public.pin_login_rate_limits WHERE client_key = p_client_key;
    email := v_match_email;
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE public.pin_login_rate_limits
  SET failed_attempts = v_rate.failed_attempts + 1,
      locked_until = CASE
        WHEN v_rate.failed_attempts + 1 >= 5 THEN now() + interval '30 seconds'
        ELSE NULL
      END,
      updated_at = now()
  WHERE client_key = p_client_key;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_pin_login_secure(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_pin_login_secure(TEXT, TEXT) TO service_role;
