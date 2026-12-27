-- Keep the existing DCSL 750 and VA Royal keys so their stock and held bills
-- still refer to the same bottle types after the price update.
INSERT INTO public.bottle_prices (type, unit, price, sort_order, is_active)
VALUES
  ('DCSL 180', 'Bottle',  30.00, -5, true),
  ('DCSL 375', 'Bottle',  70.00, -4, true),
  ('DCSL 750', 'Bottle', 100.00, -3, true),
  ('HDL',      'Bottle',  50.00, -2, true),
  ('VA Royal', 'Bottle',  50.00, -1, true)
ON CONFLICT (lower(type), lower(unit)) DO UPDATE
SET price = EXCLUDED.price,
    sort_order = EXCLUDED.sort_order,
    is_active = EXCLUDED.is_active
WHERE (bottle_prices.price, bottle_prices.sort_order, bottle_prices.is_active)
  IS DISTINCT FROM (EXCLUDED.price, EXCLUDED.sort_order, EXCLUDED.is_active);
