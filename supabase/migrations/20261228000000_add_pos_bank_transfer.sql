BEGIN;

ALTER TABLE public.sale_transactions
  DROP CONSTRAINT sale_transactions_payment_method_check,
  ADD CONSTRAINT sale_transactions_payment_method_check
    CHECK (payment_method IN ('cash', 'seylan', 'dfcc', 'credit', 'split', 'bank_transfer'));

ALTER TABLE public.sale_transaction_payments
  DROP CONSTRAINT sale_transaction_payments_method_check,
  ADD CONSTRAINT sale_transaction_payments_method_check
    CHECK (method IN ('cash', 'seylan', 'dfcc', 'credit', 'bank_transfer'));

-- Preserve the installed checkout pricing, authorization, and correction logic.
DO $migration$
DECLARE
  patch record;
  definition text;
BEGIN
  FOR patch IN SELECT * FROM (VALUES
    (
      'public.pos_complete_operation_internal(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)',
      $old$x->>'method' NOT IN ('cash','seylan','dfcc','credit')$old$,
      $new$x->>'method' NOT IN ('cash','seylan','dfcc','credit','bank_transfer')
      OR (x->>'method' = 'bank_transfer' AND (v_total <= 0 OR v_payment_count <> 1))$new$
    ),
    (
      'public.correct_pos_transaction(uuid,uuid,text,uuid,jsonb)',
      $old$x.method NOT IN ('cash','seylan','dfcc','credit')$old$,
      $new$x.method NOT IN ('cash','seylan','dfcc','credit','bank_transfer')
        OR (x.method = 'bank_transfer' AND (v_total <= 0 OR jsonb_array_length(v_payments) <> 1))$new$
    ),
    (
      'public.build_day_closing_financial_report(date)',
      $old$COALESCE(sum(pay.amount) FILTER (WHERE pay.method IN ('seylan', 'dfcc')), 0) AS card$old$,
      $new$COALESCE(sum(pay.amount) FILTER (WHERE pay.method IN ('seylan', 'dfcc')), 0) AS card,
           COALESCE(sum(pay.amount) FILTER (WHERE pay.method = 'bank_transfer'), 0) AS bank_transfer$new$
    )
  ) AS changes(signature, previous_sql, updated_sql)
  LOOP
    definition := pg_catalog.pg_get_functiondef(patch.signature::regprocedure);
    IF cardinality(string_to_array(definition, patch.previous_sql)) <> 2 THEN
      RAISE EXCEPTION 'Could not identify the payment SQL in %', patch.signature;
    END IF;
    EXECUTE replace(definition, patch.previous_sql, patch.updated_sql);
  END LOOP;
END;
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
