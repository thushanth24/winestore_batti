-- Quarantine transaction-specific failures so one poison bill cannot block
-- later valid bills. The browser keeps the canonical queued payload; this
-- table provides remote review and commands with a complete audit trail.

CREATE TABLE IF NOT EXISTS public.pos_held_operations (
  operation_id uuid PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES public.pos_device_health(device_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  terminal_name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('sale', 'return', 'bottle_purchase', 'exchange')),
  pos_created_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  error_code text,
  error_message text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  status text NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'retry_requested', 'retrying', 'cancel_requested', 'cancelled', 'synced')),
  held_at timestamptz NOT NULL DEFAULT now(),
  action_requested_at timestamptz,
  action_requested_by uuid REFERENCES auth.users(id),
  resolved_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pos_held_operations_status_idx
  ON public.pos_held_operations(status, held_at DESC);
CREATE INDEX IF NOT EXISTS pos_held_operations_device_idx
  ON public.pos_held_operations(device_id, updated_at DESC);

ALTER TABLE public.pos_held_operations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins can read held POS operations" ON public.pos_held_operations;
CREATE POLICY "Admins can read held POS operations" ON public.pos_held_operations
  FOR SELECT TO authenticated
  USING (public.get_user_role(auth.uid())::text IN ('admin', 'super_admin'));

REVOKE ALL ON public.pos_held_operations FROM anon, authenticated;
GRANT SELECT ON public.pos_held_operations TO authenticated;

CREATE OR REPLACE FUNCTION public.pos_monitor_hold_operation(
  p_device_id uuid,
  p_operation_id uuid,
  p_kind text,
  p_created_at timestamptz,
  p_attempts integer,
  p_error_code text,
  p_error_message text,
  p_payload jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_profile public.profiles%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT * INTO v_profile FROM public.profiles WHERE id = auth.uid() AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active profile required'; END IF;
  IF p_kind NOT IN ('sale', 'return', 'bottle_purchase', 'exchange') THEN RAISE EXCEPTION 'Invalid operation kind'; END IF;
  IF jsonb_typeof(p_payload) <> 'object' OR octet_length(p_payload::text) > 50000 THEN
    RAISE EXCEPTION 'Invalid held-operation payload';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pos_device_health WHERE device_id = p_device_id AND user_id <> auth.uid()) THEN
    RAISE EXCEPTION 'Device is registered to another user';
  END IF;
  -- A sync failure can race the first heartbeat immediately after login. Make
  -- the device row available here so the held report is never lost to that
  -- harmless startup ordering.
  INSERT INTO public.pos_device_health (
    device_id, user_id, terminal_name, role, is_online, queue_count, last_seen, updated_at
  ) VALUES (
    p_device_id, auth.uid(), left(v_profile.full_name, 120), v_profile.role::text,
    true, 1, now(), now()
  )
  ON CONFLICT (device_id) DO UPDATE SET
    terminal_name = excluded.terminal_name, role = excluded.role,
    is_online = true, last_seen = now(), updated_at = now();

  INSERT INTO public.pos_held_operations (
    operation_id, device_id, user_id, terminal_name, kind, pos_created_at,
    attempts, error_code, error_message, payload, status, held_at, updated_at
  ) VALUES (
    p_operation_id, p_device_id, auth.uid(), left(v_profile.full_name, 120), p_kind,
    p_created_at, greatest(coalesce(p_attempts, 1), 1), left(p_error_code, 80),
    left(coalesce(p_error_message, 'Unknown synchronization error'), 1500), p_payload,
    'held', now(), now()
  )
  ON CONFLICT (operation_id) DO UPDATE SET
    attempts = excluded.attempts,
    error_code = excluded.error_code,
    error_message = excluded.error_message,
    payload = excluded.payload,
    status = 'held',
    held_at = now(),
    action_requested_at = NULL,
    action_requested_by = NULL,
    resolved_at = NULL,
    updated_at = now()
  WHERE pos_held_operations.user_id = auth.uid()
    AND pos_held_operations.device_id = p_device_id
    AND pos_held_operations.status NOT IN ('retry_requested', 'cancel_requested');
END;
$$;

CREATE OR REPLACE FUNCTION public.pos_monitor_get_held_commands(p_device_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pos_device_health WHERE device_id = p_device_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Device is not registered to this user';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'operation_id', operation_id,
    'action', CASE status WHEN 'retry_requested' THEN 'retry' ELSE 'cancel' END,
    'kind', kind,
    'pos_created_at', pos_created_at,
    'attempts', attempts,
    'payload', payload
  ) ORDER BY action_requested_at), '[]'::jsonb)
  INTO v_result
  FROM public.pos_held_operations
  WHERE device_id = p_device_id AND user_id = auth.uid()
    AND status IN ('retry_requested', 'cancel_requested');
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.pos_monitor_ack_held_action(p_operation_id uuid, p_outcome text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_outcome NOT IN ('retrying', 'cancelled') THEN RAISE EXCEPTION 'Invalid held-operation outcome'; END IF;
  UPDATE public.pos_held_operations
  SET status = p_outcome,
      resolved_at = CASE WHEN p_outcome = 'cancelled' THEN now() ELSE NULL END,
      updated_at = now()
  WHERE operation_id = p_operation_id AND user_id = auth.uid();
END;
$$;

CREATE OR REPLACE FUNCTION public.pos_monitor_resolve_held_operation(p_operation_id uuid, p_outcome text DEFAULT 'synced')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_outcome <> 'synced' THEN RAISE EXCEPTION 'Invalid held-operation outcome'; END IF;
  UPDATE public.pos_held_operations
  SET status = 'synced', resolved_at = now(), updated_at = now()
  WHERE operation_id = p_operation_id AND user_id = auth.uid();
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_manage_held_pos_operation(p_operation_id uuid, p_action text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF public.get_user_role(auth.uid())::text NOT IN ('admin', 'super_admin') THEN
    RAISE EXCEPTION 'Administrator access required';
  END IF;
  IF p_action NOT IN ('retry', 'cancel') THEN RAISE EXCEPTION 'Action must be retry or cancel'; END IF;

  UPDATE public.pos_held_operations
  SET status = CASE p_action WHEN 'retry' THEN 'retry_requested' ELSE 'cancel_requested' END,
      action_requested_at = now(), action_requested_by = auth.uid(), updated_at = now()
  WHERE operation_id = p_operation_id AND status IN ('held', 'retrying');
  IF NOT FOUND THEN RAISE EXCEPTION 'Held transaction is no longer available for this action'; END IF;
END;
$$;

-- Extend the existing admin snapshot with held operations. Keeping a single
-- RPC makes realtime refreshes atomic and avoids exposing staff profile reads.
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
    'devices', coalesce((SELECT jsonb_agg(to_jsonb(rows) ORDER BY rows.terminal_name, rows.last_seen DESC NULLS LAST)
      FROM (SELECT p.id AS user_id, p.full_name AS terminal_name, p.role::text AS role,
        d.device_id, d.current_path, d.app_version, d.is_online, coalesce(d.queue_count, 0) AS queue_count,
        d.last_seen, d.last_sync_at, d.last_error_at, d.last_error_code,
        d.last_error_message, d.user_agent, d.platform
        FROM public.profiles p LEFT JOIN public.pos_device_health d ON d.user_id = p.id
        WHERE p.is_active AND p.role::text IN ('staff', 'manager')) rows), '[]'::jsonb),
    'errors', coalesce((SELECT jsonb_agg(to_jsonb(rows) ORDER BY rows.last_occurred_at DESC)
      FROM (SELECT e.* FROM public.pos_client_errors e ORDER BY e.last_occurred_at DESC
        LIMIT least(greatest(coalesce(p_error_limit, 100), 1), 250)) rows), '[]'::jsonb),
    'held', coalesce((SELECT jsonb_agg(to_jsonb(rows) ORDER BY rows.held_at DESC)
      FROM (SELECT h.* FROM public.pos_held_operations h
        WHERE h.status NOT IN ('synced', 'cancelled') ORDER BY h.held_at DESC LIMIT 100) rows), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_monitor_hold_operation(uuid,uuid,text,timestamptz,integer,text,text,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.pos_monitor_get_held_commands(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.pos_monitor_ack_held_action(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.pos_monitor_resolve_held_operation(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_manage_held_pos_operation(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_monitor_hold_operation(uuid,uuid,text,timestamptz,integer,text,text,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pos_monitor_get_held_commands(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pos_monitor_ack_held_action(uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pos_monitor_resolve_held_operation(uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_manage_held_pos_operation(uuid,text) TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
    AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'pos_held_operations') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.pos_held_operations;
  END IF;
END $$;
