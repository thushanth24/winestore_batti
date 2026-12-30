BEGIN;

CREATE TABLE public.product_bottle_charges (
  sku text NOT NULL,
  barcode text NOT NULL,
  bottle_ref text NOT NULL,
  unit_price numeric(10,2) NOT NULL CHECK (unit_price > 0),
  PRIMARY KEY (sku, barcode)
);

ALTER TABLE public.product_bottle_charges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.product_bottle_charges FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.product_bottle_charges TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_bottle_charges TO service_role;
CREATE POLICY "Authenticated users read product bottle charges"
  ON public.product_bottle_charges FOR SELECT TO authenticated USING (true);

-- Company Wise Stock: unique Item Ref and Barcode pairs from the catalog import.
-- Store the ref with the higher retail price from the EMPTYS rows. H30 is
-- listed at Rs 50 and H50 at Rs 30, despite the numbers in the refs.
INSERT INTO public.product_bottle_charges (sku, barcode, bottle_ref, unit_price)
VALUES
  ('001', '4792077420138', 'Q100', 100),
  ('002', '4792077420152', 'P70', 70),
  ('003', '4792077420176', 'N30', 30),
  ('018', '4792077110435', 'Q100', 100),
  ('019', '4792077110459', 'P70', 70),
  ('020', '101', 'N30', 30),
  ('0206', '4792072420171', 'N30', 30),
  ('025', '103', 'H30', 50),
  ('0562', '4796013270047', 'V50', 50),
  ('092', '4796002236405', 'D100', 100),
  ('093', '4796002232513', 'D100', 100),
  ('09402', '4796002233152', 'D100', 100),
  ('09641', '4796002234449', 'D100', 100),
  ('096411', '4796002233671', 'D100', 100),
  ('09642', '4796002237044', 'D100', 100),
  ('071', '4791059043082', 'L100', 100),
  ('073', '4791059000207', 'L100', 100),
  ('074', '4791059000702', 'L100', 100),
  ('075', '4791059000504', 'L100', 100),
  ('076', '4791059000146', 'L100', 100),
  ('0773', '4791059000924', 'L100', 100),
  ('0774', '4791059002119', 'L100', 100),
  ('0775', '4791059002546', 'L100', 100),
  ('0776', '4791059002676', 'L100', 100);

CREATE OR REPLACE FUNCTION public.pos_bottle_unit_price(product public.products)
RETURNS numeric LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce((
    SELECT charge.unit_price
    FROM public.product_bottle_charges AS charge
    WHERE charge.sku = product.sku AND charge.barcode = product.barcode
  ), 0::numeric);
$$;

-- Keep the original bottle-charge validation for bills queued before this
-- migration. New bills use the same catalog rate as the register display.
DO $migration$
DECLARE
  checkout regprocedure := 'public.pos_complete_operation_internal(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)'::regprocedure;
  definition text := pg_get_functiondef(checkout);
  previous_call text := substring(definition FROM $pattern$public\.pos_bottle_unit_price\(p, p_created_at >= '[^']+'::timestamptz\)$pattern$);
BEGIN
  IF previous_call IS NULL OR cardinality(string_to_array(definition, previous_call)) <> 2 THEN
    RAISE EXCEPTION 'Could not identify the existing bottle charge check in POS checkout';
  END IF;

  EXECUTE replace(definition, previous_call, format(
    'CASE WHEN p_created_at >= %L::timestamptz THEN public.pos_bottle_unit_price(p) ELSE %s END',
    clock_timestamp(), previous_call
  ));
END;
$migration$;

NOTIFY pgrst, 'reload schema';

COMMIT;
