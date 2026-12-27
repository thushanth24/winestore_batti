import { useState, useEffect, useRef } from 'react';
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
import { AppUpdateButton } from '@/components/AppUpdateButton';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import {
  Banknote, Barcode, CheckCircle2, CloudOff, CreditCard, Hash, Layers3,
  LogOut, Minus, Plus, Recycle, RefreshCw, Scale, Split,
  Trash2, UserRound, Wallet, X,
} from 'lucide-react';
import {
  POS_QUEUE_CHANGED_EVENT,
  POS_HELD_COMMAND_APPLIED_EVENT,
  createOfflineOperation,
  submitPOSOperation,
  getPOSCache,
  getPOSQueueStatus,
  getQueuedStockDeltas,
  setPOSCache,
  syncPOSOperations,
  type OfflineOperationKind,
  type OfflinePOSBottle,
  type OfflinePOSItem,
} from '@/lib/offlinePos';
import { formatRegisterMoney, RegisterBillTable, RegisterReceiptPrint, type RegisterLine, type RegisterReceipt } from '@/components/pos/RegisterBill';
import { WINESTORE_RELEASE } from '@/lib/appRelease';
import { posCardTerminals, posCardTerminalLabels, type POSCardTerminal } from '@/lib/posCardTerminals';
import { drawerDate } from '@/lib/cashierDrawerDate';
import { displayName } from '@/lib/displayName';
import { addDiagnosticBreadcrumb, recordDiagnosticError } from '@/lib/deviceMonitoring';
import { getDeviceId } from '@/lib/deviceMonitoring';
import { drawerNeedsClosing, getCachedCashierSession } from '@/hooks/useCashierSession';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';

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
    <time dateTime={now.toISOString()} className="whitespace-nowrap text-xs font-semibold tabular-nums text-slate-700">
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
  current_stock: number;
}

interface BottlePrice {
  type: string;
  unit: string;
  price: number;
}

interface CartLine {
  product: Product;
  quantity: number;
}

type DiscountMode = 'amount' | 'percentage';

interface ParkedBill {
  id: string;
  savedAt: string;
  cart: CartLine[];
  returnCart: CartLine[];
  bottleQuantities: Record<string, number>;
  bottlePriceOverrides?: Record<string, number>;
  discount: string;
  discountPercentage?: string;
  creditCustomerId: string;
  saleType: 'cash' | 'credit';
  paymentMethod: 'cash' | 'card' | 'seylan' | 'dfcc' | 'split';
  creditRemainderMethod?: 'cash' | 'seylan' | 'dfcc';
  creditMode?: 'full' | 'partial';
}

interface CreditCustomerOption { id: string; name: string; outstanding_balance: number; credit_limit: number | null }

const MAX_BOTTLE_UNIT_PRICE = 99_999_999.99;
const MAX_CASH_TENDER = 9_999_999_999.99;
type CheckoutMethod = 'cash' | 'card' | 'split' | 'credit';

function discountInCents(totalCents: number, mode: DiscountMode, value: string) {
  const entered = Math.max(0, Number(value) || 0);
  if (mode === 'amount') return Math.round(entered * 100);
  const percentageHundredths = Math.round(entered * 100);
  return Math.round(Math.max(0, totalCents) * percentageHundredths / 10_000);
}

const paymentTiles = {
  cash: { icon: Banknote, style: 'bg-emerald-300 text-emerald-950 hover:bg-emerald-200 focus-visible:ring-emerald-300' },
  split: { icon: Split, label: 'Split', style: 'bg-violet-200 text-violet-950 hover:bg-violet-100 focus-visible:ring-violet-200' },
  credit: { icon: Wallet, label: 'Credit', style: 'bg-amber-200 text-amber-950 hover:bg-amber-100 focus-visible:ring-amber-200' },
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
  const [bottleQuantities, setBottleQuantities] = useState<Record<string, number>>({});
  const [bottlePriceOverrides, setBottlePriceOverrides] = useState<Record<string, number>>({});
  const [searchTerm, setSearchTerm] = useState('');
  const [scanMessage, setScanMessage] = useState('');
  const [selectedBillLine, setSelectedBillLine] = useState<string | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [returnCart, setReturnCart] = useState<CartLine[]>([]);
  const [damageCart, setDamageCart] = useState<CartLine[]>([]);
  const [entryMode, setEntryMode] = useState<'sale' | 'return' | 'damage'>('sale');
  const [lastReceipt, setLastReceipt] = useState<RegisterReceipt | null>(null);
  const [loading, setLoading] = useState(true);
  const [catalogRefreshFailed, setCatalogRefreshFailed] = useState(false);
  const [charging, setCharging] = useState(false);
  const [saleType, setSaleType] = useState<'cash' | 'credit'>('cash');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'card' | 'split'>('cash');
  const [creditCustomers, setCreditCustomers] = useState<CreditCustomerOption[]>([]);
  const [creditCustomerId, setCreditCustomerId] = useState('');
  const [creditMode, setCreditMode] = useState<'full' | 'partial'>('full');
  const [creditPortion, setCreditPortion] = useState('');
  const [creditRemainderMethod, setCreditRemainderMethod] = useState<'cash' | 'seylan' | 'dfcc'>('cash');
  const [registerPanel, setRegisterPanel] = useState<'payment' | 'discount' | 'bottles' | null>(null);
  const [entryDraft, setEntryDraft] = useState('');
  const [bottlePadTarget, setBottlePadTarget] = useState<{ bottle: BottlePrice; field: 'quantity' | 'price' } | null>(null);
  const [splitCash, setSplitCash] = useState('');
  const [selectedCardTerminal, setSelectedCardTerminal] = useState<POSCardTerminal | null>(null);
  const [discount, setDiscount] = useState<{ mode: DiscountMode; value: string }>({ mode: 'amount', value: '' });
  const [discountEntryMode, setDiscountEntryMode] = useState<DiscountMode>('amount');
  const registerEntryOpen = registerPanel !== null || !!drawerPanel;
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
  const invoices = useQuery({
    queryKey: ['register-old-invoices', cashierId],
    enabled: shortcutDialog === 'invoices' && isOnline && Boolean(cashierId),
    queryFn: async ({ signal }) => {
      if (!cashierId) return [];
      const { data, error } = await supabase.from('sale_transactions')
        .select('id,bill_reference,sale_date,total,status')
        .eq('cashier_id', cashierId).in('kind', ['sale', 'return', 'exchange', 'bottle_purchase'])
        .order('created_at', { ascending: false }).order('id').limit(30).abortSignal(signal);
      if (error) throw error;
      return data;
    },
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
      const queuedStockDeltas = await getQueuedStockDeltas();
      const nextProducts = products.map((product) => ({
        ...product,
        current_stock: product.current_stock + (queuedStockDeltas.get(product.id) || 0),
      }));
      setProducts(nextProducts);
      setCatalogRefreshFailed(false);
      if (refreshDraft) {
        const productsById = new Map(nextProducts.map(product => [product.id, product]));
        const refreshLines = (lines: typeof cart) => lines.map(line => ({
          ...line, product: productsById.get(line.product.id) ?? line.product,
        }));
        setCart(refreshLines);
        setReturnCart(refreshLines);
      }
      setPOSCache('products', nextProducts).catch(console.error);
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
    try {
      const { data, error } = await supabase.rpc<BottlePrice>('pos_get_bottle_prices', {});
      if (error) throw error;
      const nextPrices = data || [];
      setBottlePrices(nextPrices);
      setPOSCache('bottle-prices', nextPrices).catch(console.error);
    } catch (error) {
      console.error('Error fetching bottle prices:', error);
      const cachedPrices = await getPOSCache<BottlePrice[]>('bottle-prices');
      if (cachedPrices) {
        setBottlePrices(cachedPrices);
      } else {
        toast({ title: 'Error', description: 'No cached empty-bottle prices are available', variant: 'destructive' });
      }
    }
  };

  const findByScan = (code: string) =>
    products.find((p) => p.barcode === code || p.sku === code);

  const submitCode = () => {
    const code = searchTerm.trim();
    if (!code || loading || charging || needsClosing) return;
    const match = findByScan(code);
    if (!match) {
      setScanMessage('No item matches this barcode or SKU.');
      scanCompleteRef.current = true;
      return;
    }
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

  const clearSearch = () => {
    setSearchTerm('');
    setScanMessage('');
    scanCompleteRef.current = false;
    searchInputRef.current?.focus();
  };

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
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
  const refocusSearch = () => {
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
  };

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
  }, []);

  // On close a Radix dialog restores focus to the button that opened it, and
  // refocusSearch can't take over because the dialog is still mounted for its
  // exit animation. Claim the restore instead so the next scan lands.
  const focusSearchOnDialogClose = (event: Event) => {
    event.preventDefault();
    searchInputRef.current?.focus();
  };

  const addToCart = (product: Product) => {
    if (entryMode === 'sale' && product.pos_bottle_unit_price === undefined) {
      toast({ title: 'Bottle charges unavailable', description: 'Retry item data once the register is online.', variant: 'destructive' });
      return;
    }
    const returnedQuantity = returnCart.find((line) => line.product.id === product.id)?.quantity || 0;
    const otherOutgoingQuantity = entryMode === 'damage'
      ? cart.find((line) => line.product.id === product.id)?.quantity || 0
      : damageCart.find((line) => line.product.id === product.id)?.quantity || 0;
    const availableStock = product.current_stock + returnedQuantity - otherOutgoingQuantity;
    if (entryMode !== 'return' && availableStock <= 0) {
      toast({ title: 'Out of stock', description: `${product.name} has no stock available`, variant: 'destructive' });
      return;
    }
    const setTargetCart = entryMode === 'sale' ? setCart : entryMode === 'return' ? setReturnCart : setDamageCart;
    setTargetCart((prev) => {
      const existing = prev.find((l) => l.product.id === product.id);
      if (existing) {
        if (entryMode !== 'return' && existing.quantity >= availableStock) {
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

  const canReduceReturn = (product: Product, quantity: number) => {
    const purchaseQuantity = cart.find(line => line.product.id === product.id)?.quantity ?? 0;
    if (purchaseQuantity <= product.current_stock + Math.max(0, quantity)) return true;
    toast({ title: 'Return is used in this exchange', description: `Reduce the purchased quantity of ${product.name} first`, variant: 'destructive' });
    return false;
  };

  const changeQuantity = (productId: string, delta: number, target: 'sale' | 'return' | 'damage' = entryMode) => {
    const setTargetCart = target === 'sale' ? setCart : target === 'return' ? setReturnCart : setDamageCart;
    setTargetCart((prev) =>
      prev
        .map((l) => {
          if (l.product.id !== productId) return l;
          const nextQty = l.quantity + delta;
          const returnedQuantity = returnCart.find((line) => line.product.id === productId)?.quantity || 0;
          const otherOutgoingQuantity = target === 'damage'
            ? cart.find((line) => line.product.id === productId)?.quantity || 0
            : damageCart.find((line) => line.product.id === productId)?.quantity || 0;
          const availableStock = l.product.current_stock + returnedQuantity - otherOutgoingQuantity;
          if (target !== 'return' && nextQty > 0 && nextQty > availableStock) {
            toast({ title: 'Stock limit reached', description: `Only ${availableStock} of ${l.product.name} available`, variant: 'destructive' });
            return l;
          }
          if (target === 'return' && !canReduceReturn(l.product, nextQty)) return l;
          return { ...l, quantity: nextQty };
        })
        .filter((l) => l.quantity > 0)
    );
  };

  const resetRegisterPanel = () => {
    setRegisterPanel(null);
    setEntryDraft('');
    setBottlePadTarget(null);
    setSplitCash('');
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
    openRegisterPanel('payment');
    setSaleType(method === 'credit' ? 'credit' : 'cash');
    if (method !== 'credit') setPaymentMethod(method);
  };

  const chooseCardTerminal = (terminal: POSCardTerminal) => {
    if (registerPanel !== 'payment' || paymentMethod !== 'split' || saleType !== 'cash') openPayment('card');
    setSelectedCardTerminal(terminal);
  };

  const clearCart = () => {
    resetRegisterPanel();
    clearSearch();
    setSelectedBillLine(null);
    setCart([]);
    setReturnCart([]);
    setDamageCart([]);
    setEntryMode('sale');
    setDiscount({ mode: 'amount', value: '' });
    setSaleType('cash');
    setPaymentMethod('cash');
    setCreditMode('full');
    setCreditPortion('');
    setCreditRemainderMethod('cash');
    setCreditCustomerId('');
    setBottleQuantities({});
    setBottlePriceOverrides({});
  };

  const bottleKey = (bottle: Pick<BottlePrice, 'type' | 'unit'>) => `${bottle.type}::${bottle.unit}`;
  const bottleUnitPrice = (bottle: BottlePrice) => bottlePriceOverrides[bottleKey(bottle)] ?? Number(bottle.price);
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
    (sum, { product, quantity }) => sum + quantity * (Number(product.price) + (product.pos_bottle_unit_price ?? 0)),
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
        const refreshLines = (lines: CartLine[]) => lines.map(line => {
          const product = products.find(item => item.id === line.product.id);
          if (!product) throw new Error(`${line.product.name} is no longer available in the catalog.`);
          return { ...line, product };
        });
        const nextCart = refreshLines(bill.cart);
        if (nextCart.some(line => line.product.pos_bottle_unit_price === undefined)) {
          throw new Error('Connect this register to refresh bottle charges before resuming this bill.');
        }
        const inactive = nextCart.find(line => line.product.is_active === false);
        if (inactive) throw new Error(`${inactive.product.name} is no longer available for sale.`);
        const nextReturns = refreshLines(bill.returnCart);
        if (Object.keys(bill.bottleQuantities).some(key => bill.bottleQuantities[key] > 0 && !bottlePrices.some(item => bottleKey(item) === key))) {
          throw new Error('An empty-bottle price on this bill is no longer available.');
        }
        await updateParkedBills(bills => {
          if (!bills.some(item => item.id === bill.id)) throw new Error('This bill has already been resumed.');
          return bills.filter(item => item.id !== bill.id);
        });
        clearCart();
        setCart(nextCart);
        setReturnCart(nextReturns);
        setBottleQuantities(bill.bottleQuantities);
        setBottlePriceOverrides(bill.bottlePriceOverrides ?? {});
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
          id: crypto.randomUUID(), savedAt: new Date().toISOString(), cart, returnCart, bottleQuantities, bottlePriceOverrides,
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

  const isEvenBottleExchange =
    (cart.length > 0 || returnCart.length > 0 || bottleCredit > 0) && Math.abs(cartTotal) <= 0.005;
  // Empties handed over with nothing bought: the shop pays cash out instead of
  // taking it in, so the panel becomes a payout rather than a bill.
  const payoutOnly = cart.length === 0 && returnCart.length === 0 && bottleCredit > 0;
  const cashSettlement = hasBill && cartTotal <= 0;
  const showPaymentMethods = entryMode !== 'damage' && !payoutOnly && !cashSettlement;
  const refundDue = cartTotal < 0;
  const damageTotal = damageCart.reduce((sum, line) => sum + line.quantity * Number(line.product.price), 0);
  const payableAmount = Number(cartTotal.toFixed(2));
  const splitCashAmount = Number(splitCash);
  const validSplitCash = splitCashAmount > 0
    && splitCashAmount < payableAmount
    && isNumberDraft(splitCash)
    && Number(splitCashAmount.toFixed(2)) === splitCashAmount;
  const splitCardAmount = validSplitCash ? Number((payableAmount - splitCashAmount).toFixed(2)) : null;
  const creditPart = Number(creditPortion);
  const validCreditPart = creditPart > 0 && creditPart < cartTotal && isNumberDraft(creditPortion) && Number(creditPart.toFixed(2)) === creditPart;
  const creditRemainder = validCreditPart ? Number((cartTotal - creditPart).toFixed(2)) : null;

  const formatMoney = formatRegisterMoney;
  const toBillLine = ({ product, quantity }: CartLine, kind: 'sale' | 'return' | 'damage'): RegisterLine => ({
    key: product.id, code: product.barcode || product.sku, kind, name: product.name,
    unitPrice: Number(product.price), quantity,
    bottleUnitPrice: kind === 'sale' ? product.pos_bottle_unit_price : undefined,
  });
  const billLines: RegisterLine[] = entryMode === 'damage'
    ? damageCart.map(line => toBillLine(line, 'damage'))
    : [
      ...cart.map(line => toBillLine(line, 'sale')),
      ...returnCart.map(line => toBillLine(line, 'return')),
      ...selectedBottles.map(bottle => ({
        key: bottleKey(bottle), code: '', name: bottle.type + ' ' + bottle.unit,
        kind: 'bottle' as const, unitPrice: bottle.unit_price, quantity: bottle.quantity,
      })),
    ];
  const selectedLineIndex = billLines.findIndex(line => selectedBillLine === line.kind + ':' + line.key);
  const selectedLine = billLines[selectedLineIndex];
  const customer = creditCustomers.find(item => item.id === creditCustomerId);

  const adjustBillLine = (line: RegisterLine, delta: number) => {
    if (line.kind === 'bottle') {
      setBottleQuantities(values => ({ ...values, [line.key]: Math.max(0, Math.min(99999, (values[line.key] ?? 0) + delta)) }));
    } else {
      changeQuantity(line.key, delta, line.kind);
    }
  };

  const voidBillLine = (line: RegisterLine) => {
    if (line.kind === 'return') {
      const returned = returnCart.find(item => item.product.id === line.key);
      if (!returned || !canReduceReturn(returned.product, 0)) return;
    }

    adjustBillLine(line, -line.quantity);
    const adjacentLine = billLines[selectedLineIndex + 1] ?? billLines[selectedLineIndex - 1];
    setSelectedBillLine(adjacentLine ? adjacentLine.kind + ':' + adjacentLine.key : null);
  };

  const pendingReferenceId = lastReceipt && !lastReceipt.billReference ? lastReceipt.id : null;
  useEffect(() => {
    if (!pendingReferenceId || profile?.role !== 'staff' || !isOnline || syncingQueue) return;
    const request = new AbortController();
    void supabase.from('sale_transactions').select('bill_reference')
      .eq('client_operation_id', pendingReferenceId).abortSignal(request.signal).maybeSingle()
      .then(({ data }) => {
        if (request.signal.aborted || typeof data?.bill_reference !== 'string') return;
        setLastReceipt(receipt => receipt?.id === pendingReferenceId
          ? { ...receipt, billReference: data.bill_reference, synced: true }
          : receipt);
      });
    return () => request.abort();
  }, [pendingReferenceId, profile?.role, isOnline, syncingQueue]);

  const latestBillReference = lastReceipt && drawerDate(new Date(lastReceipt.date)) === drawerDate()
    ? lastReceipt.billReference ?? (lastReceipt.synced ? '—' : 'Awaiting sync')
    : '—';

  const rememberSubmittedBill = (
    result: Pick<RegisterReceipt, 'id' | 'date' | 'terminalId' | 'synced'>,
    payments: RegisterReceipt['payments'],
    customerId: string | null,
    cashTendered: number | null = null,
  ) => {
    setLastReceipt({
      ...result, clerk: displayName(profile?.full_name, 'Cashier'), lines: billLines, payments,
      discount: discountAmount, total: cartTotal, cashTendered,
      customer: creditCustomers.find(item => item.id === customerId)?.name ?? null,
    });
  };

  const applyLocalStockMovement = (
    kind: OfflineOperationKind,
    items: OfflinePOSItem[],
    returnItems: OfflinePOSItem[] = []
  ) => {
    if (kind === 'bottle_purchase') return;
    const quantities = new Map<string, number>();
    for (const item of items) {
      quantities.set(item.product_id, (quantities.get(item.product_id) || 0) + (kind === 'return' ? item.quantity : -item.quantity));
    }
    for (const item of returnItems) {
      quantities.set(item.product_id, (quantities.get(item.product_id) || 0) + item.quantity);
    }
    setProducts((currentProducts) => {
      const nextProducts = currentProducts.map((product) => {
        const quantity = quantities.get(product.id);
        if (!quantity) return product;
        return {
          ...product,
          current_stock: product.current_stock + quantity,
        };
      });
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
    payments: Array<{ method: 'cash' | 'seylan' | 'dfcc' | 'credit'; amount: number }> = [],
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
  }: { cardTerminal?: 'seylan' | 'dfcc'; cashTendered?: number } = {}) => {
    if (needsClosing || charging || (cart.length === 0 && returnCart.length === 0)) return;
    const inactive = cart.find(line => products.find(product => product.id === line.product.id)?.is_active === false);
    if (inactive) {
      toast({ title: 'Product unavailable', description: `Remove ${inactive.product.name} from the bill before completing the sale.`, variant: 'destructive' });
      return;
    }
    const isCashPayment = cartTotal > 0 && saleType === 'cash' && paymentMethod === 'cash';
    const effectiveCashAmount = isCashPayment ? cashTendered ?? null : null;
    if (isCashPayment && (effectiveCashAmount === null || !Number.isFinite(effectiveCashAmount)
      || effectiveCashAmount > MAX_CASH_TENDER || effectiveCashAmount < payableAmount
      || Number(effectiveCashAmount.toFixed(2)) !== effectiveCashAmount)) {
      toast({ title: 'Enter enough cash to cover the total', variant: 'destructive' });
      return;
    }
    setCharging(true);
    try {
      const items: OfflinePOSItem[] = cart.map((l) => ({
        product_id: l.product.id,
        quantity: l.quantity,
        unit_price: l.product.price,
        bottle_unit_price: l.product.pos_bottle_unit_price,
      }));
      const returnItems: OfflinePOSItem[] = returnCart.map((l) => ({
        product_id: l.product.id,
        quantity: l.quantity,
        unit_price: l.product.price,
      }));

      if (cartTotal > 0 && saleType === 'credit') {
        if (!creditCustomerId) throw new Error('Select a credit customer.');
        if (creditMode === 'partial' && creditRemainder === null) throw new Error('Enter a credit portion below the bill total.');
      }
      const settlement = cartTotal === 0 ? [] : cartTotal < 0
        ? [{ method: 'cash' as const, amount: Number(cartTotal.toFixed(2)) }]
        : saleType === 'credit'
        ? creditMode === 'partial' && creditRemainder !== null
          ? [{ method: 'credit' as const, amount: creditPart }, { method: creditRemainderMethod, amount: creditRemainder }]
          : [{ method: 'credit' as const, amount: Number(cartTotal.toFixed(2)) }]
        : paymentMethod === 'split' && cardTerminal && splitCardAmount !== null
          ? [{ method: 'cash' as const, amount: splitCashAmount }, { method: cardTerminal, amount: splitCardAmount }]
          : [{ method: cardTerminal ?? 'cash' as const, amount: Number(cartTotal.toFixed(2)) }];
      if (cartTotal > 0 && saleType === 'cash' && paymentMethod !== 'cash' && !cardTerminal) {
        throw new Error('Select the card terminal used for this payment.');
      }
      if (cartTotal > 0 && saleType === 'cash' && paymentMethod === 'split' && splitCardAmount === null) {
        throw new Error('Enter a cash portion greater than zero and below the total.');
      }
      const selectedCustomerId = cartTotal > 0 && saleType === 'credit' ? creditCustomerId : null;
      const result = await saveCashOperation(
          returnItems.length > 0 ? 'exchange' : 'sale',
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
            ? isEvenBottleExchange ? 'Exchange completed' : refundDue ? 'Refund recorded' : 'Sale completed'
            : 'Bill awaiting sync',
          description: result.synced
            ? `Rs${formatMoney(Math.abs(cartTotal))}`
            : `Saved on this register. ${result.remaining} queued.`,
          duration: 1200,
        });
        rememberSubmittedBill(result, settlement, selectedCustomerId, effectiveCashAmount);
        clearCart();
        return;
    } catch (error: unknown) {
      void recordDiagnosticError(error, { source: 'pos-credit-sale', queueCount: queuedCount }).catch(() => undefined);
      const message = error instanceof Error ? error.message : String(error);
      toast({ title: 'Sale failed', description: message, variant: 'destructive' });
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
    setEntryDraft(String(field === 'price' ? bottleUnitPrice(bottle) : bottleQuantities[bottleKey(bottle)] || 0));
  };

  const finishBottleField = () => {
    if (!bottlePadTarget) {
      resetRegisterPanel();
      return;
    }
    const key = bottleKey(bottlePadTarget.bottle);
    if (bottlePadTarget.field === 'price') {
      const price = Number(entryDraft);
      if (!isNumberDraft(entryDraft) || price <= 0 || price > MAX_BOTTLE_UNIT_PRICE || !Number.isFinite(price)) {
        toast({ title: 'Invalid bottle price', description: `Enter a unit price between Rs 0.01 and Rs ${formatMoney(MAX_BOTTLE_UNIT_PRICE)}.`, variant: 'destructive' });
        return;
      }
      setBottlePriceOverrides(previous => ({ ...previous, [key]: price }));
    } else {
      const quantity = Math.min(99999, Number(entryDraft) || 0);
      setBottleQuantities(previous => ({ ...previous, [key]: quantity }));
    }
    setBottlePadTarget(null);
    setEntryDraft('');
  };

  const discountEntryValue = Number(entryDraft);
  const validDiscountEntry = isNumberDraft(entryDraft) && Number.isFinite(discountEntryValue)
    && (discountEntryMode === 'amount' || discountEntryValue <= 100);
  const draftDiscountCents = discountInCents(subtotalCents, discountEntryMode, entryDraft);
  const draftAppliedCents = Math.min(draftDiscountCents, maxDiscountCents);

  const openDiscount = () => {
    if (registerPanel === 'discount') return;
    setDiscountEntryMode(discount.mode);
    openRegisterPanel('discount', discount.value);
  };

  const applyDiscount = () => {
    if (charging || !validDiscountEntry) return;
    const value = discountEntryMode === 'percentage' ? discountEntryValue : draftAppliedCents / 100;
    setDiscount({ mode: value > 0 ? discountEntryMode : 'amount', value: value > 0 ? value.toFixed(2) : '' });
    if (draftDiscountCents > maxDiscountCents) {
      toast({ title: 'Discount adjusted', description: `The maximum discount for this bill is Rs ${formatMoney(maxDiscountCents / 100)}.` });
    }
    resetRegisterPanel();
  };

  const checkoutMethod: CheckoutMethod = saleType === 'credit' ? 'credit' : paymentMethod;
  const tendered = Number(entryDraft);
  const billPaid = registerPanel !== 'payment' ? 0
    : checkoutMethod === 'cash' ? tendered : checkoutMethod === 'split' ? splitCashAmount : 0;
  const changeDue = registerPanel === 'payment' && checkoutMethod === 'cash'
    ? Math.max(0, Math.round((tendered - payableAmount) * 100) / 100) : 0;
  const validTender = isNumberDraft(entryDraft) && tendered >= payableAmount && tendered <= MAX_CASH_TENDER;
  const checkoutReady = !needsClosing && !charging && hasBill && payableAmount > 0 &&
    (checkoutMethod === 'cash' ? validTender : isOnline && (checkoutMethod === 'credit'
      ? !!creditCustomerId && (creditMode === 'full' || validCreditPart)
      : !!selectedCardTerminal && (checkoutMethod === 'card' || validSplitCash)));
  const paymentField: RegisterNumberField | null = checkoutMethod === 'cash'
    ? { label: 'Cash received', value: entryDraft, onChange: setEntryDraft }
    : checkoutMethod === 'split'
    ? { label: 'Cash portion', value: splitCash, onChange: setSplitCash }
    : checkoutMethod === 'credit' && creditMode === 'partial'
    ? { label: 'Credit portion', value: creditPortion, onChange: setCreditPortion }
    : null;
  const bottleField: RegisterNumberField | null = bottlePadTarget
    ? { label: bottlePadTarget.field === 'price' ? 'Bottle unit price' : 'Bottle quantity', value: entryDraft,
      onChange: setEntryDraft, integerOnly: bottlePadTarget.field === 'quantity' }
    : null;
  const numberField = drawerPanel ? drawerPanel.field : registerPanel === 'payment' ? paymentField
    : registerPanel === 'discount' ? {
      label: discountEntryMode === 'percentage' ? 'Discount percentage (%)' : 'Discount amount (Rs)',
      value: entryDraft, onChange: setEntryDraft,
    }
    : registerPanel === 'bottles' ? bottleField : null;
  const actionTitle = drawerPanel?.label ?? (registerPanel === 'payment' ? {
    cash: 'Cash payment', card: selectedCardTerminal ? posCardTerminalLabels[selectedCardTerminal] + ' card payment' : 'Card payment',
    split: 'Split payment', credit: 'Credit sale',
  }[checkoutMethod] : registerPanel === 'discount' ? 'Bill discount' : 'Empty bottles');
  const confirmPayment = () => {
    if (!checkoutReady) return;
    void handleCompleteSale(checkoutMethod === 'cash' ? { cashTendered: tendered } : { cardTerminal: selectedCardTerminal ?? undefined });
  };
  const keypadConfirm = drawerPanel?.submit ?? (registerPanel === 'payment' ? confirmPayment
    : registerPanel === 'discount' ? applyDiscount : registerPanel === 'bottles' ? finishBottleField : submitCode);
  const keypadConfirmLabel = drawerPanel?.confirmLabel ?? (registerPanel === 'payment'
    ? checkoutMethod === 'credit' ? 'Confirm credit sale' : 'Complete sale'
    : registerPanel === 'discount' ? 'Apply discount' : registerPanel === 'bottles'
    ? bottlePadTarget?.field === 'price' ? 'Set bottle price' : bottlePadTarget ? 'Set bottle quantity' : 'Done'
    : 'Enter item code');
  const registerBusy = charging || !!drawerPanel?.busy;
  const keypadConfirmDisabled = drawerPanel ? !drawerPanel.canSubmit : registerPanel === 'payment' ? !checkoutReady
    : registerPanel === 'discount' ? charging || !validDiscountEntry
    : registerPanel === 'bottles' ? charging
    : !searchTerm.trim() || loading || charging || needsClosing;
  const registerActions = cashDrawerAction?.(hasDraft || registerBusy, resetRegisterPanel, registerBusy || registerPanel !== null);
  const billActionsDisabled = registerBusy || registerEntryOpen;
  const lookupOpen = shortcutDialog === 'plu';
  const lookupQuery = lookupTerm.trim().toLowerCase();
  const lookupMatches = lookupOpen ? products.filter(product => (
    (entryMode !== 'sale' || product.is_active !== false) &&
    (product.sku.toLowerCase().includes(lookupQuery) || product.barcode?.toLowerCase().includes(lookupQuery))
  )).slice(0, 50) : [];

  const renderNumberField = (field: RegisterNumberField, id: string) => (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{field.label}</Label>
      <Input id={id} inputMode={field.integerOnly ? 'numeric' : 'decimal'} autoComplete="off"
        className="h-11 border-indigo-200 bg-white font-mono text-base" value={field.value} disabled={registerBusy}
        onChange={event => {
          const value = event.target.value;
          if (isNumberDraft(value, field.integerOnly)) field.onChange(value === '.' ? '0.' : value);
        }} />
    </div>
  );

  return (
    <>
    <div className="flex min-h-dvh w-full flex-col bg-gradient-to-br from-sky-50 via-slate-100 to-indigo-100/80 text-slate-900 lg:h-dvh lg:overflow-hidden print:hidden">
      {needsClosing && (
        <p role="status" className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-900">
          Close the previous day’s drawer and enter the counted cash before starting today’s sales.
        </p>
      )}

      <main className="grid min-h-0 flex-1 gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)] xl:gap-4 xl:p-4">
        <section aria-label="Current bill" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-indigo-100 bg-white shadow-[0_16px_40px_-24px_rgba(30,41,59,0.42)]">
          <div className="border-b border-indigo-100/80 bg-gradient-to-br from-white via-white to-indigo-50/70 px-3 pb-3 pt-3 sm:px-4">
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
              {[
                { label: 'Last bill reference', icon: Hash, tone: 'border-slate-200 bg-slate-50 text-slate-600', value: latestBillReference },
                { label: 'Customer', icon: UserRound, tone: 'border-violet-100 bg-violet-50 text-violet-700', value: customer?.name || 'Walk-in' },
                { label: 'Quantity', icon: Layers3, tone: 'border-sky-100 bg-sky-50 text-sky-800', value: billLines.reduce((sum, line) => sum + line.quantity, 0).toLocaleString() },
                { label: entryMode === 'damage' ? 'Damage value' : 'Total',
                  icon: Wallet, tone: 'border-indigo-700 bg-gradient-to-br from-indigo-700 to-violet-700 text-white', emphasized: true,
                  value: 'Rs ' + formatMoney(entryMode === 'damage' ? damageTotal : cartTotal) },
                { label: 'Paid', icon: CheckCircle2, tone: 'border-emerald-100 bg-emerald-50 text-emerald-800',
                  value: entryMode === 'damage' ? '—' : 'Rs ' + formatMoney(billPaid), live: true },
                { label: 'Balance', icon: Scale, tone: 'border-amber-100 bg-amber-50 text-amber-800',
                  value: entryMode === 'damage' ? '—' : 'Rs ' + formatMoney(changeDue), live: true },
              ].map(stat => (
                <div key={stat.label} className={`min-w-0 rounded-xl border px-2.5 py-2.5 ${stat.tone}`}>
                  <dt className={`flex items-center gap-1.5 text-xs font-semibold ${stat.emphasized ? 'text-indigo-100' : ''}`}>
                    <stat.icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {stat.label}
                  </dt>
                  <dd className={`mt-1 truncate text-[0.94rem] font-bold tabular-nums ${stat.emphasized ? 'text-white' : 'text-slate-950'}`}
                    title={stat.value} aria-live={stat.live ? 'polite' : undefined}>{stat.value}</dd>
                </div>
              ))}
            </dl>
            {customer && (
              <p className="mt-2 text-sm text-slate-600">
                Credit balance: Rs {formatMoney(Number(customer.outstanding_balance))}
                {customer.credit_limit !== null && <> · Limit: Rs {formatMoney(Number(customer.credit_limit))}</>}
              </p>
            )}
          </div>

          <RegisterBillTable
            lines={billLines}
            discount={entryMode === 'damage' ? undefined : {
              amount: discountAmount,
              percentage: discount.mode === 'percentage' ? Number(discount.value) : undefined,
            }}
            selectedKey={selectedBillLine}
            onSelect={line => setSelectedBillLine(line.kind + ':' + line.key)}
            onAdjust={adjustBillLine}
            onVoid={voidBillLine}
            busy={billActionsDisabled}
            emptyMessage={loading ? 'Loading item data…' : 'Scan a barcode or enter an SKU to add an item.'}
          />

          <div className="shrink-0 space-y-3 border-t border-indigo-100 bg-slate-50/70 p-3 sm:px-4 lg:max-h-[65dvh] lg:overflow-y-auto">
            {!loading && (catalogRefreshFailed || (!isOnline && products.length === 0)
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

            {registerEntryOpen ? (
              <section aria-labelledby="register-action-title" className="max-h-[42dvh] space-y-3 overflow-y-auto rounded-xl border border-indigo-200 bg-indigo-50/70 p-3">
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
                            <SelectTrigger id="pos-credit-customer" className="bg-white"><SelectValue placeholder="Select customer" /></SelectTrigger>
                            <SelectContent>{creditCustomers.map(customer => (
                              <SelectItem key={customer.id} value={customer.id}>{customer.name} (Rs {formatMoney(Number(customer.outstanding_balance))} due)</SelectItem>
                            ))}</SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="pos-credit-mode">Credit type</Label>
                          <Select value={creditMode} onValueChange={(value: typeof creditMode) => setCreditMode(value)} disabled={charging}>
                            <SelectTrigger id="pos-credit-mode" className="bg-white"><SelectValue /></SelectTrigger>
                            <SelectContent><SelectItem value="full">Full credit</SelectItem><SelectItem value="partial">Part credit</SelectItem></SelectContent>
                          </Select>
                        </div>
                        {creditMode === 'partial' && (
                          <div className="space-y-1.5">
                            <Label htmlFor="pos-credit-method">Pay remainder by</Label>
                            <Select value={creditRemainderMethod} onValueChange={(value: typeof creditRemainderMethod) => setCreditRemainderMethod(value)} disabled={charging}>
                              <SelectTrigger id="pos-credit-method" className="bg-white"><SelectValue /></SelectTrigger>
                              <SelectContent>
                                <SelectItem value="cash">Cash</SelectItem>
                                {posCardTerminals.map(terminal => <SelectItem key={terminal.method} value={terminal.method}>{terminal.label}</SelectItem>)}
                              </SelectContent>
                            </Select>
                          </div>
                        )}
                      </div>
                    )}
                    {paymentField && renderNumberField(paymentField, 'pos-payment-number')}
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
                    {(checkoutMethod === 'card' || checkoutMethod === 'split') && (
                      <>
                        <p className="text-sm text-slate-700" aria-live="polite">
                          {checkoutMethod === 'split' && splitCardAmount === null ? 'Enter a cash portion below the bill total.'
                            : !selectedCardTerminal ? 'Select DFCC or HNB in the payment buttons.'
                            : 'Charge Rs ' + formatMoney(checkoutMethod === 'card' ? payableAmount : splitCardAmount ?? 0) +
                              ' on the ' + posCardTerminalLabels[selectedCardTerminal] + ' terminal.'}
                        </p>
                      </>
                    )}
                  </>
                ) : registerPanel === 'discount' ? (
                  <>
                    <div className="grid grid-cols-2 gap-2" role="group" aria-label="Discount type">
                      {(['amount', 'percentage'] as const).map(mode => (
                        <Button key={mode} type="button" variant={discountEntryMode === mode ? 'default' : 'outline'}
                          className="h-auto min-h-11 whitespace-normal px-2"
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
                ) : (
                  <>
                    {bottlePadTarget && bottleField && (
                      <div className="rounded-lg border border-indigo-200 p-2">
                        <p className="mb-1 text-sm font-semibold">{bottlePadTarget.bottle.type} {bottlePadTarget.bottle.unit}</p>
                        {renderNumberField(bottleField, 'pos-bottle-number')}
                      </div>
                    )}
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {bottlePrices.map(bottle => {
                        const key = bottleKey(bottle);
                        const qty = bottleQuantities[key] || 0;
                        const label = bottle.type + ' ' + bottle.unit;
                        return (
                          <div className="rounded-lg border border-slate-200 bg-white p-2" key={key}>
                            <p className="mb-1 text-sm font-semibold">{label}</p>
                            <div className="flex flex-wrap items-center gap-1">
                              <Button type="button" size="sm" variant="outline" aria-label={'Edit price for ' + label}
                                aria-pressed={bottlePadTarget?.field === 'price' && bottleKey(bottlePadTarget.bottle) === key}
                                onClick={() => chooseBottleField(bottle, 'price')}>Rs {formatMoney(bottleUnitPrice(bottle))}</Button>
                              <Button type="button" size="sm" variant="ghost" aria-label={'Remove one ' + label} disabled={!qty}
                                onClick={() => setBottleQuantities(values => ({ ...values, [key]: Math.max(0, (values[key] ?? 0) - 1) }))}><Minus /></Button>
                              <Button type="button" size="sm" variant="outline" aria-label={'Set quantity for ' + label}
                                aria-pressed={bottlePadTarget?.field === 'quantity' && bottleKey(bottlePadTarget.bottle) === key}
                                onClick={() => chooseBottleField(bottle, 'quantity')}>{qty}</Button>
                              <Button type="button" size="sm" variant="ghost" aria-label={'Add one ' + label} disabled={qty >= 99999}
                                onClick={() => setBottleQuantities(values => ({ ...values, [key]: Math.min(99999, (values[key] ?? 0) + 1) }))}><Plus /></Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </section>
            ) : (
            <form className="space-y-2 rounded-xl border border-teal-200 bg-gradient-to-r from-teal-50 to-cyan-50/60 px-2.5 py-2.5 sm:px-3" onSubmit={event => { event.preventDefault(); submitCode(); }}>
              <Label htmlFor="register-code" className="flex items-center gap-2 font-bold text-teal-950">
                <Barcode className="h-4 w-4 text-teal-700" /> Barcode or SKU
              </Label>
              <div className="flex flex-wrap gap-2 sm:flex-nowrap">
                <div className="relative min-w-[9rem] flex-1">
                  <Input
                    id="register-code"
                    ref={searchInputRef}
                    autoFocus
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    placeholder="Scan or enter item code"
                    value={searchTerm}
                    onChange={handleSearchChange}
                    onBlur={refocusSearch}
                    aria-describedby={scanMessage ? 'register-scan-message' : undefined}
                    className="h-11 rounded-lg border-teal-200 bg-white font-mono text-base text-slate-950 placeholder:text-slate-500 focus-visible:border-teal-600 focus-visible:ring-teal-600"
                  />
                </div>
                <Button type="button" variant="outline" className="h-11 gap-1.5 rounded-lg border-teal-200 bg-white px-3 text-teal-950 hover:border-teal-400 hover:bg-teal-100 hover:text-teal-950" disabled={!searchTerm} onClick={clearSearch}><X /> Clear code</Button>
                <Button type="submit" className="h-11 gap-1.5 rounded-lg bg-teal-700 px-3 text-white hover:bg-teal-800" disabled={!searchTerm.trim() || loading || charging || needsClosing}><Plus /> Add item</Button>
              </div>
              {scanMessage && <p id="register-scan-message" role="status" className="text-sm font-medium text-red-700">{scanMessage}</p>}
            </form>
            )}

            <div className="register-actions register-shortcuts space-y-2" role="group" aria-label="Register shortcuts">
              <div className="grid auto-rows-fr grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <Button type="button" variant="outline" aria-pressed={registerPanel === 'bottles'} disabled={!bottlePrices.length || entryMode === 'damage' || registerBusy} onClick={() => {
                  if (registerPanel !== 'bottles') openRegisterPanel('bottles');
                }}><Recycle /> Empty bottles</Button>
                <Button type="button" variant="outline" disabled={billActionsDisabled || !hasDraft} onClick={clearCart}>
                  <Trash2 /> Clear bill
                </Button>
                <Button type="button" variant="outline" disabled={loading || needsClosing || billActionsDisabled} title="Find an item by SKU or barcode" onClick={() => {
                  setLookupTerm(searchTerm);
                  setShortcutDialog('plu');
                }}>PLEU2</Button>
                <Button type="button" variant="outline" disabled={!lastReceipt} title="Print the last receipt" onClick={() => window.print()}>PRINT</Button>
                <Button type="button" variant="outline" aria-pressed={registerPanel === 'discount'} disabled={totalBeforeDiscount <= 0.01 || entryMode === 'damage' || registerBusy} title="Apply a bill discount" onClick={openDiscount}>DISC.</Button>
                <Button type="button" variant="outline" disabled={billActionsDisabled || !selectedLine} title="Subtract one from the selected line" onClick={() => selectedLine && adjustBillLine(selectedLine, -1)}>MAN-</Button>
              </div>
              <div className="grid auto-rows-fr grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <span className="grid" title="Opening the cash drawer without a sale requires a hardware integration">
                  <Button type="button" variant="outline" disabled aria-label="NOSALE (cash drawer hardware unavailable)">NOSALE</Button>
                </span>
                <Button type="button" variant="outline" disabled={registerBusy} title="View recent invoices" onClick={() => setShortcutDialog('invoices')}>OLDINV</Button>
                <Button type="button" variant="outline" disabled={!hasBill || entryMode === 'damage' || billActionsDisabled || changingParkedBill} title="Hold the current bill" onClick={() => void changeParkedBill()}>HOLD</Button>
                {registerActions?.payIn}
                <Button type="button" variant="outline" disabled={billActionsDisabled} title={`Recall a held bill (${parkedBills.length})`} onClick={() => setParkedOpen(true)}>RECALL</Button>
                <Button type="button" variant="outline" aria-pressed={entryMode === 'return'} disabled={entryMode === 'damage' || billActionsDisabled} title={entryMode === 'return' ? 'Back to sale mode' : 'Enter return or refund mode'} onClick={() => {
                  setEntryMode(mode => mode === 'return' ? 'sale' : 'return');
                  clearSearch();
                }}>REFUND</Button>
              </div>
              <div className="grid auto-rows-fr grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                {registerActions?.payOut}
                {registerActions?.customerLookup}
                {registerActions?.customerPayment}
                <Button type="button" variant="outline" disabled={billActionsDisabled || !isOnline || needsClosing || entryMode === 'damage'} title="Select a customer for a credit sale" onClick={() => setShortcutDialog('customer')}>CUSTMR</Button>
                {registerActions?.closeDrawer}
              </div>
            </div>

          </div>
        </section>

        <aside aria-label="Register controls" className="min-h-0 space-y-2 lg:flex lg:flex-col lg:gap-2 lg:space-y-0 lg:overflow-y-auto">
          <header className="shrink-0 space-y-0.5 rounded-xl border border-indigo-100 bg-white px-3 py-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <h1 className="text-sm font-bold tracking-tight text-slate-900">
                {entryMode === 'damage' ? 'Record damage' : returnCart.length > 0 ? 'Sale and returns' : 'Current bill'}
              </h1>
              <RegisterClock />
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {profile?.full_name && <span className="min-w-0 break-words text-xs font-medium text-slate-600">{profile.full_name}</span>}
              <span className="whitespace-nowrap text-xs tabular-nums text-slate-600">Version {WINESTORE_RELEASE}</span>
              {entryMode !== 'sale' && (
                <Badge variant="outline" className={entryMode === 'damage'
                  ? 'border-rose-200 bg-rose-50 text-rose-900'
                  : 'border-amber-200 bg-amber-50 text-amber-950'}>
                  {entryMode === 'damage' ? 'Damage mode' : 'Return mode'}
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
          <section aria-label="Checkout" className={`shrink-0 rounded-2xl border border-indigo-800/75 bg-gradient-to-br from-[#17213f] via-[#232757] to-[#35245c] p-2 text-white shadow-[0_16px_34px_-24px_rgba(49,46,129,0.85)] ${showPaymentMethods ? 'lg:flex lg:flex-col lg:grow-[3]' : ''}`}>
            {entryMode === 'damage' ? (
              <Button type="button" className="h-11 w-full rounded-xl bg-rose-200 text-rose-950 hover:bg-rose-100" variant="secondary" disabled={needsClosing || registerBusy || registerEntryOpen || !damageCart.length} onClick={() => void handleRecordDamage()}>
                {charging ? 'Recording…' : 'Confirm damage'}
              </Button>
            ) : payoutOnly ? (
              <Button type="button" variant="secondary" className="h-11 w-full rounded-xl bg-sky-200 text-sky-950 hover:bg-sky-100" disabled={needsClosing || registerBusy || registerEntryOpen} onClick={() => void handleSubmitBottlePayout()}>
                {charging ? 'Recording…' : 'Record bottle payout'}
              </Button>
            ) : cashSettlement ? (
              <Button type="button" variant="secondary" className={`h-11 w-full rounded-xl ${isEvenBottleExchange ? 'bg-emerald-300 text-emerald-950 hover:bg-emerald-200' : 'bg-amber-200 text-amber-950 hover:bg-amber-100'}`} disabled={needsClosing || registerBusy || registerEntryOpen} onClick={() => void handleCompleteSale()}>
                {charging ? 'Submitting…' : isEvenBottleExchange ? 'Complete even exchange' : 'Complete cash refund'}
              </Button>
            ) : (
              <div className="grid grid-cols-2 gap-1.5 lg:auto-rows-fr lg:grow" role="group" aria-label="Payment method">
                <Button type="button" variant="secondary"
                  className={`col-span-2 h-11 justify-start gap-2 rounded-xl px-3 text-base font-bold aria-pressed:ring-2 aria-pressed:ring-white lg:h-auto lg:min-h-11 ${paymentTiles.cash.style}`}
                  aria-pressed={registerPanel === 'payment' && checkoutMethod === 'cash'}
                  disabled={needsClosing || registerBusy || !hasBill || cartTotal <= 0} onClick={() => openPayment('cash')}>
                  <Banknote aria-hidden="true" /> Cash
                </Button>
                {posCardTerminals.map(({ method, label }) => (
                  <Button key={method} type="button" variant="secondary"
                    className={`h-11 justify-start gap-2 rounded-xl px-3 text-sm font-bold aria-pressed:ring-2 aria-pressed:ring-white lg:h-auto lg:min-h-11 ${method === 'dfcc'
                      ? 'bg-sky-200 text-sky-950 hover:bg-sky-100' : 'bg-teal-200 text-teal-950 hover:bg-teal-100'}`}
                    aria-pressed={registerPanel === 'payment' && (checkoutMethod === 'card' || checkoutMethod === 'split') && selectedCardTerminal === method}
                    disabled={needsClosing || registerBusy || !hasBill || cartTotal <= 0 || !isOnline}
                    onClick={() => chooseCardTerminal(method)}>
                    <CreditCard aria-hidden="true" /> {label}
                  </Button>
                ))}
                {(['split', 'credit'] as const).map(method => {
                  const { icon: Icon, label, style } = paymentTiles[method];
                  return (
                    <Button key={method} type="button" variant="secondary" className={`h-11 justify-start gap-2 rounded-xl px-3 text-sm font-bold capitalize disabled:opacity-70 aria-pressed:ring-2 aria-pressed:ring-white lg:h-auto lg:min-h-11 ${style}`}
                      aria-pressed={registerPanel === 'payment' && checkoutMethod === method}
                      disabled={needsClosing || registerBusy || !hasBill || cartTotal <= 0 || !isOnline || (method === 'split' && payableAmount < 0.02)}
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
            label={numberField?.label ?? (registerEntryOpen ? actionTitle : 'Item code')}
            digitsDisabled={registerBusy || (registerEntryOpen && !numberField)}
            integerOnly={numberField?.integerOnly}
            onKey={key => numberField
              ? numberField.onChange(editNumberDraft(numberField.value, key, numberField.integerOnly))
              : editCodeOnKeypad(key)}
            onClear={() => numberField ? numberField.onChange('') : clearSearch()}
            confirmLabel={registerBusy ? 'Saving...' : keypadConfirmLabel}
            confirmDisabled={keypadConfirmDisabled}
            onConfirm={keypadConfirm}
          />
          <div className="register-actions grid shrink-0 grid-cols-2 gap-2" role="group" aria-label="Register controls and updates">
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button type="button" variant="outline" className="!min-h-11" aria-label="Log out of POS">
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

      <Dialog open={lookupOpen} onOpenChange={open => { if (!open) setShortcutDialog(null); }}>
        <DialogContent className="max-w-xl" onCloseAutoFocus={focusSearchOnDialogClose}>
          <DialogHeader>
            <DialogTitle>Item code lookup</DialogTitle>
            <DialogDescription>Select an item to add it to the current bill.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="register-lookup">SKU or barcode</Label>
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
        <DialogContent className="max-w-xl" onCloseAutoFocus={focusSearchOnDialogClose}>
          <DialogHeader>
            <DialogTitle>Recent invoices</DialogTitle>
            <DialogDescription>Up to 30 synced invoices for your account.</DialogDescription>
          </DialogHeader>
          {!isOnline ? <p role="status" className="text-sm">Reconnect to view invoices.</p>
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
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {invoices.data.map(invoice => (
                      <tr key={invoice.id}>
                        <td className="p-2 font-medium">{invoice.bill_reference ?? invoice.id.slice(0, 8)}</td>
                        <td className="p-2">{invoice.sale_date}</td>
                        <td className="p-2 capitalize">{invoice.status}</td>
                        <td className="whitespace-nowrap p-2 text-right tabular-nums">Rs {formatMoney(Number(invoice.total))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p role="status" className="text-sm text-muted-foreground">No synced invoices found.</p>}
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
            setCreditCustomerId('');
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
    {lastReceipt && <RegisterReceiptPrint bill={lastReceipt} />}
    </>
  );
}
