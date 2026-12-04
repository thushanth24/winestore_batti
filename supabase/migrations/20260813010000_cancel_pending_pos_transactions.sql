-- Managers can cancel an unapproved POS bill and atomically reverse the stock
-- movement made when that pending bill reached the server.

ALTER TABLE public.sale_transactions
  DROP CONSTRAINT sale_transactions_status_check;

ALTER TABLE public.sale_transactions
  ADD CONSTRAINT sale_transactions_status_check
  CHECK (status IN ('pending', 'completed', 'cancelled'));

ALTER TABLE public.sale_transactions
  ADD COLUMN cancelled_by UUID REFERENCES public.profiles(id),
  ADD COLUMN cancelled_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.manager_cancel_sale(p_transaction_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status TEXT;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to cancel sales';
  END IF;

  SELECT status INTO v_status
  FROM public.sale_transactions
  WHERE id = p_transaction_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale transaction not found';
  END IF;
  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'Only a pending transaction can be cancelled';
  END IF;

  -- A pending transaction must not have financial/reporting entries yet. This
  -- guard prevents cancellation from concealing inconsistent historical data.
  IF EXISTS (
    SELECT 1 FROM public.sale_transaction_payments WHERE transaction_id = p_transaction_id
  ) OR EXISTS (
    SELECT 1 FROM public.credit_ledger_entries WHERE sale_transaction_id = p_transaction_id
  ) THEN
    RAISE EXCEPTION 'This transaction already has financial entries and cannot be cancelled';
  END IF;

  -- Creation removes sale lines from stock and adds return lines. Cancellation
  -- performs the exact inverse. Refuse it if returned stock has since been sold
  -- and reversing the return would make physical stock negative.
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT product_id,
        SUM(CASE WHEN line_type = 'return' THEN -quantity ELSE quantity END)::integer AS adjustment
      FROM public.sale_transaction_items
      WHERE transaction_id = p_transaction_id
      GROUP BY product_id
    ) movement
    JOIN public.products product ON product.id = movement.product_id
    WHERE product.current_stock + movement.adjustment < 0
  ) THEN
    RAISE EXCEPTION 'Cannot cancel: some returned stock has already been sold';
  END IF;

  UPDATE public.products product
  SET current_stock = product.current_stock + movement.adjustment,
      updated_at = now()
  FROM (
    SELECT product_id,
      SUM(CASE WHEN line_type = 'return' THEN -quantity ELSE quantity END)::integer AS adjustment
    FROM public.sale_transaction_items
    WHERE transaction_id = p_transaction_id
    GROUP BY product_id
  ) movement
  WHERE product.id = movement.product_id;

  UPDATE public.sale_transactions
  SET status = 'cancelled',
      cancelled_by = auth.uid(),
      cancelled_at = now()
  WHERE id = p_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION public.manager_cancel_sale(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_cancel_sale(UUID) TO authenticated;
