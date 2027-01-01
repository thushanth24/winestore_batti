import { DashboardTabPanel } from '@/components/layout/DashboardTabPanel';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { PaginationControls, RowsPerPage } from '@/components/ui/PaginationControls';
import { usePagination } from '@/hooks/usePagination';
import { Skeleton } from '@/components/ui/skeleton';
import { Loader2, RefreshCw, ClipboardCheck, Eye, Pencil, ShieldCheck, Camera } from 'lucide-react';

interface Product {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  current_stock: number;
  category_id: string | null;
  categories?: {
    name: string;
  };
}

interface Category {
  id: string;
  name: string;
}

interface StockCountSession {
  id: string;
  update_date: string;
  label: string;
  status: 'draft' | 'approved';
}

interface StockEntryForm {
  previous_stock: number;
  actual_stock: number | '';
  lastUpdateDate?: string;
  status?: 'draft' | 'approved';
}

const defaultDate = new Date().toISOString().split('T')[0];
const getErrorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

export default function StockUpdatePage() {
  const { compact, pageSize } = useDashboardPageSize(12, 330, 85);
  const [stockTab, setStockTab] = useState("counts");
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [filteredProducts, setFilteredProducts] = useState<Product[]>([]);
  const [stockEntries, setStockEntries] = useState<Record<string, StockEntryForm>>({});
  const [stockSessions, setStockSessions] = useState<StockCountSession[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedDate, setSelectedDate] = useState(defaultDate);
  const [selectedSessionLabel, setSelectedSessionLabel] = useState('Session 1');
  const [latestUpdateDate, setLatestUpdateDate] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [entriesLoading, setEntriesLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [approving, setApproving] = useState(false);
  const [reviewMode, setReviewMode] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerMessage, setScannerMessage] = useState('Tap Start camera, then point at the QR code or barcode.');
  const [scannerStarting, setScannerStarting] = useState(false);
  const dateChangeRequestedRef = useRef(false);
  const initialDateRef = useRef(defaultDate);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scannerControlsRef = useRef<IScannerControls | null>(null);
  const scannerStreamRef = useRef<MediaStream | null>(null);
  const { toast } = useToast();

  const {
    currentData: paginatedProducts,
    currentPage,
    totalPages,
    goToPage,
    canGoNext,
    canGoPrevious,
    sizeControl,
  } = usePagination({ data: filteredProducts, itemsPerPage: pageSize });

  const fetchStockSessionsForDate = useCallback(async (date: string) => {
    if (!date) {
      setStockSessions([]);
      return;
    }

    try {
      const { data, error } = await supabase
        .from('stock_count_sessions')
        .select('id, update_date, label, status')
        .eq('update_date', date)
        .order('created_at', { ascending: true })
        .overrideTypes<StockCountSession[], { merge: false }>();

      if (error) throw error;

      setStockSessions(data || []);
    } catch (error) {
      console.error('Error fetching stock count sessions:', error);
      setStockSessions([]);
    }
  }, []);

  const fetchStockUpdatesForDate = useCallback(async (date: string, sessionLabel: string, productList: Product[]) => {
    if (!date || !sessionLabel.trim() || !productList.length) {
      setStockEntries({});
      return;
    }

    setEntriesLoading(true);
    try {
      const { data, error } = await supabase
        .from('stock_updates')
        .select('product_id, previous_stock, actual_stock, update_date, status, stock_count_sessions!inner(label)')
        .eq('update_date', date)
        .eq('stock_count_sessions.label', sessionLabel.trim());

      if (error) throw error;

      const updatesMap = new Map(
        (data || []).map(update => [update.product_id, update])
      );

      const nextEntries = productList.reduce<Record<string, StockEntryForm>>((acc, product) => {
        const match = updatesMap.get(product.id);
        const baseline = typeof match?.previous_stock === 'number'
          ? match.previous_stock
          : product.current_stock ?? 0;

        acc[product.id] = {
          previous_stock: baseline,
          actual_stock: typeof match?.actual_stock === 'number' ? match.actual_stock : '',
          lastUpdateDate: match?.update_date || undefined,
          status: match?.status,
        };

        return acc;
      }, {});

      setStockEntries(nextEntries);
      setHasUnsavedChanges(false);
    } catch (error) {
      console.error('Error fetching stock updates:', error);
      toast({
        title: 'Error',
        description: 'Failed to load stock updates for the selected date.',
        variant: 'destructive',
      });
    } finally {
      setEntriesLoading(false);
    }
  }, [toast]);

  const loadProductsAndCategories = useCallback(async (date: string, showGlobalLoader = true) => {
    if (showGlobalLoader) {
      setLoading(true);
    }

    try {
      const [
        { data: productsData, error: productsError },
        { data: categoriesData, error: categoriesError },
        { data: latestData, error: latestError },
      ] = await Promise.all([
        supabase
          .from('products')
          .select('id, name, sku, barcode, current_stock, category_id, categories(name)')
          .order('name')
          .overrideTypes<Product[], { merge: false }>(),
        supabase
          .from('categories')
          .select('id, name')
          .order('name'),
        supabase
          .from('stock_updates')
          .select('update_date')
          .order('update_date', { ascending: false })
          .limit(1),
      ]);

      if (productsError) throw productsError;
      if (categoriesError) throw categoriesError;
      if (latestError) throw latestError;

      const sortedProducts = (productsData || []).sort((a, b) =>
        a.name.localeCompare(b.name)
      );

      setProducts(sortedProducts);
      setFilteredProducts(sortedProducts);
      setCategories(categoriesData || []);
      setLatestUpdateDate(latestData?.[0]?.update_date ?? null);

      if (sortedProducts.length) {
        await fetchStockSessionsForDate(date);
        await fetchStockUpdatesForDate(date, selectedSessionLabel, sortedProducts);
      } else {
        setStockSessions([]);
        setStockEntries({});
      }
    } catch (error) {
      console.error('Error loading stock data:', error);
      toast({
        title: 'Error',
        description: 'Failed to load products for stock updates.',
        variant: 'destructive',
      });
    } finally {
      if (showGlobalLoader) {
        setLoading(false);
      }
    }
  }, [fetchStockSessionsForDate, fetchStockUpdatesForDate, selectedSessionLabel, toast]);

  useEffect(() => {
    loadProductsAndCategories(initialDateRef.current);
  }, [loadProductsAndCategories]);

  useEffect(() => {
    if (!dateChangeRequestedRef.current) return;
    if (!selectedDate || !products.length) return;

    fetchStockSessionsForDate(selectedDate);
    fetchStockUpdatesForDate(selectedDate, selectedSessionLabel, products);
    dateChangeRequestedRef.current = false;
  }, [selectedDate, selectedSessionLabel, products, fetchStockSessionsForDate, fetchStockUpdatesForDate]);

  useEffect(() => {
    if (!selectedDate || !products.length) return;
    fetchStockUpdatesForDate(selectedDate, selectedSessionLabel, products);
  }, [selectedSessionLabel, selectedDate, products, fetchStockUpdatesForDate]);

  useEffect(() => {
    let filtered = [...products];

    if (selectedCategory !== 'all') {
      filtered = filtered.filter(product => product.category_id === selectedCategory);
    }

    if (searchTerm.trim()) {
      const searchLower = searchTerm.trim().toLowerCase();
      filtered = filtered.filter(product =>
        product.name.toLowerCase().includes(searchLower) ||
        (product.barcode || '').toLowerCase().includes(searchLower)
      );
    }

    setFilteredProducts(filtered);
  }, [products, selectedCategory, searchTerm]);

  const stats = useMemo(() => {
    let completed = 0;
    let pending = 0;

    products.forEach(product => {
      const entry = stockEntries[product.id];

      if (!entry || entry.actual_stock === '' || entry.actual_stock === undefined) {
        pending += 1;
        return;
      }

      completed += 1;
    });

    return { completed, pending };
  }, [products, stockEntries]);

  const handleDateChange = (value: string) => {
    setSelectedDate(value);
    dateChangeRequestedRef.current = true;
  };

  const handleSessionChange = (value: string) => {
    setSelectedSessionLabel(value);
    setHasUnsavedChanges(false);
  };

  const handleEntryChange = (productId: string, value: string) => {
    setStockEntries(prev => {
      const existing = prev[productId] ?? { previous_stock: 0, actual_stock: '' as number | '' };
      const nextEntries = { ...prev };
      const parsedValue = value === '' ? '' : Math.max(0, parseInt(value, 10) || 0);

      nextEntries[productId] = {
        ...existing,
        actual_stock: parsedValue,
      };

      return nextEntries;
    });

    setHasUnsavedChanges(true);
  };

  const handleSaveStockUpdates = async () => {
    if (!selectedDate) {
      toast({
        title: 'Date required',
        description: 'Please pick a date before saving stock updates.',
        variant: 'destructive',
      });
      return;
    }

    if (!selectedSessionLabel.trim()) {
      toast({
        title: 'Session required',
        description: 'Enter a stock count session, for example Morning or Evening.',
        variant: 'destructive',
      });
      return;
    }

    const payload = Object.entries(stockEntries)
      .filter(([, entry]) => entry.actual_stock !== '' && entry.actual_stock !== undefined)
      .map(([productId, entry]) => ({
        product_id: productId,
        actual_stock: Number(entry.actual_stock),
      }));

    if (!payload.length) {
      toast({
        title: 'No updates to save',
        description: 'Enter the actual stock for at least one product.',
        variant: 'destructive',
      });
      return;
    }

    setSubmitting(true);
    try {
      const { error } = await supabase.rpc('save_stock_update_draft', {
        p_update_date: selectedDate,
        p_session_label: selectedSessionLabel.trim(),
        p_items: payload.map(item => ({
          product_id: item.product_id,
          actual_stock: item.actual_stock,
        })),
      });

      if (error) throw error;

      toast({
        title: 'Draft saved',
        description: `${payload.length} physical count${payload.length === 1 ? '' : 's'} saved. Product stock has not changed.`,
      });

      await loadProductsAndCategories(selectedDate, false);
      await fetchStockSessionsForDate(selectedDate);
      setHasUnsavedChanges(false);
    } catch (error: unknown) {
      console.error('Error saving stock updates:', error);
      toast({
        title: 'Unable to save stock updates',
        description: getErrorMessage(error, 'Please try again or contact an administrator.'),
        variant: 'destructive',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const selectedSession = stockSessions.find(session => session.label === selectedSessionLabel.trim());
  const approvedForDate = selectedSession?.status === 'approved' || Object.values(stockEntries).some(entry => entry.status === 'approved');
  const countedProducts = products.filter(product => {
    const actualStock = stockEntries[product.id]?.actual_stock;
    return actualStock !== '' && actualStock !== undefined;
  });
  const hasCountedProducts = countedProducts.length > 0;

  const handleApproveStockUpdates = async () => {
    if (!hasCountedProducts || approvedForDate) return;

    setApproving(true);
    try {
      const { data, error } = await supabase.rpc<number>('approve_stock_updates', {
        p_update_date: selectedDate,
        p_session_label: selectedSessionLabel.trim(),
      });
      if (error) throw error;

      toast({
        title: 'Stock counts approved',
        description: `${Number(data) || countedProducts.length} product stock${Number(data) === 1 ? '' : 's'} updated. Uncounted products were unchanged.`,
      });
      await loadProductsAndCategories(selectedDate, false);
      await fetchStockSessionsForDate(selectedDate);
    } catch (error: unknown) {
      console.error('Error approving stock updates:', error);
      toast({
        title: 'Unable to approve stock counts',
        description: getErrorMessage(error, 'No product stock was changed. Please try again.'),
        variant: 'destructive',
      });
    } finally {
      setApproving(false);
    }
  };

  const handleResetFilters = () => {
    setSelectedCategory('all');
    setSearchTerm('');
  };

  const stopScanner = useCallback(() => {
    scannerControlsRef.current?.stop();
    scannerControlsRef.current = null;
    scannerStreamRef.current?.getTracks().forEach(track => track.stop());
    scannerStreamRef.current = null;

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startScanner = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setScannerMessage('Camera access is not supported in this browser. Use manual search instead.');
      return;
    }

    stopScanner();
    setScannerStarting(true);

    try {
      setScannerMessage('Starting camera...');

      if (!videoRef.current) {
        setScannerMessage('Scanner preview is not ready. Close and try again.');
        return;
      }

      const openCamera = async () => {
        try {
          return await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          });
        } catch {
          return navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }
      };

      const timeout = new Promise<never>((_, reject) => {
        window.setTimeout(() => reject(new Error('Camera startup timed out')), 12000);
      });
      const stream = await Promise.race([openCamera(), timeout]);

      scannerStreamRef.current = stream;
      videoRef.current.srcObject = stream;
      videoRef.current.muted = true;
      videoRef.current.playsInline = true;

      try {
        await videoRef.current.play();
      } catch {
        // iOS can start the stream while play() reports an interruption.
      }

      setScannerMessage('Camera open. Scanning...');

      const codeReader = new BrowserMultiFormatReader(undefined, {
        delayBetweenScanAttempts: 150,
        delayBetweenScanSuccess: 300,
        tryPlayVideoTimeout: 10000,
      });

      const controls = await codeReader.decodeFromStream(
        stream,
        videoRef.current,
        (result) => {
          if (!result) return;

          const rawValue = result.getText().trim();
          if (!rawValue) return;

          setSearchTerm(rawValue);
          setScannerOpen(false);
          toast({
            title: 'Code scanned',
            description: rawValue,
          });
        },
      );

      scannerControlsRef.current = controls;
    } catch (error) {
      console.error('Unable to start scanner:', error);
      setScannerMessage('Camera did not start. In Safari, allow camera for this site and try Start camera again.');
    } finally {
      setScannerStarting(false);
    }
  }, [stopScanner, toast]);

  useEffect(() => {
    if (!scannerOpen) {
      stopScanner();
      setScannerStarting(false);
      setScannerMessage('Tap Start camera, then point at the QR code or barcode.');
    }

    return () => {
      stopScanner();
    };
  }, [scannerOpen, stopScanner]);

  if (loading) {
    return (
      <div className="w-full px-4 py-8 space-y-6">
        <div className="bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-2xl p-6 shadow-lg">
          <Skeleton className="h-8 w-48 bg-white/30" />
          <Skeleton className="h-4 w-3/4 mt-4 bg-white/20" />
        </div>
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 space-y-4">
          <Skeleton className="h-6 w-32" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      </div>
    );
  }

  return (
    <Tabs value={stockTab} onValueChange={setStockTab} className={compact ? "w-full space-y-2 pb-24 md:pb-0" : "w-full px-0 pt-0 pb-32 space-y-2 md:px-4 md:pt-8 md:pb-8 md:space-y-6"}>
      {compact && (
        <TabsList>
          <TabsTrigger value="counts">Stock counts</TabsTrigger>
          <TabsTrigger value="controls">Filters &amp; session</TabsTrigger>
        </TabsList>
      )}
      <DashboardTabPanel compact={compact} value="controls">
      <Card className="border border-slate-200 shadow-sm rounded-lg md:rounded-xl">
        <CardHeader className="px-2.5 pt-2 pb-1 md:px-6 md:pt-6 md:pb-4">
          <CardTitle className="flex flex-row items-center justify-between gap-2 md:flex-col md:items-start">
            <span className="text-base font-semibold md:text-lg">Stock Update Controls</span>
            <span className="truncate text-[11px] font-normal text-muted-foreground md:text-sm">
              Latest recorded stock date: {latestUpdateDate ? latestUpdateDate : 'No history yet'}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="px-2.5 pb-2 space-y-2 md:px-6 md:pb-6 md:space-y-6">
          <div className="grid grid-cols-2 items-start gap-2 md:gap-4 md:grid-cols-4">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="category" className="flex h-4 items-center text-xs md:text-sm">Category</Label>
              <Select value={selectedCategory} onValueChange={setSelectedCategory}>
                <SelectTrigger id="category" className="h-9 w-full bg-white text-sm md:h-10">
                  <SelectValue placeholder="Select category" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All categories</SelectItem>
                  {categories.map(category => (
                    <SelectItem key={category.id} value={category.id}>
                      {category.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor="date" className="flex h-4 items-center text-xs md:text-sm">Stock Date</Label>
              <div className="flex min-w-0 items-center md:gap-2">
                <Input
                  id="date"
                  type="date"
                  value={selectedDate}
                  max={defaultDate}
                  onChange={e => handleDateChange(e.target.value)}
                  className="h-9 min-w-0 bg-white text-sm md:h-10"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleDateChange(defaultDate)}
                  className="hidden h-9 shrink-0 px-3 text-sm md:inline-flex"
                >
                  Today
                </Button>
              </div>
              <p className="hidden text-xs text-muted-foreground md:block">
                Updates are always tied to a specific day. Editing older entries may be restricted to the latest date.
              </p>
            </div>
            <div className="col-span-2 min-w-0 space-y-1 md:col-span-1">
              <Label htmlFor="session" className="flex h-4 items-center text-xs md:text-sm">Session</Label>
              <Input
                id="session"
                type="text"
                list="stock-session-options"
                value={selectedSessionLabel}
                onChange={e => handleSessionChange(e.target.value)}
                placeholder="Morning"
                className="h-9 min-w-0 bg-white text-sm md:h-10"
              />
              <datalist id="stock-session-options">
                {stockSessions.map(session => (
                  <option key={session.id} value={session.label} />
                ))}
              </datalist>
              <p className="hidden text-xs text-muted-foreground md:block">
                Use a new name for another count on the same date.
              </p>
            </div>
            <div className="col-span-2 min-w-0 space-y-1 md:col-span-1">
              <Label htmlFor="search" className="flex h-4 items-center text-xs md:text-sm">Search</Label>
              <div className="flex min-w-0 items-center gap-1.5 md:block">
                <Input
                  id="search"
                  type="text"
                  placeholder="Name or barcode"
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  className="h-9 min-w-0 bg-white text-sm md:h-10"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setScannerMessage('Tap Start camera, then point at the QR code or barcode.');
                    setScannerOpen(true);
                  }}
                  className="h-9 shrink-0 gap-1.5 px-2 text-xs md:hidden"
                >
                  <Camera className="h-3.5 w-3.5" />
                  Scan
                </Button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5 md:flex md:flex-wrap md:items-center md:gap-3">
            <div className="col-span-3 flex items-center gap-1.5 text-xs text-muted-foreground md:col-span-1 md:text-sm">
              <ClipboardCheck className="h-3.5 w-3.5 text-green-600 md:h-4 md:w-4" />
              <span>{stats.completed} products recorded in {selectedSessionLabel.trim() || 'this session'}</span>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={handleResetFilters} className="h-8 justify-center px-2 text-xs md:ml-auto md:h-9 md:text-sm">
              Reset
            </Button>
            <Button
              type="button"
              onClick={() => loadProductsAndCategories(selectedDate, false)}
              variant="outline"
              size="sm"
              className="h-8 flex items-center justify-center gap-1.5 px-2 text-xs md:h-9 md:gap-2 md:text-sm"
            >
              <RefreshCw className="h-3.5 w-3.5 md:h-4 md:w-4" />
              Refresh
            </Button>
            <Button
              type="button"
              onClick={() => {
                setReviewMode(mode => !mode);
                if (compact) setStockTab('counts');
              }}
              variant={reviewMode ? 'default' : 'outline'}
              size="sm"
              className="h-8 flex items-center justify-center gap-1.5 px-2 text-xs md:h-9 md:gap-2 md:text-sm"
            >
              {reviewMode ? <Pencil className="h-3.5 w-3.5 md:h-4 md:w-4" /> : <Eye className="h-3.5 w-3.5 md:h-4 md:w-4" />}
              {reviewMode ? 'Enter' : 'Review'}
            </Button>
          </div>
        </CardContent>
      </Card>
      </DashboardTabPanel>
      <DashboardTabPanel compact={compact} value="counts">

      <Card className="border border-slate-200 shadow-sm rounded-lg md:rounded-xl">
        <CardHeader className="px-2.5 pt-2.5 pb-1.5 md:px-6 md:pt-6 md:pb-4">
          <CardTitle className="text-sm font-semibold md:text-lg">
            {reviewMode ? 'Review Stock Updates' : 'Enter Physical Stock'} ({filteredProducts.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="px-2.5 pb-2.5 space-y-2 relative md:px-6 md:pb-6 md:space-y-4">
          {entriesLoading && (
            <div className="absolute inset-0 bg-white/70 backdrop-blur-sm flex items-center justify-center z-10 rounded-xl">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                Loading stock entries...
              </div>
            </div>
          )}

          {filteredProducts.length === 0 ? (
            <div className="text-center py-12 border border-dashed rounded-xl">
              <p className="text-base font-medium text-gray-900">No products found</p>
              <p className="text-sm text-muted-foreground mt-2">
                Try a different filter or clear your search.
              </p>
            </div>
          ) : (
            <>
              <div className="space-y-1.5 md:hidden">
                {paginatedProducts.map(product => {
                  const entry = stockEntries[product.id];
                  const previous = entry?.previous_stock ?? product.current_stock;

                  return (
                    <div key={product.id} className="rounded-lg border border-slate-200 bg-white p-2 shadow-sm">
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 flex-1 text-xs font-semibold leading-snug text-slate-900">
                          {product.name}
                        </p>
                        <div className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-right">
                          <p className="text-[9px] font-medium uppercase text-slate-500">Previous</p>
                          <p className="text-xs font-semibold text-slate-800">{previous}</p>
                        </div>
                      </div>
                      <div className="mt-2">
                        {reviewMode ? (
                          <div className="flex h-9 items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-2">
                            <span className="text-xs font-medium text-slate-500">Actual stock</span>
                            {entry?.actual_stock === '' || entry?.actual_stock === undefined
                              ? <span className="text-xs font-semibold text-amber-600">Not counted</span>
                              : <span className="text-sm font-semibold text-slate-900">{entry.actual_stock}</span>}
                          </div>
                        ) : (
                          <Input
                            type="number"
                            inputMode="numeric"
                            min={0}
                            value={entry?.actual_stock ?? ''}
                            placeholder="Enter actual stock"
                            onChange={e => handleEntryChange(product.id, e.target.value)}
                            disabled={entriesLoading || submitting || approvedForDate}
                            className="h-9 text-sm"
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="hidden overflow-x-auto rounded-xl border md:block">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-slate-50">
                      <TableHead className="px-6 py-4 text-xs font-semibold text-slate-600 uppercase">Product</TableHead>
                      <TableHead className="px-6 py-4 text-xs font-semibold text-slate-600 uppercase text-right">Previous stock</TableHead>
                      <TableHead className="px-6 py-4 text-xs font-semibold text-slate-600 uppercase text-right">Actual stock</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {paginatedProducts.map(product => {
                      const entry = stockEntries[product.id];
                      const previous = entry?.previous_stock ?? product.current_stock;

                      return (
                        <TableRow key={product.id} className="hover:bg-slate-50/60 transition-colors">
                          <TableCell className="px-6 py-4">
                            <div className="space-y-1">
                              <p className="font-semibold text-slate-900">{product.name}</p>
                            </div>
                          </TableCell>
                          <TableCell className="px-6 py-4 text-right">
                            <span className="font-medium text-slate-700">{previous}</span>
                          </TableCell>
                          <TableCell className="px-6 py-4 text-right">
                            {reviewMode ? (
                              entry?.actual_stock === '' || entry?.actual_stock === undefined
                                ? <span className="text-sm font-medium text-amber-600">Not counted</span>
                                : <span className="font-semibold text-slate-900">{entry.actual_stock}</span>
                            ) : (
                              <Input
                                type="number"
                                min={0}
                                value={entry?.actual_stock ?? ''}
                                placeholder="Count"
                                onChange={e => handleEntryChange(product.id, e.target.value)}
                                disabled={entriesLoading || submitting || approvedForDate}
                                inputMode="numeric"
                                className="w-full max-w-[110px] ml-auto"
                              />
                            )}
                          </TableCell>
                        
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              <div className="md:hidden"><RowsPerPage {...sizeControl} /></div>
              {totalPages > 1 && (
                <div className="flex items-center justify-between gap-2 md:hidden">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!canGoPrevious}
                    onClick={() => goToPage(currentPage - 1)}
                    className="h-8 flex-1 text-xs"
                  >
                    Previous
                  </Button>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {currentPage} / {totalPages}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!canGoNext}
                    onClick={() => goToPage(currentPage + 1)}
                    className="h-8 flex-1 text-xs"
                  >
                    Next
                  </Button>
                </div>
              )}

              <div className="hidden md:block">
                <PaginationControls compact={compact}
                  currentPage={currentPage}
                  totalPages={totalPages}
                  onPageChange={goToPage}
                  canGoNext={canGoNext}
                  canGoPrevious={canGoPrevious}
                  sizeControl={sizeControl}
                />
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <div className="hidden md:flex flex-col md:flex-row items-center gap-4 md:justify-between">
        <p className="text-sm text-muted-foreground">
          {approvedForDate
            ? 'These stock counts are approved and read-only.'
            : reviewMode
              ? `${countedProducts.length} product${countedProducts.length === 1 ? '' : 's'} ready to approve. Uncounted products stay unchanged.`
              : hasUnsavedChanges ? 'You have unsaved physical counts.' : 'All draft counts saved. Product stock is unchanged.'}
        </p>
        {reviewMode ? (
          <Button
            type="button"
            disabled={approving || entriesLoading || !hasCountedProducts || approvedForDate || hasUnsavedChanges}
            data-confirm-action="Approve stock counts"
            data-confirm-description={`Apply ${countedProducts.length} counted quantities for ${selectedDate} / ${selectedSessionLabel.trim()}. Products without a count keep their current stock.`}
            onClick={handleApproveStockUpdates}
            className="w-full md:w-auto flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700"
          >
            {approving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            {approvedForDate ? 'Approved' : `Approve ${countedProducts.length} stock update${countedProducts.length === 1 ? '' : 's'}`}
          </Button>
        ) : (
          <Button
            type="button"
            disabled={submitting || entriesLoading || !hasUnsavedChanges || approvedForDate}
            data-confirm-action="Save stock count draft"
            onClick={handleSaveStockUpdates}
            className="w-full md:w-auto flex items-center justify-center gap-2"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            Save draft
          </Button>
        )}
      </div>

      <div 
        className="md:hidden fixed left-0 right-0 px-2.5 z-30"
        style={{ bottom: 'calc(env(safe-area-inset-bottom) + 8px)' }}
      >
        <div className="bg-white/95 backdrop-blur border border-slate-200 rounded-lg shadow-lg p-2 space-y-1.5">
          <p className="text-[11px] text-muted-foreground text-center">
            {approvedForDate
              ? 'These stock counts are approved.'
              : reviewMode
                ? `${countedProducts.length} product${countedProducts.length === 1 ? '' : 's'} ready to approve.`
                : hasUnsavedChanges ? 'Save these counts as a draft.' : 'Draft saved. Product stock is unchanged.'}
          </p>
          {reviewMode ? (
            <Button
              type="button"
              disabled={approving || entriesLoading || !hasCountedProducts || approvedForDate || hasUnsavedChanges}
              data-confirm-action="Approve stock counts"
              data-confirm-description={`Apply ${countedProducts.length} counted quantities for ${selectedDate} / ${selectedSessionLabel.trim()}. Products without a count keep their current stock.`}
              onClick={handleApproveStockUpdates}
              className="h-10 w-full flex items-center justify-center gap-1.5 text-sm bg-green-600 hover:bg-green-700"
            >
              {approving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              {approvedForDate ? 'Approved' : `Approve ${countedProducts.length} update${countedProducts.length === 1 ? '' : 's'}`}
            </Button>
          ) : (
            <Button
              type="button"
              disabled={submitting || entriesLoading || !hasUnsavedChanges || approvedForDate}
              data-confirm-action="Save stock count draft"
              onClick={handleSaveStockUpdates}
              className="h-10 w-full flex items-center justify-center gap-1.5 text-sm"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              Save draft
            </Button>
          )}
        </div>
      </div>

      </DashboardTabPanel>

      <Dialog open={scannerOpen} onOpenChange={setScannerOpen}>
        <DialogContent className="w-[calc(100vw-1.5rem)] rounded-lg p-3 md:max-w-md md:p-6">
          <DialogHeader className="space-y-1 text-left">
            <DialogTitle className="text-base">Scan code</DialogTitle>
            <DialogDescription className="text-xs">
              {scannerMessage}
            </DialogDescription>
          </DialogHeader>
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-950">
            <video
              ref={videoRef}
              className="aspect-[4/3] w-full object-cover"
              muted
              playsInline
              autoPlay
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              onClick={startScanner}
              disabled={scannerStarting}
              className="h-9"
            >
              {scannerStarting ? 'Starting...' : 'Start camera'}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setScannerOpen(false)}
              className="h-9"
            >
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Tabs>
  );
}

