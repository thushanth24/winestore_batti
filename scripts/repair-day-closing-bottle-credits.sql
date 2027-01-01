-- Restore bottle credits on projects still running the legacy Day Closing report.
-- New snapshots capture the credit at close. Existing snapshots read it from POS.
BEGIN;

DO $repair$
DECLARE
  credit_query constant text := $sql$
    SELECT coalesce(sum(t.bottle_credit - coalesce(original.bottle_credit, 0)), 0)
    FROM public.sale_transactions t
    LEFT JOIN public.transaction_corrections c
      ON t.kind = 'reversal' AND c.reversal_transaction_id = t.id
    LEFT JOIN public.sale_transactions original ON original.id = c.original_transaction_id
    WHERE t.sale_date = %s AND t.status = 'completed' AND t.kind <> 'damage'
  $sql$;
  target record;
  definition text;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    (
      'public.get_day_closing_report(date)'::regprocedure,
      $old$'drawer_pay_ins',$old$,
      format($new$'bottle_credit', coalesce((snapshot->>'bottle_credit')::numeric, (%s)),
      'drawer_pay_ins',$new$, format(credit_query, 'p_date'))
    ),
    (
      'public.snapshot_day_closing_report()'::regprocedure,
      $old$jsonb_build_object('closed_at', NEW.closed_at)$old$,
      format($new$jsonb_build_object('closed_at', NEW.closed_at, 'bottle_credit', (%s))$new$,
        format(credit_query, 'NEW.business_date'))
    )
  ) AS targets(signature, original_sql, updated_sql)
  LOOP
    definition := pg_get_functiondef(target.signature);
    IF strpos(definition, $field$'bottle_credit'$field$) > 0 THEN
      CONTINUE;
    END IF;
    IF cardinality(string_to_array(definition, target.original_sql)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition for %, no Day Closing changes applied', target.signature;
    END IF;
    EXECUTE replace(definition, target.original_sql, target.updated_sql);
  END LOOP;
END;
$repair$;

COMMIT;
