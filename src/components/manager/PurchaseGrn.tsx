import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Save, Search, Trash2 } from 'lucide-react';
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
  defaultPurchaseVatRate, purchaseAmount, purchaseDecimal, purchaseInvoiceAmounts, purchaseLineTotal, purchaseMoney, purchaseUnitPrice, purchaseVat,
  purchasingToday, readAllPurchasingRows,
} from '@/lib/purchasing';

type Product = { id: string; name: string; sku: string; barcode: string | null; price: number };
type LastUnitCost = { product_id: string; unit_cost: number; prices_include_vat: boolean };
type CatalogUnitCost = { id: string; purchase_price: number | null };
type Line = {
  product: Product; quantity: string; free: string; unitCost: string; discount: string; vat: string; lineTotal?: string;
  referenceCost?: Pick<LastUnitCost, 'unit_cost' | 'prices_include_vat'> | null;
};

function needsReferenceCost(line: Line) {
  return line.referenceCost === undefined && line.lineTotal === '' && !line.unitCost;
}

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
  pricesIncludeVat?: boolean;
};
export type PurchaseDraftRecord = { id: string; revision: number; updated_at: string; data: PurchaseDraft };
export type SavedInvoiceRecord = PurchaseDraftRecord & {
  saved_invoice: {
    grn: string;
    total: number;
    invoice: { supplier_id: string; invoice_number: string; invoice_date: string };
  };
};
type PurchaseFormRecord = Pick<PurchaseDraftRecord, 'id' | 'data'>
  & Partial<Pick<PurchaseDraftRecord, 'revision' | 'updated_at'>>;
type PostedInvoiceAmounts = {
  pricesIncludeVat: boolean;
  net: bigint;
  vat: bigint;
  payable: bigint;
  lineNet: (bigint | null)[];
};

const maxLines = 200;
const catalogPageSize = 25;
const fieldClass = 'grid min-w-0 gap-1.5';
const selectClass = 'h-10 min-w-0 rounded-md border border-input bg-background px-3 text-sm';
const retail = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const unitCostFormat = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const lineFields = [
  ['quantity', 'Quantity', '1', '2147483647'],
  ['lineTotal', 'Total amount incl. VAT', '0.01', '999999999999.99'],
] as const;
const draftDate = new Intl.DateTimeFormat('en-LK', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Colombo' });

function emptyPurchase(): PurchaseDraft {
  const date = purchasingToday();
  return {
    supplierId: '', supplierName: '', lines: [], invoiceNumber: '', invoiceDate: date, receivedDate: date, dueDate: '',
    terms: 'credit', remarks: '', comments: '', invoiceDiscount: '', otherCost: '', printedTotal: '',
  };
}

export function PurchaseGrn({
  initialRecord, savedGrn, postedAmounts, readOnly = false, locked = false, onInvoiceSaved, onDraftSaved, onClose, closeLabel, actions,
}: {
  initialRecord?: PurchaseFormRecord;
  savedGrn?: string;
  postedAmounts?: PostedInvoiceAmounts;
  readOnly?: boolean;
  locked?: boolean;
  onInvoiceSaved?: (invoice?: SavedInvoiceRecord) => void;
  onDraftSaved?: () => void;
  onClose?: () => void;
  closeLabel?: string;
  actions?: ReactNode;
}) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const fieldId = useId();
  const [purchase, setPurchase] = useState(() => initialRecord?.data ?? emptyPurchase());
  const { supplierId, lines, receivedDate, invoiceDate, invoiceDiscount, otherCost, printedTotal } = purchase;
  const [purchaseId, setPurchaseId] = useState<string>(() => initialRecord?.id ?? crypto.randomUUID());
  const [baseline, setBaseline] = useState(purchase);
  const [savedDraft, setSavedDraft] = useState<Pick<PurchaseDraftRecord, 'revision' | 'updated_at'> | null>(() =>
    initialRecord?.revision !== undefined && initialRecord.updated_at
      ? { revision: initialRecord.revision, updated_at: initialRecord.updated_at } : null);
  const [finderOpen, setFinderOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(catalogPageSize);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState<'draft' | 'invoice' | null>(null);
  const busy = locked || saving !== null;
  const working = useRef(false);
  const search = useRef<HTMLInputElement>(null);

  const suppliers = useSupplierOptions(!postedAmounts);
  const today = purchasingToday();
  const canReserveGrn = Boolean(user && supplierId && receivedDate >= '0001-01-01' && receivedDate <= today);
  const existingGrn = receivedDate === initialRecord?.data.receivedDate ? savedGrn : undefined;
  const grn = useQuery({
    queryKey: ['purchase-grn-number', user?.id, purchaseId, receivedDate],
    enabled: !readOnly && !existingGrn && canReserveGrn,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const { data, error: failure } = await supabase.rpc('reserve_purchase_grn_number', {
        p_id: purchaseId, p_received_date: receivedDate,
      }).abortSignal(signal);
      if (failure) throw failure;
      if (typeof data !== 'string' || !data) throw new Error('Could not assign a GRN number.');
      return data;
    },
  });
  const grnNumber = existingGrn ?? (canReserveGrn ? grn.data : undefined);
  const draftQueryKey = ['purchase-grn-drafts', user?.id];
  const catalog = useQuery({
    queryKey: ['grn-product-catalog', supplierId],
    enabled: finderOpen && Boolean(supplierId),
    queryFn: () => readAllPurchasingRows<Product>((from, to) => supabase.from('products')
      .select('id,name,sku,barcode,price')
      .eq('supplier_id', supplierId).order('name').order('id').range(from, to)),
  });
  const supplierName = suppliers.data?.find(supplier => supplier.id === supplierId)?.name || purchase.supplierName;
  const term = query.trim().toLowerCase();
  const selected = new Set(lines.map(line => line.product.id));
  const productIds = [...selected].sort();
  const loadCosts = Boolean(!postedAmounts && user && supplierId && productIds.length);
  const lastCostQueryKey = ['purchase-grn-last-unit-costs', user?.id, supplierId];
  const lastCosts = useQuery({
    queryKey: [...lastCostQueryKey, productIds],
    enabled: loadCosts,
    queryFn: async ({ signal }) => {
      const { data, error: failure } = await supabase.rpc('get_last_purchase_unit_costs', {
        p_supplier_id: supplierId, p_product_ids: productIds,
      }).abortSignal(signal);
      if (failure) throw failure;
      if (!Array.isArray(data)) throw new Error('Could not load last unit costs.');
      return data as LastUnitCost[];
    },
  });
  const catalogCosts = useQuery({
    queryKey: ['purchase-grn-catalog-unit-costs', user?.id, supplierId, productIds],
    enabled: loadCosts,
    queryFn: async ({ signal }) => {
      const { data, error: failure } = await supabase.from('products')
        .select('id,purchase_price').in('id', productIds).abortSignal(signal)
        .overrideTypes<CatalogUnitCost[], { merge: false }>();
      if (failure) throw failure;
      return data ?? [];
    },
  });
  const lastCostByProduct = new Map(lastCosts.data?.map(cost => [cost.product_id, cost]));
  const catalogCostByProduct = new Map(catalogCosts.data?.map(product => [product.id, product.purchase_price]));
  const products = catalog.data ?? [];
  const matches = term ? products.filter(product =>
    [product.name, product.sku, product.barcode ?? ''].some(value => value.toLowerCase().includes(term))) : products;
  const exact = term ? matches.filter(product =>
    [product.sku, product.barcode].some(value => value?.toLowerCase() === term)) : [];
  const exactIds = new Set(exact.map(product => product.id));
  const results = [...exact, ...matches.filter(product => !exactIds.has(product.id))].slice(0, visibleCount);
  const discount = purchaseDecimal(invoiceDiscount || '0', 2);
  const charges = purchaseDecimal(otherCost || '0', 2);
  const pricesIncludeVat = postedAmounts?.pricesIncludeVat ?? purchase.pricesIncludeVat ?? true;
  const vatLabel = pricesIncludeVat ? 'incl. VAT' : 'excl. VAT';
  const pricedLines = lines.map(line => {
    if (!line.referenceCost) return line;
    const quantity = purchaseDecimal(line.quantity, 0);
    const cost = purchaseDecimal(String(line.referenceCost.unit_cost), 3);
    const lineTotal = quantity !== null && quantity > 0n && cost !== null
      ? purchaseAmount(purchaseLineTotal(cost, quantity, line.referenceCost.prices_include_vat, pricesIncludeVat))
      : '';
    return { ...line, lineTotal };
  });
  const calculation = purchaseInvoiceAmounts(pricedLines, discount ?? 0n, charges ?? 0n, pricesIncludeVat);
  const totals = postedAmounts ? { ...calculation, net: postedAmounts.net, vat: postedAmounts.vat, payable: postedAmounts.payable } : calculation;
  const hasLines = lines.length > 0;
  const dirty = JSON.stringify(purchase) !== JSON.stringify(baseline);
  const printedAmount = purchaseDecimal(printedTotal, 2);
  const printedVat = printedAmount === null ? null : purchaseVat(printedAmount, true);
  const totalDifference = printedAmount === null ? null : totals.payable - printedAmount;
  const vatDifference = printedVat === null ? 0n : totals.vat - printedVat;
  const hasPrintedTotal = Boolean(printedTotal.trim());
  const invoiceMismatch = hasPrintedTotal && (totalDifference !== 0n || vatDifference !== 0n);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    if (readOnly || lastCosts.isPending) return;
    const costs = new Map(lastCosts.data?.map(cost => [cost.product_id, cost]));
    const fallbackCosts = new Map(catalogCosts.data?.map(product => [product.id, product.purchase_price]));
    setPurchase(current => {
      if (current.supplierId !== supplierId) return current;
      const nextLines = current.lines.map(line => {
        if (!needsReferenceCost(line)) return line;
        const lastCost = costs.get(line.product.id);
        if (lastCost) {
          return { ...line, referenceCost: { unit_cost: lastCost.unit_cost, prices_include_vat: lastCost.prices_include_vat } };
        }
        const catalogCost = fallbackCosts.get(line.product.id);
        return catalogCost == null ? line
          : { ...line, referenceCost: { unit_cost: catalogCost, prices_include_vat: pricesIncludeVat } };
      });
      return nextLines.some((line, i) => line !== current.lines[i]) ? { ...current, lines: nextLines } : current;
    });
  }, [catalogCosts.data, lastCosts.data, lastCosts.isPending, pricesIncludeVat, readOnly, supplierId]);

  function changePurchase(fields: Partial<PurchaseDraft>) {
    setPurchase(current => ({ ...current, ...fields }));
    setError('');
  }

  function newPurchase() {
    const next = emptyPurchase();
    setPurchaseId(crypto.randomUUID());
    setPurchase(next);
    setBaseline(next);
    setSavedDraft(null);
    setQuery('');
    setVisibleCount(catalogPageSize);
    setError('');
  }

  async function saveDraft() {
    if (!user || !dirty || working.current) return;
    working.current = true;
    setSaving('draft');
    setError('');
    try {
      const { data, error: failure } = await supabase.rpc('save_purchase_grn_draft', {
        p_id: purchaseId, p_expected_revision: savedDraft?.revision ?? null,
        p_data: { ...purchase, printedVat: printedVat === null ? '' : purchaseAmount(printedVat) },
      });
      if (failure) throw failure;
      const draft = data as PurchaseDraftRecord;
      void queryClient.invalidateQueries({ queryKey: draftQueryKey });
      if (onDraftSaved) {
        newPurchase();
        onDraftSaved();
      } else {
        setSavedDraft(draft);
        setBaseline(purchase);
      }
    } catch (failure) {
      setError((failure as { message?: string })?.message ?? 'Could not save the purchase draft. Try again.');
    } finally {
      working.current = false;
      setSaving(null);
    }
  }

  function addProduct(product: Product) {
    if (selected.has(product.id) || lines.length >= maxLines) return;
    changePurchase({ lines: [...lines, {
      product, quantity: '1', lineTotal: '', free: '', unitCost: '', discount: '', vat: '',
    }] });
    if (term) {
      setQuery('');
      setVisibleCount(catalogPageSize);
    }
    search.current?.focus();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || working.current) return;
    setError('');
    if (!supplierId) {
      setError('Select a supplier before saving.');
      return;
    }
    if (!lines.length) {
      setError('Add at least one product to the invoice.');
      return;
    }
    if (!canReserveGrn || !grnNumber) {
      setError('A GRN number is required before saving the invoice.');
      return;
    }
    if (discount === null || charges === null || discount > totals.lineSubtotal || (totals.lineSubtotal === 0n && charges > 0n)
      || totals.payable >= 100000000000000n) {
      setError('Check the invoice discount, other costs and total.');
      return;
    }

    if (invoiceMismatch) {
      setError('The printed invoice total and VAT must match the calculated amounts before saving the invoice.');
      return;
    }

    const items = [];
    for (const [index, line] of pricedLines.entries()) {
      const quantity = purchaseDecimal(line.quantity, 0);
      const free = purchaseDecimal(line.free || '0', 0);
      const usesLineTotal = line.lineTotal !== undefined;
      const lineTotal = usesLineTotal ? purchaseDecimal(line.lineTotal, 2) : null;
      const unitCost = usesLineTotal
        ? lineTotal !== null && quantity !== null && quantity > 0n ? purchaseUnitPrice(lineTotal, quantity) : null
        : purchaseDecimal(line.unitCost, 3);
      if (quantity === null || free === null || quantity + free < 1n || quantity + free > 2147483647n
        || (usesLineTotal && (lineTotal === null || lineTotal >= 100000000000000n))
        || unitCost === null || unitCost >= 10000000000000n
        || purchaseDecimal(line.discount || '0', 2) === null || purchaseDecimal(line.vat || '0', 2) === null) {
        setError(`Check the quantity and total amount for ${line.product.name}.`);
        return;
      }
      if (totals.rows[index].net < 0n) {
        setError(`VAT cannot exceed the line total for ${line.product.name}.`);
        return;
      }
      items.push({
        product_id: line.product.id, quantity: Number(quantity), free_quantity: Number(free),
        unit_cost: usesLineTotal ? purchaseAmount(unitCost, 3) : line.unitCost.trim(),
        discount_percent: line.discount.trim() || '0', vat_amount: purchaseAmount(totals.rows[index].vat),
        ...(lineTotal === null ? {} : { gross_amount: purchaseAmount(lineTotal) }),
      });
    }
    const header = {
      supplier_id: supplierId, invoice_number: purchase.invoiceNumber.trim(),
      received_date: receivedDate, invoice_date: invoiceDate, due_date: purchase.dueDate || null,
      payment_terms: purchase.terms, remarks: purchase.remarks.trim(), comments: purchase.comments.trim(),
      invoice_discount: invoiceDiscount.trim() || '0', other_cost: otherCost.trim() || '0',
      prices_include_vat: pricesIncludeVat,
    };
    if (!header.invoice_number) {
      setError('Enter the supplier invoice number.');
      return;
    }
    working.current = true;
    setSaving('invoice');
    try {
      const { data, error: failure } = await supabase.rpc(savedGrn ? 'edit_saved_purchase_invoice' : 'save_purchase_grn_invoice', {
        p_id: purchaseId, p_expected_revision: savedDraft?.revision ?? null, p_invoice: header, p_items: items,
        p_data: {
          ...purchase,
          lines: pricedLines.map(({ referenceCost, ...line }) => line),
          printedVat: printedVat === null ? '' : purchaseAmount(printedVat),
        },
      });
      if (failure) throw failure;
      void queryClient.invalidateQueries({ queryKey: draftQueryKey });
      void queryClient.invalidateQueries({ queryKey: ['saved-purchase-invoices', user?.id] });
      if (!initialRecord) newPurchase();
      onInvoiceSaved?.(savedGrn ? data as SavedInvoiceRecord : undefined);
    } catch (failure) {
      const problem = failure as { message?: string; code?: string };
      setError(problem?.message ?? 'Could not save the invoice. Try again.');
      if (savedGrn && (problem?.code === '40001' || problem?.code === '42501')) {
        void queryClient.invalidateQueries({ queryKey: ['saved-purchase-invoices', user?.id] });
      }
    } finally {
      working.current = false;
      setSaving(null);
    }
  }

  return <form onSubmit={save} className="space-y-4">
    {(onClose || savedDraft || dirty || actions) && <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap gap-2">
        {onClose && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onClose}
          data-confirm-action={dirty ? 'Discard changes' : undefined}
          data-confirm-description="Unsaved changes to this purchase will be discarded.">
          {closeLabel}
        </Button>}
        {!onClose && (savedDraft || dirty) && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={newPurchase}
          data-confirm-action={dirty ? 'Start new purchase' : undefined}
          data-confirm-description="Unsaved changes to the current purchase will be discarded.">
          New purchase
        </Button>}
      </div>
      {!savedGrn && savedDraft && <p role="status" className="text-sm text-muted-foreground">
        {dirty ? 'Draft has unsaved changes' : `Draft saved · ${draftDate.format(new Date(savedDraft.updated_at))}`}
      </p>}
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>}
    <fieldset disabled={busy || readOnly} className="min-w-0 space-y-4 [&_input:disabled]:opacity-100 [&_textarea:disabled]:opacity-100">
      <Card className="overflow-hidden">
        <CardHeader className="border-b bg-muted/40 px-4 py-3"><CardTitle className="text-base">Goods received note</CardTitle></CardHeader>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className={fieldClass}>
            <Label htmlFor={`${fieldId}-supplier`}>Supplier</Label>
            <select id={`${fieldId}-supplier`} name="supplier" required className={selectClass}
              value={supplierId} disabled={hasLines || suppliers.isPending || suppliers.isError}
              aria-describedby={!readOnly && hasLines ? `${fieldId}-supplier-help` : undefined}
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
            {!readOnly && hasLines && <p id={`${fieldId}-supplier-help`} className="text-xs text-muted-foreground">
              Remove the added products to change supplier.
            </p>}
          </div>
          <div className={fieldClass}>
            <Label htmlFor={`${fieldId}-number`}>GRN number</Label>
            <Input id={`${fieldId}-number`} readOnly className="bg-muted/60 tabular-nums" value={grnNumber ?? ''}
              placeholder={!supplierId ? 'Select a supplier' : !canReserveGrn ? 'Enter a valid received date'
                : grn.isError ? 'Could not assign a number' : 'Assigning GRN number…'} />
            {!readOnly && !existingGrn && canReserveGrn && grn.isError && <Button type="button" variant="link" className="h-auto justify-self-start p-0"
              onClick={() => void grn.refetch()}>Retry GRN assignment</Button>}
          </div>
          <Label className={fieldClass}>Received date
            <Input name="received" type="date" value={receivedDate} min="0001-01-01" max={today} required
              onChange={event => changePurchase({ receivedDate: event.target.value })} />
          </Label>
          <div className={fieldClass}>
            <Label htmlFor={`${fieldId}-terms`}>Payment terms</Label>
            <select id={`${fieldId}-terms`} name="terms" className={selectClass} value={purchase.terms}
              onChange={event => changePurchase({ terms: event.target.value })}>
              {postedAmounts && !purchase.terms && <option value="">—</option>}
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
          {!postedAmounts && <><Label className={fieldClass}>Printed invoice total (include VAT)
            <Input id={`${fieldId}-printed-total`} type="number" min="0" step="0.01" inputMode="decimal" placeholder="Optional"
              value={printedTotal} onChange={event => changePurchase({ printedTotal: event.target.value })} />
          </Label>
          <div className={fieldClass}>
            <Label htmlFor={`${fieldId}-printed-vat`}>Printed VAT amount</Label>
            <output id={`${fieldId}-printed-vat`} htmlFor={`${fieldId}-printed-total`}
              className="flex min-h-10 items-center rounded-md bg-muted/60 px-3 text-sm font-medium tabular-nums">
              {printedVat === null ? '' : purchaseAmount(printedVat)}
            </output>
          </div></>}
          <dl aria-label={postedAmounts ? 'Recorded invoice amounts' : 'Calculated invoice amounts'} className="grid grid-cols-2 gap-3 rounded-md bg-muted/60 p-3 text-sm tabular-nums sm:col-span-2">
            <div><dt className="text-muted-foreground">{postedAmounts ? 'Recorded VAT' : 'Calculated VAT'}</dt><dd className="font-semibold">{purchaseMoney(totals.vat)}</dd></div>
            <div><dt className="text-muted-foreground">{postedAmounts ? 'Recorded invoice total' : 'Calculated invoice total'}</dt><dd className="font-semibold">{purchaseMoney(totals.payable)}</dd></div>
          </dl>
          {!postedAmounts && suppliers.isError && <p role="alert" className="text-sm text-destructive sm:col-span-2">
            Suppliers could not be loaded. <Button type="button" variant="link" onClick={() => void suppliers.refetch()}>Retry</Button>
          </p>}
          {!postedAmounts && suppliers.isSuccess && !suppliers.data.length && <p className="text-sm sm:col-span-2">
            <Link to="/dashboard/supplier-purchasing?tab=supplier" className="underline">Add a supplier</Link> to record a GRN.
          </p>}
        </CardContent>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 border-b bg-muted/40 px-4 py-3">
          <CardTitle className="text-base">Products received</CardTitle>
          {!readOnly && <Dialog open={finderOpen} onOpenChange={open => {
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
          </Dialog>}
        </CardHeader>
        <Table className="min-w-[64rem]">
          <TableHeader><TableRow>
            <TableHead className="w-12">Line</TableHead><TableHead className="min-w-48">Product</TableHead>
            <TableHead>Pack</TableHead>
            {lineFields.map(([key, heading]) => <TableHead key={key} className="whitespace-nowrap text-right">
              {key === 'lineTotal' ? `Total amount ${vatLabel}` : heading}
            </TableHead>)}
            <TableHead className="whitespace-nowrap text-right">Unit price {vatLabel}</TableHead>
            {!postedAmounts && <TableHead className="whitespace-nowrap text-right">Last unit cost</TableHead>}
            <TableHead className="whitespace-nowrap text-right">{postedAmounts ? 'Recorded VAT'
              : `${pricesIncludeVat ? 'Included VAT' : 'VAT'} (${defaultPurchaseVatRate}%)`}</TableHead>
            {!postedAmounts && <TableHead className="text-right">Retail</TableHead>}
            <TableHead className="whitespace-nowrap text-right">Net before VAT</TableHead>
            {!readOnly && <TableHead><span className="sr-only">Remove</span></TableHead>}
          </TableRow></TableHeader>
          <TableBody>
            {pricedLines.map((line, i) => {
              const row = totals.rows[i];
              const free = purchaseDecimal(line.free || '0', 0) ?? 0n;
              const paid = purchaseDecimal(line.quantity, 0);
              const quantity = free > 0n && paid !== null ? String(paid + free) : line.quantity;
              const lineTotal = (postedAmounts || line.discount && Number(line.discount) !== 0 ? undefined : line.lineTotal)
                ?? (purchaseDecimal(line.unitCost, 3) !== null && row.lineSubtotal >= 0n
                ? purchaseAmount(row.lineSubtotal) : '');
              const entered = { quantity, lineTotal };
              const amount = purchaseDecimal(lineTotal, 2);
              const units = purchaseDecimal(quantity, 0);
              const unitPrice = postedAmounts ? purchaseDecimal(line.unitCost, 3)
                : amount !== null && units !== null && units > 0n ? purchaseUnitPrice(amount, units) : null;
              const lineNet = postedAmounts?.lineNet[i] ?? row.net;
              const lastCost = lastCostByProduct.get(line.product.id);
              const catalogCost = catalogCostByProduct.get(line.product.id);
              const referenceCost = lastCost?.unit_cost ?? catalogCost;
              return <TableRow key={line.product.id}>
                <TableCell className="tabular-nums">{i + 1}</TableCell>
                <TableCell><div className="font-medium">{line.product.name}</div><div className="text-xs text-muted-foreground">{line.product.sku}</div></TableCell>
                <TableCell>PCS</TableCell>
                {lineFields.map(([key, label, step, max]) => <TableCell className="px-1.5" key={key}>
                  <Input type="number" min={key === 'quantity' ? '1' : '0'} max={max} step={step} value={entered[key]} required
                    className="h-9 min-w-20 text-right tabular-nums" inputMode={step === '1' ? 'numeric' : 'decimal'}
                    aria-label={`${key === 'lineTotal' ? `Total amount ${vatLabel}` : label} for ${line.product.name}`}
                    onChange={event => {
                      const value = event.target.value;
                      setPurchase(current => ({
                        ...current,
                        lines: current.lines.map(entry => {
                          if (entry.product.id !== line.product.id) return entry;
                          if (key === 'quantity' && (entry.referenceCost || needsReferenceCost(entry))) {
                            return { ...entry, quantity: value };
                          }
                          return {
                            product: entry.product, ...entered, [key]: value, free: '', unitCost: '', discount: '', vat: '', referenceCost: null,
                          };
                        }),
                      }));
                      setError('');
                    }} />
                </TableCell>)}
                <TableCell className="whitespace-nowrap text-right tabular-nums">{unitPrice === null ? '—' : purchaseAmount(unitPrice, 3)}</TableCell>
                {!postedAmounts && <TableCell className="whitespace-nowrap text-right tabular-nums">
                  {referenceCost != null ? <>
                    <div>Rs {unitCostFormat.format(referenceCost)}</div>
                    <div className="text-xs text-muted-foreground">
                      {lastCost ? (lastCost.prices_include_vat ? 'Incl. VAT' : 'Excl. VAT') : 'Catalog cost'}
                    </div>
                  </> : lastCosts.isPending || catalogCosts.isPending ? 'Loading…'
                    : lastCosts.isError || catalogCosts.isError ? 'Unavailable' : '—'}
                </TableCell>}
                <TableCell className="whitespace-nowrap text-right tabular-nums">{amount === null ? '—' : purchaseMoney(row.vat)}</TableCell>
                {!postedAmounts && <TableCell className="whitespace-nowrap text-right tabular-nums">{retail.format(line.product.price)}</TableCell>}
                <TableCell className="whitespace-nowrap text-right font-medium tabular-nums">{amount === null ? '—' : purchaseMoney(lineNet)}</TableCell>
                {!readOnly && <TableCell><Button type="button" size="icon" variant="ghost" aria-label={`Remove ${line.product.name}`}
                  onClick={() => changePurchase({ lines: lines.filter(entry => entry.product.id !== line.product.id) })}><Trash2 className="h-4 w-4" /></Button></TableCell>}
              </TableRow>;
            })}
            {!hasLines && <TableRow><TableCell colSpan={postedAmounts ? 8 : readOnly ? 10 : 11} className="py-7 text-muted-foreground">
              {readOnly ? 'No products recorded.' : supplierId ? 'Choose Find products to add items from this supplier.' : 'Select a supplier to find products.'}
            </TableCell></TableRow>}
          </TableBody>
        </Table>
        {!postedAmounts && hasLines && (lastCosts.isError || catalogCosts.isError) && (
          <p role="status" className="px-4 py-2 text-sm text-muted-foreground">
            {lastCosts.isError ? 'Purchase history could not be loaded.' : 'Catalog costs could not be loaded.'}
            <Button type="button" variant="link" onClick={() => {
              if (lastCosts.isError) void lastCosts.refetch();
              if (catalogCosts.isError) void catalogCosts.refetch();
            }}>Retry</Button>
          </p>
        )}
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
            {([[`Gross line amount (${vatLabel})`, totals.gross], ['Line discounts', totals.discounts],
              ['Subtotal before VAT', totals.net], [postedAmounts ? 'Recorded VAT' : 'Included VAT', totals.vat], ['Invoice total', totals.payable]] as const).map(([label, amount]) => (
              <div key={label} className={`flex justify-between gap-3 ${label === 'Invoice total' ? 'border-t pt-2 text-base font-semibold' : ''}`}>
                <dt>{label}</dt><dd>{purchaseMoney(amount)}</dd>
              </div>
            ))}
          </dl>
          {!postedAmounts && <div className="rounded-md border p-3 text-sm md:col-span-2" role="status">
            {!hasLines ? 'Add products to check the invoice totals.'
              : !hasPrintedTotal ? (readOnly ? 'No printed invoice total was entered.' : 'Enter the printed invoice total above to check the invoice.')
              : (
                <div className="space-y-1">
                  {totalDifference === null ? <p className="text-destructive">Enter a valid printed invoice total.</p>
                    : totalDifference !== 0n ? <p className="text-destructive">Calculated invoice total is {purchaseMoney(totalDifference > 0n ? totalDifference : -totalDifference)} {totalDifference > 0n ? 'higher' : 'lower'} than the printed total.</p>
                    : <p>{vatDifference === 0n ? 'Invoice total and VAT match.' : 'Invoice total matches.'}</p>}
                  {vatDifference !== 0n && <p className="text-destructive">
                    VAT from the product lines is {purchaseMoney(vatDifference > 0n ? vatDifference : -vatDifference)} {vatDifference > 0n ? 'higher' : 'lower'} than VAT based on the printed total.
                  </p>}
                  {invoiceMismatch && !readOnly && !savedGrn && <p className="text-muted-foreground">
                    You can save this as a draft while you correct the amounts.
                  </p>}
                </div>
              )}
          </div>}
        </CardContent>
      </Card>
      {error && <p role="alert" className="rounded-md border border-destructive/30 p-3 text-sm text-destructive">{error}</p>}
      {!readOnly && <div className="flex flex-wrap justify-end gap-2">
        {!savedGrn && <Button type="button" variant="outline" disabled={!dirty || !user || busy} onClick={() => void saveDraft()}
          data-confirm-action="Save purchase draft"
          data-confirm-description="Save your entries to continue later. Stock and invoice balances will stay as they are.">
          <Save className="h-4 w-4" />{saving === 'draft' ? 'Saving draft…' : 'Save as draft'}
        </Button>}
        <Button type="submit" disabled={!hasLines || busy || !canReserveGrn || !grnNumber || invoiceMismatch || Boolean(savedGrn && !dirty)}>
          <Save className="h-4 w-4" />{saving === 'invoice' ? 'Saving…' : savedGrn ? 'Save changes' : 'Save invoice'}
        </Button>
      </div>}
    </fieldset>
  </form>;
}
