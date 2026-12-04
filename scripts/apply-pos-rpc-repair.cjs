const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });
const ref = new URL(process.env.VITE_SUPABASE_URL).hostname.split('.')[0];
if (!process.env.SUPABASE_ACCESS_TOKEN) throw new Error('SUPABASE_ACCESS_TOKEN is required');
const version = '20261204010000';
const name = 'repair_live_pos_rpcs';
const source = fs.readFileSync(path.resolve(__dirname, '..', 'supabase', 'migrations', `${version}_${name}.sql`), 'utf8');
const literal = value => `'${value.replaceAll("'", "''")}'`;
async function query(sql) {
  const response = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  if (!response.ok) throw new Error(`Database request failed (${response.status}): ${await response.text()}`);
  return response.json();
}
(async () => {
  const existing = await query(`SELECT version FROM supabase_migrations.schema_migrations WHERE version=${literal(version)}`);
  if (existing.length) { console.log('POS RPC repair already applied.'); return; }
  const verification = `DO $test$
  DECLARE actor uuid; terminal uuid; drawer public.cashier_sessions; product public.products;
    operation uuid:=gen_random_uuid(); bill uuid; retry uuid; current_quantity integer; method text;
  BEGIN
    SELECT id INTO actor FROM public.profiles WHERE is_active AND role='staff' LIMIT 1;
    IF actor IS NULL THEN RAISE EXCEPTION 'Active staff account required for validation'; END IF;
    PERFORM set_config('request.jwt.claim.sub',actor::text,true);
    SELECT * INTO drawer FROM public.cashier_sessions WHERE cashier_id=actor AND status='active' LIMIT 1;
    IF drawer.id IS NULL THEN
      terminal:=gen_random_uuid();
      SELECT * INTO drawer FROM public.open_cashier_session(terminal,0);
    ELSE terminal:=drawer.terminal_id; END IF;
    PERFORM public.pos_monitor_heartbeat_v2(terminal);
    PERFORM public.pos_monitor_get_held_commands(terminal);
    SELECT * INTO product FROM public.products WHERE current_stock>=4 AND price>0 LIMIT 1;
    IF product.id IS NULL THEN RAISE EXCEPTION 'Stocked product required for rollback sale validation'; END IF;
    FOREACH method IN ARRAY ARRAY['cash','seylan','dfcc'] LOOP
      operation:=gen_random_uuid();
      bill:=public.pos_complete_operation(p_client_operation_id=>operation,p_kind=>'sale',
        p_sale_items=>jsonb_build_array(jsonb_build_object('product_id',product.id,'quantity',1)),
        p_payments=>jsonb_build_array(jsonb_build_object('method',method,'amount',product.price)),
        p_terminal_id=>terminal,p_cashier_session_id=>drawer.id);
      retry:=public.pos_complete_operation(p_client_operation_id=>operation,p_kind=>'sale',
        p_sale_items=>jsonb_build_array(jsonb_build_object('product_id',product.id,'quantity',1)),
        p_payments=>jsonb_build_array(jsonb_build_object('method',method,'amount',product.price)),
        p_terminal_id=>terminal,p_cashier_session_id=>drawer.id);
      IF retry<>bill OR NOT EXISTS(SELECT 1 FROM public.sale_transactions WHERE id=bill AND status='completed') THEN
        RAISE EXCEPTION 'Sale completion/idempotency failed'; END IF;
    END LOOP;
    SELECT current_stock INTO current_quantity FROM public.products WHERE id=product.id;
    IF current_quantity<>product.current_stock-3 THEN RAISE EXCEPTION 'Stock delta incorrect'; END IF;
    PERFORM set_config('request.jwt.claim.sub','',true);
    BEGIN
      PERFORM public.pos_monitor_heartbeat_v2(terminal);
      RAISE EXCEPTION 'Unauthenticated heartbeat was allowed';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END $test$;`;
  await query(`BEGIN; SET LOCAL lock_timeout='5s'; ${source}\n${verification}\nROLLBACK;`);
  console.log('Rollback checks passed: heartbeat, held commands, cash/Seylan/DFCC sales, idempotency, stock and access rejection.');
  if (process.argv.includes('--apply')) {
    await query(`BEGIN; SET LOCAL lock_timeout='5s'; ${source}
      INSERT INTO supabase_migrations.schema_migrations(version,name,statements)
      VALUES (${literal(version)},${literal(name)},ARRAY[${literal(source)}]);
      NOTIFY pgrst, 'reload schema'; COMMIT;`);
    console.log('POS RPC repair applied. PINs and existing transactions preserved.');
  } else console.log('Dry run only; all test sales and monitoring records rolled back.');
})().catch(error => { console.error(error.message); process.exitCode=1; });
