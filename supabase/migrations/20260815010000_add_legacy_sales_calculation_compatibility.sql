-- POS transactions are the only sales source. Some older production trigger
-- functions can still call this historical helper after it was removed by
-- 20260814000000_stop_stock_updates_creating_sales.sql. Keep a no-op shim so
-- those triggers do not abort otherwise valid damage/purchase operations.

CREATE OR REPLACE FUNCTION public.calculate_sales_for_product(
  p_product_id UUID,
  p_update_date DATE
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Intentionally empty: sales are recorded only from completed POS bills.
  RETURN;
END;
$$;

REVOKE ALL ON FUNCTION public.calculate_sales_for_product(UUID, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.calculate_sales_for_product(UUID, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.calculate_sales_for_product(UUID, DATE) TO service_role;

COMMENT ON FUNCTION public.calculate_sales_for_product(UUID, DATE) IS
  'Compatibility no-op for legacy triggers; completed POS transactions are the only sales source.';
