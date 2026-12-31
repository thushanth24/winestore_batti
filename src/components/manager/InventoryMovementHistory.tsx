import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { RowsPerPage } from '@/components/ui/PaginationControls';
import { usePageSize } from '@/hooks/usePageSize';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface Movement {
  id: number;
  product_name: string;
  sku: string;
  previous_stock: number;
  current_stock: number;
  reason: string;
  reference: string | null;
  occurred_at: string;
}

const PAGE_SIZE = 20;

export function InventoryMovementHistory({ pageSize: defaultSize = PAGE_SIZE }: { pageSize?: number }) {
  const [enabled, setEnabled] = useState(false);
  const [entry, setEntry] = useState('');
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(0);
  const sizeControl = usePageSize(defaultSize, () => setPage(0));
  const pageSize = sizeControl.pageSize;
  const [rows, setRows] = useState<Movement[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError('');
      let query = supabase.from('inventory_movements')
        .select('id, product_name, sku, previous_stock, current_stock, reason, reference, occurred_at');
      if (filter) query = query.ilike('product_name', `%${filter.replace(/[\\%_]/g, '\\$&')}%`);
      const { data, error } = await query.order('id', { ascending: false })
        .range(page * pageSize, (page + 1) * pageSize).overrideTypes<Movement[], { merge: false }>();
      if (cancelled) return;
      setRows(data ?? []);
      setError(error ? 'Movement history could not be loaded.' : '');
      setLoading(false);
    };
    void load();
    return () => { cancelled = true; };
  }, [enabled, page, pageSize, filter]);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
        <CardTitle>Stock Movement History</CardTitle>
        <Button variant="outline" aria-expanded={enabled} onClick={() => setEnabled(open => !open)}>{enabled ? 'Hide history' : 'Show history'}</Button>
      </CardHeader>
      {enabled && <CardContent className="space-y-4">
        <form className="flex gap-2" onSubmit={event => { event.preventDefault(); setPage(0); setFilter(entry.trim()); }}>
          <Input aria-label="Product name" placeholder="Filter by product name" value={entry} onChange={event => setEntry(event.target.value)} />
          <Button type="submit">Search</Button>
        </form>
        {loading ? <p role="status">Loading stock movements…</p> : error ? <p role="alert">{error}</p> : <>
          {rows.length === 0 ? <p className="text-sm text-muted-foreground">No stock movements found.</p> : <Table>
            <TableHeader><TableRow>
              <TableHead>Time</TableHead><TableHead>Product</TableHead><TableHead>Reason</TableHead>
              <TableHead className="text-right">Before</TableHead><TableHead className="text-right">Change</TableHead><TableHead className="text-right">After</TableHead>
            </TableRow></TableHeader>
            <TableBody>{rows.slice(0, pageSize).map(row => {
              const delta = row.current_stock - row.previous_stock;
              return <TableRow key={row.id}>
                <TableCell>{new Date(row.occurred_at).toLocaleString('en-LK', { timeZone: 'Asia/Colombo' })}</TableCell>
                <TableCell>{row.product_name}<div className="text-xs text-muted-foreground">{row.sku}</div></TableCell>
                <TableCell>{row.reason}{row.reference && <div className="text-xs text-muted-foreground break-all">{row.reference}</div>}</TableCell>
                <TableCell className="text-right">{row.previous_stock}</TableCell>
                <TableCell className="text-right">{delta > 0 ? `+${delta}` : delta}</TableCell>
                <TableCell className="text-right">{row.current_stock}</TableCell>
              </TableRow>;
            })}</TableBody>
          </Table>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <RowsPerPage {...sizeControl} />
            <div className="flex gap-2">
              <Button variant="outline" disabled={page === 0} onClick={() => setPage(value => value - 1)}>Previous</Button>
              <Button variant="outline" disabled={rows.length <= pageSize} onClick={() => setPage(value => value + 1)}>Next</Button>
            </div>
          </div>
        </>}
      </CardContent>}
    </Card>
  );
}
