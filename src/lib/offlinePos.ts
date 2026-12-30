import { supabase } from '@/integrations/supabase/client';
import { isUntrackedPackaging } from '@/lib/packaging';
import {
  addDiagnosticBreadcrumb,
  getDeviceId,
  markDiagnosticSyncSuccess,
  recordDiagnosticError,
  setDiagnosticQueueError,
  sendDeviceHeartbeat,
} from '@/lib/deviceMonitoring';

const DATABASE_NAME = 'winestore-pos-offline';
const DATABASE_VERSION = 1;
const OPERATIONS_STORE = 'operations';
const CACHE_STORE = 'cache';
const IDLE_HELD_COMMAND_CHECK_INTERVAL_MS = 5 * 60 * 1000;

export const POS_QUEUE_CHANGED_EVENT = 'winestore-pos-queue-changed';
export const POS_HELD_COMMAND_APPLIED_EVENT = 'winestore-pos-held-command-applied';

export type OfflineOperationKind = 'sale' | 'return' | 'bottle_purchase' | 'exchange' | 'damage';

export interface OfflinePOSItem {
  product_id: string;
  quantity: number;
  unit_price: number;
  bottle_unit_price?: number;
  source_sale_item_id?: string;
}

export interface OfflinePOSBottle {
  type: string;
  unit: string;
  quantity: number;
  unit_price: number;
}

export interface OfflinePOSPayment {
  method: 'cash' | 'seylan' | 'dfcc' | 'credit' | 'bank_transfer';
  amount: number;
}

export interface OfflinePOSOperation {
  id: string;
  cashierId: string;
  kind: OfflineOperationKind;
  items: OfflinePOSItem[];
  returnItems: OfflinePOSItem[];
  bottles: OfflinePOSBottle[];
  discountAmount: number;
  cashReceived: number | null;
  payments: OfflinePOSPayment[];
  creditCustomerId: string | null;
  terminalId: string;
  cashierSessionId: string | null;
  createdAt: string;
  attempts: number;
  lastError: string | null;
  heldAt?: string | null;
  holdReason?: string | null;
  holdErrorCode?: string | null;
}

interface CacheRecord<T = unknown> {
  key: string;
  value: T;
  updatedAt: string;
}

let activeSync: Promise<SyncResult> | null = null;
let lastHeldCommandCheckAt = 0;
let queueWork: Promise<unknown> = Promise.resolve();

export function withPOSQueueLock<T>(work: () => Promise<T>): Promise<T> {
  if (navigator.locks) return navigator.locks.request(DATABASE_NAME, work);
  const result = queueWork.then(work, work);
  queueWork = result.catch(() => undefined);
  return result;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(OPERATIONS_STORE)) {
        database.createObjectStore(OPERATIONS_STORE, { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains(CACHE_STORE)) {
        database.createObjectStore(CACHE_STORE, { keyPath: 'key' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(storeName, mode);
    // Register completion handlers before awaiting the request. Small local
    // writes can finish in the gap after request.onsuccess; attaching here
    // prevents a missed `complete` event from leaving checkout waiting.
    const completion = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    const result = await requestResult(action(transaction.objectStore(storeName)));
    await completion;
    return result;
  } finally {
    database.close();
  }
}

function notifyQueueChanged() {
  window.dispatchEvent(new CustomEvent(POS_QUEUE_CHANGED_EVENT));
}

function runMonitoringTask(task: () => PromiseLike<unknown>): void {
  // Supabase PostgREST builders implement `then` (so await works) but are not
  // full Promises and do not expose `.catch`. Keep monitoring outside the sale
  // path and contain both synchronous builder errors and rejected requests.
  void (async () => {
    try {
      await task();
    } catch {
      // A diagnostics failure must never change queue processing.
    }
  })();
}

export function createOfflineOperation(
  operation: Omit<OfflinePOSOperation, 'id' | 'createdAt' | 'attempts' | 'lastError'>
): OfflinePOSOperation {
  return {
    ...operation,
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    attempts: 0,
    lastError: null,
    heldAt: null,
    holdReason: null,
    holdErrorCode: null,
  };
}

export async function enqueuePOSOperation(operation: OfflinePOSOperation): Promise<void> {
  await withStore(OPERATIONS_STORE, 'readwrite', (store) => store.put(operation));
  addDiagnosticBreadcrumb('queue', `${operation.kind} saved locally`);
  notifyQueueChanged();
}

export async function listPOSOperations(): Promise<OfflinePOSOperation[]> {
  const operations = await withStore(
    OPERATIONS_STORE,
    'readonly',
    (store) => store.getAll() as IDBRequest<OfflinePOSOperation[]>
  );
  return operations.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export async function countPOSOperations(): Promise<number> {
  return withStore(OPERATIONS_STORE, 'readonly', (store) => store.count());
}

export interface POSQueueStatus {
  total: number;
  queued: number;
  held: number;
}

export async function getPOSQueueStatus(): Promise<POSQueueStatus> {
  const operations = await listPOSOperations();
  const held = operations.filter((operation) => Boolean(operation.heldAt)).length;
  return { total: operations.length, queued: operations.length - held, held };
}

export async function getQueuedStockDeltas(products: { id: string; sku: string }[] = []): Promise<Map<string, number>> {
  const deltas = new Map<string, number>();
  const untrackedIds = new Set(products.filter(isUntrackedPackaging).map(product => product.id));
  const operations = await listPOSOperations();
  for (const operation of operations) {
    if (operation.kind === 'bottle_purchase') continue;
    const direction = operation.kind === 'return' ? 1 : -1;
    for (const item of operation.items) {
      if (untrackedIds.has(item.product_id)) continue;
      deltas.set(
        item.product_id,
        (deltas.get(item.product_id) || 0) + direction * item.quantity
      );
    }
    for (const item of operation.returnItems || []) {
      if (untrackedIds.has(item.product_id)) continue;
      deltas.set(
        item.product_id,
        (deltas.get(item.product_id) || 0) + item.quantity
      );
    }
  }
  return deltas;
}

async function deletePOSOperation(id: string): Promise<void> {
  await withStore(OPERATIONS_STORE, 'readwrite', (store) => store.delete(id));
}

async function markPOSOperationFailed(
  operation: OfflinePOSOperation,
  message: string
): Promise<void> {
  await withStore(OPERATIONS_STORE, 'readwrite', (store) =>
    store.put({
      ...operation,
      attempts: operation.attempts + 1,
      lastError: message,
    })
  );
}

function errorText(error: unknown): string {
  return error instanceof Error
    ? error.message
    : String((error as { message?: string } | null)?.message || error);
}

function legacySessionId(cashierId: string): string | null {
  try {
    const cached = JSON.parse(localStorage.getItem(`winestore-pos:cashier-session:${cashierId}`) || 'null') as { id?: string; status?: string } | null;
    return cached?.status === 'active' && cached.id ? cached.id : null;
  } catch { return null; }
}

function operationPayments(operation: OfflinePOSOperation): OfflinePOSPayment[] {
  if (Array.isArray(operation.payments) && operation.payments.length) return operation.payments;
  const sold = operation.items.reduce((sum, item) => sum + item.quantity * (
    Number(item.unit_price) + (operation.kind === 'return' ? 0 : item.bottle_unit_price ?? 0)
  ), 0);
  const returned = (operation.returnItems||[]).reduce((sum,item)=>sum+item.quantity*item.unit_price,0);
  const bottles = operation.bottles.reduce((sum,item)=>sum+item.quantity*item.unit_price,0);
  const total = Number(((operation.kind==='return'?-sold:sold)-returned-bottles-(operation.discountAmount||0)).toFixed(2));
  return total === 0 ? [] : [{ method:'cash', amount:total }];
}

export function checkoutPayload(operation: OfflinePOSOperation, useQueuedPrice = false) {
  const items = (lines: OfflinePOSItem[]) => useQueuedPrice
    ? lines.map(line => ({ ...line, use_queued_price: true }))
    : lines;
  return {
    p_client_operation_id: operation.id,
    p_kind: operation.kind,
    p_sale_items: operation.kind === 'return' || operation.kind === 'bottle_purchase' ? [] : items(operation.items),
    p_return_items: items(operation.returnItems?.length ? operation.returnItems : operation.kind === 'return' ? operation.items : []),
    p_bottles: operation.bottles,
    p_payments: operationPayments(operation),
    p_discount_amount: operation.discountAmount || 0,
    p_cash_received: operation.cashReceived,
    p_credit_customer_id: operation.creditCustomerId || null,
    p_terminal_id: operation.terminalId || getDeviceId(),
    p_cashier_session_id: operation.cashierSessionId || legacySessionId(operation.cashierId),
    p_created_at: operation.createdAt,
  };
}

async function postPOSOperation(operation: OfflinePOSOperation, useQueuedPrice = false) {
  const signal = AbortSignal.timeout(10_000);
  if (operation.kind === 'damage') {
    return await supabase.rpc('pos_sync_damage_operation_v2', {
      p_client_operation_id: operation.id,
      p_items: operation.items,
      p_created_at: operation.createdAt,
      p_terminal_id: operation.terminalId || getDeviceId(),
      p_cashier_session_id: operation.cashierSessionId || legacySessionId(operation.cashierId),
    }).abortSignal(signal);
  }
  return await supabase.rpc('pos_complete_operation', checkoutPayload(operation, useQueuedPrice)).abortSignal(signal);
}

export function submitPOSOperation(operation: OfflinePOSOperation): Promise<boolean> {
  return withPOSQueueLock(async () => {
    if (operation.cashierSessionId !== legacySessionId(operation.cashierId)) {
      throw new Error('This drawer has closed. Open a drawer before completing the bill.');
    }
    const online = navigator.onLine;
    const isRefund = operation.kind === 'return' || operation.returnItems?.some(item => item.source_sale_item_id);
    const requiresConnection = isRefund || operation.payments.some(payment => payment.method !== 'cash');
    if (!online && requiresConnection) {
      throw new Error(isRefund ? 'Reconnect before completing this refund.' : 'Reconnect before completing a card, credit, or bank transfer bill.');
    }
    const waitingForCashier = async () => (await listPOSOperations())
      .some(queued => queued.cashierId === operation.cashierId && !queued.heldAt);
    if (online && await waitingForCashier()) {
      await performSync();
      if (await waitingForCashier()) {
        if (requiresConnection) throw new Error('Sync this register’s existing bills before completing this transaction.');
        await enqueuePOSOperation(operation);
        return false;
      }
    }
    // Persist the same operation ID before sending, so an interrupted request
    // can be retried safely even if the server already recorded the payment.
    await enqueuePOSOperation(operation);
    if (!online) return false;

    let response;
    try {
      response = await postPOSOperation(operation);
    } catch {
      return false;
    }
    const { error, status } = response;
    if (error && (status < 400 || status >= 500 || status === 408 || status === 429)) return false;

    try {
      await deletePOSOperation(operation.id);
    } catch {
      // A confirmed operation is safe to leave queued for an idempotent retry.
      if (!error) return true;
      await holdPOSOperation(operation, error);
    }
    notifyQueueChanged();
    if (error) throw new Error(errorText(error));
    return true;
  });
}

function shouldHoldOperation(error: unknown, failedAttempts: number): boolean {
  const value = (error || {}) as { code?: string; message?: string; status?: number };
  const code = String(value.code || '').toUpperCase();
  const message = errorText(error).toLowerCase();

  if (value.status === 403 && (message.includes('cashier session') || message.includes('active pos account'))) return true;

  // These indicate infrastructure/authentication problems that can affect every
  // bill. Preserve strict order and retry rather than quarantining the whole day.
  if (
    message.includes('fetch') || message.includes('network') || message.includes('timeout') ||
    message.includes('jwt') || message.includes('authentication') || message.includes('permission denied') ||
    message.includes('schema cache') || message.includes('function public.') ||
    code === '42883' || code === 'PGRST202' || code.startsWith('08') ||
    value.status === 401 || value.status === 403 || (value.status || 0) >= 500
  ) return false;

  // Data, constraint, and explicit business-rule failures are specific to the
  // payload and are safe to quarantine immediately.
  if (code.startsWith('22') || code.startsWith('23') || code === 'P0001') return true;

  // Unknown failures get two normal retries before being held. This avoids a
  // single transient response while still preventing a poison bill from
  // blocking the till indefinitely.
  return failedAttempts >= 3;
}

async function holdPOSOperation(operation: OfflinePOSOperation, error: unknown): Promise<void> {
  const message = errorText(error);
  const heldAt = new Date().toISOString();
  const heldOperation: OfflinePOSOperation = {
    ...operation,
    attempts: operation.attempts + 1,
    lastError: message,
    heldAt,
    holdReason: message,
    holdErrorCode: String((error as { code?: string } | null)?.code || '') || null,
  };
  await withStore(OPERATIONS_STORE, 'readwrite', (store) => store.put(heldOperation));
  addDiagnosticBreadcrumb('queue', `${operation.kind} moved to held review`);

  reportHeldOperation(heldOperation);
}

function reportHeldOperation(operation: OfflinePOSOperation): void {
  runMonitoringTask(() => supabase.rpc('pos_monitor_hold_operation', {
    p_device_id: getDeviceId(),
    p_operation_id: operation.id,
    p_kind: operation.kind,
    p_created_at: operation.createdAt,
    p_attempts: Math.max(operation.attempts, 1),
    p_error_code: operation.holdErrorCode || null,
    p_error_message: operation.holdReason || operation.lastError || 'Unknown synchronization error',
    p_payload: {
      items: operation.items,
      return_items: operation.returnItems || [],
      bottles: operation.bottles,
      discount_amount: operation.discountAmount || 0,
      cash_received: operation.cashReceived,
      payments: operation.payments,
      credit_customer_id: operation.creditCustomerId,
      terminal_id: operation.terminalId,
      cashier_session_id: operation.cashierSessionId,
    },
  }));
}

async function applyHeldCommands(): Promise<void> {
  if (!navigator.onLine) return;
  try {
    // Register this device for the current account before asking for commands.
    await sendDeviceHeartbeat(await countPOSOperations(), { force: true });
    const { data, error } = await supabase.rpc('pos_monitor_get_held_commands', {
      p_device_id: getDeviceId(),
    });
    if (error) throw error;
    const commands = Array.isArray(data) ? data : [];
    for (const command of commands as Array<{
      operation_id: string;
      action: 'retry' | 'cancel';
      kind: OfflineOperationKind;
      pos_created_at: string;
      payload: {
        items?: OfflinePOSItem[];
        return_items?: OfflinePOSItem[];
        bottles?: OfflinePOSBottle[];
        discount_amount?: number;
        cash_received?: number | null;
        payments?: OfflinePOSPayment[];
        credit_customer_id?: string | null;
        terminal_id?: string;
        cashier_session_id?: string;
      };
    }>) {
      const operations = await listPOSOperations();
      let operation = operations.find((item) => item.id === command.operation_id);
      if (command.action === 'cancel') {
        if (operation) await deletePOSOperation(operation.id);
        await supabase.rpc('pos_monitor_ack_held_action', {
          p_operation_id: command.operation_id,
          p_outcome: 'cancelled',
        });
        addDiagnosticBreadcrumb('queue', 'Held transaction cancelled by administrator');
      } else {
        if (!operation) {
          const { data: { session } } = await supabase.auth.getSession();
          if (!session?.user.id) continue;
          operation = {
            id: command.operation_id,
            cashierId: session.user.id,
            kind: command.kind,
            items: command.payload.items || [],
            returnItems: command.payload.return_items || [],
            bottles: command.payload.bottles || [],
            discountAmount: command.payload.discount_amount || 0,
            cashReceived: command.payload.cash_received ?? null,
            payments: command.payload.payments || [],
            creditCustomerId: command.payload.credit_customer_id || null,
            terminalId: command.payload.terminal_id || getDeviceId(),
            cashierSessionId: command.payload.cashier_session_id || '',
            createdAt: command.pos_created_at,
            attempts: 0,
            lastError: null,
            heldAt: null,
            holdReason: null,
            holdErrorCode: null,
          };
        }
        await withStore(OPERATIONS_STORE, 'readwrite', (store) => store.put({
          ...operation,
          attempts: 0,
          lastError: null,
          heldAt: null,
          holdReason: null,
          holdErrorCode: null,
        }));
        await supabase.rpc('pos_monitor_ack_held_action', {
          p_operation_id: command.operation_id,
          p_outcome: 'retrying',
        });
        addDiagnosticBreadcrumb('queue', 'Held transaction released for retry');
      }
    }
    if (commands.length > 0) {
      notifyQueueChanged();
      window.dispatchEvent(new CustomEvent(POS_HELD_COMMAND_APPLIED_EVENT));
    }
  } catch {
    // Remote queue control is diagnostic-only and cannot block normal sync.
  }
}

async function recoverLegacyMonitoringHolds(): Promise<void> {
  const operations = await listPOSOperations();
  let recovered = false;
  for (const operation of operations) {
    if (!operation.heldAt || !operation.holdReason?.includes('.catch is not a function')) continue;
    await withStore(OPERATIONS_STORE, 'readwrite', (store) => store.put({
      ...operation,
      attempts: 0,
      lastError: null,
      heldAt: null,
      holdReason: null,
      holdErrorCode: null,
    }));
    recovered = true;
    addDiagnosticBreadcrumb('queue', 'Released transaction held by Release 15 monitoring error');
  }
  if (recovered) notifyQueueChanged();
}

export async function setPOSCache<T>(key: string, value: T): Promise<void> {
  const record: CacheRecord<T> = {
    key,
    value,
    updatedAt: new Date().toISOString(),
  };
  await withStore(CACHE_STORE, 'readwrite', (store) => store.put(record));
}

export async function getPOSCache<T>(key: string): Promise<T | null> {
  const record = await withStore(
    CACHE_STORE,
    'readonly',
    (store) => store.get(key) as IDBRequest<CacheRecord<T> | undefined>
  );
  return record?.value ?? null;
}

export interface SyncResult {
  synced: number;
  syncedOperationIds: string[];
  remaining: number;
  lastError: string | null;
  held: number;
  newlyHeld: number;
}

async function performSync(): Promise<SyncResult> {
  if (!navigator.onLine) {
    return {
      synced: 0,
      syncedOperationIds: [],
      remaining: await countPOSOperations(),
      lastError: null,
      held: (await getPOSQueueStatus()).held,
      newlyHeld: 0,
    };
  }

  await recoverLegacyMonitoringHolds();
  let operations = await listPOSOperations();
  const hasHeldOperations = operations.some((operation) => Boolean(operation.heldAt));
  const heldCommandCheckDue =
    Date.now() - lastHeldCommandCheckAt >= IDLE_HELD_COMMAND_CHECK_INTERVAL_MS;

  // A held bill needs prompt remote retry/cancel handling. When the queue has
  // no held bills, keep only a low-frequency recovery check so idle tills do
  // not generate a PostgREST request on every 15-second sync cycle.
  if (hasHeldOperations || heldCommandCheckDue) {
    lastHeldCommandCheckAt = Date.now();
    await applyHeldCommands();
    // An admin command can delete, release, or reconstruct an operation.
    operations = await listPOSOperations();
  }
  // Release 15 could quarantine the bill locally and fail before starting its
  // diagnostic RPC. Republishing is idempotent; pending admin commands are
  // protected by the database upsert condition.
  operations.filter((operation) => operation.heldAt).forEach(reportHeldOperation);
  const { data: { session } } = await supabase.auth.getSession();
  const cashierId = session?.user.id;
  if (!cashierId) {
    return {
      synced: 0,
      syncedOperationIds: [],
      remaining: operations.length,
      lastError: 'Sign in to synchronize saved POS transactions.',
      held: operations.filter((operation) => Boolean(operation.heldAt)).length,
      newlyHeld: 0,
    };
  }

  let synced = 0;
  const syncedOperationIds: string[] = [];
  let lastError: string | null = null;
  const cashierOperations = operations.filter((queued) => queued.cashierId === cashierId && !queued.heldAt);
  const activeForAnotherCashier = operations.some((queued) => queued.cashierId !== cashierId && !queued.heldAt);

  if (cashierOperations.length === 0 && operations.length > 0) {
    return {
      synced: 0,
      syncedOperationIds: [],
      remaining: operations.length,
      lastError: activeForAnotherCashier
        ? 'Saved transactions belong to another cashier. Sign in as that cashier to sync them.'
        : null,
      held: operations.filter((operation) => Boolean(operation.heldAt)).length,
      newlyHeld: 0,
    };
  }

  // Temporary/system failures preserve till order. A transaction-specific
  // permanent failure is quarantined and later bills may continue.
  let newlyHeld = 0;
  for (const operation of cashierOperations) {
    try {
      const { error } = await postPOSOperation(operation, true);

      if (error) throw error;
      await deletePOSOperation(operation.id);
      runMonitoringTask(() => supabase.rpc('pos_monitor_resolve_held_operation', {
        p_operation_id: operation.id,
        p_outcome: 'synced',
      }));
      addDiagnosticBreadcrumb('sync', `${operation.kind} synchronized`);
      synced += 1;
      syncedOperationIds.push(operation.id);
    } catch (error) {
      lastError = errorText(error);
      const failedAttempts = operation.attempts + 1;
      if (shouldHoldOperation(error, failedAttempts)) {
        await holdPOSOperation(operation, error);
        newlyHeld += 1;
      } else {
        await markPOSOperationFailed(operation, lastError);
      }
      setDiagnosticQueueError(error);
      void recordDiagnosticError(error, {
        source: `pos-queue:${operation.kind}`,
        severity: operation.attempts >= 2 ? 'critical' : 'error',
        queueCount: operations.length - synced,
      }).catch(() => undefined);
      if (!shouldHoldOperation(error, failedAttempts)) break;
    }
  }

  const queueStatus = await getPOSQueueStatus();
  const remaining = queueStatus.total;
  if (synced > 0 && !lastError) markDiagnosticSyncSuccess();
  notifyQueueChanged();
  return { synced, syncedOperationIds, remaining, lastError, held: queueStatus.held, newlyHeld };
}

export function syncPOSOperations(): Promise<SyncResult> {
  if (!activeSync) {
    activeSync = withPOSQueueLock(performSync).finally(() => {
      activeSync = null;
    });
  }
  return activeSync;
}
