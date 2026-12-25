const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const stage3 = read('supabase/migrations/20261123010000_stage3_cashier_pin_security.sql');
const sessions = read('supabase/migrations/20261123020000_stage4_5_cashier_sessions.sql');
const pos = read('supabase/migrations/20261123030000_stage6_independent_pos.sql');
const checkout = read('supabase/migrations/20261221010000_allow_independent_staff_checkout.sql');
const corrections = read('supabase/migrations/20261123040000_stage7_transaction_corrections.sql');
const audit = read('supabase/migrations/20261123050000_stage8_9_audit_and_deactivation.sql');
const closure = read('supabase/migrations/20261123060000_stage10_integration_closure.sql');
const verificationFixes = read('supabase/migrations/20261123070000_staging_verification_fixes.sql');
const pinFunction = read('supabase/functions/pin-login/index.ts');
const frontend = read('src/pages/pos/POSPage.tsx');

test('cashier PINs are six digits and never used as Auth passwords', () => {
  assert.match(stage3, /\^\[0-9\]\{6\}\$/);
  assert.doesNotMatch(pinFunction, /signInWithPassword/);
  assert.match(pinFunction, /generateLink/);
  assert.match(pinFunction, /verifyOtp/);
});

test('one active drawer per cashier is enforced by PostgreSQL', () => {
  assert.match(sessions, /UNIQUE INDEX cashier_sessions_one_active_per_cashier[\s\S]*WHERE status = 'active'/i);
  assert.match(sessions, /FOR UPDATE OF s/);
  assert.match(sessions, /pending_reconciliation/);
});

test('new POS operations are idempotent, session bound and server atomic', () => {
  assert.match(pos, /pg_advisory_xact_lock/);
  assert.match(pos, /client_operation_id=p_client_operation_id/);
  assert.match(pos, /ACTIVE_CASHIER_SESSION_REQUIRED/);
  assert.match(pos, /Insufficient stock/);
  assert.match(pos, /REVOKE EXECUTE ON FUNCTION public\.pos_sync_cash_operation/);
  assert.doesNotMatch(frontend, /\.from\('products'\)[\s\S]{0,160}\.update\(\{ current_stock/);
});

test('completed corrections preserve originals and post linked reversals', () => {
  assert.match(corrections, /original_transaction_id uuid NOT NULL UNIQUE/);
  assert.match(corrections, /reversal_transaction_id uuid NOT NULL UNIQUE/);
  assert.match(corrections, /correction_state='reversed'/);
  assert.doesNotMatch(corrections, /DELETE FROM public\.sale_transactions/);
});

test('audit is immutable and deactivation interrupts drawers and sessions', () => {
  assert.match(audit, /Audit records are immutable/);
  assert.match(audit, /DELETE FROM auth\.sessions/);
  assert.match(audit, /status='pending_reconciliation'/);
  assert.match(audit, /role IN \('admin','super_admin'\)/);
  assert.match(closure, /forward_authentication_audit/);
});

test('rate limiting persists its audit outcome without rolling back', () => {
  assert.match(verificationFixes, /'pin_rate_limited'[\s\S]*RETURN QUERY SELECT NULL::uuid, NULL::text, 'rate_limited'/);
  assert.match(pinFunction, /outcome === "rate_limited"/);
  assert.doesNotMatch(pinFunction, /!\/\^\\d\{6\}\$\/\.test\(pin\)/);
});

test('cashier credit collections satisfy ledger and drawer contracts', () => {
  assert.match(verificationFixes, /entry_type IN \('sale', 'adjustment'\)/);
  assert.match(verificationFixes, /payment_breakdown,note,recorded_by/);
  assert.match(verificationFixes, /v_payment_count>2 OR v_method_count<>v_payment_count/);
  assert.match(verificationFixes, /jsonb_array_elements\(l\.payment_breakdown\)[\s\S]*part->>'method'='cash'/);
});

test('staff checkout uses the cashier session without asking for manager credentials', () => {
  assert.doesNotMatch(frontend, /Submitted to Manager|Awaiting approval|Send Payout to Manager|approve_pos_checkout|signInWithPassword|Manager approval required/);
  assert.match(frontend, /title:\s*result\.synced\s*\?[^\r\n]*'Sale completed'\s*:\s*'Bill awaiting sync'/);
  assert.match(frontend, /rememberSubmittedBill\(result, settlement, selectedCustomerId, effectiveCashAmount\);\s*clearCart\(\);/);
  assert.match(checkout, /cashier_id = auth\.uid\(\) AND terminal_id = p_terminal_id AND status = 'active' FOR UPDATE/);
  assert.match(checkout, /public\.pos_complete_operation_internal\(/);
  assert.doesNotMatch(checkout, /FROM public\.pos_checkout_approvals/);
});

