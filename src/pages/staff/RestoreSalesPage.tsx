import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { usePagination } from '@/hooks/usePagination';
import { useToast } from '@/hooks/use-toast';

interface RestorableSale {
  id: string;
  product_name: string;
  product_sku: string;
  category_id: string | null;
  sold: number;
  remaining: number;
  unit_price: number;
}

export default function RestoreSalesPage() {
  const { toast } = useToast();
  const { pageSize } = useDashboardPageSize(15, 360, 65);
  const [date, setDate] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([]);
  const [sales, setSales] = useState<RestorableSale[]>([]);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const submission = useRef<{ id: string; payload: string }>();
  const submitting = useRef(false);

  useEffect(() => {
    void supabase.from('categories').select('id,name').order('name').then(({ data }) => setCategories(data ?? []));
  }, []);

  useEffect(() => {
    if (!date) return;
    let current = true;
    setLoading(true);
    setError('');
    void supabase.rpc<RestorableSale[]>('get_restorable_manual_sales', { p_date: date }).then(({ data, error }) => {
      if (!current) return;
      if (error) setError(error.message);
      else setSales(data ?? []);
      setLoading(false);
    });
    return () => { current = false; };
  }, [date, reload]);

  const page = usePagination({
    data: sales.filter(sale => (!category || sale.category_id === category)
      && (sale.product_name + ' ' + sale.product_sku).toLowerCase().includes(search.trim().toLowerCase())),
    itemsPerPage: pageSize,
  });
  const items = sales.filter(sale => Number(quantities[sale.id]) > 0)
    .map(sale => ({ sale_id: sale.id, quantity: Number(quantities[sale.id]) }));

  useEffect(() => {
    if (!items.length) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [items.length]);

  async function restore(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!items.length || submitting.current) return;
    if (sales.some(sale => quantities[sale.id] && (
      !Number.isInteger(Number(quantities[sale.id])) ||
      Number(quantities[sale.id]) < 0 || Number(quantities[sale.id]) > sale.remaining
    ))) {
      setError('Enter whole quantities within the remaining amounts.');
      return;
    }
    const payload = JSON.stringify(items);
    if (submission.current?.payload !== payload) submission.current = { id: crypto.randomUUID(), payload };
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const { error } = await supabase.rpc('restore_manual_sales', {
        p_request_id: submission.current.id, p_items: items,
      });
      if (error) throw error;
      setQuantities({});
      submission.current = undefined;
      setReload(value => value + 1);
      toast({ title: 'Sales restored', description: 'Stock and the sales adjustment have been recorded.' });
    } catch (failure) {
      setError((failure as { message?: string }).message ?? 'Could not restore sales.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4">
      <header>
        <h1 className="text-3xl font-semibold">Restore Sales</h1>
        <p className="text-sm text-muted-foreground">
          Return manually recorded sales to stock. Adjustments post to the current open business date.
        </p>
        <Button asChild variant="link" className="p-0"><Link to="/dashboard/transaction-corrections">Correct a POS transaction</Link></Button>
      </header>
      <Card>
        <CardHeader><CardTitle>Manual sales</CardTitle></CardHeader>
        <CardContent>
          <form className="space-y-4" data-confirm-action="Restore sales" data-confirm-description="The selected sales will be restored to their business date." onSubmit={restore}>
            <div className="flex flex-wrap items-end gap-3">
              <Label className="grid gap-1.5">Sales Date
                <Input type="date" required value={date} disabled={busy}
                  onChange={event => { setSales([]); setQuantities({}); setError(''); setDate(event.target.value); page.goToPage(1); }} />
              </Label>
              <Label className="grid gap-1.5">Filter by Category
                <select className="h-11 rounded-xl border bg-background px-3" value={category}
                  onChange={event => { setCategory(event.target.value); page.goToPage(1); }}>
                  <option value="">All Categories</option>
                  {categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </Label>
              <Label className="grid gap-1.5">Find a product
                <Input placeholder="Search products..." value={search}
                  onChange={event => { setSearch(event.target.value); page.goToPage(1); }} />
              </Label>
            </div>
            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
            {date && error && !sales.length && <Button type="button" variant="outline" onClick={() => setReload(value => value + 1)}>Reload sales</Button>}
            {!date ? <p>Select a date to view sales.</p> : loading ? <p role="status">Loading sales…</p> : (
              <>
                {page.currentData.length ? (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader><TableRow>{['Product', 'Sold', 'Unit price', 'Remaining', 'Quantity to restore'].map(name =>
                        <TableHead key={name}>{name}</TableHead>)}</TableRow></TableHeader>
                      <TableBody>{page.currentData.map(sale => (
                        <TableRow key={sale.id}>
                          <TableCell className="font-medium">{sale.product_name}<span className="block text-xs text-muted-foreground">{sale.product_sku}</span></TableCell>
                          <TableCell>{sale.sold}</TableCell>
                          <TableCell>Rs {sale.unit_price.toFixed(2)}</TableCell>
                          <TableCell>{sale.remaining}</TableCell>
                          <TableCell><Input aria-label={`Quantity to restore for ${sale.product_name}`}
                            className="w-28" type="number" min="0" max={sale.remaining} step="1"
                            value={quantities[sale.id] ?? ''} disabled={busy}
                            onChange={event => setQuantities(previous => ({ ...previous, [sale.id]: event.target.value }))} /></TableCell>
                        </TableRow>
                      ))}</TableBody>
                    </Table>
                  </div>
                ) : <p>No restorable manual sales match this date and filters.</p>}
                <DashboardPagination page={page} />
                <Button type="submit" disabled={!items.length || busy}>{busy ? 'Restoring…' : 'Restore Selected'}</Button>
              </>
            )}
          </form>
        </CardContent>
      </Card>
    </section>
  );
}
