-- Existing products start at zero, with the same default for future products.
ALTER TABLE public.products
  ADD COLUMN low_stock_alert integer NOT NULL DEFAULT 0
  CHECK (low_stock_alert >= 0);

COMMENT ON COLUMN public.products.low_stock_alert IS
  'Stock alert threshold. Future SMS delivery should alert when stock crosses from above this threshold to at or below it. Zero alerts at stock depletion.';
