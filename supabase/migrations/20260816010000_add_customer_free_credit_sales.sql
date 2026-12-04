-- Credit sales are approval-only shop expenses. They are not customer
-- accounts and do not create balances, limits, payment rows, or ledger debt.

ALTER TABLE public.sale_transactions
  ADD COLUMN IF NOT EXISTS is_credit_sale BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS sale_transactions_pending_credit_idx
  ON public.sale_transactions (status, is_credit_sale)
  WHERE is_credit_sale;

CREATE OR REPLACE FUNCTION public.pos_request_credit_sale(
  p_sale_items JSONB,
  p_return_items JSONB DEFAULT '[]'::jsonb,
  p_bottles JSONB DEFAULT '[]'::jsonb
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_transaction_id UUID;
  v_total DECIMAL(10,2);
BEGIN
  IF p_return_items IS NULL OR jsonb_typeof(p_return_items) <> 'array' THEN
    RAISE EXCEPTION 'Return items must be an array';
  END IF;

  IF jsonb_array_length(p_return_items) > 0 THEN
    v_transaction_id := public.pos_create_exchange(
      p_sale_items,
      p_return_items,
      NULL,
      NULL,
      p_bottles
    );
  ELSE
    v_transaction_id := public.pos_create_sale(
      p_sale_items,
      NULL,
      NULL,
      p_bottles
    );
  END IF;

  SELECT total INTO v_total
  FROM public.sale_transactions
  WHERE id = v_transaction_id;

  IF v_total <= 0 THEN
    RAISE EXCEPTION 'Credit approval requires a positive bill total';
  END IF;

  UPDATE public.sale_transactions
  SET is_credit_sale = TRUE,
      cash_received = NULL,
      credit_customer_id = NULL
  WHERE id = v_transaction_id;

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_request_credit_sale(JSONB, JSONB, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_request_credit_sale(JSONB, JSONB, JSONB) TO authenticated;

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

  SELECT sale_date, status, total, is_credit_sale
  INTO v_sale_date, v_status, v_total, v_is_credit_sale
  FROM public.sale_transactions
  WHERE id = p_transaction_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Sale transaction not found'; END IF;
  IF v_status <> 'pending' THEN RAISE EXCEPTION 'Sale transaction is not pending'; END IF;
  IF NOT v_is_credit_sale OR v_total <= 0 THEN
    RAISE EXCEPTION 'Transaction is not a credit sale';
  END IF;

  INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
  SELECT
    product_id,
    CASE WHEN line_type = 'return' THEN -quantity ELSE quantity END,
    CASE WHEN line_type = 'return' THEN -(quantity * unit_price) ELSE quantity * unit_price END,
    v_sale_date
  FROM public.sale_transaction_items
  WHERE transaction_id = p_transaction_id;

  INSERT INTO public.other_expense_entries (
    expense_date, label, amount, user_id
  ) VALUES (
    v_sale_date, 'Credit', v_total, auth.uid()
  );

  UPDATE public.sale_transactions
  SET status = 'completed',
      confirmed_by = auth.uid(),
      confirmed_at = now(),
      credit_customer_id = NULL,
      payment_method = 'credit'
  WHERE id = p_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.manager_approve_credit_sale(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_approve_credit_sale(UUID) TO authenticated;

COMMENT ON COLUMN public.sale_transactions.is_credit_sale IS
  'True when POS requested customer-free credit approval; approval records the bill total as a Credit expense.';
