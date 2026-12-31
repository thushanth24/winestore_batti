import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import '@/types/supabase_rpc';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import type { RegisterDrawerActions, RegisterDrawerPanel } from '@/components/pos/CashierSessionGate';
import { editNumberDraft, isNumberDraft, RegisterKeypad, type RegisterNumberField } from '@/components/pos/RegisterKeypad';
import { CoinageDialog } from '@/components/pos/CoinageDialog';
import { AppUpdateButton } from '@/components/AppUpdateButton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import {
  Banknote, Box, CheckCircle2, CloudOff, Coins, CreditCard, Hash, Landmark, Layers3,
  LogOut, Minus, Plus, Printer, Recycle, RefreshCw, Scale, Split,
  ShoppingBag, Trash2, UserRound, Wallet, X,
} from 'lucide-react';
import {
  POS_QUEUE_CHANGED_EVENT,
  POS_HELD_COMMAND_APPLIED_EVENT,
  createOfflineOperation,
  submitPOSOperation,
  getPOSCache,
  getPOSQueueStatus,
  applyQueuedPOSStockMovements,
  setPOSCache,
  syncPOSOperations,
  type OfflineOperationKind,
  type OfflinePOSBottle,
  type OfflinePOSItem,
  type OfflinePOSPayment,
} from '@/lib/offlinePos';
import { formatRegisterMoney, printRegisterReceipt, registerReceiptSettlement, RegisterBillTable, RegisterReceiptPrint, type RegisterLine, type RegisterReceipt } from '@/components/pos/RegisterBill';
import { WINESTORE_RELEASE } from '@/lib/appRelease';
import { isUntrackedPackaging } from '@/lib/packaging';
import { applyPOSStockMovement } from '@/lib/posStock';
import { posCardTerminals, posCardTerminalLabels, type POSCardTerminal } from '@/lib/posCardTerminals';
import { drawerDate } from '@/lib/cashierDrawerDate';
import { displayName } from '@/lib/displayName';
import { addDiagnosticBreadcrumb, recordDiagnosticError } from '@/lib/deviceMonitoring';
import { getDeviceId } from '@/lib/deviceMonitoring';
import { drawerNeedsClosing, getCachedCashierSession } from '@/hooks/useCashierSession';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { fetchRegisterHistoryInvoice, invoiceCanBeRefunded, selectRegisterHistoryInvoice, type InvoiceHistoryRequest, type InvoiceSummary } from '@/lib/registerInvoiceHistory';

const registerDateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

function RegisterClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <time dateTime={now.toISOString()} className="whitespace-nowrap text-xs font-semibold tabular-nums text-white">
      {registerDateTime.format(now)}
    </time>
  );
}

interface Product {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  is_active?: boolean;
  price: number;
  pos_bottle_unit_price?: number;
  bagPriceOverride?: number;
  packagingPriceOverride?: number;
  current_stock: number;
}

function preservePackagingPrice(product: Product, previous: Product): Product {
  const enteredPrice = previous.packagingPriceOverride ?? previous.bagPriceOverride;
  return enteredPrice === undefined ? product : { ...product, price: enteredPrice, packagingPriceOverride: enteredPrice };
}

interface BottlePrice {
  type: string;
  unit: string;
  price: number;
  item_ref?: string | null;
  display_name?: string | null;
  no_bill_ref?: string | null;
  no_bill_price?: number | null;
}

const bottleName = (bottle: BottlePrice) => bottle.display_name ?? `${bottle.type} ${bottle.unit}`;
const numericItemRef = (value: string) => /^\d+$/.test(value) ? value.replace(/^0+(?=\d)/, '') : null;

interface CartLine {
  product: Product;
  quantity: number;
}

interface ReturnLine extends CartLine {
  sourceSaleItemId?: string;
  remainingQuantity?: number;
}

interface RefundLine extends ReturnLine {
  sourceSaleItemId: string;
  remainingQuantity: number;
}

const returnLineKey = (line: ReturnLine) => line.sourceSaleItemId ?? line.product.id;

interface InvoiceRefundItem {
  source_sale_item_id: string;
  product_id: string;
  name: string;
  sku: string;
  barcode: string | null;
  current_stock: number;
  remaining_quantity: number;
  unit_price: number;
}

const invoiceLabel = (invoice: InvoiceSummary) => invoice.bill_reference ?? invoice.id.slice(0, 8);

function refundProducts(items: InvoiceRefundItem[]) {
  return items.map((item): RefundLine => ({
    sourceSaleItemId: item.source_sale_item_id,
    remainingQuantity: item.remaining_quantity,
    quantity: 1,
    product: { id: item.product_id, name: item.name, sku: item.sku, barcode: item.barcode,
      current_stock: item.current_stock, price: Number(item.unit_price) },
  }));
}

async function fetchRefundInvoice(invoiceId: string, signal?: AbortSignal) {
  const request = supabase.rpc('pos_get_refund_invoice', { p_invoice_id: invoiceId });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw error;
  return refundProducts((data ?? []) as InvoiceRefundItem[]);
}

type DiscountMode = 'amount' | 'percentage';

interface ParkedBill {
  id: string;
  savedAt: string;
  cart: CartLine[];
  returnCart: ReturnLine[];
  refundMode?: boolean;
  refundInvoice?: InvoiceSummary | null;
  bottleQuantities: Record<string, number>;
  bottlePriceOverrides?: Record<string, number>;
  bottleNoBill?: boolean;
  discount: string;
  discountPercentage?: string;
  creditCustomerId: string;
  saleType: 'cash' | 'credit';
  paymentMethod: Exclude<CheckoutMethod, 'credit'> | POSCardTerminal;
  creditRemainderMethod?: 'cash' | 'seylan' | 'dfcc';
  creditMode?: 'full' | 'partial';
}

interface CreditCustomerOption { id: string; name: string; outstanding_balance: number; credit_limit: number | null }

const MAX_BOTTLE_UNIT_PRICE = 99_999_999.99;
const MAX_CASH_TENDER = 9_999_999_999.99;
type CheckoutMethod = 'cash' | 'card' | 'split' | 'credit' | 'bank_transfer';
const splitMethods = [
  { method: 'cash', label: 'Cash' },
  ...posCardTerminals,
  { method: 'bank_transfer', label: 'Bank Transfer' },
] as const;
type SplitMethod = (typeof splitMethods)[number]['method'];
const emptySplitAmounts: Record<SplitMethod, string> = { cash: '', dfcc: '', seylan: '', bank_transfer: '' };

function discountInCents(totalCents: number, mode: DiscountMode, value: string) {
  const entered = Math.max(0, Number(value) || 0);
  if (mode === 'amount') return Math.round(entered * 100);
  const percentageHundredths = Math.round(entered * 100);
  return Math.round(Math.max(0, totalCents) * percentageHundredths / 10_000);
}

const paymentTileClassName = 'register-choice register-payment h-11 gap-2 rounded-xl border px-3 font-bold text-slate-950 hover:text-slate-950 focus-visible:ring-white lg:h-auto lg:min-h-11';
const paymentTiles = {
  cash: { icon: Banknote, label: 'Cash' },
  split: { icon: Split, label: 'Split' },
  bank_transfer: { icon: Landmark, label: 'Bank Transfer' },
  credit: { icon: Wallet, label: 'Credit' },
};

export default function POSPage({ cashDrawerAction, needsClosing = false, drawerPanel }: {
  cashDrawerAction?: RegisterDrawerActions;
  needsClosing?: boolean;
  drawerPanel?: RegisterDrawerPanel | null;
}) {
  const { profile, signOut } = useAuth();
  const { toast } = useToast();

  const [products, setProducts] = useState<Product[]>([]);
  const [bottlePrices, setBottlePrices] = useState<BottlePrice[]>([]);
  const [bottlePricesLoading, setBottlePricesLoading] = useState(false);
  const [bottlePricesRefreshFailed, setBottlePricesRefreshFailed] = useState(false);
  const [bottleQuantities, setBottleQuantities] = useState<Record<string, number>>({});
  const [bottlePriceOverrides, setBottlePriceOverrides] = useState<Record<string, number>>({});
  const [bottleNoBill, setBottleNoBill] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [scanMessage, setScanMessage] = useState('');
  const [selectedBillLine, setSelectedBillLine] = useState<string | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [returnCart, setReturnCart] = useState<ReturnLine[]>([]);
  const [refundInvoice, setRefundInvoice] = useState<InvoiceSummary | null>(null);
  const [viewedInvoice, setViewedInvoice] = useState<InvoiceSummary | null>(null);
  const [historyRequest, setHistoryRequest] = useState<InvoiceHistoryRequest | null>(null);
  const [historyDate, setHistoryDate] = useState<string | null>(null);
  const [invoiceSearchText, setInvoiceSearchText] = useState('');
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [damageCart, setDamageCart] = useState<CartLine[]>([]);
  const [productPayoutOpen, setProductPayoutOpen] = useState(false);
  const [productPayoutReason, setProductPayoutReason] = useState<'gift' | 'damage' | ''>('');
  const productPayoutRequest = useRef<{ fingerprint: string; id: string } | null>(null);
  const submittingProductPayout = useRef(false);
  const [entryMode, setEntryMode] = useState<'sale' | 'damage' | 'return'>('sale');
  const [lastReceipt, setLastReceipt] = useState<RegisterReceipt | null>(null);
  const [printingReceipt, setPrintingReceipt] = useState(false);
  const [completedBillId, setCompletedBillId] = useState<string | null>(null);
  const completedBill = lastReceipt?.id === completedBillId ? lastReceipt : null;
  const [loading, setLoading] = useState(true);
  const [catalogRefreshFailed, setCatalogRefreshFailed] = useState(false);
  const [charging, setCharging] = useState(false);
  const [saleType, setSaleType] = useState<'cash' | 'credit'>('cash');
  const [paymentMethod, setPaymentMethod] = useState<Exclude<CheckoutMethod, 'credit'>>('cash');
  const [creditCustomers, setCreditCustomers] = useState<CreditCustomerOption[]>([]);
  const [creditCustomerId, setCreditCustomerId] = useState('');
  const [creditMode, setCreditMode] = useState<'full' | 'partial'>('full');
  const [creditPortion, setCreditPortion] = useState('');
  const [creditRemainderMethod, setCreditRemainderMethod] = useState<'cash' | 'seylan' | 'dfcc'>('cash');
  const [registerPanel, setRegisterPanel] = useState<'payment' | 'discount' | 'bottles' | null>(null);
  const [entryDraft, setEntryDraft] = useState('');
  const [quantityLine, setQuantityLine] = useState<RegisterLine | null>(null);
  const [quantityDraft, setQuantityDraft] = useState('');
  const [appliedCash, setAppliedCash] = useState<string | null>(null);
  const [bottlePadTarget, setBottlePadTarget] = useState<{ bottle: BottlePrice; field: 'quantity' | 'price' } | null>(null);
  const [splitAmounts, setSplitAmounts] = useState(emptySplitAmounts);
  const [splitField, setSplitField] = useState<SplitMethod>('cash');
  const [selectedCardTerminal, setSelectedCardTerminal] = useState<POSCardTerminal | null>(null);
  const [discount, setDiscount] = useState<{ mode: DiscountMode; value: string }>({ mode: 'amount', value: '' });
  const [discountEntryMode, setDiscountEntryMode] = useState<DiscountMode>('amount');
  const registerEntryOpen = registerPanel !== null || !!drawerPanel;
  const creditPaymentPanel = drawerPanel?.action === 'credit_payment' ? drawerPanel : null;
  const creditPaymentField = creditPaymentPanel?.field;
  const inlineDrawerPanel = creditPaymentPanel ? null : drawerPanel;
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [queuedCount, setQueuedCount] = useState(0);
  const [heldCount, setHeldCount] = useState(0);
  const [syncingQueue, setSyncingQueue] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [parkedBills, setParkedBills] = useState<ParkedBill[]>([]);
  const [parkedOpen, setParkedOpen] = useState(false);
  const [shortcutDialog, setShortcutDialog] = useState<'plu' | 'invoices' | 'customer' | null>(null);
  const [lookupTerm, setLookupTerm] = useState('');
  const [changingParkedBill, setChangingParkedBill] = useState(false);
  const parkedKey = profile?.id ? `winestore-pos:parked-bills:${profile.id}` : null;
  const cashierId = profile?.id;
  const invoiceSearchTerm = invoiceSearchText.trim().toUpperCase();
  const invoiceSearchPending = invoiceSearchTerm !== invoiceSearch;

  useEffect(() => {
    if (shortcutDialog !== 'invoices' || !invoiceSearchPending) return;
    const timer = window.setTimeout(() => setInvoiceSearch(invoiceSearchTerm), 250);
    return () => window.clearTimeout(timer);
  }, [shortcutDialog, invoiceSearchPending, invoiceSearchTerm]);

  const invoices = useQuery({
    queryKey: ['register-refund-invoices', cashierId, invoiceSearch],
    enabled: shortcutDialog === 'invoices' && !viewedInvoice && !invoiceSearchPending && isOnline && Boolean(cashierId),
    queryFn: async ({ signal }) => {
      if (!cashierId || (invoiceSearch && !/^[A-Z0-9-]+$/.test(invoiceSearch))) return [];
      const query = supabase.from('sale_transactions')
        .select('id,bill_reference,sale_date,total,status,kind,correction_state')
        .eq('cashier_id', cashierId).in('kind', ['sale', 'return', 'exchange', 'bottle_purchase']);
      if (invoiceSearch) query.ilike('bill_reference', `%${invoiceSearch}%`);
      const { data, error } = await query.order('created_at', { ascending: false }).order('id')
        .limit(30).abortSignal(signal);
      if (error) throw error;
      return (data ?? []) as InvoiceSummary[];
    },
    retry: false,
  });

  const historyOpen = historyRequest !== null;
  const today = drawerDate();
  const historyDay = historyDate ?? today;
  const historyDirection = historyRequest && 'direction' in historyRequest ? historyRequest.direction : null;
  const historyAnchor = historyRequest && 'from' in historyRequest ? historyRequest.from : null;
  const requestedReference = historyRequest && 'reference' in historyRequest ? historyRequest.reference : null;
  const history = useQuery({
    queryKey: ['register-invoice-history', cashierId, historyDay, historyDirection, historyAnchor?.receipt.id, historyAnchor?.receipt.date, requestedReference],
    enabled: historyOpen && isOnline && !!cashierId,
    queryFn: ({ signal }) => fetchRegisterHistoryInvoice(cashierId!, historyDay, displayName(profile?.full_name, 'Cashier'), historyRequest!, signal),
    retry: false,
  });
  const historyInvoice = useMemo(
    () => selectRegisterHistoryInvoice(historyDay, historyRequest, history.data, lastReceipt),
    [historyDay, historyRequest, history.data, lastReceipt],
  );
  const receiptToPrint = historyOpen ? historyInvoice?.receipt : lastReceipt;
  const historyAtEnd = isOnline && history.isSuccess && history.data === null && historyInvoice === historyAnchor
    ? historyDirection : null;
  const canNavigateHistory = historyOpen && !!historyInvoice && isOnline && !history.isFetching;
  const moveHistory = useCallback((direction: 'older' | 'newer') => {
    if (!canNavigateHistory || !historyInvoice || historyAtEnd === direction) return;
    setHistoryRequest({ direction, from: historyInvoice });
  }, [canNavigateHistory, historyInvoice, historyAtEnd]);

  const refundItems = useQuery({
    queryKey: ['register-refund-items', cashierId, viewedInvoice?.id],
    enabled: shortcutDialog === 'invoices' && isOnline && !!viewedInvoice,
    queryFn: ({ signal }) => fetchRefundInvoice(viewedInvoice!.id, signal),
    retry: false,
  });

  useEffect(() => {
    const refreshParked = () => {
      try {
        const bills: unknown = JSON.parse(parkedKey ? localStorage.getItem(parkedKey) ?? '[]' : '[]');
        setParkedBills(Array.isArray(bills) ? bills : []);
      } catch {
        setParkedBills([]);
      }
    };
    refreshParked();
    window.addEventListener('storage', refreshParked);
    return () => window.removeEventListener('storage', refreshParked);
  }, [parkedKey]);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const bottlePricesRequest = useRef(false);
  // Set when a scan/entry completes (Enter). If the code didn't match, its
  // number stays in the box; the next scan should replace it rather than
  // appending onto the leftover digits.
  const scanCompleteRef = useRef(false);

  useEffect(() => {
    let disposed = false;

    // Cache-first startup: the till is painted from IndexedDB without waiting
    // for failed network requests. Online data then refreshes in the background.
    Promise.all([
      getPOSCache<Product[]>('products'),
      getPOSCache<BottlePrice[]>('bottle-prices'),
    ]).then(([cachedProducts, cachedPrices]) => {
      if (disposed) return;
      if (cachedProducts) setProducts(cachedProducts);
      if (cachedPrices) setBottlePrices(cachedPrices);
      if (cachedProducts?.length || !navigator.onLine) setLoading(false);

      if (navigator.onLine) {
        fetchProducts();
        fetchBottlePrices();
        fetchCreditCustomers();
      }
    }).catch((error) => {
      console.error('Could not read the offline POS cache:', error);
      if (disposed) return;
      if (!navigator.onLine) setLoading(false);
      if (navigator.onLine) {
        fetchProducts();
        fetchBottlePrices();
        fetchCreditCustomers();
      }
    });

    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;

    const refreshQueueCount = async () => {
      const status = await getPOSQueueStatus();
      if (!disposed) {
        setQueuedCount(status.total);
        setHeldCount(status.held);
      }
    };

    const runSync = async () => {
      if (!navigator.onLine || syncingQueue) return;
      setSyncingQueue(true);
      const result = await syncPOSOperations();
      if (disposed) return;
      setQueuedCount(result.remaining);
      setHeldCount(result.held);
      setQueueError(result.lastError);
      setSyncingQueue(false);
      if (result.synced > 0) {
        fetchProducts();
        toast({
          title: result.remaining === 0 ? 'Offline sales synced' : 'Some sales synced',
          description: `${result.synced} saved transaction${result.synced === 1 ? '' : 's'} uploaded.`,
          duration: 1000,
        });
      }
      if (result.newlyHeld > 0) {
        toast({
          title: `${result.newlyHeld} transaction${result.newlyHeld === 1 ? '' : 's'} held for review`,
          description: 'Later bills will continue syncing. An administrator can retry or cancel the held transaction.',
          variant: 'destructive',
          duration: 5000,
        });
      }
    };

    const handleOnline = () => {
      setIsOnline(true);
      fetchProducts();

      fetchBottlePrices();
      fetchCreditCustomers();
      runSync();
    };
    const handleOffline = () => setIsOnline(false);
    const handleQueueChanged = () => refreshQueueCount();
    const handleHeldCommand = () => {
      void refreshQueueCount();
      void fetchProducts();
    };

    refreshQueueCount();
    if (navigator.onLine) runSync();
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener(POS_QUEUE_CHANGED_EVENT, handleQueueChanged);
    window.addEventListener(POS_HELD_COMMAND_APPLIED_EVENT, handleHeldCommand);
    const retryTimer = window.setInterval(() => {
      if (navigator.onLine) runSync();
    }, 15000);

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener(POS_QUEUE_CHANGED_EVENT, handleQueueChanged);
      window.removeEventListener(POS_HELD_COMMAND_APPLIED_EVENT, handleHeldCommand);
      window.clearInterval(retryTimer);
    };
  }, []);

  const fetchProducts = async (refreshDraft = false) => {
    try {
      const products: Product[] = [];
      const baseFields = 'id, name, sku, barcode, price, current_stock';
      let optionalFields = ['is_active', 'pos_bottle_unit_price'];
      const fetchPage = (offset: number) => supabase.from('products')
        .select([baseFields, ...optionalFields].join(', '))
        .order('name').order('id').range(offset, offset + 499)
        .overrideTypes<Product[], { merge: false }>();

      for (let offset = 0; ; offset += 500) {
        let pageResult = await fetchPage(offset);
        while (offset === 0 && (pageResult.error?.code === '42703' || pageResult.error?.code === 'PGRST204')) {
          const message = pageResult.error.message;
          const missingField = optionalFields.find(field => message.includes(field));
          if (!missingField) break;
          optionalFields = optionalFields.filter(field => field !== missingField);
          pageResult = await fetchPage(offset);
        }
        const { data, error } = pageResult;
        if (error) throw error;
        const page = data ?? [];
        products.push(...page);
        if (page.length < 500) break;
      }
      const nextProducts = await applyQueuedPOSStockMovements(products);
      setProducts(nextProducts);
      setCatalogRefreshFailed(false);
      if (refreshDraft) {
        const productsById = new Map(nextProducts.map(product => [product.id, product]));
        setCart(lines => lines.map(line => ({
          ...line, product: preservePackagingPrice(productsById.get(line.product.id) ?? line.product, line.product),
        })));
        setReturnCart(lines => lines.map(line => ({
          ...line,
          product: { ...line.product, current_stock: productsById.get(line.product.id)?.current_stock ?? line.product.current_stock },
        })));
      }
      setPOSCache('products', nextProducts).catch(console.error);
      return nextProducts;
    } catch (error) {
      console.error('Error fetching products:', error);
      setCatalogRefreshFailed(true);
      const cachedProducts = await getPOSCache<Product[]>('products').catch(() => null);
      if (cachedProducts?.length) {
        setProducts(current => current.length ? current : cachedProducts);
      }
    } finally {
      setLoading(false);
    }
  };

  const fetchCreditCustomers = async () => {
    const { data, error } = await supabase.from('credit_customers')
      .select('id,name,outstanding_balance,credit_limit').eq('is_active', true).order('name');
    if (!error) setCreditCustomers((data || []) as CreditCustomerOption[]);
  };

  const fetchBottlePrices = async () => {
    if (!navigator.onLine || bottlePricesRequest.current) return;
    bottlePricesRequest.current = true;
    setBottlePricesLoading(true);
    setBottlePricesRefreshFailed(false);
    try {
      const { data, error } = await supabase.from('bottle_prices')
        .select('type,unit,price,item_ref,display_name,no_bill_ref,no_bill_price').eq('is_active', true).order('sort_order').order('type')
        .overrideTypes<BottlePrice[], { merge: false }>();
      let nextPrices = data ?? [];
      if (error) {
        const { data: catalog, error: catalogError } = await supabase.from('bottle_prices')
          .select('type,unit,price,item_ref,display_name').eq('is_active', true).order('sort_order').order('type')
          .overrideTypes<BottlePrice[], { merge: false }>();
        if (catalogError) {
          const { data: legacyPrices, error: legacyError } = await supabase.rpc<BottlePrice>('pos_get_bottle_prices', {});
          if (legacyError) throw legacyError;
          nextPrices = legacyPrices ?? [];
        } else {
          nextPrices = catalog ?? [];
        }
      }
      setBottlePrices(nextPrices);
      setPOSCache('bottle-prices', nextPrices).catch(console.error);
    } catch (error) {
      console.error('Error fetching bottle prices:', error);
      setBottlePricesRefreshFailed(true);
      const cachedPrices = await getPOSCache<BottlePrice[]>('bottle-prices').catch(() => null);
      if (cachedPrices?.length) setBottlePrices(current => current.length ? current : cachedPrices);
    } finally {
      bottlePricesRequest.current = false;
      setBottlePricesLoading(false);
    }
  };

  const resolveRegisterCode = (code: string) => {
    const exact = products.find(product => product.barcode === code || product.sku === code);
    if (exact) return exact;

    const numericRef = numericItemRef(code);
    const matches = products.filter(product => numericRef === null
      ? product.sku.toLowerCase() === code.toLowerCase()
      : numericItemRef(product.sku) === numericRef);
    if (matches.length === 1) return matches[0];

    setScanMessage(matches.length > 1
      ? 'Multiple products match. Enter the full Item Ref or scan the barcode.'
      : 'No item matches this barcode or Item Ref.');
    scanCompleteRef.current = true;
  };

  const submitCode = () => {
    const code = searchTerm.trim();
    if (!code || loading || charging || needsClosing) return;
    const match = resolveRegisterCode(code);
    if (!match) return;
    if (entryMode === 'sale' && match.is_active === false) {
      setScanMessage(match.name + ' is inactive.');
      scanCompleteRef.current = true;
      return;
    }
    setSearchTerm('');
    setScanMessage('');
    scanCompleteRef.current = false;
    addToCart(match);
  };

  const openInvoicePicker = (invoice: InvoiceSummary | null) => {
    setHistoryRequest(null);
    setViewedInvoice(invoice);
    setInvoiceSearchText('');
    setInvoiceSearch('');
    setShortcutDialog('invoices');
  };

  const clearSearch = useCallback(() => {
    setSearchTerm('');
    setScanMessage('');
    scanCompleteRef.current = false;
    searchInputRef.current?.focus();
  }, []);

  const openOldInvoice = () => {
    const reference = searchTerm.trim().toUpperCase();
    clearSearch();
    if (!historyOpen) setHistoryDate(null);
    setHistoryRequest({ reference });
  };

  const closeInvoiceHistory = useCallback(() => {
    setHistoryRequest(null);
    clearSearch();
  }, [clearSearch]);
  useEffect(() => {
    if (!historyOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (event.target instanceof HTMLInputElement && event.target.type === 'date') return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeInvoiceHistory();
      } else if (event.key === 'PageUp' || event.key === 'PageDown') {
        event.preventDefault();
        moveHistory(event.key === 'PageUp' ? 'older' : 'newer');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [historyOpen, closeInvoiceHistory, moveHistory]);

  const readRegisterAmount = () => {
    if (registerEntryOpen || scanCompleteRef.current) return null;
    const draft = searchTerm.trim();
    const amount = draft.startsWith('.') ? '0' + draft : draft;
    if (!draft || draft === '.' || !isNumberDraft(amount)) return null;

    return amount;
  };

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (completedBill) setCompletedBillId(null);
    setScanMessage('');
    const value = event.target.value;
    const previousScan = scanCompleteRef.current;
    scanCompleteRef.current = false;
    setSearchTerm(previousScan && searchTerm && value.startsWith(searchTerm) ? value.slice(searchTerm.length) : value);
  };

  const editCodeOnKeypad = (key: string) => {
    setScanMessage('');
    const previousScan = scanCompleteRef.current;
    scanCompleteRef.current = false;
    setSearchTerm(code => key === 'backspace' ? code.slice(0, -1) : (previousScan ? '' : code) + key);
    searchInputRef.current?.focus();
  };

  useEffect(() => {
    if (!registerEntryOpen) searchInputRef.current?.focus();
  }, [registerEntryOpen]);

  // A keyboard-wedge scanner types into the focused control.
  const refocusSearch = useCallback(() => {
    if (historyOpen) return;
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active === searchInputRef.current) return;
      // Radix dialogs manage their own focus. Moving it to the barcode field
      // would make dialog controls difficult to use on the POS touchscreen.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      // Don't steal focus while the cashier is typing in another field
      // (e.g. the cash-received input) or choosing a credit customer. Forcing
      // focus back to search while a native select is opening closes its menu.
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return;
      if (active instanceof HTMLSelectElement) return;
      if (active instanceof HTMLElement && active.isContentEditable) return;
      searchInputRef.current?.focus();
    });
  }, [historyOpen]);

  useEffect(() => {
    // Events cover the common cases; the interval is the backstop for focus
    // lost without one — a finished fetch re-rendering the grid, a toast
    // dismissing itself, a dialog's exit animation outlasting its close event.
    window.addEventListener('click', refocusSearch);
    window.addEventListener('focusout', refocusSearch);
    const watchdog = setInterval(refocusSearch, 1000);
    return () => {
      window.removeEventListener('click', refocusSearch);
      window.removeEventListener('focusout', refocusSearch);
      clearInterval(watchdog);
    };
  }, [refocusSearch]);

  // On close a Radix dialog restores focus to the button that opened it, and
  // refocusSearch can't take over because the dialog is still mounted for its
  // exit animation. Claim the restore instead so the next scan lands.
  const focusSearchOnDialogClose = (event: Event) => {
    event.preventDefault();
    searchInputRef.current?.focus();
  };

  const availableProductStock = (product: Product, target: typeof entryMode) => {
    if (isUntrackedPackaging(product)) return 2147483647;
    const returnedQuantity = returnCart.reduce((sum, line) => sum + (line.product.id === product.id ? line.quantity : 0), 0);
    const otherOutgoingQuantity = target === 'damage'
      ? cart.find((line) => line.product.id === product.id)?.quantity || 0
      : damageCart.find((line) => line.product.id === product.id)?.quantity || 0;
    return product.current_stock + returnedQuantity - otherOutgoingQuantity;
  };

  const addToCart = (product: Product) => {
    if (entryMode === 'sale' && !isUntrackedPackaging(product) && product.pos_bottle_unit_price === undefined) {
      toast({ title: 'Bottle charges unavailable', description: 'Retry item data once the register is online.', variant: 'destructive' });
      return;
    }
    const availableStock = availableProductStock(product, entryMode);
    if (entryMode === 'damage' && availableStock <= 0) {
      toast({ title: 'Out of stock', description: `${product.name} has no stock available`, variant: 'destructive' });
      return;
    }
    const setTargetCart = entryMode === 'damage' ? setDamageCart : setCart;
    setTargetCart((prev) => {
      const existing = prev.find((l) => l.product.id === product.id);
      if (existing) {
        if (entryMode === 'damage' && existing.quantity >= availableStock) {
          toast({ title: 'Stock limit reached', description: `Only ${availableStock} of ${product.name} available`, variant: 'destructive' });
          return prev;
        }
        return [
          { ...existing, quantity: existing.quantity + 1 },
          ...prev.filter((l) => l.product.id !== product.id),
        ];
      }
      return [{ product, quantity: 1 }, ...prev];
    });
    setSelectedBillLine(entryMode + ':' + product.id);
  };

  const addPackagingAmount = async (kind: 'bag' | 'box') => {
    const sku = kind === 'bag' ? 'BAG-50' : 'BOX';
    const name = kind === 'bag' ? 'Shopping Bag' : 'Box';
    const amount = Number(searchTerm);
    if (!isNumberDraft(searchTerm) || !Number.isFinite(amount) || amount <= 0 || amount > 999999.99
      || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001) {
      toast({ title: `Enter a ${kind} amount`, description: `Type a positive amount with up to two decimal places, then press the ${kind} button.`, variant: 'destructive' });
      return;
    }
    const packaging = products.find(product => product.sku === sku && product.is_active !== false);
    if (!packaging) {
      setLoading(true);
      const refreshedProducts = await fetchProducts();
      if (refreshedProducts?.some(product => product.sku === sku && product.is_active !== false)) {
        toast({ title: `${name} is ready`, description: `Product data refreshed. Press the ${kind} button again to add your entered amount.` });
        return;
      }
      toast({ title: `${name} unavailable`, description: `Add or activate the ${name} product with Item Ref ${sku}.`, variant: 'destructive' });
      return;
    }
    const existing = cart.find(line => line.product.id === packaging.id);
    if (existing && Number(existing.product.price) !== amount) {
      toast({ title: `${name} amount differs`, description: `Remove the existing ${kind} line before entering a different ${kind} amount.`, variant: 'destructive' });
      return;
    }
    addToCart({ ...packaging, price: amount, packagingPriceOverride: amount, pos_bottle_unit_price: 0 });
    clearSearch();
  };

  const adjustRefundQuantity = (line: ReturnLine, quantity: number) => {
    if (quantity < 0 || quantity > (line.remainingQuantity ?? 2147483647)) return false;
    const key = returnLineKey(line);
    setReturnCart(previous => quantity === 0
      ? previous.filter(item => returnLineKey(item) !== key)
      : previous.some(item => returnLineKey(item) === key)
        ? previous.map(item => returnLineKey(item) === key ? { ...line, quantity } : item)
        : [...previous, { ...line, quantity }]);
    return true;
  };

  const changeQuantity = (productId: string, delta: number, target = entryMode) => {
    const setTargetCart = target === 'damage' ? setDamageCart : setCart;
    setTargetCart((prev) =>
      prev
        .map((l) => {
          if (l.product.id !== productId) return l;
          const nextQty = l.quantity + delta;
          if (target === 'return') return { ...l, quantity: nextQty };
          const availableStock = availableProductStock(l.product, target);
          if (target === 'damage' && nextQty > 0 && nextQty > availableStock) {
            toast({ title: 'Stock limit reached', description: `Only ${availableStock} of ${l.product.name} available`, variant: 'destructive' });
            return l;
          }
          return { ...l, quantity: nextQty };
        })
        .filter((l) => l.quantity > 0)
    );
  };

  const resetRegisterPanel = () => {
    setRegisterPanel(null);
    setEntryDraft('');
    setAppliedCash(null);
    setBottlePadTarget(null);
    setSplitAmounts(emptySplitAmounts);
    setSplitField('cash');
    setSelectedCardTerminal(null);
  };

  const openRegisterPanel = (panel: 'payment' | 'discount' | 'bottles', initialValue = '') => {
    drawerPanel?.close();
    resetRegisterPanel();
    setRegisterPanel(panel);
    setEntryDraft(initialValue);
  };

  const openPayment = (method: CheckoutMethod) => {
    if (registerPanel === 'payment' &&
      (method === 'credit' ? saleType === 'credit' : saleType === 'cash' && method === paymentMethod)) return;
    const amount = method === 'cash' ? readRegisterAmount() : null;
    setSaleType(method === 'credit' ? 'credit' : 'cash');
    if (method !== 'credit') setPaymentMethod(method);
    if (amount !== null) {
      resetRegisterPanel();
      setAppliedCash(amount);
      clearSearch();
      return;
    }
    openRegisterPanel('payment');
  };

  const chooseCardTerminal = (terminal: POSCardTerminal) => {
    openPayment('card');
    setSelectedCardTerminal(terminal);
  };

  const resetCreditDetails = () => {
    setCreditCustomerId('');
    setCreditMode('full');
    setCreditPortion('');
    setCreditRemainderMethod('cash');
  };

  const clearCreditCustomer = () => {
    resetCreditDetails();
    if (saleType === 'credit') {
      if (registerPanel === 'payment') resetRegisterPanel();
      setSaleType('cash');
      setPaymentMethod('cash');
    }
  };

  const clearCart = () => {
    resetRegisterPanel();
    clearSearch();
    setSelectedBillLine(null);
    setCart([]);
    setReturnCart([]);
    setRefundInvoice(null);
    setDamageCart([]);
    setEntryMode('sale');
    setDiscount({ mode: 'amount', value: '' });
    setSaleType('cash');
    setPaymentMethod('cash');
    resetCreditDetails();
    setBottleQuantities({});
    setBottlePriceOverrides({});
    setBottleNoBill(false);
  };

  const addRegisterReturn = () => {
    if (entryMode === 'return') {
      submitCode();
      return;
    }
    const code = searchTerm.trim();
    const selectedSale = code ? undefined : cart.find(line => selectedBillLine === `sale:${line.product.id}`);
    const selectedReturn = code ? undefined : returnCart.find(line => selectedBillLine === `return:${returnLineKey(line)}`);
    const product = code ? resolveRegisterCode(code) : selectedSale?.product ?? selectedReturn?.product;
    if (code && !product) return;
    if (product) {
      if (returnCart.some(line => line.sourceSaleItemId)) {
        setScanMessage('This bill has invoice-linked returns. Select further returns in OLDINV.');
        return;
      }
      const existing = returnCart.find(line => line.product.id === product.id);
      if (!adjustRefundQuantity({ product, quantity: 1 }, (existing?.quantity ?? 0) + 1)) return;
      if (selectedSale) {
        setCart(previous => previous.flatMap(line => line.product.id !== product.id ? [line]
          : line.quantity > 1 ? [{ ...line, quantity: line.quantity - 1 }] : []));
      }
      setCompletedBillId(null);
      setRefundInvoice(null);
      setSelectedBillLine(selectedSale && selectedSale.quantity > 1 ? `sale:${product.id}` : `return:${product.id}`);
      clearSearch();
      return;
    }
    if (cart.length || returnCart.length) {
      setScanMessage('Select a product line or enter a barcode or Item Ref to add a return.');
      searchInputRef.current?.focus();
      return;
    }

    resetRegisterPanel();
    clearSearch();
    resetCreditDetails();
    setSaleType('cash');
    setPaymentMethod('cash');
    setDiscount({ mode: 'amount', value: '' });
    setEntryMode('return');
    setCompletedBillId(null);
    setSelectedBillLine(null);
  };

  const continueSaleWithReturns = () => {
    setReturnCart(cart);
    setCart([]);
    setEntryMode('sale');
    setSelectedBillLine(cart.length ? `return:${cart[0].product.id}` : null);
    clearSearch();
  };

  const bottleKey = (bottle: Pick<BottlePrice, 'type' | 'unit'>) => `${bottle.type}::${bottle.unit}`;
  const usesNoBillVariant = (bottle: BottlePrice) => bottleNoBill && bottle.no_bill_price != null;
  const bottleReference = (bottle: BottlePrice) => usesNoBillVariant(bottle) ? bottle.no_bill_ref : bottle.item_ref;
  const bottlePriceKey = (bottle: BottlePrice) => usesNoBillVariant(bottle) ? `no-bill:${bottleKey(bottle)}` : bottleKey(bottle);
  const baseBottleUnitPrice = (bottle: BottlePrice) => bottlePriceOverrides[bottlePriceKey(bottle)]
    ?? Number(usesNoBillVariant(bottle) ? bottle.no_bill_price : bottle.price);
  const bottleUnitPrice = (bottle: BottlePrice) => {
    const price = baseBottleUnitPrice(bottle);
    return bottleNoBill && !usesNoBillVariant(bottle) ? Math.round(Math.round(price * 100) / 2) / 100 : price;
  };
  const selectedBottles: OfflinePOSBottle[] = bottlePrices
    .map((bottle) => ({
      type: bottle.type,
      unit: bottle.unit,
      quantity: bottleQuantities[bottleKey(bottle)] || 0,
      unit_price: bottleUnitPrice(bottle),
    }))
    .filter((bottle) => bottle.quantity > 0);
  const returnedBottleCount = selectedBottles.reduce((sum, bottle) => sum + bottle.quantity, 0);
  const bottleCredit = selectedBottles.reduce(
    (cents, bottle) => cents + Math.round(bottle.unit_price * 100) * bottle.quantity,
    0
  ) / 100;
  const cartSubtotal = cart.reduce(
    (sum, { product, quantity }) => sum + quantity * (entryMode === 'return'
      ? -Number(product.price)
      : Number(product.price) + (product.pos_bottle_unit_price ?? 0)),
    0,
  );
  const returnSubtotal = returnCart.reduce((sum, l) => sum + l.quantity * l.product.price, 0);
  const subtotalCents = Math.round((cartSubtotal - returnSubtotal - bottleCredit) * 100);
  const totalBeforeDiscount = subtotalCents / 100;
  const requestedDiscountCents = discountInCents(subtotalCents, discount.mode, discount.value);
  // Keep at least one cent payable. Zero-total bills are reserved for true
  // even exchanges and cannot carry an arbitrary staff discount.
  const maxDiscountCents = Math.max(0, subtotalCents - 1);
  const appliedDiscountCents = Math.min(requestedDiscountCents, maxDiscountCents);
  const discountAmount = appliedDiscountCents / 100;
  const cartTotal = (subtotalCents - appliedDiscountCents) / 100;

  const hasBill = cart.length > 0 || returnCart.length > 0 || selectedBottles.length > 0;
  const hasDraft = hasBill || damageCart.length > 0;

  const updateParkedBills = async (update: (bills: ParkedBill[]) => ParkedBill[]) => {
    if (!parkedKey) throw new Error('Sign in before holding a bill.');
    // Take the lock before reading so two tabs cannot both claim the same bill.
    await navigator.locks.request(parkedKey, () => {
      const bills: ParkedBill[] = JSON.parse(localStorage.getItem(parkedKey) ?? '[]');
      const next = update(bills);
      localStorage.setItem(parkedKey, JSON.stringify(next));
      setParkedBills(next);
    });
  };

  const changeParkedBill = async (bill?: ParkedBill) => {
    if (charging || changingParkedBill || (bill ? hasDraft : !hasBill || entryMode === 'damage')) return;
    setChangingParkedBill(true);
    try {
      if (bill) {
        const refreshLines = <T extends CartLine,>(lines: T[]) => lines.map(line => {
          const product = products.find(item => item.id === line.product.id);
          if (!product) throw new Error(`${line.product.name} is no longer available in the catalog.`);
          return { ...line, product: preservePackagingPrice(product, line.product) };
        });
        const nextCart = refreshLines(bill.cart);
        if (!bill.refundMode && nextCart.some(line => !isUntrackedPackaging(line.product) && line.product.pos_bottle_unit_price === undefined)) {
          throw new Error('Connect this register to refresh bottle charges before resuming this bill.');
        }
        const inactive = nextCart.find(line => line.product.is_active === false);
        if (!bill.refundMode && inactive) throw new Error(`${inactive.product.name} is no longer available for sale.`);
        let nextReturns: ReturnLine[];
        if (bill.returnCart.some(line => line.sourceSaleItemId)) {
          if (!bill.refundInvoice) throw new Error('Start this refund again by selecting its original invoice in OLDINV.');
          const available = await fetchRefundInvoice(bill.refundInvoice.id);
          nextReturns = bill.returnCart.map(line => {
            const current = available.find(item => item.sourceSaleItemId === line.sourceSaleItemId);
            if (!current || current.remainingQuantity < line.quantity) {
              throw new Error('The original invoice no longer has enough refundable items for this held bill.');
            }
            return { ...current, quantity: line.quantity };
          });
        } else {
          nextReturns = refreshLines(bill.returnCart);
        }
        if (Object.keys(bill.bottleQuantities).some(key => bill.bottleQuantities[key] > 0 && !bottlePrices.some(item => bottleKey(item) === key))) {
          throw new Error('An empty-bottle price on this bill is no longer available.');
        }
        await updateParkedBills(bills => {
          if (!bills.some(item => item.id === bill.id)) throw new Error('This bill has already been resumed.');
          return bills.filter(item => item.id !== bill.id);
        });
        clearCart();
        setCart(nextCart);
        if (bill.refundMode) setEntryMode('return');
        setReturnCart(nextReturns);
        setRefundInvoice(bill.refundInvoice ?? null);
        setBottleQuantities(bill.bottleQuantities);
        setBottlePriceOverrides(bill.bottlePriceOverrides ?? {});
        setBottleNoBill(bill.bottleNoBill ?? false);
        setDiscount(typeof bill.discountPercentage === 'string'
          ? { mode: 'percentage', value: bill.discountPercentage }
          : { mode: 'amount', value: bill.discount });
        setSaleType(bill.saleType);
        setPaymentMethod(bill.paymentMethod === 'seylan' || bill.paymentMethod === 'dfcc' ? 'card' : bill.paymentMethod);
        setCreditCustomerId(bill.creditCustomerId);
        setCreditMode(bill.creditMode ?? 'full');
        setCreditRemainderMethod(bill.creditRemainderMethod ?? 'cash');
        setParkedOpen(false);
      } else {
        const draft: ParkedBill = {
          id: crypto.randomUUID(), savedAt: new Date().toISOString(), cart, returnCart, refundMode: entryMode === 'return', refundInvoice, bottleQuantities, bottlePriceOverrides, bottleNoBill,
          discount: discountAmount > 0 ? discountAmount.toFixed(2) : '',
          discountPercentage: discount.mode === 'percentage' ? discount.value : undefined,
          creditCustomerId, saleType, paymentMethod, creditMode, creditRemainderMethod,
        };
        await updateParkedBills(bills => [draft, ...bills]);
        clearCart();
        toast({ title: 'Bill held', description: 'Open Held Bills on this register to resume it.' });
      }
    } catch (error) {
      toast({ title: bill ? 'Could not resume bill' : 'Could not hold bill', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setChangingParkedBill(false);
    }
  };

  // Persist any reduction to a fixed amount. A percentage is recalculated as the bill changes.
  useEffect(() => {
    if (!hasBill && discount.value) {
      setDiscount({ mode: 'amount', value: '' });
    } else if (discount.mode === 'amount' && requestedDiscountCents !== appliedDiscountCents) {
      setDiscount({ mode: 'amount', value: appliedDiscountCents ? (appliedDiscountCents / 100).toFixed(2) : '' });
    }
  }, [hasBill, discount, requestedDiscountCents, appliedDiscountCents]);

  const isEvenBottleExchange = entryMode !== 'return' &&
    (cart.length > 0 || returnCart.length > 0 || bottleCredit > 0) && Math.abs(cartTotal) <= 0.005;
  // Empties handed over with nothing bought: the shop pays cash out instead of
  // taking it in, so the panel becomes a payout rather than a bill.
  const payoutOnly = entryMode !== 'return' && cart.length === 0 && returnCart.length === 0 && bottleCredit > 0;
  const cashSettlement = entryMode === 'return' || (hasBill && cartTotal <= 0);
  const showPaymentMethods = entryMode !== 'damage' && !payoutOnly && !cashSettlement;
  const refundDue = cartTotal < 0;
  const damageTotal = damageCart.reduce((sum, line) => sum + line.quantity * Number(line.product.price), 0);
  const payableAmount = Number(cartTotal.toFixed(2));
  const splitEntries = splitMethods.map(({ method }) => ({ method, cents: Math.round(Number(splitAmounts[method]) * 100) }))
    .filter(({ cents }) => cents > 0);
  const splitPaidCents = splitEntries.reduce((sum, { cents }) => sum + cents, 0);
  const splitBalanceCents = subtotalCents - appliedDiscountCents - splitPaidCents;
  const validSplitAmounts = splitEntries.length >= 2 && splitBalanceCents === 0
    && Object.values(splitAmounts).every(value => isNumberDraft(value));
  const creditPart = Number(creditPortion);
  const validCreditPart = creditPart > 0 && creditPart < cartTotal && isNumberDraft(creditPortion) && Number(creditPart.toFixed(2)) === creditPart;
  const creditRemainder = validCreditPart ? Number((cartTotal - creditPart).toFixed(2)) : null;

  const formatMoney = formatRegisterMoney;
  const handlePrintReceipt = async () => {
    if (printingReceipt || !receiptToPrint || (historyOpen && history.isFetching)) return;
    setPrintingReceipt(true);
    try {
      await printRegisterReceipt();
    } catch (error) {
      toast({ title: 'Receipt print failed', description: (error as Error).message, variant: 'destructive' });
    } finally {
      setPrintingReceipt(false);
    }
  };
  const toBillLine = ({ product, quantity }: CartLine, kind: 'sale' | 'return' | 'damage'): RegisterLine => ({
    key: product.id, code: product.barcode || product.sku, kind, name: product.name,
    unitPrice: Number(product.price), quantity,
    bottleUnitPrice: kind === 'sale' ? product.pos_bottle_unit_price : undefined,
  });
  const billLines: RegisterLine[] = entryMode === 'damage'
    ? damageCart.map(line => toBillLine(line, 'damage'))
    : [
      ...cart.map(line => toBillLine(line, entryMode)),
      ...returnCart.map(line => ({ ...toBillLine(line, 'return'), key: returnLineKey(line) })),
      ...selectedBottles.map(bottle => {
        const key = bottleKey(bottle);
        const listing = bottlePrices.find(price => bottleKey(price) === key);
        return {
          key, code: listing ? bottleReference(listing) ?? '' : '', name: listing ? bottleName(listing) : `${bottle.type} ${bottle.unit}`,
          kind: 'bottle' as const, unitPrice: bottle.unit_price, quantity: bottle.quantity,
        };
      }),
    ];
  const customer = creditCustomers.find(item => item.id === creditCustomerId);

  const adjustBillLine = (line: RegisterLine, delta: number) => {
    if (line.kind === 'bottle') {
      setBottleQuantities(values => ({ ...values, [line.key]: Math.max(0, Math.min(99999, (values[line.key] ?? 0) + delta)) }));
    } else if (line.kind === 'return' && entryMode !== 'return') {
      const returned = returnCart.find(item => returnLineKey(item) === line.key);
      if (returned) adjustRefundQuantity(returned, returned.quantity + delta);
    } else {
      changeQuantity(line.key, delta, line.kind);
    }
  };

  const voidBillLine = (line: RegisterLine) => {
    if (line.kind === 'return' && entryMode !== 'return') {
      const returned = returnCart.find(item => returnLineKey(item) === line.key);
      if (!returned || !adjustRefundQuantity(returned, 0)) return;
    } else {
      adjustBillLine(line, -line.quantity);
    }
    const index = billLines.findIndex(item => item.kind === line.kind && item.key === line.key);
    const adjacentLine = billLines[index + 1] ?? billLines[index - 1];
    setSelectedBillLine(adjacentLine ? adjacentLine.kind + ':' + adjacentLine.key : null);
  };

  const voidBillDiscount = () => {
    setDiscount({ mode: 'amount', value: '' });
    const lastLine = billLines[billLines.length - 1];
    setSelectedBillLine(lastLine ? lastLine.kind + ':' + lastLine.key : null);
  };

  const receiptId = lastReceipt?.id;
  const billReferenceLookup = useQuery({
    queryKey: ['register-bill-reference', cashierId, receiptId],
    enabled: isOnline && !!cashierId && !lastReceipt?.billReference,
    queryFn: async ({ signal }) => {
      const query = supabase.from('sale_transactions').select('id,bill_reference')
        .eq('cashier_id', cashierId!).in('kind', ['sale', 'return', 'exchange', 'bottle_purchase']);
      if (receiptId) query.eq('client_operation_id', receiptId);
      else query.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1);
      const { data, error } = await query.abortSignal(signal).maybeSingle()
        .overrideTypes<{ id: string; bill_reference: string | null } | null, { merge: false }>();
      if (error) throw error;
      return data;
    },
    refetchInterval: query => receiptId && !query.state.data ? 5000 : false,
  });

  const storedBillReference = billReferenceLookup.data;
  useEffect(() => {
    if (!receiptId || !storedBillReference) return;
    setLastReceipt(receipt => receipt?.id === receiptId
      ? { ...receipt, billReference: storedBillReference.bill_reference ?? undefined, synced: true }
      : receipt);
  }, [receiptId, storedBillReference]);

  const latestBillReference = lastReceipt
    ? lastReceipt.billReference ?? storedBillReference?.bill_reference
      ?? (lastReceipt.synced || storedBillReference ? (storedBillReference?.id ?? lastReceipt.id).slice(0, 8) : 'Awaiting sync')
    : storedBillReference?.bill_reference ?? storedBillReference?.id.slice(0, 8) ?? '—';

  const rememberSubmittedBill = (
    result: Pick<RegisterReceipt, 'id' | 'date' | 'terminalId' | 'synced'>,
    payments: RegisterReceipt['payments'],
    customerId: string | null,
    cashTendered: number | null = null,
  ) => {
    setLastReceipt({
      ...result, clerk: displayName(profile?.full_name, 'Cashier'), lines: billLines, payments,
      discount: discountAmount, total: cartTotal, cashTendered,
      discountPercentage: discount.mode === 'percentage' ? Number(discount.value) : undefined,
      customer: creditCustomers.find(item => item.id === customerId)?.name ?? null,
    });
  };

  const applyLocalStockMovement = (
    kind: OfflineOperationKind,
    items: OfflinePOSItem[],
    returnItems: OfflinePOSItem[] = []
  ) => {
    setProducts((currentProducts) => {
      const nextProducts = applyPOSStockMovement(currentProducts, { kind, items, returnItems });
      setPOSCache('products', nextProducts).catch(console.error);
      return nextProducts;
    });
  };

  const saveCashOperation = async (
    kind: OfflineOperationKind,
    items: OfflinePOSItem[],
    bottles: OfflinePOSBottle[],
    received: number | null,
    returnItems: OfflinePOSItem[] = [],
    appliedDiscount = 0,
    payments: OfflinePOSPayment[] = [],
    selectedCreditCustomerId: string | null = null,
  ) => {
    if (!profile?.id) throw new Error('The cashier session is not available.');
    const activeSession = getCachedCashierSession(profile.id);
    if (!activeSession) throw new Error('Open a cash drawer before completing a transaction.');
    if (profile.role === 'staff' && drawerNeedsClosing(activeSession)) {
      throw new Error('Close the previous day’s drawer before completing a transaction.');
    }
    const operation = createOfflineOperation({
      cashierId: profile.id,
      kind,
      items,
      returnItems,
      bottles,
      cashReceived: received,
      discountAmount: appliedDiscount,
      payments,
      creditCustomerId: selectedCreditCustomerId,
      terminalId: getDeviceId(),
      cashierSessionId: activeSession.id,
    });

    const synced = await submitPOSOperation(operation);
    applyLocalStockMovement(kind, items, returnItems);
    const queueStatus = await getPOSQueueStatus().catch(() => null);
    const remaining = queueStatus?.total ?? queuedCount + (synced ? 0 : 1);
    if (queueStatus) {
      setQueuedCount(remaining);
      setHeldCount(queueStatus.held);
    }

    if (synced) void fetchProducts();
    if (!synced && navigator.onLine) {
      setSyncingQueue(true);
      void syncPOSOperations()
        .then(async (firstResult) => {
          // A sync already in flight may have read the queue just before this
          // operation was added. Run once more in that case.
          const result = !firstResult.syncedOperationIds.includes(operation.id) && navigator.onLine
            ? await syncPOSOperations()
            : firstResult;
          setQueuedCount(result.remaining);
          setHeldCount(result.held);
          setQueueError(result.lastError);
          if (result.synced > 0) fetchProducts();
          if (result.newlyHeld > 0) {
            toast({
              title: `${result.newlyHeld} transaction${result.newlyHeld === 1 ? '' : 's'} held for review`,
              description: 'Later bills will continue syncing. An administrator can retry or cancel the held transaction.',
              variant: 'destructive',
              duration: 5000,
            });
          }
        })
        .catch((error) => {
          setQueueError(error instanceof Error ? error.message : String(error));
        })
        .finally(() => setSyncingQueue(false));
    }

    return { id: operation.id, date: operation.createdAt, terminalId: activeSession.terminal_id, synced, remaining };
  };

  const handleCompleteSale = async ({
    cardTerminal,
    cashTendered,
  }: { cardTerminal?: POSCardTerminal; cashTendered?: number } = {}) => {
    if (needsClosing || charging || changingParkedBill || (cart.length === 0 && returnCart.length === 0)) return;
    if ((entryMode === 'return' || returnCart.length > 0) && !navigator.onLine) {
      toast({ title: 'Refund unavailable', description: 'Reconnect this register before completing the refund.', variant: 'destructive' });
      return;
    }
    const inactive = entryMode !== 'return' && cart.find(line => products.find(product => product.id === line.product.id)?.is_active === false);
    if (inactive) {
      toast({ title: 'Product unavailable', description: `Remove ${inactive.product.name} from the bill before completing the sale.`, variant: 'destructive' });
      return;
    }
    const method = saleType === 'credit' ? 'credit' : paymentMethod;
    const isCashPayment = cartTotal > 0 && method === 'cash';
    const effectiveCashAmount = isCashPayment ? cashTendered ?? null : null;
    if (isCashPayment && (effectiveCashAmount === null || !Number.isFinite(effectiveCashAmount)
      || effectiveCashAmount > MAX_CASH_TENDER || effectiveCashAmount < payableAmount
      || Number(effectiveCashAmount.toFixed(2)) !== effectiveCashAmount)) {
      toast({ title: 'Enter enough cash to cover the total', variant: 'destructive' });
      return;
    }
    setCharging(true);
    try {
      const items: OfflinePOSItem[] = entryMode === 'return' ? [] : cart.map((l) => ({
        product_id: l.product.id,
        quantity: l.quantity,
        unit_price: l.product.price,
        bottle_unit_price: l.product.pos_bottle_unit_price,
      }));
      const returnItems: OfflinePOSItem[] = entryMode === 'return' ? cart.map((line) => ({
        product_id: line.product.id,
        quantity: line.quantity,
        unit_price: Number(line.product.price),
      })) : returnCart.map((l) => ({
        product_id: l.product.id,
        quantity: l.quantity,
        unit_price: l.product.price,
        ...(l.sourceSaleItemId ? { source_sale_item_id: l.sourceSaleItemId } : {}),
      }));

      if (cartTotal > 0 && method === 'credit') {
        if (!creditCustomerId) throw new Error('Select a credit customer.');
        if (creditMode === 'partial' && creditRemainder === null) throw new Error('Enter a credit portion below the bill total.');
      }
      const settlement: OfflinePOSPayment[] = cartTotal === 0 ? [] : cartTotal < 0
        ? [{ method: 'cash' as const, amount: Number(cartTotal.toFixed(2)) }]
        : method === 'credit'
        ? creditMode === 'partial' && creditRemainder !== null
          ? [{ method: 'credit' as const, amount: creditPart }, { method: creditRemainderMethod, amount: creditRemainder }]
          : [{ method: 'credit' as const, amount: Number(cartTotal.toFixed(2)) }]
        : method === 'bank_transfer'
          ? [{ method: 'bank_transfer', amount: payableAmount }]
        : method === 'split'
          ? splitEntries.map(({ method, cents }) => ({ method, amount: cents / 100 }))
          : [{ method: cardTerminal ?? 'cash' as const, amount: Number(cartTotal.toFixed(2)) }];
      if (cartTotal > 0 && method === 'card' && !cardTerminal) {
        throw new Error('Select the card terminal used for this payment.');
      }
      if (cartTotal > 0 && method === 'split' && !validSplitAmounts) {
        throw new Error('Enter amounts for at least two payment methods that add up to the bill total.');
      }
      const selectedCustomerId = cartTotal > 0 && method === 'credit' ? creditCustomerId : null;
      const result = await saveCashOperation(
          returnItems.length ? (items.length ? 'exchange' : 'return') : 'sale',
          items,
          selectedBottles,
          effectiveCashAmount,
          returnItems,
          discountAmount,
          settlement,
          selectedCustomerId,
        );

        toast({
          title: result.synced
            ? isEvenBottleExchange ? 'Exchange completed' : entryMode === 'return' || refundDue ? 'Refund recorded' : 'Sale completed'
            : 'Bill awaiting sync',
          description: result.synced
            ? `Rs${formatMoney(Math.abs(cartTotal))}`
            : returnItems.length && refundDue ? 'Wait for the refund to sync before paying cash.'
              : `Saved on this register. ${result.remaining} queued.`,
          duration: 1200,
        });
        rememberSubmittedBill(result, settlement, selectedCustomerId, effectiveCashAmount);
        clearCart();
        setCompletedBillId(result.id);
        return;
    } catch (error: unknown) {
      void recordDiagnosticError(error, { source: 'pos-credit-sale', queueCount: queuedCount }).catch(() => undefined);
      const message = error instanceof Error ? error.message : String(error);
      toast({ title: entryMode === 'return' ? 'Refund failed' : 'Sale failed', description: message, variant: 'destructive' });
      if (navigator.onLine) void fetchProducts(message.includes('item price has changed'));
    } finally {
      setCharging(false);
    }
  };

  const handleRecordDamage = async () => {
    if (damageCart.length === 0 || charging) return;
    setCharging(true);
    try {
      const items: OfflinePOSItem[] = damageCart.map((line) => ({
        product_id: line.product.id,
        quantity: line.quantity,
        unit_price: Number(line.product.price),
      }));
      const result = await saveCashOperation('damage', items, [], null);
      toast({
        title: 'Damage saved on this POS',
        description: `Rs${formatMoney(damageTotal)} recorded as a sale with a matching damage deduction. Stock was reduced once. ${result.remaining} queued.`,
        duration: 1800,
      });
      addDiagnosticBreadcrumb('damage', 'Paired POS damage saved locally');
      setDamageCart([]);
      setEntryMode('sale');
    } catch (error: unknown) {
      void recordDiagnosticError(error, { source: 'pos-damage', queueCount: queuedCount }).catch(() => undefined);
      toast({
        title: 'Damage could not be saved',
        description: error instanceof Error ? error.message : 'An unexpected error occurred.',
        variant: 'destructive',
      });
    } finally {
      setCharging(false);
    }
  };

  const recordProductPayout = async () => {
    if (submittingProductPayout.current || charging || !cart.length || !productPayoutReason) return;
    submittingProductPayout.current = true;
    setCharging(true);
    try {
      if (!navigator.onLine) throw new Error('Reconnect to record a product payout.');
      if (!profile?.id) throw new Error('The cashier session is not available.');
      const session = getCachedCashierSession(profile.id);
      if (!session || drawerNeedsClosing(session)) throw new Error('Open today’s cash drawer before recording a product payout.');
      if (returnCart.length || bottleCredit > 0 || entryMode !== 'sale') throw new Error('Complete or clear returns and empty bottles before recording a product payout.');
      const items = cart.map(line => ({ product_id: line.product.id, quantity: line.quantity,
        unit_price: Number(line.product.price), bottle_unit_price: line.product.pos_bottle_unit_price ?? 0 }));
      const fingerprint = JSON.stringify([session.id, productPayoutReason, items]);
      if (productPayoutRequest.current?.fingerprint !== fingerprint) {
        productPayoutRequest.current = { fingerprint, id: crypto.randomUUID() };
      }
      const { error } = await supabase.rpc('record_pos_product_payout', {
        p_id: productPayoutRequest.current.id, p_session_id: session.id, p_terminal_id: getDeviceId(),
        p_reason: productPayoutReason, p_items: items,
      });
      if (error) throw error;
      applyLocalStockMovement('damage', items);
      clearCart();
      setProductPayoutOpen(false);
      setProductPayoutReason('');
      productPayoutRequest.current = null;
      toast({ title: 'Product payout recorded', description: 'Stock and expenses have been updated.' });
      void fetchProducts();
    } catch (error) {
      toast({ title: 'Product payout failed', description: error instanceof Error ? error.message : String((error as { message?: string }).message ?? error), variant: 'destructive' });
    } finally {
      submittingProductPayout.current = false;
      setCharging(false);
    }
  };

  // A standalone bottle purchase records cash leaving the active drawer.
  const handleSubmitBottlePayout = async () => {
    if (selectedBottles.length === 0 || charging) return;
    setCharging(true);
    try {
      const result = await saveCashOperation(
        'bottle_purchase',
        [],
        selectedBottles,
        null,
        [],
        0,
        [{ method: 'cash', amount: -Number(bottleCredit.toFixed(2)) }]
      );

      toast({
        title: result.synced ? 'Cash payout saved' : 'Payout saved on this POS',
        description: result.synced
          ? `Rs${formatMoney(bottleCredit)} recorded for ${returnedBottleCount} empty bottle${returnedBottleCount === 1 ? '' : 's'}.`
          : `Will sync automatically. ${result.remaining} transaction${result.remaining === 1 ? '' : 's'} queued.`,
        duration: 1200,
      });
      rememberSubmittedBill(result, [{ method: 'cash', amount: -bottleCredit }], null);
      clearCart();
    } catch (error: unknown) {
      toast({ title: 'Payout failed', description: error instanceof Error ? error.message : String(error), variant: 'destructive' });
    } finally {
      setCharging(false);
    }
  };

  const chooseBottleField = (bottle: BottlePrice, field: 'quantity' | 'price') => {
    setBottlePadTarget({ bottle, field });
    setEntryDraft(String(field === 'price' ? baseBottleUnitPrice(bottle) : bottleQuantities[bottleKey(bottle)] || 0));
  };

  const cancelBottleField = () => {
    setBottlePadTarget(null);
    setEntryDraft('');
  };

  const finishBottleField = () => {
    if (!bottlePadTarget) return;
    const key = bottleKey(bottlePadTarget.bottle);
    if (bottlePadTarget.field === 'price') {
      const price = Number(entryDraft);
      if (!isNumberDraft(entryDraft) || price <= 0 || price > MAX_BOTTLE_UNIT_PRICE || !Number.isFinite(price)) {
        toast({ title: 'Invalid bottle price', description: `Enter a unit price between Rs 0.01 and Rs ${formatMoney(MAX_BOTTLE_UNIT_PRICE)}.`, variant: 'destructive' });
        return;
      }
      const priceKey = bottlePriceKey(bottlePadTarget.bottle);
      setBottlePriceOverrides(previous => ({ ...previous, [priceKey]: price }));
    } else {
      const quantity = Math.min(99999, Number(entryDraft) || 0);
      setBottleQuantities(previous => ({ ...previous, [key]: quantity }));
    }
    cancelBottleField();
  };

  const discountEntryValue = Number(entryDraft);
  const validDiscountEntry = isNumberDraft(entryDraft) && Number.isFinite(discountEntryValue)
    && (discountEntryMode === 'amount' || discountEntryValue <= 100);
  const draftDiscountCents = discountInCents(subtotalCents, discountEntryMode, entryDraft);
  const draftAppliedCents = Math.min(draftDiscountCents, maxDiscountCents);

  const commitDiscount = (mode: DiscountMode, draft: string) => {
    const requestedCents = discountInCents(subtotalCents, mode, draft);
    const value = mode === 'percentage' ? Number(draft) : Math.min(requestedCents, maxDiscountCents) / 100;
    setDiscount({ mode: value > 0 ? mode : 'amount', value: value > 0 ? value.toFixed(2) : '' });
    if (requestedCents > maxDiscountCents) {
      toast({ title: 'Discount adjusted', description: `The maximum discount for this bill is Rs ${formatMoney(maxDiscountCents / 100)}.` });
    }
  };

  const handleDiscountShortcut = (mode: DiscountMode) => {
    if (registerPanel === 'discount' && discountEntryMode === mode) return;
    const amount = readRegisterAmount();
    if (amount !== null) {
      if (mode === 'percentage' && Number(amount) > 100) {
        toast({ title: 'Invalid discount percentage', description: 'Enter a percentage from 0 to 100.', variant: 'destructive' });
        return;
      }
      clearSearch();
      commitDiscount(mode, amount);
      return;
    }
    setDiscountEntryMode(mode);
    openRegisterPanel('discount', discount.mode === mode ? discount.value : '');
  };

  const applyDiscount = () => {
    if (charging || !validDiscountEntry) return;
    commitDiscount(discountEntryMode, entryDraft);
    resetRegisterPanel();
  };

  useEffect(() => {
    if (appliedCash !== null && payableAmount <= 0) setAppliedCash(null);
  }, [appliedCash, payableAmount]);

  const checkoutMethod: CheckoutMethod = saleType === 'credit' ? 'credit' : paymentMethod;
  const cashApplied = appliedCash !== null && payableAmount > 0;
  const paymentActive = registerPanel === 'payment' || cashApplied;
  const splitOpen = registerPanel === 'payment' && checkoutMethod === 'split';
  const tenderDraft = appliedCash ?? entryDraft;
  const tendered = Number(tenderDraft);
  const billPaid = !paymentActive ? 0
    : checkoutMethod === 'cash' ? tendered : checkoutMethod === 'split' ? splitPaidCents / 100 : 0;
  const changeDue = paymentActive && checkoutMethod === 'cash'
    ? Math.max(0, Math.round((tendered - payableAmount) * 100) / 100) : 0;
  const validTender = isNumberDraft(tenderDraft) && tendered >= payableAmount && tendered <= MAX_CASH_TENDER;
  const checkoutReady = !needsClosing && !charging && !changingParkedBill && hasBill && payableAmount > 0 &&
    (!returnCart.length || isOnline) &&
    (checkoutMethod === 'cash' ? validTender : isOnline && (checkoutMethod === 'credit'
      ? !!creditCustomerId && (creditMode === 'full' || validCreditPart)
      : checkoutMethod === 'bank_transfer'
        || (checkoutMethod === 'card' && !!selectedCardTerminal)
        || (checkoutMethod === 'split' && validSplitAmounts)));
  const splitFields = splitMethods.map(({ method, label }) => ({
    method,
    label,
    value: splitAmounts[method],
    onChange: (value: string) => setSplitAmounts(amounts => ({ ...amounts, [method]: value })),
  }));
  const activeSplitField = splitFields.find(field => field.method === splitField) ?? splitFields[0];
  const paymentField: RegisterNumberField | null = checkoutMethod === 'cash'
    ? { label: 'Cash received', value: entryDraft, onChange: setEntryDraft }
    : checkoutMethod === 'split'
    ? activeSplitField
    : checkoutMethod === 'credit' && creditMode === 'partial'
    ? { label: 'Credit portion', value: creditPortion, onChange: setCreditPortion }
    : null;
  const bottleField: RegisterNumberField | null = bottlePadTarget
    ? { label: bottlePadTarget.field === 'price'
      ? usesNoBillVariant(bottlePadTarget.bottle) ? 'No-bill unit price' : bottleNoBill ? 'Full bottle price before reduction' : 'Bottle unit price'
      : 'Bottle quantity', value: entryDraft,
      onChange: setEntryDraft, integerOnly: bottlePadTarget.field === 'quantity' }
    : null;
  const numberField = inlineDrawerPanel ? inlineDrawerPanel.field : registerPanel === 'payment' ? paymentField
    : registerPanel === 'discount' ? {
      label: discountEntryMode === 'percentage' ? 'Discount percentage (%)' : 'Discount amount (Rs)',
      value: entryDraft, onChange: setEntryDraft,
    }
    : null;
  const actionTitle = drawerPanel?.label ?? (registerPanel === 'payment' ? {
    cash: 'Cash payment', card: selectedCardTerminal ? posCardTerminalLabels[selectedCardTerminal] + ' card payment' : 'Card payment',
    split: 'Split payment', credit: 'Credit sale', bank_transfer: 'Bank transfer',
  }[checkoutMethod] : 'Bill discount');
  const confirmPayment = () => {
    if (!checkoutReady) return;
    void handleCompleteSale(checkoutMethod === 'cash' ? { cashTendered: tendered }
      : checkoutMethod === 'card' ? { cardTerminal: selectedCardTerminal ?? undefined } : undefined);
  };
  const keypadConfirm = historyOpen ? openOldInvoice : inlineDrawerPanel?.submit ?? (paymentActive ? confirmPayment
    : registerPanel === 'discount' ? applyDiscount : submitCode);
  const keypadConfirmLabel = historyOpen ? 'OLDINV' : inlineDrawerPanel?.confirmLabel ?? (paymentActive
    ? checkoutMethod === 'credit' ? 'Confirm credit sale' : checkoutMethod === 'bank_transfer' ? 'Confirm bank transfer' : 'Complete sale'
    : registerPanel === 'discount' ? 'Apply discount'
    : 'Enter item code');
  const registerBusy = charging || !!drawerPanel?.busy;
  const keypadConfirmDisabled = historyOpen ? false : creditPaymentPanel ? true
    : inlineDrawerPanel ? !inlineDrawerPanel.canSubmit : paymentActive ? !checkoutReady
    : registerPanel === 'discount' ? charging || !validDiscountEntry
    : registerPanel === 'bottles' ? true
    : !searchTerm.trim() || loading || charging || needsClosing;
  const registerActions = cashDrawerAction?.(hasDraft || registerBusy, resetRegisterPanel, registerBusy || registerPanel !== null);
  const billActionsDisabled = registerBusy || registerEntryOpen;
  const quantityCartLine = quantityLine && (quantityLine.kind === 'damage' ? damageCart : cart)
    .find(line => line.product.id === quantityLine.key);
  const quantityLimit = quantityLine?.kind === 'sale' ? 2147483647 : quantityLine && quantityCartLine
    ? Math.max(0, availableProductStock(quantityCartLine.product, 'damage')) : 0;
  const requestedQuantity = Number(quantityDraft);
  const canSetQuantity = !billActionsDisabled && !needsClosing && requestedQuantity > 0 && requestedQuantity <= quantityLimit;
  const discountShortcutDisabled = totalBeforeDiscount <= 0.01 || entryMode !== 'sale' || registerBusy;
  const selectedDiscountMode = registerPanel === 'discount' ? discountEntryMode : discountAmount > 0 ? discount.mode : null;
  const lookupOpen = shortcutDialog === 'plu';
  const lookupQuery = lookupTerm.trim().toLowerCase();
  const lookupNumericRef = numericItemRef(lookupQuery);
  const lookupMatches = lookupOpen ? products.filter(product => (
    (entryMode !== 'sale' || product.is_active !== false) &&
    (product.name.toLowerCase().includes(lookupQuery) ||
      product.sku.toLowerCase().includes(lookupQuery) ||
      (lookupNumericRef !== null && numericItemRef(product.sku) === lookupNumericRef) ||
      product.barcode?.toLowerCase().includes(lookupQuery))
  )).slice(0, 50) : [];

  const displayedReceipt = historyOpen ? historyInvoice?.receipt : completedBill;
  const displayedLines = displayedReceipt?.lines ?? (historyOpen ? [] : billLines);
  const displayedDiscount = displayedReceipt
    ? { amount: displayedReceipt.discount, percentage: displayedReceipt.discountPercentage }
    : historyOpen || entryMode === 'damage' ? undefined : {
      amount: discountAmount,
      percentage: discount.mode === 'percentage' ? Number(discount.value) : undefined,
    };
  const displayedSettlement = displayedReceipt ? registerReceiptSettlement(displayedReceipt) : null;
  const historyMessage = !historyOpen ? null
    : !isOnline && !historyInvoice ? 'Reconnect to look up invoices.'
    : history.isError ? 'Could not load the invoice.'
    : history.isFetching ? 'Loading invoice…'
    : historyAtEnd === 'older' ? 'No older invoices.'
    : historyAtEnd === 'newer' ? 'No newer invoices.'
    : !historyInvoice ? requestedReference ? 'No invoice matches that bill reference on this date.' : 'No invoices found for this date.'
    : null;

  const renderNumberField = (field: RegisterNumberField, id: string, options?: {
    autoFocus?: boolean;
    onFocus?: () => void;
    selected?: boolean;
  }) => (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{field.label}</Label>
      <Input id={id} inputMode={field.integerOnly ? 'numeric' : 'decimal'} autoComplete="off"
        autoFocus={options?.autoFocus} onFocus={options?.onFocus}
        className={`h-11 bg-[#dbdbff] font-mono text-base text-slate-950 ${options?.selected ? 'border-indigo-700 ring-2 ring-indigo-400' : 'border-[#a6a4e5]'}`}
        value={field.value} disabled={registerBusy}
        onChange={event => {
          const value = event.target.value;
          if (isNumberDraft(value, field.integerOnly)) field.onChange(value === '.' ? '0.' : value);
        }} />
    </div>
  );

  return (
    <>
    <div className="register-screen flex min-h-dvh w-full flex-col bg-[var(--register-blue)] text-slate-900 lg:h-dvh lg:overflow-hidden print:hidden"
      onClickCapture={completedBill ? () => setCompletedBillId(null) : undefined}>
      {needsClosing && (
        <p role="status" className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-900">
          Close the previous day’s drawer and enter the counted cash before starting today’s sales.
        </p>
      )}

      <main className="grid min-h-0 flex-1 gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)] xl:gap-4 xl:p-4">
        <section aria-label={historyOpen ? 'Old invoice' : 'Current bill'} className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-[var(--register-divider)] bg-[var(--register-blue)] shadow-[0_16px_40px_-24px_rgba(30,41,59,0.42)]">
          <div className="border-b border-[var(--register-divider)] bg-[var(--register-navy)] px-3 pb-3 pt-3 text-white sm:px-4">
            <dl className="flex flex-nowrap gap-2 overflow-x-auto">
              {[
                { label: historyOpen ? 'Invoice reference' : 'Last bill reference', icon: Hash, color: 'text-[#ffa3a1]', largeValue: true,
                  value: historyOpen ? displayedReceipt?.billReference ?? (displayedReceipt ? displayedReceipt.synced ? displayedReceipt.id.slice(0, 8) : 'Awaiting sync' : '—') : latestBillReference },
                { label: 'Customer', icon: UserRound, value: historyOpen && !displayedReceipt ? '—' : (displayedReceipt ? displayedReceipt.customer : customer?.name) || 'Walk-in' },
                { label: 'Quantity', icon: Layers3, largeValue: true, value: displayedLines.reduce((sum, line) => sum + line.quantity, 0).toLocaleString() },
                { label: !historyOpen && entryMode === 'damage' ? 'Damage value'
                  : !historyOpen && refundDue ? 'Amount to pay' : 'Total',
                  icon: Wallet, color: 'text-[#ffa3a1]', largeValue: true,
                  value: 'Rs ' + formatMoney(displayedReceipt?.total ?? (historyOpen ? 0 : entryMode === 'damage' ? damageTotal : Math.abs(cartTotal))) },
                { label: 'Paid', icon: CheckCircle2, color: 'text-[#ffa3a1]', largeValue: true,
                  value: entryMode === 'damage' ? '—' : 'Rs ' + formatMoney(displayedSettlement?.paid ?? (historyOpen ? 0 : billPaid)), live: true },
                { label: 'Balance', icon: Scale, color: 'text-[#ffa3a1]', largeValue: true,
                  value: entryMode === 'damage' ? '—' : 'Rs ' + formatMoney(displayedSettlement?.balance ?? (historyOpen ? 0 : changeDue)), live: true },
              ].map(stat => (
                <div key={stat.label} className="flex shrink-0 grow items-center justify-between gap-2 rounded-xl border border-[var(--register-divider)] px-2.5 py-2.5">
                  <dt className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-semibold">
                    <stat.icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {stat.label}
                  </dt>
                  <dd className={`text-right font-bold tabular-nums ${stat.largeValue ? 'whitespace-nowrap text-xl leading-tight sm:text-2xl' : 'max-w-40 truncate text-[0.94rem]'} ${stat.color ?? ''}`}
                    title={stat.value} aria-live={stat.live ? 'polite' : undefined}>{stat.value}</dd>
                </div>
              ))}
            </dl>
            {historyOpen && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                {displayedReceipt && <p>{registerDateTime.format(new Date(displayedReceipt.date))}</p>}
                {displayedReceipt && historyMessage && <p role="status">{historyMessage}</p>}
                {history.isError && isOnline && <Button type="button" size="sm" variant="outline" onClick={() => void history.refetch()}>Try again</Button>}
              </div>
            )}
            {!historyOpen && creditCustomerId && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                {customer && (
                  <p className="text-sm text-white">
                    Credit balance: Rs {formatMoney(Number(customer.outstanding_balance))}
                    {customer.credit_limit !== null && <> · Limit: Rs {formatMoney(Number(customer.credit_limit))}</>}
                  </p>
                )}
                <Button type="button" variant="outline" size="sm" disabled={registerBusy} onClick={clearCreditCustomer}>
                  <X aria-hidden="true" /> Clear customer
                </Button>
              </div>
            )}
          </div>

          <RegisterBillTable
            lines={displayedLines}
            discount={displayedDiscount}
            selectedKey={historyOpen ? null : selectedBillLine}
            onSelect={setSelectedBillLine}
            onAdjust={historyOpen || completedBill ? undefined : adjustBillLine}
            onEditQuantity={historyOpen || completedBill || needsClosing ? undefined : line => {
              setQuantityDraft('');
              setQuantityLine(line);
            }}
            onVoid={historyOpen || completedBill ? undefined : voidBillLine}
            onVoidDiscount={historyOpen || completedBill ? undefined : voidBillDiscount}
            busy={billActionsDisabled || !!completedBill}
            actionBelowNavigation={!historyOpen && (
              <>
              <CoinageDialog clerk={displayName(profile?.full_name, 'Cashier')} terminalId={getDeviceId()}
                onCloseAutoFocus={registerEntryOpen ? undefined : focusSearchOnDialogClose}
                trigger={
                  <Button type="button" size="icon" variant="outline" aria-label="Coinage" title="Coinage"
                    className="register-cyan h-10 w-11 shrink-0 self-center rounded-lg"
                    disabled={registerBusy}>
                    <Coins className="!h-5 !w-5" aria-hidden="true" />
                  </Button>
                } />
              <Button type="button" size="icon" variant="outline" aria-label="Add bag amount" title="Type an amount, then click to add a shopping bag"
                className="register-cyan h-10 w-11 shrink-0 self-center rounded-lg disabled:opacity-40"
                disabled={billActionsDisabled || needsClosing || !!completedBill || entryMode !== 'sale' || loading}
                onClick={() => addPackagingAmount('bag')}>
                <ShoppingBag className="!h-5 !w-5" aria-hidden="true" />
              </Button>
              <Button type="button" size="icon" variant="outline" aria-label="Add box amount" title="Type an amount, then click to add a box"
                className="register-cyan h-10 w-11 shrink-0 self-center rounded-lg disabled:opacity-40"
                disabled={billActionsDisabled || needsClosing || !!completedBill || entryMode !== 'sale' || loading}
                onClick={() => addPackagingAmount('box')}>
                <Box className="!h-5 !w-5" aria-hidden="true" />
              </Button>
              </>
            )}
            emptyMessage={historyOpen ? historyMessage ?? 'No invoice items.' : loading ? 'Loading item data…' : entryMode === 'return' ? 'Scan a barcode or enter an Item Ref to add a return.' : 'Scan a barcode or enter an Item Ref to add an item.'}
          />

          <div className="shrink-0 space-y-3 border-t border-[var(--register-divider)] p-3 sm:px-4 lg:max-h-[65dvh] lg:overflow-y-auto">
            {!historyOpen && !loading && (catalogRefreshFailed || (!isOnline && products.length === 0)
              || products.some(product => product.pos_bottle_unit_price === undefined)) && (
              <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <span>{!isOnline ? 'Reconnect to load item data.' : !catalogRefreshFailed
                  ? 'Item data loaded. Bottle charges are still unavailable.'
                  : products.length > 0 ? 'Using saved item data. Refresh failed.' : 'Item data could not load.'}</span>
                <Button type="button" size="sm" variant="outline" disabled={!isOnline} onClick={() => { setLoading(true); void fetchProducts(); }}>
                  Retry item data
                </Button>
              </div>
            )}

            {registerEntryOpen && registerPanel !== 'bottles' && !creditPaymentPanel ? (
              <section aria-labelledby="register-action-title" className="max-h-[42dvh] space-y-3 overflow-y-auto rounded-xl border border-[var(--register-divider)] bg-[var(--register-lavender)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 id="register-action-title" className="font-bold text-indigo-950">{actionTitle}</h2>
                  <Button type="button" size="sm" variant="outline" disabled={registerBusy} onClick={() => {
                    if (drawerPanel) drawerPanel.close();
                    else resetRegisterPanel();
                  }}>Cancel</Button>
                </div>
                {drawerPanel ? drawerPanel.content : registerPanel === 'payment' ? (
                  <>
                    {checkoutMethod === 'credit' && (
                      <div className="grid gap-2 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label htmlFor="pos-credit-customer">Customer</Label>
                          <Select value={creditCustomerId} onValueChange={setCreditCustomerId} disabled={charging}>
                            <SelectTrigger id="pos-credit-customer" className="border-[#a6a4e5] bg-[#dbdbff]"><SelectValue placeholder="Select customer" /></SelectTrigger>
                            <SelectContent>{creditCustomers.map(customer => (
                              <SelectItem key={customer.id} value={customer.id}>{customer.name} (Rs {formatMoney(Number(customer.outstanding_balance))} due)</SelectItem>
                            ))}</SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="pos-credit-mode">Credit type</Label>
                          <Select value={creditMode} onValueChange={(value: typeof creditMode) => setCreditMode(value)} disabled={charging}>
                            <SelectTrigger id="pos-credit-mode" className="border-[#a6a4e5] bg-[#dbdbff]"><SelectValue /></SelectTrigger>
                            <SelectContent><SelectItem value="full">Full credit</SelectItem><SelectItem value="partial">Part credit</SelectItem></SelectContent>
                          </Select>
                        </div>
                        {creditMode === 'partial' && (
                          <div className="space-y-1.5">
                            <Label htmlFor="pos-credit-method">Pay remainder by</Label>
                            <Select value={creditRemainderMethod} onValueChange={(value: typeof creditRemainderMethod) => setCreditRemainderMethod(value)} disabled={charging}>
                              <SelectTrigger id="pos-credit-method" className="border-[#a6a4e5] bg-[#dbdbff]"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value="cash">Cash</SelectItem>
                                {posCardTerminals.map(terminal => <SelectItem key={terminal.method} value={terminal.method}>{terminal.label}</SelectItem>)}
                              </SelectContent>
                            </Select>
                          </div>
                        )}
                      </div>
                    )}
                    {checkoutMethod !== 'split' && paymentField && renderNumberField(paymentField, 'pos-payment-number')}
                    {checkoutMethod === 'cash' && (
                      <>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button type="button" variant="outline" size="sm" disabled={charging} onClick={() => setEntryDraft(payableAmount.toFixed(2))}>Exact amount</Button>
                          {[500, 1000, 2000, 5000].map(note => (
                            <Button type="button" key={note} variant="outline" size="sm" disabled={charging} onClick={() => setEntryDraft(String(note))}>Rs {note.toLocaleString()}</Button>
                          ))}
                        </div>
                      </>
                    )}
                    {checkoutMethod === 'credit' && creditMode === 'partial' && creditRemainder !== null && (
                        <p className="text-sm font-medium">Collect Rs {formatMoney(creditRemainder)} by {creditRemainderMethod === 'cash' ? 'cash' : posCardTerminalLabels[creditRemainderMethod]}.</p>
                    )}
                    {checkoutMethod === 'bank_transfer' && (
                      <p className="text-sm text-slate-700">Verify receipt of Rs {formatMoney(payableAmount)} by bank transfer, then confirm the sale.</p>
                    )}
                    {checkoutMethod === 'split' && (
                      <p className="text-sm text-slate-700" aria-live="polite">
                        {validSplitAmounts ? 'Confirm after receiving the entered amounts.'
                          : splitPaidCents <= 0 || splitBalanceCents === 0 ? 'Enter amounts for at least two payment methods.'
                            : splitBalanceCents > 0 ? 'Remaining to allocate: Rs ' + formatMoney(splitBalanceCents / 100)
                              : 'Entered above bill total by Rs ' + formatMoney(-splitBalanceCents / 100)}
                      </p>
                    )}
                    {checkoutMethod === 'card' && (
                      <p className="text-sm text-slate-700" aria-live="polite">
                        {selectedCardTerminal ? `Charge Rs ${formatMoney(payableAmount)} on the ${posCardTerminalLabels[selectedCardTerminal]} terminal.`
                          : 'Select DFCC or HNB in the payment buttons.'}
                      </p>
                    )}
                  </>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-2" role="group" aria-label="Discount type">
                      {(['amount', 'percentage'] as const).map(mode => (
                        <Button key={mode} type="button" variant={discountEntryMode === mode ? 'default' : 'outline'}
                          className="register-choice h-auto min-h-11 whitespace-normal px-2"
                          aria-pressed={discountEntryMode === mode} disabled={registerBusy} onClick={() => {
                            if (discountEntryMode === mode) return;
                            setDiscountEntryMode(mode);
                            setEntryDraft(discount.mode === mode ? discount.value : '');
                          }}>
                          {mode === 'amount' ? 'Amount (Rs)' : 'Percentage (%)'}
                        </Button>
                      ))}
                    </div>
                    {numberField && renderNumberField(numberField, 'pos-discount-number')}
                    {validDiscountEntry ? (
                      <p className="text-sm text-slate-700" aria-live="polite">Discount: Rs {formatMoney(draftAppliedCents / 100)} · Bill total: Rs {formatMoney((subtotalCents - draftAppliedCents) / 100)}</p>
                    ) : discountEntryMode === 'percentage' && (
                      <p role="status" className="text-sm text-red-700">Enter a percentage from 0 to 100.</p>
                    )}
                    <p className="text-sm text-slate-700">Maximum discount: Rs {formatMoney(maxDiscountCents / 100)}</p>
                  </>
                )}
              </section>
            ) : (
            <form className="space-y-2 rounded-xl border border-[var(--register-divider)] px-2.5 py-2.5 sm:px-3" onSubmit={event => { event.preventDefault(); if (historyOpen) openOldInvoice(); else submitCode(); }}>
              {historyOpen && (
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor="register-invoice-date" className="text-white">Invoice date</Label>
                  <Input id="register-invoice-date" type="date" max={today} value={historyDay}
                    className="h-11 w-auto border-[#a6a4e5] bg-[#dbdbff] text-slate-950"
                    onChange={event => {
                      const date = event.currentTarget.value;
                      if (date > today) return;
                      setHistoryDate(date || null);
                      setHistoryRequest({ reference: requestedReference ?? '' });
                    }} />
                </div>
              )}
              <div className="flex flex-wrap gap-2 sm:flex-nowrap">
                <div className="relative min-w-[9rem] flex-1">
                  <Input
                    id="register-code"
                    ref={searchInputRef}
                    autoFocus
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    aria-label={historyOpen ? 'Bill reference' : 'Barcode or Item Ref'}
                    placeholder={historyOpen ? 'Enter bill reference' : 'Scan barcode or enter Item Ref'}
                    value={searchTerm}
                    readOnly={charging}
                    onChange={handleSearchChange}
                    onBlur={refocusSearch}
                    aria-describedby={scanMessage ? 'register-scan-message' : undefined}
                    className="h-11 rounded-lg border-[#a6a4e5] bg-[#dbdbff] font-mono text-base text-slate-950 placeholder:text-slate-600 focus-visible:ring-white"
                  />
                </div>
                <Button type="button" variant="outline" className="register-cyan h-11 gap-1.5 rounded-lg px-3 text-slate-950 hover:text-slate-950" disabled={!searchTerm} onClick={clearSearch}><X /> Clear code</Button>
                <Button type="submit" variant="outline" className="register-cyan h-11 gap-1.5 rounded-lg px-3 text-slate-950 hover:text-slate-950" disabled={!historyOpen && (!searchTerm.trim() || loading || charging || needsClosing)}>
                  {historyOpen ? 'OLDINV' : <><Plus /> Add item</>}
                </Button>
              </div>
              {scanMessage && <p id="register-scan-message" role="status" className="text-sm font-semibold text-[#ffd0cd]">{scanMessage}</p>}
              {!historyOpen && cashApplied && !validTender && (
                <p role="status" className="text-sm font-semibold text-[#ffd0cd]">
                  Enter enough cash to cover the total, then click Cash again.
                </p>
              )}
            </form>
            )}

            {!historyOpen && <div className="register-actions register-shortcuts space-y-2" role="group" aria-label="Register shortcuts">
              <div className="grid auto-rows-fr grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <Button type="button" variant="outline" className="register-empty-bottles" aria-haspopup="dialog" aria-expanded={registerPanel === 'bottles'} disabled={entryMode === 'damage' || registerBusy} onClick={() => {
                  if (registerPanel === 'bottles') return;
                  openRegisterPanel('bottles');
                  void fetchBottlePrices();
                }}><Recycle /> Empty bottles</Button>
                <Button type="button" variant="outline" className={completedBill ? undefined : 'register-clear-bill'} disabled={billActionsDisabled || (!hasDraft && !completedBill && entryMode !== 'return')} onClick={clearCart}>
                  {completedBill ? <><Plus /> New bill</> : <><Trash2 /> Clear bill</>}
                </Button>
                <Button type="button" variant="outline" disabled={loading || needsClosing || billActionsDisabled} title="Find an item by name, Item Ref, or barcode" onClick={() => {
                  setLookupTerm(searchTerm);
                  setShortcutDialog('plu');
                }}>PLEU2</Button>
                <Button type="button" variant="outline" className="register-print" disabled={!lastReceipt || printingReceipt} title="Print the last receipt"
                  onClick={() => void handlePrintReceipt()}>{printingReceipt ? 'PRINTING…' : 'PRINT'}</Button>
                <Button type="button" variant="outline" aria-pressed={selectedDiscountMode === 'percentage'}
                  disabled={discountShortcutDisabled} title="Apply a percentage discount" onClick={() => handleDiscountShortcut('percentage')}>DISC.</Button>
                <Button type="button" variant="outline" aria-pressed={selectedDiscountMode === 'amount'}
                  disabled={discountShortcutDisabled} title="Apply a discount amount in rupees" onClick={() => handleDiscountShortcut('amount')}>MAN-</Button>
              </div>
              <div className="grid auto-rows-fr grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <span className="grid" title="Opening the cash drawer without a sale requires a hardware integration">
                  <Button type="button" variant="outline" disabled aria-label="NOSALE (cash drawer hardware unavailable)">NOSALE</Button>
                </span>
                <Button type="button" variant="outline" disabled={billActionsDisabled || changingParkedBill} title="Find and print past invoices" onClick={openOldInvoice}>OLDINV</Button>
                <Button type="button" variant="outline" disabled={!hasBill || entryMode === 'damage' || billActionsDisabled || changingParkedBill} title="Hold the current bill" onClick={() => void changeParkedBill()}>HOLD</Button>
                {registerActions?.payIn}
                <Button type="button" variant="outline" disabled={billActionsDisabled} title={`Recall a held bill (${parkedBills.length})`} onClick={() => setParkedOpen(true)}>RECALL</Button>
                <Button type="button" variant="outline" aria-pressed={entryMode === 'return'}
                  disabled={entryMode === 'damage' || billActionsDisabled || needsClosing || changingParkedBill || (entryMode === 'return' && !searchTerm.trim())}
                  title="Return the selected product or the entered barcode or Item Ref" onClick={addRegisterReturn}>Return</Button>
                {entryMode === 'return' && <Button type="button" variant="outline" disabled={billActionsDisabled || needsClosing || changingParkedBill}
                  onClick={continueSaleWithReturns}>Add sale items</Button>}
              </div>
              <div className="grid auto-rows-fr grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                {cart.length > 0 && entryMode === 'sale' ? (
                  <Button type="button" variant="outline" aria-haspopup="dialog" aria-expanded={productPayoutOpen}
                    disabled={billActionsDisabled || needsClosing || changingParkedBill || returnCart.length > 0 || bottleCredit > 0}
                    title="Record the cart items as Gift or Damage"
                    onClick={() => { setProductPayoutReason(''); setProductPayoutOpen(true); }}>PAYOUT</Button>
                ) : registerActions?.payOut}
                {registerActions?.customerLookup}
                {registerActions?.customerPayment}
                <Button type="button" variant="outline" disabled={billActionsDisabled || !isOnline || needsClosing || entryMode !== 'sale'} title="Select a customer for a credit sale" onClick={() => setShortcutDialog('customer')}>CUSTMR</Button>
                {registerActions?.closeDrawer}
              </div>
            </div>}

          </div>
        </section>

        <aside aria-label="Register controls" className="min-h-0 space-y-2 lg:flex lg:flex-col lg:gap-2 lg:space-y-0 lg:overflow-y-auto">
          <header className="shrink-0 space-y-0.5 rounded-xl border border-[var(--register-divider)] bg-[var(--register-navy)] px-3 py-1.5 text-white">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <h1 className="text-sm font-bold tracking-tight">
                {historyOpen ? 'Old invoice' : completedBill ? (completedBill.synced ? 'Completed bill' : 'Bill awaiting sync')
                  : entryMode === 'damage' ? 'Record damage' : entryMode === 'return' ? 'Refund' : returnCart.length > 0 ? (cart.length ? 'Sale and returns' : 'Refund') : 'Current bill'}
              </h1>
              <RegisterClock />
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {profile?.full_name && <span className="min-w-0 break-words text-xs font-medium">{profile.full_name}</span>}
              <span className="whitespace-nowrap text-xs tabular-nums">Version {WINESTORE_RELEASE}</span>
              {entryMode === 'damage' && <Badge variant="outline" className="border-rose-200 bg-rose-50 text-rose-900">Damage mode</Badge>}
              {!historyOpen && returnCart.length > 0 && refundInvoice && (
                <Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-950">
                  Invoice {invoiceLabel(refundInvoice)} · {refundInvoice.sale_date}
                </Badge>
              )}
              {(!isOnline || queuedCount > 0 || queueError) && (
                <button
                  type="button"
                  className={`flex items-center gap-2 rounded-full px-2.5 py-1.5 text-xs font-semibold ${
                    queueError
                      ? 'bg-red-100 text-red-800'
                      : isOnline
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-slate-100 text-slate-700'
                  }`}
                  onClick={async () => {
                    if (!navigator.onLine || syncingQueue) return;
                    setSyncingQueue(true);
                    const result = await syncPOSOperations();
                    setSyncingQueue(false);
                    setQueuedCount(result.remaining);
                    setHeldCount(result.held);
                    setQueueError(result.lastError);
                    if (result.synced > 0) fetchProducts();
                  }}
                  title={queueError || (isOnline ? 'Sync saved transactions now' : 'Transactions will sync after reconnecting')}
                >
                  {syncingQueue ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <CloudOff className="h-4 w-4" />
                  )}
                  <span>
                    {!isOnline
                      ? 'Offline'
                      : syncingQueue
                        ? 'Syncing'
                        : heldCount > 0
                          ? `${queuedCount - heldCount} queued · ${heldCount} held`
                          : `${queuedCount} queued`}
                  </span>
                </button>
              )}
            </div>
          </header>
          <section aria-label={historyOpen ? 'Invoice actions' : 'Checkout'} className={`shrink-0 rounded-2xl border border-[var(--register-divider)] p-2 text-white shadow-sm ${!historyOpen && showPaymentMethods ? 'lg:flex lg:flex-col lg:grow-[3]' : ''}`}>
            {historyOpen ? (
              <div className="grid grid-cols-2 gap-2">
                <Button type="button" variant="secondary" className="h-11" disabled={!canNavigateHistory || historyAtEnd === 'older'}
                  aria-keyshortcuts="PageUp" onClick={() => moveHistory('older')}>Older · PgUp</Button>
                <Button type="button" variant="secondary" className="h-11" disabled={!canNavigateHistory || historyAtEnd === 'newer'}
                  aria-keyshortcuts="PageDown" onClick={() => moveHistory('newer')}>Newer · PgDn</Button>
                <Button type="button" variant="secondary" className="h-11 bg-sky-200 text-sky-950 hover:bg-sky-100"
                  disabled={!receiptToPrint || printingReceipt || history.isFetching} onClick={() => void handlePrintReceipt()}>
                  <Printer aria-hidden="true" /> {printingReceipt ? 'Printing…' : 'Print invoice'}
                </Button>
                {historyInvoice?.summary && invoiceCanBeRefunded(historyInvoice.summary) && (
                  <Button type="button" variant="secondary" className="h-11" disabled={needsClosing || !isOnline || entryMode === 'return'}
                    onClick={() => { closeInvoiceHistory(); openInvoicePicker(historyInvoice.summary); }}>Refund</Button>
                )}
                <Button type="button" variant="secondary" className="h-11" aria-keyshortcuts="Escape" onClick={closeInvoiceHistory}>Back to sale</Button>
              </div>
            ) : entryMode === 'damage' ? (
              <Button type="button" className="h-11 w-full rounded-xl bg-rose-200 text-rose-950 hover:bg-rose-100" variant="secondary" disabled={needsClosing || registerBusy || registerEntryOpen || !damageCart.length} onClick={() => void handleRecordDamage()}>
                {charging ? 'Recording…' : 'Confirm damage'}
              </Button>
            ) : payoutOnly ? (
              <Button type="button" variant="secondary" className="h-11 w-full rounded-xl bg-sky-200 text-sky-950 hover:bg-sky-100" disabled={needsClosing || registerBusy || registerEntryOpen} onClick={() => void handleSubmitBottlePayout()}>
                {charging ? 'Recording…' : 'Record bottle payout'}
              </Button>
            ) : cashSettlement ? (
              <div className="space-y-2">
                {refundDue && (
                  <p className="text-sm font-semibold tabular-nums" aria-live="polite">Cash to pay out · Rs {formatMoney(Math.abs(cartTotal))}</p>
                )}
                <Button type="button" variant="secondary" className={`h-11 w-full rounded-xl ${isEvenBottleExchange ? 'bg-emerald-300 text-emerald-950 hover:bg-emerald-200' : 'bg-amber-200 text-amber-950 hover:bg-amber-100'}`}
                  disabled={needsClosing || registerBusy || registerEntryOpen || changingParkedBill || (!cart.length && !returnCart.length) || !isOnline}
                  onClick={() => void handleCompleteSale()}>
                  {charging ? 'Submitting…' : isEvenBottleExchange ? 'Complete even exchange' : 'Complete refund'}
                </Button>
              </div>
            ) : splitOpen ? (
              <div className="grid grid-cols-2 content-center gap-x-2 gap-y-3 px-1 py-2 lg:grow" role="group" aria-label="Split payment amounts">
                {splitFields.map(field => (
                  <div key={field.method} className="min-w-0 text-sm font-semibold">
                    {renderNumberField(field, 'pos-split-' + field.method, {
                      selected: splitField === field.method,
                      onFocus: () => setSplitField(field.method),
                    })}
                  </div>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-1.5 lg:auto-rows-fr lg:grow" role="group" aria-label="Payment method">
                {(['split', 'bank_transfer'] as const).map(method => {
                  const { icon: Icon, label } = paymentTiles[method];
                  return (
                    <Button key={method} type="button" variant="secondary"
                      className={`${paymentTileClassName} register-payment-${method} justify-center gap-1.5 whitespace-normal px-2 leading-tight`}
                      aria-pressed={registerPanel === 'payment' && checkoutMethod === method}
                      disabled={needsClosing || registerBusy || !hasBill || cartTotal <= 0 || !isOnline || (method === 'split' && payableAmount < 0.02)}
                      onClick={() => openPayment(method)}>
                      <Icon aria-hidden="true" /> {label}
                    </Button>
                  );
                })}
                {posCardTerminals.map(({ method, label }) => (
                  <Button key={method} type="button" variant="secondary"
                    className={`${paymentTileClassName} register-payment-${method} justify-start`}
                    aria-pressed={registerPanel === 'payment' && checkoutMethod === 'card' && selectedCardTerminal === method}
                    disabled={needsClosing || registerBusy || !hasBill || cartTotal <= 0 || !isOnline}
                    onClick={() => chooseCardTerminal(method)}>
                    <CreditCard aria-hidden="true" /> {label}
                  </Button>
                ))}
                {(['cash', 'credit'] as const).map(method => {
                  const { icon: Icon, label } = paymentTiles[method];
                  return (
                    <Button key={method} type="button" variant="secondary" className={`${paymentTileClassName} justify-start ${method === 'cash' ? 'register-cash' : 'register-payment-credit'}`}
                      aria-pressed={paymentActive && checkoutMethod === method}
                      disabled={needsClosing || registerBusy || !hasBill || cartTotal <= 0 || (method === 'credit' && !isOnline)}
                      onClick={() => openPayment(method)}>
                      <Icon aria-hidden="true" /> {label}
                    </Button>
                  );
                })}
              </div>
            )}
          </section>

          <RegisterKeypad
            compact
            digitsDisabled={registerBusy || (registerEntryOpen && !numberField)}
            integerOnly={numberField?.integerOnly}
            onKey={key => numberField
              ? numberField.onChange(editNumberDraft(numberField.value, key, numberField.integerOnly))
              : editCodeOnKeypad(key)}
            confirmLabel={registerBusy ? 'Saving...' : keypadConfirmLabel}
            confirmDisabled={keypadConfirmDisabled}
            onConfirm={keypadConfirm}
          />
          <div className="register-actions grid shrink-0 grid-cols-2 gap-2" role="group" aria-label="Register controls and updates">
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button type="button" variant="outline" className="register-logout !min-h-11" aria-label="Log out of POS">
                  <LogOut className="h-4 w-4" />
                  Log out
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent className="!w-[min(900px,calc(100vw-2rem))] !max-w-none gap-8 p-8 sm:gap-10 sm:p-14" onCloseAutoFocus={focusSearchOnDialogClose}>
                <AlertDialogHeader className="space-y-4">
                  <AlertDialogTitle className="text-2xl sm:text-3xl">Log out of this register?</AlertDialogTitle>
                  <AlertDialogDescription className="text-base leading-relaxed sm:text-lg">
                    {hasDraft || registerEntryOpen
                      ? 'The current unfinished sale will be lost. Saved offline transactions will stay on this device and sync when it is online.'
                      : 'You will return to the PIN sign-in screen. Saved offline transactions will stay on this device.'}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter className="gap-4 sm:gap-6">
                  <AlertDialogCancel className="h-16 min-w-48 px-8 text-lg">Keep working</AlertDialogCancel>
                  <AlertDialogAction className="h-16 min-w-40 px-8 text-lg" onClick={() => void signOut()}>Log out</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            <AppUpdateButton className="!min-h-11" hasUnsavedWork={hasDraft || registerEntryOpen} />
          </div>
        </aside>
      </main>

      <Dialog open={productPayoutOpen} onOpenChange={open => { if (!charging) setProductPayoutOpen(open); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Product payout</DialogTitle>
            <DialogDescription>Choose a reason for the items in the cart.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="product-payout-reason">Reason</Label>
            <Select value={productPayoutReason} onValueChange={(value: 'gift' | 'damage') => setProductPayoutReason(value)} disabled={charging}>
              <SelectTrigger id="product-payout-reason"><SelectValue placeholder="Select a reason" /></SelectTrigger>
              <SelectContent><SelectItem value="gift">Gift</SelectItem><SelectItem value="damage">Damage</SelectItem></SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={charging} onClick={() => setProductPayoutOpen(false)}>Cancel</Button>
            <Button type="button" disabled={charging || !productPayoutReason || !isOnline} onClick={() => void recordProductPayout()}>
              {charging ? 'Recording…' : 'Confirm payout'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!quantityLine && !!quantityCartLine} onOpenChange={open => { if (!open) setQuantityLine(null); }}>
        <DialogContent className="max-h-[90dvh] max-w-sm overflow-y-auto" onCloseAutoFocus={focusSearchOnDialogClose}>
          <DialogHeader className="pr-6">
            <DialogTitle>Set quantity</DialogTitle>
            <DialogDescription>{quantityLine?.name} · Current quantity {quantityCartLine?.quantity}
              {quantityLine?.kind === 'damage' && quantityCartLine && !isUntrackedPackaging(quantityCartLine.product) && <> · Up to {quantityLimit} available</>}
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={event => {
            event.preventDefault();
            if (!canSetQuantity || !quantityLine || !quantityCartLine) return;
            adjustBillLine(quantityLine, requestedQuantity - quantityCartLine.quantity);
            setQuantityLine(null);
          }}>
            <Input aria-label="New quantity" inputMode="numeric" autoComplete="off" value={quantityDraft}
              aria-invalid={requestedQuantity > quantityLimit}
              onChange={event => { if (/^\d{0,10}$/.test(event.target.value)) setQuantityDraft(event.target.value); }} />
            <RegisterKeypad integerOnly onKey={key => setQuantityDraft(draft => editNumberDraft(draft, key))}
              onClear={() => setQuantityDraft('')} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setQuantityLine(null)}>Cancel</Button>
              <Button type="submit" disabled={!canSetQuantity}>Set quantity</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!creditPaymentPanel} onOpenChange={open => { if (!open) creditPaymentPanel?.close(); }}>
        {creditPaymentPanel && (
          <DialogContent className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-3xl flex-col rounded-xl p-4 sm:p-6"
            onCloseAutoFocus={focusSearchOnDialogClose}>
            <DialogHeader className="border-b border-teal-200 pb-3 pr-8">
              <DialogTitle className="text-teal-950">{creditPaymentPanel.label}</DialogTitle>
              <DialogDescription>Choose a customer and enter the payment received.</DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto p-1">
              <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_16rem]">
                <form id="pos-credit-payment-form" className="min-w-0 space-y-2" onSubmit={event => {
                  event.preventDefault();
                  if (creditPaymentPanel.canSubmit) creditPaymentPanel.submit();
                }}>
                  {creditPaymentPanel.content}
                </form>
                {creditPaymentField && (
                  <RegisterKeypad
                    digitsDisabled={creditPaymentPanel.busy}
                    onKey={key => creditPaymentField.onChange(editNumberDraft(creditPaymentField.value, key))}
                    onClear={() => creditPaymentField.onChange('')}
                  />
                )}
              </div>
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" disabled={creditPaymentPanel.busy} onClick={creditPaymentPanel.close}>Cancel</Button>
              <Button type="submit" form="pos-credit-payment-form" disabled={!creditPaymentPanel.canSubmit}>
                {creditPaymentPanel.busy ? 'Recording…' : creditPaymentPanel.confirmLabel}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={registerPanel === 'bottles'} onOpenChange={open => { if (!open) resetRegisterPanel(); }}>
        <DialogContent className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-2xl flex-col rounded-xl p-4 sm:p-6"
          onCloseAutoFocus={focusSearchOnDialogClose}>
          <DialogHeader className="border-b border-teal-200 pb-3 pr-8">
            <DialogTitle className="text-teal-950">Empty bottles</DialogTitle>
            <DialogDescription>Choose the bottles to add to the current bill.</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-1">
            {bottlePadTarget && bottleField ? (
              <div className="mx-auto max-w-xs space-y-3">
                <p className="font-semibold">{bottleName(bottlePadTarget.bottle)}</p>
                {renderNumberField(bottleField, 'pos-bottle-number', { autoFocus: true })}
                <RegisterKeypad
                  onKey={key => bottleField.onChange(editNumberDraft(bottleField.value, key, bottleField.integerOnly))}
                  onClear={() => bottleField.onChange('')}
                  integerOnly={bottleField.integerOnly}
                  confirmLabel={bottlePadTarget.field === 'price' ? 'Set bottle price' : 'Set bottle quantity'}
                  onConfirm={finishBottleField}
                />
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-2">
                  <Button type="button" variant="outline" aria-pressed={bottleNoBill}
                    className="register-choice h-11 border-amber-400 bg-white font-bold text-amber-950 hover:bg-amber-100 hover:text-amber-950 aria-pressed:border-amber-600 aria-pressed:bg-amber-300"
                    aria-describedby="pos-no-bill-description" disabled={registerBusy} onClick={() => setBottleNoBill(value => !value)}>
                    No bill
                  </Button>
                  <p id="pos-no-bill-description" className="text-sm font-medium text-amber-950">
                    {bottleNoBill ? 'No-bill return prices apply.' : 'Select to use no-bill return prices.'}
                  </p>
                </div>
                {(!bottlePrices.length || bottlePricesRefreshFailed) && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p role="status" className="text-sm text-slate-700">
                      {bottlePricesLoading ? 'Loading bottle prices…'
                        : !isOnline ? 'Reconnect to load bottle prices.'
                        : bottlePricesRefreshFailed
                          ? bottlePrices.length ? 'Could not refresh bottle prices. Showing the saved list.' : 'Could not load bottle prices.'
                          : 'No active bottle prices are available.'}
                    </p>
                    {!bottlePricesLoading && isOnline && (
                      <Button type="button" size="sm" variant="outline" disabled={registerBusy}
                        onClick={() => void fetchBottlePrices()}>Retry bottle prices</Button>
                    )}
                  </div>
                )}
                {!!bottlePrices.length && <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {bottlePrices.map(bottle => {
                    const key = bottleKey(bottle);
                    const qty = bottleQuantities[key] || 0;
                    const label = bottleName(bottle);
                    const reference = bottleReference(bottle);
                    return (
                      <div className={`rounded-lg border p-2 ${qty ? 'border-teal-400 bg-teal-50' : 'border-slate-200 bg-white'}`} key={key}>
                        <p className="mb-1.5 text-sm font-bold text-slate-950">
                          {label}{reference && <span className="ml-2 font-mono text-xs text-slate-600">{reference}</span>}
                        </p>
                        <div className="flex flex-wrap items-center gap-1">
                          <Button type="button" size="sm" variant="outline" aria-label={'Edit price for ' + label}
                            className="border-indigo-300 bg-indigo-100 font-bold text-indigo-950 hover:bg-indigo-200 hover:text-indigo-950"
                            onClick={() => chooseBottleField(bottle, 'price')}>Rs {formatMoney(bottleUnitPrice(bottle))}</Button>
                          <Button type="button" size="sm" variant="outline" className="border-slate-300 bg-white text-slate-800 hover:bg-slate-100"
                            aria-label={'Remove one ' + label} disabled={!qty}
                            onClick={() => setBottleQuantities(values => ({ ...values, [key]: Math.max(0, (values[key] ?? 0) - 1) }))}><Minus /></Button>
                          <Button type="button" size="sm" variant="outline" aria-label={'Set quantity for ' + label}
                            className="border-slate-700 bg-slate-800 font-bold tabular-nums text-white hover:bg-slate-700 hover:text-white"
                            onClick={() => chooseBottleField(bottle, 'quantity')}>{qty}</Button>
                          <Button type="button" size="sm" variant="outline" className="border-teal-500 bg-teal-300 text-teal-950 hover:bg-teal-200 hover:text-teal-950"
                            aria-label={'Add one ' + label} disabled={qty >= 99999}
                            onClick={() => setBottleQuantities(values => ({ ...values, [key]: Math.min(99999, (values[key] ?? 0) + 1) }))}><Plus /></Button>
                        </div>
                      </div>
                    );
                  })}
                </div>}
              </>
            )}
          </div>
          <DialogFooter>
            {bottlePadTarget ? (
              <Button type="button" variant="outline" onClick={cancelBottleField}>Cancel edit</Button>
            ) : (
              <Button type="button" className="h-11 bg-teal-700 px-6 font-bold text-white hover:bg-teal-800" onClick={resetRegisterPanel}>Done</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={lookupOpen} onOpenChange={open => { if (!open) setShortcutDialog(null); }}>
        <DialogContent className="max-w-xl" onCloseAutoFocus={focusSearchOnDialogClose}>
          <DialogHeader>
            <DialogTitle>Product lookup</DialogTitle>
            <DialogDescription>Select an item to add it to the current bill.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="register-lookup">Product name, Item Ref, or barcode</Label>
            <Input id="register-lookup" value={lookupTerm} autoComplete="off" onChange={event => setLookupTerm(event.target.value)} />
          </div>
          <div className="max-h-[50dvh] space-y-1 overflow-y-auto">
            {lookupMatches.length === 0 && <p role="status" className="text-sm text-muted-foreground">No matching items.</p>}
            {lookupMatches.map(product => (
              <Button key={product.id} type="button" variant="outline" disabled={billActionsDisabled || needsClosing}
                className="h-auto min-h-11 w-full justify-between gap-3 whitespace-normal px-3 py-2 text-left"
                onClick={() => {
                  addToCart(product);
                  clearSearch();
                  setShortcutDialog(null);
                }}>
                <span>{product.name} <span className="text-xs text-muted-foreground">{product.sku}</span></span>
                <span className="shrink-0 tabular-nums">Rs {formatMoney(Number(product.price))}</span>
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={shortcutDialog === 'invoices'} onOpenChange={open => { if (!open) setShortcutDialog(null); }}>
        <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto rounded-xl" onCloseAutoFocus={focusSearchOnDialogClose}>
          <DialogHeader>
            <DialogTitle>{viewedInvoice ? `Invoice ${invoiceLabel(viewedInvoice)}` : 'Find refund invoice'}</DialogTitle>
            <DialogDescription>{viewedInvoice ? 'Select the items and quantities being returned.'
              : 'Select the original invoice to start a refund, or search by bill reference.'}</DialogDescription>
          </DialogHeader>
          {!viewedInvoice && (
            <Input type="search" aria-label="Search by bill reference" placeholder="Search by bill reference"
              value={invoiceSearchText} onChange={event => setInvoiceSearchText(event.target.value)} />
          )}
          {!isOnline ? <p role="status" className="text-sm">Reconnect to view invoices and start a refund.</p>
            : viewedInvoice ? (
              <>
                {refundItems.isError ? (
                  <div className="flex items-center justify-between gap-2">
                    <p role="alert" className="text-sm text-red-700">Could not load refundable items.</p>
                    <Button type="button" variant="outline" disabled={refundItems.isFetching} onClick={() => void refundItems.refetch()}>Try again</Button>
                  </div>
                ) : refundItems.isPending ? <p role="status" className="text-sm">Loading invoice items…</p>
                  : !refundItems.data.length ? (
                    <p role="status" className="text-sm text-muted-foreground">This invoice has no refundable items. For credit sales, ask a manager to reconcile the credit.</p>
                  ) : (
                    <>
                      {returnCart.length > 0 && refundInvoice?.id !== viewedInvoice.id && (
                        <p role="status" className="text-sm text-amber-900">Remove the returns already on the bill before adding returns from this invoice.</p>
                      )}
                      <div className="space-y-2">
                        {refundItems.data.map(line => {
                          const quantity = returnCart.find(item => item.sourceSaleItemId === line.sourceSaleItemId)?.quantity ?? 0;
                          const blocked = registerBusy || needsClosing || refundItems.isFetching
                            || (returnCart.length > 0 && refundInvoice?.id !== viewedInvoice.id);
                          return (
                            <div key={line.sourceSaleItemId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50 p-3">
                              <div>
                                <p className="font-bold text-slate-950">{line.product.name}</p>
                                <p className="text-sm text-slate-700">Rs {formatMoney(line.product.price)} each · {line.remainingQuantity} refundable</p>
                              </div>
                              <div className="flex items-center gap-2">
                                <Button type="button" size="icon" variant="outline" aria-label={'Remove one ' + line.product.name}
                                  disabled={blocked || !quantity} onClick={() => adjustRefundQuantity(line, quantity - 1)}><Minus /></Button>
                                <span className="min-w-8 text-center font-bold tabular-nums" aria-live="polite">{quantity}</span>
                                <Button type="button" size="icon" className="bg-teal-700 text-white hover:bg-teal-800" aria-label={'Return one ' + line.product.name}
                                  disabled={blocked || quantity >= line.remainingQuantity} onClick={() => {
                                    if (adjustRefundQuantity(line, quantity + 1)) {
                                      setRefundInvoice(viewedInvoice);
                                      setSelectedBillLine('return:' + line.sourceSaleItemId);
                                    }
                                  }}><Plus /></Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                <DialogFooter className="gap-2">
                  <Button type="button" variant="outline" onClick={() => setViewedInvoice(null)}>Back to invoices</Button>
                  <Button type="button" onClick={() => setShortcutDialog(null)}>Done</Button>
                </DialogFooter>
              </>
            )
            : invoiceSearchPending ? <p role="status" className="text-sm">Searching invoices…</p>
            : invoices.isError ? (
              <div className="flex items-center justify-between gap-2">
                <p role="alert" className="text-sm text-red-700">Could not load invoices.</p>
                <Button type="button" variant="outline" disabled={invoices.isFetching} onClick={() => void invoices.refetch()}>Try again</Button>
              </div>
            ) : invoices.isPending ? <p role="status" className="text-sm">Loading invoices…</p>
            : invoices.data.length ? (
              <div className="max-h-[50dvh] overflow-auto rounded-lg border">
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 bg-slate-100">
                    <tr>
                      <th scope="col" className="p-2">Bill</th>
                      <th scope="col" className="p-2">Date</th>
                      <th scope="col" className="p-2">Status</th>
                      <th scope="col" className="p-2 text-right">Total</th>
                      <th scope="col" className="p-2"><span className="sr-only">Select for refund</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {invoices.data.map(invoice => (
                      <tr key={invoice.id}>
                        <td className="p-2 font-medium">{invoiceLabel(invoice)}</td>
                        <td className="p-2">{invoice.sale_date}</td>
                        <td className="p-2 capitalize">{invoice.status}</td>
                        <td className="whitespace-nowrap p-2 text-right tabular-nums">Rs {formatMoney(Number(invoice.total))}</td>
                        <td className="p-2">
                          <Button type="button" size="sm" variant="outline" onClick={() => setViewedInvoice(invoice)}
                            aria-label={'Select invoice ' + invoiceLabel(invoice) + ' for refund'}
                            disabled={!invoiceCanBeRefunded(invoice)}>
                            Select
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p role="status" className="text-sm text-muted-foreground">
                {invoiceSearch ? 'No invoices match this bill reference.' : 'No synced invoices found.'}
              </p>
            )}
        </DialogContent>
      </Dialog>

      <Dialog open={shortcutDialog === 'customer'} onOpenChange={open => { if (!open) setShortcutDialog(null); }}>
        <DialogContent className="max-w-md" onCloseAutoFocus={focusSearchOnDialogClose}>
          <DialogHeader>
            <DialogTitle>Credit customer</DialogTitle>
            <DialogDescription>Choose the customer to use when you check out this bill on credit.</DialogDescription>
          </DialogHeader>
          <Select value={creditCustomerId} onValueChange={value => {
            setCreditCustomerId(value);
            setShortcutDialog(null);
          }} disabled={!creditCustomers.length}>
            <SelectTrigger aria-label="Credit customer"><SelectValue placeholder="Select customer" /></SelectTrigger>
            <SelectContent>{creditCustomers.map(item => (
              <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>
            ))}</SelectContent>
          </Select>
          {!creditCustomers.length && <p role="status" className="text-sm text-muted-foreground">No credit customers available.</p>}
          {creditCustomerId && <Button type="button" variant="outline" onClick={() => {
            clearCreditCustomer();
            setShortcutDialog(null);
          }}>Clear customer</Button>}
        </DialogContent>
      </Dialog>

      <Dialog open={parkedOpen} onOpenChange={setParkedOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Held Bills</DialogTitle>
            <DialogDescription>{hasDraft ? 'Hold or clear the current bill before resuming another.' : 'Choose a bill saved on this register. Review current prices and enter payment again.'}</DialogDescription>
          </DialogHeader>
          <div className="max-h-[55vh] space-y-3 overflow-y-auto">
            {parkedBills.length === 0 && <p className="text-sm text-muted-foreground">No held bills.</p>}
            {parkedBills.map(bill => (
              <div key={bill.id} className="flex items-center justify-between gap-4 rounded-lg border p-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">{bill.cart[0]?.product.name ?? bill.returnCart[0]?.product.name ?? 'Empty bottles'}</p>
                  <p className="text-sm text-muted-foreground">{new Date(bill.savedAt).toLocaleString()}</p>
                </div>
                <Button type="button" className="h-12" disabled={hasDraft || loading || charging || changingParkedBill} onClick={() => void changeParkedBill(bill)}>Resume</Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

    </div>
    {receiptToPrint && <RegisterReceiptPrint bill={receiptToPrint} />}
    </>
  );
}
