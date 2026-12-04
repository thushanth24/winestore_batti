-- A POS business day is not always the same as the wall-clock calendar day.
-- Once a manager cashes up, every later/delayed transaction is routed to the
-- next open business date and the closed report becomes immutable.

CREATE TABLE IF NOT EXISTS public.business_day_closures (
  business_date DATE PRIMARY KEY,
  next_business_date DATE NOT NULL,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_by UUID NOT NULL REFERENCES auth.users(id),
  cash_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  seylan_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  dfcc_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  expense_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  other_income_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  CHECK (next_business_date > business_date)
);

CREATE INDEX IF NOT EXISTS business_day_closures_closed_at_idx
  ON public.business_day_closures (closed_at DESC);

ALTER TABLE public.business_day_closures ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Managers can view business day closures" ON public.business_day_closures;
CREATE POLICY "Managers can view business day closures"
  ON public.business_day_closures FOR SELECT TO authenticated
  USING (public.get_user_role(auth.uid()) IN ('manager', 'admin', 'super_admin'));

-- Every close and every date assignment takes the same transaction lock. If a
-- sale reaches the database during cash-up, it is deterministically either
-- included before the cutoff or routed after it; it cannot slip between them.
CREATE OR REPLACE FUNCTION public.resolve_open_business_date(p_requested_date DATE DEFAULT NULL)
RETURNS DATE
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_date DATE := COALESCE(
    p_requested_date,
    (now() AT TIME ZONE 'Asia/Colombo')::date
  );
  v_next DATE;
  v_hops INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));

  LOOP
    SELECT next_business_date INTO v_next
    FROM public.business_day_closures
    WHERE business_date = v_date;

    EXIT WHEN NOT FOUND;
    v_date := v_next;
    v_hops := v_hops + 1;
    IF v_hops > 370 THEN
      RAISE EXCEPTION 'Business-day closure chain is invalid';
    END IF;
  END LOOP;

  RETURN v_date;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_open_business_date(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_open_business_date(DATE) TO authenticated;

CREATE OR REPLACE FUNCTION public.route_sale_transaction_business_date()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_requested_date DATE;
BEGIN
  v_requested_date := CASE
    WHEN TG_OP = 'INSERT' THEN
      (COALESCE(NEW.offline_created_at, NEW.created_at, now()) AT TIME ZONE 'Asia/Colombo')::date
    ELSE NEW.sale_date
  END;
  NEW.sale_date := public.resolve_open_business_date(v_requested_date);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS route_sale_transaction_business_date ON public.sale_transactions;
CREATE TRIGGER route_sale_transaction_business_date
  BEFORE INSERT OR UPDATE OF sale_date ON public.sale_transactions
  FOR EACH ROW EXECUTE FUNCTION public.route_sale_transaction_business_date();

CREATE OR REPLACE FUNCTION public.route_other_expense_business_date()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.expense_date := public.resolve_open_business_date(NEW.expense_date);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS route_other_expense_business_date ON public.other_expense_entries;
CREATE TRIGGER route_other_expense_business_date
  BEFORE INSERT OR UPDATE OF expense_date ON public.other_expense_entries
  FOR EACH ROW EXECUTE FUNCTION public.route_other_expense_business_date();

CREATE OR REPLACE FUNCTION public.route_other_income_business_date()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.income_date := public.resolve_open_business_date(NEW.income_date);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS route_other_income_business_date ON public.other_income_entries;
CREATE TRIGGER route_other_income_business_date
  BEFORE INSERT OR UPDATE OF income_date ON public.other_income_entries
  FOR EACH ROW EXECUTE FUNCTION public.route_other_income_business_date();

CREATE OR REPLACE FUNCTION public.manager_close_sales_day(p_close_date DATE)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_moved INTEGER := 0;
  v_next_date DATE;
  v_cash NUMERIC(12,2) := 0;
  v_seylan NUMERIC(12,2) := 0;
  v_dfcc NUMERIC(12,2) := 0;
  v_expenses NUMERIC(12,2) := 0;
  v_income NUMERIC(12,2) := 0;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Only managers can close the sales day';
  END IF;
  IF p_close_date IS NULL THEN RAISE EXCEPTION 'A close date is required'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));

  IF EXISTS (
    SELECT 1 FROM public.business_day_closures WHERE business_date = p_close_date
  ) THEN
    RAISE EXCEPTION 'Business day % is already closed', p_close_date;
  END IF;

  v_next_date := public.resolve_open_business_date(p_close_date + 1);

  SELECT
    COALESCE(SUM(payment.amount) FILTER (WHERE payment.method = 'cash'), 0),
    COALESCE(SUM(payment.amount) FILTER (WHERE payment.method = 'seylan'), 0),
    COALESCE(SUM(payment.amount) FILTER (WHERE payment.method = 'dfcc'), 0)
  INTO v_cash, v_seylan, v_dfcc
  FROM public.sale_transaction_payments payment
  JOIN public.sale_transactions sale_tx ON sale_tx.id = payment.transaction_id
  WHERE sale_tx.status = 'completed'
    AND sale_tx.sale_date = p_close_date;

  SELECT COALESCE(SUM(amount), 0) INTO v_expenses
  FROM public.other_expense_entries WHERE expense_date = p_close_date;

  SELECT COALESCE(SUM(amount), 0) INTO v_income
  FROM public.other_income_entries WHERE income_date = p_close_date;

  INSERT INTO public.business_day_closures (
    business_date, next_business_date, closed_by,
    cash_total, seylan_total, dfcc_total, expense_total, other_income_total
  ) VALUES (
    p_close_date, v_next_date, auth.uid(),
    v_cash + v_income - v_expenses, v_seylan, v_dfcc, v_expenses, v_income
  );

  UPDATE public.sale_transactions
  SET sale_date = v_next_date
  WHERE status = 'pending'
    AND sale_date <= p_close_date;

  GET DIAGNOSTICS v_moved = ROW_COUNT;
  RETURN v_moved;
END;
$$;

REVOKE ALL ON FUNCTION public.manager_close_sales_day(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_close_sales_day(DATE) TO authenticated;

CREATE OR REPLACE FUNCTION public.manager_get_business_day_status()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_calendar_date DATE := (now() AT TIME ZONE 'Asia/Colombo')::date;
  v_active_date DATE;
  v_closed_dates JSONB;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to view business-day status';
  END IF;

  v_active_date := public.resolve_open_business_date(v_calendar_date);
  SELECT COALESCE(jsonb_agg(recent.business_date ORDER BY recent.business_date DESC), '[]'::jsonb)
  INTO v_closed_dates
  FROM (
    SELECT business_date
    FROM public.business_day_closures
    ORDER BY business_date DESC
    LIMIT 60
  ) recent;

  RETURN jsonb_build_object(
    'calendar_date', v_calendar_date,
    'active_business_date', v_active_date,
    'closed_dates', v_closed_dates
  );
END;
$$;

REVOKE ALL ON FUNCTION public.manager_get_business_day_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_get_business_day_status() TO authenticated;

-- Approval functions take the cutoff lock before locking a bill. This uses the
-- same lock order as day closing and prevents a concurrent approval/close from
-- deadlocking or writing its related rows to the wrong business date.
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

  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  SELECT sale_date, status, total, credit_customer_id
  INTO v_sale_date, v_status, v_total, v_customer_id
  FROM public.sale_transactions WHERE id = p_transaction_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sale transaction not found'; END IF;
  IF v_status <> 'pending' THEN RAISE EXCEPTION 'Sale transaction is not pending'; END IF;
  IF v_total = 0 THEN RAISE EXCEPTION 'Use even exchange approval for a zero-total transaction'; END IF;

  v_sale_date := public.resolve_open_business_date(v_sale_date);
  UPDATE public.sale_transactions SET sale_date = v_sale_date WHERE id = p_transaction_id;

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
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  SELECT sale_date, status, total INTO v_sale_date, v_status, v_total
  FROM public.sale_transactions WHERE id = p_transaction_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found'; END IF;
  IF v_status <> 'pending' OR v_total <> 0 THEN RAISE EXCEPTION 'Transaction is not an even exchange'; END IF;

  v_sale_date := public.resolve_open_business_date(v_sale_date);
  UPDATE public.sale_transactions SET sale_date = v_sale_date WHERE id = p_transaction_id;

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

CREATE OR REPLACE FUNCTION public.manager_approve_credit_sale(p_transaction_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale_date DATE;
  v_status TEXT;
  v_total DECIMAL(10,2);
  v_is_credit_sale BOOLEAN;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to approve credit sales';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  SELECT sale_date, status, total, is_credit_sale
  INTO v_sale_date, v_status, v_total, v_is_credit_sale
  FROM public.sale_transactions WHERE id = p_transaction_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sale transaction not found'; END IF;
  IF v_status <> 'pending' THEN RAISE EXCEPTION 'Sale transaction is not pending'; END IF;
  IF NOT v_is_credit_sale OR v_total <= 0 THEN RAISE EXCEPTION 'Transaction is not a credit sale'; END IF;

  v_sale_date := public.resolve_open_business_date(v_sale_date);
  UPDATE public.sale_transactions SET sale_date = v_sale_date WHERE id = p_transaction_id;

  INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
  SELECT product_id,
    CASE WHEN line_type = 'return' THEN -quantity ELSE quantity END,
    CASE WHEN line_type = 'return' THEN -(quantity * unit_price) ELSE quantity * unit_price END,
    v_sale_date
  FROM public.sale_transaction_items WHERE transaction_id = p_transaction_id;

  INSERT INTO public.other_expense_entries (expense_date, label, amount, user_id)
  VALUES (v_sale_date, 'Credit', v_total, auth.uid());

  UPDATE public.sale_transactions
  SET status = 'completed', confirmed_by = auth.uid(), confirmed_at = now(),
      credit_customer_id = NULL, payment_method = 'credit'
  WHERE id = p_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.manager_confirm_sale(UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_confirm_sale(UUID, JSONB) TO authenticated;
REVOKE ALL ON FUNCTION public.manager_confirm_even_exchange(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_confirm_even_exchange(UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.manager_approve_credit_sale(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_approve_credit_sale(UUID) TO authenticated;

COMMENT ON TABLE public.business_day_closures IS
  'Immutable POS cash-up cutoffs. Transactions targeting a closed date are routed to the next open business date.';
