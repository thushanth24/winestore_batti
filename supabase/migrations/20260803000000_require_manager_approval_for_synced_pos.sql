-- Offline/weak-connection POS operations must follow the same approval flow
-- as transactions submitted directly online. They are still queued safely on
-- the till, but synchronization now creates a pending transaction and leaves
-- sales/payment ledger entries for manager_confirm_sale.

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
  v_sale_date DATE;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('staff', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to record POS operations';
  END IF;

  IF p_client_operation_id IS NULL THEN
    RAISE EXCEPTION 'A client operation ID is required';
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

  -- Prevent simultaneous retries of the same locally generated operation from
  -- creating two transactions.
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

  IF p_kind = 'sale' THEN
    v_transaction_id := public.pos_create_sale(
      p_items,
      p_cash_received,
      NULL,
      p_bottles
    );
  ELSIF p_kind = 'return' THEN
    IF jsonb_array_length(p_bottles) <> 0 THEN
      RAISE EXCEPTION 'Product returns cannot include empty bottles';
    END IF;
    v_transaction_id := public.pos_create_return(p_items);
  ELSE
    IF jsonb_array_length(p_items) <> 0 THEN
      RAISE EXCEPTION 'A bottle purchase cannot include products';
    END IF;
    v_transaction_id := public.pos_create_bottle_purchase(p_bottles);
  END IF;

  v_sale_date := (COALESCE(p_created_at, now()) AT TIME ZONE 'Asia/Colombo')::date;

  UPDATE public.sale_transactions
  SET client_operation_id = p_client_operation_id,
      offline_created_at = COALESCE(p_created_at, now()),
      created_at = COALESCE(p_created_at, now()),
      sale_date = v_sale_date
  WHERE id = v_transaction_id;

  -- Stock moves when the queued operation reaches the server, matching the
  -- direct-online POS path. Revenue and payments are deliberately not booked
  -- until manager_confirm_sale changes the transaction from pending.
  IF p_kind = 'sale' THEN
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

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_sync_cash_operation(
  UUID, TEXT, JSONB, JSONB, DECIMAL, TIMESTAMPTZ
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.pos_sync_cash_operation(
  UUID, TEXT, JSONB, JSONB, DECIMAL, TIMESTAMPTZ
) TO authenticated;
