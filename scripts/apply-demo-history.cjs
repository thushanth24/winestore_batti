const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const root = path.resolve(__dirname, '..');
const migrationPath = path.join(root, 'supabase', 'migrations', '20261108000000_seed_regal_demo_history.sql');
const accessToken = process.env.SUPABASE_ACCESS_TOKEN;
const configuredUrl = process.env.VITE_SUPABASE_URL;
const configuredProjectRef = configuredUrl ? new URL(configuredUrl).hostname.split('.')[0] : null;
const projectRef = process.env.SUPABASE_PROJECT_REF || configuredProjectRef;
const dryRun = process.argv.includes('--dry-run');

if (!projectRef) throw new Error('SUPABASE_PROJECT_REF or VITE_SUPABASE_URL is required');
if (!fs.existsSync(migrationPath)) {
  throw new Error('Demo migration is missing. Run: npm run demo:generate');
}
if (configuredProjectRef && projectRef !== configuredProjectRef) {
  throw new Error(`Project mismatch: .env uses ${configuredProjectRef}, but SUPABASE_PROJECT_REF is ${projectRef}`);
}

const sql = fs.readFileSync(migrationPath, 'utf8');
if (dryRun) {
  console.log(JSON.stringify({ projectRef, migrationPath, bytes: Buffer.byteLength(sql), liveWrite: false }, null, 2));
  process.exit(0);
}
if (!accessToken) {
  throw new Error('SUPABASE_ACCESS_TOKEN is required for the live seed. Use a short-lived Supabase personal access token.');
}

async function query(statement) {
  const response = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: statement }),
  });
  if (!response.ok) {
    throw new Error(`Supabase query failed (${response.status}): ${await response.text()}`);
  }
  return response.json();
}

(async () => {
  await query(sql);
  const verification = await query(`
    WITH report_day AS (
      SELECT (
        substr(md5(seed_key), 1, 8) || '-' || substr(md5(seed_key), 9, 4) || '-' ||
        substr(md5(seed_key), 13, 4) || '-' || substr(md5(seed_key), 17, 4) || '-' ||
        substr(md5(seed_key), 21, 12)
      )::uuid AS id
      FROM (
        SELECT 'regal-demo-sale:2026-11-08:' || transaction_no AS seed_key
        FROM generate_series(1, 32) transaction_no
      ) seeded_sales
    )
    SELECT
      (SELECT count(*) FROM public.sale_transactions
        WHERE created_at >= '2026-08-10 00:00:00+05:30'
          AND created_at < '2026-11-09 00:00:00+05:30') AS transactions,
      (SELECT count(*) FROM public.sale_transaction_items item
        JOIN public.sale_transactions transaction ON transaction.id = item.transaction_id
        WHERE transaction.created_at >= '2026-08-10 00:00:00+05:30'
          AND transaction.created_at < '2026-11-09 00:00:00+05:30') AS items,
      (SELECT count(*) FROM public.business_day_closures
        WHERE business_date BETWEEN DATE '2026-08-10' AND DATE '2026-11-07') AS closed_days,
      (SELECT coalesce(sum(quantity * unit_price), 0)
        FROM public.sale_transaction_items WHERE line_type = 'sale'
          AND transaction_id IN (SELECT id FROM report_day)) AS sample_day_gross,
      (SELECT coalesce(sum(quantity), 0)
        FROM public.sale_transaction_items WHERE line_type = 'sale'
          AND transaction_id IN (SELECT id FROM report_day)) AS sample_day_items,
      (SELECT coalesce(sum(quantity * unit_price), 0)
        FROM public.sale_transaction_bottles
        WHERE transaction_id IN (SELECT id FROM report_day)) AS sample_day_bottle_deduction,
      (SELECT count(*) FROM public.business_day_closures
        WHERE business_date = DATE '2026-11-08') AS today_closure_count
  `);
  console.log(JSON.stringify({ projectRef, applied: true, verification }, null, 2));
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
