import { Fragment, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { drawerBusinessDate } from '@/lib/cashierDrawerDate';
import { formatCash } from '@/lib/dailyCashWorksheet';
import { displayName } from '@/lib/displayName';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';

export type CorrectionDrawer = {
  id: string;
  opened_at: string;
  daily_drawer_date: string | null;
  cashier: { full_name: string } | null;
  terminal: { label: string | null } | null;
};

const methods = { cash: 'Cash', seylan: 'Seylan card', dfcc: 'DFCC card', bank_transfer: 'Bank transfer', credit: 'Credit' };
type Method = keyof typeof methods;
type LineType = 'sale' | 'return';
type Product = { id: string; name: string; price: number; sku: string; pos_bottle_unit_price: number };
type Item = { id: string; product_id: string; quantity: number; unit_price: number; bottle_unit_price: number; line_type: LineType; products: { name: string } | null };
type Bottle = { id: string; type: string; unit: string; quantity: number; unit_price: number };
type Payment = { method: Method; amount: number };
type Customer = { id: string; name: string };
type Details = {
  gross_total: number; return_total: number; bottle_credit: number; discount_amount: number;
  cash_received: number | null; total: number; credit_customer: Customer | null;
  sale_transaction_items: Item[]; sale_transaction_bottles: Bottle[]; sale_transaction_payments: Payment[];
};
type BottlePrice = { type: string; unit: string; price: number };

const selectClass = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm';
const asMoney = (amount: number) => Math.round(amount * 100);
const validCount = (n: number) => Number.isInteger(n) && n > 0 && n <= 2147483647;
const validMoney = (n: number) => Number.isFinite(n) && Math.abs(n - Math.round(n * 100) / 100) < 1e-8;
const bottleKey = (bottle: { type: string; unit: string }) => JSON.stringify([bottle.type.toLowerCase(), bottle.unit.toLowerCase()]);

export function TransactionCorrectionDialog({ transaction, drawers, onClose, onSaved }: {
  transaction: { id: string; sale_date: string; correction_state: string; cashier_session_id: string | null };
  drawers: CorrectionDrawer[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [bill, setBill] = useState<Details | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [error, setError] = useState('');
  const [action, setAction] = useState<'inspect' | 'edit' | 'cancel'>('inspect');
  const [items, setItems] = useState<Item[]>([]);
  const [bottles, setBottles] = useState<Bottle[]>([]);
  const [payments, setPayments] = useState<Partial<Record<Method, string>>>({});
  const [discount, setDiscount] = useState('');
  const [tender, setTender] = useState('');
  const [customer, setCustomer] = useState('');
  const [drawer, setDrawer] = useState(transaction.cashier_session_id ?? '');
  const [reason, setReason] = useState('');
  const [posting, setPosting] = useState(false);
  const [productQuery, setProductQuery] = useState('');
  const [productResults, setProductResults] = useState<Product[]>([]);
  const [lineType, setLineType] = useState<LineType>('sale');
  const [bottlePrices, setBottlePrices] = useState<BottlePrice[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [lookupError, setLookupError] = useState('');
  const request = useRef<{ fingerprint: string; id: string } | null>(null);
  const submitting = useRef(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void supabase.from('sale_transactions').select(
      'gross_total,return_total,bottle_credit,discount_amount,cash_received,total,credit_customer:credit_customers(id,name),sale_transaction_items(id,product_id,quantity,unit_price,bottle_unit_price,line_type,products(name)),sale_transaction_bottles(id,type,unit,quantity,unit_price),sale_transaction_payments(method,amount)',
    ).eq('id', transaction.id).single().overrideTypes<Details, { merge: false }>().then(({ data, error: failure }) => {
      if (!active) return;
      if (failure) setError(failure.message);
      else {
        setBill(data);
        setItems(data.sale_transaction_items);
        setBottles(data.sale_transaction_bottles);
        setPayments(Object.fromEntries(data.sale_transaction_payments.map(payment => [payment.method, String(payment.amount)])));
        setDiscount(String(data.discount_amount ?? 0));
        setTender(data.cash_received == null ? '' : String(data.cash_received));
        setCustomer(data.credit_customer?.id ?? '');
      }
      setLoading(false);
    });
    return () => { active = false; };
  }, [transaction.id, loadAttempt]);

  useEffect(() => {
    if (action !== 'edit') return;
    let active = true;
    setLookupError('');
    void Promise.all([
      supabase.rpc<BottlePrice>('pos_get_bottle_prices', {}),
      supabase.from('credit_customers').select('id,name').eq('is_active', true).order('name'),
    ]).then(([prices, accounts]) => {
      if (!active) return;
      setBottlePrices(prices.data ?? []);
      setCustomers(accounts.data ?? []);
      const failure = prices.error ?? accounts.error;
      if (failure) setLookupError(failure.message);
    });
    return () => { active = false; };
  }, [action]);

  useEffect(() => {
    setProductResults([]);
    if (action !== 'edit' || !productQuery.trim()) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      const { data, error: failure } = await supabase.from('products').select('id,name,price,sku,pos_bottle_unit_price')
        .ilike('name', '%' + productQuery.trim() + '%').order('name').limit(12);
      if (!active) return;
      if (failure) setLookupError(failure.message);
      else setProductResults(data ?? []);
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [action, productQuery]);

  const editing = action === 'edit';
  const shownItems = editing ? items : bill?.sale_transaction_items ?? [];
  const shownBottles = editing ? bottles : bill?.sale_transaction_bottles ?? [];
  const sumItems = (type: LineType) => items.filter(item => item.line_type === type)
    .reduce((sum, item) => sum + item.quantity * asMoney(item.unit_price), 0);
  const draftSale = sumItems('sale');
  const draftReturn = sumItems('return');
  const draftBottle = bottles.reduce((sum, bottle) => sum + bottle.quantity * asMoney(bottle.unit_price), 0);
  const draftTotal = draftSale - draftReturn - draftBottle - asMoney(Number(discount || 0));
  const newPayments = Object.entries(payments).flatMap(([method, value]) =>
    Number(value) ? [{ method, amount: Number(value) }] : [],
  );
  const allocated = newPayments.reduce((sum, payment) => sum + asMoney(payment.amount), 0);
  const cashRequired = Boolean(bill?.sale_transaction_payments.some(payment => payment.method === 'cash' && payment.amount !== 0)
    || (editing && Number(payments.cash)));
  const selectedDrawer = drawers.some(value => value.id === drawer) ? drawer : '';
  const validEdit = items.every(item => validCount(item.quantity))
    && bottles.every(bottle => validCount(bottle.quantity) && bottle.unit_price > 0 && validMoney(bottle.unit_price))
    && (items.length > 0 || bottles.length > 0)
    && validMoney(Number(discount)) && Number(discount) >= 0
    && (Number(discount) === 0 || asMoney(Number(discount)) < draftSale - draftReturn - draftBottle)
    && allocated === draftTotal && newPayments.every(payment => validMoney(payment.amount) && Math.sign(payment.amount) === Math.sign(draftTotal))
    && (!Number(payments.bank_transfer) || (draftTotal > 0 && !Number(payments.credit)))
    && (draftTotal >= 0 || (newPayments.length === 1 && newPayments[0].method !== 'credit'))
    && (!Number(payments.credit) || !!customer)
    && (!(Number(payments.cash) > 0 && tender !== '') || (validMoney(Number(tender)) && Number(tender) >= Number(payments.cash)));

  function addItem(product: Product) {
    const match = items.find(item => item.product_id === product.id && item.line_type === lineType);
    const bottleUnitPrice = lineType === 'sale' ? product.pos_bottle_unit_price : 0;
    setItems(match ? items.map(item => item.id === match.id ? { ...item, quantity: item.quantity + 1 } : item)
      : [...items, { id: crypto.randomUUID(), product_id: product.id, quantity: 1,
        unit_price: (asMoney(product.price) + asMoney(bottleUnitPrice)) / 100, bottle_unit_price: bottleUnitPrice,
        line_type: lineType, products: { name: product.name } }]);
    setProductQuery('');
  }

  function addBottle(key: string) {
    const price = bottlePrices.find(value => bottleKey(value) === key);
    if (!price) return;
    setBottles(previous => [...previous, { id: crypto.randomUUID(), type: price.type, unit: price.unit, unit_price: price.price, quantity: 1 }]);
  }

  async function submit() {
    if (submitting.current || action === 'inspect' || (editing && !validEdit) || (cashRequired && !selectedDrawer)) return;
    submitting.current = true;
    setPosting(true);
    setError('');
    try {
      const payload = {
        p_original_id: transaction.id,
        p_reason: reason.trim(),
        p_drawer_id: cashRequired ? selectedDrawer : null,
        p_replacement: editing ? {
          items: items.map(({ product_id, quantity, unit_price, bottle_unit_price, line_type }) => ({ product_id, quantity, unit_price, bottle_unit_price, line_type })),
          bottles: bottles.map(({ type, unit, quantity, unit_price }) => ({ type, unit, quantity, unit_price })),
          payments: newPayments,
          discount_amount: Number(discount),
          cash_received: Number(payments.cash) > 0 && tender !== '' ? Number(tender) : null,
          credit_customer_id: Number(payments.credit) > 0 ? customer : null,
        } : null,
      };
      const fingerprint = JSON.stringify(payload);
      if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() };
      const { error: failure } = await supabase.rpc('correct_pos_transaction', { ...payload, p_request_id: request.current.id });
      if (failure) throw failure;
      toast({ title: editing ? 'Sale updated' : 'Sale cancelled' });
      onSaved();
    } catch (failure) {
      setError((failure as { message?: string }).message ?? 'Could not save the correction.');
    } finally {
      setPosting(false);
      submitting.current = false;
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !posting) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{editing ? 'Edit sale' : action === 'cancel' ? 'Cancel sale' : 'Transaction details'}</DialogTitle>
          <DialogDescription>{transaction.sale_date}{bill && ' · Original total ' + formatCash(bill.total)}</DialogDescription>
        </DialogHeader>
        {loading && <p role="status">Loading transaction…</p>}
        {!bill && error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {!loading && !bill && <Button variant="outline" onClick={() => setLoadAttempt(previous => previous + 1)}>Retry</Button>}
        {bill && <div className="space-y-4">
          <section className="space-y-2">
            <h3 className="font-semibold">Products sold and returned</h3>
            {shownItems.length ? <Table>
              <TableHeader><TableRow><TableHead>Product</TableHead><TableHead>Type</TableHead><TableHead>Quantity</TableHead><TableHead>Unit price</TableHead><TableHead className="text-right">Line total</TableHead>{editing && <TableHead><span className="sr-only">Actions</span></TableHead>}</TableRow></TableHeader>
              <TableBody>{shownItems.map(item => {
                const basePrice = (asMoney(item.unit_price) - asMoney(item.bottle_unit_price)) / 100;
                return <Fragment key={item.id}>
                  <TableRow>
                    <TableCell>{item.products?.name ?? 'Product unavailable'}</TableCell>
                    <TableCell>{item.line_type === 'sale' ? 'Sold' : 'Returned'}</TableCell>
                    <TableCell>{editing ? <Input className="w-20" type="number" min="1" step="1" disabled={posting}
                      aria-label={(item.products?.name ?? 'Product') + ' ' + item.line_type + ' quantity'} value={item.quantity || ''}
                      onChange={event => { const quantity = Number(event.target.value); setItems(previous => previous.map(line => line.id === item.id ? { ...line, quantity } : line)); }} /> : item.quantity}</TableCell>
                    <TableCell className="whitespace-nowrap">{formatCash(basePrice)}</TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">{formatCash(asMoney(basePrice) * item.quantity / 100)}</TableCell>
                    {editing && <TableCell><Button size="sm" variant="ghost" disabled={posting} onClick={() => setItems(previous => previous.filter(line => line.id !== item.id))}>Remove</Button></TableCell>}
                  </TableRow>
                  {item.bottle_unit_price > 0 && <TableRow className="text-muted-foreground">
                    <TableCell colSpan={2} className="pl-7">Bottle charge</TableCell>
                    <TableCell>{item.quantity}</TableCell>
                    <TableCell>{formatCash(item.bottle_unit_price)}</TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">{formatCash(asMoney(item.bottle_unit_price) * item.quantity / 100)}</TableCell>
                    {editing && <TableCell />}
                  </TableRow>}
                </Fragment>;
              })}</TableBody>
            </Table> : <p className="text-sm text-muted-foreground">No product lines.</p>}
            {editing && <div className="space-y-2">
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <Input aria-label="Find a product" placeholder="Find a product" disabled={posting} value={productQuery} onChange={event => setProductQuery(event.target.value)} />
                <select aria-label="Product line type" className={selectClass} value={lineType} disabled={posting} onChange={event => setLineType(event.target.value as LineType)}>
                  <option value="sale">Add sale item</option><option value="return">Add return item</option>
                </select>
              </div>
              {!!productResults.length && <ul className="max-h-44 divide-y overflow-auto rounded-md border">
                {productResults.map(product => <li key={product.id}><button type="button" onClick={() => addItem(product)} disabled={posting}
                  className="flex w-full justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted">
                  <span>{product.name} <span className="text-muted-foreground">{product.sku}</span></span><span>{formatCash(product.price)}</span>
                </button></li>)}
              </ul>}
            </div>}
          </section>

          <section className="space-y-2">
            <h3 className="font-semibold">Empty bottles</h3>
            {shownBottles.length ? <Table>
              <TableHeader><TableRow><TableHead>Bottle</TableHead><TableHead>Quantity</TableHead><TableHead>Unit credit</TableHead><TableHead className="text-right">Line credit</TableHead>{editing && <TableHead><span className="sr-only">Actions</span></TableHead>}</TableRow></TableHeader>
              <TableBody>{shownBottles.map(bottle => <TableRow key={bottle.id}>
                <TableCell>{bottle.type} · {bottle.unit}</TableCell>
                <TableCell>{editing ? <Input className="w-20" type="number" min="1" step="1" disabled={posting}
                  aria-label={bottle.type + ' ' + bottle.unit + ' quantity'} value={bottle.quantity || ''}
                  onChange={event => { const quantity = Number(event.target.value); setBottles(previous => previous.map(line => line.id === bottle.id ? { ...line, quantity } : line)); }} /> : bottle.quantity}</TableCell>
                <TableCell>{editing ? <Input className="w-28" type="number" min="0.01" step="0.01" disabled={posting}
                  aria-label={bottle.type + ' ' + bottle.unit + ' unit credit'} value={bottle.unit_price || ''}
                  onChange={event => { const unit_price = Number(event.target.value); setBottles(previous => previous.map(line => line.id === bottle.id ? { ...line, unit_price } : line)); }} /> : formatCash(bottle.unit_price)}</TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">{formatCash(asMoney(bottle.unit_price) * bottle.quantity / 100)}</TableCell>
                {editing && <TableCell><Button size="sm" variant="ghost" disabled={posting} onClick={() => setBottles(previous => previous.filter(line => line.id !== bottle.id))}>Remove</Button></TableCell>}
              </TableRow>)}</TableBody>
            </Table> : <p className="text-sm text-muted-foreground">No empty bottles recorded.</p>}
            {editing && <select aria-label="Add empty bottle" className={selectClass} value="" disabled={posting} onChange={event => addBottle(event.target.value)}>
              <option value="">Add empty bottle</option>
              {bottlePrices.filter(price => !bottles.some(bottle => bottleKey(bottle) === bottleKey(price)))
                .map(price => <option key={bottleKey(price)} value={bottleKey(price)}>{price.type} · {price.unit}</option>)}
            </select>}
          </section>

          <dl className="grid grid-cols-2 gap-2 rounded-lg bg-muted/50 p-3 text-sm sm:grid-cols-5">
            {[
              ['Items sold', editing ? draftSale / 100 : bill.gross_total],
              ['Items returned', editing ? draftReturn / 100 : bill.return_total],
              ['Bottle credit', editing ? draftBottle / 100 : bill.bottle_credit],
              ['Discount', editing ? Number(discount) : bill.discount_amount],
              ['Total', editing ? draftTotal / 100 : bill.total],
            ].map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="font-semibold">{formatCash(Number(value))}</dd></div>)}
          </dl>

          <section className="space-y-2">
            <h3 className="font-semibold">Payments</h3>
            {editing ? <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {Object.entries(methods).map(([method, label]) => <Label key={method} className="grid gap-1">{label}
                  <Input type="number" step="0.01" disabled={posting} value={payments[method as Method] ?? ''}
                    onChange={event => { const value = event.target.value; setPayments(previous => ({ ...previous, [method]: value })); }} />
                </Label>)}
              </div>
              <p className="text-sm text-muted-foreground">Payment total {formatCash(allocated / 100)} · Remaining {formatCash((draftTotal - allocated) / 100)}{draftTotal < 0 && ' · Enter the refund as a negative amount.'}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <Label className="grid gap-1">Discount amount<Input type="number" min="0" step="0.01" disabled={posting} value={discount} onChange={event => setDiscount(event.target.value)} /></Label>
                {Number(payments.cash) > 0 && <Label className="grid gap-1">Cash received<Input type="number" min="0" step="0.01" disabled={posting} value={tender} onChange={event => setTender(event.target.value)} /></Label>}
                {Number(payments.credit) > 0 && <Label className="grid gap-1">Credit customer
                  <select className={selectClass} value={customer} disabled={posting} onChange={event => setCustomer(event.target.value)}>
                    <option value="">Select customer</option>
                    {bill.credit_customer && !customers.some(account => account.id === bill.credit_customer?.id)
                      && <option value={bill.credit_customer.id}>{bill.credit_customer.name}</option>}
                    {customers.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
                  </select>
                </Label>}
              </div>
              {lookupError && <p role="alert" className="text-sm text-destructive">{lookupError}</p>}
            </> : <>
              <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                {bill.sale_transaction_payments.map(payment => <li key={payment.method}>{methods[payment.method]} {formatCash(payment.amount)}</li>)}
                {!bill.sale_transaction_payments.length && <li>No payments recorded.</li>}
                {bill.cash_received !== null && <li>Cash received {formatCash(bill.cash_received)}</li>}
                {bill.credit_customer && <li>Credit customer {bill.credit_customer.name}</li>}
              </ul>
            </>}
          </section>

          {action !== 'inspect' && <div className="space-y-3 border-t pt-3">
            {action === 'cancel' && <p className="text-sm text-muted-foreground">Cancelling reverses the payments and stock movements on this bill.</p>}
            {cashRequired && <Label className="grid gap-1">Drawer handling the cash
              <select className={selectClass} value={selectedDrawer} disabled={posting} onChange={event => setDrawer(event.target.value)}>
                <option value="">Select an open drawer</option>
                {drawers.map(value => <option key={value.id} value={value.id}>
                  {displayName(value.terminal?.label, 'Unnamed register')} · {displayName(value.cashier?.full_name, 'Unknown cashier')} · {drawerBusinessDate(value)}
                </option>)}
              </select>
            </Label>}
            <Label className="grid gap-1">Reason<Input value={reason} disabled={posting} onChange={event => setReason(event.target.value)} /></Label>
          </div>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={onClose} disabled={posting}>Close</Button>
            {transaction.correction_state !== 'reversed' && (action === 'inspect' ? <>
              <Button variant="outline" className="text-destructive" onClick={() => setAction('cancel')}>Cancel sale</Button>
              <Button onClick={() => setAction('edit')}>Edit sale</Button>
            </> : <>
              <Button variant="outline" disabled={posting} onClick={() => { setError(''); setAction('inspect'); }}>Back</Button>
              <Button variant={editing ? 'default' : 'destructive'} data-confirm-action={editing ? 'Save sale correction' : 'Cancel sale'} data-confirm-variant={editing ? undefined : 'destructive'}
                data-confirm-description={editing ? 'This will record a correction for the original sale.' : 'This will reverse the recorded sale.'}
                onClick={() => void submit()}
                disabled={posting || reason.trim().length < 3 || (cashRequired && !selectedDrawer) || (editing && !validEdit)}>
                {posting ? 'Saving…' : editing ? 'Save edited sale' : 'Confirm cancellation'}
              </Button>
            </>)}
          </div>
        </div>}
      </DialogContent>
    </Dialog>
  );
}
