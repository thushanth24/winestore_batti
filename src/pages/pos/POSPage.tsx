import { useState, useEffect, useMemo, useRef } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import '@/types/supabase_rpc';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { NumberPadDialog } from '@/components/pos/NumberPadDialog';
import { AppUpdateButton } from '@/components/AppUpdateButton';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { Search, Plus, Minus, Trash2, ShoppingCart, LogOut, UserRound, Recycle, ArrowLeft, Image as ImageIcon, Type, Undo2, X, CloudOff, RefreshCw, BadgePercent, TriangleAlert } from 'lucide-react';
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
import { loadStaffPOSGrid, type StaffPOSGrid } from '@/lib/staffPOSGrid';
import { WINESTORE_RELEASE } from '@/lib/appRelease';
import { addDiagnosticBreadcrumb, recordDiagnosticError } from '@/lib/deviceMonitoring';
import { getDeviceId } from '@/lib/deviceMonitoring';
import { drawerNeedsClosing, getCachedCashierSession } from '@/hooks/useCashierSession';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';

interface Product {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  image_url: string | null;
  is_active?: boolean;
  price: number;
  current_stock: number;
  category_id: string | null;
  categories?: { name: string } | null;
}

interface Category {
  id: string;
  name: string;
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

interface ParkedBill {
  id: string;
  savedAt: string;
  cart: CartLine[];
  returnCart: CartLine[];
  bottleQuantities: Record<string, number>;
  bottlePriceOverrides?: Record<string, number>;
  discount: string;
  creditCustomerId: string;
  saleType: 'cash' | 'credit';
  paymentMethod: 'cash' | 'card' | 'seylan' | 'dfcc' | 'split';
  creditRemainderMethod?: 'cash' | 'seylan' | 'dfcc';
  creditMode?: 'full' | 'partial';
}

interface LastSubmittedBill {
  payments: Array<{ method: string; amount: number }>;
  lines: Array<{
    productId: string;
    name: string;
    quantity: number;
    unitPrice: number;
  }>;
  returnLines: Array<{
    productId: string;
    name: string;
    quantity: number;
    unitPrice: number;
  }>;
  bottleCount: number;
  bottleCredit: number;
  discountAmount: number;
  total: number;
  customerName: string | null;
}

interface CreditCustomerOption { id: string; name: string; outstanding_balance: number; credit_limit: number | null }

const SWIPE_DISMISS_THRESHOLD = 80;
const MAX_BOTTLE_UNIT_PRICE = 99_999_999.99;

function CartLineRow({
  line,
  formatMoney,
  onChangeQuantity,
  onRemove,
}: {
  line: CartLine;
  formatMoney: (value: number) => string;
  onChangeQuantity: (productId: string, delta: number) => void;
  onRemove: (productId: string) => void;
}) {
  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startXRef = useRef(0);

  const handlePointerDown = (e: React.PointerEvent) => {
    startXRef.current = e.clientX;
    setDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    setDragX(Math.min(0, e.clientX - startXRef.current));
  };

  const endDrag = () => {
    if (!dragging) return;
    setDragging(false);
    if (dragX < -SWIPE_DISMISS_THRESHOLD) {
      onRemove(line.product.id);
    } else {
      setDragX(0);
    }
  };

  return (
    <div className="relative overflow-hidden rounded-xl">
      <div className="absolute inset-0 flex items-center justify-end gap-2 rounded-xl bg-red-600 px-4 text-white">
        <Trash2 className="h-5 w-5" />
        <span className="text-sm font-medium">Remove</span>
      </div>
      <div
        className="relative flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-2 shadow-sm touch-pan-y select-none"
        style={{ transform: `translateX(${dragX}px)`, transition: dragging ? 'none' : 'transform 0.2s ease' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <Button
          size="icon"
          className="h-12 w-12 shrink-0 rounded-lg bg-red-600 text-white hover:bg-red-700"
          onClick={() => onChangeQuantity(line.product.id, -1)}
        >
          <Minus className="h-5 w-5" />
        </Button>

        <div className="flex-1 min-w-0 flex items-center gap-2">
          {line.product.image_url ? (
            <img
              src={line.product.image_url}
              alt={line.product.name}
              className="h-10 w-10 rounded-md object-cover border border-slate-200 shrink-0"
            />
          ) : (
            <div className="h-10 w-10 rounded-md bg-slate-100 border border-slate-200 shrink-0" />
          )}
          <div className="min-w-0">
            <div className="text-sm font-medium text-slate-900 truncate">{line.product.name}</div>
            <div className="text-sm font-bold text-emerald-700">
              {line.quantity} × {formatMoney(line.product.price)} = {formatMoney(line.quantity * line.product.price)}
            </div>
          </div>
        </div>

        <Button
          size="icon"
          className="h-12 w-12 shrink-0 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
          onClick={() => onChangeQuantity(line.product.id, 1)}
        >
          <Plus className="h-5 w-5" />
        </Button>
      </div>
    </div>
  );
}

export default function POSPage({ cashDrawerAction, needsClosing = false }: { cashDrawerAction?: (disabled: boolean) => React.ReactNode; needsClosing?: boolean }) {
  const { profile, signOut } = useAuth();
  const { toast } = useToast();

  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [bottlePrices, setBottlePrices] = useState<BottlePrice[]>([]);
  const [bottleQuantities, setBottleQuantities] = useState<Record<string, number>>({});
  const [bottlePriceOverrides, setBottlePriceOverrides] = useState<Record<string, number>>({});
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  // null = the two entry cards are showing; otherwise the grid for that group.
  const [productGrid, setProductGrid] = useState<StaffPOSGrid | null>(null);
  const [productPage, setProductPage] = useState(1);
  const [imageGroup, setImageGroup] = useState<'with' | 'all' | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [returnCart, setReturnCart] = useState<CartLine[]>([]);
  const [damageCart, setDamageCart] = useState<CartLine[]>([]);
  const [entryMode, setEntryMode] = useState<'sale' | 'return' | 'damage'>('sale');
  const [lastSubmittedBill, setLastSubmittedBill] = useState<LastSubmittedBill | null>(null);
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
  const [bottleDialogOpen, setBottleDialogOpen] = useState(false);
  const [bottlePadTarget, setBottlePadTarget] = useState<{ bottle: BottlePrice; field: 'quantity' | 'price' } | null>(null);
  const [checkoutDetailsOpen, setCheckoutDetailsOpen] = useState(false);
  const [splitCash, setSplitCash] = useState('');
  const [selectedCardTerminal, setSelectedCardTerminal] = useState<'seylan' | 'dfcc' | null>(null);
  const [discountPadOpen, setDiscountPadOpen] = useState(false);
  const [discount, setDiscount] = useState('');
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [queuedCount, setQueuedCount] = useState(0);
  const [heldCount, setHeldCount] = useState(0);
  const [syncingQueue, setSyncingQueue] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [parkedBills, setParkedBills] = useState<ParkedBill[]>([]);
  const [parkedOpen, setParkedOpen] = useState(false);
  const [changingParkedBill, setChangingParkedBill] = useState(false);
  const parkedKey = profile?.id ? `winestore-pos:parked-bills:${profile.id}` : null;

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
      getPOSCache<Category[]>('categories'),
      getPOSCache<BottlePrice[]>('bottle-prices'),
    ]).then(([cachedProducts, cachedCategories, cachedPrices]) => {
      if (disposed) return;
      if (cachedProducts) setProducts(cachedProducts);
      if (cachedCategories) setCategories(cachedCategories);
      if (cachedPrices) setBottlePrices(cachedPrices);
      if (cachedProducts?.length || !navigator.onLine) setLoading(false);

      if (navigator.onLine) {
        fetchProducts();
        fetchCategories();
        fetchBottlePrices();
        fetchCreditCustomers();
      }
    }).catch((error) => {
      console.error('Could not read the offline POS cache:', error);
      if (disposed) return;
      if (!navigator.onLine) setLoading(false);
      if (navigator.onLine) {
        fetchProducts();
        fetchCategories();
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
      fetchCategories();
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
      const baseFields = 'id, name, sku, barcode, image_url, price, current_stock, category_id, categories(name)';
      let fields = `${baseFields}, is_active`;
      const fetchPage = (offset: number) => supabase.from('products')
        .select(fields)
        .order('name').order('id').range(offset, offset + 499)
        .overrideTypes<Product[], { merge: false }>();

      for (let offset = 0; ; offset += 500) {
        let pageResult = await fetchPage(offset);
        if (offset === 0 && pageResult.error?.code === '42703' && pageResult.error.message.includes('products.is_active')) {
          fields = baseFields;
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

  const fetchCategories = async () => {
    try {
      const { data, error } = await supabase.from('categories').select('id, name').order('name');
      if (error) throw error;
      const nextCategories = data || [];
      setCategories(nextCategories);
      setPOSCache('categories', nextCategories).catch(console.error);
    } catch (error) {
      console.error('Error fetching categories:', error);
      const cachedCategories = await getPOSCache<Category[]>('categories');
      if (cachedCategories) setCategories(cachedCategories);
    }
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

  const catalogProducts = useMemo(
    () => products.filter(product => entryMode !== 'sale' || product.is_active !== false),
    [products, entryMode]
  );

  const productsWithImages = useMemo(
    () => catalogProducts.filter(product => !!product.image_url),
    [catalogProducts]
  );

  const groupProducts = imageGroup === 'with' ? productsWithImages : catalogProducts;

  // Show one chip per subcategory name, even when several main categories use it.
  const visibleCategories = useMemo(() => {
    const present = new Set(groupProducts.map((p) => p.category_id));
    const groups = new Map<string, { name: string; categoryIds: Set<string> }>();
    for (const category of categories) {
      if (!present.has(category.id)) continue;
      const key = 'subcategory:' + category.name.trim().toLowerCase();
      const group = groups.get(key) ?? { name: category.name, categoryIds: new Set<string>() };
      group.categoryIds.add(category.id);
      groups.set(key, group);
    }
    return groups;
  }, [categories, groupProducts]);

  const filteredProducts = useMemo(() => {
    let result = groupProducts;
    const category = visibleCategories.get(selectedCategory);
    if (category) result = result.filter(product => category.categoryIds.has(product.category_id ?? ''));
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      result = result.filter(
        (p) =>
          p.name.toLowerCase().includes(term) ||
          p.sku.toLowerCase().includes(term) ||
          (p.barcode || '').toLowerCase().includes(term)
      );
    }
    return result;
  }, [groupProducts, selectedCategory, searchTerm, visibleCategories]);

  useEffect(() => {
    let active = true;
    const cacheKey = 'staff-pos-grid';
    const load = async () => {
      try {
        const grid = await loadStaffPOSGrid();
        if (active) setProductGrid(grid);
        await setPOSCache(cacheKey, grid).catch(() => undefined);
      } catch {
        const cachedGrid = await getPOSCache<StaffPOSGrid>(cacheKey).catch(() => null);
        if (active) setProductGrid(cachedGrid);
      }
    };
    void load();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    setProductPage(1);
  }, [imageGroup, productGrid, searchTerm, selectedCategory]);

  const pageSize = productGrid ? productGrid.columns * productGrid.rows : Math.max(1, filteredProducts.length);
  const pageCount = Math.max(1, Math.ceil(filteredProducts.length / pageSize));
  const visiblePage = Math.min(productPage, pageCount);
  const pageStart = (visiblePage - 1) * pageSize;
  const pageProducts = filteredProducts.slice(pageStart, pageStart + pageSize);

  // A refetch can drop the category the cashier is standing on (last item of
  // that category sold out of the group) — fall back to All rather than
  // leaving an empty grid with no chip highlighted.
  useEffect(() => {
    if (selectedCategory === 'all') return;
    if (!visibleCategories.has(selectedCategory)) {
      setSelectedCategory('all');
    }
  }, [visibleCategories, selectedCategory]);

  const openImageGroup = (group: 'with' | 'all') => {
    setImageGroup(group);
    setSelectedCategory('all');
  };

  const cartQuantityFor = (productId: string) =>
    (entryMode === 'sale' ? cart : entryMode === 'return' ? returnCart : damageCart)
      .find((l) => l.product.id === productId)?.quantity || 0;

  const findByScan = (code: string) =>
    products.find((p) => p.barcode === code || p.sku === code);

  // Barcode scanners act as keyboard input: they type the code then send Enter.
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const match = findByScan(searchTerm.trim());
    if (match) {
      if (entryMode === 'sale' && match.is_active === false) {
        toast({ title: 'Product unavailable', description: `${match.name} is inactive.`, variant: 'destructive' });
      } else {
        addToCart(match);
        setSearchTerm('');
      }
    }
    // Whether or not it matched, the entry is finished — flag it so the next
    // keystroke starts a fresh code instead of appending to this one.
    scanCompleteRef.current = true;
  };

  // A code that matched no product stays in the box, and the POS has no
  // keyboard for the cashier to backspace it away — the clear button is the
  // only way out. Reset the scan flag too: the box is empty, so the next
  // keystrokes are a fresh code, not the tail of the failed one.
  const clearSearch = () => {
    setSearchTerm('');
    scanCompleteRef.current = false;
    searchInputRef.current?.focus();
  };

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setLastSubmittedBill(null);
    let next = e.target.value;
    if (scanCompleteRef.current) {
      scanCompleteRef.current = false;
      // Drop the leftover code from the completed entry so only the newly
      // scanned/typed characters remain.
      if (searchTerm && next.startsWith(searchTerm)) {
        next = next.slice(searchTerm.length);
      }
    }
    setSearchTerm(next);
  };

  // The barcode scanner types into whatever holds focus, so on this screen the
  // search box must hold it at all times — tapping a product tile, category
  // chip, or cart button steals it, and without this the next scan goes
  // nowhere.
  const refocusSearch = () => {
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active === searchInputRef.current) return;
      // Radix dialogs manage their own focus. Moving it to the barcode field
      // would make dialog controls difficult to use on the POS touchscreen.
      if (document.querySelector('[role="dialog"]')) return;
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
    setLastSubmittedBill(null);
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
          if (target !== 'return' && nextQty > availableStock) {
            toast({ title: 'Stock limit reached', description: `Only ${availableStock} of ${l.product.name} available`, variant: 'destructive' });
            return l;
          }
          const purchaseQuantity = cart.find((line) => line.product.id === productId)?.quantity || 0;
          if (target === 'return' && purchaseQuantity > l.product.current_stock + Math.max(0, nextQty)) {
            toast({ title: 'Return is used in this exchange', description: `Reduce the purchased quantity of ${l.product.name} first`, variant: 'destructive' });
            return l;
          }
          return { ...l, quantity: nextQty };
        })
        .filter((l) => l.quantity > 0)
    );
  };

  const removeLine = (productId: string, target: 'sale' | 'return' | 'damage' = entryMode) => {
    if (target === 'return') {
      const purchase = cart.find((line) => line.product.id === productId);
      if (purchase && purchase.quantity > purchase.product.current_stock) {
        toast({ title: 'Return is used in this exchange', description: `Reduce the purchased quantity of ${purchase.product.name} first`, variant: 'destructive' });
        return;
      }
    }
    const setTargetCart = target === 'sale' ? setCart : target === 'return' ? setReturnCart : setDamageCart;
    setTargetCart((prev) => prev.filter((l) => l.product.id !== productId));
  };

  const clearCart = () => {
    setLastSubmittedBill(null);
    setCart([]);
    setReturnCart([]);
    setDamageCart([]);
    setEntryMode('sale');
    setDiscount('');
    setSaleType('cash');
    setCreditMode('full');
    setCreditPortion('');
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
  const cartSubtotal = cart.reduce((sum, l) => sum + l.quantity * l.product.price, 0);
  const returnSubtotal = returnCart.reduce((sum, l) => sum + l.quantity * l.product.price, 0);
  const totalBeforeDiscount = Math.round((cartSubtotal - returnSubtotal - bottleCredit) * 100) / 100;
  const requestedDiscount = Math.max(0, parseFloat(discount) || 0);
  // Keep at least one cent payable. Zero-total bills are reserved for true
  // even exchanges and cannot carry an arbitrary staff discount.
  const discountAmount = totalBeforeDiscount > 0.01
    ? Math.min(requestedDiscount, Math.round((totalBeforeDiscount - 0.01) * 100) / 100)
    : 0;
  const cartTotal = Math.round((totalBeforeDiscount - discountAmount) * 100) / 100;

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
        setDiscount(bill.discount);
        setSaleType(bill.saleType);
        setPaymentMethod(bill.paymentMethod === 'seylan' || bill.paymentMethod === 'dfcc' ? 'card' : bill.paymentMethod);
        setCreditCustomerId(bill.creditCustomerId);
        setCreditMode(bill.creditMode ?? 'full');
        setCreditRemainderMethod(bill.creditRemainderMethod ?? 'cash');
        setParkedOpen(false);
      } else {
        const draft: ParkedBill = { id: crypto.randomUUID(), savedAt: new Date().toISOString(), cart, returnCart, bottleQuantities, bottlePriceOverrides, discount, creditCustomerId, saleType, paymentMethod, creditMode, creditRemainderMethod };
        await updateParkedBills(bills => [draft, ...bills]);
        clearCart();
        setPaymentMethod('cash');
        setCreditCustomerId('');
        toast({ title: 'Bill held', description: 'Open Held Bills on this register to resume it.' });
      }
    } catch (error) {
      toast({ title: bill ? 'Could not resume bill' : 'Could not hold bill', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setChangingParkedBill(false);
    }
  };

  // Removing items or adding a return can lower the bill after a discount was
  // entered. Persist the clamped value so it cannot silently grow again when a
  // different product is added to the next bill.
  useEffect(() => {
    if (Math.abs(requestedDiscount - discountAmount) < 0.005) return;
    setDiscount(discountAmount > 0 ? discountAmount.toFixed(2) : '');
  }, [requestedDiscount, discountAmount]);

  const isEvenBottleExchange =
    (cart.length > 0 || returnCart.length > 0 || bottleCredit > 0) && Math.abs(cartTotal) <= 0.005;
  // Empties handed over with nothing bought: the shop pays cash out instead of
  // taking it in, so the panel becomes a payout rather than a bill.
  const payoutOnly = cart.length === 0 && returnCart.length === 0 && bottleCredit > 0;
  const refundDue = cartTotal < 0;
  const cartItemCount = [...cart, ...returnCart, ...damageCart].reduce((sum, l) => sum + l.quantity, 0);
  const damageTotal = damageCart.reduce((sum, line) => sum + line.quantity * Number(line.product.price), 0);
  const payableAmount = Number(cartTotal.toFixed(2));
  const splitCashAmount = Number(splitCash);
  const validSplitCash = splitCashAmount > 0
    && splitCashAmount < payableAmount
    && Number(splitCashAmount.toFixed(2)) === splitCashAmount;
  const splitCardAmount = validSplitCash ? Number((payableAmount - splitCashAmount).toFixed(2)) : null;
  const creditPart = Number(creditPortion);
  const validCreditPart = creditPart > 0 && creditPart < cartTotal && Number(creditPart.toFixed(2)) === creditPart;
  const creditRemainder = validCreditPart ? Number((cartTotal - creditPart).toFixed(2)) : null;

  const formatMoney = (value: number) =>
    value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const rememberSubmittedBill = (
    payments: LastSubmittedBill['payments'],
    customerId: string | null,
  ) => {
    setLastSubmittedBill({
      payments,
      lines: cart.map((line) => ({
        productId: line.product.id,
        name: line.product.name,
        quantity: line.quantity,
        unitPrice: Number(line.product.price),
      })),
      returnLines: returnCart.map((line) => ({
        productId: line.product.id,
        name: line.product.name,
        quantity: line.quantity,
        unitPrice: Number(line.product.price),
      })),
      bottleCount: returnedBottleCount,
      bottleCredit,
      discountAmount,
      total: cartTotal,
      customerName: creditCustomers.find(customer => customer.id === customerId)?.name ?? null,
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

    return { synced, remaining };
  };

  const handleCompleteSale = async ({
    cardTerminal,
    cashTendered,
  }: { cardTerminal?: 'seylan' | 'dfcc'; cashTendered?: number } = {}) => {
    if (charging || (cart.length === 0 && returnCart.length === 0)) return;
    const inactive = cart.find(line => products.find(product => product.id === line.product.id)?.is_active === false);
    if (inactive) {
      toast({ title: 'Product unavailable', description: `Remove ${inactive.product.name} from the bill before completing the sale.`, variant: 'destructive' });
      return;
    }
    const isCashPayment = cartTotal > 0 && saleType === 'cash' && paymentMethod === 'cash';
    const effectiveCashAmount = isCashPayment ? cashTendered ?? null : null;
    if (isCashPayment && (effectiveCashAmount === null || !Number.isFinite(effectiveCashAmount) || effectiveCashAmount < Number(cartTotal.toFixed(2)))) {
      toast({ title: 'Enter enough cash to cover the total', variant: 'destructive' });
      return;
    }
    setCharging(true);
    try {
      const items: OfflinePOSItem[] = cart.map((l) => ({
        product_id: l.product.id,
        quantity: l.quantity,
        unit_price: l.product.price,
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
        rememberSubmittedBill(settlement, selectedCustomerId);
        setCart([]);
        setReturnCart([]);
        setEntryMode('sale');
        setDiscount('');
        setSaleType('cash');
        setPaymentMethod('cash');
        setCreditCustomerId('');
        setCreditMode('full');
        setCreditPortion('');
        setBottleQuantities({});
        setBottlePriceOverrides({});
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
      setBottleQuantities({});
      setBottlePriceOverrides({});
    } catch (error: unknown) {
      toast({ title: 'Payout failed', description: error instanceof Error ? error.message : String(error), variant: 'destructive' });
    } finally {
      setCharging(false);
    }
  };

  return (
    <div
      className="h-dvh w-full flex flex-col bg-slate-100 overflow-hidden"
      onPointerDownCapture={() => {
        if (lastSubmittedBill) setLastSubmittedBill(null);
      }}
    >
      {/* Header */}
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 bg-slate-900 px-3 py-2 text-white sm:px-4 2xl:justify-between 2xl:gap-x-5 2xl:px-6">
        <div className="flex shrink-0 items-center gap-3 2xl:gap-4">
          <ShoppingCart className="h-6 w-6 text-emerald-400" />
          <span className="text-lg font-bold tracking-tight">
            POS <span className="text-sm font-semibold text-emerald-400">- {WINESTORE_RELEASE}</span>
          </span>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="outline" className="h-10 shrink-0 gap-2 border-white/25 bg-white/10 px-3 text-white hover:bg-white/20 hover:text-white" aria-label="Log out of POS">
                <LogOut className="h-4 w-4" />
                Log out
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent className="!w-[min(900px,calc(100vw-2rem))] !max-w-none gap-8 p-8 sm:gap-10 sm:p-14">
              <AlertDialogHeader className="space-y-4">
                <AlertDialogTitle className="text-2xl sm:text-3xl">Log out of this register?</AlertDialogTitle>
                <AlertDialogDescription className="text-base leading-relaxed sm:text-lg">
                  {cart.length > 0 || returnCart.length > 0 || damageCart.length > 0 || selectedBottles.length > 0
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
        </div>
        <div className="relative order-3 w-full min-w-0 sm:order-none sm:w-auto sm:flex-1 sm:basis-40 xl:max-w-80 2xl:max-w-xl">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <Input
            ref={searchInputRef}
            autoFocus
            placeholder="Scan barcode or search products"
            value={searchTerm}
            onChange={handleSearchChange}
            onKeyDown={handleSearchKeyDown}
            onBlur={refocusSearch}
            className="pl-9 pr-11 h-10 bg-white text-base text-slate-900"
          />
          {searchTerm && (
            <button
              type="button"
              title="Clear"
              aria-label="Clear the scanned code"
              // preventDefault keeps the input focused through the tap, so the
              // next scan lands in it without waiting on refocusSearch.
              onMouseDown={(e) => e.preventDefault()}
              onClick={clearSearch}
              className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 active:bg-slate-200"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>
        <div className="order-4 flex w-full flex-wrap items-center gap-2 xl:order-none xl:w-auto 2xl:gap-3">
          <Button
            type="button"
            variant="outline"
            className={`h-10 shrink-0 gap-2 px-2.5 sm:px-3 2xl:px-4 bg-white text-slate-900 ${bottleCredit > 0 ? 'border-blue-400 bg-blue-50 text-blue-800' : ''}`}
            onClick={() => setBottleDialogOpen(true)}
            disabled={bottlePrices.length === 0 || entryMode === 'damage'}
          >
            <Recycle className="h-4 w-4" />
            {bottleCredit > 0
              ? `${returnedBottleCount} · ${payoutOnly ? '' : '− '}Rs${formatMoney(bottleCredit)}`
              : 'Empty Bottles'}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-10 shrink-0 gap-2 px-2.5 sm:px-3 2xl:px-4 bg-white text-red-600 hover:bg-red-50 hover:text-red-700"
            onClick={clearCart}
            disabled={cart.length === 0 && returnCart.length === 0 && damageCart.length === 0 && bottleCredit === 0 && !lastSubmittedBill}
          >
            <Trash2 className="h-4 w-4" />
            Clear
          </Button>
          <Button
            type="button"
            variant="outline"
            className={`h-10 shrink-0 gap-2 px-2.5 sm:px-3 2xl:px-4 ${entryMode === 'return' ? 'border-orange-400 bg-orange-100 text-orange-800' : 'bg-white text-orange-600 hover:bg-orange-50 hover:text-orange-700'}`}
            onClick={() => setEntryMode((mode) => mode === 'return' ? 'sale' : 'return')}
            disabled={entryMode === 'damage'}
          >
            {entryMode === 'return' ? <ShoppingCart className="h-4 w-4" /> : <Undo2 className="h-4 w-4" />}
            {entryMode === 'return' ? 'Add Purchases' : 'Add Returns'}
          </Button>
          <Button
            type="button"
            variant="outline"
            className={`h-10 shrink-0 gap-2 px-2.5 sm:px-3 2xl:px-4 ${entryMode === 'damage' ? 'border-red-500 bg-red-600 text-white hover:bg-red-700 hover:text-white' : 'bg-white text-red-700 hover:bg-red-50 hover:text-red-800'}`}
            onClick={() => {
              setLastSubmittedBill(null);
              setEntryMode((mode) => mode === 'damage' ? 'sale' : 'damage');
            }}
          >
            {entryMode === 'damage' ? <ShoppingCart className="h-4 w-4" /> : <TriangleAlert className="h-4 w-4" />}
            {entryMode === 'damage' ? 'Back to Sale' : 'Record Damage'}
          </Button>
        </div>
        <div className="ml-auto flex min-w-0 items-center gap-2 text-sm 2xl:ml-0 2xl:gap-3">
          {(!isOnline || queuedCount > 0 || queueError) && (
            <button
              type="button"
              className={`flex items-center gap-2 rounded-full px-3 py-1.5 font-semibold ${
                queueError
                  ? 'bg-red-500/20 text-red-200'
                  : isOnline
                    ? 'bg-amber-500/20 text-amber-200'
                    : 'bg-slate-700 text-white'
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
          <div className="flex min-w-0 items-center gap-2 rounded-full bg-slate-800 p-1 sm:pr-3">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
              <UserRound className="h-4 w-4" />
            </div>
            <span className="hidden max-w-28 truncate font-medium text-white sm:inline 2xl:max-w-52" title={profile?.full_name}>{profile?.full_name}</span>
          </div>
          <AppUpdateButton
            hasUnsavedWork={cart.length > 0 || returnCart.length > 0 || damageCart.length > 0 || selectedBottles.length > 0}
            className="border-slate-600 bg-slate-800 text-white hover:bg-slate-700 hover:text-white"
          />
        </div>
      </header>
      {needsClosing && (
        <p role="status" className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-900">
          Close the previous day’s drawer and enter the counted cash before starting today’s sales.
        </p>
      )}

      <div className="flex flex-1 min-h-0">
        {/* Product browser */}
        <div className="flex-1 flex flex-col min-w-0 p-4 gap-3">
          {!loading && (catalogRefreshFailed || (!isOnline && products.length === 0)) && (
            <div role="status" className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              <span>{!isOnline
                ? 'Connect to the internet to load products on this register.'
                : products.length > 0 ? 'Showing saved products. The catalog could not refresh.' : 'The catalog could not load.'}</span>
              <Button type="button" size="sm" variant="outline" disabled={!isOnline} onClick={() => {
                setLoading(true);
                void fetchProducts();
                void fetchCategories();
              }}>
                Retry catalog
              </Button>
            </div>
          )}
          {imageGroup === null ? (
            <div className="grid flex-1 grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => openImageGroup('with')}
                className="flex flex-col items-center justify-center gap-4 rounded-2xl border-2 border-slate-200 bg-white p-6 shadow-sm transition-all hover:-translate-y-0.5 hover:border-emerald-400 hover:shadow-md active:translate-y-0 active:scale-[0.99]"
              >
                <span className="flex h-24 w-24 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
                  <ImageIcon className="h-12 w-12" />
                </span>
                <span className="text-3xl font-bold text-slate-900">Bottle Gallery</span>
                <Badge className="bg-emerald-100 px-4 py-1 text-base text-emerald-700 hover:bg-emerald-100">
                  {loading ? 'Loading…' : products.length === 0 && (catalogRefreshFailed || !isOnline)
                    ? 'Catalog unavailable' : `${productsWithImages.length} items`}
                </Badge>
              </button>

              <button
                type="button"
                onClick={() => openImageGroup('all')}
                className="flex flex-col items-center justify-center gap-4 rounded-2xl border-2 border-slate-200 bg-white p-6 shadow-sm transition-all hover:-translate-y-0.5 hover:border-slate-400 hover:shadow-md active:translate-y-0 active:scale-[0.99]"
              >
                <span className="flex h-24 w-24 items-center justify-center rounded-full bg-slate-100 text-slate-600">
                  <Type className="h-12 w-12" />
                </span>
                <span className="text-3xl font-bold text-slate-900">Full Catalog</span>
                <Badge className="bg-slate-200 px-4 py-1 text-base text-slate-700 hover:bg-slate-200">
                  {loading ? 'Loading…' : products.length === 0 && (catalogRefreshFailed || !isOnline)
                    ? 'Catalog unavailable' : `${catalogProducts.length} items`}
                </Badge>
              </button>
            </div>
          ) : (
          <>
          <div className="flex gap-2 shrink-0 overflow-x-auto">
            <Button
              variant="outline"
              onClick={() => setImageGroup(null)}
              className="h-12 shrink-0 gap-2 whitespace-nowrap rounded-full px-5 text-base"
            >
              <ArrowLeft className="h-5 w-5" />
              {imageGroup === 'with' ? 'Bottle Gallery' : 'Full Catalog'}
            </Button>
            <div className="w-px shrink-0 bg-slate-300" />
            <Button
              variant={selectedCategory === 'all' ? 'default' : 'outline'}
              onClick={() => setSelectedCategory('all')}
              className="h-12 shrink-0 whitespace-nowrap rounded-full px-6 text-base"
            >
              All
            </Button>
            {Array.from(visibleCategories, ([key, category]) => (
              <Button
                key={key}
                variant={selectedCategory === key ? 'default' : 'outline'}
                onClick={() => setSelectedCategory(key)}
                className="h-12 shrink-0 whitespace-nowrap rounded-full px-6 text-base"
              >
                {category.name}
              </Button>
            ))}
          </div>

          <ScrollArea key={visiblePage} className="min-h-0 flex-1 -mx-1 px-1">
            {loading ? (
              <div className="text-center text-slate-400 py-12">Loading products...</div>
            ) : filteredProducts.length === 0 ? (
              <div className="text-center text-slate-400 py-12">
                {products.length === 0 && (catalogRefreshFailed || !isOnline) ? 'Catalog unavailable.'
                  : imageGroup === 'with' && productsWithImages.length === 0
                  ? 'No products with photos yet. Browse the Full Catalog.'
                  : 'No products found.'}
              </div>
            ) : (
              <div
                className={`grid gap-3 pb-4 ${productGrid ? '' : 'grid-cols-3 2xl:grid-cols-4'}`}
                style={productGrid ? { gridTemplateColumns: `repeat(${productGrid.columns}, minmax(0, 1fr))` } : undefined}
              >
                {pageProducts.map((product) => {
                  const inCart = cartQuantityFor(product.id);
                  const outOfStock = product.current_stock <= 0;
                  const requiresScan = !!product.barcode?.trim();
                  return (
                    <button
                      key={product.id}
                      type="button"
                      onClick={() => {
                        if (requiresScan) {
                          searchInputRef.current?.focus();
                          searchInputRef.current?.select();
                        } else {
                          addToCart(product);
                        }
                      }}
                      disabled={outOfStock}
                      className={`text-left rounded-xl border p-3 bg-white shadow-sm transition-all active:scale-95 ${
                        outOfStock
                          ? 'opacity-50 cursor-not-allowed'
                          : inCart > 0
                          ? 'border-emerald-500 ring-2 ring-emerald-200'
                          : 'border-slate-200 hover:border-emerald-400 hover:shadow-md'
                      }`}
                    >
                      {imageGroup === 'with' && (
                        <img
                          src={product.image_url!}
                          alt={product.name}
                          className="w-full aspect-square object-cover rounded-lg mb-2"
                        />
                      )}
                      <div
                        className={`font-semibold text-slate-900 ${
                          imageGroup === 'with'
                            ? 'text-sm line-clamp-2 min-h-[2.5rem]'
                            : 'text-lg line-clamp-3 min-h-[5rem]'
                        }`}
                      >
                        {product.name}
                      </div>
                      <div className="mt-1 flex items-center justify-between">
                        <span className="text-base font-bold text-emerald-700">Rs{formatMoney(product.price)}</span>
                        {requiresScan && <span className="text-xs text-slate-500">Scan barcode</span>}
                        {inCart > 0 && (
                          <Badge className="bg-emerald-600 hover:bg-emerald-600">{inCart}</Badge>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </ScrollArea>
          {pageCount > 1 && (
            <nav className="flex shrink-0 items-center justify-between gap-2" aria-label="Product pages">
              <Button type="button" variant="outline" size="sm" disabled={visiblePage <= 1} onClick={() => setProductPage(visiblePage - 1)}>
                Previous
              </Button>
              <span className="text-sm tabular-nums" aria-live="polite">Page {visiblePage} of {pageCount}</span>
              <Button type="button" variant="outline" size="sm" disabled={visiblePage >= pageCount} onClick={() => setProductPage(visiblePage + 1)}>
                Next
              </Button>
            </nav>
          )}
          </>
          )}
        </div>

        {/* Cart panel */}
        <div className="w-2/5 min-w-0 shrink-0 bg-slate-50 border-l border-slate-200 flex flex-col">
          <div className="px-4 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0 bg-white">
            <div className="flex items-center gap-2">
              <ShoppingCart className="h-4.5 w-4.5 text-slate-400" />
              <h2 className="font-semibold text-slate-900">
                {lastSubmittedBill ? 'Last Transaction' : entryMode === 'damage' ? 'Record Damage' : returnCart.length > 0 ? 'Current Exchange' : 'Current Sale'}
              </h2>
              {(lastSubmittedBill || cartItemCount > 0) && (
                <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">
                  {lastSubmittedBill
                    ? [...lastSubmittedBill.lines, ...lastSubmittedBill.returnLines].reduce((sum, line) => sum + line.quantity, 0)
                    : cartItemCount}
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" className="h-11" disabled={!hasBill || entryMode === 'damage' || charging || changingParkedBill} onClick={() => void changeParkedBill()}>Hold Bill</Button>
              <Button type="button" variant="outline" className="h-11" onClick={() => setParkedOpen(true)}>Held Bills ({parkedBills.length})</Button>
              {cashDrawerAction?.(hasDraft || charging)}
            </div>
          </div>

          <ScrollArea className="min-h-0 flex-1" type="always" role="region" aria-label="Cart items">
            {lastSubmittedBill ? (
              <div className="space-y-2 p-3">
                <div className="mb-3 rounded-xl border-2 border-emerald-300 bg-emerald-50 px-4 py-3 text-center">
                  <div className="text-lg font-bold text-emerald-800">Transaction saved</div>
                  <div className="text-xs font-medium text-emerald-700">Posted automatically or safely queued for sync</div>
                </div>
                {lastSubmittedBill.lines.map((line) => (
                  <div
                    key={line.productId}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3 py-3 shadow-sm"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-slate-900">{line.name}</div>
                      <div className="text-sm text-slate-500">
                        {line.quantity} × Rs{formatMoney(line.unitPrice)}
                      </div>
                    </div>
                    <div className="shrink-0 font-bold text-slate-900">
                      Rs{formatMoney(line.quantity * line.unitPrice)}
                    </div>
                  </div>
                ))}
                {lastSubmittedBill.returnLines.map((line) => (
                  <div key={`return-${line.productId}`} className="flex items-center justify-between gap-3 rounded-xl border border-orange-200 bg-orange-50 px-3 py-3 shadow-sm">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold text-slate-900">Return: {line.name}</div>
                      <div className="text-sm text-orange-700">{line.quantity} × Rs{formatMoney(line.unitPrice)}</div>
                    </div>
                    <div className="shrink-0 font-bold text-orange-700">− Rs{formatMoney(line.quantity * line.unitPrice)}</div>
                  </div>
                ))}
              </div>
            ) : (entryMode === 'damage' ? damageCart.length === 0 : cart.length === 0 && returnCart.length === 0) ? (
              <div className="flex flex-col items-center justify-center h-full py-16 px-4 text-center">
                {payoutOnly ? (
                  <>
                    <Recycle className="mb-2 h-10 w-10 text-blue-500" />
                    <p className="text-sm font-semibold text-blue-700">Buying empty bottles only</p>
                    <p className="mt-1 text-xs text-slate-400">Add a product to make this a sale instead</p>
                  </>
                ) : (
                  <>
                    {entryMode === 'damage' ? (
                      <>
                        <TriangleAlert className="mb-2 h-10 w-10 text-red-500" />
                        <p className="text-sm font-semibold text-red-700">Tap each damaged product</p>
                        <p className="mt-1 text-xs text-slate-400">It will be recorded as a sale and an equal damage deduction.</p>
                      </>
                    ) : (
                      <>
                        <ShoppingCart className="mb-2 h-10 w-10 text-slate-400" />
                        <p className="text-sm text-slate-400">Tap a product to add it to the {entryMode === 'return' ? 'returns' : 'sale'}</p>
                      </>
                    )}
                  </>
                )}
              </div>
            ) : (
              <div className="p-3 space-y-2">
                {entryMode === 'damage' ? (
                  <>
                    <div className="px-1 text-xs font-bold uppercase tracking-wide text-red-700">Damaged products</div>
                    {damageCart.map((line) => (
                      <div key={`damage-${line.product.id}`} className="rounded-xl border-2 border-red-200 bg-red-50 p-1">
                        <CartLineRow
                          line={line}
                          formatMoney={formatMoney}
                          onChangeQuantity={(id, delta) => changeQuantity(id, delta, 'damage')}
                          onRemove={(id) => removeLine(id, 'damage')}
                        />
                      </div>
                    ))}
                  </>
                ) : (
                  <>
                    {cart.length > 0 && <div className="px-1 text-xs font-bold uppercase tracking-wide text-emerald-700">Products purchased</div>}
                    {cart.map((line) => (
                      <CartLineRow
                        key={line.product.id}
                        line={line}
                        formatMoney={formatMoney}
                        onChangeQuantity={(id, delta) => changeQuantity(id, delta, 'sale')}
                        onRemove={(id) => removeLine(id, 'sale')}
                      />
                    ))}
                    {returnCart.length > 0 && <div className="px-1 pt-2 text-xs font-bold uppercase tracking-wide text-orange-700">Products returned</div>}
                    {returnCart.map((line) => (
                      <div key={`return-${line.product.id}`} className="rounded-xl border-2 border-orange-200 bg-orange-50 p-1">
                        <CartLineRow
                          line={line}
                          formatMoney={formatMoney}
                          onChangeQuantity={(id, delta) => changeQuantity(id, delta, 'return')}
                          onRemove={(id) => removeLine(id, 'return')}
                        />
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
          </ScrollArea>

          <div className="flex max-h-[55%] shrink-0 flex-col border-t border-slate-200 bg-white">
            <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-3 py-2" role="region" aria-label="Bill summary" tabIndex={0}>
              {lastSubmittedBill ? (
                <div className="space-y-3">
                  {lastSubmittedBill.bottleCredit > 0 && (
                    <div className="flex justify-between text-sm font-semibold text-blue-700">
                      <span>Empty bottles ({lastSubmittedBill.bottleCount})</span>
                      <span>− Rs{formatMoney(lastSubmittedBill.bottleCredit)}</span>
                    </div>
                  )}
                  {lastSubmittedBill.discountAmount > 0 && (
                    <div className="flex justify-between text-sm font-semibold text-violet-700">
                      <span>Discount</span>
                      <span>− Rs{formatMoney(lastSubmittedBill.discountAmount)}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between rounded-lg bg-slate-900 px-4 py-3 text-white">
                    <span className="font-semibold">{lastSubmittedBill.total < 0 ? 'Refund Owed' : lastSubmittedBill.total === 0 ? 'Balanced' : 'Bill Total'}</span>
                    <span className="text-2xl font-bold">Rs{formatMoney(Math.abs(lastSubmittedBill.total))}</span>
                  </div>

                  {lastSubmittedBill.total <= 0 ? (
                    <div className="rounded-lg border-2 border-orange-200 bg-orange-50 px-4 py-3 text-center">
                      <div className="text-sm font-semibold text-orange-800">
                        {lastSubmittedBill.total < 0 ? 'Refund recorded' : 'No payment required'}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1 rounded-lg border bg-white px-4 py-3">
                      {lastSubmittedBill.payments.map(payment => <div key={payment.method} className="flex justify-between gap-3">
                        <span>{payment.method.toUpperCase()}</span><strong>Rs{formatMoney(payment.amount)}</strong>
                      </div>)}
                    </div>
                  )}
                  {lastSubmittedBill.customerName && <p className="text-center text-sm">Customer: {lastSubmittedBill.customerName}</p>}

                  <p className="text-center text-xs font-medium text-slate-500">
                    The next scan, tap, or POS action will clear this bill.
                  </p>
                </div>
              ) : entryMode === 'damage' ? (
                <div className="space-y-3">
                  <div className="rounded-xl border-2 border-red-200 bg-red-50 p-4">
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-bold text-red-900">Damage value</span>
                      <span className="text-2xl font-extrabold text-red-700">Rs{formatMoney(damageTotal)}</span>
                    </div>
                    <p className="mt-2 text-sm text-red-800">
                      Office records will show this value in Sales and subtract the same value under Damage. Stock reduces once.
                    </p>
                  </div>
                </div>
              ) : payoutOnly ? (
                <>
                  <div className="space-y-1 rounded-lg border-2 border-blue-200 bg-blue-50 px-3 py-2 text-sm">
                    <div className="font-semibold text-blue-900">Empty bottles collected</div>
                    {selectedBottles.map((bottle) => (
                      <div key={bottleKey(bottle)} className="flex justify-between text-blue-800">
                        <span>{bottle.quantity} × {bottle.type} {bottle.unit}</span>
                        <span>Rs{formatMoney(bottle.quantity * bottle.unit_price)}</span>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center justify-between rounded-lg bg-blue-50 px-3 py-1.5">
                    <span className="text-sm font-semibold text-slate-700">Cash to Give Customer</span>
                    <span className="text-xl font-bold text-blue-700">Rs{formatMoney(bottleCredit)}</span>
                  </div>

                  <p className="text-sm text-slate-500">
                    No products are being sold. This payout is recorded directly against the active cashier session.
                  </p>

                </>
              ) : (
              <>
              {(returnSubtotal > 0 || bottleCredit > 0 || discountAmount > 0) && (
                <div className="space-y-1 text-sm">
                  <div className="flex justify-between text-slate-600">
                    <span>Product subtotal</span>
                    <span>Rs{formatMoney(cartSubtotal)}</span>
                  </div>
                  {returnSubtotal > 0 && (
                    <div className="flex justify-between rounded-md bg-orange-100 px-2 py-1 font-bold text-orange-900">
                      <span>Returned products</span>
                      <span>− Rs{formatMoney(returnSubtotal)}</span>
                    </div>
                  )}
                  <div className="flex justify-between font-semibold text-blue-700">
                    <span>Empty bottles ({returnedBottleCount})</span>
                    <span>− Rs{formatMoney(bottleCredit)}</span>
                  </div>
                  {discountAmount > 0 && (
                    <div className="flex justify-between rounded-md bg-violet-100 px-2 py-1 font-bold text-violet-900">
                      <span>Discount</span>
                      <span>− Rs{formatMoney(discountAmount)}</span>
                    </div>
                  )}
                </div>
              )}
              <Button
                type="button"
                variant="outline"
                className={`h-12 w-full gap-2 font-semibold ${discountAmount > 0 ? 'border-violet-400 bg-violet-50 text-violet-800' : 'text-violet-700'}`}
                onClick={() => setDiscountPadOpen(true)}
                disabled={totalBeforeDiscount <= 0.01}
              >
                <BadgePercent className="h-5 w-5" />
                {discountAmount > 0 ? `Discount: Rs${formatMoney(discountAmount)}` : 'Add Discount'}
              </Button>
              <div className={`flex items-center justify-between rounded-lg border-2 px-4 py-3 ${
                refundDue
                  ? 'border-orange-700 bg-orange-600 text-white shadow-md'
                  : 'border-emerald-200 bg-emerald-50'
              }`}>
                <span className={`font-bold ${refundDue ? 'text-base uppercase tracking-wide text-white' : 'text-sm text-slate-700'}`}>
                  {refundDue ? 'Refund Owed' : isEvenBottleExchange ? 'Balanced' : 'Total Payable'}
                </span>
                <span className={`font-extrabold ${refundDue ? 'text-3xl text-white' : 'text-xl text-emerald-700'}`}>
                  Rs{formatMoney(Math.abs(cartTotal))}
                </span>
              </div>

              {isEvenBottleExchange && (
                <div className="rounded-lg border-2 border-emerald-300 bg-emerald-50 px-3 py-2 text-center">
                  <div className="font-bold text-emerald-800">Even Exchange</div>
                  <div className="text-sm font-medium text-emerald-700">No cash, card, or credit payment is required.</div>
                </div>
              )}

              {refundDue && (
                  <div className="rounded-lg border-2 border-orange-500 bg-orange-50 px-3 py-3 text-center">
                    <div className="text-sm font-bold text-orange-900">Refund will be recorded as cash</div>
                  </div>
              )}

              {cartTotal > 0 && (
                <div className="grid grid-cols-2 gap-2 lg:grid-cols-4" role="group" aria-label="Payment method">
                  {(['cash', 'card', 'split', 'credit'] as const).map((method) => {
                    const selected = method === 'credit' ? saleType === 'credit' : saleType === 'cash' && paymentMethod === method;
                    return (
                      <Button
                        key={method}
                        type="button"
                        variant={selected ? 'default' : 'outline'}
                        aria-pressed={selected}
                        aria-haspopup="dialog"
                        disabled={charging || (!isOnline && method !== 'cash') || (method === 'split' && payableAmount < 0.02)}
                        className="h-14 px-2 text-base font-semibold capitalize sm:text-lg"
                        onClick={() => {
                          setSaleType(method === 'credit' ? 'credit' : 'cash');
                          if (method !== 'credit') setPaymentMethod(method);
                          setCheckoutDetailsOpen(true);
                        }}
                      >
                        {method}
                      </Button>
                    );
                  })}
                </div>
              )}

              </>
              )}
            </div>
            {!lastSubmittedBill && (
              <div className="shrink-0 border-t border-slate-200 px-3 py-2">
                {entryMode === 'damage' ? (
                  <Button
                    onClick={handleRecordDamage}
                    disabled={needsClosing || charging || damageCart.length === 0}
                    size="lg"
                    className="h-12 w-full bg-red-600 text-base font-bold hover:bg-red-700"
                  >
                    <TriangleAlert className="mr-2 h-6 w-6" />
                    {charging ? 'Recording...' : 'Confirm Damage'}
                  </Button>
                ) : payoutOnly ? (
                  <Button
                    onClick={handleSubmitBottlePayout}
                    disabled={needsClosing || charging}
                    size="lg"
                    className="h-12 w-full bg-blue-600 text-base font-semibold hover:bg-blue-700"
                  >
                    {charging ? 'Recording...' : 'Record Cash Payout'}
                  </Button>
                ) : (
                  <Button
                    onClick={() => {
                      if (cartTotal > 0) {
                        setCheckoutDetailsOpen(true);
                      } else {
                        void handleCompleteSale();
                      }
                    }}
                    disabled={needsClosing || charging || (cart.length === 0 && returnCart.length === 0)}
                    size="lg"
                    className={`w-full h-12 text-base font-semibold ${
                      refundDue
                        ? 'bg-red-600 hover:bg-red-700 ring-2 ring-red-200'
                        : saleType === 'credit' ? 'bg-amber-600 hover:bg-amber-700' : 'bg-emerald-600 hover:bg-emerald-700'
                    }`}
                  >
                    {charging
                      ? 'Submitting...'
                      : isEvenBottleExchange
                        ? 'Complete Even Exchange'
                        : refundDue
                          ? `Submit Rs${formatMoney(Math.abs(cartTotal))} Refund`
                        : saleType === 'credit'
                          ? 'Complete Credit Sale'
                          : 'Complete Sale'}
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <Dialog open={bottleDialogOpen} onOpenChange={setBottleDialogOpen}>
        <DialogContent className="max-w-5xl p-6 sm:p-8" onCloseAutoFocus={focusSearchOnDialogClose}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-3 text-2xl">
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-blue-100">
                <Recycle className="h-6 w-6 text-blue-700" />
              </span>
              Collect Empty Bottles
            </DialogTitle>
          </DialogHeader>

          <div className="max-h-[62vh] overflow-y-auto">
            <div className="grid gap-3 py-1 min-[440px]:grid-cols-2 sm:grid-cols-3 lg:grid-cols-4">
              {bottlePrices.map((bottle) => {
                const key = bottleKey(bottle);
                const quantity = bottleQuantities[key] || 0;
                const unitPrice = bottleUnitPrice(bottle);
                const label = `${bottle.type} ${bottle.unit}`;
                return (
                  <div
                    key={key}
                    className={`rounded-xl border-2 p-3 ${quantity > 0 ? 'border-blue-400 bg-blue-50' : 'border-slate-200 bg-white'}`}
                  >
                    <div className="text-base font-bold leading-tight text-slate-900">{bottle.type}</div>
                    <div className="text-xs text-slate-500">{bottle.unit}</div>
                    <Button
                      type="button"
                      variant="outline"
                      className="mt-2 h-auto min-h-10 w-full flex-wrap gap-x-2 py-1 text-xs"
                      aria-label={`Edit unit price for ${label}, Rs${formatMoney(unitPrice)} each`}
                      onClick={() => setBottlePadTarget({ bottle, field: 'price' })}
                    >
                      <span>Rs{formatMoney(unitPrice)} each</span>
                      <span className="text-blue-700">Edit price</span>
                    </Button>
                    <div className="mt-2 grid grid-cols-[2.25rem_minmax(0,1fr)_2.25rem] items-center gap-1 sm:grid-cols-[3.25rem_minmax(0,1fr)_3.25rem]">
                      <Button
                        type="button"
                        className="h-14 bg-red-600 px-0 text-white hover:bg-red-700 disabled:bg-slate-200 disabled:text-slate-400"
                        aria-label={`Remove one ${label}`}
                        disabled={quantity === 0}
                        onClick={() => {
                          setBottleQuantities((previous) => ({
                            ...previous,
                            [key]: Math.max(0, quantity - 1),
                          }));
                        }}
                      >
                        <Minus className="h-5 w-5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-14 px-0 text-2xl font-extrabold text-slate-900"
                        aria-label={`Set quantity for ${label}, currently ${quantity}`}
                        onClick={() => setBottlePadTarget({ bottle, field: 'quantity' })}
                      >
                        {quantity}
                      </Button>
                      <Button
                        type="button"
                        className="h-14 bg-blue-600 px-0 hover:bg-blue-700"
                        aria-label={`Add one ${label}`}
                        disabled={quantity >= 99999}
                        onClick={() => {
                          setBottleQuantities((previous) => ({
                            ...previous,
                            [key]: quantity + 1,
                          }));
                        }}
                      >
                        <Plus className="h-5 w-5" />
                      </Button>
                    </div>
                    <div className="mt-1 text-center text-xs font-semibold text-blue-700">
                      Rs{formatMoney(quantity * unitPrice)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between rounded-lg bg-slate-900 px-4 py-2.5 text-white">
            <div className="flex items-baseline gap-2">
              <span className="text-xl font-bold">
                {payoutOnly ? 'Pay Out' : 'Deduct'} Rs{formatMoney(bottleCredit)}
              </span>
              <span className="text-xs text-slate-400">{returnedBottleCount} bottles</span>
            </div>
            <Button type="button" className="h-11 bg-blue-600 px-6 font-semibold hover:bg-blue-700" onClick={() => setBottleDialogOpen(false)}>
              {payoutOnly ? 'Done' : 'Apply Deduction'}
            </Button>
          </div>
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

      {bottlePadTarget && (
        <NumberPadDialog
          open
          onOpenChange={(open) => { if (!open) setBottlePadTarget(null); }}
          initialValue={String(bottlePadTarget.field === 'price'
            ? bottleUnitPrice(bottlePadTarget.bottle)
            : bottleQuantities[bottleKey(bottlePadTarget.bottle)] || 0)}
          onConfirm={(value) => {
            const key = bottleKey(bottlePadTarget.bottle);
            if (bottlePadTarget.field === 'price') {
              const price = Number(value);
              if (!Number.isFinite(price) || price <= 0 || price > MAX_BOTTLE_UNIT_PRICE) {
                toast({
                  title: 'Invalid bottle price',
                  description: `Enter a unit price between Rs0.01 and Rs${formatMoney(MAX_BOTTLE_UNIT_PRICE)}.`,
                  variant: 'destructive',
                });
                return false;
              }
              setBottlePriceOverrides((previous) => ({ ...previous, [key]: price }));
            } else {
              const quantity = Math.max(0, Math.min(99999, parseInt(value, 10) || 0));
              setBottleQuantities((previous) => ({ ...previous, [key]: quantity }));
            }
          }}
          confirmLabel={bottlePadTarget.field === 'price' ? 'Set Price' : 'Set Quantity'}
          title={`${bottlePadTarget.bottle.type} ${bottlePadTarget.bottle.unit} — ${bottlePadTarget.field === 'price' ? 'Unit Price' : 'Quantity'}`}
          integerOnly={bottlePadTarget.field === 'quantity'}
          valuePrefix={bottlePadTarget.field === 'price' ? 'Rs' : 'Qty'}
        />
      )}

      <NumberPadDialog
        open={discountPadOpen}
        onOpenChange={setDiscountPadOpen}
        onCloseAutoFocus={focusSearchOnDialogClose}
        initialValue={discountAmount > 0 ? discountAmount.toFixed(2) : ''}
        onConfirm={(value) => {
          const entered = Math.max(0, parseFloat(value) || 0);
          const maximum = Math.max(0, Math.round((totalBeforeDiscount - 0.01) * 100) / 100);
          const applied = Math.min(entered, maximum);
          setDiscount(applied > 0 ? applied.toFixed(2) : '');
          if (entered > maximum) {
            toast({
              title: 'Discount adjusted',
              description: `The maximum discount for this bill is Rs${formatMoney(maximum)}.`,
            });
          }
        }}
        confirmLabel="Apply Discount"
        title="Bill Discount"
        valuePrefix="Rs"
      />

      <NumberPadDialog
        open={checkoutDetailsOpen && saleType === 'cash' && paymentMethod === 'cash'}
        onOpenChange={setCheckoutDetailsOpen}
        onCloseAutoFocus={focusSearchOnDialogClose}
        initialValue=""
        onSubmit={(value) => void handleCompleteSale({ cashTendered: Number(value) })}
        confirmLabel="Complete Sale"
        title="Cash Received"
        total={Number(cartTotal.toFixed(2))}
        quickAmounts={[500, 1000, 2000, 5000]}
        formatMoney={formatMoney}
        items={cart.map(({ product, quantity }) => ({
          id: product.id,
          name: product.name,
          quantity,
          lineTotal: quantity * Number(product.price),
          image_url: product.image_url,
        }))}
      />

      <Dialog
        open={checkoutDetailsOpen && (saleType === 'credit' || paymentMethod !== 'cash')}
        onOpenChange={(open) => {
          setCheckoutDetailsOpen(open);
          if (!open) {
            setSelectedCardTerminal(null);
            setSplitCash('');
          }
        }}
      >
        <DialogContent
          className="max-h-[95dvh] w-[calc(100%-2rem)] max-w-2xl gap-5 overflow-y-auto rounded-lg p-5 sm:p-8"
          onCloseAutoFocus={focusSearchOnDialogClose}
        >
          <DialogHeader>
            <DialogTitle className="text-2xl">{saleType === 'credit' ? 'Complete credit sale' : paymentMethod === 'split' ? 'Split cash and card payment' : 'Confirm card payment'}</DialogTitle>
            <DialogDescription className="text-base">
              {saleType === 'credit'
                ? 'Select the account for this credit sale.'
                : paymentMethod === 'split'
                  ? `Enter the cash portion of Rs${formatMoney(cartTotal)}, then choose the terminal for the remainder.`
                  : `Charge Rs${formatMoney(cartTotal)} on the terminal, then select it below.`}
            </DialogDescription>
          </DialogHeader>
          {saleType === 'credit' ? (
            <>
              <div className="space-y-4 rounded-lg border border-amber-200 bg-amber-50 p-3 sm:p-4">
                <Select value={creditCustomerId} onValueChange={setCreditCustomerId}>
                  <SelectTrigger className="h-14 bg-white text-lg"><SelectValue placeholder="Select customer" /></SelectTrigger>
                  <SelectContent>{creditCustomers.map(customer => <SelectItem className="min-h-12 text-base" key={customer.id} value={customer.id}>{customer.name} · Rs{Number(customer.outstanding_balance).toFixed(2)} due</SelectItem>)}</SelectContent>
                </Select>
                <div className="grid grid-cols-2 gap-2">
                  <Button type="button" className="h-20 text-lg font-bold sm:h-28 sm:text-2xl" aria-pressed={creditMode === 'full'} variant={creditMode === 'full' ? 'default' : 'outline'} onClick={() => setCreditMode('full')}>Full credit</Button>
                  <Button type="button" className="h-20 text-lg font-bold sm:h-28 sm:text-2xl" aria-pressed={creditMode === 'partial'} variant={creditMode === 'partial' ? 'default' : 'outline'} onClick={() => setCreditMode('partial')}>Part credit</Button>
                </div>
                {creditMode === 'partial' && <div className="grid grid-cols-2 gap-2">
                  <Label className="space-y-2 text-base">Credit portion<Input className="h-14 text-lg" type="number" min="0.01" max={Math.max(0, cartTotal - 0.01)} step="0.01" value={creditPortion} onChange={event => setCreditPortion(event.target.value)} /></Label>
                  <Label className="space-y-2 text-base">Pay remainder by<Select value={creditRemainderMethod} onValueChange={(method: typeof creditRemainderMethod) => setCreditRemainderMethod(method)}>
                    <SelectTrigger className="h-14 text-lg"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="cash">Cash</SelectItem><SelectItem value="seylan">Seylan</SelectItem><SelectItem value="dfcc">DFCC</SelectItem></SelectContent>
                  </Select></Label>
                  {creditRemainder !== null && <p className="col-span-2 text-sm font-medium">Collect Rs{formatMoney(creditRemainder)} by {creditRemainderMethod.toUpperCase()}.</p>}
                </div>}
              </div>
              <Button
                className="h-16 w-full text-xl font-bold sm:h-20 sm:text-2xl"
                disabled={needsClosing || charging || !creditCustomerId || (creditMode === 'partial' && !validCreditPart)}
                onClick={() => {
                  setCheckoutDetailsOpen(false);
                  void handleCompleteSale();
                }}
              >
                Confirm Credit Sale
              </Button>
            </>
          ) : (
            <>
              {paymentMethod === 'split' && (
                <div className="space-y-3 rounded-lg border bg-slate-50 p-3">
                  <div className="space-y-2">
                    <Label htmlFor="split-cash" className="text-base">Cash portion</Label>
                    <Input
                      id="split-cash"
                      className="h-14 bg-white text-lg"
                      type="number"
                      inputMode="decimal"
                      min="0.01"
                      max={Number((cartTotal - 0.01).toFixed(2))}
                      step="0.01"
                      value={splitCash}
                      onChange={(event) => setSplitCash(event.target.value)}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2" aria-live="polite">
                    <span>Card remainder</span>
                    <strong className="text-xl">{splitCardAmount === null ? '—' : `Rs${formatMoney(splitCardAmount)}`}</strong>
                  </div>
                  {splitCash !== '' && !validSplitCash && (
                    <p className="text-sm text-destructive">Enter a cash amount below the total, with up to two decimal places.</p>
                  )}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3" role="group" aria-label="Card terminal">
                {(['seylan', 'dfcc'] as const).map((terminal) => {
                  const selected = selectedCardTerminal === terminal;
                  return (
                    <Button
                      key={terminal}
                      type="button"
                      variant={selected ? 'default' : 'outline'}
                      aria-pressed={selected}
                      className="h-28 text-2xl font-bold sm:h-36 sm:text-3xl"
                      disabled={charging}
                      onClick={() => setSelectedCardTerminal(terminal)}
                    >
                      {terminal === 'seylan' ? 'Seylan' : 'DFCC'}
                    </Button>
                  );
                })}
              </div>
              <Button
                type="button"
                className="h-16 w-full text-xl font-bold sm:h-20 sm:text-2xl"
                disabled={needsClosing || charging || !selectedCardTerminal || (paymentMethod === 'split' && !validSplitCash)}
                onClick={() => {
                  if (!selectedCardTerminal) return;
                  setCheckoutDetailsOpen(false);
                  setSelectedCardTerminal(null);
                  setSplitCash('');
                  void handleCompleteSale({ cardTerminal: selectedCardTerminal });
                }}
              >
                Complete Sale
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
