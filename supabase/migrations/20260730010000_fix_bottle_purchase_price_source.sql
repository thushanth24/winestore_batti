-- pos_create_bottle_purchase priced empties off public.bottles, the stock
-- ledger. 20260726000000 moved that job to public.bottle_prices — the ledger
-- only gains a row for a type once one has actually been recorded, so a type
-- nobody has collected yet has no price there and the payout fails with
-- "Bottle price not found". Gal is the live example: the old zero-quantity seed
-- row was deleted by that same migration and the list now carries unit
-- 'Bottle', so ('Gal','Bottle') is absent from the ledger entirely.
--
-- Where a ledger row does exist the bug is quieter but worse: the payout used
-- that historical price instead of the one the picker showed the cashier, so
-- the cash handed over could disagree with the screen.
--
-- Same body as 20260730000000 apart from the two price lookups, which now
-- resolve against the active price list exactly as pos_create_sale does.

CREATE OR REPLACE FUNCTION public.pos_create_bottle_purchase(p_bottles JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_transaction_id UUID;
  v_bottle_credit DECIMAL(10,2) := 0;
  v_requested_bottle RECORD;
  v_current_price DECIMAL(10,2);
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('staff', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to buy empty bottles';
  END IF;

  IF p_bottles IS NULL OR jsonb_typeof(p_bottles) <> 'array' OR jsonb_array_length(p_bottles) = 0 THEN
    RAISE EXCEPTION 'At least one empty bottle is required';
  END IF;

  -- Prices are read from the till-side list rather than trusted from the
  -- client, exactly as pos_create_sale does for a sale's bottle credit.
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

  IF v_bottle_credit <= 0 THEN
    RAISE EXCEPTION 'Bottle payout must be greater than zero';
  END IF;

  -- gross_total 0: nothing was sold. bottle_credit stays positive (its CHECK
  -- requires it) and total carries the negative sign, like a return.
  INSERT INTO public.sale_transactions (
    cashier_id, kind, status, total, gross_total, bottle_credit, sale_date
  )
  VALUES (
    auth.uid(), 'bottle_purchase', 'pending', -v_bottle_credit, 0, v_bottle_credit, CURRENT_DATE
  )
  RETURNING id INTO v_transaction_id;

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

REVOKE ALL ON FUNCTION public.pos_create_bottle_purchase(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_create_bottle_purchase(JSONB) TO authenticated;
