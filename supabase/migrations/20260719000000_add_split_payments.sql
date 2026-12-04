-- A bill can be settled with more than one method (e.g. part cash, remainder on
-- a bank card machine). Record each portion in a payments child table; the
-- per-method amounts are the source of truth for cash-drawer and bank
-- reconciliation. sale_transactions.payment_method stays as a quick-glance
-- label ('split' when more than one method was used).

CREATE TABLE public.sale_transaction_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES public.sale_transactions(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('cash', 'seylan', 'dfcc')),
  amount DECIMAL(10,2) NOT NULL CHECK (amount > 0),
  UNIQUE (transaction_id, method)
);

CREATE INDEX idx_sale_transaction_payments_transaction_id
  ON public.sale_transaction_payments (transaction_id);

ALTER TABLE public.sale_transaction_payments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Cashiers and managers can view sale transaction payments"
  ON public.sale_transaction_payments
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sale_transactions st
      WHERE st.id = transaction_id
        AND (st.cashier_id = auth.uid() OR public.get_user_role(auth.uid()) IN ('manager', 'admin', 'super_admin'))
    )
  );

-- Sales confirmed before this migration carry a single payment_method; backfill
-- them so per-method reports can read only the payments table.
INSERT INTO public.sale_transaction_payments (transaction_id, method, amount)
SELECT id, payment_method, total
FROM public.sale_transactions
WHERE payment_method IN ('cash', 'seylan', 'dfcc')
  AND total > 0;

ALTER TABLE public.sale_transactions
  DROP CONSTRAINT sale_transactions_payment_method_check;

ALTER TABLE public.sale_transactions
  ADD CONSTRAINT sale_transactions_payment_method_check
  CHECK (payment_method IN ('cash', 'seylan', 'dfcc', 'split'));

-- Recreate manager_confirm_sale taking the payment breakdown as a JSONB array
-- of {method, amount}. Drop the old single-method signature so there is no
-- ambiguous overload.
DROP FUNCTION IF EXISTS public.manager_confirm_sale(UUID, TEXT);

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
  v_payments_total DECIMAL(10,2);
  v_payment_count INTEGER;
  v_method_count INTEGER;
  v_payment RECORD;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to confirm sales';
  END IF;

  IF p_payments IS NULL OR jsonb_typeof(p_payments) <> 'array' OR jsonb_array_length(p_payments) = 0 THEN
    RAISE EXCEPTION 'At least one payment is required';
  END IF;

  SELECT sale_date, status, total INTO v_sale_date, v_status, v_total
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
    COALESCE(SUM((p->>'amount')::decimal), 0),
    COUNT(*),
    COUNT(DISTINCT p->>'method')
  INTO v_payments_total, v_payment_count, v_method_count
  FROM jsonb_array_elements(p_payments) AS p;

  FOR v_payment IN
    SELECT p->>'method' AS method, (p->>'amount')::decimal AS amount
    FROM jsonb_array_elements(p_payments) AS p
  LOOP
    IF v_payment.method IS NULL OR v_payment.method NOT IN ('cash', 'seylan', 'dfcc') THEN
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

  INSERT INTO public.sale_transaction_payments (transaction_id, method, amount)
  SELECT p_transaction_id, p->>'method', (p->>'amount')::decimal
  FROM jsonb_array_elements(p_payments) AS p;

  INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
  SELECT product_id, quantity, quantity * unit_price, v_sale_date
  FROM public.sale_transaction_items
  WHERE transaction_id = p_transaction_id;

  UPDATE public.sale_transactions
  SET status = 'completed',
      confirmed_by = auth.uid(),
      confirmed_at = now(),
      payment_method = CASE
        WHEN v_payment_count = 1 THEN p_payments->0->>'method'
        ELSE 'split'
      END
  WHERE id = p_transaction_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.manager_confirm_sale(UUID, JSONB) TO authenticated;
