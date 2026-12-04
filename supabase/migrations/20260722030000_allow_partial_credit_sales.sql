-- A manager may put part of a bill on the selected customer's credit account
-- and collect the remainder through exactly one cash/card method.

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
