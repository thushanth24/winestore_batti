import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';

interface Supplier { id: string; name: string }
interface Product { id: string; name: string; sku: string }
interface OrderLine { product_id: string; quantity: number; received_quantity: number; unit_cost: number; products: Product | null }
interface Order { id: string; order_number: number; order_date: string; suppliers: Supplier | null; supplier_purchase_order_lines: OrderLine[] }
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
  suppliers: Supplier | null;
  supplier_purchase_orders: { order_number: number } | null;
  supplier_invoice_lines: Array<{ product_id: string; products: Product | null; quantity: number; unit_cost: number; vat_amount: number }>;
  supplier_invoice_payments: Payment[];
}

const selectClass = 'flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm';
const money = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amt = (value: number) => `Rs ${money.format(value)}`;
const colomboToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const paidFor = (invoice: Invoice) => Math.round(invoice.supplier_invoice_payments.reduce((sum, payment) => sum + Number(payment.amount) * 100, 0)) / 100;
const balanceFor = (invoice: Invoice) => Math.round((Number(invoice.total_amount) - paidFor(invoice)) * 100) / 100;
const statusFor = (invoice: Invoice) => balanceFor(invoice) <= 0 ? 'Paid' : paidFor(invoice) > 0 ? 'Part paid' : 'Unpaid';
const value = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
const message = (error: unknown) => (error as { message?: string })?.message || 'Please try again.';

async function readAll<T>(fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  const rows: T[] = [];
  for (let from = 0; ; from += 200) {
    const { data, error } = await fetchPage(from, from + 199);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < 200) return rows;
  }
}

function monthEnd(month: string) {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
}

function csvValue(input: string | number) {
  const plain = String(input);
  const safe = typeof input === 'string' && /^\s*[=+@-]/.test(plain) ? `'${plain}` : plain;
  return `"${safe.replace(/"/g, '""')}"`;
}

export default function SupplierPurchasingPage() {
  const { toast } = useToast();
  const [tab, setTab] = useState('orders');
  const [supplierId, setSupplierId] = useState('');
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [orderId, setOrderId] = useState('');
  const [productQuery, setProductQuery] = useState('');
  const [lines, setLines] = useState<Array<{ productId: string; quantity: string; cost: string }>>([]);
  const [month, setMonth] = useState(() => colomboToday().slice(0, 7));
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [reportLoading, setReportLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reportError, setReportError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const attempts = useRef<Record<string, { fingerprint: string; id: string }>>({});
  const selectedOrder = orders.find(order => order.id === orderId);
  const outstandingLines = selectedOrder?.supplier_purchase_order_lines.filter(line => line.quantity > line.received_quantity) ?? [];
  const monthlyAmounts = invoices.reduce((sum, invoice) => ({
    subtotal: sum.subtotal + Number(invoice.subtotal), vat: sum.vat + Number(invoice.vat_total),
    total: sum.total + Number(invoice.total_amount), paid: sum.paid + paidFor(invoice), balance: sum.balance + balanceFor(invoice),
  }), { subtotal: 0, vat: 0, total: 0, paid: 0, balance: 0 });

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    setLoadError('');
    void Promise.all([
      readAll<Supplier>((from, to) => supabase.from('suppliers').select('id,name').order('name').order('id').range(from, to)),
      readAll<Product>((from, to) => supabase.from('products').select('id,name,sku').order('id').range(from, to)),
      readAll<Order>((from, to) => supabase.from('supplier_purchase_orders')
        .select('id,order_number,order_date,suppliers(id,name),supplier_purchase_order_lines(product_id,quantity,received_quantity,unit_cost,products(id,name,sku))')
        .order('order_number', { ascending: false }).range(from, to).overrideTypes<Order[], { merge: false }>()),
    ]).then(([nextSuppliers, nextProducts, nextOrders]) => {
      if (!mounted) return;
      setSuppliers(nextSuppliers);
      setProducts(nextProducts);
      setOrders(nextOrders);
    }).catch(error => { if (mounted) setLoadError(message(error)); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [reload]);

  useEffect(() => {
    if (!month) return;
    let mounted = true;
    setReportLoading(true);
    setReportError('');
    void readAll<Invoice>((from, to) => supabase.from('supplier_invoices')
      .select('id,book_number,invoice_number,invoice_date,received_date,due_date,subtotal,vat_total,total_amount,suppliers(id,name),supplier_purchase_orders(order_number),supplier_invoice_lines(product_id,quantity,unit_cost,vat_amount,products(id,name,sku)),supplier_invoice_payments(payment_date,method,amount,reference)')
      .gte('invoice_date', `${month}-01`).lt('invoice_date', monthEnd(month))
      .order('invoice_date').order('id').range(from, to).overrideTypes<Invoice[], { merge: false }>())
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

  const createSupplier = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const element = event.currentTarget;
    const data = new FormData(element);
    void run('Supplier added', async () => {
      const { data: supplier, error } = await supabase.from('suppliers').insert({
        name: value(data, 'name'), phone: value(data, 'phone') || null, email: value(data, 'email') || null,
      }).select('id').single();
      if (error) throw error;
      element.reset();
      setSupplierId(supplier.id);
    });
  };

  const createOrder = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const payload = { p_supplier_id: supplierId, p_order_date: value(data, 'date'),
      p_items: lines.map(line => ({ product_id: line.productId, quantity: Number(line.quantity), unit_cost: Number(line.cost) })) };
    void run('Purchase order created', async () => {
      const id = idFor('order', payload);
      const { error } = await supabase.rpc('create_supplier_purchase_order', { p_id: id, ...payload });
      if (error) throw error;
      delete attempts.current.order;
      setLines([]);
      setOrderId(id);
      setTab('receive');
    });
  };

  const receiveOrder = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const payload = {
      p_order_id: orderId, p_book_number: value(data, 'book'), p_invoice_number: value(data, 'invoice'),
      p_invoice_date: value(data, 'invoiceDate'), p_received_date: value(data, 'receivedDate'), p_due_date: value(data, 'due') || null,
      p_items: outstandingLines.map(line => ({ product_id: line.product_id, quantity: Number(value(data, `qty-${line.product_id}`)),
        unit_cost: Number(value(data, `cost-${line.product_id}`)), vat_amount: Number(value(data, `vat-${line.product_id}`)) })).filter(line => line.quantity > 0),
    };
    void run('Invoice saved and stock received', async () => {
      const { error } = await supabase.rpc('receive_supplier_invoice', { p_id: idFor('receive', payload), ...payload });
      if (error) throw error;
      delete attempts.current.receive;
      setMonth(payload.p_invoice_date.slice(0, 7));
      setOrderId('');
      setTab('register');
    });
  };

  const recordPayment = (event: FormEvent<HTMLFormElement>, invoice: Invoice) => {
    event.preventDefault();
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

  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">Supplier Purchasing</h1>
      <Button asChild variant="outline"><Link to="/dashboard/purchases">Quick Stock Receipt</Link></Button>
    </div>
    {loadError && <p role="alert" className="text-destructive">Purchasing records could not be loaded. {loadError} <Button variant="link" onClick={() => setReload(number => number + 1)}>Retry</Button></p>}
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList className="h-auto flex-wrap"><TabsTrigger value="orders">Purchase Orders</TabsTrigger><TabsTrigger value="receive">Receive & Invoice</TabsTrigger><TabsTrigger value="register">Invoice Register</TabsTrigger></TabsList>

      <TabsContent value="orders" className="space-y-4">
        <Card><CardHeader><CardTitle>Add Supplier</CardTitle></CardHeader><CardContent>
          <form className="grid items-end gap-3 lg:grid-cols-4" onSubmit={createSupplier}>
            <Label>Name<Input name="name" required /></Label>
            <Label>Phone<Input name="phone" type="tel" /></Label>
            <Label>Email<Input name="email" type="email" /></Label>
            <Button disabled={busy} type="submit">Add Supplier</Button>
          </form>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>New Purchase Order</CardTitle></CardHeader><CardContent>
          <form className="space-y-4" onSubmit={createOrder}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Label>Supplier<select className={selectClass} value={supplierId} onChange={event => setSupplierId(event.target.value)} required>
                <option value="">Select supplier</option>{suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
              </select></Label>
              <Label>Order date<Input name="date" type="date" defaultValue={colomboToday()} required /></Label>
            </div>
            <Label>Find a product<Input value={productQuery} onChange={event => setProductQuery(event.target.value)} placeholder="Search by name or SKU" /></Label>
            {productQuery.trim() && <div className="flex flex-wrap gap-2">
              {products.filter(product => `${product.name} ${product.sku}`.toLowerCase().includes(productQuery.trim().toLowerCase()) && !lines.some(line => line.productId === product.id))
                .slice(0, 8).map(product => <Button key={product.id} type="button" variant="outline" onClick={() => { setLines(previous => [...previous, { productId: product.id, quantity: '1', cost: '' }]); setProductQuery(''); }}>{product.name} · {product.sku}</Button>)}
            </div>}
            {lines.map(line => <div key={line.productId} className="grid items-end gap-3 rounded-md border p-3 sm:grid-cols-[2fr_1fr_1fr_auto]">
              <p>{products.find(product => product.id === line.productId)?.name}</p>
              <Label>Quantity<Input type="number" required min="1" step="1" value={line.quantity} onChange={event => setLines(previous => previous.map(row => row.productId === line.productId ? { ...row, quantity: event.target.value } : row))} /></Label>
              <Label>Unit cost before VAT<Input type="number" required min="0" step="0.01" value={line.cost} onChange={event => setLines(previous => previous.map(row => row.productId === line.productId ? { ...row, cost: event.target.value } : row))} /></Label>
              <Button type="button" variant="outline" onClick={() => setLines(previous => previous.filter(row => row.productId !== line.productId))}>Remove</Button>
            </div>)}
            <Button type="submit" disabled={busy || loading || !lines.length}>Create Purchase Order</Button>
          </form>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>Order History</CardTitle></CardHeader><CardContent className="space-y-2">
          {loading && <p role="status">Loading purchase orders…</p>}
          {!loading && !orders.length && <p className="text-muted-foreground">No purchase orders yet.</p>}
          {orders.map(order => {
            const canReceive = order.supplier_purchase_order_lines.some(line => line.received_quantity < line.quantity);
            const partiallyReceived = canReceive && order.supplier_purchase_order_lines.some(line => line.received_quantity > 0);
            const status = partiallyReceived ? 'Part received' : canReceive ? 'Open' : 'Received';
            return <details key={order.id} className="rounded-md border p-3">
              <summary className="cursor-pointer"><strong>PO {order.order_number} · {order.suppliers?.name}</strong> · {order.order_date} · {status}</summary>
              <ul className="my-3 divide-y">{order.supplier_purchase_order_lines.map(line => <li key={line.product_id} className="py-2">
                {line.products?.name ?? 'Product'} · {line.received_quantity} of {line.quantity} received · Unit cost {amt(Number(line.unit_cost))}
              </li>)}</ul>
              {canReceive && <Button type="button" variant="outline" onClick={() => { setOrderId(order.id); setTab('receive'); }}>Receive Stock</Button>}
            </details>;
          })}
        </CardContent></Card>
      </TabsContent>

      <TabsContent value="receive">
        <Card><CardHeader><CardTitle>Receive Against a Purchase Order</CardTitle></CardHeader><CardContent className="space-y-4">
          <Label>Purchase order<select className={selectClass} value={orderId} onChange={event => setOrderId(event.target.value)}>
            <option value="">Select an open order</option>
            {orders.filter(order => order.supplier_purchase_order_lines.some(line => line.quantity > line.received_quantity)).map(order =>
              <option key={order.id} value={order.id}>PO {order.order_number} · {order.suppliers?.name} · {order.order_date}</option>)}
          </select></Label>
          {selectedOrder && outstandingLines.length > 0 && <form key={selectedOrder.id} onSubmit={receiveOrder} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              <Label>Book number<Input name="book" required /></Label>
              <Label>Invoice number<Input name="invoice" required /></Label>
              <Label>Invoice date<Input name="invoiceDate" type="date" defaultValue={colomboToday()} required /></Label>
              <Label>Received date<Input name="receivedDate" type="date" min={selectedOrder.order_date} max={colomboToday()} defaultValue={colomboToday()} required /></Label>
              <Label>Payment due date<Input name="due" type="date" /></Label>
            </div>
            {outstandingLines.map(line => <div key={line.product_id} className="grid items-end gap-3 rounded-md border p-3 sm:grid-cols-[2fr_1fr_1fr_1fr]">
              <p>{line.products?.name}<span className="block text-sm text-muted-foreground">{line.quantity - line.received_quantity} left to receive</span></p>
              <Label>Received quantity<Input name={`qty-${line.product_id}`} type="number" step="1" min="0" max={line.quantity - line.received_quantity} defaultValue="0" required /></Label>
              <Label>Invoice unit cost before VAT<Input name={`cost-${line.product_id}`} type="number" min="0" step="0.01" defaultValue={Number(line.unit_cost)} required /></Label>
              <Label>VAT for this line<Input name={`vat-${line.product_id}`} type="number" min="0" step="0.01" defaultValue="0" required /></Label>
            </div>)}
            <Button type="submit" disabled={busy || loading}>Receive Stock & Save Invoice</Button>
          </form>}
          {!loading && !orders.some(order => order.supplier_purchase_order_lines.some(line => line.quantity > line.received_quantity)) && <p className="text-muted-foreground">No open purchase orders.</p>}
        </CardContent></Card>
      </TabsContent>

      <TabsContent value="register">
        <Card><CardHeader><CardTitle>Monthly Invoice Register</CardTitle></CardHeader><CardContent className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <Label>Invoice month<Input type="month" value={month} onChange={event => { if (event.target.value) setMonth(event.target.value); }} /></Label>
            <Button variant="outline" disabled={reportLoading || Boolean(reportError) || !invoices.length} onClick={exportRegister}>Export CSV</Button>
          </div>
          {reportLoading ? <p role="status">Loading invoices…</p> : reportError ? <p role="alert">{reportError}</p> : <>
            <div className="grid gap-3 rounded-md bg-muted p-4 sm:grid-cols-3">
              <p>Pre-VAT <strong className="block">{amt(monthlyAmounts.subtotal)}</strong></p>
              <p>VAT <strong className="block">{amt(monthlyAmounts.vat)}</strong></p>
              <p>Total <strong className="block">{amt(monthlyAmounts.total)}</strong></p>
            </div>
            {!invoices.length && <p className="text-muted-foreground">No invoices for this month.</p>}
            {invoices.map(invoice => <details key={invoice.id} className="rounded-md border p-3">
              <summary className="cursor-pointer"><strong>{invoice.suppliers?.name} · {invoice.invoice_number}</strong> · {invoice.invoice_date} · {amt(Number(invoice.total_amount))} · {statusFor(invoice)}</summary>
              <div className="mt-3 space-y-3">
                <p>Book {invoice.book_number} · PO {invoice.supplier_purchase_orders?.order_number} · Received {invoice.received_date}{invoice.due_date && ` · Due ${invoice.due_date}`}</p>
                <ul className="divide-y">{invoice.supplier_invoice_lines.map(line => <li className="py-2" key={line.product_id}>
                  {line.products?.name} · {line.quantity} × {amt(Number(line.unit_cost))} · VAT {amt(Number(line.vat_amount))}
                </li>)}</ul>
                <p>Pre-VAT {amt(Number(invoice.subtotal))} · VAT {amt(Number(invoice.vat_total))} · Paid {amt(paidFor(invoice))} · Balance {amt(balanceFor(invoice))}</p>
                {invoice.supplier_invoice_payments.length > 0 && <ul>{invoice.supplier_invoice_payments.map((payment, index) => <li key={index}>{payment.payment_date} · {payment.method.replace(/_/g, ' ')} · {amt(Number(payment.amount))}{payment.reference && ` · ${payment.reference}`}</li>)}</ul>}
                {balanceFor(invoice) > 0 && <form onSubmit={event => recordPayment(event, invoice)} className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-5">
                  <Label>Payment date<Input name="date" type="date" defaultValue={colomboToday()} min={invoice.invoice_date} required /></Label>
                  <Label>Method<select name="method" className={selectClass}><option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option><option value="card">Card</option><option value="cheque">Cheque</option><option value="other">Other</option></select></Label>
                  <Label>Amount<Input name="amount" type="number" step="0.01" min="0.01" max={balanceFor(invoice)} required /></Label>
                  <Label>Reference<Input name="reference" /></Label>
                  <Button type="submit" disabled={busy}>Record Payment</Button>
                </form>}
              </div>
            </details>)}
          </>}
        </CardContent></Card>
      </TabsContent>
    </Tabs>
  </div>;
}
