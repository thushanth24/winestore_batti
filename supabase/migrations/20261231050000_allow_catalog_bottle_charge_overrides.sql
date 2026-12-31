BEGIN;

SET LOCAL lock_timeout = '2s';

-- NULL keeps the imported rate, while zero explicitly disables the charge.
-- Product edits, including this field, use the existing Manager Lock policies.
ALTER TABLE public.products
  ADD COLUMN bottle_charge_override numeric(10,2)
  CHECK (bottle_charge_override BETWEEN 0 AND 99999999.99 AND (
    bottle_charge_override = 0 OR upper(btrim(sku)) NOT IN ('BAG-50', 'BOX')
  ));

CREATE OR REPLACE FUNCTION public.pos_bottle_unit_price(product public.products)
RETURNS numeric LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(product.bottle_charge_override, (
    SELECT charge.unit_price
    FROM public.product_bottle_charges AS charge
    WHERE charge.sku = product.sku AND charge.barcode = product.barcode
  ), 0::numeric);
$$;

-- Keep the rates used by already-queued sales, as with catalog price changes.
CREATE TABLE public.pos_product_bottle_charge_history (
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  changed_at timestamptz NOT NULL,
  previous_charge numeric(10,2) NOT NULL
);
CREATE INDEX pos_product_bottle_charge_history_product_date_idx
  ON public.pos_product_bottle_charge_history(product_id, changed_at);
ALTER TABLE public.pos_product_bottle_charge_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_product_bottle_charge_history FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.record_pos_product_bottle_charge_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  old_charge numeric := public.pos_bottle_unit_price(OLD);
BEGIN
  IF old_charge IS DISTINCT FROM public.pos_bottle_unit_price(NEW) THEN
    INSERT INTO public.pos_product_bottle_charge_history(product_id, changed_at, previous_charge)
    VALUES (OLD.id, clock_timestamp(), old_charge);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER record_pos_product_bottle_charge_change
  AFTER UPDATE OF bottle_charge_override, sku, barcode ON public.products
  FOR EACH ROW WHEN (
    OLD.bottle_charge_override IS DISTINCT FROM NEW.bottle_charge_override
    OR OLD.sku IS DISTINCT FROM NEW.sku
    OR OLD.barcode IS DISTINCT FROM NEW.barcode
  )
  EXECUTE FUNCTION public.record_pos_product_bottle_charge_change();

CREATE FUNCTION public.pos_checkout_bottle_charge(
  p_product public.products, p_item jsonb, p_created_at timestamptz, p_opened_at timestamptz
) RETURNS numeric LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN p_item @> '{"use_queued_price": true}' AND EXISTS (
      SELECT 1 FROM public.pos_product_bottle_charge_history
      WHERE product_id = p_product.id
        AND changed_at >= greatest(p_opened_at, p_created_at - interval '30 days')
        AND previous_charge = (p_item->>'bottle_unit_price')::numeric
    ) THEN (p_item->>'bottle_unit_price')::numeric
    ELSE coalesce((
      SELECT previous_charge FROM public.pos_product_bottle_charge_history
      WHERE product_id = p_product.id AND changed_at > p_created_at
      ORDER BY changed_at
      LIMIT 1
    ), public.pos_bottle_unit_price(p_product))
  END;
$$;

REVOKE ALL ON FUNCTION public.record_pos_product_bottle_charge_change(),
  public.pos_checkout_bottle_charge(public.products,jsonb,timestamptz,timestamptz)
  FROM PUBLIC, anon, authenticated;

DO $migration$
DECLARE
  checkout regprocedure := 'public.pos_complete_operation_internal(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)'::regprocedure;
  definition text := pg_get_functiondef(checkout);
  catalog_branch text := substring(definition FROM
    $pattern$CASE WHEN p_created_at >= '[^']+'::timestamptz THEN public\.pos_bottle_unit_price\(p\) ELSE$pattern$);
BEGIN
  IF catalog_branch IS NULL OR cardinality(string_to_array(definition, catalog_branch)) <> 2 THEN
    RAISE EXCEPTION 'Could not identify the POS catalog bottle-charge check';
  END IF;

  EXECUTE replace(definition, catalog_branch, replace(catalog_branch,
    'public.pos_bottle_unit_price(p)',
    'public.pos_checkout_bottle_charge(p, i, p_created_at, (SELECT drawer.opened_at FROM public.cashier_sessions drawer WHERE drawer.id = p_cashier_session_id))'));
END;
$migration$;

NOTIFY pgrst, 'reload schema';

COMMIT;
