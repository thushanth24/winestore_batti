-- Customer-free credit is a sale settlement classification, not an expense.
-- Keep the completed sale in revenue and classify its unpaid total as credit.

INSERT INTO public.sale_transaction_payments (transaction_id, method, amount)
SELECT transaction.id, 'credit', transaction.total
FROM public.sale_transactions transaction
WHERE transaction.status = 'completed'
  AND transaction.is_credit_sale
  AND transaction.total > 0
  AND NOT EXISTS (
    SELECT 1
    FROM public.sale_transaction_payments payment
    WHERE payment.transaction_id = transaction.id
      AND payment.method = 'credit'
  )
ON CONFLICT (transaction_id, method) DO NOTHING;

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
  FROM public.sale_transactions
  WHERE id = p_transaction_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Sale transaction not found'; END IF;
  IF v_status <> 'pending' THEN RAISE EXCEPTION 'Sale transaction is not pending'; END IF;
  IF NOT v_is_credit_sale OR v_total <= 0 THEN RAISE EXCEPTION 'Transaction is not a credit sale'; END IF;

  v_sale_date := public.resolve_open_business_date(v_sale_date);
  UPDATE public.sale_transactions SET sale_date = v_sale_date WHERE id = p_transaction_id;

  INSERT INTO public.sale_transaction_payments (transaction_id, method, amount)
  VALUES (p_transaction_id, 'credit', v_total);

  INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
  SELECT product_id,
    CASE WHEN line_type = 'return' THEN -quantity ELSE quantity END,
    CASE WHEN line_type = 'return' THEN -(quantity * unit_price) ELSE quantity * unit_price END,
    v_sale_date
  FROM public.sale_transaction_items
  WHERE transaction_id = p_transaction_id;

  UPDATE public.sale_transactions
  SET status = 'completed',
      confirmed_by = auth.uid(),
      confirmed_at = now(),
      credit_customer_id = NULL,
      payment_method = 'credit'
  WHERE id = p_transaction_id;
END;
$$;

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
  FROM public.other_expense_entries
  WHERE expense_date = p_close_date
    AND label <> 'Credit';

  SELECT COALESCE(SUM(amount), 0) INTO v_income
  FROM public.other_income_entries
  WHERE income_date = p_close_date;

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

REVOKE ALL ON FUNCTION public.manager_approve_credit_sale(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_approve_credit_sale(UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.manager_close_sales_day(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_close_sales_day(DATE) TO authenticated;

COMMENT ON COLUMN public.sale_transactions.is_credit_sale IS
  'True when POS requested customer-free credit approval; approval classifies the unpaid bill total as credit sales.';
