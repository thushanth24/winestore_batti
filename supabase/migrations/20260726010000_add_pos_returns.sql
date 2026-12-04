-- Product returns. A cashier scans the returned goods into the cart and hits
-- Return, which lands a pending transaction just like a sale — a refund is a
-- till-fraud route, so it gets the same manager approval. The distinguishing
-- feature is sign: a return carries a negative total, books negative rows into
-- public.sales, and records a negative payment. Every existing SUM() over those
-- tables (day close, dashboard, reports) therefore nets the refund out with no
-- further change.

ALTER TABLE public.sale_transactions
  ADD COLUMN kind TEXT NOT NULL DEFAULT 'sale' CHECK (kind IN ('sale', 'return'));

-- A refund is money leaving the drawer, so the day's cash line must be able to
-- go down. Zero is still meaningless either way.
ALTER TABLE public.sale_transaction_payments
  DROP CONSTRAINT sale_transaction_payments_amount_check;

ALTER TABLE public.sale_transaction_payments
  ADD CONSTRAINT sale_transaction_payments_amount_check CHECK (amount <> 0);

-- Items are stored with the quantity actually handed back (positive); `kind`
-- carries the direction. Keeps the manager's review card readable.
CREATE OR REPLACE FUNCTION public.pos_create_return(p_items JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_transaction_id UUID;
  v_refund_total DECIMAL(10,2);
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('staff', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to create returns';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one returned item is required';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_items) AS item
    WHERE (item->>'quantity')::integer <= 0
       OR (item->>'unit_price')::decimal <= 0
  ) THEN
    RAISE EXCEPTION 'Returned quantities and prices must be greater than zero';
  END IF;

  SELECT COALESCE(SUM((item->>'quantity')::integer * (item->>'unit_price')::decimal), 0)
  INTO v_refund_total
  FROM jsonb_array_elements(p_items) AS item;

  IF v_refund_total <= 0 THEN
    RAISE EXCEPTION 'Refund total must be greater than zero';
  END IF;

  INSERT INTO public.sale_transactions (
    cashier_id, kind, status, total, gross_total, bottle_credit, sale_date
  )
  VALUES (
    auth.uid(), 'return', 'pending', -v_refund_total, -v_refund_total, 0, CURRENT_DATE
  )
  RETURNING id INTO v_transaction_id;

  INSERT INTO public.sale_transaction_items (transaction_id, product_id, quantity, unit_price)
  SELECT
    v_transaction_id,
    (item->>'product_id')::uuid,
    (item->>'quantity')::integer,
    (item->>'unit_price')::decimal
  FROM jsonb_array_elements(p_items) AS item;

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_create_return(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_create_return(JSONB) TO authenticated;

-- Same body as 20260722030000 with a return branch bolted on ahead of the sale
-- path. A return takes exactly one refund method, no credit, and books negative
-- quantity and revenue so stock reports and revenue both reverse.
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

  IF v_kind = 'return' THEN
    IF v_payment_count <> 1 THEN
      RAISE EXCEPTION 'A return is refunded through exactly one method';
    END IF;

    IF (p_payments->0->>'method') NOT IN ('cash', 'seylan', 'dfcc') THEN
      RAISE EXCEPTION 'Invalid refund method';
    END IF;

    IF v_payments_total <> v_total THEN
      RAISE EXCEPTION 'Refund (%) does not match the return total (%)', v_payments_total, v_total;
    END IF;

    INSERT INTO public.sale_transaction_payments (transaction_id, method, amount)
    VALUES (p_transaction_id, p_payments->0->>'method', (p_payments->0->>'amount')::decimal);

    -- Negative quantity and revenue: the day's units sold and takings both
    -- reverse, and the goods come off the sold count.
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
