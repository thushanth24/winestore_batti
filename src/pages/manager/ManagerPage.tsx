import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import '@/types/supabase_rpc';
import { WINESTORE_RELEASE } from '@/lib/appRelease';
import { Button } from '@/components/ui/button';
import { AppUpdateButton } from '@/components/AppUpdateButton';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CreditCustomerHistory } from '@/components/manager/CreditCustomerHistory';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { generateDayClosingPDF, downloadPDF } from '@/lib/pdfUtils';
import { ClipboardCheck, FileText, LogOut, CheckCircle2, Clock, Download, Delete, Plus, WalletCards, Package, Lock, Banknote } from 'lucide-react';
import { ProductManager } from '@/components/manager/ProductManager';
import { OtherExpenseManager } from '@/components/manager/OtherExpenseManager';
import { addDiagnosticBreadcrumb, recordDiagnosticError } from '@/lib/deviceMonitoring';
import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';

interface PendingItem {
  id: string;
  quantity: number;
  unit_price: number;
  product_id: string;
  products: { name: string } | null;
  line_type: 'sale' | 'return';
}

interface PendingBottle {
  id: string;
  type: string;
  unit: string;
  unit_price: number;
  quantity: number;
}

interface PendingTransaction {
  id: string;
  cashier_id: string;
  /**
   * Both non-sale kinds carry a negative total and pay the customer out:
   * 'return' hands back goods, 'bottle_purchase' buys empties with nothing sold.
   */
  kind: 'sale' | 'return' | 'bottle_purchase' | 'exchange' | 'damage';
  total: number;
  gross_total: number;
  return_total: number;
  bottle_credit: number;
  discount_amount: number;
  cash_received: number | null;
  sale_date: string;
  created_at: string;
  is_credit_sale: boolean;
  credit_customer_id: string | null;
  credit_customers: Pick<CreditCustomer, 'id' | 'name' | 'phone' | 'outstanding_balance' | 'credit_limit'> | null;
  sale_transaction_items: PendingItem[];
  sale_transaction_bottles: PendingBottle[];
  cashierName: string;
}

type PaymentMethod = 'cash' | 'seylan' | 'dfcc' | 'credit';
type CollectedPaymentMethod = Exclude<PaymentMethod, 'credit'>;

interface SalePayment {
  method: PaymentMethod;
  amount: number;
}

interface OtherExpenseRow {
  id: number;
  expense_date: string;
  label: string;
  amount: number;
  created_at: string;
}

interface OtherIncomeRow {
  id: number;
  income_date: string;
  label: string;
  amount: number;
  created_at: string;
}

interface TodayDamageRow {
  id: string;
  product_id: string | null;
  quantity: number;
  reason: string;
  damage_date: string;
  created_at: string;
  products: { name: string; price: number; categories: { name: string } | null } | null;
}

interface BusinessDayStatus {
  calendar_date: string;
  active_business_date: string;
  closed_dates: string[];
}

const PAYMENT_OPTIONS: { method: CollectedPaymentMethod; label: string; className: string; dotClassName: string }[] = [
  { method: 'cash', label: 'Cash', className: 'bg-emerald-600 hover:bg-emerald-700', dotClassName: 'bg-emerald-600' },
  { method: 'seylan', label: 'Seylan', className: 'bg-blue-600 hover:bg-blue-700', dotClassName: 'bg-blue-600' },
  { method: 'dfcc', label: 'DFCC', className: 'bg-violet-600 hover:bg-violet-700', dotClassName: 'bg-violet-600' },
];

const REPORT_PAGE_SIZE = 1000;
const BUSINESS_TIME_ZONE = 'Asia/Colombo';
const PENDING_TRANSACTION_SELECT = 'id, cashier_id, kind, total, gross_total, return_total, bottle_credit, discount_amount, cash_received, sale_date, created_at, is_credit_sale, credit_customer_id, credit_customers(id, name, phone, outstanding_balance, credit_limit), sale_transaction_items(id, quantity, unit_price, product_id, line_type, products(name)), sale_transaction_bottles(id, type, unit, unit_price, quantity)';

function getBusinessDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

function formatBusinessDate(date: string): string {
  const [year, month, day] = date.split('-');
  return `${day}/${month}/${year}`;
}

function addBusinessDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

async function fetchAllReportRows<T>(
  loadPage: (from: number, to: number) => Promise<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];

  for (let from = 0; ; from += REPORT_PAGE_SIZE) {
    const { data, error } = await loadPage(from, from + REPORT_PAGE_SIZE - 1);
    if (error) throw error;
    const page = data || [];
    rows.push(...page);
    if (page.length < REPORT_PAGE_SIZE) break;
  }

  return rows;
}

interface CreditCustomer {
  id: string;
  name: string;
  phone: string | null;
  credit_limit: number | null;
  outstanding_balance: number;
  is_active: boolean;
  updated_at: string;
}

interface CreditLedgerEntry {
  id: string;
  customer_id: string;
  entry_type: 'sale' | 'payment' | 'adjustment';
  amount: number;
  balance_after: number;
  payment_method: CollectedPaymentMethod | 'split' | null;
  payment_breakdown: Array<{ method: CollectedPaymentMethod; amount: number }> | null;
  note: string | null;
  created_at: string;
  credit_customers: { name: string } | null;
}

interface StaffMember {
  id: string;
  full_name: string;
}

interface TodaySaleRow {
  id: string;
  product_id: string | null;
  quantity: number;
  revenue: number;
  sale_date: string;
  products: { name: string; price: number; categories: { name: string } | null } | null;
}

interface TodayPOSItemRow {
  id: string;
  product_id: string | null;
  quantity: number;
  unit_price: number;
  line_type: 'sale' | 'return';
  products: { name: string; price: number; categories: { name: string } | null } | null;
}

interface TodayBottleRow {
  id: string;
  type: string;
  unit: string;
  unit_price: number;
  quantity: number;
}

interface TodayTransactionRow {
  id: string;
  discount_amount: number;
}

export default function ManagerPage() {
  const { profile, signOut } = useAuth();
  const { toast } = useToast();

  const [pending, setPending] = useState<PendingTransaction[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [loadingPending, setLoadingPending] = useState(true);
  const pendingFetchInFlightRef = useRef(false);
  const pendingFetchQueuedRef = useRef(false);
  const staffNamesRef = useRef<Record<string, string>>({});
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<PendingTransaction | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const lastBillDragRef = useRef<{ transactionId: string; startedAt: number } | null>(null);
  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [splitCashInput, setSplitCashInput] = useState('');
  const [creditApprovalMode, setCreditApprovalMode] = useState<'full' | 'partial'>('full');
  const [partialCreditInput, setPartialCreditInput] = useState('');
  const [partialRemainderMethod, setPartialRemainderMethod] = useState<CollectedPaymentMethod>('cash');
  const [now, setNow] = useState(new Date());

  const [todaySales, setTodaySales] = useState<TodaySaleRow[]>([]);
  const [todayBottles, setTodayBottles] = useState<TodayBottleRow[]>([]);
  const [todayExpenses, setTodayExpenses] = useState<OtherExpenseRow[]>([]);
  const [todayOtherIncome, setTodayOtherIncome] = useState<OtherIncomeRow[]>([]);
  const [todayDamages, setTodayDamages] = useState<TodayDamageRow[]>([]);
  const [paymentTotals, setPaymentTotals] = useState<Record<PaymentMethod, number>>({ cash: 0, seylan: 0, dfcc: 0, credit: 0 });
  const [todayTransactions, setTodayTransactions] = useState<TodayTransactionRow[]>([]);
  const [loadingReport, setLoadingReport] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [reportDay, setReportDay] = useState<'today' | 'yesterday'>('today');
  const [calendarDate, setCalendarDate] = useState(() => getBusinessDate(new Date()));
  const [activeBusinessDate, setActiveBusinessDate] = useState(() => getBusinessDate(new Date()));
  const [closedBusinessDates, setClosedBusinessDates] = useState<string[]>([]);
  const [closeDayOpen, setCloseDayOpen] = useState(false);
  const [closingDay, setClosingDay] = useState(false);

  const [creditCustomers, setCreditCustomers] = useState<CreditCustomer[]>([]);
  const [creditLedger, setCreditLedger] = useState<CreditLedgerEntry[]>([]);
  const [loadingCredit, setLoadingCredit] = useState(true);
  const [createCustomerOpen, setCreateCustomerOpen] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerLimit, setCustomerLimit] = useState('');
  const [savingCustomer, setSavingCustomer] = useState(false);
  const [paymentCustomer, setPaymentCustomer] = useState<CreditCustomer | null>(null);
  const [historyCustomer, setHistoryCustomer] = useState<CreditCustomer | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [collectionMethod, setCollectionMethod] = useState<CollectedPaymentMethod>('cash');
  const [combinedPayment, setCombinedPayment] = useState(false);
  const [splitCashAmount, setSplitCashAmount] = useState('');
  const [splitCardAmount, setSplitCardAmount] = useState('');
  const [activeSplitField, setActiveSplitField] = useState<'cash' | 'card'>('cash');
  const [paymentNote, setPaymentNote] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);

  // PIN-locked tabs. Managers must enter the admin-set PIN every time they open
  // Products or Report — switching away and back re-prompts.
  const [activeTab, setActiveTab] = useState('pending');
  const activeTabRef = useRef(activeTab);
  const [lockEnabled, setLockEnabled] = useState(false);
  const [pinPromptTab, setPinPromptTab] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState(false);
  const [verifyingPin, setVerifyingPin] = useState(false);

  const today = activeBusinessDate;
  const yesterday = addBusinessDays(activeBusinessDate, -1);
  const reportDate = reportDay === 'today' ? today : yesterday;
  const nextReportDate = addBusinessDays(reportDate, 1);
  const reportDateIsClosed = closedBusinessDates.includes(reportDate);
  const reportDateIsFuture = reportDate > calendarDate;

  const fetchBusinessDayStatus = useCallback(async () => {
    try {
      const { data, error } = await supabase.rpc('manager_get_business_day_status', {});
      if (error) throw error;
      const status = data as unknown as BusinessDayStatus | null;
      if (!status?.active_business_date) return;
      if (status.calendar_date) setCalendarDate(status.calendar_date);
      setActiveBusinessDate(status.active_business_date);
      setClosedBusinessDates(Array.isArray(status.closed_dates) ? status.closed_dates : []);
      return status;
    } catch (error: unknown) {
      const description = error && typeof error === 'object' && 'message' in error
        ? String(error.message)
        : 'Could not load the active business date.';
      toast({ title: 'Business day unavailable', description, variant: 'destructive' });
      return null;
    }
  }, [toast]);

  const fetchPending = useCallback(async (silent = false) => {
    if (pendingFetchInFlightRef.current) {
      pendingFetchQueuedRef.current = true;
      return;
    }
    pendingFetchInFlightRef.current = true;

    try {
      const { data, error } = await supabase
        .from('sale_transactions')
        .select(PENDING_TRANSACTION_SELECT)
        .eq('status', 'pending')
        .order('created_at', { ascending: true });

      if (error) throw error;

      setPending(
        (data || []).map((t: any) => ({
          ...t,
          cashierName: staffNamesRef.current[t.cashier_id] || 'Unknown',
        }))
      );
    } catch (error: any) {
      if (!silent) {
        toast({ title: 'Error', description: 'Failed to load pending sales', variant: 'destructive' });
      }
    } finally {
      pendingFetchInFlightRef.current = false;
      setLoadingPending(false);

      // If an event arrived during the query, run exactly one follow-up after
      // the first snapshot completes. This prevents stale/empty responses from
      // racing newer ones while still guaranteeing the event is observed.
      if (pendingFetchQueuedRef.current) {
        pendingFetchQueuedRef.current = false;
        queueMicrotask(() => void fetchPending(true));
      }
    }
  }, [toast]);

  const syncPendingTransaction = useCallback(async (transactionId: string) => {
    try {
      const { data, error } = await supabase
        .from('sale_transactions')
        .select(PENDING_TRANSACTION_SELECT)
        .eq('id', transactionId)
        .eq('status', 'pending')
        .maybeSingle();

      if (error) throw error;

      if (!data) {
        setPending((current) => current.filter((transaction) => transaction.id !== transactionId));
        return;
      }

      const transaction = {
        ...data,
        cashierName: staffNamesRef.current[data.cashier_id] || 'Unknown',
      } as unknown as PendingTransaction;

      setPending((current) => {
        const withoutChanged = current.filter((item) => item.id !== transactionId);
        return [...withoutChanged, transaction].sort(
          (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
        );
      });
    } catch {
      // A targeted read should normally be enough. Retain the full snapshot as
      // a correctness fallback for transient relationship/read errors.
      void fetchPending(true);
    }
  }, [fetchPending]);

  const fetchStaff = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, full_name')
        .eq('role', 'staff')
        .eq('is_active', true)
        .order('full_name');
      if (error) throw error;
      const staffList = data || [];
      staffNamesRef.current = Object.fromEntries(staffList.map((member) => [member.id, member.full_name]));
      setStaff(staffList);
      return staffList;
    } catch (error: any) {
      toast({ title: 'Error', description: 'Failed to load staff list', variant: 'destructive' });
      return [];
    }
  }, [toast]);

  const fetchTodaySales = useCallback(async () => {
    setLoadingReport(true);
    try {
      // Use the approved POS bills themselves as the product-report source.
      // The legacy `sales` table is also written by stock reconciliation and
      // old manual-entry workflows, so mixing it with POS payment rows can
      // make Product Sales and Money Received impossible to reconcile.
      // Resolve the parent transactions first. Filtering child rows through
      // an embedded sale_transactions!inner relationship intermittently
      // returns HTTP 500 from PostgREST on this project.
      const transactionData = await fetchAllReportRows<TodayTransactionRow>(async (from, to) => {
        const { data, error } = await supabase
          .from('sale_transactions')
          .select('id, discount_amount')
          .eq('status', 'completed')
          .eq('sale_date', reportDate)
          .order('id', { ascending: true })
          .range(from, to)
          .overrideTypes<TodayTransactionRow[], { merge: false }>();
        return { data, error };
      });
      setTodayTransactions(transactionData);

      const transactionIds = transactionData.map((transaction) => transaction.id);
      const transactionIdChunks = Array.from(
        { length: Math.ceil(transactionIds.length / 100) },
        (_, index) => transactionIds.slice(index * 100, index * 100 + 100),
      );

      const itemPages = await Promise.all(transactionIdChunks.map((ids) => fetchAllReportRows<TodayPOSItemRow>(async (from, to) => {
        const { data, error } = await supabase
          .from('sale_transaction_items')
          .select('id, product_id, quantity, unit_price, line_type, products(name, price, categories(name))')
          .in('transaction_id', ids)
          .order('id', { ascending: true })
          .range(from, to)
          .overrideTypes<TodayPOSItemRow[], { merge: false }>();
        return { data, error };
      })));
      const itemData = itemPages.flat();

      setTodaySales(itemData.map((item) => {
        const magnitude = Math.abs(Number(item.quantity));
        const direction = item.line_type === 'return' ? -1 : 1;
        return {
          id: item.id,
          product_id: item.product_id,
          quantity: direction * magnitude,
          revenue: direction * magnitude * Number(item.unit_price),
          sale_date: reportDate,
          products: item.products,
        };
      }));

      // Payment-method breakdown comes from the per-method payment rows (a bill
      // can be split across cash and a bank), so total per method for the
      // selected day's confirmed sales.
      const paymentPages = await Promise.all(transactionIdChunks.map((ids) => fetchAllReportRows<any>(async (from, to) => {
        const { data, error } = await supabase
          .from('sale_transaction_payments')
          .select('id, method, amount')
          .in('transaction_id', ids)
          .order('id', { ascending: true })
          .range(from, to);
        return { data, error };
      })));
      const payData = paymentPages.flat();

      const totals: Record<PaymentMethod, number> = { cash: 0, seylan: 0, dfcc: 0, credit: 0 };
      (payData || []).forEach((p: any) => {
        if (p.method in totals) {
          totals[p.method as PaymentMethod] += Number(p.amount);
        }
      });
      setPaymentTotals(totals);

      const bottlePages = await Promise.all(transactionIdChunks.map((ids) => fetchAllReportRows<TodayBottleRow>(async (from, to) => {
        const { data, error } = await supabase
          .from('sale_transaction_bottles')
          .select('id, type, unit, unit_price, quantity')
          .in('transaction_id', ids)
          .order('id', { ascending: true })
          .range(from, to)
          .overrideTypes<TodayBottleRow[], { merge: false }>();
        return { data, error };
      })));
      const bottleData = bottlePages.flat();

      setTodayBottles(bottleData);

      const expenseData = await fetchAllReportRows<OtherExpenseRow>(async (from, to) => {
        const { data, error } = await supabase
          .from('other_expense_entries')
          .select('id, expense_date, label, amount, created_at')
          .eq('expense_date', reportDate)
          .neq('label', 'Credit')
          .order('created_at', { ascending: true })
          .range(from, to)
          .overrideTypes<OtherExpenseRow[], { merge: false }>();
        return { data, error };
      });

      setTodayExpenses(expenseData);

      const incomeData = await fetchAllReportRows<OtherIncomeRow>(async (from, to) => {
        const { data, error } = await supabase
          .from('other_income_entries')
          .select('id, income_date, label, amount, created_at')
          .eq('income_date', reportDate)
          .order('created_at', { ascending: true })
          .range(from, to)
          .overrideTypes<OtherIncomeRow[], { merge: false }>();
        return { data, error };
      });

      setTodayOtherIncome(incomeData);

      const damageData = await fetchAllReportRows<TodayDamageRow>(async (from, to) => {
        const { data, error } = await supabase
          .from('damages')
          .select('id, product_id, quantity, reason, damage_date, created_at, products(name, price, categories(name))')
          .eq('damage_date', reportDate)
          .order('created_at', { ascending: true })
          .range(from, to)
          .overrideTypes<TodayDamageRow[], { merge: false }>();
        return { data, error };
      });
      setTodayDamages(damageData);
    } catch (error: any) {
      toast({ title: 'Error', description: 'Failed to load sales report', variant: 'destructive' });
    } finally {
      setLoadingReport(false);
    }
  }, [toast, reportDate]);

  const fetchCreditAccounts = useCallback(async () => {
    setLoadingCredit(true);
    try {
      const [customersResult, ledgerResult] = await Promise.all([
        supabase
          .from('credit_customers')
          .select('id, name, phone, credit_limit, outstanding_balance, is_active, updated_at')
          .order('name')
          .overrideTypes<CreditCustomer[], { merge: false }>(),
        supabase
          .from('credit_ledger_entries')
          .select('id, customer_id, entry_type, amount, balance_after, payment_method, payment_breakdown, note, created_at, credit_customers(name)')
          .order('created_at', { ascending: false })
          .limit(50)
          .overrideTypes<CreditLedgerEntry[], { merge: false }>(),
      ]);

      if (customersResult.error) throw customersResult.error;
      if (ledgerResult.error) throw ledgerResult.error;
      setCreditCustomers(customersResult.data || []);
      setCreditLedger(ledgerResult.data || []);
    } catch (error: any) {
      toast({ title: 'Error', description: 'Failed to load credit accounts', variant: 'destructive' });
    } finally {
      setLoadingCredit(false);
    }
  }, [toast]);

  useEffect(() => {
    // Load cashier names first so the first pending snapshot needs no second
    // profiles query and can render complete cards immediately.
    void fetchStaff().then(() => fetchPending());
    fetchCreditAccounts();

    // Every POS operation arrives pending, including operations synchronized
    // from an offline till. Fetch only the changed transaction instead of the
    // entire queue; completed/cancelled/deleted rows can be removed locally.
    let disposed = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let connectionGeneration = 0;
    let reconnectAttempt = 0;

    const connectRealtime = async () => {
      if (disposed) return;
      const generation = ++connectionGeneration;

      // Refresh the websocket JWT before every explicit reconnect. This is
      // important for manager screens left open through an auth-token refresh.
      const { data: { session } } = await supabase.auth.getSession();
      if (disposed || generation !== connectionGeneration) return;
      if (session?.access_token) await supabase.realtime.setAuth(session.access_token);

      const nextChannel = supabase
        .channel(`manager-pending-sales-${generation}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'sale_transactions' }, (payload) => {
          const changed = payload.new as { id?: string; status?: string };
          const previous = payload.old as { id?: string };
          const transactionId = changed.id || previous.id;

          if (transactionId) {
            if (payload.eventType === 'DELETE' || (changed.status && changed.status !== 'pending')) {
              setPending((current) => current.filter((transaction) => transaction.id !== transactionId));
            } else {
              void syncPendingTransaction(transactionId);
            }
          } else {
            void fetchPending(true);
          }

          if (activeTabRef.current === 'report') void fetchTodaySales();
        });

      channel = nextChannel;
      nextChannel.subscribe((status) => {
        if (disposed || generation !== connectionGeneration) return;

        if (status === 'SUBSCRIBED') {
          reconnectAttempt = 0;
          addDiagnosticBreadcrumb('manager-realtime', 'Pending sales channel subscribed');
          // Catch inserts committed while the websocket was connecting.
          void fetchPending(true);
          return;
        }

        if (status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT' && status !== 'CLOSED') return;

        addDiagnosticBreadcrumb('manager-realtime', `Pending sales channel ${status.toLowerCase()}`);
        // Recover the current queue immediately, then create a fresh channel.
        // Exponential backoff avoids a reconnect loop during a full outage.
        void fetchPending(true);
        if (reconnectTimer) clearTimeout(reconnectTimer);
        const delay = Math.min(1000 * (2 ** reconnectAttempt), 30000);
        reconnectAttempt += 1;
        reconnectTimer = setTimeout(() => {
          if (disposed || generation !== connectionGeneration) return;
          connectionGeneration += 1; // Ignore CLOSED emitted by removeChannel.
          void supabase.removeChannel(nextChannel).finally(() => {
            if (!disposed) void connectRealtime();
          });
        }, delay);
      });
    };

    void connectRealtime();

    // Browsers suspend websocket work in the background. Refresh immediately
    // when the manager returns or the terminal regains connectivity.
    const refreshWhenActive = () => {
      if (document.visibilityState === 'visible') {
        void fetchPending(true);
        void fetchBusinessDayStatus();
      }
    };
    window.addEventListener('focus', refreshWhenActive);
    window.addEventListener('online', refreshWhenActive);
    document.addEventListener('visibilitychange', refreshWhenActive);

    return () => {
      disposed = true;
      connectionGeneration += 1;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (channel) void supabase.removeChannel(channel);
      window.removeEventListener('focus', refreshWhenActive);
      window.removeEventListener('online', refreshWhenActive);
      document.removeEventListener('visibilitychange', refreshWhenActive);
    };
  }, [fetchPending, fetchStaff, fetchBusinessDayStatus, fetchCreditAccounts, fetchTodaySales, syncPendingTransaction]);

  // Load report data only while the report is open. This also refreshes after
  // expenses are added from the Other tab and when today/yesterday changes.
  useEffect(() => {
    if (activeTab === 'report') {
      void fetchBusinessDayStatus();
      void fetchTodaySales();
    }
  }, [activeTab, fetchBusinessDayStatus, fetchTodaySales]);

  useEffect(() => {
    void fetchBusinessDayStatus();
  }, [fetchBusinessDayStatus]);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);

  // Find out whether the admin has set a lock PIN. If not, the tabs stay open.
  useEffect(() => {
    supabase.rpc('manager_lock_pin_is_set').then(({ data }) => {
      setLockEnabled(Boolean(data));
    });
  }, []);

  const LOCKED_TABS = ['products', 'report'];

  // Intercept tab switches: a locked tab always opens the PIN prompt instead of
  // switching, so the PIN is required every time the tab is opened.
  const handleTabChange = (value: string) => {
    if (LOCKED_TABS.includes(value) && lockEnabled) {
      setPinInput('');
      setPinError(false);
      setPinPromptTab(value);
      return;
    }
    setActiveTab(value);
  };

  const handleVerifyPin = async () => {
    if (verifyingPin) return;
    setVerifyingPin(true);
    setPinError(false);
    try {
      const { data, error } = await supabase.rpc('verify_manager_lock_pin', { p_pin: pinInput });
      if (error) throw error;
      if (data === true) {
        const target = pinPromptTab;
        setPinPromptTab(null);
        setPinInput('');
        if (target) setActiveTab(target);
      } else {
        setPinError(true);
        setPinInput('');
      }
    } catch (error: any) {
      toast({ title: 'Error', description: 'Could not verify PIN. Try again.', variant: 'destructive' });
    } finally {
      setVerifyingPin(false);
    }
  };

  const minutesWaiting = (createdAt: string) =>
    Math.max(0, Math.round((now.getTime() - new Date(createdAt).getTime()) / 60000));

  const formatMoney = (value: number) =>
    value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const handleConfirm = async (transactionId: string, payments: SalePayment[]) => {
    setSelectingId(null);
    setConfirmingId(transactionId);
    try {
      const { error } = payments.length === 0
        ? await supabase.rpc('manager_confirm_even_exchange', { p_transaction_id: transactionId })
        : await supabase.rpc('manager_confirm_sale', {
            p_transaction_id: transactionId,
            p_payments: payments,
          });
      if (error) throw error;
      const confirmedTransaction = pending.find((tx) => tx.id === transactionId);
      const confirmedKind = confirmedTransaction?.kind;
      const confirmedTotal = Number(confirmedTransaction?.total || 0);
      toast({
        title: confirmedTotal < 0 && confirmedKind !== 'bottle_purchase'
          ? 'Refund approved'
          : confirmedKind === 'bottle_purchase'
            ? 'Payout approved'
            : 'Sale confirmed',
        description: confirmedTotal < 0
          ? "Deducted from today's takings."
          : "Added to today's completed sales.",
        duration: 800,
      });
      setPending((current) => current.filter((transaction) => transaction.id !== transactionId));
      if (activeTabRef.current === 'report') void fetchTodaySales();
      fetchCreditAccounts();
      addDiagnosticBreadcrumb('manager', 'Pending transaction approved');
    } catch (error: any) {
      void recordDiagnosticError(error, { source: 'manager-confirm-sale' }).catch(() => undefined);
      toast({ title: 'Error', description: error.message, variant: 'destructive' });
    } finally {
      setConfirmingId(null);
    }
  };

  const handleApproveCreditSale = async (transactionId: string) => {
    setSelectingId(null);
    setConfirmingId(transactionId);
    try {
      const { error } = await supabase.rpc('manager_approve_credit_sale', {
        p_transaction_id: transactionId,
      });
      if (error) throw error;
      setPending((current) => current.filter((transaction) => transaction.id !== transactionId));
      toast({
        title: 'Credit sale approved',
        description: 'The bill total was recorded as credit sales for today.',
        duration: 1000,
      });
      if (activeTabRef.current === 'report') void fetchTodaySales();
      addDiagnosticBreadcrumb('manager', 'Credit sale approved');
    } catch (error: unknown) {
      void recordDiagnosticError(error, { source: 'manager-approve-credit' }).catch(() => undefined);
      const description = error && typeof error === 'object' && 'message' in error
        ? String(error.message)
        : 'Could not approve the credit sale.';
      toast({ title: 'Error', description, variant: 'destructive' });
    } finally {
      setConfirmingId(null);
    }
  };

  const handleCancelPendingSale = async () => {
    if (!cancelTarget || cancellingId) return;
    const transaction = cancelTarget;
    setCancellingId(transaction.id);
    try {
      const { error } = await supabase.rpc('manager_cancel_sale', {
        p_transaction_id: transaction.id,
      });
      if (error) throw error;
      setCancelTarget(null);
      setSelectingId(null);
      toast({
        title: 'Bill cancelled',
        description: 'All product stock movements from this pending bill were reversed.',
        duration: 1200,
      });
      setPending((current) => current.filter((item) => item.id !== transaction.id));
      if (activeTabRef.current === 'report') void fetchTodaySales();
      addDiagnosticBreadcrumb('manager', 'Pending transaction cancelled');
    } catch (error: any) {
      void recordDiagnosticError(error, { source: 'manager-cancel-sale' }).catch(() => undefined);
      toast({ title: 'Could not cancel bill', description: error.message, variant: 'destructive' });
    } finally {
      setCancellingId(null);
    }
  };

  const handleCreateCustomer = async (event: React.FormEvent) => {
    event.preventDefault();
    const parsedLimit = customerLimit.trim() === '' ? null : Number(customerLimit);
    if (!customerName.trim()) return;
    if (parsedLimit !== null && (!Number.isFinite(parsedLimit) || parsedLimit < 0)) {
      toast({ title: 'Invalid credit limit', description: 'Enter a positive amount or leave it blank.', variant: 'destructive' });
      return;
    }

    setSavingCustomer(true);
    try {
      const { error } = await supabase.rpc('manager_create_credit_customer', {
        p_name: customerName.trim(),
        p_phone: customerPhone.trim() || null,
        p_credit_limit: parsedLimit,
      });
      if (error) throw error;
      toast({ title: 'Customer added', description: `${customerName.trim()} can now buy on credit.`, duration: 800 });
      setCreateCustomerOpen(false);
      setCustomerName('');
      setCustomerPhone('');
      setCustomerLimit('');
      fetchCreditAccounts();
    } catch (error: any) {
      toast({ title: 'Could not add customer', description: error.message, variant: 'destructive' });
    } finally {
      setSavingCustomer(false);
    }
  };

  const handleRecordPayment = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!paymentCustomer) return;
    const payments: SalePayment[] = combinedPayment
      ? [
          { method: 'cash', amount: Number(splitCashAmount) },
          { method: collectionMethod === 'dfcc' ? 'dfcc' : 'seylan', amount: Number(splitCardAmount) },
        ]
      : [{ method: collectionMethod, amount: Number(paymentAmount) }];
    const amount = payments.reduce((sum, payment) => sum + payment.amount, 0);
    const hasInvalidPart = payments.some((payment) => !Number.isFinite(payment.amount) || payment.amount <= 0);
    if (hasInvalidPart || !Number.isFinite(amount) || amount <= 0 || amount > Number(paymentCustomer.outstanding_balance)) {
      toast({
        title: 'Invalid payment',
        description: `Enter an amount between Rs0.01 and Rs${formatMoney(Number(paymentCustomer.outstanding_balance))}.`,
        variant: 'destructive',
      });
      return;
    }

    setSavingPayment(true);
    try {
      const { error } = await supabase.rpc('manager_record_credit_payment', {
        p_customer_id: paymentCustomer.id,
        p_payments: payments,
        p_note: paymentNote.trim() || null,
      });
      if (error) throw error;
      toast({ title: 'Payment recorded', description: `${paymentCustomer.name}'s balance was updated.`, duration: 800 });
      setPaymentCustomer(null);
      setPaymentAmount('');
      setCombinedPayment(false);
      setSplitCashAmount('');
      setSplitCardAmount('');
      setActiveSplitField('cash');
      setPaymentNote('');
      setCollectionMethod('cash');
      fetchCreditAccounts();
    } catch (error: any) {
      toast({ title: 'Could not record payment', description: error.message, variant: 'destructive' });
    } finally {
      setSavingPayment(false);
    }
  };

  // Tapping a bill card opens the payment-method popup for that sale.
  const handleCardTap = (transactionId: string) => {
    if (confirmingId) return;
    setSplitCashInput('');
    setCreditApprovalMode('full');
    setPartialCreditInput('');
    setPartialRemainderMethod('cash');
    setSelectingId(transactionId);
  };

  // Cash is the usual payment at the counter. A deliberate left swipe skips
  // the payment picker while still using the normal confirmation RPC, so stock,
  // reports and credit-account state are updated exactly as they are for a tap.
  const handleCashSwipe = (transaction: PendingTransaction) => {
    if (confirmingId) return;
    const total = Number(transaction.total);
    handleConfirm(transaction.id, total === 0 ? [] : [{ method: 'cash', amount: total }]);
  };

  // Numberpad input for the split cash portion (same rules as the POS pad):
  // one decimal point, max two decimal places, no leading zeros.
  const appendSplitDigit = (digit: string) => {
    setSplitCashInput((prev) => {
      if (digit === '.' && prev.includes('.')) return prev;
      if (prev === '0' && digit !== '.') return digit;
      const next = prev + digit;
      if (/\.\d{3,}$/.test(next)) return prev;
      return next;
    });
  };

  const appendPartialCreditDigit = (digit: string) => {
    setPartialCreditInput((previous) => {
      if (digit === '.' && previous.includes('.')) return previous;
      if (previous === '0' && digit !== '.') return digit;
      const next = previous + digit;
      if (/\.\d{3,}$/.test(next)) return previous;
      return next;
    });
  };

  const appendPaymentDigit = (digit: string) => {
    const updateAmount = (previous: string) => {
      if (digit === '.' && previous.includes('.')) return previous;
      if (previous === '0' && digit !== '.') return digit;
      const next = previous + digit;
      if (/\.\d{3,}$/.test(next)) return previous;
      return next;
    };

    if (!combinedPayment) {
      setPaymentAmount(updateAmount);
    } else if (activeSplitField === 'cash') {
      setSplitCashAmount(updateAmount);
    } else {
      setSplitCardAmount(updateAmount);
    }
  };

  const selectingTx = pending.find((tx) => tx.id === selectingId) || null;

  // A confirmed return writes negative quantity/revenue rows into public.sales
  // (see 20260726010000_add_pos_returns.sql), and nothing else does. Split on
  // sign before grouping — otherwise a product sold and returned on the same
  // day would quietly net out inside one row instead of being reported.
  const soldRows = useMemo(() => todaySales.filter((s) => Number(s.revenue) >= 0), [todaySales]);
  const returnedRows = useMemo(() => todaySales.filter((s) => Number(s.revenue) < 0), [todaySales]);

  const summarizedSales = useMemo(() => {
    const productsById = new Map<string, TodaySaleRow>();

    soldRows.forEach((sale) => {
      const productKey = sale.product_id || sale.products?.name || sale.id;
      const existing = productsById.get(productKey);

      if (existing) {
        existing.quantity += Number(sale.quantity);
        existing.revenue += Number(sale.revenue);
      } else {
        productsById.set(productKey, {
          ...sale,
          id: productKey,
          quantity: Number(sale.quantity),
          revenue: Number(sale.revenue),
        });
      }
    });

    return Array.from(productsById.values()).sort((a, b) => Number(b.revenue) - Number(a.revenue));
  }, [soldRows]);

  // Stored as positive magnitudes; the UI renders the minus sign so the numbers
  // stay readable next to the sales table.
  const summarizedReturns = useMemo(() => {
    const productsById = new Map<string, TodaySaleRow>();

    returnedRows.forEach((sale) => {
      const productKey = sale.product_id || sale.products?.name || sale.id;
      const existing = productsById.get(productKey);

      if (existing) {
        existing.quantity += Math.abs(Number(sale.quantity));
        existing.revenue += Math.abs(Number(sale.revenue));
      } else {
        productsById.set(productKey, {
          ...sale,
          id: productKey,
          quantity: Math.abs(Number(sale.quantity)),
          revenue: Math.abs(Number(sale.revenue)),
        });
      }
    });

    return Array.from(productsById.values()).sort((a, b) => Number(b.revenue) - Number(a.revenue));
  }, [returnedRows]);

  const summarizedBottles = useMemo(() => {
    const bottlesByType = new Map<string, TodayBottleRow & { total_value: number }>();

    todayBottles.forEach((bottle) => {
      const key = `${bottle.type}::${bottle.unit}::${Number(bottle.unit_price)}`;
      const existing = bottlesByType.get(key);
      if (existing) {
        existing.quantity += Number(bottle.quantity);
        existing.total_value += Number(bottle.unit_price) * Number(bottle.quantity);
      } else {
        bottlesByType.set(key, {
          ...bottle,
          id: key,
          quantity: Number(bottle.quantity),
          total_value: Number(bottle.unit_price) * Number(bottle.quantity),
        });
      }
    });

    return Array.from(bottlesByType.values()).sort((a, b) => a.type.localeCompare(b.type));
  }, [todayBottles]);

  const todayGrossTotal = summarizedSales.reduce((sum, sale) => sum + Number(sale.revenue), 0);
  const todayReturnTotal = summarizedReturns.reduce((sum, sale) => sum + Number(sale.revenue), 0);
  const todayReturnCount = summarizedReturns.reduce((sum, sale) => sum + sale.quantity, 0);
  // Net of refunds — this is the day's real product takings.
  const todayTotal = todayGrossTotal - todayReturnTotal;
  const todayItemCount = summarizedSales.reduce((sum, sale) => sum + sale.quantity, 0);
  const todayBottleCredit = summarizedBottles.reduce((sum, bottle) => sum + bottle.total_value, 0);
  const todayDiscountTotal = todayTransactions.reduce((sum, transaction) => sum + Number(transaction.discount_amount), 0);
  const todayExpenseTotal = todayExpenses.reduce((sum, expense) => sum + Number(expense.amount), 0);
  const todayCreditCollections = todayOtherIncome.filter((income) => income.label === 'Credit');
  const todayOtherIncomeEntries = todayOtherIncome.filter((income) => income.label !== 'Credit');
  const todayCreditCollectedTotal = todayCreditCollections.reduce((sum, income) => sum + Number(income.amount), 0);
  const todayOtherIncomeTotal = todayOtherIncomeEntries.reduce((sum, income) => sum + Number(income.amount), 0);
  const todayDamageTotal = todayDamages.reduce(
    (sum, damage) => sum + Math.abs(Number(damage.quantity)) * Number(damage.products?.price || 0),
    0,
  );
  const cashBeforeExpenses = paymentTotals.cash;
  const cashAfterExpenses = cashBeforeExpenses + todayCreditCollectedTotal + todayOtherIncomeTotal - todayExpenseTotal;
  const moneyReceivedAfterExpenses = PAYMENT_OPTIONS.reduce(
    (sum, option) => sum + paymentTotals[option.method],
    0,
  ) + todayCreditCollectedTotal + todayOtherIncomeTotal - todayExpenseTotal;

  // Pending (unconfirmed) sales dated on or before the selected report date.
  // These are what roll forward to the next day when the day is closed.
  const pendingToRoll = pending.filter((tx) => tx.sale_date <= reportDate);

  const handleCloseSalesDay = async () => {
    setClosingDay(true);
    try {
      const { data, error } = await supabase.rpc('manager_close_sales_day', { p_close_date: reportDate });
      if (error) throw error;
      const moved = Number(data) || 0;
      toast({
        title: `Sales for ${new Date(reportDate).toLocaleDateString()} closed`,
        description: moved > 0
          ? `${moved} pending sale${moved === 1 ? '' : 's'} moved to ${new Date(nextReportDate).toLocaleDateString()}.`
          : 'No pending sales remained to roll over.',
      });
      setCloseDayOpen(false);
      setReportDay('today');
      await fetchBusinessDayStatus();
      void fetchPending();
      void fetchTodaySales();
      addDiagnosticBreadcrumb('manager', 'Sales day closed');
    } catch (error: any) {
      void recordDiagnosticError(error, { source: 'manager-close-day' }).catch(() => undefined);
      toast({ title: 'Could not close sales', description: error.message, variant: 'destructive' });
    } finally {
      setClosingDay(false);
    }
  };

  const handleExportPDF = async () => {
    setExporting(true);
    try {
      const doc = generateDayClosingPDF({
        date: reportDate,
        managerName: 'Manager',
        paymentTotals,
        products: summarizedSales.map((s) => ({
          product_name: s.products?.name || 'Unknown Product',
          category_name: s.products?.categories?.name || 'Uncategorized',
          quantity: s.quantity,
          revenue: Number(s.revenue),
        })),
        returns: summarizedReturns.map((s) => ({
          product_name: s.products?.name || 'Unknown Product',
          category_name: s.products?.categories?.name || 'Uncategorized',
          quantity: s.quantity,
          revenue: Number(s.revenue),
        })),
        bottles: summarizedBottles.map((bottle) => ({
          type: bottle.type,
          unit: bottle.unit,
          unit_price: Number(bottle.unit_price),
          quantity: bottle.quantity,
          total_value: bottle.total_value,
        })),
        damages: todayDamages.map((damage) => ({
          product_name: damage.products?.name || 'Unknown Product',
          category_name: damage.products?.categories?.name || 'Uncategorized',
          quantity: Math.abs(Number(damage.quantity)),
          revenue: Math.abs(Number(damage.quantity)) * Number(damage.products?.price || 0),
        })),
        expenses: todayExpenses.map((expense) => ({
          label: expense.label,
          amount: Number(expense.amount),
          created_at: expense.created_at,
        })),
        otherIncome: todayOtherIncomeEntries.map((income) => ({
          label: income.label,
          amount: Number(income.amount),
          created_at: income.created_at,
        })),
        // The PDF presents a complete reconciliation from gross product sales
        // down to money received, so returns are passed separately and deducted
        // exactly once in its Sales Breakdown.
        productSalesTotal: todayGrossTotal,
        returnTotal: todayReturnTotal,
        damageTotal: todayDamageTotal,
        returnCount: todayReturnCount,
        itemCount: todayItemCount,
        bottleDeductions: todayBottleCredit,
        discountTotal: todayDiscountTotal,
        bottleCount: summarizedBottles.reduce((sum, bottle) => sum + bottle.quantity, 0),
        expenseTotal: todayExpenseTotal,
        otherIncomeTotal: todayOtherIncomeTotal,
        creditCollectedTotal: todayCreditCollectedTotal,
      });
      downloadPDF(doc, `day-closing-${reportDate}`);
    } catch (error: any) {
      toast({ title: 'Error', description: 'Failed to generate report', variant: 'destructive' });
    } finally {
      setExporting(false);
    }
  };

  // w-full, not w-screen: 100vw ignores a vertical scrollbar, so w-screen
  // overflows the usable width by the scrollbar's size on any terminal that
  // shows one.
  return (
    <div className="h-screen w-full flex flex-col bg-slate-100 overflow-hidden">
      <Tabs value={activeTab} onValueChange={handleTabChange} className="h-full flex flex-col">
        <header className="flex items-center justify-between gap-4 px-6 h-20 bg-slate-900 text-white shrink-0">
          <div className="flex items-center gap-3 shrink-0">
            <ClipboardCheck className="h-6 w-6 text-violet-400" />
            <span className="hidden text-lg font-bold tracking-tight lg:inline">
              Manager <span className="text-sm font-semibold text-violet-300">-{WINESTORE_RELEASE}</span>
            </span>
          </div>

          {/* min-w-0: a flex child defaults to a min-content floor, so without
              this the four triggers cannot shrink and push the header past the
              right edge on a narrow terminal. */}
          <TabsList className="flex h-14 flex-1 min-w-0 justify-center gap-2 bg-transparent p-0">
            {[
              { value: 'pending', label: 'Pending Sales', Icon: Clock, badge: pending.length },
              { value: 'products', label: 'Products', Icon: Package },
              { value: 'report', label: "Today's Report", Icon: FileText },
              { value: 'other', label: 'Other' },
            ].map(({ value, label, Icon, badge }) => (
              <TabsTrigger
                key={value}
                value={value}
                className={`relative flex h-14 min-w-0 items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/60 px-4 text-sm font-semibold text-slate-300 transition-all hover:border-slate-500 hover:text-white data-[state=active]:border-violet-400 data-[state=active]:bg-violet-600 data-[state=active]:text-white data-[state=active]:shadow-md ${value === 'other' ? 'min-w-28' : ''}`}
              >
                {Icon ? <Icon className="h-5 w-5 shrink-0" /> : <span className="h-5 w-5 shrink-0" aria-hidden="true" />}
                <span className={Icon ? 'hidden truncate sm:inline' : 'absolute inset-0 flex items-center justify-center'}>{label}</span>
                {LOCKED_TABS.includes(value) && lockEnabled && (
                  <Lock className="h-4 w-4 text-amber-400" />
                )}
                {badge != null && badge > 0 && (
                  <span className="absolute -right-1.5 -top-1.5 rounded-full bg-amber-500 px-1.5 py-0.5 text-xs font-bold text-white">
                    {badge}
                  </span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>

          <div className="flex items-center gap-2 text-sm shrink-0">
            <Link to="/dashboard/stock-update" className="rounded-lg bg-slate-700 px-3 py-2 text-white">Stock Counts</Link>
            <Link to="/dashboard/products" className="hidden rounded-lg bg-slate-700 px-3 py-2 text-white lg:inline">Catalog</Link>
            <Link to="/dashboard/stock-overview" className="hidden rounded-lg bg-slate-700 px-3 py-2 text-white lg:inline">Inventory</Link>
            <Link to="/dashboard/cashier-sessions" className="hidden rounded-lg bg-slate-700 px-3 py-2 text-white xl:inline">Drawers</Link>
            <Link to="/dashboard/transaction-corrections" className="hidden rounded-lg bg-slate-700 px-3 py-2 text-white xl:inline">Corrections</Link>
            <span className="hidden font-medium md:inline">Manager</span>
            <AppUpdateButton
              hasUnsavedWork={selectingTx != null || cancelTarget != null || createCustomerOpen || paymentCustomer != null || closeDayOpen}
              className="border-slate-600 bg-slate-800 text-white hover:bg-slate-700 hover:text-white"
            />
            <Button variant="ghost" size="sm" className="text-white hover:bg-slate-800 hover:text-white" onClick={() => signOut()}>
              <LogOut className="h-4 w-4 mr-1.5" />
              Sign out
            </Button>
          </div>
        </header>

        <div className="flex-1 min-h-0 p-4 sm:p-6 flex flex-col">
          <TabsContent value="pending" className="flex-1 min-h-0 mt-0">
            <div className="h-full flex flex-col">
            {loadingPending ? (
              <div className="text-center text-slate-400 py-16">Loading...</div>
            ) : staff.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-24 text-slate-400">
                <CheckCircle2 className="h-12 w-12 mb-2" />
                <p>No staff accounts found</p>
              </div>
            ) : (
              <div className="flex-1 grid grid-cols-1 sm:grid-cols-3 gap-4 min-h-0">
                {/* Always show 3 terminals; pad with empty slots when fewer staff exist. */}
                {[...staff.slice(0, 3), ...Array(Math.max(0, 3 - staff.length)).fill(null)].map((member, idx) => {
                  if (!member) {
                    return (
                      <div key={`empty-${idx}`} className="flex flex-col min-h-0 bg-white rounded-xl border border-dashed border-slate-300">
                        <div className="px-4 py-3 border-b border-slate-200 shrink-0">
                          <h3 className="font-semibold text-slate-400">Terminal {idx + 1}</h3>
                        </div>
                        <div className="flex-1 flex items-center justify-center text-slate-300 text-sm py-10">
                          No staff assigned
                        </div>
                      </div>
                    );
                  }
                  const memberSales = pending
                    .filter((tx) => tx.cashier_id === member.id)
                    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
                  return (
                    <div key={member.id} className="flex-1 flex flex-col min-h-0 min-w-0 bg-white rounded-xl border border-slate-200">
                      <div className="px-4 py-3 border-b border-slate-200 shrink-0 flex items-center justify-between gap-2">
                        <h3 className="truncate font-semibold text-slate-900">{member.full_name}</h3>
                        {memberSales.length > 0 && (
                          <span className="shrink-0 bg-amber-500 text-white text-xs font-semibold rounded-full px-2 py-0.5">
                            {memberSales.length}
                          </span>
                        )}
                      </div>
                      <ScrollArea className="flex-1 min-h-0">
                        <div className="p-3 space-y-3">
                          {memberSales.length === 0 ? (
                            <div className="text-center text-slate-400 text-sm py-10">No pending sale</div>
                          ) : (
                            memberSales.map((tx) => {
                              const total = Number(tx.total);
                              const grossTotal = Number(tx.gross_total);
                              const returnTotal = Number(tx.return_total || 0);
                              const bottleCredit = Number(tx.bottle_credit);
                              const discountAmount = Number(tx.discount_amount || 0);
                              const received = tx.cash_received != null ? Number(tx.cash_received) : null;
                              const changeDue = received != null ? received - total : null;
                              const isClosing = confirmingId === tx.id;
                              const isReturn = total < 0 && tx.kind !== 'bottle_purchase';
                              const isExchange = tx.kind === 'exchange';
                              const isPayout = tx.kind === 'bottle_purchase';
                              const isEvenExchange = total === 0;
                              const bottleCount = tx.sale_transaction_bottles.reduce(
                                (sum, bottle) => sum + bottle.quantity,
                                0
                              );

                              return (
                                <div
                                  key={tx.id}
                                  className="relative overflow-hidden rounded-xl bg-emerald-600"
                                >
                                  <div
                                    aria-hidden="true"
                                    className="absolute inset-y-0 right-0 flex w-32 items-center justify-center gap-1.5 text-sm font-bold text-white"
                                  >
                                    <Banknote className="h-5 w-5" />
                                    {isEvenExchange && <span>Approve exchange</span>}
                                  </div>
                                  <motion.div
                                    drag={isClosing ? false : 'x'}
                                    dragConstraints={{ left: -128, right: 0 }}
                                    dragElastic={0.08}
                                    dragMomentum={false}
                                    onDragStart={() => {
                                      lastBillDragRef.current = {
                                        transactionId: tx.id,
                                        startedAt: Date.now(),
                                      };
                                    }}
                                    onDragEnd={(_, info) => {
                                      if (info.offset.x <= -80) handleCashSwipe(tx);
                                    }}
                                    onTap={() => {
                                      const recentDrag = lastBillDragRef.current;
                                      if (
                                        recentDrag?.transactionId === tx.id &&
                                        Date.now() - recentDrag.startedAt < 500
                                      ) {
                                        return;
                                      }
                                      handleCardTap(tx.id);
                                    }}
                                    whileDrag={{ cursor: 'grabbing' }}
                                    style={{ touchAction: 'pan-y' }}
                                  >
                                <Card
                                  className={`cursor-pointer select-none border-2 shadow-sm transition-colors ${
                                    isClosing
                                      ? 'border-emerald-500 ring-2 ring-emerald-200 opacity-60'
                                      : isReturn
                                        ? 'border-orange-400 bg-orange-50 hover:border-orange-600 active:border-orange-700'
                                        : isPayout
                                          ? 'border-blue-400 bg-blue-50 hover:border-blue-600 active:border-blue-700'
                                          : 'border-slate-400 hover:border-violet-500 active:border-violet-600'
                                  }`}
                                >
                                  <CardHeader className="pb-2">
                                    <CardTitle className="text-sm font-bold text-slate-500 flex items-center justify-between">
                                      <span
                                        className={`text-xs font-bold rounded-full px-2 py-0.5 ${
                                          minutesWaiting(tx.created_at) >= 5
                                            ? 'bg-red-100 text-red-700'
                                            : 'bg-slate-100 text-slate-600'
                                        }`}
                                      >
                                        Waiting {minutesWaiting(tx.created_at)} min
                                      </span>
                                      <span className="flex items-center gap-2">
                                        {isReturn && (
                                          <span className="rounded-full bg-orange-600 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-white">
                                            Refund
                                          </span>
                                        )}
                                        {isPayout && (
                                          <span className="rounded-full bg-blue-600 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-white">
                                            Bottle Payout
                                          </span>
                                        )}
                                        {isExchange && !isReturn && !isEvenExchange && (
                                          <span className="rounded-full bg-violet-600 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-white">
                                            Exchange
                                          </span>
                                        )}
                                        {isEvenExchange && (
                                          <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-white">
                                            Even Exchange
                                          </span>
                                        )}
                                        {new Date(tx.created_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
                                      </span>
                                    </CardTitle>
                                  </CardHeader>
                                  <CardContent className="space-y-3 font-bold">
                                    <div className="flex justify-between text-sm text-slate-500">
                                      <span>
                                        {isPayout ? (
                                          <>
                                            {bottleCount} empty bottle{bottleCount === 1 ? '' : 's'}
                                            {' · '}
                                            no products
                                          </>
                                        ) : (
                                          <>
                                            {tx.sale_transaction_items.reduce((sum, item) => sum + item.quantity, 0)} item
                                            {tx.sale_transaction_items.reduce((sum, item) => sum + item.quantity, 0) === 1 ? '' : 's'}
                                            {' · '}
                                            {tx.sale_transaction_items.length} product
                                            {tx.sale_transaction_items.length === 1 ? '' : 's'}
                                          </>
                                        )}
                                      </span>
                                    </div>
                                    {tx.sale_transaction_items.length > 0 && (
                                      <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3 text-base">
                                        {tx.sale_transaction_items.map((item) => (
                                          <div key={item.id} className={`flex items-center justify-between gap-3 font-bold ${item.line_type === 'return' ? 'text-orange-700' : 'text-slate-800'}`}>
                                            <span className="min-w-0 leading-snug">{item.line_type === 'return' ? 'Return' : 'Buy'} · {item.quantity} × {item.products?.name ?? 'Product'}</span>
                                            <span className="shrink-0 font-bold">{item.line_type === 'return' ? '− ' : ''}Rs{formatMoney(item.quantity * Number(item.unit_price))}</span>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                    {bottleCredit > 0 && (
                                      <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm">
                                        <div className="mb-1 font-bold text-blue-800">Empty Bottles Collected</div>
                                        {tx.sale_transaction_bottles.map((bottle) => (
                                          <div key={bottle.id} className="flex justify-between text-blue-700">
                                            <span>{bottle.quantity} x {bottle.type} {bottle.unit}</span>
                                            <span>− Rs{formatMoney(bottle.quantity * Number(bottle.unit_price))}</span>
                                          </div>
                                        ))}
                                        <div className="mt-2 flex justify-between border-t border-blue-200 pt-2 font-bold text-blue-800">
                                          <span>{isPayout ? 'Nothing sold' : `Product subtotal Rs${formatMoney(grossTotal)}`}</span>
                                          <span>− Rs{formatMoney(bottleCredit)}</span>
                                        </div>
                                      </div>
                                    )}
                                    {returnTotal > 0 && (
                                      <div className="flex justify-between rounded-lg border border-orange-200 bg-orange-50 px-3 py-2 text-sm font-bold text-orange-800">
                                        <span>Returned products</span>
                                        <span>− Rs{formatMoney(returnTotal)}</span>
                                      </div>
                                    )}
                                    <div className="flex justify-between items-center px-1 py-2">
                                      <span className="text-base font-bold text-slate-700">
                                        {isReturn ? 'Refund Owed' : isPayout ? 'Cash to Pay Out' : isEvenExchange ? 'Balanced' : 'Total Payable'}
                                      </span>
                                      <span
                                        className={`text-2xl font-bold ${
                                          isReturn ? 'text-orange-700' : isPayout ? 'text-blue-700' : 'text-slate-900'
                                        }`}
                                      >
                                        {isReturn || isPayout ? `− Rs${formatMoney(Math.abs(total))}` : `Rs${formatMoney(total)}`}
                                      </span>
                                    </div>

                                    {tx.is_credit_sale && (
                                      <div className="rounded-lg border-2 border-amber-200 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-900">
                                        Credit sale requested · No customer account
                                      </div>
                                    )}
                                    {discountAmount > 0 && (
                                      <div className="flex justify-between rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-sm font-bold text-violet-800">
                                        <span>Staff discount</span>
                                        <span>− Rs{formatMoney(discountAmount)}</span>
                                      </div>
                                    )}

                                    {!tx.is_credit_sale && tx.credit_customers && (
                                      <div className="rounded-lg border-2 border-amber-200 bg-amber-50 px-3 py-2 text-sm">
                                        <div className="font-bold text-amber-900">Credit requested: {tx.credit_customers.name}</div>
                                        <div className="mt-1 flex justify-between text-amber-800">
                                          <span>Current balance</span>
                                          <span>Rs{formatMoney(Number(tx.credit_customers.outstanding_balance))}</span>
                                        </div>
                                        {tx.credit_customers.credit_limit != null && (
                                          <div className="flex justify-between text-amber-800">
                                            <span>Limit</span>
                                            <span>Rs{formatMoney(Number(tx.credit_customers.credit_limit))}</span>
                                          </div>
                                        )}
                                      </div>
                                    )}

                                    {received != null && (
                                      <div className="space-y-2">
                                        <div className="flex items-center justify-between px-1 py-2">
                                          <span className="text-base font-bold text-slate-700">Cash Received</span>
                                          <span className="text-2xl font-bold text-slate-900">Rs{formatMoney(received)}</span>
                                        </div>
                                        <div className={`flex flex-col items-center justify-center gap-2 rounded-xl border-4 px-4 py-5 text-center shadow-sm ${
                                          changeDue! >= 0 ? 'border-emerald-400 bg-emerald-50' : 'border-red-400 bg-red-50'
                                        }`}>
                                          <span className={`text-xl font-extrabold uppercase tracking-wide ${changeDue! >= 0 ? 'text-emerald-900' : 'text-red-800'}`}>
                                            {changeDue! >= 0 ? 'Change to Give Back' : 'Short by'}
                                          </span>
                                          <span className={`max-w-full break-words text-4xl font-black leading-none sm:text-3xl xl:text-4xl 2xl:text-5xl ${changeDue! >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                                            Rs{formatMoney(Math.abs(changeDue!))}
                                          </span>
                                        </div>
                                      </div>
                                    )}

                                    <div className="text-center text-xs font-bold text-slate-400">
                                      {isClosing ? 'Closing...' : 'Tap for payment options · Swipe left for cash'}
                                    </div>
                                  </CardContent>
                                </Card>
                                  </motion.div>
                                </div>
                              );
                            })
                          )}
                        </div>
                      </ScrollArea>
                    </div>
                  );
                })}
              </div>
            )}
            </div>
          </TabsContent>

          <TabsContent value="products" className="flex-1 min-h-0 mt-0">
            <ProductManager />
          </TabsContent>

          <TabsContent value="credit" className="flex-1 min-h-0 mt-0">
            <div className="h-full flex flex-col gap-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 shrink-0">
                <Card>
                  <CardContent className="pt-6">
                    <div className="text-sm text-slate-500">Total Outstanding</div>
                    <div className="text-2xl font-bold text-amber-700">
                      Rs{formatMoney(creditCustomers.reduce((sum, customer) => sum + Number(customer.outstanding_balance), 0))}
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="pt-6">
                    <div className="text-sm text-slate-500">Active Credit Customers</div>
                    <div className="text-2xl font-bold text-slate-900">
                      {creditCustomers.filter((customer) => customer.is_active).length}
                    </div>
                  </CardContent>
                </Card>
                <Card className="flex items-center">
                  <CardContent className="w-full pt-6">
                    <Button className="w-full h-12 bg-amber-600 hover:bg-amber-700" onClick={() => setCreateCustomerOpen(true)}>
                      <Plus className="h-4 w-4 mr-2" />
                      Add Credit Customer
                    </Button>
                  </CardContent>
                </Card>
              </div>

              {/* minmax(0,…) rather than a bare fr: a bare fr keeps a min-content
                  floor, and the customer table inside is wide enough to push
                  this grid past the right edge. */}
              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] gap-4 flex-1 min-h-0">
                <Card className="flex flex-col min-h-0">
                  <CardHeader className="shrink-0">
                    <CardTitle className="text-base">Customer Balances</CardTitle>
                  </CardHeader>
                  <CardContent className="flex-1 min-h-0 p-0">
                    <ScrollArea className="h-full px-6 pb-6">
                      {loadingCredit ? (
                        <div className="text-center text-slate-400 py-12">Loading...</div>
                      ) : creditCustomers.length === 0 ? (
                        <div className="text-center text-slate-400 py-12">No credit customers yet</div>
                      ) : (
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Customer</TableHead>
                              <TableHead className="text-right">Limit</TableHead>
                              <TableHead className="text-right">Outstanding</TableHead>
                              <TableHead className="text-right">Action</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {creditCustomers.map((customer) => (
                              <TableRow key={customer.id}>
                                <TableCell>
                                  <div className="font-medium text-slate-900">{customer.name}</div>
                                  <div className="text-xs text-slate-500">{customer.phone || 'No phone number'}</div>
                                </TableCell>
                                <TableCell className="text-right text-slate-600">
                                  {customer.credit_limit == null ? 'No limit' : `Rs${formatMoney(Number(customer.credit_limit))}`}
                                </TableCell>
                                <TableCell className="text-right font-bold text-amber-700">
                                  Rs{formatMoney(Number(customer.outstanding_balance))}
                                </TableCell>
                                <TableCell className="space-x-2 whitespace-nowrap text-right">
                                  <Button size="sm" variant="ghost" onClick={() => setHistoryCustomer(customer)}>History</Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={!customer.is_active || Number(customer.outstanding_balance) <= 0}
                                    onClick={() => {
                                      setPaymentCustomer(customer);
                                      setPaymentAmount('');
                                      setPaymentNote('');
                                      setCombinedPayment(false);
                                      setSplitCashAmount('');
                                      setSplitCardAmount('');
                                      setActiveSplitField('cash');
                                      setCollectionMethod('cash');
                                    }}
                                  >
                                    Record Payment
                                  </Button>
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      )}
                    </ScrollArea>
                  </CardContent>
                </Card>

                <Card className="flex flex-col min-h-0">
                  <CardHeader className="shrink-0">
                    <CardTitle className="text-base">Recent Credit Activity</CardTitle>
                  </CardHeader>
                  <CardContent className="flex-1 min-h-0 p-0">
                    <ScrollArea className="h-full px-6 pb-6">
                      {creditLedger.length === 0 ? (
                        <div className="text-center text-slate-400 py-12">No credit activity yet</div>
                      ) : (
                        <div className="space-y-2">
                          {creditLedger.map((entry) => (
                            <div key={entry.id} className="rounded-lg border border-slate-200 p-3">
                              <div className="flex items-start justify-between gap-3">
                                <div>
                                  <div className="font-medium text-slate-900">{entry.credit_customers?.name || 'Unknown customer'}</div>
                                  <div className="text-xs text-slate-500">
                                    {new Date(entry.created_at).toLocaleString()}
                                    {entry.payment_breakdown?.length
                                      ? ` · ${entry.payment_breakdown
                                          .map((payment) => `${payment.method.toUpperCase()} Rs${formatMoney(Number(payment.amount))}`)
                                          .join(' + ')}`
                                      : entry.payment_method ? ` · ${entry.payment_method.toUpperCase()}` : ''}
                                  </div>
                                </div>
                                <div className={`font-bold ${entry.entry_type === 'sale' ? 'text-red-600' : 'text-emerald-700'}`}>
                                  {entry.entry_type === 'sale' ? '+' : '−'}Rs{formatMoney(Number(entry.amount))}
                                </div>
                              </div>
                              <div className="mt-2 flex justify-between text-xs text-slate-500">
                                <span>{entry.entry_type === 'sale' ? 'Credit sale' : entry.note || (entry.entry_type === 'adjustment' ? 'Credit adjustment' : 'Payment received')}</span>
                                <span>Balance Rs{formatMoney(Number(entry.balance_after))}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </ScrollArea>
                  </CardContent>
                </Card>
              </div>
            </div>
          </TabsContent>

          <TabsContent value="other" className="flex-1 min-h-0 mt-0">
            {activeTab === 'other' && (
              <OtherExpenseManager
                businessDate={activeBusinessDate}
                closedDates={closedBusinessDates}
              />
            )}
          </TabsContent>

          <TabsContent value="report" className="flex-1 min-h-0 mt-0">
            {/* overflow-y-auto is a safety net: the header rows above are all
                shrink-0, so on a short terminal screen they would otherwise
                squeeze the details card to nothing and the page would clip
                instead of scroll. */}
            <div className="h-full min-h-0 flex flex-col overflow-y-auto">
            <div className="mb-2 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3">
                <span className="text-base font-semibold text-slate-800">Day Closing Amounts</span>
                <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${
                  reportDateIsClosed ? 'bg-slate-200 text-slate-700' : 'bg-emerald-100 text-emerald-700'
                }`}>
                  {reportDateIsClosed ? 'Closed' : 'Open'}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <Button
                  variant="outline"
                  className="h-12 gap-2 border-rose-300 px-6 text-base font-semibold text-rose-700 hover:bg-rose-50 hover:text-rose-800"
                  onClick={() => setCloseDayOpen(true)}
                  disabled={reportDateIsClosed || reportDateIsFuture}
                  title={reportDateIsFuture ? 'A future business date cannot be closed' : undefined}
                >
                  <Lock className="h-5 w-5" />
                  {reportDateIsClosed ? 'Sales Closed' : reportDateIsFuture ? 'Future Date' : 'Close Sales'}
                </Button>
                <div className="inline-flex h-12 w-fit rounded-xl border border-slate-200 bg-white p-1">
                  {(['today', 'yesterday'] as const).map((day) => (
                    <button
                      key={day}
                      onClick={() => setReportDay(day)}
                      className={`min-w-32 rounded-lg px-6 text-base font-semibold transition-colors ${
                        reportDay === day ? 'bg-violet-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {formatBusinessDate(day === 'today' ? today : yesterday)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4 shrink-0">
              {PAYMENT_OPTIONS.map((option) => (
                <Card key={option.method} className="border-slate-300">
                  <CardContent className="pt-6">
                    <div className="flex items-center gap-2">
                      <span className={`h-3 w-3 rounded-full ${option.dotClassName}`} />
                      <span className="font-semibold text-slate-600">{option.label}</span>
                    </div>
                    <div className="mt-1 text-3xl font-bold text-slate-900">
                      Rs{formatMoney(option.method === 'cash'
                        ? cashAfterExpenses
                        : paymentTotals[option.method])}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>

            {/* One slot per tile plus the button. minmax(0,1fr) rather than 1fr:
                a plain 1fr keeps an auto (min-content) floor, and money strings
                like "Rs44,300.00" have no break opportunity, so the tracks would
                force this row wider than a POS terminal's screen. The parent
                clips rather than scrolls, so the overflow is simply lost. */}
            <div
              className={`grid grid-cols-2 gap-3 mb-4 shrink-0 rounded-xl border border-slate-200 bg-white p-3 ${
                todayReturnTotal > 0
                  ? 'lg:grid-cols-[repeat(10,minmax(0,1fr))_auto]'
                  : 'lg:grid-cols-[repeat(9,minmax(0,1fr))_auto]'
              }`}
            >
              <div className="min-w-0 px-2">
                <div className="text-xs text-slate-500">Money Received</div>
                <div className="truncate text-base font-bold tabular-nums text-emerald-700 xl:text-lg">
                  Rs{formatMoney(moneyReceivedAfterExpenses)}
                </div>
              </div>
              <div className="min-w-0 border-l border-slate-200 px-2">
                <div className="text-xs text-slate-500">Product Sales</div>
                <div className="truncate text-base font-bold tabular-nums text-slate-900 xl:text-lg">
                  Rs{formatMoney(todayTotal)}
                </div>
                {todayReturnTotal > 0 && (
                  <div className="truncate text-xs text-slate-400">
                    Rs{formatMoney(todayGrossTotal)} before returns
                  </div>
                )}
              </div>
              {todayReturnTotal > 0 && (
                <div className="min-w-0 border-l border-slate-200 px-2">
                  <div className="text-xs text-slate-500">Returns</div>
                  <div className="truncate text-base font-bold tabular-nums text-orange-700 xl:text-lg">
                    − Rs{formatMoney(todayReturnTotal)}
                  </div>
                  <div className="truncate text-xs text-slate-400">{todayReturnCount} items returned</div>
                </div>
              )}
              <div className="min-w-0 border-l border-slate-200 px-2">
                <div className="text-xs text-slate-500">Credit Sales</div>
                <div className="truncate text-base font-bold tabular-nums text-amber-700 xl:text-lg">
                  Rs{formatMoney(paymentTotals.credit)}
                </div>
                <div className="truncate text-xs text-slate-400">not received today</div>
              </div>
              <div className="min-w-0 border-l border-slate-200 px-2">
                <div className="text-xs text-slate-500">Credit Collected</div>
                <div className="truncate text-base font-bold tabular-nums text-emerald-700 xl:text-lg">
                  + Rs{formatMoney(todayCreditCollectedTotal)}
                </div>
                <div className="truncate text-xs text-slate-400">
                  {todayCreditCollections.length} {todayCreditCollections.length === 1 ? 'entry' : 'entries'}
                </div>
              </div>
              <div className="min-w-0 border-l border-slate-200 px-2">
                <div className="text-xs text-slate-500">Damage</div>
                <div className="truncate text-base font-bold tabular-nums text-red-700 xl:text-lg">
                  − Rs{formatMoney(todayDamageTotal)}
                </div>
                <div className="truncate text-xs text-slate-400">
                  {todayDamages.reduce((sum, damage) => sum + Math.abs(Number(damage.quantity)), 0)} damaged items
                </div>
              </div>
              <div className="min-w-0 border-l border-slate-200 px-2">
                <div className="text-xs text-slate-500">Bottle Deductions</div>
                <div className="truncate text-base font-bold tabular-nums text-blue-700 xl:text-lg">
                  Rs{formatMoney(todayBottleCredit)}
                </div>
                <div className="truncate text-xs text-slate-400">
                  {summarizedBottles.reduce((sum, bottle) => sum + bottle.quantity, 0)} bottles
                </div>
              </div>
              <div className="min-w-0 border-l border-slate-200 px-2">
                <div className="text-xs text-slate-500">Discounts</div>
                <div className="truncate text-base font-bold tabular-nums text-violet-700 xl:text-lg">
                  − Rs{formatMoney(todayDiscountTotal)}
                </div>
                <div className="truncate text-xs text-slate-400">
                  {todayTransactions.filter((transaction) => Number(transaction.discount_amount) > 0).length} discounted bills
                </div>
              </div>
              <div className="min-w-0 border-l border-slate-200 px-2">
                <div className="text-xs text-slate-500">Other Income</div>
                <div className="truncate text-base font-bold tabular-nums text-emerald-700 xl:text-lg">
                  + Rs{formatMoney(todayOtherIncomeTotal)}
                </div>
                <div className="truncate text-xs text-slate-400">
                  {todayOtherIncomeEntries.length} {todayOtherIncomeEntries.length === 1 ? 'entry' : 'entries'}
                </div>
              </div>
              <div className="min-w-0 border-l border-slate-200 px-2">
                <div className="text-xs text-slate-500">Expenses</div>
                <div className="truncate text-base font-bold tabular-nums text-rose-700 xl:text-lg">
                  − Rs{formatMoney(todayExpenseTotal)}
                </div>
                <div className="truncate text-xs text-slate-400">
                  {todayExpenses.length} {todayExpenses.length === 1 ? 'entry' : 'entries'}
                </div>
              </div>
              <Button
                className="h-full min-h-12 shrink-0 bg-violet-600 hover:bg-violet-700"
                onClick={handleExportPDF}
                disabled={exporting || (todaySales.length === 0 && todayDamages.length === 0 && todayExpenses.length === 0 && todayOtherIncome.length === 0)}
              >
                <Download className="h-4 w-4 mr-2" />
                {exporting ? 'Generating...' : 'Export PDF'}
              </Button>
            </div>

            <Card className="flex-1 min-h-[18rem] flex flex-col">
              <CardHeader className="shrink-0">
                <CardTitle className="text-base">Day Activity Details — {new Date(reportDate).toLocaleDateString()}</CardTitle>
              </CardHeader>
              <CardContent className="flex-1 min-h-0 p-0">
                <ScrollArea className="h-full px-6 pb-6">
                  {loadingReport ? (
                    <div className="text-center text-slate-400 py-12">Loading...</div>
                  ) : todaySales.length === 0 && todayDamages.length === 0 && todayExpenses.length === 0 && todayOtherIncome.length === 0 ? (
                    <div className="text-center text-slate-400 py-12">
                      No completed activity for {formatBusinessDate(reportDate)}
                    </div>
                  ) : (
                    <div className="space-y-8">
                      {todaySales.length > 0 && <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Product</TableHead>
                            <TableHead>Category</TableHead>
                            <TableHead className="text-right">Qty</TableHead>
                            <TableHead className="text-right">Revenue</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {summarizedSales.map((sale) => (
                            <TableRow key={sale.id}>
                              <TableCell>{sale.products?.name || 'Unknown'}</TableCell>
                              <TableCell className="text-slate-500">{sale.products?.categories?.name || 'Uncategorized'}</TableCell>
                              <TableCell className="text-right">{sale.quantity}</TableCell>
                              <TableCell className="text-right font-medium">Rs{formatMoney(Number(sale.revenue))}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>}

                      {summarizedReturns.length > 0 && (
                        <div>
                          <div className="mb-2 flex items-center justify-between rounded-lg bg-orange-50 px-4 py-3">
                            <span className="font-semibold text-orange-900">Products Returned</span>
                            <span className="text-lg font-bold text-orange-800">− Rs{formatMoney(todayReturnTotal)}</span>
                          </div>
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Product</TableHead>
                                <TableHead>Category</TableHead>
                                <TableHead className="text-right">Qty</TableHead>
                                <TableHead className="text-right">Refunded</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {summarizedReturns.map((sale) => (
                                <TableRow key={sale.id}>
                                  <TableCell>{sale.products?.name || 'Unknown'}</TableCell>
                                  <TableCell className="text-slate-500">{sale.products?.categories?.name || 'Uncategorized'}</TableCell>
                                  <TableCell className="text-right text-orange-700">− {sale.quantity}</TableCell>
                                  <TableCell className="text-right font-medium text-orange-700">
                                    − Rs{formatMoney(Number(sale.revenue))}
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                          <div className="mt-2 flex items-center justify-between rounded-lg bg-slate-100 px-4 py-2 text-sm">
                            <span className="font-semibold text-slate-700">Net product sales after returns</span>
                            <span className="text-base font-bold text-slate-900">Rs{formatMoney(todayTotal)}</span>
                          </div>
                        </div>
                      )}

                      {todayDamages.length > 0 && (
                        <div>
                          <div className="mb-2 flex items-center justify-between rounded-lg bg-red-50 px-4 py-3">
                            <span className="font-semibold text-red-900">Products Damaged</span>
                            <span className="text-lg font-bold text-red-800">− Rs{formatMoney(todayDamageTotal)}</span>
                          </div>
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Product</TableHead>
                                <TableHead>Reason</TableHead>
                                <TableHead className="text-right">Qty</TableHead>
                                <TableHead className="text-right">Deduction</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {todayDamages.map((damage) => (
                                <TableRow key={damage.id}>
                                  <TableCell>{damage.products?.name || 'Unknown'}</TableCell>
                                  <TableCell className="text-slate-500">{damage.reason}</TableCell>
                                  <TableCell className="text-right text-red-700">{Math.abs(Number(damage.quantity))}</TableCell>
                                  <TableCell className="text-right font-medium text-red-700">
                                    − Rs{formatMoney(Math.abs(Number(damage.quantity)) * Number(damage.products?.price || 0))}
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                          <div className="mt-2 flex items-center justify-between rounded-lg bg-slate-100 px-4 py-2 text-sm">
                            <span className="font-semibold text-slate-700">Net product sales after returns and damage</span>
                            <span className="text-base font-bold text-slate-900">Rs{formatMoney(todayTotal - todayDamageTotal)}</span>
                          </div>
                        </div>
                      )}

                      {summarizedBottles.length > 0 && (
                        <div>
                          <div className="mb-2 flex items-center justify-between rounded-lg bg-blue-50 px-4 py-3">
                            <span className="font-semibold text-blue-900">Empty Bottles Collected</span>
                            <span className="text-lg font-bold text-blue-800">Deducted Rs{formatMoney(todayBottleCredit)}</span>
                          </div>
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Bottle</TableHead>
                                <TableHead>Unit</TableHead>
                                <TableHead className="text-right">Price</TableHead>
                                <TableHead className="text-right">Qty</TableHead>
                                <TableHead className="text-right">Deduction</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {summarizedBottles.map((bottle) => (
                                <TableRow key={bottle.id}>
                                  <TableCell>{bottle.type}</TableCell>
                                  <TableCell className="text-slate-500">{bottle.unit}</TableCell>
                                  <TableCell className="text-right">Rs{formatMoney(Number(bottle.unit_price))}</TableCell>
                                  <TableCell className="text-right">{bottle.quantity}</TableCell>
                                  <TableCell className="text-right font-medium text-blue-700">Rs{formatMoney(bottle.total_value)}</TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                      )}

                      {todayOtherIncome.length > 0 && (
                        <div>
                          <div className="mb-2 flex items-center justify-between rounded-lg bg-emerald-50 px-4 py-3">
                            <span className="font-semibold text-emerald-900">Other Income</span>
                            <span className="text-lg font-bold text-emerald-800">+ Rs{formatMoney(todayOtherIncomeTotal)}</span>
                          </div>
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Income</TableHead>
                                <TableHead>Time</TableHead>
                                <TableHead className="text-right">Amount</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {todayOtherIncome.map((income) => (
                                <TableRow key={income.id}>
                                  <TableCell>{income.label}</TableCell>
                                  <TableCell className="text-slate-500">
                                    {new Date(income.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                  </TableCell>
                                  <TableCell className="text-right font-medium text-emerald-700">
                                    + Rs{formatMoney(Number(income.amount))}
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                      )}

                      {todayExpenses.length > 0 && (
                        <div>
                          <div className="mb-2 flex items-center justify-between rounded-lg bg-rose-50 px-4 py-3">
                            <span className="font-semibold text-rose-900">Expenses</span>
                            <span className="text-lg font-bold text-rose-800">− Rs{formatMoney(todayExpenseTotal)}</span>
                          </div>
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Expense</TableHead>
                                <TableHead>Time</TableHead>
                                <TableHead className="text-right">Amount</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {todayExpenses.map((expense) => (
                                <TableRow key={expense.id}>
                                  <TableCell>{expense.label}</TableCell>
                                  <TableCell className="text-slate-500">
                                    {new Date(expense.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                  </TableCell>
                                  <TableCell className="text-right font-medium text-rose-700">
                                    − Rs{formatMoney(Number(expense.amount))}
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </div>
                      )}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
            </div>
          </TabsContent>
        </div>
      </Tabs>

      <Dialog open={selectingTx != null} onOpenChange={(open) => { if (!open) setSelectingId(null); }}>
        <DialogContent
          className={
            (selectingTx && Number(selectingTx.total) <= 0) || selectingTx?.is_credit_sale || (selectingTx?.credit_customers && creditApprovalMode === 'full')
              ? 'max-w-lg p-8'
              : 'max-w-4xl p-8'
          }
        >
          <DialogHeader>
            <DialogTitle className="text-2xl">
              {selectingTx && Number(selectingTx.total) < 0 && selectingTx.kind !== 'bottle_purchase'
                ? 'Approve Refund'
                : selectingTx?.kind === 'bottle_purchase'
                  ? 'Approve Bottle Payout'
                  : selectingTx && Number(selectingTx.total) === 0
                    ? 'Approve Even Bottle Exchange'
                  : selectingTx?.is_credit_sale || selectingTx?.credit_customers
                    ? 'Approve Credit Sale'
                    : 'Select Payment Method'}
            </DialogTitle>
          </DialogHeader>
          {selectingTx && (() => {
            const billTotal = Number(selectingTx.total);
            const splitCash = Math.round(parseFloat(splitCashInput) * 100) / 100;
            const splitValid = !isNaN(splitCash) && splitCash > 0 && splitCash < billTotal;
            const splitRemainder = splitValid ? Math.round((billTotal - splitCash) * 100) / 100 : 0;

            if (billTotal === 0) {
              return (
                <div className="space-y-5">
                  <div className="rounded-xl border-2 border-emerald-300 bg-emerald-50 p-5 text-center">
                    <div className="text-sm font-bold uppercase tracking-wide text-emerald-700">Even Exchange</div>
                    <div className="mt-2 text-4xl font-extrabold text-emerald-800">Rs0.00 Due</div>
                    <p className="mt-3 text-sm font-medium text-emerald-800">
                      Purchases Rs{formatMoney(Number(selectingTx.gross_total))} − returns Rs{formatMoney(Number(selectingTx.return_total || 0))}
                      {' '}− bottles Rs{formatMoney(Number(selectingTx.bottle_credit))}.
                    </p>
                  </div>
                  <Button
                    className="h-20 w-full bg-emerald-600 text-xl font-bold hover:bg-emerald-700"
                    disabled={confirmingId === selectingTx.id}
                    onClick={() => handleConfirm(selectingTx.id, [])}
                  >
                    {confirmingId === selectingTx.id ? 'Approving...' : 'Approve Exchange · No Payment'}
                  </Button>
                  <p className="text-center text-sm text-slate-500">
                    Approval records all stock movements without adding cash, card, or credit.
                  </p>
                </div>
              );
            }

            // A refund and a bottle payout both leave through exactly one
            // method and never touch credit, so they share this short path
            // rather than the split / credit machinery below. billTotal is
            // already negative for both.
            if (billTotal < 0) {
              const isPayout = selectingTx.kind === 'bottle_purchase';
              const tone = isPayout
                ? { box: 'border-blue-200 bg-blue-50', rule: 'border-blue-200 text-blue-900', amount: 'text-blue-700' }
                : { box: 'border-orange-200 bg-orange-50', rule: 'border-orange-200 text-orange-900', amount: 'text-orange-700' };

              return (
                <div className="space-y-5">
                  <div className={`rounded-lg border-2 px-4 py-3 ${tone.box}`}>
                    <div className="flex items-center justify-between">
                      <span className="text-lg font-semibold text-slate-700">
                        {isPayout ? 'Cash to Pay Out' : 'Refund Owed'}
                      </span>
                      <span className={`text-3xl font-bold ${tone.amount}`}>
                        Rs{formatMoney(Math.abs(billTotal))}
                      </span>
                    </div>
                    <div className={`mt-2 space-y-1 border-t pt-2 text-sm ${tone.rule}`}>
                      {isPayout
                        ? selectingTx.sale_transaction_bottles.map((bottle) => (
                            <div key={bottle.id} className="flex justify-between">
                              <span>{bottle.quantity} × {bottle.type} {bottle.unit}</span>
                              <span>Rs{formatMoney(bottle.quantity * Number(bottle.unit_price))}</span>
                            </div>
                          ))
                        : selectingTx.sale_transaction_items.map((item) => (
                            <div key={item.id} className="flex justify-between">
                              <span>{item.line_type === 'return' ? 'Return' : 'Buy'} · {item.quantity} × {item.products?.name ?? 'Product'}</span>
                              <span>{item.line_type === 'return' ? '− ' : ''}Rs{formatMoney(item.quantity * Number(item.unit_price))}</span>
                            </div>
                          ))}
                      {!isPayout && selectingTx.sale_transaction_bottles.map((bottle) => (
                        <div key={bottle.id} className="flex justify-between">
                          <span>Empty bottles · {bottle.quantity} × {bottle.type} {bottle.unit}</span>
                          <span>− Rs{formatMoney(bottle.quantity * Number(bottle.unit_price))}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-2 text-sm font-semibold text-slate-600">
                      {isPayout ? 'Paid out via' : 'Refund paid out via'}
                    </div>
                    <div className="grid grid-cols-3 gap-3">
                      {PAYMENT_OPTIONS.map((opt) => (
                        <Button
                          key={opt.method}
                          disabled={confirmingId === selectingTx.id}
                          className={`h-20 text-lg font-semibold text-white ${opt.className}`}
                          onClick={() => handleConfirm(selectingTx.id, [{ method: opt.method, amount: billTotal }])}
                        >
                          {opt.label}
                        </Button>
                      ))}
                    </div>
                  </div>

                  <p className="text-sm text-slate-500">
                    Approving deducts Rs{formatMoney(Math.abs(billTotal))} from today's takings and
                    from the selected method's total.
                    {isPayout && ' The empty bottles are added to the bottle stock.'}
                  </p>
                </div>
              );
            }

            if (selectingTx.is_credit_sale) {
              return (
                <div className="space-y-5">
                  <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-5 text-center">
                    <div className="text-sm font-bold uppercase tracking-wide text-amber-700">Credit Sale</div>
                    <div className="mt-2 text-4xl font-extrabold text-amber-900">
                      Rs{formatMoney(billTotal)}
                    </div>
                    <p className="mt-3 text-sm font-medium text-amber-800">
                      Approval completes this sale and records the full amount under Credit Sales for today.
                      No customer account is used.
                    </p>
                  </div>
                  <Button
                    className="h-20 w-full bg-amber-600 text-xl font-bold hover:bg-amber-700"
                    disabled={confirmingId === selectingTx.id}
                    onClick={() => handleApproveCreditSale(selectingTx.id)}
                  >
                    {confirmingId === selectingTx.id ? 'Approving...' : 'Approve Credit Sale'}
                  </Button>
                </div>
              );
            }

            if (selectingTx.credit_customers) {
              const currentBalance = Number(selectingTx.credit_customers.outstanding_balance);
              const creditLimit = selectingTx.credit_customers.credit_limit == null
                ? null
                : Number(selectingTx.credit_customers.credit_limit);
              const partialCreditAmount = Math.round(parseFloat(partialCreditInput) * 100) / 100;
              const partialValid = !isNaN(partialCreditAmount) && partialCreditAmount > 0 && partialCreditAmount < billTotal;
              const creditAmount = creditApprovalMode === 'full' ? billTotal : partialValid ? partialCreditAmount : 0;
              const remainderAmount = partialValid ? Math.round((billTotal - partialCreditAmount) * 100) / 100 : 0;
              const newBalance = currentBalance + creditAmount;
              const exceedsLimit = creditLimit != null && newBalance > creditLimit;

              if (creditApprovalMode === 'partial') {
                return (
                  <div className="grid grid-cols-1 gap-8 sm:grid-cols-2">
                    <div className="space-y-4">
                      <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                        <div>
                          <div className="text-xl font-bold text-slate-900">{selectingTx.credit_customers.name}</div>
                          <div className="text-sm text-slate-500">Current credit Rs{formatMoney(currentBalance)}</div>
                        </div>
                        <Button type="button" variant="ghost" size="sm" onClick={() => {
                          setCreditApprovalMode('full');
                          setPartialCreditInput('');
                        }}>
                          Full Credit
                        </Button>
                      </div>

                      <div className="flex items-end justify-between px-1">
                        <span className="text-sm font-semibold text-slate-500">BILL</span>
                        <span className="text-3xl font-bold text-slate-900">Rs{formatMoney(billTotal)}</span>
                      </div>

                      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-stretch gap-2">
                        <div className="rounded-xl border-2 border-amber-400 bg-amber-50 p-3 text-center ring-2 ring-amber-100">
                          <div className="text-xs font-bold uppercase tracking-wide text-amber-800">On Credit</div>
                          <div className="mt-2 text-2xl font-extrabold text-amber-700">
                            Rs{partialCreditInput ? formatMoney(Number(partialCreditInput)) : '0.00'}
                          </div>
                        </div>
                        <div className="flex items-center text-2xl font-bold text-slate-400">+</div>
                        <div className="rounded-xl border-2 border-emerald-200 bg-emerald-50 p-3 text-center">
                          <div className="text-xs font-bold uppercase tracking-wide text-emerald-800">Paid Now</div>
                          <div className="mt-2 text-2xl font-extrabold text-emerald-700">Rs{formatMoney(remainderAmount)}</div>
                        </div>
                      </div>

                      {partialCreditInput !== '' && !partialValid && (
                        <p className="text-sm font-semibold text-red-600">
                          Credit amount must be between Rs0.01 and Rs{formatMoney(billTotal - 0.01)}.
                        </p>
                      )}

                      <div className="flex items-center justify-between px-1 text-sm">
                        <span className="text-slate-500">Credit balance after sale</span>
                        <span className="font-bold text-slate-900">Rs{formatMoney(newBalance)}</span>
                      </div>

                      {exceedsLimit && (
                        <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
                          This amount exceeds the customer’s credit limit.
                        </div>
                      )}

                      <div>
                        <div className="mb-2 text-sm font-semibold text-slate-600">Paid now using</div>
                        <div className="grid grid-cols-3 gap-2">
                          {PAYMENT_OPTIONS.map((option) => (
                            <Button
                              key={option.method}
                              type="button"
                              variant={partialRemainderMethod === option.method ? 'default' : 'outline'}
                              className={`h-12 ${partialRemainderMethod === option.method ? option.className : ''}`}
                              onClick={() => setPartialRemainderMethod(option.method)}
                            >
                              {option.label}
                            </Button>
                          ))}
                        </div>
                      </div>

                      <Button
                        className="h-16 w-full bg-amber-600 text-lg font-semibold hover:bg-amber-700"
                        disabled={!partialValid || exceedsLimit || confirmingId === selectingTx.id}
                        onClick={() => handleConfirm(selectingTx.id, [
                          { method: 'credit', amount: partialCreditAmount },
                          { method: partialRemainderMethod, amount: remainderAmount },
                        ])}
                      >
                        {confirmingId === selectingTx.id
                          ? 'Approving...'
                          : `Approve · Rs${formatMoney(partialCreditAmount || 0)} Credit + Rs${formatMoney(remainderAmount)} ${partialRemainderMethod.toUpperCase()}`}
                      </Button>
                    </div>

                    <div className="flex flex-col gap-3">
                      <div className="px-3 py-2 text-center text-sm font-semibold text-slate-600">
                        Enter credit amount
                      </div>
                      <div className="grid grid-cols-3 gap-3">
                        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0'].map((key) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => appendPartialCreditDigit(key)}
                            className="h-[76px] rounded-xl bg-slate-100 text-3xl font-semibold text-slate-900 transition-all hover:bg-slate-200 active:scale-95 active:bg-slate-300"
                          >
                            {key}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setPartialCreditInput((previous) => previous.slice(0, -1))}
                          className="flex h-[76px] items-center justify-center rounded-xl bg-slate-100 text-slate-600 transition-all hover:bg-slate-200 active:scale-95 active:bg-slate-300"
                          aria-label="Backspace"
                        >
                          <Delete className="h-7 w-7" />
                        </button>
                      </div>
                      <Button type="button" variant="outline" className="h-14 text-lg font-semibold" onClick={() => setPartialCreditInput('')}>
                        Clear
                      </Button>
                    </div>
                  </div>
                );
              }

              return (
                <div className="space-y-5">
                  <div className="rounded-xl border-2 border-amber-200 bg-amber-50 p-5">
                    <div className="text-sm font-medium text-amber-800">Credit customer</div>
                    <div className="mt-1 text-2xl font-bold text-slate-900">{selectingTx.credit_customers.name}</div>
                  </div>

                  <div className="space-y-3 rounded-xl border border-slate-200 p-5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-600">Bill Total</span>
                      <span className="text-2xl font-bold text-slate-900">Rs{formatMoney(billTotal)}</span>
                    </div>
                    <div className="flex items-center justify-between border-t border-slate-200 pt-3">
                      <span className="font-medium text-slate-600">Current Balance</span>
                      <span className="text-xl font-bold text-slate-900">Rs{formatMoney(currentBalance)}</span>
                    </div>
                    <div className="flex items-center justify-between border-t border-slate-200 pt-3">
                      <span className="font-semibold text-amber-800">Balance After Approval</span>
                      <span className="text-3xl font-extrabold text-amber-700">Rs{formatMoney(newBalance)}</span>
                    </div>
                    {creditLimit != null && (
                      <div className="flex items-center justify-between text-sm text-slate-500">
                        <span>Credit Limit</span>
                        <span>Rs{formatMoney(creditLimit)}</span>
                      </div>
                    )}
                  </div>

                  {exceedsLimit && (
                    <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
                      This sale exceeds the customer’s credit limit.
                    </div>
                  )}

                  <Button
                    className="h-16 w-full bg-amber-600 text-lg font-semibold hover:bg-amber-700"
                    disabled={exceedsLimit || confirmingId === selectingTx.id}
                    onClick={() => handleConfirm(selectingTx.id, [{ method: 'credit', amount: billTotal }])}
                  >
                    <WalletCards className="mr-2 h-5 w-5" />
                    {confirmingId === selectingTx.id ? 'Approving...' : 'Approve Credit Sale'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-14 w-full border-amber-300 text-base font-semibold text-amber-800 hover:bg-amber-50"
                    onClick={() => setCreditApprovalMode('partial')}
                  >
                    Use Partial Credit + Cash/Card
                  </Button>
                </div>
              );
            }

            return (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-8">
                {/* Left: full-payment buttons + split summary */}
                <div className="space-y-5">
                  <div className="flex justify-between items-center rounded-lg bg-emerald-50 px-4 py-3">
                    <span className="text-lg font-semibold text-slate-700">Bill Total</span>
                    <span className="text-3xl font-bold text-emerald-700">Rs{formatMoney(billTotal)}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    {PAYMENT_OPTIONS.map((opt) => (
                      <Button
                        key={opt.method}
                        className={`h-20 text-lg font-semibold text-white ${opt.className}`}
                        onClick={() => handleConfirm(selectingTx.id, [{ method: opt.method, amount: billTotal }])}
                      >
                        {opt.label}
                      </Button>
                    ))}
                  </div>

                  <div className="border-t border-slate-200 pt-5 space-y-3">
                    <div className="text-base font-semibold text-slate-700">Split Payment (Cash + Card)</div>
                    <div className="rounded-lg bg-slate-100 px-4 py-4 text-right">
                      <span className="text-base font-medium text-slate-400 mr-1">Cash Rs</span>
                      <span className="text-4xl font-bold text-slate-900">{splitCashInput || '0'}</span>
                    </div>
                    {splitCashInput !== '' && !splitValid && (
                      <p className="text-sm text-red-600">
                        Cash portion must be between Rs0.01 and Rs{formatMoney(billTotal - 0.01)}
                      </p>
                    )}
                    {splitValid && (
                      <div className="rounded-lg bg-blue-50 border border-blue-200 px-3 py-2 text-center">
                        <span className="text-sm font-medium text-slate-600">Card portion </span>
                        <span className="text-lg font-bold text-blue-700">Rs{formatMoney(splitRemainder)}</span>
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-3">
                      {PAYMENT_OPTIONS.filter((opt) => opt.method !== 'cash').map((opt) => (
                        <Button
                          key={opt.method}
                          disabled={!splitValid}
                          className={`h-20 flex-col gap-0.5 text-lg font-semibold text-white ${opt.className}`}
                          onClick={() =>
                            handleConfirm(selectingTx.id, [
                              { method: 'cash', amount: splitCash },
                              { method: opt.method, amount: splitRemainder },
                            ])
                          }
                        >
                          <span>{opt.label}</span>
                          {splitValid && <span className="text-sm font-normal">Rs{formatMoney(splitRemainder)}</span>}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Right: numberpad for the split cash portion */}
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-3 gap-3">
                    {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0'].map((k) => (
                      <button
                        key={k}
                        onClick={() => appendSplitDigit(k)}
                        className="h-[72px] rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 active:scale-95 text-slate-900 text-3xl font-semibold transition-all"
                      >
                        {k}
                      </button>
                    ))}
                    <button
                      onClick={() => setSplitCashInput((prev) => prev.slice(0, -1))}
                      className="h-[72px] rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 active:scale-95 text-slate-600 flex items-center justify-center transition-all"
                      aria-label="Backspace"
                    >
                      <Delete className="h-7 w-7" />
                    </button>
                  </div>
                  <Button variant="outline" className="h-14 text-lg font-semibold" onClick={() => setSplitCashInput('')}>
                    Clear
                  </Button>
                </div>
              </div>
            );
          })()}
          {selectingTx && (
            <div className="mt-6 border-t border-slate-200 pt-4">
              <Button
                type="button"
                variant="outline"
                className="h-12 w-full border-red-300 text-base font-bold text-red-700 hover:bg-red-50 hover:text-red-800"
                disabled={confirmingId === selectingTx.id || cancellingId === selectingTx.id}
                onClick={() => setCancelTarget(selectingTx)}
              >
                Cancel This Bill and Restore Stock
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {historyCustomer && <CreditCustomerHistory
        key={historyCustomer.id}
        customer={creditCustomers.find(customer => customer.id === historyCustomer.id) ?? historyCustomer}
        onClose={() => setHistoryCustomer(null)}
        onSaved={() => void fetchCreditAccounts()}
      />}
      <Dialog open={cancelTarget != null} onOpenChange={(open) => { if (!open && !cancellingId) setCancelTarget(null); }}>
        <DialogContent className="max-w-md p-8">
          <DialogHeader>
            <DialogTitle className="text-2xl text-red-700">Cancel Pending Bill?</DialogTitle>
          </DialogHeader>
          <div className="space-y-5">
            <div className="rounded-xl border-2 border-red-200 bg-red-50 p-4 text-red-900">
              <div className="font-bold">This reverses the entire bill.</div>
              <p className="mt-1 text-sm">
                Purchased products return to stock. Returned products are removed from stock.
                No payment, refund, credit, bottle stock, or daily sales entry will be recorded.
              </p>
            </div>
            {cancelTarget && (
              <div className="flex items-center justify-between rounded-lg bg-slate-100 px-4 py-3">
                <span className="font-semibold text-slate-700">Net bill amount</span>
                <span className="text-xl font-bold text-slate-900">Rs{formatMoney(Math.abs(Number(cancelTarget.total)))}</span>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Button type="button" variant="outline" className="h-12" disabled={cancellingId != null} onClick={() => setCancelTarget(null)}>
                Keep Bill
              </Button>
              <Button type="button" className="h-12 bg-red-600 font-bold hover:bg-red-700" disabled={cancellingId != null} onClick={handleCancelPendingSale}>
                {cancellingId ? 'Cancelling...' : 'Cancel Bill'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={createCustomerOpen} onOpenChange={setCreateCustomerOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add Credit Customer</DialogTitle>
          </DialogHeader>
          <form className="space-y-4" onSubmit={handleCreateCustomer}>
            <div className="space-y-2">
              <Label htmlFor="customer-name">Customer name</Label>
              <Input
                id="customer-name"
                value={customerName}
                onChange={(event) => setCustomerName(event.target.value)}
                placeholder="Full name or business name"
                autoFocus
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="customer-phone">Phone number</Label>
              <Input
                id="customer-phone"
                value={customerPhone}
                onChange={(event) => setCustomerPhone(event.target.value)}
                placeholder="Optional"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="customer-limit">Credit limit (Rs)</Label>
              <Input
                id="customer-limit"
                type="number"
                min="0"
                step="0.01"
                value={customerLimit}
                onChange={(event) => setCustomerLimit(event.target.value)}
                placeholder="Leave blank for no limit"
              />
            </div>
            <Button type="submit" className="w-full bg-amber-600 hover:bg-amber-700" disabled={savingCustomer || !customerName.trim()}>
              {savingCustomer ? 'Saving...' : 'Add Customer'}
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={paymentCustomer != null} onOpenChange={(open) => { if (!open) setPaymentCustomer(null); }}>
        <DialogContent className="max-w-4xl p-8">
          <DialogHeader>
            <DialogTitle className="text-2xl">Record Credit Payment</DialogTitle>
          </DialogHeader>
          {paymentCustomer && (() => {
            const outstanding = Number(paymentCustomer.outstanding_balance);
            const cashPart = Number(splitCashAmount) || 0;
            const cardPart = Number(splitCardAmount) || 0;
            const paymentTotal = combinedPayment ? cashPart + cardPart : Number(paymentAmount) || 0;
            const invalidPayment =
              paymentTotal <= 0 ||
              paymentTotal > outstanding ||
              (combinedPayment && (cashPart <= 0 || cardPart <= 0));

            const fillRemaining = () => {
              if (!combinedPayment) {
                setPaymentAmount(outstanding.toFixed(2));
              } else if (activeSplitField === 'cash') {
                setSplitCashAmount(Math.max(0, outstanding - cardPart).toFixed(2));
              } else {
                setSplitCardAmount(Math.max(0, outstanding - cashPart).toFixed(2));
              }
            };

            const backspacePayment = () => {
              if (!combinedPayment) {
                setPaymentAmount((previous) => previous.slice(0, -1));
              } else if (activeSplitField === 'cash') {
                setSplitCashAmount((previous) => previous.slice(0, -1));
              } else {
                setSplitCardAmount((previous) => previous.slice(0, -1));
              }
            };

            const clearPayment = () => {
              if (!combinedPayment) {
                setPaymentAmount('');
              } else if (activeSplitField === 'cash') {
                setSplitCashAmount('');
              } else {
                setSplitCardAmount('');
              }
            };

            return (
              <form className="grid grid-cols-1 gap-8 sm:grid-cols-2" onSubmit={handleRecordPayment}>
                <div className="space-y-4">
                  <div className="rounded-xl bg-amber-50 px-5 py-4">
                    <div className="text-xl font-bold text-slate-900">{paymentCustomer.name}</div>
                    <div className="mt-1 text-base text-amber-800">
                      Outstanding: <span className="font-bold">Rs{formatMoney(outstanding)}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-100 p-1">
                    <Button
                      type="button"
                      variant={!combinedPayment ? 'default' : 'ghost'}
                      className={`h-12 ${!combinedPayment ? 'bg-emerald-600 hover:bg-emerald-700' : ''}`}
                      onClick={() => {
                        setCombinedPayment(false);
                        setSplitCashAmount('');
                        setSplitCardAmount('');
                        setCollectionMethod('cash');
                      }}
                    >
                      Single Method
                    </Button>
                    <Button
                      type="button"
                      variant={combinedPayment ? 'default' : 'ghost'}
                      className={`h-12 ${combinedPayment ? 'bg-blue-600 hover:bg-blue-700' : ''}`}
                      onClick={() => {
                        setCombinedPayment(true);
                        setPaymentAmount('');
                        setCollectionMethod('seylan');
                        setActiveSplitField('cash');
                      }}
                    >
                      Cash + Card
                    </Button>
                  </div>

                  {combinedPayment ? (
                    <div className="space-y-3">
                      <div className="grid grid-cols-2 gap-3">
                        <button
                          type="button"
                          onClick={() => setActiveSplitField('cash')}
                          className={`rounded-xl border-2 p-3 text-right ${
                            activeSplitField === 'cash' ? 'border-emerald-500 bg-emerald-50 ring-2 ring-emerald-100' : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="text-left text-sm font-semibold text-slate-600">Cash</div>
                          <div className="mt-2 text-2xl font-bold text-slate-900">Rs{splitCashAmount ? formatMoney(Number(splitCashAmount)) : '0.00'}</div>
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveSplitField('card')}
                          className={`rounded-xl border-2 p-3 text-right ${
                            activeSplitField === 'card' ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-100' : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="text-left text-sm font-semibold text-slate-600">Card</div>
                          <div className="mt-2 text-2xl font-bold text-slate-900">Rs{splitCardAmount ? formatMoney(Number(splitCardAmount)) : '0.00'}</div>
                        </button>
                      </div>
                      <div className="flex items-center justify-between rounded-lg bg-slate-900 px-4 py-3 text-white">
                        <span className="font-medium">Combined Total</span>
                        <span className="text-2xl font-bold">Rs{formatMoney(paymentTotal)}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="flex h-24 items-center justify-end gap-2 rounded-xl border-2 border-emerald-200 bg-emerald-50 px-5">
                      <span className="text-xl font-semibold text-emerald-700">Rs</span>
                      <span className={`text-4xl font-bold ${paymentAmount ? 'text-slate-900' : 'text-slate-400'}`}>
                        {paymentAmount ? formatMoney(Number(paymentAmount)) : '0.00'}
                      </span>
                    </div>
                  )}

                  {paymentTotal > outstanding && (
                    <p className="text-sm font-medium text-red-600">Total cannot exceed the outstanding balance.</p>
                  )}

                  <Button type="button" variant="outline" className="h-12 w-full font-semibold" onClick={fillRemaining}>
                    Fill Remaining Balance · Rs{formatMoney(Math.max(0, outstanding - (combinedPayment ? (activeSplitField === 'cash' ? cardPart : cashPart) : 0)))}
                  </Button>

                  <div className="space-y-2">
                    <Label>{combinedPayment ? 'Card bank' : 'Received through'}</Label>
                    <div className={`grid gap-2 ${combinedPayment ? 'grid-cols-2' : 'grid-cols-3'}`}>
                      {!combinedPayment && (
                        <Button type="button" variant={collectionMethod === 'cash' ? 'default' : 'outline'} className="h-12" onClick={() => setCollectionMethod('cash')}>
                          Cash
                        </Button>
                      )}
                      <Button type="button" variant={collectionMethod === 'seylan' ? 'default' : 'outline'} className="h-12" onClick={() => setCollectionMethod('seylan')}>
                        Seylan
                      </Button>
                      <Button type="button" variant={collectionMethod === 'dfcc' ? 'default' : 'outline'} className="h-12" onClick={() => setCollectionMethod('dfcc')}>
                        DFCC
                      </Button>
                    </div>
                  </div>

                  <Button
                    type="submit"
                    className="h-16 w-full bg-emerald-600 text-lg font-semibold hover:bg-emerald-700"
                    disabled={savingPayment || invalidPayment}
                  >
                    {savingPayment ? 'Recording...' : `Record Rs${formatMoney(paymentTotal)} Payment`}
                  </Button>
                </div>

                <div className="flex flex-col gap-3">
                  <div className="rounded-lg bg-blue-50 px-3 py-2 text-center text-sm font-medium text-blue-800">
                    {combinedPayment ? `Entering ${activeSplitField === 'cash' ? 'cash' : 'card'} amount` : 'Enter payment amount'}
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0'].map((key) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => appendPaymentDigit(key)}
                        className="h-[76px] rounded-xl bg-slate-100 text-3xl font-semibold text-slate-900 transition-all hover:bg-slate-200 active:scale-95 active:bg-slate-300"
                      >
                        {key}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={backspacePayment}
                      className="flex h-[76px] items-center justify-center rounded-xl bg-slate-100 text-slate-600 transition-all hover:bg-slate-200 active:scale-95 active:bg-slate-300"
                      aria-label="Backspace"
                    >
                      <Delete className="h-7 w-7" />
                    </button>
                  </div>
                  <Button type="button" variant="outline" className="h-14 text-lg font-semibold" onClick={clearPayment}>
                    Clear Current Amount
                  </Button>
                </div>
              </form>
            );
          })()}
        </DialogContent>
      </Dialog>

      <Dialog open={closeDayOpen} onOpenChange={(open) => { if (!closingDay) setCloseDayOpen(open); }}>
        <DialogContent className="max-w-md p-8">
          <DialogHeader>
            <DialogTitle className="text-xl">Close Sales</DialogTitle>
          </DialogHeader>
          <div className="space-y-5">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="text-sm text-slate-500">You are closing sales for</div>
              <div className="text-2xl font-bold text-slate-900">{new Date(reportDate).toLocaleDateString()}</div>
            </div>

            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              {pendingToRoll.length > 0 ? (
                <>
                  <span className="font-semibold">{pendingToRoll.length} pending sale{pendingToRoll.length === 1 ? '' : 's'}</span>{' '}
                  still awaiting confirmation will be moved to{' '}
                  <span className="font-semibold">{new Date(nextReportDate).toLocaleDateString()}</span> and counted as
                  that day's sales.
                </>
              ) : (
                <>There are no pending sales to roll over. Closing will lock this business date.</>
              )}
            </div>

            <p className="text-sm text-slate-500">
              Completed sales already counted remain on this date. Any later or delayed-sync transaction will
              automatically move to {formatBusinessDate(nextReportDate)}. This cannot be undone.
            </p>

            <div className="flex gap-3">
              <Button
                type="button"
                variant="outline"
                className="h-12 flex-1"
                onClick={() => setCloseDayOpen(false)}
                disabled={closingDay}
              >
                Cancel
              </Button>
              <Button
                type="button"
                className="h-12 flex-1 bg-rose-600 hover:bg-rose-700"
                onClick={handleCloseSalesDay}
                disabled={closingDay}
              >
                {closingDay ? 'Closing…' : 'Confirm Close'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={pinPromptTab != null} onOpenChange={(open) => { if (!open) { setPinPromptTab(null); setPinInput(''); setPinError(false); } }}>
        <DialogContent className="max-w-xs p-8">
          <DialogHeader>
            <DialogTitle className="flex items-center justify-center gap-2 text-xl">
              <Lock className="h-5 w-5 text-slate-600" />
              Enter PIN
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-6">
            <p className="text-center text-sm text-slate-500">
              This section is locked. Enter the PIN set by the admin.
            </p>

            <div className="flex justify-center gap-3">
              {Array.from({ length: 4 }).map((_, index) => (
                <span
                  key={index}
                  className={`h-4 w-4 rounded-full border-2 transition-colors ${
                    pinInput.length > index ? 'border-slate-900 bg-slate-900' : 'border-slate-300'
                  } ${pinError ? 'border-red-400' : ''}`}
                />
              ))}
            </div>

            {pinError && (
              <p className="text-center text-sm font-semibold text-red-600">Incorrect PIN. Try again.</p>
            )}

            <div className="grid grid-cols-3 gap-3">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => { setPinError(false); setPinInput((prev) => (prev.length < 8 ? prev + key : prev)); }}
                  className="h-16 rounded-xl bg-slate-100 text-2xl font-semibold text-slate-900 transition-all hover:bg-slate-200 active:scale-95 active:bg-slate-300"
                >
                  {key}
                </button>
              ))}
              <button
                type="button"
                onClick={() => { setPinError(false); setPinInput(''); }}
                className="h-16 rounded-xl bg-slate-100 text-sm font-semibold text-slate-600 transition-all hover:bg-slate-200 active:scale-95 active:bg-slate-300"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => { setPinError(false); setPinInput((prev) => (prev.length < 8 ? prev + '0' : prev)); }}
                className="h-16 rounded-xl bg-slate-100 text-2xl font-semibold text-slate-900 transition-all hover:bg-slate-200 active:scale-95 active:bg-slate-300"
              >
                0
              </button>
              <button
                type="button"
                onClick={() => { setPinError(false); setPinInput((prev) => prev.slice(0, -1)); }}
                className="flex h-16 items-center justify-center rounded-xl bg-slate-100 text-slate-600 transition-all hover:bg-slate-200 active:scale-95 active:bg-slate-300"
                aria-label="Backspace"
              >
                <Delete className="h-6 w-6" />
              </button>
            </div>

            <Button
              className="h-14 w-full bg-slate-900 text-lg font-semibold hover:bg-slate-800"
              disabled={pinInput.length < 4 || verifyingPin}
              onClick={handleVerifyPin}
            >
              {verifyingPin ? 'Checking…' : 'Unlock'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
