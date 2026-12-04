-- Allow admins to approve only the products counted for a stock date.
-- Products without a draft count keep their existing products.current_stock.

CREATE OR REPLACE FUNCTION public.approve_stock_updates(p_update_date DATE)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_draft_count INTEGER;
BEGIN
  IF COALESCE(public.get_user_role(auth.uid())::TEXT, '') NOT IN ('admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to approve stock counts';
  END IF;

  IF p_update_date IS NULL THEN
    RAISE EXCEPTION 'Stock date is required';
  END IF;

  -- Serialize approvals for the same date so a double click or two open admin
  -- screens cannot approve the same draft twice.
  PERFORM pg_advisory_xact_lock(hashtext('stock_updates:' || p_update_date::TEXT));

  SELECT count(*) INTO v_draft_count
  FROM public.stock_updates
  WHERE update_date = p_update_date AND status = 'draft';

  IF v_draft_count = 0 THEN
    RAISE EXCEPTION 'There are no draft stock counts to approve';
  END IF;

  -- Lock only the products that actually have draft counts. Uncounted products
  -- intentionally remain unchanged.
  PERFORM product.id
  FROM public.products product
  JOIN public.stock_updates stock_update ON stock_update.product_id = product.id
  WHERE stock_update.update_date = p_update_date
    AND stock_update.status = 'draft'
  ORDER BY product.id
  FOR UPDATE OF product, stock_update;

  UPDATE public.products product
  SET current_stock = stock_update.actual_stock,
      updated_at = now()
  FROM public.stock_updates stock_update
  WHERE stock_update.product_id = product.id
    AND stock_update.update_date = p_update_date
    AND stock_update.status = 'draft';

  UPDATE public.stock_updates
  SET status = 'approved',
      approved_by = auth.uid(),
      approved_at = now(),
      updated_by = auth.uid(),
      updated_at = now()
  WHERE update_date = p_update_date
    AND status = 'draft';

  RETURN v_draft_count;
END;
$$;

COMMENT ON FUNCTION public.approve_stock_updates(DATE) IS
  'Atomically applies saved physical counts for a date. Products without a draft count stay unchanged.';
