BEGIN;

-- Apply after the shopping bag migration, which connects this pricing helper to checkout.
DO $$
BEGIN
  IF to_regprocedure('public.pos_bag_checkout_price(uuid,numeric,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Apply 20261230000000_allow_pos_bag_amounts.sql before the box migration';
  END IF;
END;
$$;

-- Use the same starter quantity as the existing shopping bag setup.
INSERT INTO public.products (name, sku, barcode, price, current_stock, category_id, image_url, is_active)
VALUES ('Box', 'BOX', NULL, 0, 500, NULL, NULL, true)
ON CONFLICT (sku) DO UPDATE SET is_active = true;

CREATE OR REPLACE FUNCTION public.pos_bag_checkout_price(
  p_product_id uuid, p_catalog_price numeric, p_item jsonb
) RETURNS numeric LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  amount numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = p_product_id AND sku IN ('BAG-50', 'BOX'))
    OR NOT (p_item ? 'unit_price') THEN
    RETURN p_catalog_price;
  END IF;
  amount := (p_item->>'unit_price')::numeric;
  IF amount IS NULL OR NOT (amount BETWEEN 0.01 AND 999999.99) OR amount <> round(amount, 2) THEN
    RAISE EXCEPTION 'Bag or box amount must be between 0.01 and 999999.99 with up to two decimal places';
  END IF;
  RETURN amount;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_bag_checkout_price(uuid,numeric,jsonb)
  FROM PUBLIC, anon, authenticated;

COMMIT;
