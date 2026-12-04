-- Allow a customer to exchange empty bottles for products of exactly the same
-- value. The transaction remains manager-approved, but no payment row is
-- created because no cash, card, or credit changes hands.

CREATE OR REPLACE FUNCTION public.pos_create_sale(
  p_items JSONB,
  p_cash_received DECIMAL DEFAULT NULL,
  p_credit_customer_id UUID DEFAULT NULL,
  p_bottles JSONB DEFAULT '[]'::jsonb
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_transaction_id UUID;
  v_gross_total DECIMAL(10,2);
  v_bottle_credit DECIMAL(10,2) := 0;
  v_net_total DECIMAL(10,2);
  v_requested_bottle RECORD;
  v_current_price DECIMAL(10,2);
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('staff', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to create sales';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one sale item is required';
  END IF;

  IF p_bottles IS NULL OR jsonb_typeof(p_bottles) <> 'array' THEN
    RAISE EXCEPTION 'Bottle returns must be an array';
  END IF;

  IF p_credit_customer_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.credit_customers
    WHERE id = p_credit_customer_id AND is_active
  ) THEN
    RAISE EXCEPTION 'Credit customer is not active or does not exist';
  END IF;

  SELECT COALESCE(SUM((item->>'quantity')::integer * (item->>'unit_price')::decimal), 0)
  INTO v_gross_total
  FROM jsonb_array_elements(p_items) AS item;

  IF v_gross_total <= 0 THEN
    RAISE EXCEPTION 'Sale total must be greater than zero';
  END IF;

  FOR v_requested_bottle IN
    SELECT
      trim(bottle->>'type') AS type,
      trim(bottle->>'unit') AS unit,
      (bottle->>'quantity')::integer AS quantity
    FROM jsonb_array_elements(p_bottles) AS bottle
  LOOP
    IF v_requested_bottle.type = '' OR v_requested_bottle.unit = '' OR v_requested_bottle.quantity <= 0 THEN
      RAISE EXCEPTION 'Invalid bottle return';
    END IF;

    SELECT listed.price INTO v_current_price
    FROM public.bottle_prices listed
    WHERE lower(listed.type) = lower(v_requested_bottle.type)
      AND lower(listed.unit) = lower(v_requested_bottle.unit)
      AND listed.is_active
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Bottle price not found for % %', v_requested_bottle.type, v_requested_bottle.unit;
    END IF;

    v_bottle_credit := v_bottle_credit + (v_current_price * v_requested_bottle.quantity);
  END LOOP;

  v_net_total := v_gross_total - v_bottle_credit;
  IF v_net_total < 0 THEN
    RAISE EXCEPTION 'Bottle credit cannot exceed the product total';
  END IF;

  -- A zero-value sale is only valid as a genuine bottle exchange. It must not
  -- be attached to a credit account and never carries received cash.
  IF v_net_total = 0 AND (v_bottle_credit = 0 OR p_credit_customer_id IS NOT NULL) THEN
    RAISE EXCEPTION 'A zero-total sale must be an even bottle exchange';
  END IF;

  INSERT INTO public.sale_transactions (
    cashier_id, status, total, gross_total, bottle_credit, sale_date,
    cash_received, credit_customer_id
  )
  VALUES (
    auth.uid(), 'pending', v_net_total, v_gross_total, v_bottle_credit,
    CURRENT_DATE,
    CASE
      WHEN v_net_total = 0 THEN 0
      WHEN p_credit_customer_id IS NULL THEN p_cash_received
      ELSE NULL
    END,
    CASE WHEN v_net_total = 0 THEN NULL ELSE p_credit_customer_id END
  )
  RETURNING id INTO v_transaction_id;

  INSERT INTO public.sale_transaction_items (transaction_id, product_id, quantity, unit_price)
  SELECT
    v_transaction_id,
    (item->>'product_id')::uuid,
    (item->>'quantity')::integer,
    (item->>'unit_price')::decimal
  FROM jsonb_array_elements(p_items) AS item;

  INSERT INTO public.sale_transaction_bottles (transaction_id, type, unit, unit_price, quantity)
  SELECT
    v_transaction_id,
    requested.type,
    requested.unit,
    (
      SELECT listed.price
      FROM public.bottle_prices listed
      WHERE lower(listed.type) = lower(requested.type)
        AND lower(listed.unit) = lower(requested.unit)
        AND listed.is_active
      LIMIT 1
    ),
    requested.quantity
  FROM (
    SELECT
      trim(bottle->>'type') AS type,
      trim(bottle->>'unit') AS unit,
      SUM((bottle->>'quantity')::integer)::integer AS quantity
    FROM jsonb_array_elements(p_bottles) AS bottle
    GROUP BY trim(bottle->>'type'), trim(bottle->>'unit')
  ) requested;

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_create_sale(JSONB, DECIMAL, UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_create_sale(JSONB, DECIMAL, UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.manager_confirm_even_exchange(p_transaction_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale_date DATE;
  v_status TEXT;
  v_kind TEXT;
  v_total DECIMAL(10,2);
  v_gross_total DECIMAL(10,2);
  v_bottle_credit DECIMAL(10,2);
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to confirm sales';
  END IF;

  SELECT sale_date, status, kind, total, gross_total, bottle_credit
  INTO v_sale_date, v_status, v_kind, v_total, v_gross_total, v_bottle_credit
  FROM public.sale_transactions
  WHERE id = p_transaction_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale transaction not found';
  END IF;

  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'Sale transaction is not pending';
  END IF;

  IF v_kind <> 'sale'
     OR v_total <> 0
     OR v_gross_total <= 0
     OR v_bottle_credit <= 0
     OR v_gross_total <> v_bottle_credit THEN
    RAISE EXCEPTION 'Transaction is not an even bottle exchange';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.sale_transaction_items WHERE transaction_id = p_transaction_id
  ) OR NOT EXISTS (
    SELECT 1 FROM public.sale_transaction_bottles WHERE transaction_id = p_transaction_id
  ) THEN
    RAISE EXCEPTION 'Even exchange must contain products and empty bottles';
  END IF;

  INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
  SELECT product_id, quantity, quantity * unit_price, v_sale_date
  FROM public.sale_transaction_items
  WHERE transaction_id = p_transaction_id;

  UPDATE public.sale_transactions
  SET status = 'completed',
      confirmed_by = auth.uid(),
      confirmed_at = now(),
      credit_customer_id = NULL,
      payment_method = NULL
  WHERE id = p_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.manager_confirm_even_exchange(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_confirm_even_exchange(UUID) TO authenticated;
