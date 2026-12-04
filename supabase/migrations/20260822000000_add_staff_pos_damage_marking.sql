-- Staff damage marking is represented by two financial records for the same
-- products: a positive synthetic sale and an equal damage deduction. Inventory
-- moves only on the sale leg, so damaged stock is removed exactly once.

ALTER TABLE public.sale_transactions
  DROP CONSTRAINT IF EXISTS sale_transactions_kind_check;

ALTER TABLE public.sale_transactions
  ADD CONSTRAINT sale_transactions_kind_check
  CHECK (kind IN ('sale', 'return', 'bottle_purchase', 'exchange', 'damage'));

ALTER TABLE public.damages
  ADD COLUMN IF NOT EXISTS source_transaction_id UUID
  REFERENCES public.sale_transactions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS damages_source_transaction_id_idx
  ON public.damages(source_transaction_id);

ALTER TABLE public.pos_held_operations
  DROP CONSTRAINT IF EXISTS pos_held_operations_kind_check;

ALTER TABLE public.pos_held_operations
  ADD CONSTRAINT pos_held_operations_kind_check
  CHECK (kind IN ('sale', 'return', 'bottle_purchase', 'exchange', 'damage'));

CREATE OR REPLACE FUNCTION public.pos_monitor_hold_operation(
  p_device_id UUID,
  p_operation_id UUID,
  p_kind TEXT,
  p_created_at TIMESTAMPTZ,
  p_attempts INTEGER,
  p_error_code TEXT,
  p_error_message TEXT,
  p_payload JSONB
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT * INTO v_profile FROM public.profiles WHERE id = auth.uid() AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active profile required'; END IF;
  IF p_kind NOT IN ('sale', 'return', 'bottle_purchase', 'exchange', 'damage') THEN
    RAISE EXCEPTION 'Invalid operation kind';
  END IF;
  IF jsonb_typeof(p_payload) <> 'object' OR octet_length(p_payload::text) > 50000 THEN
    RAISE EXCEPTION 'Invalid held-operation payload';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pos_device_health
    WHERE device_id = p_device_id AND user_id <> auth.uid()
  ) THEN
    RAISE EXCEPTION 'Device is registered to another user';
  END IF;

  INSERT INTO public.pos_device_health (
    device_id, user_id, terminal_name, role, is_online, queue_count, last_seen, updated_at
  ) VALUES (
    p_device_id, auth.uid(), left(v_profile.full_name, 120), v_profile.role::text,
    true, 1, now(), now()
  )
  ON CONFLICT (device_id) DO UPDATE SET
    terminal_name = excluded.terminal_name,
    role = excluded.role,
    is_online = true,
    last_seen = now(),
    updated_at = now();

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

CREATE OR REPLACE FUNCTION public.pos_sync_damage_operation(
  p_client_operation_id UUID,
  p_items JSONB,
  p_created_at TIMESTAMPTZ DEFAULT now()
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_transaction_id UUID;
  v_existing_cashier UUID;
  v_business_date DATE;
  v_damage_total DECIMAL(10,2);
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('staff', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to record POS damage';
  END IF;
  IF p_client_operation_id IS NULL THEN
    RAISE EXCEPTION 'A client operation ID is required';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one damaged product is required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_operation_id::text, 0));

  SELECT id, cashier_id
  INTO v_transaction_id, v_existing_cashier
  FROM public.sale_transactions
  WHERE client_operation_id = p_client_operation_id;

  IF FOUND THEN
    IF v_existing_cashier <> auth.uid() THEN
      RAISE EXCEPTION 'Operation ID belongs to another cashier';
    END IF;
    RETURN v_transaction_id;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_items) item
    WHERE COALESCE((item->>'quantity')::integer, 0) <= 0
       OR NOT EXISTS (
         SELECT 1 FROM public.products product
         WHERE product.id = (item->>'product_id')::uuid
       )
  ) THEN
    RAISE EXCEPTION 'Invalid damaged product or quantity';
  END IF;

  -- Serialize stock checks and movement for every affected product.
  PERFORM 1
  FROM public.products product
  WHERE product.id IN (
    SELECT (item->>'product_id')::uuid
    FROM jsonb_array_elements(p_items) item
  )
  FOR UPDATE;

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT (item->>'product_id')::uuid AS product_id,
             SUM((item->>'quantity')::integer)::integer AS quantity
      FROM jsonb_array_elements(p_items) item
      GROUP BY (item->>'product_id')::uuid
    ) requested
    JOIN public.products product ON product.id = requested.product_id
    WHERE requested.quantity > product.current_stock
  ) THEN
    RAISE EXCEPTION 'Damaged quantity exceeds available stock';
  END IF;

  v_business_date := public.resolve_open_business_date(
    (COALESCE(p_created_at, now()) AT TIME ZONE 'Asia/Colombo')::date
  );

  SELECT SUM(requested.quantity * product.price)
  INTO v_damage_total
  FROM (
    SELECT (item->>'product_id')::uuid AS product_id,
           SUM((item->>'quantity')::integer)::integer AS quantity
    FROM jsonb_array_elements(p_items) item
    GROUP BY (item->>'product_id')::uuid
  ) requested
  JOIN public.products product ON product.id = requested.product_id;

  INSERT INTO public.sale_transactions (
    cashier_id, kind, status, total, gross_total, return_total, bottle_credit,
    discount_amount, sale_date, created_at, confirmed_at, client_operation_id,
    offline_created_at
  ) VALUES (
    auth.uid(), 'damage', 'completed', 0, v_damage_total, 0, 0,
    0, v_business_date, COALESCE(p_created_at, now()), now(),
    p_client_operation_id, COALESCE(p_created_at, now())
  )
  RETURNING id INTO v_transaction_id;

  INSERT INTO public.sale_transaction_items (
    transaction_id, product_id, quantity, unit_price, line_type
  )
  SELECT v_transaction_id, requested.product_id, requested.quantity,
         product.price, 'sale'
  FROM (
    SELECT (item->>'product_id')::uuid AS product_id,
           SUM((item->>'quantity')::integer)::integer AS quantity
    FROM jsonb_array_elements(p_items) item
    GROUP BY (item->>'product_id')::uuid
  ) requested
  JOIN public.products product ON product.id = requested.product_id;

  -- Legacy sales/reporting sees the positive sale side.
  INSERT INTO public.sales (product_id, quantity, revenue, sale_date, created_at)
  SELECT item.product_id, item.quantity, item.quantity * item.unit_price,
         v_business_date, COALESCE(p_created_at, now())
  FROM public.sale_transaction_items item
  WHERE item.transaction_id = v_transaction_id;

  -- Damage reporting sees the equal deduction side. This insert deliberately
  -- does not invoke handle_damage_report because stock is moved below once.
  INSERT INTO public.damages (
    product_id, quantity, reason, damage_date, created_by, created_at,
    source_transaction_id
  )
  SELECT item.product_id, item.quantity, 'Recorded from staff POS',
         v_business_date, auth.uid(), COALESCE(p_created_at, now()),
         v_transaction_id
  FROM public.sale_transaction_items item
  WHERE item.transaction_id = v_transaction_id;

  UPDATE public.products product
  SET current_stock = product.current_stock - movement.quantity,
      updated_at = now()
  FROM (
    SELECT product_id, SUM(quantity)::integer AS quantity
    FROM public.sale_transaction_items
    WHERE transaction_id = v_transaction_id
    GROUP BY product_id
  ) movement
  WHERE product.id = movement.product_id;

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_sync_damage_operation(UUID, JSONB, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_sync_damage_operation(UUID, JSONB, TIMESTAMPTZ) TO authenticated;

COMMENT ON FUNCTION public.pos_sync_damage_operation(UUID, JSONB, TIMESTAMPTZ) IS
  'Atomically records a synthetic sale plus equal damage deduction and reduces stock once.';
