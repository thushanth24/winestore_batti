ALTER TABLE public.products
  ADD COLUMN volume_ml integer CHECK (volume_ml > 0),
  ADD COLUMN purchase_price numeric(13,3) CHECK (purchase_price >= 0);

COMMENT ON COLUMN public.products.volume_ml IS 'Pack volume in millilitres per sellable unit.';
COMMENT ON COLUMN public.products.purchase_price IS 'Default purchase cost per unit. Actual costs belong on purchase lines.';
