BEGIN;

DO $migration$
DECLARE
  patch record;
  definition text;
  previous_guard text;
BEGIN
  FOR patch IN SELECT * FROM (VALUES
    (
      'public.pos_complete_operation_internal(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)',
      $old$v_total <= 0 OR v_payment_count <> 1$old$,
      $old$v_total <= 0 OR (v_payment_count <> 1 AND NOT (
        v_payment_count = 2 AND p_payments @> '[{"method":"cash"}]'::jsonb
      ))$old$,
      $new$v_total <= 0 OR p_payments @> '[{"method":"credit"}]'::jsonb$new$
    ),
    (
      'public.correct_pos_transaction(uuid,uuid,text,uuid,jsonb)',
      $old$v_total <= 0 OR jsonb_array_length(v_payments) <> 1$old$,
      $old$v_total <= 0 OR (jsonb_array_length(v_payments) <> 1 AND NOT (
          jsonb_array_length(v_payments) = 2 AND v_payments @> '[{"method":"cash"}]'::jsonb
        ))$old$,
      $new$v_total <= 0 OR v_payments @> '[{"method":"credit"}]'::jsonb$new$
    )
  ) AS changes(signature, standalone_guard, cash_split_guard, updated_guard)
  LOOP
    definition := pg_catalog.pg_get_functiondef(patch.signature::regprocedure);
    previous_guard := CASE WHEN strpos(definition, patch.cash_split_guard) > 0
      THEN patch.cash_split_guard ELSE patch.standalone_guard END;
    IF cardinality(string_to_array(definition, previous_guard)) <> 2 THEN
      RAISE EXCEPTION 'Could not identify the bank transfer validation in %', patch.signature;
    END IF;
    EXECUTE replace(definition, previous_guard, patch.updated_guard);
  END LOOP;
END;
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
