-- Record a bill-level staff discount separately from product prices. Payments
-- settle the discounted transaction total, while reports retain gross product
-- revenue and show the discount as its own reconciliation deduction.

ALTER TABLE public.sale_transactions
  ADD COLUMN IF NOT EXISTS discount_amount DECIMAL(10,2) NOT NULL DEFAULT 0
  CHECK (discount_amount >= 0);

COMMENT ON COLUMN public.sale_transactions.discount_amount IS
  'Bill-level discount entered by POS staff; deducted after returns and bottle credit.';

CREATE OR REPLACE FUNCTION public.pos_sync_cash_operation(
  p_client_operation_id UUID,
  p_kind TEXT,
  p_items JSONB,
  p_bottles JSONB,
  p_discount_amount DECIMAL,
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
  v_total_before_discount DECIMAL(10,2);
BEGIN
  IF COALESCE(p_discount_amount, 0) < 0 THEN
    RAISE EXCEPTION 'Discount cannot be negative';
  END IF;
  IF p_kind <> 'sale' AND COALESCE(p_discount_amount, 0) <> 0 THEN
    RAISE EXCEPTION 'Discounts can only be applied to a positive sale bill';
  END IF;

  v_transaction_id := public.pos_sync_cash_operation(
    p_client_operation_id, p_kind, p_items, p_bottles,
    p_cash_received, p_created_at
  );

  SELECT total + discount_amount
  INTO v_total_before_discount
  FROM public.sale_transactions
  WHERE id = v_transaction_id
  FOR UPDATE;

  IF COALESCE(p_discount_amount, 0) >= v_total_before_discount
     AND COALESCE(p_discount_amount, 0) > 0 THEN
    RAISE EXCEPTION 'Discount must be less than the payable bill amount';
  END IF;

  UPDATE public.sale_transactions
  SET total = v_total_before_discount - COALESCE(p_discount_amount, 0),
      discount_amount = COALESCE(p_discount_amount, 0)
  WHERE id = v_transaction_id;

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_sync_cash_operation(
  UUID, TEXT, JSONB, JSONB, DECIMAL, DECIMAL, TIMESTAMPTZ
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_sync_cash_operation(
  UUID, TEXT, JSONB, JSONB, DECIMAL, DECIMAL, TIMESTAMPTZ
) TO authenticated;

CREATE OR REPLACE FUNCTION public.pos_sync_exchange_operation(
  p_client_operation_id UUID,
  p_sale_items JSONB,
  p_return_items JSONB,
  p_bottles JSONB,
  p_discount_amount DECIMAL,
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
  v_total_before_discount DECIMAL(10,2);
BEGIN
  IF COALESCE(p_discount_amount, 0) < 0 THEN
    RAISE EXCEPTION 'Discount cannot be negative';
  END IF;

  v_transaction_id := public.pos_sync_exchange_operation(
    p_client_operation_id, p_sale_items, p_return_items, p_bottles,
    p_cash_received, p_created_at
  );

  SELECT total + discount_amount
  INTO v_total_before_discount
  FROM public.sale_transactions
  WHERE id = v_transaction_id
  FOR UPDATE;

  IF COALESCE(p_discount_amount, 0) > 0
     AND (v_total_before_discount <= 0 OR p_discount_amount >= v_total_before_discount) THEN
    RAISE EXCEPTION 'Discount must be less than the positive payable bill amount';
  END IF;

  UPDATE public.sale_transactions
  SET total = v_total_before_discount - COALESCE(p_discount_amount, 0),
      discount_amount = COALESCE(p_discount_amount, 0)
  WHERE id = v_transaction_id;

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_sync_exchange_operation(
  UUID, JSONB, JSONB, JSONB, DECIMAL, DECIMAL, TIMESTAMPTZ
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_sync_exchange_operation(
  UUID, JSONB, JSONB, JSONB, DECIMAL, DECIMAL, TIMESTAMPTZ
) TO authenticated;

CREATE OR REPLACE FUNCTION public.pos_request_credit_sale(
  p_sale_items JSONB,
  p_discount_amount DECIMAL,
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
  v_total_before_discount DECIMAL(10,2);
BEGIN
  IF COALESCE(p_discount_amount, 0) < 0 THEN
    RAISE EXCEPTION 'Discount cannot be negative';
  END IF;

  v_transaction_id := public.pos_request_credit_sale(
    p_sale_items, p_return_items, p_bottles
  );

  SELECT total
  INTO v_total_before_discount
  FROM public.sale_transactions
  WHERE id = v_transaction_id
  FOR UPDATE;

  IF COALESCE(p_discount_amount, 0) >= v_total_before_discount
     AND COALESCE(p_discount_amount, 0) > 0 THEN
    RAISE EXCEPTION 'Discount must be less than the positive payable bill amount';
  END IF;

  UPDATE public.sale_transactions
  SET total = v_total_before_discount - COALESCE(p_discount_amount, 0),
      discount_amount = COALESCE(p_discount_amount, 0)
  WHERE id = v_transaction_id;

  RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_request_credit_sale(JSONB, DECIMAL, JSONB, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_request_credit_sale(JSONB, DECIMAL, JSONB, JSONB) TO authenticated;

