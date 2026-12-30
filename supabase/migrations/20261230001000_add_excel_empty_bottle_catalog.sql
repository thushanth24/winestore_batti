BEGIN;

ALTER TABLE public.bottle_prices
  ADD COLUMN item_ref text CHECK (btrim(item_ref) <> ''),
  ADD COLUMN display_name text CHECK (btrim(display_name) <> '');

CREATE UNIQUE INDEX bottle_prices_item_ref_unique
  ON public.bottle_prices (upper(btrim(item_ref)))
  WHERE item_ref IS NOT NULL;

-- The type and unit are the keys stored on bottle movements and held bills.
-- Keep those keys and use the Excel reference and size in the picker label.
INSERT INTO public.bottle_prices (type, unit, price, sort_order, is_active, item_ref, display_name)
VALUES
  ('DCSL 180',     'Bottle',  30.00, -7, true, 'N30',  'DCSL Empty Bottle 180 ml'),
  ('DCSL 375',     'Bottle',  70.00, -6, true, 'P70',  'DCSL Empty Bottle 375 ml'),
  ('DCSL 750',     'Bottle', 100.00, -5, true, 'Q100', 'DCSL Empty Bottle 750 ml'),
  ('HDL',          'Bottle',  50.00, -4, true, 'H30',  'Hingurana Empty Bottle 750 ml'),
  ('VA Royal',     'Bottle',  50.00, -3, true, 'V50',  'VA Empty Bottle 750 ml'),
  ('DCSL Beer 625','Bottle', 100.00, -2, true, 'D100', 'DCSL Beer Empty Bottle 625 ml'),
  ('Lion',         'Bottle', 100.00, -1, true, 'L100', 'Lion Beer Empty Bottle 625 ml')
ON CONFLICT (lower(type), lower(unit)) DO UPDATE
SET price = EXCLUDED.price,
    sort_order = EXCLUDED.sort_order,
    is_active = EXCLUDED.is_active,
    item_ref = EXCLUDED.item_ref,
    display_name = EXCLUDED.display_name;

NOTIFY pgrst, 'reload schema';

COMMIT;
