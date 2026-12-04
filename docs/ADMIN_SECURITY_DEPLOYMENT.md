# Administration and Security Deployment Runbook

This runbook covers Stages 2-10 and the additive verification repair. It does not authorize a production deployment.

## Current frontend compatibility (2026-12-04)

The configured `bar_new` database and deployed `pin-login` function currently use four-digit PINs for active, PIN-enabled accounts across roles. The frontend matches this contract through `src/lib/pinPolicy.ts`. Only super admins can set or clear PINs on this database; setting a PIN also replaces the account's Auth password. The three seeded staff, manager and admin accounts were verified through the deployed `pin-login` endpoint.

The later six-digit staff-only migrations and Edge Function source below are not the current live PIN contract. Their security contract tests check those source files, not the deployed database. If deploying that newer backend, update the frontend PIN policy and PIN management permissions together with it.

## Mandatory environment gate

### Targeted cashier-session repair (2026-12-04)

Installed `20261123020000_stage4_5_cashier_sessions` and `20261204000000_repair_cashier_expected_cash` on the configured database using `scripts/apply-cashier-session-repair.cjs --apply`. Both versions are recorded in Supabase migration history. The script first checks the drawer lifecycle and unauthorized lookup in a rolled-back transaction, then atomically applies the schema and requests a PostgREST cache reload. A real seeded staff login subsequently received HTTP 200 from `get_active_cashier_session`.

This targeted repair does not deploy the other stages. The four-digit PIN backend remains unchanged.

### Targeted checkout and monitoring repair (2026-12-04)

Installed `20261204010000_repair_live_pos_rpcs` using `scripts/apply-pos-rpc-repair.cjs --apply`. This adds the missing atomic checkout function and the v2 device heartbeat, preserving the existing PIN system and legacy endpoints. Rollback validation covered cash, Seylan and DFCC sales, retry idempotency, stock deductions, device registration, held-command polling and unauthenticated heartbeat rejection. Test sales were rolled back. Live REST checks returned 204 for heartbeat and 200 for held commands; checkout reached its input validation rather than returning a missing-function error.

The frontend now registers the current user's device before polling held commands and only caches successful heartbeats. Cash Drawer and Number Pad dialogs have accessible descriptions. `cashier_record_credit_payment` remains a separate undeployed capability; this repair does not claim that all later backend stages are installed.

### Full stage deployment prerequisites

1. Obtain a dedicated Supabase staging project containing synthetic data only.
2. Record its project name, project reference, organization and owner.
3. Compare the intended reference with `supabase projects list` and have a second operator confirm it.
4. Stop if the project is production, unlabeled, unavailable, or cannot be positively identified.
5. Never copy production customer or financial data into staging.

The project reference currently present in the frontend environment is not a verified staging target. Do not push to it as part of this runbook.

## Backup and baseline

Run these only after replacing `<verified-staging-ref>` and `<backup-directory>` with reviewed values:

```powershell
npx.cmd supabase login
npx.cmd supabase projects list
npx.cmd supabase link --project-ref <verified-staging-ref>
npx.cmd supabase migration list --linked
npx.cmd supabase db dump --linked --file <backup-directory>\staging-pre-admin-security.sql
```

Verify that the dump is non-empty and store these pre-deployment totals separately:

- `profiles` by role and active state
- `products` count and total stock
- `sale_transactions` by kind/status plus total amounts
- `sales`, `sale_transaction_payments`, `credit_customers` and `credit_ledger_entries`
- `bottles`, pending transactions and existing PIN-enabled cashiers

## Migration order

The linked ledger must already contain every historical migration through `20261122000000_harden_admin_security.sql`.

Apply, in order:

1. `20261123000000_stage2_user_roles.sql`
2. `20261123010000_stage3_cashier_pin_security.sql`
3. `20261123020000_stage4_5_cashier_sessions.sql`
4. `20261123030000_stage6_independent_pos.sql`
5. `20261123040000_stage7_transaction_corrections.sql`
6. `20261123050000_stage8_9_audit_and_deactivation.sql`
7. `20261123060000_stage10_integration_closure.sql`
8. `20261123070000_staging_verification_fixes.sql`

With the staging reference re-confirmed immediately beforehand:

```powershell
npx.cmd supabase migration list --linked
npx.cmd supabase db push --linked --dry-run
npx.cmd supabase db push --linked
npx.cmd supabase migration list --linked
```

Do not continue if the dry run includes unexpected historical migrations or destructive statements outside this reviewed sequence.

## Edge Functions

Deploy to staging only after the database migrations succeed:

```powershell
npx.cmd supabase functions deploy admin-create-user --project-ref <verified-staging-ref>
npx.cmd supabase functions deploy pin-login --project-ref <verified-staging-ref> --no-verify-jwt
```

`pin-login` intentionally performs its own anonymous PIN verification and therefore requires `--no-verify-jwt`. Its service-role secret must remain in the managed Edge Function environment and must never be placed in frontend variables.

## Cashier PIN transition

The Stage 3 migration disables existing cashier PINs because four-digit plaintext PINs cannot be recovered from hashes. After deployment:

1. Admin or Super Admin signs in with management credentials.
2. Issue a unique six-digit PIN to each active cashier through User Management.
3. Test the PIN once at a staging terminal.
4. Never distribute a common PIN or store the PIN in deployment logs.

## Verification gates

- Test Super Admin, Admin, Manager and Cashier authorization, including forbidden direct RPC calls.
- Send more than 20 PIN requests from one synthetic client key; confirm HTTP 429 and persisted `pin_rate_limited` audit rows without locking the account.
- Open two sessions for one cashier concurrently; exactly one must succeed.
- Open sessions for different cashiers on different terminals; both must succeed.
- Complete cash, card, split, credit, return, exchange and bottle transactions; retry each operation UUID and confirm one posting.
- Confirm stock, payments, legacy `sales`, bottles and credit ledgers agree.
- Test a cash-plus-card credit collection and confirm only its cash component enters expected drawer cash.
- Close a drawer and independently recalculate opening cash, sale cash, refunds, cash movements and credit collections.
- Deactivate an active cashier; confirm the drawer becomes `pending_reconciliation`, online RPCs fail and queued offline work remains held.
- Reverse cash, card and credit transactions; confirm original history remains and all effects net correctly.
- Confirm a correction requires a unique completed replacement transaction.
- Confirm Managers cannot read `operational_audit`; Admin and Super Admin can.
- Configure retention but do not run destructive cleanup during verification.

## Production procedure

Production remains blocked until all staging gates pass. When separately approved:

1. Freeze frontend deployment and notify operators of a maintenance window.
2. Capture a fresh production database backup and the baseline totals listed above.
3. Confirm production project reference with two operators.
4. Link explicitly, inspect the ledger, and run `supabase db push --linked --dry-run`.
5. Apply the eight migrations in the exact order above.
6. Deploy `admin-create-user`, then `pin-login`.
7. Reset cashier PINs through User Management.
8. Run the role, one-session, one cash sale, one card sale and drawer-reconciliation smoke tests.
9. Reconcile the preserved historical Manager pending queue explicitly.
10. Deploy the frontend only after database and Edge Function smoke tests pass.

## Recovery

- If a migration fails, stop. Preserve its error and the migration ledger. Do not manually delete financial or audit rows to make a retry pass.
- If no new financial rows were accepted, correct the defect with a new migration and retry in staging first.
- If financial rows were accepted, restore into a separate recovery project and reconcile by operation UUID before deciding whether to restore the production backup.
- If only the frontend fails, roll back the frontend while leaving the migrated database intact.
- If PIN login fails, keep management email/password access available and repair the Edge Function. Do not restore PIN-as-Auth-password behavior.
- If posting fails, stop frontend rollout and preserve IndexedDB queues on every terminal. Operation UUIDs are the idempotency keys for safe retry.

