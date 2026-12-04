const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });

const root = path.resolve(__dirname, '..');
const ref = new URL(process.env.VITE_SUPABASE_URL).hostname.split('.')[0];
if (!process.env.SUPABASE_ACCESS_TOKEN) throw new Error('SUPABASE_ACCESS_TOKEN is required');
const apply = process.argv.includes('--apply');
const migrations = [
  ['20261123020000', 'stage4_5_cashier_sessions'],
  ['20261204000000', 'repair_cashier_expected_cash'],
];
const literal = value => `'${value.replaceAll("'", "''")}'`;
async function query(sql) {
  const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  if (!response.ok) throw new Error(`Database request failed (${response.status}): ${await response.text()}`);
  return response.json();
}

(async () => {
  const recorded = await query(`SELECT version FROM supabase_migrations.schema_migrations
    WHERE version IN (${migrations.map(([version]) => literal(version)).join(',')})`);
  const sql = migrations.filter(([version]) => !recorded.some(row => row.version === version))
    .map(([version, name]) => {
      const source = fs.readFileSync(path.join(root, 'supabase', 'migrations', `${version}_${name}.sql`), 'utf8');
      return `${source}\nINSERT INTO supabase_migrations.schema_migrations(version,name,statements)
        VALUES (${literal(version)},${literal(name)},ARRAY[${literal(source)}]);`;
    }).join('\n');
  if (!sql) { console.log('Cashier-session repair is already recorded.'); return; }

  // Exercise the drawer lifecycle inside the same transaction as the schema,
  // rolling everything back before performing the actual deployment.
  const verify = `DO $test$
    DECLARE staff_id uuid; terminal_id uuid := gen_random_uuid(); drawer public.cashier_sessions; total numeric;
    BEGIN
      SELECT id INTO staff_id FROM public.profiles WHERE role='staff' AND is_active
        AND NOT EXISTS (SELECT 1 FROM public.cashier_sessions s WHERE s.cashier_id=profiles.id AND s.status='active') LIMIT 1;
      IF staff_id IS NULL THEN RAISE EXCEPTION 'No available staff account for rollback validation'; END IF;
      PERFORM set_config('request.jwt.claim.sub',staff_id::text,true);
      PERFORM public.get_active_cashier_session(terminal_id);
      SELECT * INTO drawer FROM public.open_cashier_session(terminal_id,100);
      PERFORM public.record_cash_movement(drawer.id,terminal_id,'cash_in',20,'Rollback verification');
      PERFORM public.record_cash_movement(drawer.id,terminal_id,'cash_out',5,'Rollback verification');
      total := public.cashier_session_expected_cash(drawer.id);
      IF total <> 115 THEN RAISE EXCEPTION 'Expected 115, got %',total; END IF;
      SELECT * INTO drawer FROM public.close_cashier_session(drawer.id,terminal_id,115);
      IF drawer.status <> 'closed' OR drawer.cash_difference <> 0 THEN RAISE EXCEPTION 'Drawer close verification failed'; END IF;
      PERFORM set_config('request.jwt.claim.sub','',true);
      BEGIN
        PERFORM public.get_active_cashier_session(terminal_id);
        RAISE EXCEPTION 'Unauthenticated session lookup was allowed';
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END $test$;`;
  await query(`BEGIN; SET LOCAL lock_timeout='5s'; ${sql}\n${verify}\nROLLBACK;`);
  console.log('Rollback validation passed: lookup, opening, cash in/out, expected cash, closing and access rejection.');
  if (apply) {
    await query(`BEGIN; SET LOCAL lock_timeout='5s'; ${sql}\nNOTIFY pgrst, 'reload schema'; COMMIT;`);
    console.log(`Cashier-session repair applied to ${ref}; schema reload requested. PIN configuration unchanged.`);
  } else console.log('Dry run only; no database changes persisted. Use --apply to install.');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
