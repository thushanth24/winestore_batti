import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { FolderOpen, PackagePlus, Save, Search, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useSupplierOptions } from '@/hooks/useSupplierOptions';
import {
  defaultPurchaseVatRate, purchaseAmount, purchaseDecimal, purchaseInvoiceAmounts, purchaseMoney,
  purchasingToday, readAllPurchasingRows,
} from '@/lib/purchasing';

type Product = { id: string; name: string; sku: string; barcode: string | null; price: number; purchase_price: number | null };
type Line = { product: Product; quantity: string; free: string; unitCost: string; discount: string; vat: string };
type PurchaseDraft = {
  supplierId: string;
  supplierName: string;
  lines: Line[];
  invoiceNumber: string;
  invoiceDate: string;
  receivedDate: string;
  dueDate: string;
  terms: string;
  remarks: string;
  comments: string;
  invoiceDiscount: string;
  otherCost: string;
  printedTotal: string;
  printedVat: string;
};
type SavedDraft = { id: string; revision: number; updated_at: string; data: PurchaseDraft };

const maxLines = 200;
const catalogPageSize = 25;
const fieldClass = 'grid min-w-0 gap-1.5';
const selectClass = 'h-10 min-w-0 rounded-md border border-input bg-background px-3 text-sm';
const retail = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const lineFields = [
  ['quantity', 'Quantity', '1', '2147483647'],
  ['free', 'Free quantity', '1', '2147483647'],
  ['unitCost', 'Unit price incl. VAT', '0.001', '9999999999.999'],
  ['discount', 'Discount %', '0.01', '100'],
  ['vat', 'VAT', '0.01', '999999999999.99'],
] as const;
const draftDate = new Intl.DateTimeFormat('en-LK', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Colombo' });

function emptyPurchase(): PurchaseDraft {
  const date = purchasingToday();
  return {
    supplierId: '', supplierName: '', lines: [], invoiceNumber: '', invoiceDate: date, receivedDate: date, dueDate: '',
    terms: 'credit', remarks: '', comments: '', invoiceDiscount: '', otherCost: '', printedTotal: '', printedVat: '',
  };
}

export function PurchaseGrn() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [purchase, setPurchase] = useState(emptyPurchase);
  const { supplierId, lines, invoiceDate, invoiceDiscount, otherCost, printedTotal, printedVat } = purchase;
  const [baseline, setBaseline] = useState(purchase);
  const [savedDraft, setSavedDraft] = useState<Pick<SavedDraft, 'id' | 'revision' | 'updated_at'> | null>(null);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [deletingDraftId, setDeletingDraftId] = useState<string | null>(null);
  const [draftActionError, setDraftActionError] = useState('');
  const [finderOpen, setFinderOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(catalogPageSize);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<{ grn: string; month: string } | null>(null);
  const [saving, setSaving] = useState<'draft' | 'receipt' | null>(null);
  const busy = saving !== null || deletingDraftId !== null;
  const working = useRef(false);
  const draftAttempt = useRef<string | null>(null);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const search = useRef<HTMLInputElement>(null);

  const suppliers = useSupplierOptions();
  const draftQueryKey = ['purchase-grn-drafts', user?.id];
  const drafts = useQuery({
    queryKey: draftQueryKey,
    enabled: draftsOpen && Boolean(user),
    queryFn: () => readAllPurchasingRows<SavedDraft>((from, to) => supabase.from('purchase_grn_drafts')
      .select('id,revision,updated_at,data').order('updated_at', { ascending: false }).order('id').range(from, to)
      .overrideTypes<SavedDraft[], { merge: false }>()),
  });
  const catalog = useQuery({
    queryKey: ['grn-product-catalog', supplierId],
    enabled: finderOpen && Boolean(supplierId),
    queryFn: () => readAllPurchasingRows<Product>((from, to) => supabase.from('products')
      .select('id,name,sku,barcode,price,purchase_price')
      .eq('supplier_id', supplierId).order('name').order('id').range(from, to)),
  });
  const supplierName = suppliers.data?.find(supplier => supplier.id === supplierId)?.name || purchase.supplierName;
  const term = query.trim().toLowerCase();
  const selected = new Set(lines.map(line => line.product.id));
  const products = catalog.data ?? [];
  const matches = term ? products.filter(product =>
    [product.name, product.sku, product.barcode ?? ''].some(value => value.toLowerCase().includes(term))) : products;
  const exact = term ? matches.filter(product =>
    [product.sku, product.barcode].some(value => value?.toLowerCase() === term)) : [];
  const exactIds = new Set(exact.map(product => product.id));
  const results = [...exact, ...matches.filter(product => !exactIds.has(product.id))].slice(0, visibleCount);
  const discount = purchaseDecimal(invoiceDiscount || '0', 2);
  const charges = purchaseDecimal(otherCost || '0', 2);
  const totals = purchaseInvoiceAmounts(lines, discount ?? 0n, charges ?? 0n, true);
  const today = purchasingToday();
  const hasLines = lines.length > 0;
  const dirty = JSON.stringify(purchase) !== JSON.stringify(baseline);
  const invoiceChecks = [
    { label: 'Invoice total', amountName: 'invoice total', printed: printedTotal, calculated: totals.payable },
    { label: 'VAT', amountName: 'VAT', printed: printedVat, calculated: totals.vat },
  ].flatMap(({ label, amountName, printed, calculated }) => {
    if (!printed.trim()) return [];
    const amount = purchaseDecimal(printed, 2);
    return [{ label, amountName, difference: amount === null ? null : calculated - amount }];
  });
  const invoiceMismatch = invoiceChecks.some(check => check.difference !== 0n);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function changePurchase(fields: Partial<PurchaseDraft>) {
    setPurchase(current => ({ ...current, ...fields }));
    setError('');
    setSaved(null);
  }

  function openPurchase(draft?: SavedDraft) {
    const next = draft?.data ?? emptyPurchase();
    setPurchase(next);
    setBaseline(next);
    setSavedDraft(draft ?? null);
    setDraftsOpen(false);
    setQuery('');
    setVisibleCount(catalogPageSize);
    setError('');
    setSaved(null);
    attempt.current = null;
    draftAttempt.current = null;
  }

  async function saveDraft() {
    if (!user || !dirty || working.current) return;
    working.current = true;
    setSaving('draft');
    setError('');
    try {
      const id = savedDraft?.id ?? (draftAttempt.current ??= crypto.randomUUID());
      const { data, error: failure } = await supabase.rpc('save_purchase_grn_draft', {
        p_id: id, p_expected_revision: savedDraft?.revision ?? null, p_data: purchase,
      });
      if (failure) throw failure;
      const draft = data as SavedDraft;
      setSavedDraft(draft);
      setBaseline(purchase);
      void queryClient.invalidateQueries({ queryKey: draftQueryKey });
    } catch (failure) {
      setError((failure as { message?: string })?.message ?? 'Could not save the purchase draft. Try again.');
    } finally {
      working.current = false;
      setSaving(null);
    }
  }

  async function deleteDraft(draft: SavedDraft) {
    if (!user || working.current) return;
    working.current = true;
    setDeletingDraftId(draft.id);
    setDraftActionError('');
    try {
      const { error: failure } = await supabase.rpc('delete_purchase_grn_draft', {
        p_id: draft.id, p_expected_revision: draft.revision,
      });
      if (failure) throw failure;
      queryClient.setQueryData<SavedDraft[]>(draftQueryKey, current => current?.filter(row => row.id !== draft.id));
      void queryClient.invalidateQueries({ queryKey: draftQueryKey });
      if (savedDraft?.id === draft.id) openPurchase();
    } catch (failure) {
      const problem = failure as { message?: string; code?: string };
      setDraftActionError(problem?.message ?? 'Could not delete the purchase draft.');
      if (problem?.code === '40001') void drafts.refetch();
    } finally {
      working.current = false;
      setDeletingDraftId(null);
    }
  }

  function addProduct(product: Product) {
    if (selected.has(product.id) || lines.length >= maxLines) return;
    changePurchase({ lines: [...lines, {
      product, quantity: '1', free: '', unitCost: product.purchase_price == null ? '' : String(product.purchase_price),
      discount: '', vat: '',
    }] });
    if (term) {
      setQuery('');
      setVisibleCount(catalogPageSize);
    }
    search.current?.focus();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working.current) return;
    setError('');
    if (!supplierId) {
      setError('Select a supplier before saving.');
      return;
    }
    if (!lines.length) {
      setError('Add at least one product to receive.');
      return;
    }
    if (discount === null || charges === null || discount > totals.lineSubtotal || (totals.lineSubtotal === 0n && charges > 0n)
      || totals.payable >= 100000000000000n) {
      setError('Check the invoice discount, other costs and total.');
      return;
    }

    if (invoiceMismatch) {
      setError('Resolve the differences between the printed and calculated invoice amounts before saving.');
      return;
    }

    const items = [];
    for (const [index, line] of lines.entries()) {
      const quantity = purchaseDecimal(line.quantity, 0);
      const free = purchaseDecimal(line.free || '0', 0);
      if (quantity === null || free === null || quantity + free < 1n || quantity + free > 2147483647n
        || purchaseDecimal(line.unitCost, 3) === null
        || purchaseDecimal(line.discount || '0', 2) === null || purchaseDecimal(line.vat || '0', 2) === null) {
        setError(`Check the quantities, unit cost, discount and VAT for ${line.product.name}.`);
        return;
      }
      if (totals.rows[index].net < 0n) {
        setError(`VAT cannot exceed the line total for ${line.product.name}.`);
        return;
      }
      items.push({
        product_id: line.product.id, quantity: Number(quantity), free_quantity: Number(free),
        unit_cost: line.unitCost.trim(), discount_percent: line.discount.trim() || '0', vat_amount: purchaseAmount(totals.rows[index].vat),
      });
    }
    const header = {
      supplier_id: supplierId, invoice_number: purchase.invoiceNumber.trim(),
      received_date: purchase.receivedDate, invoice_date: invoiceDate, due_date: purchase.dueDate || null,
      payment_terms: purchase.terms, remarks: purchase.remarks.trim(), comments: purchase.comments.trim(),
      invoice_discount: invoiceDiscount.trim() || '0', other_cost: otherCost.trim() || '0',
      prices_include_vat: true,
    };
    if (!header.invoice_number) {
      setError('Enter the supplier invoice number.');
      return;
    }
    working.current = true;
    setSaving('receipt');
    try {
      const payload = { p_invoice: header, p_items: items };
      const receipt = savedDraft
        ? await supabase.rpc('receive_purchase_grn_draft', {
          ...payload, p_id: savedDraft.id, p_expected_revision: savedDraft.revision,
        })
        : await (async () => {
          const key = JSON.stringify(payload);
          if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
          return supabase.rpc('receive_numbered_purchase_grn', { ...payload, p_id: attempt.current.id });
        })();
      const { data: grnNumber, error: failure } = receipt;
      if (failure) throw failure;
      if (typeof grnNumber !== 'string' || !grnNumber) throw new Error('The assigned GRN number could not be retrieved. Try again.');
      if (savedDraft) void queryClient.invalidateQueries({ queryKey: draftQueryKey });
      openPurchase();
      setSaved({ grn: grnNumber, month: header.invoice_date.slice(0, 7) });
    } catch (failure) {
      setError((failure as { message?: string })?.message ?? 'The GRN could not be saved. Try again.');
    } finally {
      working.current = false;
      setSaving(null);
    }
  }

  return <form data-confirm-action="Save purchase" data-confirm-description="Saving will record the supplier invoice and add the received items to stock." onSubmit={save} className="space-y-4">
    {saved && <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
      <span>Goods received note {saved.grn} saved. Stock updated.</span>
      <Link className="font-medium underline" to={`/dashboard/supplier-purchasing?tab=register&month=${saved.month}`}>Open invoice register</Link>
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap gap-2">
        <Dialog open={draftsOpen} onOpenChange={open => {
          if (busy) return;
          setDraftActionError('');
          setDraftsOpen(open);
        }}>
          <DialogTrigger asChild>
            <Button type="button" variant="outline" size="sm" disabled={busy}><FolderOpen className="h-4 w-4" />Saved drafts</Button>
          </DialogTrigger>
          <DialogContent className="max-h-[85dvh] w-[calc(100%-1.5rem)] max-w-lg overflow-y-auto rounded-2xl p-4 sm:p-6">
            <DialogHeader>
              <DialogTitle>Purchase drafts</DialogTitle>
              <DialogDescription>Open a draft to continue entering the purchase.</DialogDescription>
            </DialogHeader>
            {drafts.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading drafts…</p>
              : drafts.isError ? <div className="flex flex-wrap items-center gap-2">
                <p role="alert" className="text-sm text-destructive">Could not load drafts.</p>
                <Button type="button" variant="outline" size="sm" onClick={() => void drafts.refetch()}>Retry</Button>
              </div> : drafts.data.length ? (
                <ul className="divide-y rounded-xl border bg-card px-3">
                  {drafts.data.map(draft => (
                    <li key={draft.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                      <div className="min-w-0">
                        <p className="break-words text-sm font-medium">{draft.data.supplierName || 'Supplier not selected'}
                          {draft.data.invoiceNumber && ` · ${draft.data.invoiceNumber}`}</p>
                        <p className="text-xs text-muted-foreground">
                          {draft.data.lines.length} {draft.data.lines.length === 1 ? 'item' : 'items'} · {draftDate.format(new Date(draft.updated_at))}
                        </p>
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => openPurchase(draft)}
                          data-confirm-action={dirty ? 'Open draft' : undefined}
                          data-confirm-description="Unsaved changes to the purchase you are editing will be discarded.">
                          Open
                        </Button>
                        <Button type="button" variant="outline" size="sm" disabled={busy}
                          className="text-destructive hover:border-destructive/40 hover:text-destructive"
                          data-confirm-action="Delete draft" data-confirm-variant="destructive"
                          data-confirm-description={savedDraft?.id === draft.id && dirty
                            ? 'This will delete the saved purchase draft and discard its unsaved changes.'
                            : 'This will permanently remove the saved purchase draft.'}
                          onClick={() => void deleteDraft(draft)}>
                          <Trash2 className="h-4 w-4" />{deletingDraftId === draft.id ? 'Deleting…' : 'Delete'}
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted-foreground">No saved purchase drafts.</p>}
            {draftActionError && <p role="alert" className="text-sm text-destructive">{draftActionError}</p>}
          </DialogContent>
        </Dialog>
        {(savedDraft || dirty) && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => openPurchase()}
          data-confirm-action={dirty ? 'Start new purchase' : undefined}
          data-confirm-description="Unsaved changes to the current purchase will be discarded.">
          New purchase
        </Button>}
      </div>
      {savedDraft && <p role="status" className="text-sm text-muted-foreground">
        {dirty ? 'Draft has unsaved changes' : `Draft saved · ${draftDate.format(new Date(savedDraft.updated_at))}`}
      </p>}
    </div>
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      <Card className="overflow-hidden">
        <CardHeader className="border-b bg-muted/40 px-4 py-3"><CardTitle className="text-base">Goods received note</CardTitle></CardHeader>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className={fieldClass}>
            <Label htmlFor="purchase-grn-supplier">Supplier</Label>
            <select id="purchase-grn-supplier" name="supplier" required className={selectClass}
              value={supplierId} disabled={hasLines || suppliers.isPending || suppliers.isError}
              aria-describedby={hasLines ? 'purchase-grn-supplier-help' : undefined}
              onChange={event => {
                const supplier = suppliers.data?.find(option => option.id === event.target.value);
                changePurchase({ supplierId: event.target.value, supplierName: supplier?.name ?? '' });
                setQuery('');
                setVisibleCount(catalogPageSize);
              }}>
              <option value="">{suppliers.isPending ? 'Loading suppliers…' : 'Select supplier'}</option>
              {supplierId && !suppliers.data?.some(supplier => supplier.id === supplierId) &&
                <option value={supplierId}>{supplierName || 'Saved supplier'}</option>}
              {suppliers.data?.map(supplier => <option value={supplier.id} key={supplier.id}>{supplier.name}</option>)}
            </select>
            {hasLines && <p id="purchase-grn-supplier-help" className="text-xs text-muted-foreground">
              Remove the added products to change supplier.
            </p>}
          </div>
          <Label className={fieldClass}>GRN number<Input value="Assigned when saved" readOnly /></Label>
          <Label className={fieldClass}>Received date
            <Input name="received" type="date" value={purchase.receivedDate} max={today} required
              onChange={event => changePurchase({ receivedDate: event.target.value })} />
          </Label>
          <div className={fieldClass}>
            <Label htmlFor="purchase-grn-terms">Payment terms</Label>
            <select id="purchase-grn-terms" name="terms" className={selectClass} value={purchase.terms}
              onChange={event => changePurchase({ terms: event.target.value })}>
              <option value="credit">Credit</option><option value="cash">Cash</option>
            </select>
          </div>
          <Label className={fieldClass}>Supplier invoice number<Input name="invoice" required maxLength={80}
            value={purchase.invoiceNumber} onChange={event => changePurchase({ invoiceNumber: event.target.value })} /></Label>
          <Label className={fieldClass}>Invoice date
            <Input type="date" value={invoiceDate} onChange={event => changePurchase({ invoiceDate: event.target.value })} max={today} required />
          </Label>
          <Label className={fieldClass}>Due date<Input name="due" type="date" min={invoiceDate} value={purchase.dueDate}
            onChange={event => changePurchase({ dueDate: event.target.value })} /></Label>
          <Label className={fieldClass}>Remarks<Input name="remarks" maxLength={500} value={purchase.remarks}
            onChange={event => changePurchase({ remarks: event.target.value })} /></Label>
          <Label className={`${fieldClass} sm:col-span-2 xl:col-span-4`}>Comments
            <Textarea name="comments" rows={2} maxLength={2000} className="min-h-0" value={purchase.comments}
              onChange={event => changePurchase({ comments: event.target.value })} />
          </Label>
          <Label className={fieldClass}>Printed invoice total (include VAT)
            <Input type="number" min="0" step="0.01" inputMode="decimal" placeholder="Optional"
              value={printedTotal} onChange={event => changePurchase({ printedTotal: event.target.value })} />
          </Label>
          <Label className={fieldClass}>Printed VAT amount
            <Input type="number" min="0" step="0.01" inputMode="decimal" placeholder="Optional"
              value={printedVat} onChange={event => changePurchase({ printedVat: event.target.value })} />
          </Label>
          <dl aria-label="Calculated invoice amounts" className="grid grid-cols-2 gap-3 rounded-md bg-muted/60 p-3 text-sm tabular-nums sm:col-span-2">
            <div><dt className="text-muted-foreground">Calculated VAT</dt><dd className="font-semibold">{purchaseMoney(totals.vat)}</dd></div>
            <div><dt className="text-muted-foreground">Calculated invoice total</dt><dd className="font-semibold">{purchaseMoney(totals.payable)}</dd></div>
          </dl>
          {suppliers.isError && <p role="alert" className="text-sm text-destructive sm:col-span-2">
            Suppliers could not be loaded. <Button type="button" variant="link" onClick={() => void suppliers.refetch()}>Retry</Button>
          </p>}
          {suppliers.isSuccess && !suppliers.data.length && <p className="text-sm sm:col-span-2">
            <Link to="/dashboard/supplier-purchasing?tab=supplier" className="underline">Add a supplier</Link> to record a GRN.
          </p>}
        </CardContent>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 border-b bg-muted/40 px-4 py-3">
          <CardTitle className="text-base">Products received</CardTitle>
          <Dialog open={finderOpen} onOpenChange={open => {
            setFinderOpen(open);
            if (!open) {
              setQuery('');
              setVisibleCount(catalogPageSize);
            }
          }}>
            <DialogTrigger asChild><Button type="button" size="sm" disabled={!supplierId || busy || lines.length >= maxLines}><Search className="mr-1.5 h-4 w-4" />Find products</Button></DialogTrigger>
            <DialogContent className="max-h-[90dvh] max-w-3xl grid-rows-[auto_auto_minmax(0,1fr)_auto] p-4 sm:p-6">
              <DialogHeader>
                <DialogTitle>Find products</DialogTitle>
                <DialogDescription>
                  Search {supplierName ?? 'this supplier'}’s products by name, item reference or barcode.
                </DialogDescription>
              </DialogHeader>
              <Input ref={search} type="search" aria-label="Search products" placeholder="Type a name or scan a barcode" value={query}
                onChange={event => {
                  setQuery(event.target.value);
                  setVisibleCount(catalogPageSize);
                }}
                onKeyDown={event => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  if (!term) return;
                  const product = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : undefined;
                  if (product) addProduct(product);
                }} />
              <div className="min-h-24 overflow-auto rounded-md border">
                <Table>
                  <TableHeader className="bg-muted"><TableRow>
                    <TableHead>Product</TableHead><TableHead>Item ref</TableHead><TableHead>Barcode</TableHead>
                    <TableHead className="text-right">Retail</TableHead><TableHead><span className="sr-only">Add</span></TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    {results.map(product => <TableRow key={product.id}>
                      <TableCell className="min-w-36 font-medium">{product.name}</TableCell>
                      <TableCell className="whitespace-nowrap">{product.sku}</TableCell>
                      <TableCell>{product.barcode ?? '—'}</TableCell>
                      <TableCell className="text-right tabular-nums">{retail.format(product.price)}</TableCell>
                      <TableCell><Button type="button" size="sm" variant="outline" disabled={selected.has(product.id) || lines.length >= maxLines}
                        aria-label={`Add ${product.name}`} onClick={() => addProduct(product)}>{selected.has(product.id) ? 'Added' : 'Add'}</Button></TableCell>
                    </TableRow>)}
                    {!results.length && <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground" role="status">
                      {catalog.isError ? 'Products could not be loaded.' : catalog.isPending ? 'Loading products…'
                        : !products.length ? 'No products are assigned to this supplier.' : 'No products match your search.'}
                      {catalog.isError && <Button type="button" variant="link" onClick={() => void catalog.refetch()}>Retry</Button>}
                      {catalog.isSuccess && !products.length && (
                        <Link className="ml-2 underline" to="/dashboard/products">Open Catalog</Link>
                      )}
                    </TableCell></TableRow>}
                    {results.length < matches.length && <TableRow><TableCell colSpan={5} className="text-center">
                      <Button type="button" variant="outline" size="sm" onClick={() => setVisibleCount(count => count + catalogPageSize)}>
                        Show more products
                      </Button>
                    </TableCell></TableRow>}
                  </TableBody>
                </Table>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm text-muted-foreground" role="status">
                  {catalog.isSuccess && `${term ? `${matches.length} matching` : `${products.length} assigned`} · `}
                  {lines.length} added to this GRN{lines.length >= maxLines && ' · Line limit reached'}
                </span>
                <Button type="button" onClick={() => {
                  setFinderOpen(false);
                  setQuery('');
                  setVisibleCount(catalogPageSize);
                }}>Done</Button>
              </div>
            </DialogContent>
          </Dialog>
        </CardHeader>
        <Table className="min-w-[64rem]">
          <TableHeader><TableRow>
            <TableHead className="w-12">Line</TableHead><TableHead className="min-w-48">Product</TableHead>
            <TableHead>Pack</TableHead>
            {lineFields.map(([key, heading]) => <TableHead key={key} className="whitespace-nowrap text-right">{key === 'vat' ? `Included VAT (${defaultPurchaseVatRate}%)` : heading}</TableHead>)}
            <TableHead className="text-right">Retail</TableHead><TableHead className="whitespace-nowrap text-right">Net before VAT</TableHead>
            <TableHead><span className="sr-only">Remove</span></TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {lines.map((line, i) => <TableRow key={line.product.id}>
              <TableCell className="tabular-nums">{i + 1}</TableCell>
              <TableCell><div className="font-medium">{line.product.name}</div><div className="text-xs text-muted-foreground">{line.product.sku}</div></TableCell>
              <TableCell>PCS</TableCell>
              {lineFields.map(([key, label, step, max]) => <TableCell className="px-1.5" key={key}>
                <Input type="number" min="0" max={max} step={step} value={line[key]} required={key === 'quantity' || key === 'unitCost'}
                  className="h-9 min-w-20 text-right tabular-nums" inputMode={step === '1' ? 'numeric' : 'decimal'}
                  aria-label={`${label} for ${line.product.name}`}
                  placeholder={key === 'vat' ? purchaseAmount(totals.rows[i].defaultVat) : undefined}
                  aria-description={key === 'vat' ? `Included VAT ${purchaseMoney(totals.rows[i].defaultVat)}. Enter an amount to override.` : undefined}
                  onChange={event => {
                    const value = event.target.value;
                    changePurchase({ lines: lines.map(entry => entry.product.id === line.product.id
                      ? { ...entry, [key]: value } : entry) });
                  }} />
              </TableCell>)}
              <TableCell className="whitespace-nowrap text-right tabular-nums">{retail.format(line.product.price)}</TableCell>
              <TableCell className="whitespace-nowrap text-right font-medium tabular-nums">{purchaseMoney(totals.rows[i].net)}</TableCell>
              <TableCell><Button type="button" size="icon" variant="ghost" aria-label={`Remove ${line.product.name}`}
                onClick={() => changePurchase({ lines: lines.filter(entry => entry.product.id !== line.product.id) })}><Trash2 className="h-4 w-4" /></Button></TableCell>
            </TableRow>)}
            {!hasLines && <TableRow><TableCell colSpan={11} className="py-7 text-muted-foreground">
              {supplierId ? 'Choose Find products to add items from this supplier.' : 'Select a supplier to find products.'}
            </TableCell></TableRow>}
          </TableBody>
        </Table>
      </Card>

      <Card>
        <CardContent className="grid gap-4 p-4 md:grid-cols-2">
          <div className="grid content-start gap-3 sm:grid-cols-2">
            <Label className={fieldClass}>Invoice discount (Rs)
              <Input type="number" min="0" step="0.01" value={invoiceDiscount} onChange={event => changePurchase({ invoiceDiscount: event.target.value })} />
            </Label>
            <Label className={fieldClass}>Other costs (Rs)
              <Input type="number" min="0" step="0.01" value={otherCost} onChange={event => changePurchase({ otherCost: event.target.value })} />
            </Label>
          </div>
          <dl className="space-y-2 text-sm tabular-nums">
            {([['Gross line amount (incl. VAT)', totals.gross], ['Line discounts', totals.discounts],
              ['Subtotal before VAT', totals.net], ['Included VAT', totals.vat], ['Invoice total', totals.payable]] as const).map(([label, amount]) => (
              <div key={label} className={`flex justify-between gap-3 ${label === 'Invoice total' ? 'border-t pt-2 text-base font-semibold' : ''}`}>
                <dt>{label}</dt><dd>{purchaseMoney(amount)}</dd>
              </div>
            ))}
          </dl>
          <div className="rounded-md border p-3 text-sm md:col-span-2" role="status">
            {!hasLines ? 'Add products to check the invoice totals.'
              : !invoiceChecks.length ? 'Enter the printed total and VAT above to check the invoice.'
              : !invoiceMismatch ? (invoiceChecks.length === 2
                ? 'Invoice total and VAT match the printed invoice.'
                : `${invoiceChecks[0].label} matches. Enter the other printed amount to check both.`) : (
                <div className="text-destructive">
                  <p className="font-semibold">Check the printed invoice amounts before saving.</p>
                  <ul className="mt-1 list-disc pl-5">
                    {invoiceChecks.filter(check => check.difference !== 0n).map(({ label, amountName, difference }) => (
                      <li key={label}>{difference === null ? `Enter a valid printed ${amountName} amount.`
                        : `Calculated ${amountName} is ${purchaseMoney(difference > 0n ? difference : -difference)} ${difference > 0n ? 'higher' : 'lower'}.`}</li>
                    ))}
                  </ul>
                </div>
              )}
          </div>
        </CardContent>
      </Card>
      {error && <p role="alert" className="rounded-md border border-destructive/30 p-3 text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={!dirty || !user || busy} onClick={() => void saveDraft()}
          data-confirm-action="Save purchase draft"
          data-confirm-description="Save your entries to continue later. Stock and invoice balances will stay as they are.">
          <Save className="h-4 w-4" />{saving === 'draft' ? 'Saving draft…' : 'Save as draft'}
        </Button>
        <Button type="submit" disabled={!hasLines || !suppliers.data?.length || busy}>
          <PackagePlus className="mr-2 h-4 w-4" />{saving === 'receipt' ? 'Saving GRN…' : 'Receive stock and save GRN'}
        </Button>
      </div>
    </fieldset>
  </form>;
}
