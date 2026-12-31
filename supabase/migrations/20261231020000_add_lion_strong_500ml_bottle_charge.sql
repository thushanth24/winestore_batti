BEGIN;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.products
    WHERE sku = '0849' AND barcode = '4791059002423'
  ) THEN
    RAISE EXCEPTION 'Lion Strong 500 ml (0849 / 4791059002423) was not found in this catalog';
  END IF;

  -- This charge belongs to the 500 ml sale item. Its item reference identifies the mapping.
  INSERT INTO public.product_bottle_charges (sku, barcode, bottle_ref, unit_price)
  VALUES ('0849', '4791059002423', '0849', 100.00)
  ON CONFLICT (sku, barcode) DO UPDATE
  SET unit_price = EXCLUDED.unit_price;
END;
$migration$;

COMMIT;
