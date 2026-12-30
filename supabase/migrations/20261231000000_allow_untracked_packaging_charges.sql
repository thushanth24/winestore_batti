BEGIN;

CREATE OR REPLACE FUNCTION public.pos_tracks_stock(p_sku text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(upper(btrim(p_sku)) NOT IN ('BAG-50', 'BOX'), true);
$$;
REVOKE ALL ON FUNCTION public.pos_tracks_stock(text) FROM PUBLIC, anon, authenticated;

-- Adapt the installed checkout and correction functions while preserving their
-- existing price, payment, approval and receipt behavior.
DO $migration$
DECLARE
  routine record;
  update_match record;
  definition text;
  statement text;
  set_parts text[];
  where_parts text[];
  stock_alias text;
  placeholder text;
  replacements text[];
  placeholders text[];
  position integer;
  checkout_found boolean := false;
  stock_read_pattern constant text := '\m(p|product)\.current_stock\M';
  available_stock constant text := '(CASE WHEN public.pos_tracks_stock(\1.sku) THEN \1.current_stock::bigint ELSE 2147483647::bigint END)';
BEGIN
  FOR routine IN
    SELECT p.oid, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN (
      'pos_complete_operation_internal', 'pos_complete_operation',
      'reverse_completed_transaction', 'correct_pos_transaction',
      'pos_sync_damage_operation', 'pos_sync_damage_operation_v2', 'record_pos_product_payout'
    )
  LOOP
    definition := pg_get_functiondef(routine.oid);
    IF position('public.pos_tracks_stock(' IN definition) > 0 THEN
      IF routine.proname IN ('pos_complete_operation_internal', 'pos_complete_operation') THEN checkout_found := true; END IF;
      CONTINUE;
    END IF;
    IF definition !~ stock_read_pattern THEN CONTINUE; END IF;
    replacements := ARRAY[]::text[];
    placeholders := ARRAY[]::text[];

    FOR update_match IN SELECT regexp_matches(definition,
      '(UPDATE[[:space:]]+public\.products[[:space:]]+(p|product)[[:space:]]+SET[[:space:]]+current_stock[^;]*;)', 'gi') AS parts
    LOOP
      statement := update_match.parts[1];
      stock_alias := update_match.parts[2];
      set_parts := regexp_match(statement,
        '(SET[[:space:]]+current_stock[[:space:]]*=[[:space:]]*)([^,;]+)(,[[:space:]]*updated_at)', 'i');
      IF set_parts IS NULL THEN RAISE EXCEPTION 'Could not locate stock assignment in %', routine.oid::regprocedure; END IF;
      statement := replace(statement, set_parts[1] || set_parts[2] || set_parts[3],
        set_parts[1] || format('CASE WHEN public.pos_tracks_stock(%s.sku) THEN %s ELSE %s.current_stock END',
          stock_alias, set_parts[2], stock_alias) || set_parts[3]);
      where_parts := regexp_match(statement, '^(.*?)(\mWHERE\M.*)$', 'is');
      IF where_parts IS NOT NULL THEN
        statement := where_parts[1] || regexp_replace(where_parts[2], stock_read_pattern, available_stock, 'g');
      END IF;
      placeholder := format('/*PACKAGING_STOCK_UPDATE_%s*/', cardinality(replacements) + 1);
      definition := replace(definition, update_match.parts[1], placeholder);
      replacements := array_append(replacements, statement);
      placeholders := array_append(placeholders, placeholder);
    END LOOP;

    IF cardinality(replacements) = 0 THEN
      RAISE EXCEPTION 'Could not locate the stock update in %', routine.oid::regprocedure;
    END IF;
    definition := regexp_replace(definition, stock_read_pattern, available_stock, 'g');
    FOR position IN 1..cardinality(replacements) LOOP
      definition := replace(definition, placeholders[position], replacements[position]);
    END LOOP;
    EXECUTE definition;
    IF routine.proname IN ('pos_complete_operation_internal', 'pos_complete_operation') THEN checkout_found := true; END IF;
  END LOOP;
  IF NOT checkout_found THEN RAISE EXCEPTION 'A supported POS checkout function was not found'; END IF;
END;
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
