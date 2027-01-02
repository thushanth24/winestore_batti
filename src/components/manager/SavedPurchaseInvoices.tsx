import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { PurchaseGrn, type SavedInvoiceRecord } from '@/components/manager/PurchaseGrn';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/hooks/useAuth';
import { toast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { purchaseDecimal } from '@/lib/purchasing';

const money = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const invoicePageSize = 20;
type PublishedInvoiceRow = {
  id: string;
  book_number: string;
  invoice_number: string;
  invoice_date: string;
  created_at: string;
  total_amount: number;
  suppliers: { name: string } | null;
};
type PublishedInvoice = PublishedInvoiceRow & {
  supplier_id: string;
  received_date: string;
  due_date: string | null;
  payment_terms: string | null;
  remarks: string | null;
  comments: string | null;
  invoice_discount: number;
  other_cost: number;
  subtotal: number;
  vat_total: number;
  prices_include_vat: boolean;
  supplier_invoice_lines: {
    product_id: string;
    quantity: number;
    free_quantity: number;
    unit_cost: number;
    discount_percent: number;
    gross_amount: number | null;
    net_amount: number | null;
    vat_amount: number;
    products: { name: string; sku: string } | null;
  }[];
};
type InvoiceEntry = { id: string; at: string; number: string; supplier: string; grn: string; date: string; total: number }
  & ({ kind: 'saved'; record: SavedInvoiceRecord } | { kind: 'published' });
type InvoiceCursor = Pick<InvoiceEntry, 'at' | 'id'>;
type InvoicePage = { rows: InvoiceEntry[]; next: InvoiceCursor | null };

function savedEntry(row: SavedInvoiceRecord): InvoiceEntry {
  const { invoice, grn, total } = row.saved_invoice;
  return {
    kind: 'saved', record: row, id: row.id, at: row.updated_at, number: invoice.invoice_number,
    supplier: row.data.supplierName, grn, date: invoice.invoice_date, total,
  };
}

function orderInvoices(rows: InvoiceEntry[]) {
  const byId = new Map<string, InvoiceEntry>();
  for (const row of rows) {
    if (row.kind === 'published' || !byId.has(row.id)) byId.set(row.id, row);
  }
  const fraction = (timestamp: string) => (/[.]([0-9]+)/.exec(timestamp)?.[1] ?? '').padEnd(6, '0');
  return [...byId.values()].sort((a, b) =>
    Date.parse(b.at) - Date.parse(a.at) || fraction(b.at).localeCompare(fraction(a.at)) || b.id.localeCompare(a.id));
}

function beforeCursor(field: 'updated_at' | 'created_at', cursor: InvoiceCursor) {
  return `${field}.lt.${cursor.at},and(${field}.eq.${cursor.at},id.lt.${cursor.id})`;
}

function InvoiceList({ rows, onOpen }: { rows: InvoiceEntry[]; onOpen: (id: string) => void }) {
  return <Table>
    <TableHeader>
      <TableRow>
        <TableHead>Invoice</TableHead><TableHead>Supplier</TableHead><TableHead>GRN number</TableHead>
        <TableHead className="whitespace-nowrap">Invoice date</TableHead><TableHead className="text-right">Total incl. VAT</TableHead>
        <TableHead>Status</TableHead>
        <TableHead><span className="sr-only">Open invoice</span></TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {rows.map(row => <TableRow key={row.id}>
        <TableCell className="font-medium">{row.number}</TableCell>
        <TableCell>{row.supplier}</TableCell><TableCell className="whitespace-nowrap">{row.grn}</TableCell>
        <TableCell className="whitespace-nowrap">{row.date}</TableCell>
        <TableCell className="whitespace-nowrap text-right tabular-nums">Rs {money.format(row.total)}</TableCell>
        <TableCell className="whitespace-nowrap">{row.kind === 'published' ? 'Published' : 'Awaiting receipt'}</TableCell>
        <TableCell className="text-right">
          <Button type="button" size="sm" variant="outline" aria-label={`Open invoice ${row.number}`} onClick={() => onOpen(row.id)}>Open</Button>
        </TableCell>
      </TableRow>)}
    </TableBody>
  </Table>;
}

export function SavedPurchaseInvoices({ active }: { active: boolean }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showList, setShowList] = useState(false);
  const [editing, setEditing] = useState<SavedInvoiceRecord | null>(null);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ message: string; month?: string } | null>(null);
  const working = useRef(false);
  const wasActive = useRef(active);
  const queryKey = ['saved-purchase-invoices', user?.id, 'browse'];
  const invoices = useInfiniteQuery({
    queryKey,
    enabled: active && Boolean(user),
    initialPageParam: null as InvoiceCursor | null,
    queryFn: async ({ pageParam, signal }): Promise<InvoicePage> => {
      const saved = supabase.from('purchase_grn_drafts')
        .select('id,revision,updated_at,data,saved_invoice').not('saved_invoice', 'is', null)
        .order('updated_at', { ascending: false }).order('id', { ascending: false })
        .limit(invoicePageSize + 1).abortSignal(signal);
      const posted = supabase.from('supplier_invoices')
        .select('id,book_number,invoice_number,invoice_date,created_at,total_amount,suppliers(name)')
        .is('order_id', null).order('created_at', { ascending: false }).order('id', { ascending: false })
        .limit(invoicePageSize + 1).abortSignal(signal);
      const [savedResult, postedResult] = await Promise.all([
        (pageParam ? saved.or(beforeCursor('updated_at', pageParam)) : saved)
          .overrideTypes<SavedInvoiceRecord[], { merge: false }>(),
        (pageParam ? posted.or(beforeCursor('created_at', pageParam)) : posted)
          .overrideTypes<PublishedInvoiceRow[], { merge: false }>(),
      ]);
      if (savedResult.error) throw savedResult.error;
      if (postedResult.error) throw postedResult.error;
      const candidates = orderInvoices([
        ...(savedResult.data ?? []).map(savedEntry),
        ...(postedResult.data ?? []).map((row): InvoiceEntry => ({
          kind: 'published', id: row.id, at: row.created_at, number: row.invoice_number,
          supplier: row.suppliers?.name ?? '—', grn: row.book_number, date: row.invoice_date, total: row.total_amount,
        })),
      ]);
      const rows = candidates.slice(0, invoicePageSize);
      const last = rows[rows.length - 1];
      const next = candidates.length > invoicePageSize ? { at: last.at, id: last.id } : null;
      return { rows, next };
    },
    getNextPageParam: page => page.next ?? undefined,
  });
  const entries = orderInvoices(invoices.data?.pages.flatMap(page => page.rows) ?? []);
  const selected = entries.find(row => row.id === selectedId) ?? entries[0];
  const selectedIndex = entries.findIndex(row => row.id === selected?.id);
  const publishedId = !editing && !showList && selected?.kind === 'published' ? selected.id : null;
  const review = editing ?? (!showList && selected?.kind === 'saved' ? selected.record : null);

  useEffect(() => {
    if (active && !wasActive.current && !editing) {
      setSelectedId(null);
      setShowList(false);
    }
    wasActive.current = active;
  }, [active, editing]);
  const publishedInvoice = useQuery({
    queryKey: ['published-purchase-invoice', user?.id, publishedId],
    enabled: active && Boolean(user && publishedId),
    queryFn: async ({ signal }) => {
      if (!publishedId) throw new Error('Select a published invoice.');
      const { data, error: failure } = await supabase.from('supplier_invoices')
        .select('id,book_number,invoice_number,invoice_date,created_at,total_amount,supplier_id,received_date,due_date,payment_terms,remarks,comments,invoice_discount,other_cost,subtotal,vat_total,prices_include_vat,suppliers(name),supplier_invoice_lines(product_id,quantity,free_quantity,unit_cost,discount_percent,gross_amount,net_amount,vat_amount,products(name,sku))')
        .eq('id', publishedId).is('order_id', null)
        .order('line_position', { referencedTable: 'supplier_invoice_lines', nullsFirst: false })
        .order('product_id', { referencedTable: 'supplier_invoice_lines' })
        .abortSignal(signal).maybeSingle().overrideTypes<PublishedInvoice, { merge: false }>();
      if (failure) throw failure;
      if (!data) throw new Error('Published invoice unavailable.');
      return data;
    },
  });

  function openInvoice(id: string) {
    setSelectedId(id);
    setShowList(false);
    setError('');
    setResult(null);
  }

  async function showOlderInvoice() {
    const older = entries[selectedIndex + 1];
    if (older) {
      openInvoice(older.id);
    } else if (selected && invoices.hasNextPage && !invoices.isFetching) {
      const updated = await invoices.fetchNextPage();
      const updatedEntries = orderInvoices(updated.data?.pages.flatMap(page => page.rows) ?? []);
      const index = updatedEntries.findIndex(row => row.id === selected.id);
      if (index >= 0 && updatedEntries[index + 1]) openInvoice(updatedEntries[index + 1].id);
    }
  }

  async function processInvoice(row: SavedInvoiceRecord, action: 'publish' | 'draft' | 'delete') {
    if (working.current) return;
    working.current = true;
    setProcessing(true);
    setError('');
    setResult(null);
    try {
      const invoiceRevision = { p_id: row.id, p_expected_revision: row.revision };
      const { data, error: failure } = action === 'delete'
        ? await supabase.rpc('delete_saved_purchase_invoice', invoiceRevision)
        : await supabase.rpc('process_saved_purchase_invoice', { ...invoiceRevision, p_receive_stock: action === 'publish' });
      if (failure) throw failure;
      if (action === 'publish') {
        const header = row.saved_invoice.invoice;
        void queryClient.invalidateQueries({ queryKey: ['purchase-grn-last-unit-costs', user?.id, header.supplier_id] });
        setSelectedId(row.id);
        setResult({ message: `Stock received on ${data ?? row.saved_invoice.grn}.`, month: header.invoice_date.slice(0, 7) });
      } else {
        if (action === 'draft') void queryClient.invalidateQueries({ queryKey: ['purchase-grn-drafts', user?.id] });
        queryClient.setQueryData<InfiniteData<InvoicePage>>(queryKey, current => current && ({
          ...current, pages: current.pages.map(page => ({ ...page, rows: page.rows.filter(entry => entry.id !== row.id) })),
        }));
        setSelectedId(null);
        setResult({ message: action === 'delete' ? 'Saved invoice deleted.' : 'Invoice moved to the Saved drafts tab.' });
      }
      await invoices.refetch();
    } catch (failure) {
      const problem = failure as { message?: string; code?: string };
      setError(problem?.message ?? 'Could not update the saved invoice. Try again.');
      if (problem?.code === '40001' || problem?.code === '42501') void invoices.refetch();
    } finally {
      working.current = false;
      setProcessing(false);
    }
  }

  async function unpublishInvoice(invoice: PublishedInvoice) {
    if (working.current) return;
    working.current = true;
    setProcessing(true);
    setError('');
    setResult(null);
    try {
      const { error: failure } = await supabase.rpc('unpublish_purchase_grn', {
        p_id: invoice.id, p_expected_published_at: invoice.created_at,
      });
      if (failure) throw failure;
      queryClient.setQueryData<InfiniteData<InvoicePage>>(queryKey, current => current && ({
        ...current,
        pages: current.pages.map(page => ({
          ...page, rows: page.rows.filter(row => row.id !== invoice.id || row.kind === 'saved'),
        })),
      }));
      setSelectedId(invoice.id);
      void queryClient.invalidateQueries({
        queryKey: ['published-purchase-invoice', user?.id, invoice.id], refetchType: 'none',
      });
      void queryClient.invalidateQueries({ queryKey: ['purchase-grn-last-unit-costs', user?.id, invoice.supplier_id] });
      setResult({ message: `${invoice.book_number} was unpublished and its stock receipt reversed. You can now edit and republish it.` });
      const refreshed = await invoices.refetch();
      if (refreshed.isError) setError('Could not refresh the invoice list. Reopen Saved invoices to try again.');
    } catch (failure) {
      const problem = failure as { message?: string; code?: string };
      setError(problem?.message ?? 'Could not unpublish the invoice. Try again.');
      if (problem?.code === '40001') await Promise.all([invoices.refetch(), publishedInvoice.refetch()]);
    } finally {
      working.current = false;
      setProcessing(false);
    }
  }

  let details: ReactNode;
  if (publishedId) {
    const invoice = publishedInvoice.data;
    details = !invoice ? (publishedInvoice.isError ? <div className="flex items-center gap-2 p-3 text-sm">
        <p role="alert">Could not load this published invoice.</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void publishedInvoice.refetch()}>Retry</Button>
      </div> : <p className="p-3 text-sm text-muted-foreground" role="status">Loading published invoice…</p>)
      : <PurchaseGrn key={invoice.id} savedGrn={invoice.book_number} readOnly locked={processing}
      actions={<Button type="button" size="sm" variant="outline" disabled={processing}
        data-confirm-action="Unpublish invoice" data-confirm-variant="destructive"
        data-confirm-description={`This will subtract the full stock receipt for ${invoice.book_number} and return the invoice to Saved invoices. Stock may go below zero.`}
        onClick={() => void unpublishInvoice(invoice)}>{processing ? 'Unpublishing…' : 'Unpublish invoice'}</Button>}
      initialRecord={{ id: invoice.id, data: {
        supplierId: invoice.supplier_id, supplierName: invoice.suppliers?.name ?? '',
        invoiceNumber: invoice.invoice_number, invoiceDate: invoice.invoice_date, receivedDate: invoice.received_date,
        dueDate: invoice.due_date ?? '', terms: invoice.payment_terms ?? '',
        remarks: invoice.remarks ?? '', comments: invoice.comments ?? '',
        invoiceDiscount: String(invoice.invoice_discount), otherCost: String(invoice.other_cost), printedTotal: '',
        lines: invoice.supplier_invoice_lines.map(line => ({
          product: { id: line.product_id, name: line.products?.name ?? 'Product', sku: line.products?.sku ?? '', barcode: null, price: 0 },
          quantity: String(line.quantity), free: String(line.free_quantity), unitCost: String(line.unit_cost),
          discount: String(line.discount_percent), vat: String(line.vat_amount),
          lineTotal: line.gross_amount == null ? undefined : String(line.gross_amount),
        })),
      } }}
      postedAmounts={{
        pricesIncludeVat: invoice.prices_include_vat,
        net: purchaseDecimal(String(invoice.subtotal), 2) ?? 0n,
        vat: purchaseDecimal(String(invoice.vat_total), 2) ?? 0n,
        payable: purchaseDecimal(String(invoice.total_amount), 2) ?? 0n,
        lineNet: invoice.supplier_invoice_lines.map(line => purchaseDecimal(String(line.net_amount), 2)),
      }} />;
  } else if (review) {
    const { grn, invoice } = review.saved_invoice;
    details = <PurchaseGrn key={`${review.id}-${review.revision}-${Boolean(editing)}`} initialRecord={review} savedGrn={grn}
        readOnly={!editing} locked={processing} closeLabel="Cancel editing" onClose={editing ? () => setEditing(null) : undefined}
        onInvoiceSaved={updated => {
          if (updated) {
            queryClient.setQueryData<InfiniteData<InvoicePage>>(queryKey, current => current && ({
              ...current,
              pages: current.pages.map(page => ({
                ...page, rows: page.rows.map(row => row.id === updated.id ? savedEntry(updated) : row),
              })),
            }));
          }
          setEditing(null);
          toast({ title: 'Invoice changes saved' });
        }}
        actions={!editing && <>
          <Button type="button" size="sm" variant="outline" disabled={processing} onClick={() => { setError(''); setSelectedId(review.id); setEditing(review); }}>Edit</Button>
          <Button type="button" size="sm" variant="outline" disabled={processing} onClick={() => void processInvoice(review, 'draft')}>Return to draft</Button>
          <Button type="button" size="sm" variant="outline" className="text-destructive" disabled={processing}
            data-confirm-action="Delete invoice" data-confirm-variant="destructive"
            data-confirm-description={`This will permanently remove saved invoice ${invoice.invoice_number}.`}
            onClick={() => void processInvoice(review, 'delete')}>Delete invoice</Button>
          <Button type="button" size="sm" disabled={processing} data-confirm-action="Publish invoice"
            data-confirm-description={`Publishing invoice ${invoice.invoice_number} will add received stock and post ${grn} to the invoice register.`}
            onClick={() => void processInvoice(review, 'publish')}>Publish invoice</Button>
        </>}
      />;
  }

  return <div className="space-y-3">
    {result && <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
      <span>{result.message}</span>
      {result.month && <Link className="font-medium underline" to={`/dashboard/supplier-purchasing?tab=register&month=${result.month}`}>
        Open invoice register
      </Link>}
    </div>}
    {error && <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">{error}</p>}
    {selected && <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-3">
      <div className="flex items-center gap-2" role="group" aria-label="Browse invoices">
        <Button type="button" size="icon" variant="outline" aria-label="Older invoice" title="Older invoice"
          disabled={Boolean(editing) || processing || invoices.isFetchingNextPage
            || (!entries[selectedIndex + 1] && (!invoices.hasNextPage || invoices.isFetching))}
          onClick={() => void showOlderInvoice()}><ArrowLeft className="h-4 w-4" aria-hidden="true" /></Button>
        <div className="px-1 text-center" aria-live="polite">
          <p className="text-sm font-medium">{selected.number}</p>
          <p className="text-xs text-muted-foreground">{selected.kind === 'published' ? 'Published' : 'Awaiting receipt'}</p>
        </div>
        <Button type="button" size="icon" variant="outline" aria-label="Newer invoice" title="Newer invoice"
          disabled={Boolean(editing) || processing || invoices.isFetchingNextPage || selectedIndex <= 0}
          onClick={() => openInvoice(entries[selectedIndex - 1].id)}><ArrowRight className="h-4 w-4" aria-hidden="true" /></Button>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={Boolean(editing) || processing || invoices.isFetchingNextPage}
        onClick={() => setShowList(current => !current)}>{showList ? 'Invoice details' : 'Invoice list'}</Button>
    </div>}
    {invoices.isFetchNextPageError && <p role="alert" className="px-3 text-sm text-destructive">Could not load older invoices. Try again.</p>}
    {!selected ? <Card>
      {invoices.isPending ? <p className="p-4 text-sm text-muted-foreground" role="status">Loading invoices…</p>
        : invoices.isError ? <div className="flex flex-wrap items-center gap-2 p-4 text-sm">
          <p role="alert">Could not load invoices.</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void invoices.refetch()}>Retry</Button>
        </div> : <p className="p-4 text-sm text-muted-foreground">No saved or published invoices yet.</p>}
    </Card> : showList ? <Card>
      <CardHeader className="border-b px-4 py-3"><CardTitle className="text-base">Invoices</CardTitle></CardHeader>
      <InvoiceList rows={entries} onOpen={openInvoice} />
      {invoices.hasNextPage && <div className="flex justify-end border-t px-4 py-3">
        <Button type="button" size="sm" variant="outline" disabled={invoices.isFetching}
          onClick={() => void invoices.fetchNextPage()}>{invoices.isFetchingNextPage ? 'Loading…' : 'Load older invoices'}</Button>
      </div>}
    </Card> : details}
  </div>;
}
