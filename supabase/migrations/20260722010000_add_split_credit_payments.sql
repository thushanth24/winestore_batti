-- Allow one credit-account repayment receipt to contain cash plus one card.
-- Keep the breakdown on a single ledger row so the customer balance changes
-- once and the activity screen shows one coherent collection event.

ALTER TABLE public.credit_ledger_entries
  ADD COLUMN payment_breakdown JSONB;

-- Preserve existing single-method repayments in the new breakdown format
-- before enforcing the non-null payment constraint below.
UPDATE public.credit_ledger_entries
SET payment_breakdown = jsonb_build_array(
  jsonb_build_object('method', payment_method, 'amount', amount)
)
WHERE entry_type = 'payment';

ALTER TABLE public.credit_ledger_entries
  DROP CONSTRAINT IF EXISTS credit_ledger_entries_payment_method_check;

ALTER TABLE public.credit_ledger_entries
  ADD CONSTRAINT credit_ledger_entries_payment_method_check
  CHECK (payment_method IN ('cash', 'seylan', 'dfcc', 'split'));

ALTER TABLE public.credit_ledger_entries
  ADD CONSTRAINT credit_ledger_entries_payment_breakdown_check
  CHECK (
    (entry_type = 'sale' AND payment_breakdown IS NULL)
    OR
    (entry_type = 'payment' AND payment_breakdown IS NOT NULL AND jsonb_typeof(payment_breakdown) = 'array')
  );

DROP FUNCTION IF EXISTS public.manager_record_credit_payment(UUID, DECIMAL, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.manager_record_credit_payment(
  p_customer_id UUID,
  p_payments JSONB,
  p_note TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_balance DECIMAL(12,2);
  v_new_balance DECIMAL(12,2);
  v_total DECIMAL(12,2);
  v_payment_count INTEGER;
  v_method_count INTEGER;
  v_cash_count INTEGER;
  v_card_count INTEGER;
  v_entry_id UUID;
  v_payment RECORD;
  v_summary_method TEXT;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to record credit payments';
  END IF;

  IF p_payments IS NULL OR jsonb_typeof(p_payments) <> 'array' OR jsonb_array_length(p_payments) = 0 THEN
    RAISE EXCEPTION 'At least one payment is required';
  END IF;

  SELECT
    COALESCE(SUM((payment->>'amount')::decimal), 0),
    COUNT(*),
    COUNT(DISTINCT payment->>'method'),
    COUNT(*) FILTER (WHERE payment->>'method' = 'cash'),
    COUNT(*) FILTER (WHERE payment->>'method' IN ('seylan', 'dfcc'))
  INTO v_total, v_payment_count, v_method_count, v_cash_count, v_card_count
  FROM jsonb_array_elements(p_payments) AS payment;

  IF v_payment_count > 2 OR v_method_count <> v_payment_count THEN
    RAISE EXCEPTION 'Use one method or cash plus one card';
  END IF;

  FOR v_payment IN
    SELECT payment->>'method' AS method, (payment->>'amount')::decimal AS amount
    FROM jsonb_array_elements(p_payments) AS payment
  LOOP
    IF v_payment.method NOT IN ('cash', 'seylan', 'dfcc') THEN
      RAISE EXCEPTION 'Invalid payment method';
    END IF;
    IF v_payment.amount IS NULL OR v_payment.amount <= 0 THEN
      RAISE EXCEPTION 'Payment amounts must be greater than zero';
    END IF;
  END LOOP;

  IF v_payment_count = 2 AND (v_cash_count <> 1 OR v_card_count <> 1) THEN
    RAISE EXCEPTION 'Combined payment must contain cash plus one card';
  END IF;

  SELECT outstanding_balance INTO v_balance
  FROM public.credit_customers
  WHERE id = p_customer_id AND is_active
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Credit customer is not active or does not exist';
  END IF;

  IF v_total <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero';
  END IF;

  IF v_total > v_balance THEN
    RAISE EXCEPTION 'Payment cannot exceed outstanding balance (%)', v_balance;
  END IF;

  v_new_balance := v_balance - v_total;
  v_summary_method := CASE
    WHEN v_payment_count = 1 THEN p_payments->0->>'method'
    ELSE 'split'
  END;

  UPDATE public.credit_customers
  SET outstanding_balance = v_new_balance, updated_at = now()
  WHERE id = p_customer_id;

  INSERT INTO public.credit_ledger_entries (
    customer_id, entry_type, amount, balance_after, payment_method,
    payment_breakdown, note, recorded_by
  ) VALUES (
    p_customer_id, 'payment', v_total, v_new_balance, v_summary_method,
    p_payments, NULLIF(trim(p_note), ''), auth.uid()
  )
  RETURNING id INTO v_entry_id;

  RETURN v_entry_id;
END;
$$;

REVOKE ALL ON FUNCTION public.manager_record_credit_payment(UUID, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_record_credit_payment(UUID, JSONB, TEXT) TO authenticated;
