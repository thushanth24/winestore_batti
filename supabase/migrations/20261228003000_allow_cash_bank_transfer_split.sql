BEGIN;

DO $migration$
DECLARE
  patch record;
  definition text;
BEGIN
  FOR patch IN SELECT * FROM (VALUES
    (
      'public.pos_complete_operation_internal(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)',
      $old$v_total <= 0 OR v_payment_count <> 1$old$,
      $new$v_total <= 0 OR (v_payment_count <> 1 AND NOT (
        v_payment_count = 2 AND p_payments @> '[{"method":"cash"}]'::jsonb
      ))$new$
    ),
    (
      'public.correct_pos_transaction(uuid,uuid,text,uuid,jsonb)',
      $old$v_total <= 0 OR jsonb_array_length(v_payments) <> 1$old$,
      $new$v_total <= 0 OR (jsonb_array_length(v_payments) <> 1 AND NOT (
          jsonb_array_length(v_payments) = 2 AND v_payments @> '[{"method":"cash"}]'::jsonb
        ))$new$
    )
  ) AS changes(signature, previous_sql, updated_sql)
  LOOP
    definition := pg_catalog.pg_get_functiondef(patch.signature::regprocedure);
    IF cardinality(string_to_array(definition, patch.previous_sql)) <> 2 THEN
      RAISE EXCEPTION 'Could not identify the bank transfer validation in %', patch.signature;
    END IF;
    EXECUTE replace(definition, patch.previous_sql, patch.updated_sql);
  END LOOP;
END;
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
