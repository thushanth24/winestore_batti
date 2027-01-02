BEGIN;

DO $migration$
DECLARE
  definition text := pg_get_functiondef('public.unpublish_purchase_grn(uuid,timestamptz)'::regprocedure);
  stock_guard text;
BEGIN
  stock_guard := substring(definition FROM $pattern$IF EXISTS [(]SELECT 1 FROM public[.]purchases purchase JOIN public[.]products product ON product[.]id = purchase[.]product_id[[:space:]]+WHERE purchase[.]receipt_id = p_id AND coalesce[(]product[.]current_stock, 0[)] < purchase[.]quantity[)] THEN[[:space:]]+RAISE EXCEPTION 'There is insufficient stock to reverse this GRN';[[:space:]]+END IF;[[:space:]]*$pattern$);
  IF stock_guard IS NULL THEN
    RAISE EXCEPTION 'Could not find the GRN unpublish stock guard';
  END IF;
  EXECUTE replace(definition, stock_guard, '-- Reverse the entire receipt even if the resulting stock is negative.' || chr(10) || '  ');
END;
$migration$;

COMMIT;
