BEGIN;

-- Match the starter stock in the original shopping bag catalog migration.
-- Reapplying activates an existing bag and preserves its price and stock count.
INSERT INTO public.products (name, sku, barcode, price, current_stock, category_id, image_url, is_active)
VALUES ('Shopping Bag', 'BAG-50', NULL, 50, 500, NULL, '/products/bag.svg', true)
ON CONFLICT (sku) DO UPDATE SET is_active = true;

-- Preserve the deployed catalog pricing on databases with or without price history.
CREATE OR REPLACE FUNCTION public.pos_bag_checkout_price(
  p_product_id uuid, p_catalog_price numeric, p_item jsonb
) RETURNS numeric LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  amount numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = p_product_id AND sku = 'BAG-50')
    OR NOT (p_item ? 'unit_price') THEN
    RETURN p_catalog_price;
  END IF;
  amount := (p_item->>'unit_price')::numeric;
  IF amount IS NULL OR NOT (amount BETWEEN 0.01 AND 999999.99) OR amount <> round(amount, 2) THEN
    RAISE EXCEPTION 'Bag amount must be between 0.01 and 999999.99 with up to two decimal places';
  END IF;
  RETURN amount;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_bag_checkout_price(uuid,numeric,jsonb)
  FROM PUBLIC, anon, authenticated;

DO $migration$
DECLARE
  signature text := '(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)';
  checkout regprocedure := to_regprocedure('public.pos_complete_operation_internal' || signature);
  definition text;
  original_statement text;
  updated_statement text;
  price_pattern text := 'public\.pos_checkout_price\(p\.id,[[:space:]]*p\.price,[[:space:]]*i,[[:space:]]*p_created_at,[[:space:]]*v_opened_at\)|p\.price';
  statement_pattern text;
BEGIN
  IF checkout IS NULL THEN
    checkout := to_regprocedure('public.pos_complete_operation' || signature);
  END IF;
  IF checkout IS NULL THEN
    RAISE EXCEPTION 'POS checkout function was not found';
  END IF;
  definition := pg_catalog.pg_get_functiondef(checkout);
  IF position('public.pos_bag_checkout_price(' IN definition) > 0 THEN
    RETURN;
  END IF;

  FOREACH statement_pattern IN ARRAY ARRAY[
    'SELECT coalesce\(sum\([^;]*INTO v_sale_total[^;]*;',
    'INSERT INTO public\.sale_transaction_items\([^;]*FROM jsonb_array_elements\(p_sale_items\)[^;]*;'
  ] LOOP
    original_statement := substring(definition FROM statement_pattern);
    IF original_statement IS NULL THEN
      RAISE EXCEPTION 'Could not locate the checkout sale total or sale item insert';
    END IF;
    updated_statement := regexp_replace(original_statement, price_pattern,
      'public.pos_bag_checkout_price(p.id,\&,i)', 'g');
    IF updated_statement = original_statement THEN
      RAISE EXCEPTION 'Could not locate the checkout sale price';
    END IF;
    definition := replace(definition, original_statement, updated_statement);
  END LOOP;

  -- Apply the bag price to sale entries in the historical-price validation.
  definition := regexp_replace(definition,
    '(IS DISTINCT FROM )(public\.pos_checkout_price\(p\.id,[[:space:]]*p\.price,[[:space:]]*i,[[:space:]]*p_created_at,[[:space:]]*v_opened_at\))',
    '\1CASE WHEN p_sale_items @> jsonb_build_array(i) THEN public.pos_bag_checkout_price(p.id,\2,i) ELSE \2 END', 'g');
  EXECUTE definition;
END;
$migration$;

COMMIT;
