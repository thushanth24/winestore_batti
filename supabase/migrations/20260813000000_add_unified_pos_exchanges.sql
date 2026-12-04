-- A single exchange can contain products sold, products returned, and empty
-- bottles. The transaction total is the only amount that is settled:
-- sold products - returned products - bottle credit.

ALTER TABLE public.sale_transactions
  DROP CONSTRAINT sale_transactions_kind_check;

ALTER TABLE public.sale_transactions
  ADD CONSTRAINT sale_transactions_kind_check
  CHECK (kind IN ('sale', 'return', 'bottle_purchase', 'exchange'));

ALTER TABLE public.sale_transactions
  ADD COLUMN return_total DECIMAL(10,2) NOT NULL DEFAULT 0 CHECK (return_total >= 0);

ALTER TABLE public.sale_transaction_items
  ADD COLUMN line_type TEXT NOT NULL DEFAULT 'sale' CHECK (line_type IN ('sale', 'return'));

UPDATE public.sale_transaction_items item
SET line_type = 'return'
FROM public.sale_transactions sale_tx
WHERE sale_tx.id = item.transaction_id
  AND sale_tx.kind = 'return';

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
    SELECT 1 FROM jsonb_array_elements(p_items) item
    WHERE (item->>'quantity')::integer <= 0
       OR NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = (item->>'product_id')::uuid)
  ) THEN
    RAISE EXCEPTION 'Invalid returned product or quantity';
  END IF;

  SELECT SUM((item->>'quantity')::integer * product.price)
  INTO v_refund_total
  FROM jsonb_array_elements(p_items) item
  JOIN public.products product ON product.id = (item->>'product_id')::uuid;

  INSERT INTO public.sale_transactions (
    cashier_id, kind, status, total, gross_total, return_total, bottle_credit, sale_date
  ) VALUES (
    auth.uid(), 'return', 'pending', -v_refund_total, 0, v_refund_total, 0, CURRENT_DATE
  ) RETURNING id INTO v_transaction_id;

  INSERT INTO public.sale_transaction_items (transaction_id, product_id, quantity, unit_price, line_type)
  SELECT v_transaction_id, product.id, (item->>'quantity')::integer, product.price, 'return'
  FROM jsonb_array_elements(p_items) item
  JOIN public.products product ON product.id = (item->>'product_id')::uuid;

  RETURN v_transaction_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.pos_create_exchange(
  p_sale_items JSONB DEFAULT '[]'::jsonb,
  p_return_items JSONB DEFAULT '[]'::jsonb,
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
  v_sale_total DECIMAL(10,2) := 0;
  v_return_total DECIMAL(10,2) := 0;
  v_bottle_credit DECIMAL(10,2) := 0;
  v_net_total DECIMAL(10,2);
  v_requested_bottle RECORD;
  v_current_price DECIMAL(10,2);
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('staff', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to create exchanges';
  END IF;
  IF p_sale_items IS NULL OR jsonb_typeof(p_sale_items) <> 'array'
     OR p_return_items IS NULL OR jsonb_typeof(p_return_items) <> 'array'
     OR p_bottles IS NULL OR jsonb_typeof(p_bottles) <> 'array' THEN
    RAISE EXCEPTION 'Exchange items and bottles must be arrays';
  END IF;
  IF jsonb_array_length(p_return_items) = 0 THEN
    RAISE EXCEPTION 'An exchange requires at least one returned product';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (
      SELECT item FROM jsonb_array_elements(p_sale_items) item
      UNION ALL
      SELECT item FROM jsonb_array_elements(p_return_items) item
    ) requested
    WHERE (item->>'quantity')::integer <= 0
       OR NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = (item->>'product_id')::uuid)
  ) THEN
    RAISE EXCEPTION 'Invalid exchange product or quantity';
  END IF;

  PERFORM 1
  FROM public.products product
  WHERE product.id IN (
    SELECT (item->>'product_id')::uuid FROM jsonb_array_elements(p_sale_items) item
    UNION
    SELECT (item->>'product_id')::uuid FROM jsonb_array_elements(p_return_items) item
  )
  FOR UPDATE;

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT (item->>'product_id')::uuid AS product_id,
             SUM((item->>'quantity')::integer) AS quantity
      FROM jsonb_array_elements(p_sale_items) item
      GROUP BY (item->>'product_id')::uuid
    ) sold
    JOIN public.products product ON product.id = sold.product_id
    LEFT JOIN (
      SELECT (item->>'product_id')::uuid AS product_id,
             SUM((item->>'quantity')::integer) AS quantity
      FROM jsonb_array_elements(p_return_items) item
      GROUP BY (item->>'product_id')::uuid
    ) returned ON returned.product_id = sold.product_id
    WHERE sold.quantity > product.current_stock + COALESCE(returned.quantity, 0)
  ) THEN
    RAISE EXCEPTION 'An exchanged product exceeds available stock';
  END IF;

  SELECT COALESCE(SUM((item->>'quantity')::integer * product.price), 0)
  INTO v_sale_total
  FROM jsonb_array_elements(p_sale_items) item
  JOIN public.products product ON product.id = (item->>'product_id')::uuid;

  SELECT COALESCE(SUM((item->>'quantity')::integer * product.price), 0)
  INTO v_return_total
  FROM jsonb_array_elements(p_return_items) item
  JOIN public.products product ON product.id = (item->>'product_id')::uuid;

  FOR v_requested_bottle IN
    SELECT trim(bottle->>'type') AS type,
           trim(bottle->>'unit') AS unit,
           (bottle->>'quantity')::integer AS quantity
    FROM jsonb_array_elements(p_bottles) bottle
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
    v_bottle_credit := v_bottle_credit + v_current_price * v_requested_bottle.quantity;
  END LOOP;

  v_net_total := v_sale_total - v_return_total - v_bottle_credit;
  IF p_credit_customer_id IS NOT NULL AND v_net_total <= 0 THEN
    RAISE EXCEPTION 'Credit is available only when the customer has an amount to pay';
  END IF;
  IF p_credit_customer_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.credit_customers WHERE id = p_credit_customer_id AND is_active
  ) THEN
    RAISE EXCEPTION 'Credit customer is not active or does not exist';
  END IF;

  INSERT INTO public.sale_transactions (
    cashier_id, kind, status, total, gross_total, return_total, bottle_credit,
    sale_date, cash_received, credit_customer_id
  ) VALUES (
    auth.uid(), 'exchange', 'pending', v_net_total, v_sale_total, v_return_total,
    v_bottle_credit, CURRENT_DATE,
    CASE WHEN v_net_total > 0 AND p_credit_customer_id IS NULL THEN p_cash_received ELSE NULL END,
    p_credit_customer_id
  ) RETURNING id INTO v_transaction_id;

  INSERT INTO public.sale_transaction_items (transaction_id, product_id, quantity, unit_price, line_type)
  SELECT v_transaction_id, product.id, (item->>'quantity')::integer, product.price, 'sale'
  FROM jsonb_array_elements(p_sale_items) item
  JOIN public.products product ON product.id = (item->>'product_id')::uuid;

  INSERT INTO public.sale_transaction_items (transaction_id, product_id, quantity, unit_price, line_type)
  SELECT v_transaction_id, product.id, (item->>'quantity')::integer, product.price, 'return'
  FROM jsonb_array_elements(p_return_items) item
  JOIN public.products product ON product.id = (item->>'product_id')::uuid;

  INSERT INTO public.sale_transaction_bottles (transaction_id, type, unit, unit_price, quantity)
  SELECT v_transaction_id, requested.type, requested.unit,
    (SELECT listed.price FROM public.bottle_prices listed
     WHERE lower(listed.type) = lower(requested.type)
       AND lower(listed.unit) = lower(requested.unit) AND listed.is_active LIMIT 1),
    requested.quantity
  FROM (
    SELECT trim(bottle->>'type') AS type, trim(bottle->>'unit') AS unit,
           SUM((bottle->>'quantity')::integer)::integer AS quantity
    FROM jsonb_array_elements(p_bottles) bottle
    GROUP BY trim(bottle->>'type'), trim(bottle->>'unit')
  ) requested;

  UPDATE public.products product
  SET current_stock = product.current_stock + movement.quantity,
      updated_at = now()
  FROM (
    SELECT product_id,
      SUM(CASE WHEN line_type = 'return' THEN quantity ELSE -quantity END)::integer AS quantity
    FROM public.sale_transaction_items
    WHERE transaction_id = v_transaction_id
    GROUP BY product_id
  ) movement
  WHERE product.id = movement.product_id;

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_create_exchange(JSONB, JSONB, DECIMAL, UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_create_exchange(JSONB, JSONB, DECIMAL, UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.pos_sync_exchange_operation(
  p_client_operation_id UUID,
  p_sale_items JSONB,
  p_return_items JSONB,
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
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('staff', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to record POS exchanges';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_operation_id::text, 0));
  SELECT id, cashier_id INTO v_transaction_id, v_existing_cashier
  FROM public.sale_transactions WHERE client_operation_id = p_client_operation_id;
  IF FOUND THEN
    IF v_existing_cashier <> auth.uid() THEN
      RAISE EXCEPTION 'Operation ID belongs to another cashier';
    END IF;
    RETURN v_transaction_id;
  END IF;

  v_transaction_id := public.pos_create_exchange(
    p_sale_items, p_return_items, p_cash_received, NULL, p_bottles
  );

  UPDATE public.sale_transactions
  SET client_operation_id = p_client_operation_id,
      offline_created_at = COALESCE(p_created_at, now()),
      created_at = COALESCE(p_created_at, now()),
      sale_date = (COALESCE(p_created_at, now()) AT TIME ZONE 'Asia/Colombo')::date
  WHERE id = v_transaction_id;

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_sync_exchange_operation(UUID, JSONB, JSONB, JSONB, DECIMAL, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_sync_exchange_operation(UUID, JSONB, JSONB, JSONB, DECIMAL, TIMESTAMPTZ) TO authenticated;

CREATE OR REPLACE FUNCTION public.manager_confirm_sale(p_transaction_id UUID, p_payments JSONB)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale_date DATE;
  v_status TEXT;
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

  SELECT sale_date, status, total, credit_customer_id
  INTO v_sale_date, v_status, v_total, v_customer_id
  FROM public.sale_transactions WHERE id = p_transaction_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sale transaction not found'; END IF;
  IF v_status <> 'pending' THEN RAISE EXCEPTION 'Sale transaction is not pending'; END IF;
  IF v_total = 0 THEN RAISE EXCEPTION 'Use even exchange approval for a zero-total transaction'; END IF;

  SELECT COALESCE(SUM((payment->>'amount')::decimal), 0), COUNT(*),
         COUNT(DISTINCT payment->>'method'),
         COUNT(*) FILTER (WHERE payment->>'method' = 'credit'),
         COALESCE(SUM((payment->>'amount')::decimal) FILTER (WHERE payment->>'method' = 'credit'), 0)
  INTO v_payments_total, v_payment_count, v_method_count, v_credit_count, v_credit_amount
  FROM jsonb_array_elements(p_payments) payment;

  IF v_total < 0 THEN
    IF v_payment_count <> 1 OR (p_payments->0->>'method') NOT IN ('cash', 'seylan', 'dfcc') THEN
      RAISE EXCEPTION 'A payout requires exactly one cash or card method';
    END IF;
    IF v_payments_total <> v_total THEN
      RAISE EXCEPTION 'Payout (%) does not match the transaction total (%)', v_payments_total, v_total;
    END IF;
  ELSE
    FOR v_payment IN
      SELECT payment->>'method' AS method, (payment->>'amount')::decimal AS amount
      FROM jsonb_array_elements(p_payments) payment
    LOOP
      IF v_payment.method IS NULL OR v_payment.method NOT IN ('cash', 'seylan', 'dfcc', 'credit')
         OR v_payment.amount IS NULL OR v_payment.amount <= 0 THEN
        RAISE EXCEPTION 'Invalid payment method or amount';
      END IF;
    END LOOP;
    IF v_method_count <> v_payment_count THEN RAISE EXCEPTION 'Duplicate payment method in split'; END IF;
    IF v_payments_total <> v_total THEN
      RAISE EXCEPTION 'Payments (%) do not add up to the bill total (%)', v_payments_total, v_total;
    END IF;

    IF v_credit_count > 0 THEN
      IF v_credit_count <> 1 OR v_payment_count > 2 OR v_customer_id IS NULL
         OR v_credit_amount <= 0 OR v_credit_amount > v_total THEN
        RAISE EXCEPTION 'Invalid credit payment';
      END IF;
      SELECT outstanding_balance, credit_limit INTO v_customer_balance, v_credit_limit
      FROM public.credit_customers WHERE id = v_customer_id AND is_active FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Credit customer is not active or does not exist'; END IF;
      v_new_balance := v_customer_balance + v_credit_amount;
      IF v_credit_limit IS NOT NULL AND v_new_balance > v_credit_limit THEN
        RAISE EXCEPTION 'Credit limit exceeded. Available credit is %', GREATEST(v_credit_limit - v_customer_balance, 0);
      END IF;
      UPDATE public.credit_customers SET outstanding_balance = v_new_balance, updated_at = now()
      WHERE id = v_customer_id;
      INSERT INTO public.credit_ledger_entries (
        customer_id, entry_type, amount, balance_after, sale_transaction_id, recorded_by
      ) VALUES (v_customer_id, 'sale', v_credit_amount, v_new_balance, p_transaction_id, auth.uid());
    END IF;
  END IF;

  INSERT INTO public.sale_transaction_payments (transaction_id, method, amount)
  SELECT p_transaction_id, payment->>'method', (payment->>'amount')::decimal
  FROM jsonb_array_elements(p_payments) payment;

  INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
  SELECT product_id,
    CASE WHEN line_type = 'return' THEN -quantity ELSE quantity END,
    CASE WHEN line_type = 'return' THEN -(quantity * unit_price) ELSE quantity * unit_price END,
    v_sale_date
  FROM public.sale_transaction_items WHERE transaction_id = p_transaction_id;

  UPDATE public.sale_transactions
  SET status = 'completed', confirmed_by = auth.uid(), confirmed_at = now(),
      credit_customer_id = CASE WHEN v_credit_count = 1 THEN v_customer_id ELSE NULL END,
      payment_method = CASE WHEN v_payment_count = 1 THEN p_payments->0->>'method' ELSE 'split' END
  WHERE id = p_transaction_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.manager_confirm_even_exchange(p_transaction_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale_date DATE;
  v_status TEXT;
  v_total DECIMAL(10,2);
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to confirm exchanges';
  END IF;
  SELECT sale_date, status, total INTO v_sale_date, v_status, v_total
  FROM public.sale_transactions WHERE id = p_transaction_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found'; END IF;
  IF v_status <> 'pending' OR v_total <> 0 THEN RAISE EXCEPTION 'Transaction is not an even exchange'; END IF;

  INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
  SELECT product_id,
    CASE WHEN line_type = 'return' THEN -quantity ELSE quantity END,
    CASE WHEN line_type = 'return' THEN -(quantity * unit_price) ELSE quantity * unit_price END,
    v_sale_date
  FROM public.sale_transaction_items WHERE transaction_id = p_transaction_id;

  UPDATE public.sale_transactions
  SET status = 'completed', confirmed_by = auth.uid(), confirmed_at = now(),
      credit_customer_id = NULL, payment_method = NULL
  WHERE id = p_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.manager_confirm_sale(UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_confirm_sale(UUID, JSONB) TO authenticated;
REVOKE ALL ON FUNCTION public.manager_confirm_even_exchange(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_confirm_even_exchange(UUID) TO authenticated;
