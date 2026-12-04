-- The manager now records how each sale was paid when confirming it: cash, or
-- a card machine at one of two banks (Seylan / DFCC). Store the method on the
-- transaction and thread it through manager_confirm_sale.

ALTER TABLE public.sale_transactions
  ADD COLUMN payment_method TEXT CHECK (payment_method IN ('cash', 'seylan', 'dfcc'));

-- Recreate manager_confirm_sale with an added p_payment_method argument. Dropping
-- the original single-argument signature first avoids leaving an ambiguous overload.
DROP FUNCTION IF EXISTS public.manager_confirm_sale(UUID);

CREATE OR REPLACE FUNCTION public.manager_confirm_sale(p_transaction_id UUID, p_payment_method TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale_date DATE;
  v_status TEXT;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to confirm sales';
  END IF;

  IF p_payment_method IS NOT NULL AND p_payment_method NOT IN ('cash', 'seylan', 'dfcc') THEN
    RAISE EXCEPTION 'Invalid payment method';
  END IF;

  SELECT sale_date, status INTO v_sale_date, v_status
  FROM public.sale_transactions
  WHERE id = p_transaction_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale transaction not found';
  END IF;

  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'Sale transaction is not pending';
  END IF;

  INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
  SELECT product_id, quantity, quantity * unit_price, v_sale_date
  FROM public.sale_transaction_items
  WHERE transaction_id = p_transaction_id;

  UPDATE public.sale_transactions
  SET status = 'completed',
      confirmed_by = auth.uid(),
      confirmed_at = now(),
      payment_method = p_payment_method
  WHERE id = p_transaction_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.manager_confirm_sale(UUID, TEXT) TO authenticated;
