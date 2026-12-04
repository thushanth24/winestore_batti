-- The POS bottle picker read its price list straight off public.bottles, the
-- stock ledger. That made "retire a bottle type" impossible: the completion
-- trigger (record_confirmed_pos_bottles) writes a priced ledger row for every
-- bottle collected, so a discontinued type reappears in the picker as soon as
-- it has any collection history — deleting the seed row is not enough.
--
-- Split the two concerns. public.bottles stays the ledger; public.bottle_prices
-- becomes the editable list of what cashiers may collect. Retiring a type is
-- now a flag, and the ledger's history is left untouched.

CREATE TABLE public.bottle_prices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type TEXT NOT NULL,
  unit TEXT NOT NULL,
  price DECIMAL(10,2) NOT NULL CHECK (price > 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Case-insensitive, matching how pos_create_sale resolves an incoming return.
CREATE UNIQUE INDEX bottle_prices_type_unit_key
  ON public.bottle_prices (lower(type), lower(unit));

CREATE TRIGGER update_bottle_prices_updated_at
BEFORE UPDATE ON public.bottle_prices
FOR EACH ROW
EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.bottle_prices ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can view bottle prices"
  ON public.bottle_prices
  FOR SELECT TO authenticated
  USING (true);

CREATE POLICY "Managers and above can manage bottle prices"
  ON public.bottle_prices
  FOR ALL TO authenticated
  USING (public.get_user_role(auth.uid()) IN ('manager', 'admin', 'super_admin'))
  WITH CHECK (public.get_user_role(auth.uid()) IN ('manager', 'admin', 'super_admin'));

-- The list the shop actually collects. Unit is generic because these labels
-- already identify the bottle on their own.
INSERT INTO public.bottle_prices (type, unit, price, sort_order) VALUES
  ('Lion',     'Bottle', 100.00, 1),
  ('VA Royal', 'Bottle',  60.00, 2),
  ('DCSL 750', 'Bottle',  60.00, 3),
  ('Heineken', 'Bottle', 100.00, 4),
  ('Gal',      'Bottle',  20.00, 5),
  ('DCSL 500', 'Bottle',  30.00, 6),
  ('GL 180',   'Bottle',   8.00, 7);

-- Drop the price-only seed rows from 20260722050000. Rows with stock are left
-- alone; they are collection history, not price entries.
DELETE FROM public.bottles
WHERE quantity = 0
  AND (lower(type), lower(unit)) IN (
    ('lion beer', '750ml'),
    ('dcsl large', '750ml'),
    ('dcsl small', '375ml'),
    ('dcsl beer', '750ml'),
    ('heineken beer', '625ml'),
    ('royal sake', '12.5'),
    ('gal', '1l'),
    ('anchor beer', '625ml'),
    ('carlsberg beer', '625ml'),
    ('wine bottle', '750ml')
  );

CREATE OR REPLACE FUNCTION public.pos_get_bottle_prices()
RETURNS TABLE(type TEXT, unit TEXT, price DECIMAL(10,2))
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    listed.type,
    listed.unit,
    listed.price
  FROM public.bottle_prices listed
  WHERE listed.is_active
  ORDER BY listed.sort_order, listed.type;
$$;

REVOKE ALL ON FUNCTION public.pos_get_bottle_prices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_get_bottle_prices() TO authenticated;

-- Same body as 20260722040000 apart from the two price lookups, which now
-- resolve against the active price list instead of the ledger.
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
  IF v_net_total <= 0 THEN
    RAISE EXCEPTION 'Bottle credit must be less than the product total';
  END IF;

  INSERT INTO public.sale_transactions (
    cashier_id, status, total, gross_total, bottle_credit, sale_date,
    cash_received, credit_customer_id
  )
  VALUES (
    auth.uid(), 'pending', v_net_total, v_gross_total, v_bottle_credit,
    CURRENT_DATE,
    CASE WHEN p_credit_customer_id IS NULL THEN p_cash_received ELSE NULL END,
    p_credit_customer_id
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
