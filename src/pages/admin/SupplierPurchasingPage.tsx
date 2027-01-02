import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { SupplierInvoiceItemsEditor, type InvoiceItemsUpdate } from '@/components/manager/SupplierInvoiceItemsEditor';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { usePagination } from '@/hooks/usePagination';
import { purchasingToday as colomboToday, readAllPurchasingRows as readAll } from '@/lib/purchasing';

interface Supplier { id: string; name: string }
interface SupplierDetails extends Supplier { code: string | null; phone: string | null; email: string | null }
interface Product { id: string; name: string; sku: string }
interface Payment { payment_date: string; method: string; amount: number; reference: string | null }
interface Invoice {
  id: string;
  book_number: string;
  invoice_number: string;
  invoice_date: string;
  received_date: string;
  due_date: string | null;
  subtotal: number;
  vat_total: number;
  total_amount: number;
  payment_terms: 'credit' | 'cash' | null;
  remarks: string | null;
  comments: string | null;
  invoice_discount: number;
  other_cost: number;
  prices_include_vat: boolean;
  suppliers: Supplier | null;
  supplier_purchase_orders: { id: string; order_number: number } | null;
  purchase_receipts: { revision: number } | null;
  supplier_invoice_lines: Array<{ product_id: string; products: Product | null; quantity: number; free_quantity: number;
    unit_cost: number; discount_percent: number; net_amount: number | null; vat_amount: number; gross_amount: number | null }>;
  supplier_invoice_payments: Payment[];
}

type InvoiceDetails = Pick<Invoice, 'invoice_number' | 'invoice_date' | 'due_date' | 'payment_terms' | 'remarks' | 'comments'>;

function invoiceDetails(invoice: Invoice): InvoiceDetails {
  const { invoice_number, invoice_date, due_date, payment_terms, remarks, comments } = invoice;
  return { invoice_number, invoice_date, due_date, payment_terms, remarks, comments };
}

const selectClass = 'flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm';
const money = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const unitCost = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
const amt = (value: number) => `Rs ${money.format(value)}`;
const quantity = new Intl.NumberFormat('en-LK');
const invoiceFieldClass = 'grid min-w-0 content-start gap-1.5 text-sm';
const paidFor = (invoice: Invoice) => Math.round(invoice.supplier_invoice_payments.reduce((sum, payment) => sum + Number(payment.amount) * 100, 0)) / 100;
const balanceFor = (invoice: Invoice) => Math.round((Number(invoice.total_amount) - paidFor(invoice)) * 100) / 100;
const statusFor = (invoice: Invoice) => balanceFor(invoice) <= 0 ? 'Paid' : paidFor(invoice) > 0 ? 'Part paid' : 'Unpaid';
const value = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
const message = (error: unknown) => (error as { message?: string })?.message || 'Please try again.';

function monthEnd(month: string) {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
}

function csvValue(input: string | number) {
  const plain = String(input);
  const safe = typeof input === 'string' && /^\s*[=+@-]/.test(plain) ? `'${plain}` : plain;
  return `"${safe.replace(/"/g, '""')}"`;
}

function SupplierFields({ supplier }: { supplier?: SupplierDetails }) {
  return <>
    <Label>Name<Input name="name" required defaultValue={supplier?.name} /></Label>
    <Label>Supplier code<Input name="code" maxLength={40} defaultValue={supplier?.code ?? ''} /></Label>
    <Label>Phone<Input name="phone" type="tel" defaultValue={supplier?.phone ?? ''} /></Label>
    <Label>Email<Input name="email" type="email" defaultValue={supplier?.email ?? ''} /></Label>
  </>;
}

function InvoiceLines({ invoice, onEdit, busy }: { invoice: Invoice; onEdit?: () => void; busy: boolean }) {
  const columns = ['Quantity', invoice.prices_include_vat ? 'Unit price incl. VAT' : 'Unit cost excl. VAT', 'Net amount', 'VAT'];
  const totals = [
    ...(invoice.invoice_discount > 0 ? [['Invoice discount', invoice.invoice_discount] as const] : []),
    ...(invoice.other_cost > 0 ? [['Other costs', invoice.other_cost] as const] : []),
    ['Pre-VAT', invoice.subtotal] as const,
    ['VAT', invoice.vat_total] as const,
  ];

  return <section className="space-y-2.5" aria-labelledby={`invoice-lines-${invoice.id}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id={`invoice-lines-${invoice.id}`} className="text-base font-semibold">Invoice items</h3>
      {onEdit && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onEdit}>Edit items</Button>}
    </div>
    <div className="overflow-hidden rounded-xl border bg-card">
      <Table role="table" aria-labelledby={`invoice-lines-${invoice.id}`} className="block sm:table">
        <TableHeader role="rowgroup" className="sr-only bg-muted/50 sm:not-sr-only sm:table-header-group">
          <TableRow role="row" className="hover:bg-transparent">
            <TableHead role="columnheader" scope="col" className="h-auto px-4 py-2.5">Product</TableHead>
            {columns.map(label => (
              <TableHead key={label} role="columnheader" scope="col" className="h-auto whitespace-nowrap px-3 py-2.5 text-right last:pr-4">
                {label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody role="rowgroup" className="block sm:table-row-group">
          {invoice.supplier_invoice_lines.map(line => {
            const values = [
              { value: quantity.format(line.quantity), detail: line.free_quantity > 0 ? `+${quantity.format(line.free_quantity)} free` : null },
              { value: `Rs ${unitCost.format(Number(line.unit_cost))}`, detail: line.discount_percent > 0 ? `${line.discount_percent}% discount` : null },
              { value: line.net_amount === null ? '—' : amt(Number(line.net_amount)) },
              { value: amt(Number(line.vat_amount)) },
            ];
            return <TableRow key={line.product_id} role="row"
              className="grid grid-cols-2 gap-x-4 gap-y-2 px-4 py-3 hover:bg-transparent sm:table-row sm:p-0">
              <th role="rowheader" scope="row" className="col-span-2 text-left align-top text-sm font-medium sm:px-4 sm:py-3">
                {line.products?.name ?? 'Product'}
              </th>
              {values.map(({ value, detail }, index) => (
                <TableCell key={columns[index]} role="cell" className="p-0 align-top tabular-nums sm:px-3 sm:py-3 sm:text-right sm:last:pr-4">
                  <span aria-hidden="true" className="block text-xs text-muted-foreground sm:hidden">{columns[index]}</span>
                  <span className="whitespace-nowrap">{value}</span>
                  {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
                </TableCell>
              ))}
            </TableRow>;
          })}
        </TableBody>
      </Table>
      <dl className="grid gap-1.5 border-t bg-muted/30 px-4 py-3 text-sm sm:ml-auto sm:w-full sm:grid-cols-2 sm:gap-x-6">
        {totals.map(([label, amount]) => (
          <div key={label} className="flex items-baseline justify-between gap-3">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="whitespace-nowrap font-semibold tabular-nums">{amt(Number(amount))}</dd>
          </div>
        ))}
      </dl>
    </div>
  </section>;
}

export default function SupplierPurchasingPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { profile } = useAuth();
  const canRecordPayment = profile?.role === 'admin' || profile?.role === 'super_admin';
  const canEditInvoice = profile?.role === 'manager' || canRecordPayment;
  const [params] = useSearchParams();
  const [tab, setTab] = useState(params.get('tab') === 'supplier' ? 'supplier' : 'register');
  const [editingSupplierId, setEditingSupplierId] = useState<string | null>(null);
  const [editingInvoiceId, setEditingInvoiceId] = useState<string | null>(null);
  const [editingItemsId, setEditingItemsId] = useState<string | null>(null);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [month, setMonth] = useState(() => {
    const requested = params.get('month');
    return requested && /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) ? requested : colomboToday().slice(0, 7);
  });
  const [reload, setReload] = useState(0);
  const [reportLoading, setReportLoading] = useState(true);
  const [reportError, setReportError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const attempts = useRef<Record<string, { fingerprint: string; id: string }>>({});
  const { pageSize } = useDashboardPageSize(12, 475, 70, 125);
  const invoicesPage = usePagination({ data: invoices, itemsPerPage: pageSize });
  const suppliers = useQuery({
    queryKey: ['supplier-directory'],
    enabled: tab === 'supplier',
    queryFn: () => readAll<SupplierDetails>((from, to) => supabase.from('suppliers')
      .select('id,name,code,phone,email').order('name').order('id').range(from, to)),
  });
  const suppliersPage = usePagination({ data: suppliers.data ?? [], itemsPerPage: pageSize });

  const monthlyAmounts = invoices.reduce((sum, invoice) => ({
    subtotal: sum.subtotal + Number(invoice.subtotal), vat: sum.vat + Number(invoice.vat_total),
    total: sum.total + Number(invoice.total_amount), paid: sum.paid + paidFor(invoice), balance: sum.balance + balanceFor(invoice),
  }), { subtotal: 0, vat: 0, total: 0, paid: 0, balance: 0 });

  useEffect(() => {
    if (!month) return;
    let mounted = true;
    setReportLoading(true);
    setReportError('');
    void readAll<Invoice>((from, to) => supabase.from('supplier_invoices')
      .select('id,book_number,invoice_number,invoice_date,received_date,due_date,subtotal,vat_total,total_amount,payment_terms,remarks,comments,invoice_discount,other_cost,prices_include_vat,suppliers(id,name),supplier_purchase_orders(id,order_number),purchase_receipts(revision),supplier_invoice_lines(product_id,quantity,free_quantity,unit_cost,discount_percent,net_amount,vat_amount,gross_amount,products(id,name,sku)),supplier_invoice_payments(payment_date,method,amount,reference)')
      .gte('invoice_date', `${month}-01`).lt('invoice_date', monthEnd(month))
      .order('invoice_date').order('id').order('line_position', { referencedTable: 'supplier_invoice_lines', nullsFirst: false })
      .range(from, to).overrideTypes<Invoice[], { merge: false }>())
      .then(rows => { if (mounted) setInvoices(rows); })
      .catch(error => { if (mounted) setReportError(message(error)); })
      .finally(() => { if (mounted) setReportLoading(false); });
    return () => { mounted = false; };
  }, [month, reload]);

  const run = async (title: string, execute: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await execute();
      setReload(number => number + 1);
      toast({ title });
    } catch (error) {
      toast({ title: 'Unable to save', description: message(error), variant: 'destructive' });
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const idFor = (action: string, payload: Record<string, unknown>) => {
    const fingerprint = JSON.stringify(payload);
    if (attempts.current[action]?.fingerprint !== fingerprint) attempts.current[action] = { id: crypto.randomUUID(), fingerprint };
    return attempts.current[action].id;
  };

  const saveSupplier = (event: FormEvent<HTMLFormElement>, supplier?: SupplierDetails) => {
    event.preventDefault();
    const element = event.currentTarget;
    const data = new FormData(element);
    const details = {
      name: value(data, 'name'), code: value(data, 'code') || null,
      phone: value(data, 'phone') || null, email: value(data, 'email') || null,
    };
    void run(supplier ? 'Supplier updated' : 'Supplier added', async () => {
      if (!details.name) throw new Error('Enter the supplier name.');
      const request = supplier
        ? supabase.from('suppliers').update(details).eq('id', supplier.id)
        : supabase.from('suppliers').insert(details);
      const { data: savedSupplier, error } = await request.select('id').maybeSingle();
      if (error?.code === '23505') throw new Error(error.message.includes('suppliers_code_key')
        ? 'A supplier with that code already exists.' : 'A supplier with that name already exists.');
      if (error) throw error;
      if (!savedSupplier) throw new Error('The supplier could not be saved. Check your access and try again.');
      if (supplier) setEditingSupplierId(null);
      else element.reset();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['supplier-directory'] }),
        queryClient.invalidateQueries({ queryKey: ['grn-suppliers'] }),
      ]);
    });
  };

  const recordPayment = (event: FormEvent<HTMLFormElement>, invoice: Invoice) => {
    event.preventDefault();
    if (!canRecordPayment) return;
    const element = event.currentTarget;
    const data = new FormData(element);
    const payload = { p_invoice_id: invoice.id, p_payment_date: value(data, 'date'), p_method: value(data, 'method'),
      p_amount: Number(value(data, 'amount')), p_reference: value(data, 'reference') || null };
    void run('Invoice payment recorded', async () => {
      const key = `payment-${invoice.id}`;
      const { error } = await supabase.rpc('record_supplier_invoice_payment', { p_id: idFor(key, payload), ...payload });
      if (error) throw error;
      delete attempts.current[key];
      element.reset();
    });
  };

  const saveInvoiceDetails = (event: FormEvent<HTMLFormElement>, invoice: Invoice) => {
    event.preventDefault();
    if (!canEditInvoice || !invoice.supplier_purchase_orders) return;
    const data = new FormData(event.currentTarget);
    const paymentTerms = value(data, 'payment_terms');
    const details: InvoiceDetails = {
      invoice_number: value(data, 'invoice_number'),
      invoice_date: value(data, 'invoice_date'),
      due_date: value(data, 'due_date') || null,
      payment_terms: paymentTerms === 'cash' || paymentTerms === 'credit' ? paymentTerms : null,
      remarks: value(data, 'remarks') || null,
      comments: value(data, 'comments') || null,
    };
    void run('Invoice updated', async () => {
      if (!details.invoice_number) throw new Error('Enter the supplier invoice number.');
      if (details.due_date && details.due_date < details.invoice_date) throw new Error('The due date cannot precede the invoice date.');
      const { error } = await supabase.rpc('update_supplier_invoice_details', {
        p_invoice_id: invoice.id, p_expected: invoiceDetails(invoice), p_details: details,
      });
      if (error) throw error;
      setEditingInvoiceId(null);
      setMonth(details.invoice_date.slice(0, 7));
    });
  };

  const saveInvoiceItems = (invoice: Invoice, update: InvoiceItemsUpdate) => {
    if (!canEditInvoice || !invoice.supplier_purchase_orders || !invoice.purchase_receipts) return;
    const payload = {
      p_invoice_id: invoice.id, p_expected_revision: invoice.purchase_receipts.revision, ...update,
    };
    void run('Invoice items updated', async () => {
      const key = `items-${invoice.id}`;
      const { error } = await supabase.rpc('update_supplier_invoice_items', { ...payload, p_request_id: idFor(key, payload) });
      if (error) throw error;
      delete attempts.current[key];
      setEditingItemsId(null);
    });
  };

  const exportRegister = () => {
    const rows = [['Date', 'Supplier', 'Book number', 'Invoice number', 'Order', 'Pre-VAT', 'VAT', 'Total', 'Paid', 'Balance', 'Status'],
      ...invoices.map(row => [row.invoice_date, row.suppliers?.name ?? '', row.book_number, row.invoice_number,
        row.supplier_purchase_orders?.order_number ?? '', Number(row.subtotal), Number(row.vat_total), Number(row.total_amount), paidFor(row), balanceFor(row), statusFor(row)]),
      [month, 'Monthly totals', '', '', '', monthlyAmounts.subtotal.toFixed(2), monthlyAmounts.vat.toFixed(2), monthlyAmounts.total.toFixed(2), monthlyAmounts.paid.toFixed(2), monthlyAmounts.balance.toFixed(2), '']];
    const url = URL.createObjectURL(new Blob(['\uFEFF', rows.map(row => row.map(csvValue).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `supplier-invoice-register-${month}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return <div className="space-y-3 px-2 sm:px-6 lg:px-8">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">Supplier Invoices</h1>
      <Button asChild variant="outline"><Link to="/dashboard/purchases">Add Purchase</Link></Button>
    </div>
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList className="h-auto flex-wrap justify-start">
        <TabsTrigger value="register">Invoice register</TabsTrigger>
        <TabsTrigger value="supplier">Add supplier</TabsTrigger>
      </TabsList>

      <TabsContent value="supplier" className="space-y-4">
        <Card><CardHeader><CardTitle>Add Supplier</CardTitle></CardHeader><CardContent>
          <form className="grid items-end gap-3 lg:grid-cols-4" data-confirm-action="Add supplier" onSubmit={event => saveSupplier(event)}>
            <SupplierFields />
            <Button disabled={busy} type="submit">Add Supplier</Button>
          </form>
        </CardContent></Card>
        <Card>
          <CardHeader><CardTitle>Existing Suppliers</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {suppliers.isPending ? <p role="status">Loading suppliers…</p>
              : suppliers.isError ? <p role="alert" className="text-sm text-destructive">
                Suppliers could not be loaded. <Button type="button" variant="link" onClick={() => void suppliers.refetch()}>Retry</Button>
              </p> : !suppliersPage.totalItems ? <p className="text-sm text-muted-foreground">No suppliers added yet.</p> : <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead><TableHead>Phone</TableHead><TableHead>Email</TableHead>
                      <TableHead className="text-right"><span className="sr-only">Actions</span></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {suppliersPage.currentData.map(supplier => <TableRow key={supplier.id}>
                      <TableCell className="font-medium">{supplier.name}</TableCell>
                      <TableCell>{supplier.phone ?? '—'}</TableCell>
                      <TableCell className="break-all">{supplier.email ?? '—'}</TableCell>
                      <TableCell className="text-right">
                        <Dialog open={editingSupplierId === supplier.id} onOpenChange={open => {
                          if (!busy) setEditingSupplierId(open ? supplier.id : null);
                        }}>
                          <DialogTrigger asChild>
                            <Button type="button" variant="outline" size="sm" disabled={busy} aria-label={`Edit ${supplier.name}`}>Edit</Button>
                          </DialogTrigger>
                          <DialogContent>
                            <DialogHeader>
                              <DialogTitle>Edit supplier</DialogTitle>
                              <DialogDescription>{supplier.name}</DialogDescription>
                            </DialogHeader>
                            <form data-confirm-action="Update supplier" onSubmit={event => saveSupplier(event, supplier)}>
                              <fieldset disabled={busy} className="min-w-0 space-y-3">
                                <SupplierFields supplier={supplier} />
                                <div className="flex justify-end gap-2">
                                  <Button type="button" variant="outline" onClick={() => setEditingSupplierId(null)}>Cancel</Button>
                                  <Button type="submit">{busy ? 'Saving…' : 'Save changes'}</Button>
                                </div>
                              </fieldset>
                            </form>
                          </DialogContent>
                        </Dialog>
                      </TableCell>
                    </TableRow>)}
                  </TableBody>
                </Table>
                <DashboardPagination page={suppliersPage} />
              </>}
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="register">
        <Card><CardHeader><CardTitle>Monthly Invoice Register</CardTitle></CardHeader><CardContent className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <Label>Invoice month<Input type="month" value={month} onChange={event => { if (event.target.value) setMonth(event.target.value); }} /></Label>
            <Button variant="outline" disabled={reportLoading || Boolean(reportError) || !invoices.length} onClick={exportRegister}>Export CSV</Button>
          </div>
          {reportLoading ? <p role="status">Loading invoices…</p> : reportError ? <p role="alert">{reportError}</p> : <>
            <div className="grid grid-cols-3 gap-2 rounded-md bg-muted p-2 text-sm">
              <p>Pre-VAT <strong className="block">{amt(monthlyAmounts.subtotal)}</strong></p>
              <p>VAT <strong className="block">{amt(monthlyAmounts.vat)}</strong></p>
              <p>Total <strong className="block">{amt(monthlyAmounts.total)}</strong></p>
            </div>
            {!invoices.length && <p className="text-muted-foreground">No invoices for this month.</p>}
            {invoicesPage.currentData.map((invoice) => {
              const status = statusFor(invoice);
              const balance = balanceFor(invoice);
              const canEditPublishedOrderInvoice = canEditInvoice && Boolean(invoice.supplier_purchase_orders);
              const isEditing = canEditPublishedOrderInvoice && editingInvoiceId === invoice.id;
              const isEditingItems = canEditPublishedOrderInvoice && editingItemsId === invoice.id;
              const metadata = [
                { label: invoice.supplier_purchase_orders ? 'Book / purchase order' : 'Goods received note',
                  value: invoice.supplier_purchase_orders
                    ? `${invoice.book_number} · PO ${invoice.supplier_purchase_orders.order_number}`
                    : invoice.book_number },
                { label: 'Received', value: invoice.received_date },
                ...(!isEditing && invoice.payment_terms
                  ? [{ label: 'Payment terms', value: invoice.payment_terms === 'credit' ? 'Credit' : 'Cash' }] : []),
                ...(!isEditing && invoice.due_date ? [{ label: 'Due date', value: invoice.due_date }] : []),
              ];
              const statusColor = status === 'Paid'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : status === 'Part paid'
                  ? 'border-sky-200 bg-sky-50 text-sky-800'
                  : 'border-amber-200 bg-amber-50 text-amber-900';

              return (
                <Dialog key={invoice.id} onOpenChange={open => {
                  if (!open) {
                    setEditingInvoiceId(current => current === invoice.id ? null : current);
                    setEditingItemsId(current => current === invoice.id ? null : current);
                  }
                }}>
                  <DialogTrigger asChild>
                    <Button type="button" variant="outline" className="h-auto min-h-10 w-full justify-between gap-2 whitespace-normal py-2 text-left">
                      <span className="min-w-0">{invoice.suppliers?.name} · {invoice.invoice_number} · {invoice.invoice_date} · {amt(Number(invoice.total_amount))}</span>
                      <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusColor}`}>{status}</span>
                    </Button>
                  </DialogTrigger>
                  <DialogContent className="flex max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-[58rem] flex-col gap-0 overflow-hidden rounded-2xl p-0">
                    <DialogHeader className="shrink-0 border-b bg-muted/35 px-4 py-5 pr-12 text-left sm:px-6 sm:pr-12">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        <DialogTitle className="min-w-0 break-words text-xl sm:text-2xl">Invoice {invoice.invoice_number}</DialogTitle>
                        <Badge variant="outline" className={statusColor}>{status}</Badge>
                      </div>
                      <DialogDescription>{invoice.suppliers?.name} · Issued {invoice.invoice_date}</DialogDescription>
                    </DialogHeader>

                    <div className="min-h-0 space-y-5 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5">
                      <dl className="grid gap-2 sm:grid-cols-3 sm:gap-3">
                        <div className="flex min-w-0 items-baseline justify-between gap-2 rounded-xl border bg-card px-3 py-2.5 sm:block sm:px-4 sm:py-3">
                          <dt className="text-xs font-medium text-muted-foreground">Invoice total</dt>
                          <dd className="break-words text-right font-bold tabular-nums sm:mt-1 sm:text-left sm:text-lg">{amt(Number(invoice.total_amount))}</dd>
                        </div>
                        <div className="flex min-w-0 items-baseline justify-between gap-2 rounded-xl border bg-card px-3 py-2.5 sm:block sm:px-4 sm:py-3">
                          <dt className="text-xs font-medium text-muted-foreground">Paid</dt>
                          <dd className="break-words text-right font-bold tabular-nums sm:mt-1 sm:text-left sm:text-lg">{amt(paidFor(invoice))}</dd>
                        </div>
                        <div className={`flex min-w-0 items-baseline justify-between gap-2 rounded-xl border px-3 py-2.5 sm:block sm:px-4 sm:py-3 ${statusColor}`}>
                          <dt className="text-xs font-medium">Balance due</dt>
                          <dd className="break-words text-right font-bold tabular-nums sm:mt-1 sm:text-left sm:text-lg">{amt(balance)}</dd>
                        </div>
                      </dl>

                      {canRecordPayment && balance > 0 && (
                        <section className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 sm:p-4" aria-label="Record payment">
                          <h3 className="mb-3 font-semibold text-emerald-950">Record payment</h3>
                          <form data-confirm-action="Record supplier payment" data-confirm-description="This payment will reduce the outstanding invoice balance." onSubmit={(event) => recordPayment(event, invoice)} className="grid grid-cols-2 items-end gap-3">
                            <Label className="min-w-0 space-y-1">
                              <span>Amount</span>
                              <Input name="amount" className="bg-white" type="number" inputMode="decimal" step="0.01" min="0.01" max={balance} required />
                            </Label>
                            <Label className="min-w-0 space-y-1">
                              <span>Method</span>
                              <select name="method" className={`${selectClass} bg-white`}>
                                <option value="cash">Cash</option>
                                <option value="bank_transfer">Bank transfer</option>
                                <option value="card">Card</option>
                                <option value="cheque">Cheque</option>
                                <option value="other">Other</option>
                              </select>
                            </Label>
                            <Label className="min-w-0 space-y-1">
                              <span>Payment date</span>
                              <Input name="date" className="bg-white" type="date" defaultValue={colomboToday()} min={invoice.invoice_date} required />
                            </Label>
                            <Label className="min-w-0 space-y-1">
                              <span>Reference <span className="text-muted-foreground">(optional)</span></span>
                              <Input name="reference" className="bg-white" />
                            </Label>
                            <Button type="submit" className="col-span-2 justify-self-stretch sm:justify-self-end" disabled={busy}>
                              {busy ? 'Saving…' : 'Record Payment'}
                            </Button>
                          </form>
                        </section>
                      )}

                      <section className="space-y-2.5" aria-label="Invoice details">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-base font-semibold">Invoice details</h3>
                          {canEditPublishedOrderInvoice && !isEditing && !isEditingItems && (
                            <Button type="button" size="sm" variant="outline" disabled={busy}
                              onClick={() => setEditingInvoiceId(invoice.id)}>Edit invoice</Button>
                          )}
                        </div>
                        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl border bg-card px-4 py-3.5 sm:grid-cols-4">
                          {metadata.map(({ label, value }) => (
                            <div key={label} className="min-w-0">
                              <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
                              <dd className="mt-1 break-words text-sm font-medium">{value}</dd>
                            </div>
                          ))}
                        </dl>
                        {isEditing && (
                          <form data-confirm-action="Update invoice details" onSubmit={event => saveInvoiceDetails(event, invoice)}>
                            <fieldset disabled={busy} className="grid min-w-0 gap-x-4 gap-y-3.5 rounded-xl border bg-card p-4 sm:grid-cols-2">
                              <Label className={invoiceFieldClass}>Supplier invoice number<Input name="invoice_number" defaultValue={invoice.invoice_number} maxLength={80} required /></Label>
                              <Label className={invoiceFieldClass}>Invoice date<Input name="invoice_date" type="date" defaultValue={invoice.invoice_date} max={colomboToday()} required /></Label>
                              <Label className={invoiceFieldClass}>Due date<Input name="due_date" type="date" defaultValue={invoice.due_date ?? ''} /></Label>
                              <Label className={invoiceFieldClass}>Payment terms
                                <select name="payment_terms" className={selectClass} defaultValue={invoice.payment_terms ?? ''}>
                                  <option value="">Unspecified</option>
                                  <option value="credit">Credit</option>
                                  <option value="cash">Cash</option>
                                </select>
                              </Label>
                              <Label className={`${invoiceFieldClass} sm:col-span-2`}>Remarks<Input name="remarks" defaultValue={invoice.remarks ?? ''} maxLength={500} /></Label>
                              <Label className={`${invoiceFieldClass} sm:col-span-2`}>Comments<Textarea name="comments" defaultValue={invoice.comments ?? ''} maxLength={2000} rows={2} /></Label>
                              <div className="flex flex-wrap justify-end gap-2 border-t pt-3 sm:col-span-2">
                                <Button type="button" variant="outline" onClick={() => setEditingInvoiceId(null)}>Cancel</Button>
                                <Button type="submit">{busy ? 'Saving…' : 'Save changes'}</Button>
                              </div>
                            </fieldset>
                          </form>
                        )}
                        {!isEditing && (invoice.remarks || invoice.comments) && (
                          <dl className="grid gap-x-5 gap-y-3 px-1 text-sm sm:grid-cols-2">
                            {invoice.remarks && <div className="min-w-0"><dt className="font-medium">Remarks</dt>
                              <dd className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{invoice.remarks}</dd></div>}
                            {invoice.comments && <div className="min-w-0"><dt className="font-medium">Comments</dt>
                              <dd className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{invoice.comments}</dd></div>}
                          </dl>
                        )}
                      </section>

                      {isEditingItems ? <section className="space-y-2.5" aria-label="Edit invoice items">
                        <h3 className="text-base font-semibold">Edit invoice items</h3>
                        <SupplierInvoiceItemsEditor supplierId={invoice.suppliers?.id}
                          orderId={invoice.supplier_purchase_orders?.id} savedLines={invoice.supplier_invoice_lines}
                          savedDiscount={invoice.invoice_discount} savedOtherCost={invoice.other_cost}
                          savedPricesIncludeVat={invoice.prices_include_vat} busy={busy}
                          onSave={update => saveInvoiceItems(invoice, update)} onCancel={() => setEditingItemsId(null)} />
                      </section> : <InvoiceLines invoice={invoice} busy={busy}
                        onEdit={canEditPublishedOrderInvoice && !isEditing && invoice.purchase_receipts ? () => setEditingItemsId(invoice.id) : undefined} />}

                      {invoice.supplier_invoice_payments.length > 0 && (
                        <section className="space-y-2" aria-label="Payment history">
                          <h3 className="font-semibold text-slate-900">Payment history</h3>
                          <ul className="divide-y rounded-xl border border-slate-200 px-3 text-sm">
                            {invoice.supplier_invoice_payments.map((payment, index) => (
                              <li className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2" key={index}>
                                <span className="text-slate-600">
                                  {payment.payment_date} · <span className="capitalize">{payment.method.replace(/_/g, ' ')}</span>
                                  {payment.reference && ` · ${payment.reference}`}
                                </span>
                                <strong className="tabular-nums">{amt(Number(payment.amount))}</strong>
                              </li>
                            ))}
                          </ul>
                        </section>
                      )}
                    </div>
                  </DialogContent>
                </Dialog>
              );
            })}
            <DashboardPagination page={invoicesPage} />
          </>}
        </CardContent></Card>
      </TabsContent>
    </Tabs>
  </div>;
}
