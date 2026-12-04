-- Empty bottles collected during a POS sale reduce the amount the customer
-- pays, while product revenue remains gross. Prices come from the latest row
-- for each bottle type/unit in the existing public.bottles table.

ALTER TABLE public.sale_transactions
  ADD COLUMN gross_total DECIMAL(10,2),
  ADD COLUMN bottle_credit DECIMAL(10,2) NOT NULL DEFAULT 0 CHECK (bottle_credit >= 0);

UPDATE public.sale_transactions
SET gross_total = total
WHERE gross_total IS NULL;

ALTER TABLE public.sale_transactions
  ALTER COLUMN gross_total SET NOT NULL;

CREATE TABLE public.sale_transaction_bottles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES public.sale_transactions(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  unit TEXT NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL CHECK (unit_price > 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  UNIQUE (transaction_id, type, unit)
);

ALTER TABLE public.sale_transaction_bottles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Cashiers and managers can view sale bottle returns"
  ON public.sale_transaction_bottles
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sale_transactions sale_tx
      WHERE sale_tx.id = transaction_id
        AND (
          sale_tx.cashier_id = auth.uid()
          OR public.get_user_role(auth.uid()) IN ('manager', 'admin', 'super_admin')
        )
    )
  );

CREATE OR REPLACE FUNCTION public.pos_get_bottle_prices()
RETURNS TABLE(type TEXT, unit TEXT, price DECIMAL(10,2))
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT ON (lower(bottle.type), lower(bottle.unit))
    bottle.type,
    bottle.unit,
    bottle.price
  FROM public.bottles bottle
  WHERE bottle.price > 0
  ORDER BY lower(bottle.type), lower(bottle.unit), bottle.updated_at DESC, bottle.id DESC;
$$;

REVOKE ALL ON FUNCTION public.pos_get_bottle_prices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_get_bottle_prices() TO authenticated;

DROP FUNCTION IF EXISTS public.pos_create_sale(JSONB, DECIMAL, UUID);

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

    SELECT bottle.price INTO v_current_price
    FROM public.bottles bottle
    WHERE lower(bottle.type) = lower(v_requested_bottle.type)
      AND lower(bottle.unit) = lower(v_requested_bottle.unit)
      AND bottle.price > 0
    ORDER BY bottle.updated_at DESC, bottle.id DESC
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
      SELECT bottle.price
      FROM public.bottles bottle
      WHERE lower(bottle.type) = lower(requested.type)
        AND lower(bottle.unit) = lower(requested.unit)
        AND bottle.price > 0
      ORDER BY bottle.updated_at DESC, bottle.id DESC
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

CREATE OR REPLACE FUNCTION public.record_confirmed_pos_bottles()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'completed' THEN
    INSERT INTO public.bottles (
      type, unit, price, quantity, date, user_id, operation_type
    )
    SELECT
      returned.type,
      returned.unit,
      returned.unit_price,
      returned.quantity,
      NEW.sale_date,
      NEW.cashier_id,
      'add'
    FROM public.sale_transaction_bottles returned
    WHERE returned.transaction_id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER record_confirmed_pos_bottles_trigger
AFTER UPDATE OF status ON public.sale_transactions
FOR EACH ROW
EXECUTE FUNCTION public.record_confirmed_pos_bottles();
