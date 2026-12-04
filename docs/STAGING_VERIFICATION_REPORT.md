# Regal Wine POS - Staging Verification Report

Date: 2026-11-23 (Asia/Colombo)

## Decision

**Production readiness: NOT READY.**

Stages 2-10 and the verification repair compile and pass static security contracts, but no dedicated staging Supabase project could be positively identified and the local Docker engine failed before a PostgreSQL/Supabase image could be started. Database integration, RLS, Auth, Edge Function and financial workflow results therefore remain unverified.

## Deployment status

- Production: not touched.
- Remote staging: not deployed. The safety gate stopped deployment because no project was positively identified as Regal Wine staging.
- Local Supabase: not started. Docker returned HTTP 500 while pulling both the Supabase stack and a minimal PostgreSQL image.
- Edge Functions: not deployed or served.
- Frontend: built locally only; not published.

## Environment findings

- The repository originally had no `supabase/config.toml` and no explicit staging linkage.
- The frontend environment contains one unlabeled Supabase endpoint.
- The authenticated CLI account listed two other active projects, neither identified as Regal Wine staging.
- The frontend endpoint was not present in that authenticated project list.
- No remote project was used as a staging substitute.

## Migration review

Reviewed Stage 1 and all Stage 2-10 migrations. Added one new corrective migration:

- `20261123070000_staging_verification_fixes.sql`

The corrective migration:

1. Allows append-only credit reversal adjustments under the existing payment-breakdown constraint.
2. Enforces valid reversal versus replacement-correction linkage.
3. Persists PIN rate-limit audit events instead of rolling them back with an exception.
4. Makes cashier credit collections comply with the ledger's required payment breakdown.
5. Rejects duplicate or invalid split collection methods.
6. Includes the cash component of split credit collections in expected drawer cash.

Migration execution result: **not tested against PostgreSQL**.

## Automated results

| Check | Result | Evidence |
| --- | --- | --- |
| TypeScript typecheck | Passed | `npm.cmd run typecheck` |
| Production PWA build | Passed | `npm.cmd run build` |
| Security contract tests | Passed, 8/8 | `npm.cmd run test:security` |
| Targeted changed-file ESLint | Passed with 0 errors, 2 existing hook warnings | Targeted `npx.cmd eslint` invocation |
| Full repository ESLint | Failed | 89 errors and 31 warnings in legacy files |
| Database migration replay | Not run | Docker image pull failed with HTTP 500 |
| Database integration tests | Not run | No staging or local database |
| Edge Function integration | Not run | No staging or local Supabase stack |
| End-to-end POS tests | Not run | No integrated backend/test accounts |

The production build also reports existing large JavaScript chunk warnings.

## Functional verification matrix

| Area | Static/contract status | Integrated status |
| --- | --- | --- |
| Four roles and server user-management checks | Verified in code/contracts | Not tested |
| Six-digit cashier PIN and separate Auth secret | Verified in code/contracts | Not tested |
| Failed PIN logging and request rate limiting | Defect fixed; contract passed | Not tested |
| One active cashier session | Unique partial index verified | Not tested concurrently |
| Automatic terminal attribution | Verified in RPC/client code | Not tested |
| Opening cash, Cash In/Out, close/reconcile | Verified in RPC/UI code | Financial totals not tested |
| Cash/card/split/credit POS | Verified in atomic RPC/client code | Not tested |
| Returns, exchanges and bottles | Verified in transaction code | Stock/bottle totals not tested |
| Routine operations bypass Manager approval | Verified; stale UI copy removed | Not tested end-to-end |
| Corrections and reversals | Original-preserving design verified | Financial netting not tested |
| Audit access and immutability | Static grants/RLS/triggers reviewed | Live RLS not tested |
| Deactivation and pending reconciliation | Static trigger/RPC reviewed | Auth-session invalidation not tested |
| Offline idempotency and quarantine | Client/RPC contract reviewed | Browser reconnect test not run |

## Security assessment

Static checks confirm:

- Service-role credentials are confined to Edge Functions.
- PIN hashes are not readable by frontend roles.
- User-management actor and target roles are rechecked server-side.
- Legacy POS creation RPCs are revoked from client roles.
- Cashier stock updates occur through transaction-bound definer functions.
- Audit tables expose read access only through RLS and reject ordinary update/delete operations.
- Completed transaction corrections append reversal records instead of deleting originals.

Still required in staging:

- Inspect live `pg_policy`, table grants and function ACLs after migration.
- Attempt forbidden PostgREST and RPC calls as each role.
- Verify inactive JWTs immediately lose role-based privileges.
- Verify Edge Function service-role behavior and PIN rate limiting.
- Verify no unexpected legacy function signature remains executable.

## Financial assessment

The review found and fixed ledger/drawer calculation defects, but no claim of financial correctness can be made until synthetic staging tests confirm:

- stock moves exactly once under retries;
- refunds and bottle payouts reduce drawer cash;
- split credit collections count only their cash component;
- credit sale reversal restores customer balances and posts an adjustment;
- legacy `sales` projection agrees with authoritative transactions;
- business-day and cashier-session closing do not double-count.

## Files changed during verification

- `supabase/migrations/20261123070000_staging_verification_fixes.sql`
- `supabase/functions/pin-login/index.ts`
- `src/pages/pos/POSPage.tsx`
- `scripts/admin-security-contract.test.cjs`
- `docs/ADMIN_SECURITY_DEPLOYMENT.md`
- `docs/STAGING_VERIFICATION_REPORT.md`
- `supabase/config.toml`
- `.gitignore`

## Exit criteria for production readiness

1. Create and positively identify a dedicated staging project.
2. Restore a synthetic baseline or apply the complete historical migration chain.
3. Apply all eight new migrations successfully.
4. Deploy both Edge Functions to staging.
5. Complete the functional, authorization, offline and financial test matrix.
6. Resolve every failed staging test with additive migrations and regression tests.
7. Repeat the complete suite with zero financial or authorization failures.
8. Obtain explicit production deployment approval after reviewing the backup and recovery plan.

