BEGIN;

CREATE OR REPLACE FUNCTION public.pos_bottle_unit_price(product public.products, include_liquor boolean)
RETURNS numeric LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH item AS (
    SELECT
      coalesce(
        product.volume_ml::text,
        substring(product.name FROM '(?i)(?<![0-9])([0-9]+)[[:space:]]*ml([^[:alnum:]]|$)')
      ) AS volume,
      lower(btrim(category.name)) AS category_name,
      lower(btrim(main.name)) AS main_category_name
    FROM (SELECT 1) AS source
    LEFT JOIN public.categories category ON category.id = product.category_id
    LEFT JOIN public.main_categories main ON main.id = category.main_category_id
  ), bottle AS (
    SELECT CASE
      WHEN NOT include_liquor
        OR 'empty' IN (category_name, main_category_name)
        OR category_name IN ('beer', 'heineken')
        OR main_category_name IN ('beer', 'heineken')
        OR product.name ~* '(^|[^[:alnum:]])(empty|cans?|cider|sake)([^[:alnum:]]|$)'
        THEN NULL
      WHEN volume IN ('180', '375', '500', '750')
        AND ('dcsl' IN (category_name, main_category_name)
          OR product.name ~* '^[[:space:]]*dcsl([^[:alnum:]]|$)')
        THEN 'dcsl ' || volume
      WHEN 'hingurana' IN (category_name, main_category_name)
        OR product.name ~* '^[[:space:]]*(hdl|hingurana)([^[:alnum:]]|$)'
        THEN 'hdl'
      WHEN volume = '180' AND product.name ~* '^[[:space:]]*gl([^[:alnum:]]|$)'
        THEN 'gl 180'
      WHEN product.name ~* '^[[:space:]]*(va[[:space:]]+)?gal([^[:alnum:]]|$)'
        THEN 'gal'
      WHEN 'va distilleries' IN (category_name, main_category_name)
        OR product.name ~* '^[[:space:]]*va([^[:alnum:]]|$)'
        THEN 'va royal'
    END AS price_type
    FROM item
  )
  SELECT CASE
    WHEN product.name !~* '(^|[^[:alnum:]])(cans?|cider|sake)([^[:alnum:]]|$)'
      AND (
        product.name ~* '(^|[^[:alnum:]])bottles?([^[:alnum:]]|$)'
        OR product.volume_ml = 625
        OR product.name ~* '(^|[^0-9])625[[:space:]]*ml([^[:alnum:]]|$)'
      )
      AND (
        category_name IN ('beer', 'heineken')
        OR main_category_name IN ('beer', 'heineken')
      )
      THEN 100::numeric
    ELSE coalesce(price.price, 0::numeric)
  END
  FROM item
  CROSS JOIN bottle
  LEFT JOIN public.bottle_prices price
    ON lower(price.type) = bottle.price_type
    AND lower(price.unit) = 'bottle'
    AND price.is_active;
$$;

REVOKE ALL ON FUNCTION public.pos_bottle_unit_price(public.products, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pos_bottle_unit_price(public.products, boolean) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pos_bottle_unit_price(product public.products)
RETURNS numeric LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT public.pos_bottle_unit_price(product, true);
$$;

-- Bills saved before this rollout already have payment amounts based on the beer-only charge.
DO $migration$
DECLARE
  checkout regprocedure := 'public.pos_complete_operation_internal(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)'::regprocedure;
  definition text := pg_get_functiondef(checkout);
  current_price_call text := 'public.pos_bottle_unit_price(p)';
BEGIN
  IF cardinality(string_to_array(definition, current_price_call)) <> 2 THEN
    RAISE EXCEPTION 'Could not identify the bottle charge check in POS checkout';
  END IF;

  EXECUTE replace(definition, current_price_call, format(
    'public.pos_bottle_unit_price(p, p_created_at >= %L::timestamptz)',
    clock_timestamp()
  ));
END;
$migration$;

NOTIFY pgrst, 'reload schema';

COMMIT;
