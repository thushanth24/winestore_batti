-- POS bills are now the only source of sales. A physical stock count records
-- the observed stock level; it must never infer revenue or rewrite POS sales.

DROP TRIGGER IF EXISTS trigger_stock_update_calculate_sales ON public.stock_updates;
DROP TRIGGER IF EXISTS trigger_recalculate_sales_on_purchase ON public.purchases;

DROP FUNCTION IF EXISTS public.trigger_calculate_sales();
DROP FUNCTION IF EXISTS public.trigger_recalculate_sales_on_purchase();
DROP FUNCTION IF EXISTS public.calculate_sales_for_product(UUID, DATE);

-- Keep the useful part of Stock Update: the entered physical count becomes
-- the product's current stock. This trigger has no sales-table side effects.
CREATE OR REPLACE FUNCTION public.sync_product_stock_from_stock_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.products
  SET current_stock = NEW.actual_stock,
      updated_at = now()
  WHERE id = NEW.product_id;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trigger_stock_update_sync_product_stock
  AFTER INSERT OR UPDATE ON public.stock_updates
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_product_stock_from_stock_update();

COMMENT ON FUNCTION public.sync_product_stock_from_stock_update() IS
  'Copies a physical stock count to products.current_stock without creating or recalculating sales.';
