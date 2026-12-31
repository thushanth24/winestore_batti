-- Run this entire statement in the Bar New SQL Editor (sgvmpuefrbdcqgwecrug).
-- Keep the installed checkout's pricing, payment, receipt, and idempotency logic.
-- Stock is advisory for sales: save the full bill and consume only what remains.
DO $migration$
DECLARE
  routine record;
  definition text;
  stock_check text;
  updated_definition text;
  checkout_found boolean := false;
  manual_sale regprocedure := to_regprocedure('public.record_manual_sales(uuid,date,jsonb)');
  stock_floor constant text := 'greatest(0::bigint, p.current_stock::bigint + m.delta)::integer';
BEGIN
  FOR routine IN
    SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('pos_complete_operation_internal', 'pos_complete_operation')
  LOOP
    definition := pg_get_functiondef(routine.oid);
    -- Wrappers contain no product update; the internal function performs it.
    IF definition !~ 'UPDATE public\.products p SET current_stock' THEN CONTINUE; END IF;
    stock_check := substring(definition FROM
      'IF EXISTS \([[:space:]]*SELECT 1 FROM public\.products p[[:space:]]*LEFT JOIN \(SELECT[^;]*THEN RAISE EXCEPTION ''Insufficient stock''; END IF;');
    IF stock_check IS NULL THEN
      IF position(stock_floor IN definition) > 0
        AND position('RAISE EXCEPTION ''Insufficient stock''' IN definition) = 0 THEN
        checkout_found := true;
        CONTINUE;
      END IF;
      RAISE EXCEPTION 'Could not locate the checkout stock check in %', routine.oid::regprocedure;
    END IF;
    definition := replace(definition, stock_check, '-- Sales may exceed available stock.');
    -- Also matches inside the packaging CASE added by the previous migration,
    -- so bags and boxes continue to leave their catalog stock unchanged.
    updated_definition := regexp_replace(definition,
      'p\.current_stock[[:space:]]*\+[[:space:]]*m\.delta',
      'greatest(0::bigint, p.current_stock::bigint + m.delta)::integer', 'g');
    IF updated_definition = definition THEN
      RAISE EXCEPTION 'Could not locate the checkout stock movement in %', routine.oid::regprocedure;
    END IF;
    EXECUTE updated_definition;
    checkout_found := true;
  END LOOP;
  IF NOT checkout_found THEN RAISE EXCEPTION 'A supported POS checkout function was not found'; END IF;

  IF manual_sale IS NOT NULL THEN
    definition := pg_get_functiondef(manual_sale);
    IF position('current_stock = greatest(0, current_stock - v_item.quantity)' IN definition) = 0 THEN
      IF position('current_stock = current_stock - v_item.quantity' IN definition) = 0
        OR position('AND current_stock >= v_item.quantity' IN definition) = 0 THEN
        RAISE EXCEPTION 'Could not locate the manual sale stock movement';
      END IF;
      definition := replace(definition, 'current_stock = current_stock - v_item.quantity',
        'current_stock = greatest(0, current_stock - v_item.quantity)');
      definition := replace(definition, 'AND current_stock >= v_item.quantity', '');
      definition := replace(definition, 'A product is unavailable or has insufficient stock', 'A product is unavailable');
      EXECUTE definition;
    END IF;
  END IF;
  PERFORM pg_notify('pgrst', 'reload schema');
  RAISE NOTICE 'Checkout verified: sales can continue when stock is zero.';
END;
$migration$;
