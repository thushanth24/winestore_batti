import { useInfiniteQuery } from '@tanstack/react-query';
import { Package } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/useAuth';
import { useSupplierOptions } from '@/hooks/useSupplierOptions';
import { supabase } from '@/integrations/supabase/client';

interface ProfileProduct {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  price: number;
  purchase_price?: number | null;
  current_stock: number;
  low_stock_alert?: number;
  is_active?: boolean;
  pos_bottle_unit_price?: number | null;
  image_url?: string | null;
  supplier_id?: string | null;
  created_at?: string;
  updated_at?: string;
}

interface Movement {
  id: number;
  occurred_at: string;
  reason: string;
  reference: string | null;
  previous_stock: number;
  current_stock: number;
}

interface SupplierPurchase {
  id: string;
  invoice_number: string;
  received_date: string;
  prices_include_vat: boolean;
  suppliers: { name: string } | null;
  supplier_invoice_lines: { quantity: number; free_quantity: number; unit_cost: number }[];
}

const pageSize = 15;
const dateTime = new Intl.DateTimeFormat('en-LK', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Colombo' });
const date = new Intl.DateTimeFormat('en-LK', { dateStyle: 'medium', timeZone: 'Asia/Colombo' });
const price = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const unitCost = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 3 });

function StockMovements({ productId, accountId }: { productId: string; accountId: string }) {
  const history = useInfiniteQuery({
    queryKey: ['product-profile-movements', accountId, productId],
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => {
      const offset = pageParam * pageSize;
      const { data, error } = await supabase.from('inventory_movements')
        .select('id, occurred_at, reason, reference, previous_stock, current_stock')
        .eq('product_id', productId).order('id', { ascending: false })
        .range(offset, offset + pageSize).abortSignal(signal).overrideTypes<Movement[], { merge: false }>();
      if (error) throw error;
      return data;
    },
    getNextPageParam: (lastPage, pages) => lastPage.length > pageSize ? pages.length : undefined,
  });
  const rows = history.data?.pages.flatMap(page => page.slice(0, pageSize)) ?? [];

  if (history.isPaused && rows.length === 0) return <p role="status">Reconnect to view stock movements.</p>;
  if (history.isPending) return <p role="status">Loading stock movements…</p>;
  return (
    <div className="space-y-3">
      {rows.length > 0 && <Table>
        <TableHeader><TableRow>
          <TableHead>Date</TableHead><TableHead>Reason</TableHead>
          <TableHead className="text-right">Before</TableHead><TableHead className="text-right">Change</TableHead><TableHead className="text-right">After</TableHead>
        </TableRow></TableHeader>
        <TableBody>{rows.map(row => {
          const change = row.current_stock - row.previous_stock;
          return <TableRow key={row.id}>
            <TableCell className="whitespace-nowrap">{dateTime.format(new Date(row.occurred_at))}</TableCell>
            <TableCell>{row.reason}{row.reference && <div className="break-all text-xs text-muted-foreground">{row.reference}</div>}</TableCell>
            <TableCell className="text-right tabular-nums">{row.previous_stock}</TableCell>
            <TableCell className="text-right tabular-nums">{change > 0 ? `+${change}` : change}</TableCell>
            <TableCell className="text-right font-medium tabular-nums">{row.current_stock}</TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>}
      {history.isError ? <p role="alert">Stock movements could not be loaded.</p>
        : rows.length === 0 && <p className="text-sm text-muted-foreground">No stock movements recorded for this product.</p>}
      {history.hasNextPage && <Button variant="outline" size="sm" disabled={history.isFetchingNextPage}
        onClick={() => void history.fetchNextPage()}>{history.isFetchingNextPage ? 'Loading…' : 'Load more movements'}</Button>}
      {history.isLoadingError && <Button variant="outline" size="sm" onClick={() => void history.refetch()}>Retry</Button>}
    </div>
  );
}

function useSupplierPurchases(productId: string, accountId?: string) {
  return useInfiniteQuery({
    queryKey: ['product-profile-purchases', accountId, productId],
    enabled: !!accountId,
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => {
      const offset = pageParam * pageSize;
      const { data, error } = await supabase.from('supplier_invoices')
        .select('id, invoice_number, received_date, prices_include_vat, suppliers(name), supplier_invoice_lines!inner(quantity, free_quantity, unit_cost)')
        .eq('supplier_invoice_lines.product_id', productId).order('received_date', { ascending: false })
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .range(offset, offset + pageSize).abortSignal(signal).overrideTypes<SupplierPurchase[], { merge: false }>();
      if (error) throw error;
      return data;
    },
    getNextPageParam: (lastPage, pages) => lastPage.length > pageSize ? pages.length : undefined,
  });
}

function SupplierPurchases({ history }: { history: ReturnType<typeof useSupplierPurchases> }) {
  const rows = history.data?.pages.flatMap(page => page.slice(0, pageSize)) ?? [];

  if (history.isPaused && rows.length === 0) return <p role="status">Reconnect to view supplier purchases.</p>;
  if (history.isPending) return <p role="status">Loading supplier purchases…</p>;
  return (
    <div className="space-y-3">
      {rows.length > 0 && <Table>
        <TableHeader><TableRow>
          <TableHead>Received</TableHead><TableHead>Supplier</TableHead><TableHead>Invoice</TableHead>
          <TableHead className="text-right">Received qty</TableHead><TableHead className="text-right">Invoice unit price</TableHead>
        </TableRow></TableHeader>
        <TableBody>{rows.map(row => {
          const line = row.supplier_invoice_lines[0];
          return <TableRow key={row.id}>
            <TableCell className="whitespace-nowrap">{date.format(new Date(row.received_date))}</TableCell>
            <TableCell>{row.suppliers?.name ?? '—'}</TableCell>
            <TableCell>{row.invoice_number}</TableCell>
            <TableCell className="whitespace-nowrap text-right tabular-nums">{line.quantity + line.free_quantity}
              {line.free_quantity > 0 && <div className="text-xs text-muted-foreground">{line.free_quantity} free</div>}
            </TableCell>
            <TableCell className="whitespace-nowrap text-right tabular-nums">
              Rs {unitCost.format(line.unit_cost)}
              <span className="block text-xs text-muted-foreground">{row.prices_include_vat ? 'Incl. VAT' : 'Excl. VAT'}</span>
            </TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>}
      {history.isError ? <p role="alert">Supplier purchases could not be loaded.</p>
        : rows.length === 0 && <p className="text-sm text-muted-foreground">No supplier invoices recorded for this product.</p>}
      {history.hasNextPage && <Button variant="outline" size="sm" disabled={history.isFetchingNextPage}
        onClick={() => void history.fetchNextPage()}>{history.isFetchingNextPage ? 'Loading…' : 'Load more purchases'}</Button>}
      {history.isLoadingError && <Button variant="outline" size="sm" onClick={() => void history.refetch()}>Retry</Button>}
    </div>
  );
}

function RecordField({ label, value, code = false }: { label: string; value: string | null; code?: boolean }) {
  return <div className="grid min-w-0 grid-cols-[minmax(6rem,8rem)_minmax(0,1fr)] items-baseline gap-2 sm:gap-3">
    <dt className="text-sm font-medium text-slate-700">{label}</dt>
    <dd className={`min-w-0 break-words rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-950 ${code ? 'font-mono' : ''}`}>
      {value ?? '—'}
    </dd>
  </div>;
}

export function ProductProfile({ product, category, onEdit }: {
  product: ProfileProduct;
  category: string;
  onEdit?: () => void;
}) {
  const { profile } = useAuth();
  const canViewPurchases = profile?.role === 'admin' || profile?.role === 'super_admin';
  const canViewMovements = canViewPurchases || profile?.role === 'manager';
  const suppliers = useSupplierOptions(canViewMovements && Boolean(product.supplier_id));
  const supplierName = suppliers.data?.find(supplier => supplier.id === product.supplier_id)?.name;
  const supplierLabel = !product.supplier_id ? 'No supplier assigned'
    : supplierName ?? (suppliers.isLoading ? 'Loading supplier…' : 'Supplier unavailable');
  const purchases = useSupplierPurchases(product.id, canViewPurchases ? profile?.id : undefined);
  const latestPurchase = purchases.data?.pages[0]?.[0];
  const latestCost = latestPurchase?.supplier_invoice_lines[0]?.unit_cost;
  const stock = product.current_stock.toLocaleString('en-LK');

  return (
    <>
      <DialogHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 border-b border-emerald-200 pb-3 pr-7 text-left">
        <div className="min-w-0 space-y-1.5">
          <DialogTitle className="break-words text-xl sm:text-2xl">{product.name}</DialogTitle>
          <DialogDescription className="sr-only">Product profile for {product.name}</DialogDescription>
          {product.is_active !== undefined && <Badge variant={product.is_active ? 'outline' : 'secondary'}
            className={product.is_active ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : undefined}>
            {product.is_active ? 'Available for sale' : 'Inactive'}
          </Badge>}
        </div>
        {onEdit && <Button type="button" variant="outline" size="sm" onClick={onEdit}>Edit product</Button>}
      </DialogHeader>
      <dl className="grid gap-2 rounded-lg border border-emerald-100 bg-emerald-50/60 p-3 sm:grid-cols-2 sm:gap-x-6 sm:p-4">
        <RecordField label="Category" value={category} />
        <RecordField label="Item reference (SKU)" value={product.sku} code />
        <RecordField label="Barcode" value={product.barcode} code />
        <RecordField label="Supplier" value={supplierLabel} />
        <RecordField label="Current stock" value={stock} />
        {canViewMovements && <RecordField label="Low stock alert" value={(product.low_stock_alert ?? 0).toLocaleString('en-LK')} />}
        <RecordField label="Created" value={product.created_at ? dateTime.format(new Date(product.created_at)) : null} />
        <RecordField label="Updated" value={product.updated_at ? dateTime.format(new Date(product.updated_at)) : null} />
      </dl>
      <Tabs key={product.id} defaultValue="prices">
        <TabsList aria-label="Product profile sections" className="h-auto flex-wrap justify-start gap-1 bg-emerald-100/70">
          <TabsTrigger value="prices">Prices</TabsTrigger>
          <TabsTrigger value="barcode">Barcode</TabsTrigger>
          {canViewMovements && <TabsTrigger value="stock">Stock</TabsTrigger>}
          {canViewPurchases && <TabsTrigger value="purchases">Purchases</TabsTrigger>}
        </TabsList>
        <TabsContent value="prices" className="grid items-start gap-4 rounded-lg border border-slate-200 bg-slate-50 p-3 data-[state=inactive]:hidden sm:grid-cols-[minmax(0,1fr)_10rem] sm:p-4">
          <div className="space-y-2">
            <dl className="space-y-2">
              <RecordField label="Retail price" value={`Rs ${price.format(product.price)}`} />
              {canViewMovements && (
                <RecordField label="Default unit cost" value={product.purchase_price == null ? null : `Rs ${unitCost.format(product.purchase_price)}`} />
              )}
              <RecordField label="Bottle charge" value={product.pos_bottle_unit_price == null ? null : `Rs ${price.format(product.pos_bottle_unit_price)}`} />
              {canViewPurchases && <>
                <RecordField label="Last invoice unit price" value={latestCost == null ? null
                  : `Rs ${unitCost.format(latestCost)} ${latestPurchase?.prices_include_vat ? 'incl. VAT' : 'excl. VAT'}`} />
                <RecordField label="Last supplier" value={latestPurchase?.suppliers?.name ?? null} />
                <RecordField label="Last received" value={latestPurchase ? date.format(new Date(latestPurchase.received_date)) : null} />
              </>}
            </dl>
            {canViewPurchases && !latestPurchase && <p className="text-sm text-muted-foreground" role="status">
              {purchases.isPaused ? 'Reconnect to view purchase costs.' : purchases.isPending ? 'Loading purchase costs…'
                : purchases.isError ? 'Purchase costs could not be loaded.' : 'No supplier invoices recorded for this product.'}
            </p>}
          </div>
          {product.image_url ? <img src={product.image_url} alt={product.name} className="aspect-square w-28 rounded-lg border border-slate-200 bg-white object-contain sm:w-full" />
            : <div className="grid aspect-square w-28 place-items-center rounded-lg border border-slate-200 bg-white text-emerald-700 sm:w-full"><Package className="h-8 w-8" aria-hidden="true" /></div>}
        </TabsContent>
        <TabsContent value="barcode" className="rounded-lg border border-slate-200 bg-slate-50 p-3 sm:p-4">
          <dl className="max-w-lg space-y-2">
            <RecordField label="Barcode" value={product.barcode ?? 'No barcode assigned'} code={!!product.barcode} />
            <RecordField label="Item reference (SKU)" value={product.sku} code />
          </dl>
        </TabsContent>
        {canViewMovements && profile && <TabsContent value="stock" className="pt-2"><StockMovements productId={product.id} accountId={profile.id} /></TabsContent>}
        {canViewPurchases && <TabsContent value="purchases" className="pt-2"><SupplierPurchases history={purchases} /></TabsContent>}
      </Tabs>
    </>
  );
}
