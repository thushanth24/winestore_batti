-- Staff POS operations can be captured without a connection and replayed when
-- the terminal reconnects. The client-generated UUID is the idempotency key:
-- retrying the same operation returns the original transaction instead of
-- booking stock, bottles, or cash twice.

ALTER TABLE public.sale_transactions
  ADD COLUMN client_operation_id UUID,
  ADD COLUMN offline_created_at TIMESTAMPTZ;

CREATE UNIQUE INDEX sale_transactions_client_operation_id_key
  ON public.sale_transactions (client_operation_id)
  WHERE client_operation_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.pos_sync_cash_operation(
  p_client_operation_id UUID,
  p_kind TEXT,
  p_items JSONB DEFAULT '[]'::jsonb,
  p_bottles JSONB DEFAULT '[]'::jsonb,
  p_cash_received DECIMAL DEFAULT NULL,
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
  v_gross_total DECIMAL(10,2) := 0;
  v_bottle_credit DECIMAL(10,2) := 0;
  v_total DECIMAL(10,2);
  v_sale_date DATE;
  v_item_count INTEGER;
  v_existing_product_count INTEGER;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('staff', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to record POS operations';
  END IF;

  IF p_client_operation_id IS NULL THEN
    RAISE EXCEPTION 'A client operation ID is required';
  END IF;

  -- Serialize retries of the same UUID, including two browser sync attempts
  -- that arrive at nearly the same time.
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

  IF p_kind NOT IN ('sale', 'return', 'bottle_purchase') THEN
    RAISE EXCEPTION 'Invalid POS operation kind';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'Items must be an array';
  END IF;

  IF p_bottles IS NULL OR jsonb_typeof(p_bottles) <> 'array' THEN
    RAISE EXCEPTION 'Bottles must be an array';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_items) item
    WHERE COALESCE(trim(item->>'product_id'), '') = ''
       OR (item->>'quantity')::integer <= 0
       OR (item->>'unit_price')::decimal <= 0
  ) THEN
    RAISE EXCEPTION 'Invalid product item';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_bottles) bottle
    WHERE COALESCE(trim(bottle->>'type'), '') = ''
       OR COALESCE(trim(bottle->>'unit'), '') = ''
       OR (bottle->>'quantity')::integer <= 0
       OR (bottle->>'unit_price')::decimal <= 0
  ) THEN
    RAISE EXCEPTION 'Invalid empty bottle item';
  END IF;

  SELECT COUNT(*), COUNT(DISTINCT (item->>'product_id')::uuid)
  INTO v_item_count, v_existing_product_count
  FROM jsonb_array_elements(p_items) item;

  IF v_item_count <> v_existing_product_count THEN
    RAISE EXCEPTION 'Duplicate products are not allowed';
  END IF;

  SELECT COUNT(*)
  INTO v_existing_product_count
  FROM public.products product
  WHERE product.id IN (
    SELECT (item->>'product_id')::uuid
    FROM jsonb_array_elements(p_items) item
  );

  IF v_existing_product_count <> v_item_count THEN
    RAISE EXCEPTION 'One or more products no longer exist';
  END IF;

  IF p_kind IN ('sale', 'return') AND v_item_count = 0 THEN
    RAISE EXCEPTION 'At least one product item is required';
  END IF;

  IF p_kind = 'bottle_purchase'
     AND (jsonb_array_length(p_bottles) = 0 OR v_item_count <> 0) THEN
    RAISE EXCEPTION 'A bottle purchase requires bottles and no products';
  END IF;

  IF p_kind = 'return' AND jsonb_array_length(p_bottles) <> 0 THEN
    RAISE EXCEPTION 'Product returns cannot include empty bottles';
  END IF;

  SELECT COALESCE(SUM(
    (item->>'quantity')::integer * (item->>'unit_price')::decimal
  ), 0)
  INTO v_gross_total
  FROM jsonb_array_elements(p_items) item;

  SELECT COALESCE(SUM(
    (bottle->>'quantity')::integer * (bottle->>'unit_price')::decimal
  ), 0)
  INTO v_bottle_credit
  FROM jsonb_array_elements(p_bottles) bottle;

  IF p_kind = 'sale' THEN
    v_total := v_gross_total - v_bottle_credit;
    IF v_total <= 0 THEN
      RAISE EXCEPTION 'Bottle credit must be less than the product total';
    END IF;
  ELSIF p_kind = 'return' THEN
    v_total := -v_gross_total;
    v_gross_total := -v_gross_total;
    v_bottle_credit := 0;
  ELSE
    v_total := -v_bottle_credit;
    v_gross_total := 0;
    IF v_bottle_credit <= 0 THEN
      RAISE EXCEPTION 'Bottle payout must be greater than zero';
    END IF;
  END IF;

  v_sale_date := (COALESCE(p_created_at, now()) AT TIME ZONE 'Asia/Colombo')::date;

  -- Start pending so the existing pending->completed bottle trigger records
  -- the collected empties after their detail rows have been inserted.
  INSERT INTO public.sale_transactions (
    cashier_id, kind, status, total, gross_total, bottle_credit, sale_date,
    cash_received, created_at, client_operation_id, offline_created_at
  )
  VALUES (
    auth.uid(), p_kind, 'pending', v_total, v_gross_total, v_bottle_credit,
    v_sale_date,
    CASE WHEN p_kind = 'sale' THEN p_cash_received ELSE NULL END,
    COALESCE(p_created_at, now()), p_client_operation_id, COALESCE(p_created_at, now())
  )
  RETURNING id INTO v_transaction_id;

  INSERT INTO public.sale_transaction_items (
    transaction_id, product_id, quantity, unit_price
  )
  SELECT
    v_transaction_id,
    (item->>'product_id')::uuid,
    (item->>'quantity')::integer,
    (item->>'unit_price')::decimal
  FROM jsonb_array_elements(p_items) item;

  INSERT INTO public.sale_transaction_bottles (
    transaction_id, type, unit, unit_price, quantity
  )
  SELECT
    v_transaction_id,
    trim(bottle->>'type'),
    trim(bottle->>'unit'),
    (bottle->>'unit_price')::decimal,
    SUM((bottle->>'quantity')::integer)::integer
  FROM jsonb_array_elements(p_bottles) bottle
  GROUP BY
    trim(bottle->>'type'),
    trim(bottle->>'unit'),
    (bottle->>'unit_price')::decimal;

  INSERT INTO public.sale_transaction_payments (transaction_id, method, amount)
  VALUES (v_transaction_id, 'cash', v_total);

  IF p_kind = 'sale' THEN
    INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
    SELECT product_id, quantity, quantity * unit_price, v_sale_date
    FROM public.sale_transaction_items
    WHERE transaction_id = v_transaction_id;

    UPDATE public.products product
    SET current_stock = product.current_stock - moved.quantity,
        updated_at = now()
    FROM (
      SELECT product_id, SUM(quantity)::integer AS quantity
      FROM public.sale_transaction_items
      WHERE transaction_id = v_transaction_id
      GROUP BY product_id
    ) moved
    WHERE product.id = moved.product_id;
  ELSIF p_kind = 'return' THEN
    INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
    SELECT product_id, -quantity, -(quantity * unit_price), v_sale_date
    FROM public.sale_transaction_items
    WHERE transaction_id = v_transaction_id;

    UPDATE public.products product
    SET current_stock = product.current_stock + moved.quantity,
        updated_at = now()
    FROM (
      SELECT product_id, SUM(quantity)::integer AS quantity
      FROM public.sale_transaction_items
      WHERE transaction_id = v_transaction_id
      GROUP BY product_id
    ) moved
    WHERE product.id = moved.product_id;
  END IF;

  UPDATE public.sale_transactions
  SET status = 'completed',
      confirmed_by = auth.uid(),
      confirmed_at = now(),
      payment_method = 'cash'
  WHERE id = v_transaction_id;

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_sync_cash_operation(
  UUID, TEXT, JSONB, JSONB, DECIMAL, TIMESTAMPTZ
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.pos_sync_cash_operation(
  UUID, TEXT, JSONB, JSONB, DECIMAL, TIMESTAMPTZ
) TO authenticated;
