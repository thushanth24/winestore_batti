-- One admin-approved monitoring device per permanent POS account. Temporary
-- browser-profile logins may still use the app, but are excluded from the
-- official health/error/held-queue view.

CREATE TABLE IF NOT EXISTS public.pos_official_devices (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_id uuid NOT NULL UNIQUE REFERENCES public.pos_device_health(device_id) ON DELETE CASCADE,
  terminal_label text NOT NULL CHECK (length(trim(terminal_label)) BETWEEN 1 AND 80),
  registered_by uuid NOT NULL REFERENCES auth.users(id),
  registered_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.pos_official_devices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins can read official POS devices" ON public.pos_official_devices;
CREATE POLICY "Admins can read official POS devices" ON public.pos_official_devices
  FOR SELECT TO authenticated
  USING (public.get_user_role(auth.uid())::text IN ('admin', 'super_admin'));

REVOKE ALL ON public.pos_official_devices FROM anon, authenticated;
GRANT SELECT ON public.pos_official_devices TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_register_official_pos_device(
  p_user_id uuid,
  p_device_id uuid,
  p_terminal_label text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_role text;
BEGIN
  IF public.get_user_role(auth.uid())::text NOT IN ('admin', 'super_admin') THEN
    RAISE EXCEPTION 'Administrator access required';
  END IF;
  IF length(trim(coalesce(p_terminal_label, ''))) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'Terminal label must contain between 1 and 80 characters';
  END IF;

  SELECT role::text INTO v_role FROM public.profiles
  WHERE id = p_user_id AND is_active;
  IF v_role NOT IN ('staff', 'manager') THEN
    RAISE EXCEPTION 'Only an active staff or manager account can have an official terminal';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.pos_device_health
    WHERE device_id = p_device_id AND user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'This browser device does not belong to the selected account';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pos_official_devices
    WHERE device_id = p_device_id AND user_id <> p_user_id
  ) THEN
    RAISE EXCEPTION 'This browser is already registered to another terminal';
  END IF;

  INSERT INTO public.pos_official_devices (
    user_id, device_id, terminal_label, registered_by, registered_at, updated_at
  ) VALUES (
    p_user_id, p_device_id, trim(p_terminal_label), auth.uid(), now(), now()
  )
  ON CONFLICT (user_id) DO UPDATE SET
    device_id = excluded.device_id,
    terminal_label = excluded.terminal_label,
    registered_by = auth.uid(),
    registered_at = now(),
    updated_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_pos_monitoring(p_error_limit integer DEFAULT 100)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_result jsonb;
BEGIN
  IF public.get_user_role(auth.uid())::text NOT IN ('admin', 'super_admin') THEN
    RAISE EXCEPTION 'Administrator access required';
  END IF;

  SELECT jsonb_build_object(
    'devices', coalesce((
      SELECT jsonb_agg(to_jsonb(rows) ORDER BY rows.terminal_name)
      FROM (
        SELECT p.id AS user_id, official.terminal_label AS terminal_name,
          p.full_name AS account_name, p.role::text AS role,
          d.device_id, d.current_path, d.app_version, d.is_online,
          coalesce(d.queue_count, 0) AS queue_count, d.last_seen, d.last_sync_at,
          d.last_error_at, d.last_error_code, d.last_error_message,
          d.user_agent, d.platform, official.registered_at
        FROM public.pos_official_devices official
        JOIN public.profiles p ON p.id = official.user_id AND p.is_active
        JOIN public.pos_device_health d ON d.device_id = official.device_id
      ) rows
    ), '[]'::jsonb),
    'candidates', coalesce((
      SELECT jsonb_agg(to_jsonb(rows) ORDER BY rows.account_name, rows.last_seen DESC)
      FROM (
        SELECT p.id AS user_id, p.full_name AS account_name, p.full_name AS terminal_name,
          p.role::text AS role, d.device_id, d.current_path, d.app_version,
          d.is_online, coalesce(d.queue_count, 0) AS queue_count, d.last_seen,
          d.last_sync_at, d.last_error_at, d.last_error_code,
          d.last_error_message, d.user_agent, d.platform,
          existing.device_id AS current_official_device_id
        FROM public.pos_device_health d
        JOIN public.profiles p ON p.id = d.user_id
        LEFT JOIN public.pos_official_devices existing ON existing.user_id = p.id
        LEFT JOIN public.pos_official_devices claimed ON claimed.device_id = d.device_id
        WHERE p.is_active AND p.role::text IN ('staff', 'manager')
          AND claimed.device_id IS NULL
      ) rows
    ), '[]'::jsonb),
    'errors', coalesce((
      SELECT jsonb_agg(to_jsonb(rows) ORDER BY rows.last_occurred_at DESC)
      FROM (
        SELECT e.* FROM public.pos_client_errors e
        JOIN public.pos_official_devices official ON official.device_id = e.device_id
        ORDER BY e.last_occurred_at DESC
        LIMIT least(greatest(coalesce(p_error_limit, 100), 1), 250)
      ) rows
    ), '[]'::jsonb),
    'held', coalesce((
      SELECT jsonb_agg(to_jsonb(rows) ORDER BY rows.held_at DESC)
      FROM (
        SELECT h.* FROM public.pos_held_operations h
        JOIN public.pos_official_devices official ON official.device_id = h.device_id
        WHERE h.status NOT IN ('synced', 'cancelled')
        ORDER BY h.held_at DESC LIMIT 100
      ) rows
    ), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_register_official_pos_device(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_register_official_pos_device(uuid,uuid,text) TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
    AND NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
        AND tablename = 'pos_official_devices'
    ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.pos_official_devices;
  END IF;
END $$;
