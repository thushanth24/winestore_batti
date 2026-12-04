-- Staff PIN login: super admins can set a 4-digit PIN for a user, which becomes
-- that user's real Supabase Auth password (bcrypt-hashed). A PIN-only login screen
-- then resolves the entered PIN to an email via resolve_pin_login and signs in
-- normally with supabase.auth.signInWithPassword(email, pin).

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS pin_enabled BOOLEAN NOT NULL DEFAULT false;

-- Sets (or resets) a user's PIN. Only callable by super_admins.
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

GRANT EXECUTE ON FUNCTION public.admin_set_staff_pin(UUID, TEXT) TO authenticated;

-- Disables PIN login for a user (does not change their password). Only callable by super_admins.
CREATE OR REPLACE FUNCTION public.admin_clear_staff_pin(p_user_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.get_user_role(auth.uid()) <> 'super_admin' THEN
    RAISE EXCEPTION 'Only super admins can clear a PIN';
  END IF;

  UPDATE public.profiles
  SET pin_enabled = false
  WHERE id = p_user_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_clear_staff_pin(UUID) TO authenticated;

-- Resolves a 4-digit PIN to the matching user's email so the client can sign in
-- with supabase.auth.signInWithPassword. Callable by anonymous users (PIN screen
-- is shown before login). Returns no rows if the PIN doesn't match anyone.
CREATE OR REPLACE FUNCTION public.resolve_pin_login(p_pin TEXT)
RETURNS TABLE(email TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_user RECORD;
BEGIN
  IF p_pin !~ '^[0-9]{4}$' THEN
    RETURN;
  END IF;

  FOR v_user IN
    SELECT au.email, au.encrypted_password
    FROM auth.users au
    JOIN public.profiles p ON p.id = au.id
    WHERE p.is_active = true AND p.pin_enabled = true
  LOOP
    IF v_user.encrypted_password = extensions.crypt(p_pin, v_user.encrypted_password) THEN
      email := v_user.email;
      RETURN NEXT;
      RETURN;
    END IF;
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION public.resolve_pin_login(TEXT) TO anon, authenticated;
