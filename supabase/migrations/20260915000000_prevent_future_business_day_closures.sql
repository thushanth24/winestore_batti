-- A second close on the same calendar day used to advance the active business
-- date and then close that future date. Keep catch-up closes for past dates,
-- but never allow a manager to close a date that has not started in Colombo.

CREATE OR REPLACE FUNCTION public.manager_close_sales_day(p_close_date DATE)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_moved INTEGER := 0;
  v_calendar_date DATE := (now() AT TIME ZONE 'Asia/Colombo')::date;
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

  IF p_close_date > v_calendar_date THEN
    RAISE EXCEPTION 'Business day % cannot be closed before that date starts', p_close_date;
  END IF;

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

REVOKE ALL ON FUNCTION public.manager_close_sales_day(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_close_sales_day(DATE) TO authenticated;

