-- Buying empty bottles back over the counter, with nothing sold.
--
-- Until now empty bottles could only ride along with a sale, where they cut the
-- amount the customer paid. In practice a customer often walks in with empties
-- and takes cash for them — that is money out of the drawer with no products
-- involved, so pos_create_sale refuses it twice over: it demands at least one
-- item, and it demands the bottle credit stay below the product total.
--
-- A bottle purchase is therefore its own transaction kind, modelled on the
-- return in 20260726010000: cash leaving the till is a fraud route, so it waits
-- for the same manager approval, and it carries a negative total so every
-- existing SUM() over sale_transactions nets it out with no further change.
-- It differs from a return in that it books no public.sales rows — no product
-- moved, so neither revenue nor units sold should shift. The empties still land
-- in public.bottles on approval through the existing
-- record_confirmed_pos_bottles trigger, which keys off status alone.

ALTER TABLE public.sale_transactions
  DROP CONSTRAINT sale_transactions_kind_check;

ALTER TABLE public.sale_transactions
  ADD CONSTRAINT sale_transactions_kind_check
  CHECK (kind IN ('sale', 'return', 'bottle_purchase'));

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

REVOKE ALL ON FUNCTION public.pos_create_bottle_purchase(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_create_bottle_purchase(JSONB) TO authenticated;

-- Same body as 20260726010000, with the return's single-method payout path
-- widened to cover bottle purchases. Both hand money back through exactly one
-- method and never touch credit; only the return books public.sales rows.
CREATE OR REPLACE FUNCTION public.manager_confirm_sale(p_transaction_id UUID, p_payments JSONB)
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
  v_customer_id UUID;
  v_customer_balance DECIMAL(12,2);
  v_credit_limit DECIMAL(12,2);
  v_credit_amount DECIMAL(12,2);
  v_payments_total DECIMAL(10,2);
  v_payment_count INTEGER;
  v_method_count INTEGER;
  v_credit_count INTEGER;
  v_payment RECORD;
  v_new_balance DECIMAL(12,2);
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to confirm sales';
  END IF;

  IF p_payments IS NULL OR jsonb_typeof(p_payments) <> 'array' OR jsonb_array_length(p_payments) = 0 THEN
    RAISE EXCEPTION 'At least one payment is required';
  END IF;

  SELECT sale_date, status, kind, total, credit_customer_id
  INTO v_sale_date, v_status, v_kind, v_total, v_customer_id
  FROM public.sale_transactions
  WHERE id = p_transaction_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale transaction not found';
  END IF;

  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'Sale transaction is not pending';
  END IF;

  SELECT
    COALESCE(SUM((payment->>'amount')::decimal), 0),
    COUNT(*),
    COUNT(DISTINCT payment->>'method'),
    COUNT(*) FILTER (WHERE payment->>'method' = 'credit'),
    COALESCE(SUM((payment->>'amount')::decimal) FILTER (WHERE payment->>'method' = 'credit'), 0)
  INTO v_payments_total, v_payment_count, v_method_count, v_credit_count, v_credit_amount
  FROM jsonb_array_elements(p_payments) AS payment;

  IF v_kind IN ('return', 'bottle_purchase') THEN
    IF v_payment_count <> 1 THEN
      RAISE EXCEPTION 'Money is paid out through exactly one method';
    END IF;

    IF (p_payments->0->>'method') NOT IN ('cash', 'seylan', 'dfcc') THEN
      RAISE EXCEPTION 'Invalid payout method';
    END IF;

    IF v_payments_total <> v_total THEN
      RAISE EXCEPTION 'Payout (%) does not match the transaction total (%)', v_payments_total, v_total;
    END IF;

    INSERT INTO public.sale_transaction_payments (transaction_id, method, amount)
    VALUES (p_transaction_id, p_payments->0->>'method', (p_payments->0->>'amount')::decimal);

    -- Negative quantity and revenue: the day's units sold and takings both
    -- reverse, and the goods come off the sold count. A bottle purchase has no
    -- items, so this inserts nothing — buying empties back is not a sale being
    -- undone, and neither revenue nor stock should move. The empties themselves
    -- are booked into public.bottles by record_confirmed_pos_bottles below.
    INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
    SELECT product_id, -quantity, -(quantity * unit_price), v_sale_date
    FROM public.sale_transaction_items
    WHERE transaction_id = p_transaction_id;

    UPDATE public.sale_transactions
    SET status = 'completed',
        confirmed_by = auth.uid(),
        confirmed_at = now(),
        payment_method = p_payments->0->>'method'
    WHERE id = p_transaction_id;

    RETURN;
  END IF;

  FOR v_payment IN
    SELECT payment->>'method' AS method, (payment->>'amount')::decimal AS amount
    FROM jsonb_array_elements(p_payments) AS payment
  LOOP
    IF v_payment.method IS NULL OR v_payment.method NOT IN ('cash', 'seylan', 'dfcc', 'credit') THEN
      RAISE EXCEPTION 'Invalid payment method';
    END IF;
    IF v_payment.amount IS NULL OR v_payment.amount <= 0 THEN
      RAISE EXCEPTION 'Payment amounts must be greater than zero';
    END IF;
  END LOOP;

  IF v_method_count <> v_payment_count THEN
    RAISE EXCEPTION 'Duplicate payment method in split';
  END IF;

  IF v_payments_total <> v_total THEN
    RAISE EXCEPTION 'Payments (%) do not add up to the bill total (%)', v_payments_total, v_total;
  END IF;

  IF v_credit_count > 0 THEN
    IF v_credit_count <> 1 OR v_payment_count > 2 THEN
      RAISE EXCEPTION 'Credit can be combined with only one cash or card method';
    END IF;
    IF v_customer_id IS NULL THEN
      RAISE EXCEPTION 'Select a credit customer before approving credit';
    END IF;
    IF v_credit_amount <= 0 OR v_credit_amount > v_total THEN
      RAISE EXCEPTION 'Invalid credit amount';
    END IF;

    SELECT outstanding_balance, credit_limit
    INTO v_customer_balance, v_credit_limit
    FROM public.credit_customers
    WHERE id = v_customer_id AND is_active
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Credit customer is not active or does not exist';
    END IF;

    v_new_balance := v_customer_balance + v_credit_amount;
    IF v_credit_limit IS NOT NULL AND v_new_balance > v_credit_limit THEN
      RAISE EXCEPTION 'Credit limit exceeded. Available credit is %', GREATEST(v_credit_limit - v_customer_balance, 0);
    END IF;

    UPDATE public.credit_customers
    SET outstanding_balance = v_new_balance, updated_at = now()
    WHERE id = v_customer_id;

    INSERT INTO public.credit_ledger_entries (
      customer_id, entry_type, amount, balance_after, sale_transaction_id, recorded_by
    ) VALUES (
      v_customer_id, 'sale', v_credit_amount, v_new_balance, p_transaction_id, auth.uid()
    );
  END IF;

  INSERT INTO public.sale_transaction_payments (transaction_id, method, amount)
  SELECT p_transaction_id, payment->>'method', (payment->>'amount')::decimal
  FROM jsonb_array_elements(p_payments) AS payment;

  INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
  SELECT product_id, quantity, quantity * unit_price, v_sale_date
  FROM public.sale_transaction_items
  WHERE transaction_id = p_transaction_id;

  UPDATE public.sale_transactions
  SET status = 'completed',
      confirmed_by = auth.uid(),
      confirmed_at = now(),
      credit_customer_id = CASE WHEN v_credit_count = 1 THEN v_customer_id ELSE NULL END,
      payment_method = CASE
        WHEN v_payment_count = 1 THEN p_payments->0->>'method'
        ELSE 'split'
      END
  WHERE id = p_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.manager_confirm_sale(UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_confirm_sale(UUID, JSONB) TO authenticated;
