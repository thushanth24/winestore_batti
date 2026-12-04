-- Lightweight customer-credit accounts for the small set of regular Regal
-- customers. Product sales and later repayments are separate ledger events so
-- collecting an old balance never inflates product revenue.

CREATE TABLE public.credit_customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  phone TEXT,
  credit_limit DECIMAL(12,2) CHECK (credit_limit IS NULL OR credit_limit >= 0),
  outstanding_balance DECIMAL(12,2) NOT NULL DEFAULT 0 CHECK (outstanding_balance >= 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX credit_customers_active_name_key
  ON public.credit_customers (lower(name))
  WHERE is_active;

ALTER TABLE public.sale_transactions
  ADD COLUMN credit_customer_id UUID REFERENCES public.credit_customers(id);

CREATE TABLE public.credit_ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES public.credit_customers(id),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('sale', 'payment')),
  amount DECIMAL(12,2) NOT NULL CHECK (amount > 0),
  balance_after DECIMAL(12,2) NOT NULL CHECK (balance_after >= 0),
  sale_transaction_id UUID REFERENCES public.sale_transactions(id),
  payment_method TEXT CHECK (payment_method IN ('cash', 'seylan', 'dfcc')),
  note TEXT,
  recorded_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  CHECK (
    (entry_type = 'sale' AND sale_transaction_id IS NOT NULL AND payment_method IS NULL)
    OR
    (entry_type = 'payment' AND sale_transaction_id IS NULL AND payment_method IS NOT NULL)
  )
);

CREATE UNIQUE INDEX credit_ledger_one_entry_per_sale
  ON public.credit_ledger_entries (sale_transaction_id)
  WHERE sale_transaction_id IS NOT NULL;

CREATE INDEX credit_ledger_customer_created_idx
  ON public.credit_ledger_entries (customer_id, created_at DESC);

ALTER TABLE public.credit_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_ledger_entries ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated users can view active credit customers"
  ON public.credit_customers
  FOR SELECT
  TO authenticated
  USING (is_active OR public.get_user_role(auth.uid()) IN ('manager', 'admin', 'super_admin'));

CREATE POLICY "Managers can view the credit ledger"
  ON public.credit_ledger_entries
  FOR SELECT
  TO authenticated
  USING (public.get_user_role(auth.uid()) IN ('manager', 'admin', 'super_admin'));

-- Credit is a settlement classification for a confirmed sale. It deliberately
-- remains separate from cash/card collections made against the account later.
ALTER TABLE public.sale_transaction_payments
  DROP CONSTRAINT IF EXISTS sale_transaction_payments_method_check;

ALTER TABLE public.sale_transaction_payments
  ADD CONSTRAINT sale_transaction_payments_method_check
  CHECK (method IN ('cash', 'seylan', 'dfcc', 'credit'));

ALTER TABLE public.sale_transactions
  DROP CONSTRAINT IF EXISTS sale_transactions_payment_method_check;

ALTER TABLE public.sale_transactions
  ADD CONSTRAINT sale_transactions_payment_method_check
  CHECK (payment_method IN ('cash', 'seylan', 'dfcc', 'credit', 'split'));

CREATE OR REPLACE FUNCTION public.manager_create_credit_customer(
  p_name TEXT,
  p_phone TEXT DEFAULT NULL,
  p_credit_limit DECIMAL DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_customer_id UUID;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to create credit customers';
  END IF;

  IF p_name IS NULL OR trim(p_name) = '' THEN
    RAISE EXCEPTION 'Customer name is required';
  END IF;

  IF p_credit_limit IS NOT NULL AND p_credit_limit < 0 THEN
    RAISE EXCEPTION 'Credit limit cannot be negative';
  END IF;

  INSERT INTO public.credit_customers (name, phone, credit_limit, created_by)
  VALUES (trim(p_name), NULLIF(trim(p_phone), ''), p_credit_limit, auth.uid())
  RETURNING id INTO v_customer_id;

  RETURN v_customer_id;
END;
$$;

REVOKE ALL ON FUNCTION public.manager_create_credit_customer(TEXT, TEXT, DECIMAL) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_create_credit_customer(TEXT, TEXT, DECIMAL) TO authenticated;

-- Replace the POS RPC so a cashier can attach one of the manager-maintained
-- credit customers to the pending bill. The manager still makes the final
-- decision when confirming the transaction.
DROP FUNCTION IF EXISTS public.pos_create_sale(JSONB, DECIMAL);

CREATE OR REPLACE FUNCTION public.pos_create_sale(
  p_items JSONB,
  p_cash_received DECIMAL DEFAULT NULL,
  p_credit_customer_id UUID DEFAULT NULL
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
  IF public.get_user_role(auth.uid()) NOT IN ('staff', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to create sales';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one sale item is required';
  END IF;

  IF p_credit_customer_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.credit_customers
    WHERE id = p_credit_customer_id AND is_active
  ) THEN
    RAISE EXCEPTION 'Credit customer is not active or does not exist';
  END IF;

  SELECT COALESCE(SUM((item->>'quantity')::integer * (item->>'unit_price')::decimal), 0)
  INTO v_total
  FROM jsonb_array_elements(p_items) AS item;

  IF v_total <= 0 THEN
    RAISE EXCEPTION 'Sale total must be greater than zero';
  END IF;

  INSERT INTO public.sale_transactions (
    cashier_id, status, total, sale_date, cash_received, credit_customer_id
  )
  VALUES (
    auth.uid(), 'pending', v_total, CURRENT_DATE,
    CASE WHEN p_credit_customer_id IS NULL THEN p_cash_received ELSE NULL END,
    p_credit_customer_id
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

REVOKE ALL ON FUNCTION public.pos_create_sale(JSONB, DECIMAL, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_create_sale(JSONB, DECIMAL, UUID) TO authenticated;

-- Confirm cash/card sales exactly as before. A credit sale must be the full bill
-- assigned to the customer selected by staff; mixed credit payments are kept
-- out of this intentionally small workflow.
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
    COALESCE(SUM((p->>'amount')::decimal), 0),
    COUNT(*),
    COUNT(DISTINCT p->>'method'),
    COUNT(*) FILTER (WHERE p->>'method' = 'credit')
  INTO v_payments_total, v_payment_count, v_method_count, v_credit_count
  FROM jsonb_array_elements(p_payments) AS p;

  FOR v_payment IN
    SELECT p->>'method' AS method, (p->>'amount')::decimal AS amount
    FROM jsonb_array_elements(p_payments) AS p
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
    IF v_credit_count <> 1 OR v_payment_count <> 1 THEN
      RAISE EXCEPTION 'Credit must cover the full bill and cannot be split';
    END IF;
    IF v_customer_id IS NULL THEN
      RAISE EXCEPTION 'Select a credit customer before approving credit';
    END IF;

    SELECT outstanding_balance, credit_limit
    INTO v_customer_balance, v_credit_limit
    FROM public.credit_customers
    WHERE id = v_customer_id AND is_active
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Credit customer is not active or does not exist';
    END IF;

    v_new_balance := v_customer_balance + v_total;
    IF v_credit_limit IS NOT NULL AND v_new_balance > v_credit_limit THEN
      RAISE EXCEPTION 'Credit limit exceeded. Available credit is %', GREATEST(v_credit_limit - v_customer_balance, 0);
    END IF;

    UPDATE public.credit_customers
    SET outstanding_balance = v_new_balance, updated_at = now()
    WHERE id = v_customer_id;

    INSERT INTO public.credit_ledger_entries (
      customer_id, entry_type, amount, balance_after, sale_transaction_id, recorded_by
    ) VALUES (
      v_customer_id, 'sale', v_total, v_new_balance, p_transaction_id, auth.uid()
    );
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

CREATE OR REPLACE FUNCTION public.manager_record_credit_payment(
  p_customer_id UUID,
  p_amount DECIMAL,
  p_payment_method TEXT,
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
  v_entry_id UUID;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to record credit payments';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero';
  END IF;

  IF p_payment_method NOT IN ('cash', 'seylan', 'dfcc') THEN
    RAISE EXCEPTION 'Invalid payment method';
  END IF;

  SELECT outstanding_balance INTO v_balance
  FROM public.credit_customers
  WHERE id = p_customer_id AND is_active
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Credit customer is not active or does not exist';
  END IF;

  IF p_amount > v_balance THEN
    RAISE EXCEPTION 'Payment cannot exceed outstanding balance (%)', v_balance;
  END IF;

  v_new_balance := v_balance - p_amount;

  UPDATE public.credit_customers
  SET outstanding_balance = v_new_balance, updated_at = now()
  WHERE id = p_customer_id;

  INSERT INTO public.credit_ledger_entries (
    customer_id, entry_type, amount, balance_after, payment_method, note, recorded_by
  ) VALUES (
    p_customer_id, 'payment', p_amount, v_new_balance, p_payment_method, NULLIF(trim(p_note), ''), auth.uid()
  )
  RETURNING id INTO v_entry_id;

  RETURN v_entry_id;
END;
$$;

REVOKE ALL ON FUNCTION public.manager_record_credit_payment(UUID, DECIMAL, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_record_credit_payment(UUID, DECIMAL, TEXT, TEXT) TO authenticated;
