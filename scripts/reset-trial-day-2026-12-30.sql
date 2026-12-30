-- One-time reset for the confirmed trial day, 30 December 2026, Sri Lanka time.
-- Close POS on every terminal and clear queued/held trial bills before applying.
-- Run this whole file in Supabase SQL Editor as the database owner.
-- The final call previews the affected rows. Change that call to true to apply.
-- Enter the real opening stock after applying and before the first real sale.
--
-- Setup and execution can use separate SQL Editor connections. Each function
-- call creates and consumes its temporary working tables in one transaction.
CREATE SCHEMA IF NOT EXISTS private;

CREATE OR REPLACE FUNCTION private.reset_trial_day_20261230(p_apply_reset boolean DEFAULT false)
RETURNS TABLE (reset_mode text, reset_date date, operation text, relation_name text, row_count bigint)
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout = '5s'
AS $reset$
BEGIN
DROP TABLE IF EXISTS pg_temp.trial_reset_tables, pg_temp.trial_reset_rows,
  pg_temp.trial_reset_trigger_states, pg_temp.trial_reset_results;
CREATE TEMP TABLE trial_reset_tables (
  table_oid oid PRIMARY KEY,
  table_name text NOT NULL,
  key_columns text[] NOT NULL,
  date_columns text[] NOT NULL,
  timestamp_columns text[] NOT NULL,
  processed boolean NOT NULL DEFAULT false
) ON COMMIT DROP;
CREATE TEMP TABLE trial_reset_rows (
  table_oid oid NOT NULL,
  row_key jsonb NOT NULL,
  row_data jsonb NOT NULL,
  PRIMARY KEY (table_oid, row_key)
) ON COMMIT DROP;
CREATE TEMP TABLE trial_reset_trigger_states (
  table_oid oid, trigger_name name, enabled "char"
) ON COMMIT DROP;
CREATE TEMP TABLE trial_reset_results (
  action text, table_name text, affected_rows bigint
) ON COMMIT DROP;

EXECUTE $helper$
CREATE OR REPLACE FUNCTION pg_temp.trial_reset_key(p_oid oid, p_row jsonb) RETURNS jsonb
LANGUAGE sql STABLE AS $key$
  SELECT jsonb_object_agg(column_name, p_row->column_name)
  FROM pg_temp.trial_reset_tables t, unnest(t.key_columns) column_name
  WHERE t.table_oid = p_oid;
$key$;
$helper$;


DECLARE
  rule record;
  relation regclass;
  keys text[];
  trial_date constant date := DATE '2026-12-30';
  child_columns text;
  fk record;
  inserted bigint;
  expanded bigint;
  dependency_count bigint;
BEGIN
  -- All entries dated on the trial day, plus backdated entries created that day.
  FOR rule IN SELECT * FROM (VALUES
    ('sale_transactions', 'sale_date', 'created_at'),
    ('sale_transaction_items', '', ''),
    ('sale_transaction_payments', '', ''),
    ('sale_transaction_bottles', '', ''),
    ('transaction_corrections', '', 'performed_at'),
    ('sales', 'sale_date', 'created_at'),
    ('sales_restorations', 'sale_date', 'restored_at'),
    ('purchases', 'purchase_date', 'created_at'),
    ('purchase_receipts', 'received_date', 'created_at'),
    ('supplier_purchase_orders', 'order_date', 'created_at'),
    ('supplier_purchase_order_lines', '', ''),
    ('supplier_invoices', 'received_date,invoice_date', 'created_at'),
    ('supplier_invoice_lines', '', ''),
    ('supplier_invoice_payments', 'payment_date', 'created_at'),
    ('stock_updates', 'update_date', 'created_at'),
    ('stock_updates_archive', 'update_date', 'created_at'),
    ('stock_count_sessions', 'update_date', 'created_at'),
    ('damages', 'damage_date', 'created_at'),
    ('returns', 'return_date', 'created_at'),
    ('bottles', 'date', 'created_at'),
    ('other_expense_entries', 'expense_date', 'created_at'),
    ('other_income_entries', 'income_date', 'created_at'),
    ('credit_ledger_entries', 'entry_date', 'created_at'),
    ('employee_payroll_ledger', 'entry_date', 'recorded_at'),
    ('employee_payroll_runs', '', 'posted_at'),
    ('employee_payroll_loans', 'issued_on', ''),
    ('staff_daily_attendance', 'attendance_date', 'created_at'),
    ('staff_shifts', 'shift_date', 'created_at'),
    ('cashier_sessions', 'business_date,daily_drawer_date', 'opened_at'),
    ('cash_movements', '', 'recorded_at'),
    ('day_closing_drawer_counts', '', ''),
    ('business_day_closures', 'business_date', ''),
    ('day_closing_report_snapshots', 'business_date', ''),
    ('day_closing_cash', 'business_date', ''),
    ('daily_cash_distributions', 'business_date', ''),
    ('cashier_opening_allocations', 'business_date', ''),
    ('safe_cash_closures', 'business_date', ''),
    ('safe_money_entries', 'entry_date,day_closing_date', 'created_at'),
    ('manager_cash_ledger', 'entry_date', 'recorded_at'),
    ('pos_product_payouts', 'business_date', 'recorded_at'),
    ('pos_checkout_approvals', '', 'created_at'),
    ('inventory_movements', '', 'occurred_at'),
    ('tax_register_documents', 'tax_date', 'created_at'),
    ('tax_register_lines', '', ''),
    ('tax_filing_months', '', 'locked_at,filed_at,created_at')
  ) AS rules(table_name, date_columns, timestamp_columns)
  LOOP
    relation := to_regclass('public.' || rule.table_name);
    IF relation IS NULL THEN CONTINUE; END IF;
    SELECT array_agg(a.attname ORDER BY k.position) INTO keys
      FROM pg_constraint c CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY k(number, position)
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.number
      WHERE c.conrelid = relation AND c.contype = 'p';
    IF keys IS NULL THEN RAISE EXCEPTION 'Review required: % has no primary key', relation; END IF;
    INSERT INTO pg_temp.trial_reset_tables VALUES
      (relation, rule.table_name, keys, string_to_array(rule.date_columns, ','),
       string_to_array(rule.timestamp_columns, ','), false);
  END LOOP;

  -- Block concurrent drawer closing and financial writes during the snapshot/reset.
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  FOR rule IN SELECT table_oid FROM pg_temp.trial_reset_tables ORDER BY table_oid LOOP
    EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE', rule.table_oid::regclass);
  END LOOP;
  LOCK TABLE public.products IN ACCESS EXCLUSIVE MODE;
  IF to_regclass('public.credit_customers') IS NOT NULL THEN
    LOCK TABLE public.credit_customers IN ACCESS EXCLUSIVE MODE;
  END IF;

  FOR rule IN SELECT * FROM pg_temp.trial_reset_tables LOOP
    -- A later trading day requires a separate plan because stock is being zeroed.
    EXECUTE format($sql$
      SELECT count(*) FROM %s t WHERE
        EXISTS (SELECT 1 FROM unnest($1) field WHERE nullif(to_jsonb(t)->>field, '')::date > $3)
        OR (NOT EXISTS (SELECT 1 FROM unnest($1) field WHERE nullif(to_jsonb(t)->>field, '') IS NOT NULL)
          AND EXISTS (SELECT 1 FROM unnest($2) field
            WHERE (nullif(to_jsonb(t)->>field, '')::timestamptz AT TIME ZONE 'Asia/Colombo')::date > $3))
    $sql$, rule.table_oid::regclass) INTO dependency_count USING rule.date_columns, rule.timestamp_columns, trial_date;
    IF dependency_count > 0 THEN
      RAISE EXCEPTION 'Later activity exists in %. Stop and review before resetting stock.', rule.table_name;
    END IF;
    EXECUTE format($sql$
      INSERT INTO pg_temp.trial_reset_rows
      SELECT $1, pg_temp.trial_reset_key($1, to_jsonb(t)), to_jsonb(t) FROM %s t
      WHERE EXISTS (SELECT 1 FROM unnest($2) field WHERE nullif(to_jsonb(t)->>field, '')::date = $4)
         OR EXISTS (SELECT 1 FROM unnest($3) field
           WHERE (nullif(to_jsonb(t)->>field, '')::timestamptz AT TIME ZONE 'Asia/Colombo')::date = $4)
      ON CONFLICT DO NOTHING
    $sql$, rule.table_oid::regclass) USING rule.table_oid, rule.date_columns, rule.timestamp_columns, trial_date;
  END LOOP;

  -- Include dependent payments, lines, counts and corrections regardless of their own timestamps.
  LOOP
    expanded := 0;
    FOR fk IN SELECT c.*, n.nspname FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE c.contype = 'f' AND c.confrelid IN (SELECT table_oid FROM pg_temp.trial_reset_rows)
    LOOP
      SELECT string_agg(format('(to_jsonb(child)->%L) = (parent.row_data->%L)', ca.attname, pa.attname), ' AND ')
        INTO child_columns FROM unnest(fk.conkey, fk.confkey) pair(child_number, parent_number)
        JOIN pg_attribute ca ON ca.attrelid = fk.conrelid AND ca.attnum = pair.child_number
        JOIN pg_attribute pa ON pa.attrelid = fk.confrelid AND pa.attnum = pair.parent_number;
      EXECUTE format('SELECT count(*) FROM %s child JOIN pg_temp.trial_reset_rows parent ON parent.table_oid = $1 AND %s',
        fk.conrelid::regclass, child_columns) INTO dependency_count USING fk.confrelid;
      IF dependency_count = 0 THEN CONTINUE; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_temp.trial_reset_tables WHERE table_oid = fk.conrelid) THEN
        RAISE EXCEPTION 'Review required: related records exist in %', fk.conrelid::regclass;
      END IF;
      EXECUTE format($sql$
        INSERT INTO pg_temp.trial_reset_rows
        SELECT $1, pg_temp.trial_reset_key($1, to_jsonb(child)), to_jsonb(child)
        FROM %s child JOIN pg_temp.trial_reset_rows parent ON parent.table_oid = $2 AND %s
        ON CONFLICT DO NOTHING
      $sql$, fk.conrelid::regclass, child_columns) USING fk.conrelid, fk.confrelid;
      GET DIAGNOSTICS inserted = ROW_COUNT;
      expanded := expanded + inserted;
    END LOOP;
    EXIT WHEN expanded = 0;
  END LOOP;

  -- Do not let a browser replay trial bills after the server records have gone.
  IF to_regclass('public.pos_device_health') IS NOT NULL THEN
    EXECUTE $sql$
      SELECT count(*) FROM public.pos_device_health d
      WHERE d.queue_count > 0 AND d.device_id IN (
        SELECT (row_data->>'terminal_id')::uuid FROM pg_temp.trial_reset_rows
        WHERE table_oid = to_regclass('public.cashier_sessions')
      )
    $sql$ INTO dependency_count;
    IF dependency_count > 0 THEN
      RAISE EXCEPTION 'Trial POS devices still report queued bills. Clear their queued/held trial bills and refresh device status first.';
    END IF;
  END IF;
END;

INSERT INTO pg_temp.trial_reset_results
SELECT 'Delete trial rows', t.table_name, count(*)
FROM pg_temp.trial_reset_rows r JOIN pg_temp.trial_reset_tables t ON t.table_oid = r.table_oid
GROUP BY t.table_name;
INSERT INTO pg_temp.trial_reset_results
SELECT 'Set product stock to zero', 'products', count(*) FROM public.products WHERE current_stock <> 0;

IF p_apply_reset THEN
DECLARE
  rule record;
  trigger_state record;
  candidate oid;
  deleted_count bigint;
  expected_count bigint;
  remaining_count bigint;
  backup_schema constant text := 'trial_backup_20261230';
BEGIN
  IF to_regnamespace(backup_schema) IS NOT NULL THEN
    RAISE EXCEPTION 'Backup schema % already exists. This reset may already have been applied.', backup_schema;
  END IF;
  EXECUTE format('CREATE SCHEMA %I', backup_schema);
  EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC, anon, authenticated', backup_schema);
  EXECUTE format('CREATE TABLE %I.reset_manifest AS SELECT now() AS backed_up_at, * FROM pg_temp.trial_reset_results', backup_schema);
  FOR rule IN
    SELECT table_oid, table_name FROM pg_temp.trial_reset_tables
    UNION SELECT 'public.products'::regclass::oid, 'products'
    UNION SELECT c.oid, 'credit_customers' FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'credit_customers'
  LOOP
    EXECUTE format('CREATE TABLE %I.%I AS TABLE %s', backup_schema, rule.table_name, rule.table_oid::regclass);
  END LOOP;

  -- Preserve exact trigger states. Foreign-key constraints remain enforced.
  INSERT INTO pg_temp.trial_reset_trigger_states
    SELECT tgrelid, tgname, tgenabled FROM pg_trigger
    WHERE NOT tgisinternal AND tgrelid IN (
      SELECT table_oid FROM pg_temp.trial_reset_tables UNION SELECT 'public.products'::regclass::oid
      UNION SELECT to_regclass('public.credit_customers')::oid
    );
  FOR trigger_state IN SELECT * FROM pg_temp.trial_reset_trigger_states LOOP
    EXECUTE format('ALTER TABLE %s DISABLE TRIGGER %I', trigger_state.table_oid::regclass, trigger_state.trigger_name);
  END LOOP;

  -- Reverse the removed credit entries against their customer balance.
  IF to_regclass('public.credit_customers') IS NOT NULL THEN
    EXECUTE $sql$
      UPDATE public.credit_customers customer SET outstanding_balance = customer.outstanding_balance - removed.net
      FROM (
        SELECT (r.row_data->>'customer_id')::uuid AS customer_id,
          sum(CASE WHEN r.row_data->>'entry_type' = 'sale' THEN (r.row_data->>'amount')::numeric
            ELSE -(r.row_data->>'amount')::numeric END) AS net
        FROM pg_temp.trial_reset_rows r WHERE r.table_oid = to_regclass('public.credit_ledger_entries')
        GROUP BY 1
      ) removed WHERE customer.id = removed.customer_id
    $sql$;
  END IF;

  -- Delete children before parents using the installed foreign-key graph.
  LOOP
    SELECT t.table_oid INTO candidate FROM pg_temp.trial_reset_tables t
    WHERE NOT t.processed AND NOT EXISTS (
      SELECT 1 FROM pg_constraint c JOIN pg_temp.trial_reset_tables child ON child.table_oid = c.conrelid
      WHERE c.contype = 'f' AND c.confrelid = t.table_oid AND c.conrelid <> c.confrelid AND NOT child.processed
    ) ORDER BY t.table_oid LIMIT 1;
    IF candidate IS NULL THEN
      IF EXISTS (SELECT 1 FROM pg_temp.trial_reset_tables WHERE NOT processed) THEN
        RAISE EXCEPTION 'Review required: circular table dependencies prevent this reset';
      END IF;
      EXIT;
    END IF;
    SELECT count(*) INTO expected_count FROM pg_temp.trial_reset_rows WHERE table_oid = candidate;
    EXECUTE format($sql$
      DELETE FROM %s t USING pg_temp.trial_reset_rows r
      WHERE r.table_oid = $1 AND pg_temp.trial_reset_key($1, to_jsonb(t)) = r.row_key
    $sql$, candidate::regclass) USING candidate;
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    IF deleted_count <> expected_count THEN
      RAISE EXCEPTION 'Delete count changed for %: expected %, removed %', candidate::regclass, expected_count, deleted_count;
    END IF;
    UPDATE pg_temp.trial_reset_tables SET processed = true WHERE table_oid = candidate;
  END LOOP;

  IF to_regclass('public.supplier_purchase_order_lines') IS NOT NULL THEN
    UPDATE public.supplier_purchase_order_lines line SET received_quantity = line.received_quantity - removed.quantity
    FROM (
      SELECT (invoice.row_data->>'order_id')::uuid AS order_id, (item.row_data->>'product_id')::uuid AS product_id,
        sum((item.row_data->>'quantity')::integer) AS quantity
      FROM pg_temp.trial_reset_rows invoice JOIN pg_temp.trial_reset_rows item
        ON item.row_data->>'invoice_id' = invoice.row_data->>'id'
      WHERE invoice.table_oid = to_regclass('public.supplier_invoices')
        AND item.table_oid = to_regclass('public.supplier_invoice_lines')
      GROUP BY 1, 2
    ) removed WHERE line.order_id = removed.order_id AND line.product_id = removed.product_id;
  END IF;

  IF to_regclass('public.sale_transactions') IS NOT NULL THEN
    UPDATE public.sale_transactions t SET correction_state = 'none'
    WHERE t.id IN (
      SELECT (row_data->>'original_transaction_id')::uuid FROM pg_temp.trial_reset_rows
      WHERE table_oid = to_regclass('public.transaction_corrections')
    ) AND NOT EXISTS (SELECT 1 FROM public.transaction_corrections c WHERE c.original_transaction_id = t.id);
  END IF;

  IF to_regclass('public.credit_ledger_entries') IS NOT NULL THEN
    WITH affected AS (
      SELECT DISTINCT (row_data->>'customer_id')::uuid AS id FROM pg_temp.trial_reset_rows
      WHERE table_oid = to_regclass('public.credit_ledger_entries')
    ), entries AS (
      SELECT e.id, e.customer_id, e.entry_date, e.created_at,
        CASE WHEN e.entry_type = 'sale' THEN e.amount ELSE -e.amount END AS signed_amount
      FROM public.credit_ledger_entries e JOIN affected a ON a.id = e.customer_id
    ), balances AS (
      SELECT e.id, c.outstanding_balance - sum(e.signed_amount) OVER (PARTITION BY e.customer_id)
        + sum(e.signed_amount) OVER (PARTITION BY e.customer_id ORDER BY e.entry_date, e.created_at, e.id) AS balance
      FROM entries e JOIN public.credit_customers c ON c.id = e.customer_id
    )
    UPDATE public.credit_ledger_entries e SET balance_after = b.balance FROM balances b WHERE e.id = b.id;
  END IF;

  -- Restore triggers before changing stock so the zero baseline is recorded in inventory history.
  FOR trigger_state IN SELECT * FROM pg_temp.trial_reset_trigger_states LOOP
    EXECUTE format('ALTER TABLE %s %s TRIGGER %I', trigger_state.table_oid::regclass,
      CASE trigger_state.enabled WHEN 'D' THEN 'DISABLE' WHEN 'R' THEN 'ENABLE REPLICA'
        WHEN 'A' THEN 'ENABLE ALWAYS' ELSE 'ENABLE' END, trigger_state.trigger_name);
  END LOOP;
  PERFORM set_config('app.inventory_reason', 'Trial reset 2026-12-30 - enter real opening stock', true);
  PERFORM set_config('app.inventory_reference', backup_schema, true);
  UPDATE public.products SET current_stock = 0, updated_at = now() WHERE current_stock <> 0;
  SELECT count(*) INTO remaining_count FROM public.products WHERE current_stock <> 0;
  IF remaining_count <> 0 THEN RAISE EXCEPTION 'Product stock reset failed'; END IF;

  FOR rule IN SELECT * FROM pg_temp.trial_reset_tables WHERE table_name <> 'inventory_movements' LOOP
    EXECUTE format($sql$
      SELECT count(*) FROM %s t JOIN pg_temp.trial_reset_rows r
      ON r.table_oid = $1 AND pg_temp.trial_reset_key($1, to_jsonb(t)) = r.row_key
    $sql$, rule.table_oid::regclass) INTO remaining_count USING rule.table_oid;
    IF remaining_count <> 0 THEN RAISE EXCEPTION 'Trial rows remain in %', rule.table_name; END IF;
  END LOOP;
  INSERT INTO pg_temp.trial_reset_results VALUES ('Backup created', backup_schema, 1);
END;
END IF;

RETURN QUERY
SELECT CASE WHEN p_apply_reset THEN 'APPLIED' ELSE 'PREVIEW ONLY' END,
  DATE '2026-12-30', r.action, r.table_name, r.affected_rows
FROM pg_temp.trial_reset_results r
ORDER BY r.action, r.table_name;
END;
$reset$;

REVOKE ALL ON FUNCTION private.reset_trial_day_20261230(boolean) FROM PUBLIC, anon, authenticated;

-- Preview first. Change false to true here after reviewing the affected rows.
SELECT * FROM private.reset_trial_day_20261230(false);
