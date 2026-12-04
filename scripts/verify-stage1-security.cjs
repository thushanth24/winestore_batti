const fs = require('fs');
const path = require('path');
const readline = require('readline');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const projectRef = new URL(process.env.VITE_SUPABASE_URL).hostname.split('.')[0];
const migration = path.resolve(__dirname, '..', 'supabase', 'migrations', '20261122000000_harden_admin_security.sql');
const apply = process.argv.includes('--apply');
const finalize = process.argv.includes('--finalize');
const record = process.argv.includes('--record');

if (process.stdin.isTTY) process.stdin.setRawMode(true);
const input = readline.createInterface({ input: process.stdin, terminal: false });
input.once('line', async (token) => {
  input.close();
  async function query(sql) {
    const response = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: sql }),
    });
    if (!response.ok) throw new Error(`Management query failed (HTTP ${response.status})`);
    return response.json();
  }

  try {
    const inspect = `
      SELECT 'policy' AS kind, tablename AS object_name, policyname AS detail,
             cmd || ': ' || coalesce(qual, '') || ' / ' || coalesce(with_check, '') AS definition
      FROM pg_policies WHERE schemaname = 'public'
        AND tablename IN ('profiles', 'sales', 'sales_restorations')
      UNION ALL
      SELECT 'function', proname, pg_get_function_identity_arguments(p.oid),
             CASE WHEN prosecdef THEN 'security definer' ELSE 'invoker' END
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND proname IN
        ('insert_sales_records', 'handle_sales_restoration', 'handle_sales_restoration_legacy_internal')
      ORDER BY kind, object_name, detail`;
    const before = await query(inspect);
    console.log(JSON.stringify({ projectRef, phase: 'before', rows: before }, null, 2));
    if (apply) {
      await query(fs.readFileSync(migration, 'utf8'));
      console.log(JSON.stringify({ projectRef, migration: path.basename(migration), applied: true }));
      const after = await query(inspect);
      console.log(JSON.stringify({ projectRef, phase: 'after', rows: after }, null, 2));
    }
    if (finalize) {
      await query(`
        REVOKE ALL ON FUNCTION public.insert_sales_records(JSONB) FROM anon;
        REVOKE ALL ON FUNCTION public.handle_sales_restoration(UUID, UUID, INTEGER, UUID) FROM anon;
      `);
    }
    if (record) {
      await query(`
        INSERT INTO supabase_migrations.schema_migrations (version, name)
        VALUES ('20261122000000', 'harden_admin_security')
        ON CONFLICT (version) DO NOTHING;
      `);
    }
    const privileges = await query(`
      SELECT proname, pg_get_function_identity_arguments(p.oid) AS arguments,
             p.proacl::text AS grants,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute,
             has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_execute
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND proname IN
        ('insert_sales_records', 'handle_sales_restoration', 'handle_sales_restoration_legacy_internal')
      ORDER BY proname`);
    const ledger = await query(`
      SELECT EXISTS (
        SELECT 1 FROM supabase_migrations.schema_migrations
        WHERE version = '20261122000000'
      ) AS migration_recorded`);
    const ledgerColumns = await query(`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'supabase_migrations' AND table_name = 'schema_migrations'
      ORDER BY ordinal_position`);
    console.log(JSON.stringify({ projectRef, privileges, ledger, ledgerColumns }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
});
