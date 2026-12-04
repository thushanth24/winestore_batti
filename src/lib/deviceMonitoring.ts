import { supabase } from '@/integrations/supabase/client';
import { WINESTORE_RELEASE } from '@/lib/appRelease';

const DEVICE_ID_KEY = 'winestore-pos:device-id';
const BREADCRUMBS_KEY = 'winestore-pos:diagnostic-breadcrumbs';
const LAST_SYNC_KEY = 'winestore-pos:last-sync-at';
const MAX_BREADCRUMBS = 30;
const HEARTBEAT_KEEPALIVE_MS = 10 * 60 * 1000;

export interface DiagnosticBreadcrumb {
  at: string;
  category: string;
  action: string;
}

export interface DiagnosticErrorContext {
  source: string;
  severity?: 'warning' | 'error' | 'critical';
  queueCount?: number;
  manual?: boolean;
}

interface ErrorShape {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
  stack?: string;
}

let lastQueueError: ErrorShape | null = null;
let lastHeartbeatSignature: string | null = null;
let lastHeartbeatAt = 0;

export function getDeviceId(): string {
  const existing = localStorage.getItem(DEVICE_ID_KEY);
  if (existing && /^[0-9a-f-]{36}$/i.test(existing)) return existing;
  const created = crypto.randomUUID();
  localStorage.setItem(DEVICE_ID_KEY, created);
  return created;
}

function readBreadcrumbs(): DiagnosticBreadcrumb[] {
  try {
    const value = JSON.parse(localStorage.getItem(BREADCRUMBS_KEY) || '[]');
    return Array.isArray(value) ? value.slice(-MAX_BREADCRUMBS) : [];
  } catch {
    return [];
  }
}

export function addDiagnosticBreadcrumb(category: string, action: string): void {
  const next = [...readBreadcrumbs(), {
    at: new Date().toISOString(),
    category: category.slice(0, 40),
    action: action.slice(0, 160),
  }].slice(-MAX_BREADCRUMBS);
  try {
    localStorage.setItem(BREADCRUMBS_KEY, JSON.stringify(next));
  } catch {
    // Storage is diagnostic-only; a full/private browser must not affect POS.
  }
}

function normalizeError(error: unknown): ErrorShape {
  if (error instanceof Error) {
    const extended = error as Error & ErrorShape;
    return {
      code: extended.code,
      message: error.message,
      details: extended.details,
      hint: extended.hint,
      stack: error.stack,
    };
  }
  if (typeof error === 'object' && error !== null) {
    const value = error as ErrorShape;
    return {
      code: value.code,
      message: value.message || 'Unknown client error',
      details: value.details,
      hint: value.hint,
      stack: value.stack,
    };
  }
  return { message: String(error || 'Unknown client error') };
}

export function markDiagnosticSyncSuccess(): void {
  localStorage.setItem(LAST_SYNC_KEY, new Date().toISOString());
  lastQueueError = null;
}

export function setDiagnosticQueueError(error: unknown): void {
  lastQueueError = normalizeError(error);
}

interface DeviceHeartbeatOptions {
  force?: boolean;
}

export async function sendDeviceHeartbeat(
  queueCount = 0,
  options: DeviceHeartbeatOptions = {},
): Promise<void> {
  if (!navigator.onLine) return;
  const payload = {
    p_device_id: getDeviceId(),
    p_current_path: window.location.pathname,
    p_app_version: WINESTORE_RELEASE,
    p_is_online: navigator.onLine,
    p_queue_count: Math.max(0, queueCount),
    p_last_sync_at: localStorage.getItem(LAST_SYNC_KEY),
    p_last_error_code: lastQueueError?.code || null,
    p_last_error_message: lastQueueError?.message || null,
    p_user_agent: navigator.userAgent,
    p_platform: navigator.platform || null,
  };
  const signature = JSON.stringify(payload);
  const now = Date.now();
  const keepaliveDue = now - lastHeartbeatAt >= HEARTBEAT_KEEPALIVE_MS;

  if (!options.force && signature === lastHeartbeatSignature && !keepaliveDue) return;

  const { error } = await supabase.rpc('pos_monitor_heartbeat_v2', payload);
  if (error) throw error;
  lastHeartbeatSignature = signature;
  lastHeartbeatAt = now;
}

export async function recordDiagnosticError(
  error: unknown,
  context: DiagnosticErrorContext,
): Promise<void> {
  if (!navigator.onLine) return;
  const normalized = normalizeError(error);
  const { error: reportError } = await supabase.rpc('pos_monitor_report_error', {
    p_device_id: getDeviceId(),
    p_severity: context.severity || 'error',
    p_source: context.source,
    p_error_code: normalized.code || null,
    p_message: normalized.message || 'Unknown client error',
    p_details: normalized.details || null,
    p_hint: normalized.hint || null,
    p_stack: normalized.stack || null,
    p_path: window.location.pathname,
    p_app_version: WINESTORE_RELEASE,
    p_queue_count: Math.max(0, context.queueCount || 0),
    p_breadcrumbs: readBreadcrumbs(),
    p_is_manual: Boolean(context.manual),
  });
  if (reportError) throw reportError;
}

export async function reportManualProblem(note: string, queueCount = 0): Promise<void> {
  addDiagnosticBreadcrumb('support', 'User submitted a problem report');
  return recordDiagnosticError(
    { message: note.trim(), code: 'MANUAL_REPORT' },
    { source: 'manual-report', severity: 'warning', queueCount, manual: true },
  );
}
