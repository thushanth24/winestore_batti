import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CreditCustomerHistory } from '@/components/manager/CreditCustomerHistory';
import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { usePagination } from '@/hooks/usePagination';
import { supabase } from '@/integrations/supabase/client';

interface Customer {
  id: string;
  name: string;
  phone: string | null;
  credit_limit: number | null;
  outstanding_balance: number;
  is_active: boolean;
}

type PaymentMethod = 'cash' | 'seylan' | 'dfcc';

const currency = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (amount: number) => `Rs ${currency.format(amount)}`;
const amountInCents = (value: number) => Math.round(value * 100);
const field = (data: FormData, name: string) => String(data.get(name) ?? '').trim();
const errorMessage = (error: unknown) => (error as { message?: string })?.message || 'Please try again.';
const paymentLabels: Record<PaymentMethod, string> = { cash: 'Cash', seylan: 'Seylan', dfcc: 'DFCC' };
const selectClass = 'h-11 w-full rounded-md border border-input bg-background px-3 text-sm';

export default function CustomersCreditPage({ readOnly = false }: { readOnly?: boolean }) {
  const { toast } = useToast();
  const { pageSize } = useDashboardPageSize(10, 330, 78, 140);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [tab, setTab] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [customerDetails, setCustomerDetails] = useState<{ id: string; edit: boolean } | null>(null);
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [method, setMethod] = useState<PaymentMethod | 'split'>('cash');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [repaymentUnconfirmed, setRepaymentUnconfirmed] = useState(false);

  const query = search.trim().toLowerCase();
  const owing = customers.filter((customer) => Number(customer.outstanding_balance) > 0);
  const totalDue = owing.reduce((sum, customer) => sum + amountInCents(Number(customer.outstanding_balance)), 0) / 100;
  const filtered = (tab === 'due' ? owing : customers).filter((customer) =>
    customer.name.toLowerCase().includes(query) || (customer.phone ?? '').toLowerCase().includes(query),
  );
  const page = usePagination({ data: filtered, itemsPerPage: pageSize });
  const historyCustomer = customers.find((customer) => customer.id === customerDetails?.id);
  const paymentCustomer = customers.find((customer) => customer.id === paymentId);

  const loadCustomers = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError('');
    try {
      const rows: Customer[] = [];
      for (let from = 0; ; from += 500) {
        let request = supabase.from('credit_customers')
          .select('id,name,phone,credit_limit,outstanding_balance,is_active')
          .order('name').order('id').range(from, from + 499);
        if (signal) request = request.abortSignal(signal);
        const { data, error } = await request.overrideTypes<Customer[], { merge: false }>();
        if (error) throw error;
        rows.push(...(data ?? []));
        if (!data || data.length < 500) break;
      }
      if (!signal?.aborted) setCustomers(rows);
    } catch (error) {
      if (!signal?.aborted) setLoadError(errorMessage(error));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadCustomers(controller.signal);
    return () => controller.abort();
  }, [loadCustomers]);

  const createCustomer = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (readOnly || saving) return;
    const data = new FormData(event.currentTarget);
    const name = field(data, 'name');
    if (!name) {
      setFormError('Enter the customer name.');
      return;
    }
    const limit = field(data, 'limit');
    setSaving(true);
    setFormError('');
    try {
      const { error } = await supabase.rpc('manager_create_credit_customer', {
        p_name: name,
        p_phone: field(data, 'phone') || null,
        p_credit_limit: limit === '' ? null : Number(limit),
      });
      if (error) throw error;
      setCreateOpen(false);
      setTab('all');
      setSearch(name);
      page.goToPage(1);
      toast({ title: 'Customer added' });
      await loadCustomers();
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const recordRepayment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (readOnly || saving || repaymentUnconfirmed || !paymentCustomer) return;
    const data = new FormData(event.currentTarget);
    const payments = method === 'split'
      ? [
          { method: 'cash', amount: Number(field(data, 'cash')) },
          { method: field(data, 'card'), amount: Number(field(data, 'cardAmount')) },
        ]
      : [{ method, amount: Number(field(data, 'amount')) }];
    const due = Number(paymentCustomer.outstanding_balance);
    if (payments.some(({ amount }) => !Number.isFinite(amount) || amount <= 0 || Number(amount.toFixed(2)) !== amount)
      || payments.reduce((sum, payment) => sum + amountInCents(payment.amount), 0) > amountInCents(due)) {
      setFormError('Enter positive amounts that add up to no more than the outstanding balance.');
      return;
    }
    setSaving(true);
    setFormError('');
    let requestStatus: number | undefined;
    try {
      const { error, status } = await supabase.rpc('manager_record_credit_payment', {
        p_customer_id: paymentCustomer.id,
        p_payments: payments,
        p_note: field(data, 'note') || null,
      });
      requestStatus = status;
      if (error) throw error;
      setPaymentId(null);
      toast({ title: 'Repayment recorded' });
      await loadCustomers();
    } catch (error) {
      if (!requestStatus || requestStatus >= 500) {
        setRepaymentUnconfirmed(true);
        setFormError('Could not confirm the repayment. Check the credit ledger before trying again.');
        await loadCustomers();
      } else {
        setFormError(errorMessage(error));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">Customers &amp; Credit</h1>
          <p className="text-sm text-muted-foreground">{owing.length} accounts with a balance · {money(totalDue)} outstanding</p>
        </div>
        {!readOnly && <Button onClick={() => { setFormError(''); setCreateOpen(true); }}>Add Customer</Button>}
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={tab} onValueChange={(value) => { setTab(value); page.goToPage(1); }}>
          <TabsList aria-label="Filter customers">
            <TabsTrigger value="all">All customers</TabsTrigger>
            <TabsTrigger value="due">Outstanding</TabsTrigger>
          </TabsList>
        </Tabs>
        <Input aria-label="Search customers" placeholder="Search name or phone" className="w-full max-w-xs" value={search}
          onChange={(event) => { setSearch(event.target.value); page.goToPage(1); }} />
      </div>

      <div className="rounded-xl border bg-card">
        {loadError ? <div className="flex flex-wrap items-center gap-3 p-3" role="alert">
          <p className="text-sm text-destructive">{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => void loadCustomers()}>Retry</Button>
        </div> : loading ? <p className="p-3 text-sm text-muted-foreground" role="status">Loading customers…</p> : <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Customer</TableHead>
                <TableHead className="hidden text-right md:table-cell">Credit limit</TableHead>
                <TableHead className="text-right">Outstanding</TableHead>
                {!readOnly && <TableHead><span className="sr-only">Actions</span></TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.currentData.map((customer) => (
                <TableRow key={customer.id}>
                  <TableCell>
                    <button type="button" className="text-left font-semibold underline-offset-4 hover:underline"
                      onClick={() => setCustomerDetails({ id: customer.id, edit: false })}>
                      {customer.name}
                    </button>
                    {customer.phone && <p className="text-xs text-muted-foreground">{customer.phone}</p>}
                    {!customer.is_active && <p className="text-xs text-muted-foreground">Inactive</p>}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap text-right md:table-cell">
                    {customer.credit_limit == null ? 'Unlimited' : money(Number(customer.credit_limit))}
                  </TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">{money(Number(customer.outstanding_balance))}</TableCell>
                  {!readOnly && <TableCell className="text-right">
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <Button type="button" size="sm" variant="outline" aria-label={`Edit ${customer.name}`}
                        onClick={() => setCustomerDetails({ id: customer.id, edit: true })}>Edit</Button>
                      {customer.is_active && Number(customer.outstanding_balance) > 0 && (
                        <Button size="sm" variant="outline" onClick={() => {
                          setMethod('cash');
                          setFormError('');
                          setRepaymentUnconfirmed(false);
                          setPaymentId(customer.id);
                        }}>Repay</Button>
                      )}
                    </div>
                  </TableCell>}
                </TableRow>
              ))}
              {!filtered.length && <TableRow><TableCell colSpan={readOnly ? 3 : 4} className="py-5 text-center text-muted-foreground">
                {search.trim() ? 'No matching customers.' : tab === 'due' ? 'No outstanding accounts.' : 'No customers yet.'}
              </TableCell></TableRow>}
            </TableBody>
          </Table>
          {page.totalItems > 0 && <div className="border-t p-2"><DashboardPagination page={page} /></div>}
        </>}
      </div>

      {!readOnly && <Dialog open={createOpen} onOpenChange={(open) => { if (!saving) setCreateOpen(open); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Add Customer</DialogTitle>
            <DialogDescription>Enter contact details and an optional credit limit.</DialogDescription>
          </DialogHeader>
          <form className="grid gap-3" data-confirm-action="Add credit customer" onSubmit={createCustomer}>
            <Label className="grid gap-1">Name<Input name="name" required /></Label>
            <Label className="grid gap-1">Phone<Input name="phone" type="tel" /></Label>
            <Label className="grid gap-1">Credit limit<Input name="limit" type="number" min="0" max="9999999999.99" step="0.01" placeholder="Unlimited" /></Label>
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
            <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Add Customer'}</Button>
          </form>
        </DialogContent>
      </Dialog>}

      {historyCustomer && <CreditCustomerHistory key={historyCustomer.id} customer={historyCustomer} readOnly={readOnly}
        initiallyEditing={customerDetails?.edit}
        onClose={() => setCustomerDetails(null)} onSaved={() => void loadCustomers()} />}

      {!readOnly && <Dialog open={Boolean(paymentCustomer)} onOpenChange={(open) => { if (!open && !saving) setPaymentId(null); }}>
        {paymentCustomer && <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Record Repayment</DialogTitle>
            <DialogDescription>{paymentCustomer.name} · {money(Number(paymentCustomer.outstanding_balance))} outstanding</DialogDescription>
          </DialogHeader>
          <form className="grid gap-3" data-confirm-action="Record credit repayment" data-confirm-description="This payment will reduce the outstanding customer balance." onSubmit={recordRepayment}>
            <Label className="grid gap-1">Method
              <select className={selectClass} value={method} onChange={(event) => setMethod(event.target.value as typeof method)}>
                {Object.entries(paymentLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                <option value="split">Cash + card</option>
              </select>
            </Label>
            {method === 'split' ? <div className="grid gap-3 sm:grid-cols-2">
              <Label className="grid gap-1">Cash amount<Input name="cash" type="number" min="0.01" step="0.01" required /></Label>
              <Label className="grid gap-1">Card terminal<select name="card" className={selectClass}><option value="seylan">Seylan</option><option value="dfcc">DFCC</option></select></Label>
              <Label className="grid gap-1">Card amount<Input name="cardAmount" type="number" min="0.01" step="0.01" required /></Label>
            </div> : <Label className="grid gap-1">Amount
              <Input name="amount" type="number" min="0.01" max={Number(paymentCustomer.outstanding_balance)} step="0.01" required />
            </Label>}
            <Label className="grid gap-1">Note <Input name="note" placeholder="Optional" /></Label>
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
            <Button type="submit" disabled={saving || repaymentUnconfirmed}>{saving ? 'Saving…' : 'Record Repayment'}</Button>
          </form>
        </DialogContent>}
      </Dialog>}
    </div>
  );
}
