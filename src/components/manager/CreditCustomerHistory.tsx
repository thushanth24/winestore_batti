import { useEffect, useState, type FormEvent } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RowsPerPage } from '@/components/ui/PaginationControls';
import { usePageSize } from '@/hooks/usePageSize';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

interface Customer {
  id: string;
  name: string;
  phone: string | null;
  credit_limit: number | null;
  outstanding_balance: number;
}
interface LedgerEntry {
  id: string;
  entry_date: string;
  entry_type: string;
  amount: number;
  balance_after: number;
  payment_method: string | null;
  note: string | null;
}
interface Purchase {
  id: string;
  sale_date: string;
  kind: string;
  status: string;
  total: number;
  sale_transaction_items: Array<{ id: string; quantity: number; unit_price: number; bottle_unit_price: number; line_type: string; products: { name: string } | null }>;
  sale_transaction_payments: Array<{ id: string; method: string; amount: number }>;
}

const currency = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (value: number) => `Rs ${currency.format(value)}`;
const readable = (value: string) => value.replace(/_/g, ' ');

export function CreditCustomerHistory({ customer, onClose, onSaved, readOnly = false, initiallyEditing = false }: {
  customer: Customer;
  onClose: () => void;
  onSaved: () => void;
  readOnly?: boolean;
  initiallyEditing?: boolean;
}) {
  const [tab, setTab] = useState('purchases');
  const [page, setPage] = useState(0);
  const sizeControl = usePageSize(15, () => setPage(0));
  const pageSize = sizeControl.pageSize;
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(initiallyEditing && !readOnly);
  const [saving, setSaving] = useState(false);
  const [contact, setContact] = useState(customer);

  useEffect(() => {
    let current = true;
    setPending(true);
    setError('');
    const from = page * pageSize;
    const to = from + pageSize;
    const load = async () => {
      if (tab === 'purchases') {
        const { data, error } = await supabase.from('sale_transactions')
          .select('id,sale_date,kind,status,total,sale_transaction_items(id,quantity,unit_price,bottle_unit_price,line_type,products(name)),sale_transaction_payments(id,method,amount)')
          .eq('credit_customer_id', customer.id).order('sale_date', { ascending: false })
          .order('id', { ascending: false }).range(from, to).overrideTypes<Purchase[], { merge: false }>();
        if (error) throw error;
        if (current) setPurchases(data ?? []);
      } else {
        const { data, error } = await supabase.from('credit_ledger_entries')
          .select('id,entry_date,entry_type,amount,balance_after,payment_method,note').eq('customer_id', customer.id)
          .order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to)
          .overrideTypes<LedgerEntry[], { merge: false }>();
        if (error) throw error;
        if (current) setLedger(data ?? []);
      }
    };
    void load().catch(error => { if (current) setError(error.message || 'History could not be loaded.'); })
      .finally(() => { if (current) setPending(false); });
    return () => { current = false; };
  }, [customer.id, page, pageSize, tab]);

  const saveContact = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (readOnly || saving) return;
    const data = new FormData(event.currentTarget);
    const name = String(data.get('name') ?? '').trim();
    const phone = String(data.get('phone') ?? '').trim() || null;
    const limit = String(data.get('limit') ?? '').trim();
    const credit_limit = limit === '' ? null : Number(limit);
    setSaving(true);
    setError('');
    try {
      const { error } = await supabase.rpc('update_credit_customer', {
        p_customer_id: customer.id, p_name: name, p_phone: phone, p_credit_limit: credit_limit,
      });
      if (error) throw error;
      setContact(previous => ({ ...previous, name, phone, credit_limit }));
      setEditing(false);
      onSaved();
    } catch (error) {
      setError((error as { message?: string })?.message || 'Could not save customer.');
    } finally { setSaving(false); }
  };

  const rowCount = tab === 'purchases' ? purchases.length : ledger.length;
  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <DialogContent className="max-h-[90dvh] max-w-4xl overflow-y-auto">
      <DialogHeader><DialogTitle>{contact.name}</DialogTitle><DialogDescription>Customer details, linked purchases and credit activity.</DialogDescription></DialogHeader>
      <div className="flex flex-wrap items-center gap-3 rounded-md bg-muted p-3 text-sm">
        <span>{contact.phone || 'No phone number'}</span>
        <span>Limit {contact.credit_limit === null ? 'unlimited' : money(contact.credit_limit)}</span>
        <strong>Outstanding {money(customer.outstanding_balance)}</strong>
        {!readOnly && <Button className="ml-auto" type="button" variant="outline" disabled={saving}
          onClick={() => { setEditing(!editing); setError(''); }}>{editing ? 'Cancel edit' : 'Edit customer'}</Button>}
      </div>
      {!readOnly && editing && <form className="grid items-end gap-3 rounded-md border p-3 sm:grid-cols-4" data-confirm-action="Update customer details" onSubmit={saveContact}>
        <Label>Name<Input name="name" defaultValue={contact.name} required /></Label>
        <Label>Phone<Input name="phone" type="tel" defaultValue={contact.phone ?? ''} /></Label>
        <Label>Credit limit<Input name="limit" type="number" min="0" max="9999999999.99" step="0.01" placeholder="Unlimited" defaultValue={contact.credit_limit ?? ''} /></Label>
        <Button disabled={saving} type="submit">Save customer</Button>
      </form>}
      <Tabs value={tab} onValueChange={section => { setTab(section); setPage(0); }}>
        <TabsList><TabsTrigger value="purchases">Purchases</TabsTrigger><TabsTrigger value="ledger">Credit ledger</TabsTrigger></TabsList>
      </Tabs>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      {pending ? <p role="status">Loading customer history…</p> : rowCount === 0 ? <p className="text-muted-foreground">No records found.</p> : tab === 'purchases' ? (
        <div className="space-y-2">
          {purchases.slice(0, pageSize).map(purchase => <details key={purchase.id} className="rounded-md border p-3">
            <summary className="cursor-pointer">{purchase.sale_date} · {readable(purchase.kind)} · {purchase.status} · <strong>{money(purchase.total)}</strong></summary>
            <ul className="mt-2 divide-y text-sm">{purchase.sale_transaction_items.map(line => <li className="py-2" key={line.id}>
              {line.products?.name ?? 'Product'} · {line.quantity} × {money(line.unit_price - line.bottle_unit_price)}{line.line_type === 'return' ? ' returned' : ''}
              {line.bottle_unit_price > 0 && <div className="pl-3">Bottle charge · {line.quantity} × {money(line.bottle_unit_price)}</div>}
            </li>)}</ul>
            {purchase.sale_transaction_payments.length > 0 && <p className="mt-2 text-sm">{purchase.sale_transaction_payments.map(payment => `${payment.method.toUpperCase()} ${money(payment.amount)}`).join(' · ')}</p>}
          </details>)}
        </div>
      ) : <Table>
        <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Activity</TableHead><TableHead className="text-right">Amount</TableHead><TableHead className="text-right">Balance</TableHead></TableRow></TableHeader>
        <TableBody>{ledger.slice(0, pageSize).map(entry => <TableRow key={entry.id}>
          <TableCell>{entry.entry_date}</TableCell><TableCell className="capitalize">{entry.entry_type}{entry.payment_method && ` · ${readable(entry.payment_method)}`}{entry.note && <div className="text-xs normal-case text-muted-foreground">{entry.note}</div>}</TableCell>
          <TableCell className="text-right">{entry.entry_type === 'sale' ? '+' : '−'}{money(entry.amount)}</TableCell><TableCell className="text-right">{money(entry.balance_after)}</TableCell>
        </TableRow>)}</TableBody>
      </Table>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <RowsPerPage {...sizeControl} />
        <div className="flex gap-2">
          <Button variant="outline" disabled={pending || page === 0} onClick={() => setPage(value => value - 1)}>Previous</Button>
          <Button variant="outline" disabled={pending || rowCount <= pageSize} onClick={() => setPage(value => value + 1)}>Next</Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>;
}
