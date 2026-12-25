const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { createClient } = require('@supabase/supabase-js');
const { parse } = require('dotenv');

const env = parse(readFileSync(resolve(__dirname, '..', '.env')));
const apply = process.argv.includes('--apply');
const marker = 'winestore_pin_setup_role';
const accountSlots = [
  { key: 'STAFF_1', seed: 'STAFF', email: 'staff1.seed@winestore.app', name: 'Staff 1', role: 'staff' },
  { key: 'STAFF_2', seed: 'STAFF_2', email: 'staff2.seed@winestore.app', name: 'Staff 2', role: 'staff' },
  { key: 'MANAGER', seed: 'MANAGER', email: 'manager.seed@winestore.app', name: 'Manager', role: 'manager' },
  { key: 'ADMIN', seed: 'ADMIN', email: 'admin.seed@winestore.app', name: 'Admin', role: 'admin' },
];

const accountInput = `
  SELECT * FROM jsonb_to_recordset($1::jsonb)
    AS account(email text, id uuid, role text, pin text)
`;
const pinPolicy = `
  to_regprocedure('public.resolve_pin_login_secure(text,text)') IS NOT NULL
  AND to_regprocedure('public.resolve_cashier_pin_secure(text,text,uuid)') IS NULL
`;
const pinConflicts = `
  SELECT 1 FROM input i
  JOIN auth.users u ON u.encrypted_password = extensions.crypt(NULLIF(i.pin, ''), u.encrypted_password)
  JOIN public.profiles p ON p.id = u.id AND p.pin_enabled
  WHERE NOT EXISTS (SELECT 1 FROM input planned WHERE planned.email = lower(u.email))
`;

async function main() {
  if (process.argv.slice(2).some(arg => !['--apply', '--dry-run'].includes(arg)) ||
      (apply && process.argv.includes('--dry-run'))) {
    throw new Error('Use --apply to write to Supabase, or --dry-run to preview.');
  }

  const accounts = accountSlots.map(slot => {
    const pinVariable = `WINESTORE_${slot.key}_PIN`;
    const pin = env[pinVariable] || '';
    const email = (env[`SEED_${slot.seed}_EMAIL`] || slot.email).toLowerCase();
    const id = (env[`SEED_${slot.seed}_USER_ID`] || '').toLowerCase() || null;
    if ((apply || pin) && !/^[0-9]{4}$/.test(pin)) {
      throw new Error(`Set ${pinVariable} to a four-digit PIN in .env.`);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        (id && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id))) {
      throw new Error(`Check the email and optional Auth user ID for ${slot.name} in .env.`);
    }
    return { email, id, pin, name: slot.name, role: slot.role };
  });
  const pins = accounts.map(account => account.pin).filter(Boolean);
  if (new Set(pins).size !== pins.length ||
      new Set(accounts.map(account => account.email)).size !== accounts.length) {
    throw new Error('Each of the four accounts needs a distinct PIN and email address.');
  }
  const project = /^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/.exec(env.VITE_SUPABASE_URL || '');
  if (!project || !env.SUPABASE_ACCESS_TOKEN) {
    throw new Error('Set the hosted VITE_SUPABASE_URL and SUPABASE_ACCESS_TOKEN in .env.');
  }

  const api = `https://api.supabase.com/v1/projects/${project[1]}`;
  async function management(path, body) {
    const response = await fetch(api + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`Supabase ${path.split('?')[0]} failed (HTTP ${response.status}).`);
    return response.json();
  }

  function query(path, statement) {
    return management(path, { query: statement, parameters: [JSON.stringify(accounts)] });
  }

  const checks = await query('/database/query/read-only', `
    WITH input AS (${accountInput})
    SELECT i.email, u.id, p.role, p.is_active,
           u.raw_app_meta_data ->> '${marker}' AS pending_role,
           (${pinPolicy}) AS supported_policy,
           EXISTS (${pinConflicts}) AS pin_conflict
    FROM input i
    LEFT JOIN auth.users u ON lower(u.email) = i.email
    LEFT JOIN public.profiles p ON p.id = u.id AND lower(p.email) = i.email
  `);
  if (checks.length !== accounts.length) throw new Error('Could not identify four distinct Auth accounts.');
  if (!checks.every(check => check.supported_policy)) {
    throw new Error('This command requires the deployed four-digit, all-role Supabase PIN policy.');
  }
  if (checks.some(check => check.pin_conflict)) {
    throw new Error('One of the configured PINs already belongs to an account outside this setup.');
  }

  const missing = accounts.filter(account => {
    const current = checks.find(check => check.email === account.email);
    const matchingRole = current.role === account.role && current.is_active;
    const pendingSetup = current.role === 'staff' && current.pending_role === account.role;
    if ((account.id && account.id !== current.id) || (current.id && !matchingRole && !pendingSetup)) {
      throw new Error(`Account identity, role, or active status differs for ${account.email}.`);
    }
    account.id = current.id;
    console.log(`${account.name} (${account.email}) — ${current.id ? 'use existing profile' : 'create profile'}`);
    return !current.id;
  });
  if (!apply) {
    console.log('Preview only. Fill in the four PINs in .env and run npm run accounts:provision -- --apply.');
    return;
  }

  if (missing.length) {
    const keys = await management('/api-keys?reveal=true');
    const adminKey = keys.find(key => key.name === 'service_role')?.api_key;
    if (!adminKey) throw new Error('Supabase did not return the project service_role key.');
    const client = createClient(env.VITE_SUPABASE_URL, adminKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    for (const account of missing) {
      const { data, error } = await client.auth.admin.createUser({
        email: account.email,
        password: `${randomBytes(24).toString('hex')}Aa1!`,
        email_confirm: true,
        user_metadata: { full_name: account.name },
        app_metadata: { [marker]: account.role },
      });
      if (error || !data.user) {
        throw new Error(`Could not create the Auth user for ${account.email}. Rerun to resume setup.`);
      }
      account.id = data.user.id;
    }
  }

  // Apply all four PINs together. Auth creates pending users with random passwords first,
  // so an interrupted run can resume by email before any of the configured PINs work.
  const updated = await query('/database/query', `
    WITH input AS (${accountInput}),
    eligible AS MATERIALIZED (
      SELECT i.*
      FROM input i
      JOIN auth.users u ON u.id = i.id AND lower(u.email) = i.email
      JOIN public.profiles p ON p.id = i.id AND lower(p.email) = i.email
      WHERE (p.role::text = i.role AND p.is_active)
         OR (p.role = 'staff' AND u.raw_app_meta_data ->> '${marker}' = i.role)
      ORDER BY i.id
      FOR UPDATE OF u, p
    ), changed AS (
      UPDATE auth.users u SET
        encrypted_password = CASE
          WHEN u.encrypted_password = extensions.crypt(e.pin, u.encrypted_password) THEN u.encrypted_password
          ELSE extensions.crypt(e.pin, extensions.gen_salt('bf'))
        END,
        raw_app_meta_data = u.raw_app_meta_data - '${marker}'
      FROM eligible e
      WHERE u.id = e.id AND (SELECT count(*) FROM eligible) = 4
        AND (${pinPolicy}) AND NOT EXISTS (${pinConflicts})
      RETURNING u.id, e.role
    )
    UPDATE public.profiles p
    SET role = c.role::public.user_role, is_active = true, pin_enabled = true
    FROM changed c WHERE p.id = c.id
    RETURNING p.email, p.role
  `);
  if (updated.length !== accounts.length) {
    throw new Error('PINs were not applied because the account state or PIN availability changed. Run a preview and retry.');
  }
  console.log('Supabase PIN setup is complete for two staff accounts, one manager, and one admin.');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
