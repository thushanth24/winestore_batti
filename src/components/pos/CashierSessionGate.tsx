import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/hooks/useAuth';
import { drawerNeedsClosing, useCashierSession } from '@/hooks/useCashierSession';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';
import { listPOSOperations, withPOSQueueLock } from '@/lib/offlinePos';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CashDenominationFields } from '@/components/pos/CashDenominationFields';
import { CustomerLookupHistory } from '@/components/pos/CustomerLookupHistory';
import { formatCash, parseCashCount } from '@/lib/dailyCashWorksheet';
import { editNumberDraft, isNumberDraft, RegisterKeypad, type RegisterNumberField } from '@/components/pos/RegisterKeypad';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { posCardTerminals } from '@/lib/posCardTerminals';

const message = (error: unknown) => error instanceof Error ? error.message : String((error as { message?: string })?.message || error);

async function loadCreditCustomers(signal: AbortSignal) {
  const pageSize = 500;
  const customers: Array<{ id: string; name: string; outstanding_balance: number }> = [];
  if (!navigator.onLine) throw new Error('Reconnect to load credit customers.');

  for (let start = 0; ; start += pageSize) {
    const { data, error } = await supabase.from('credit_customers')
      .select('id,name,outstanding_balance').eq('is_active', true)
      .order('name').order('id').range(start, start + pageSize - 1).abortSignal(signal);
    if (error) throw error;
    customers.push(...data);
    if (data.length < pageSize) return customers;
  }
}

export interface RegisterDrawerPanel {
  action: 'cash_in' | 'cash_out' | 'credit_payment';
  content: React.ReactNode;
  field: RegisterNumberField | null;
  label: string;
  confirmLabel: string;
  canSubmit: boolean;
  busy: boolean;
  submit: () => void;
  close: () => void;
}

export type RegisterDrawerActions = (closeDisabled: boolean, beforeOpen: () => void, paymentDisabled: boolean) => {
  payIn: React.ReactNode;
  payOut: React.ReactNode;
  customerLookup: React.ReactNode;
  customerPayment: React.ReactNode;
  closeDrawer: React.ReactNode;
};

export function CashierSessionGate({ children }: {
  children: (cashDrawerAction: RegisterDrawerActions, needsClosing: boolean, drawerPanel: RegisterDrawerPanel | null) => React.ReactNode;
}) {
  const { profile, signOut } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const dailyDrawer = profile?.role === 'staff';
  const drawer = useCashierSession(profile?.id, dailyDrawer);
  const [opening, setOpening] = useState('');
  const [drawerPanelOpen, setDrawerPanelOpen] = useState(false);
  const [action, setAction] = useState<'cash_in' | 'cash_out' | 'credit_payment' | 'close'>('cash_in');
  const [amount, setAmount] = useState('');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [activeDenomination, setActiveDenomination] = useState<string>();
  const [reason, setReason] = useState('');
  const [payoutEmployee, setPayoutEmployee] = useState('other');
  const salaryPayout = useRef<{ fingerprint: string; id: string } | null>(null);
  const [expected, setExpected] = useState<number | null>(null);
  const [expectedUnavailable, setExpectedUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lookupOpen, setLookupOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [lookupCustomerId, setLookupCustomerId] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState('');
  const [collectionMethod, setCollectionMethod] = useState<'cash' | 'seylan' | 'dfcc'>('cash');
  const collection = useRef<{ fingerprint: string; id: string } | null>(null);
  const submitting = useRef(false);
  const closeDrawerButton = useRef<HTMLButtonElement>(null);
  const closeDrawerTitle = useRef<HTMLHeadingElement>(null);
  const counted = parseCashCount(counts);
  const { data: payoutEmployees = [], isFetching: loadingEmployees, error: employeesError, refetch: reloadEmployees } = useQuery({
    queryKey: ['payout-employees', profile?.id],
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc('get_cash_payout_employees').abortSignal(signal);
      if (error) throw error;
      const employees = (data ?? []) as Array<{ id: string; full_name: string; role: string }>;
      return employees.filter(employee => employee.role !== 'manager'
        || !/^(winestore|wine store|winsetore) manager$/i.test(employee.full_name.trim().replace(/\s+/g, ' ')));
    },
    enabled: Boolean(drawer.session) && drawerPanelOpen && action === 'cash_out',
    retry: false,
  });
  const difference = expected === null || !counted ? null : Math.round((counted.total - expected) * 100) / 100;
  const openingMismatch = opening !== '' && drawer.assignedOpeningCash !== null && Number(opening) !== drawer.assignedOpeningCash;
  const canOpenDrawer = !busy && /\d/.test(opening) && isNumberDraft(opening) && !openingMismatch;
  const customersQueryKey = ['cashier-credit-customers', profile?.id];
  const { data: customers = [], isFetching: loadingCustomers, error: customersError, refetch: reloadCustomers } = useQuery({
    queryKey: customersQueryKey,
    queryFn: ({ signal }) => loadCreditCustomers(signal),
    enabled: Boolean(drawer.session) && (lookupOpen || (drawerPanelOpen && action === 'credit_payment')),
    networkMode: 'always',
    retry: false,
  });
  const payableCustomers = customers.filter(customer => Number(customer.outstanding_balance) > 0);
  const lookupCustomer = customers.find(customer => customer.id === lookupCustomerId);
  const matchingCustomers = customers.filter(customer => customer.name.toLowerCase().includes(customerSearch.trim().toLowerCase()));

  const submitOpening = async () => {
    if (!canOpenDrawer || submitting.current) return;
    submitting.current = true;
    setBusy(true); setError(null);
    try {
      await drawer.open(Number(opening));
      setOpening('');
    } catch (err) { setError(message(err)); } finally { submitting.current = false; setBusy(false); }
  };

  if (drawer.loading) return <div className="grid min-h-screen place-items-center bg-slate-950 text-white">Loading Cashier session…</div>;
  if (!drawer.session && dailyDrawer && drawer.dayStatus !== 'ready') {
    const finished = drawer.dayStatus === 'day_finished';
    const openElsewhere = drawer.dayStatus === 'drawer_open';
    return (
      <div className="grid min-h-screen place-items-center bg-slate-950 p-6 text-white">
        <div className="w-full max-w-sm space-y-4 rounded-2xl bg-slate-900 p-6">
          <h1 className="text-2xl font-bold">
            {finished ? 'Drawer closed for today' : openElsewhere ? 'Drawer already open' : 'Check drawer status'}
          </h1>
          <p className="text-sm text-slate-300">
            {finished ? 'You can open a new drawer tomorrow.' : openElsewhere
              ? 'Return to the register where you opened the drawer to continue or close it.'
              : drawer.error || 'Connect to the internet to open a drawer.'}
          </p>
          {!finished && <Button type="button" className="w-full" onClick={() => void drawer.refresh()}>Check again</Button>}
          <Button type="button" variant="outline" className="w-full border-slate-600 bg-transparent text-white hover:bg-slate-800 hover:text-white" onClick={() => void signOut()}>
            Back to sign-in
          </Button>
        </div>
      </div>
    );
  }
  if (!drawer.session) return <div className="grid min-h-screen place-items-center bg-slate-950 p-6 text-white">
    <form className="w-full max-w-sm space-y-5 rounded-2xl bg-slate-900 p-6 shadow-xl" onSubmit={event => { event.preventDefault(); void submitOpening(); }}>
      <div><h1 className="text-2xl font-bold">Open cash drawer</h1><p className="mt-1 text-sm text-slate-400">Count the cash in the drawer and enter the amount to start taking sales.</p></div>
      {drawer.assignedOpeningCash !== null && (
        <p className="rounded-lg bg-slate-800 p-3 text-sm">Assigned opening cash <strong>{formatCash(drawer.assignedOpeningCash)}</strong></p>
      )}
      <div className="space-y-2"><Label htmlFor="opening-cash">Opening cash</Label><Input id="opening-cash" inputMode="decimal" value={opening} onChange={event => { if (isNumberDraft(event.target.value)) setOpening(event.target.value); }} required disabled={busy} className="bg-white text-slate-950" /></div>
      {openingMismatch && <p role="status" className="text-sm text-amber-300">The cash you enter must match the assigned opening amount.</p>}
      {(error || drawer.error) && <p className="text-sm text-red-400">{error || drawer.error}</p>}
      <RegisterKeypad label="Opening cash" onKey={key => setOpening(value => editNumberDraft(value, key))}
        onClear={() => setOpening('')} digitsDisabled={busy} confirmDisabled={!canOpenDrawer}
        confirmLabel={busy ? 'Opening…' : 'Start session'} onConfirm={() => void submitOpening()} />
      <Button type="button" variant="outline" className="w-full border-slate-600 bg-transparent text-white hover:bg-slate-800 hover:text-white" disabled={busy} onClick={() => void signOut()}>
        Back to sign-in
      </Button>
    </form>
  </div>;
  if (drawer.session.terminal_id !== drawer.terminalId) return <div className="grid min-h-screen place-items-center bg-slate-950 p-6 text-white"><div className="max-w-md rounded-2xl bg-slate-900 p-6"><h1 className="text-xl font-bold">Session active on another terminal</h1><p className="mt-2 text-slate-300">Close that drawer first, or ask a Manager or Administrator to reconcile the interrupted session.</p></div></div>;

  const selectAction = (nextAction: typeof action) => {
    setAction(nextAction);
    setError(null);
    setAmount('');
    setReason('');
    setPayoutEmployee('other');
    if (nextAction === 'credit_payment') {
      setCustomerId('');
      setCollectionMethod('cash');
    }
    if (nextAction !== 'close') return;

    setCounts({});
    setActiveDenomination(undefined);
    setExpected(null);
    setExpectedUnavailable(false);
    void drawer.expectedCash().then(setExpected, () => setExpectedUnavailable(true));
  };

  const employeePayout = action === 'cash_out' && payoutEmployee !== 'other' && payoutEmployee !== 'gift';
  const canSubmit = !busy && (action === 'close' ? !!counted :
    isNumberDraft(amount) && Number(amount) > 0 && (action === 'credit_payment'
      ? !customersError && payableCustomers.some(customer => customer.id === customerId)
      : employeePayout
        ? !employeesError && payoutEmployees.some(employee => employee.id === payoutEmployee)
        : (action === 'cash_out' && payoutEmployee === 'gift') || !!reason.trim()));
  const submit = async () => {
    if (!canSubmit || submitting.current) return;
    submitting.current = true;
    setBusy(true); setError(null);
    try {
      if (action === 'close') {
        if (!counted) throw new Error('Enter how many notes and coins you counted.');
        await withPOSQueueLock(async () => {
          const pending = await listPOSOperations();
          if (pending.some(operation => operation.cashierId === profile?.id &&
            (!operation.cashierSessionId || operation.cashierSessionId === drawer.session?.id))) {
            throw new Error('Resolve the transactions waiting to sync before closing this drawer.');
          }
          await drawer.close(counted.counts);
        });
      }
      else if (dailyDrawer && drawerNeedsClosing(drawer.session)) {
        throw new Error('Close the previous day’s drawer before recording cash movements.');
      }
      else if (action === 'credit_payment') {
        if (!navigator.onLine) throw new Error('Reconnect to record a credit payment.');
        const fingerprint = JSON.stringify([drawer.session.id, customerId, Number(amount), collectionMethod, reason.trim()]);
        if (collection.current?.fingerprint !== fingerprint) collection.current = { fingerprint, id: crypto.randomUUID() };
        await drawer.collectCredit(customerId, Number(amount), collectionMethod, reason.trim(), collection.current.id);
        collection.current = null;
        setCollectionMethod('cash');
        void queryClient.invalidateQueries({ queryKey: customersQueryKey, refetchType: 'none' });
        void queryClient.invalidateQueries({ queryKey: ['pos-customer-history', drawer.session.id, customerId, 'payments'] });
        toast({ title: 'Credit payment recorded', description: formatCash(Number(amount)) });
      }
      else if (employeePayout) {
        const fingerprint = JSON.stringify([drawer.session.id, payoutEmployee, Number(amount), reason.trim()]);
        if (salaryPayout.current?.fingerprint !== fingerprint) salaryPayout.current = { fingerprint, id: crypto.randomUUID() };
        const { error: payoutError } = await supabase.rpc('record_employee_cash_payout', {
          p_id: salaryPayout.current.id, p_employee: payoutEmployee, p_session_id: drawer.session.id,
          p_terminal_id: drawer.terminalId, p_amount: Number(amount), p_note: reason.trim(),
        });
        if (payoutError) throw payoutError;
        salaryPayout.current = null;
        setPayoutEmployee('other');
        toast({ title: 'Salary payout recorded', description: 'The amount has been deducted from the employee’s remaining salary balance.' });
      }
      else await drawer.moveCash(action, Number(amount), action === 'cash_out' && payoutEmployee === 'gift' ? 'Gift' : reason);
      setDrawerPanelOpen(false); setAmount(''); setReason(''); setExpected(null); setCustomerId(''); setPayoutEmployee('other');
    } catch (err) { setError(message(err)); } finally { submitting.current = false; setBusy(false); }
  };
  const updateCount = (denomination: string, count: string) => {
    if (isNumberDraft(count, true)) setCounts(previous => ({ ...previous, [denomination]: count }));
  };
  const closeOpen = drawerPanelOpen && action === 'close';

  const customerLoadError = customersError && (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600">
      <span>{message(customersError)}</span>
      <Button type="button" size="sm" variant="outline" disabled={loadingCustomers || busy} onClick={() => void reloadCustomers()}>Try again</Button>
    </div>
  );

  const panel: RegisterDrawerPanel | null = drawerPanelOpen && action !== 'close' ? {
    action,
    label: action === 'credit_payment' ? 'Customer credit payment' : action === 'cash_in' ? 'Cash in' : 'Cash out',
    field: { label: action === 'credit_payment' ? 'Payment amount' : 'Drawer amount', value: amount, onChange: setAmount },
    confirmLabel: action === 'credit_payment' ? 'Record payment' : 'Record movement',
    canSubmit,
    busy,
    submit: () => void submit(),
    close: () => { if (!busy) setDrawerPanelOpen(false); },
    content: (
      <>
        <div className="grid gap-2 sm:grid-cols-2">
          {action === 'credit_payment' && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="drawer-customer">Customer</Label>
                <Select value={customerId} onValueChange={setCustomerId} disabled={busy || !!customersError || !payableCustomers.length}>
                  <SelectTrigger id="drawer-customer"><SelectValue placeholder={loadingCustomers ? 'Loading customers...' : 'Select customer'} /></SelectTrigger>
                  <SelectContent>{payableCustomers.map(customer => <SelectItem key={customer.id} value={customer.id}>{customer.name} ({formatCash(Number(customer.outstanding_balance))})</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="drawer-method">Payment method</Label>
                <Select value={collectionMethod} onValueChange={(method: typeof collectionMethod) => setCollectionMethod(method)} disabled={busy}>
                  <SelectTrigger id="drawer-method"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cash">Cash</SelectItem>
                    {posCardTerminals.map(terminal => <SelectItem key={terminal.method} value={terminal.method}>{terminal.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </>
          )}
          <div className="space-y-1">
            <Label htmlFor="cash-drawer-amount">Amount</Label>
            <Input id="cash-drawer-amount" inputMode="decimal" value={amount} disabled={busy}
              onChange={event => { if (isNumberDraft(event.target.value)) setAmount(event.target.value); }} />
          </div>
          <div className="space-y-1">
            {action === 'cash_out' && <div className="space-y-1.5 pb-2">
              <Label htmlFor="payout-reason">Reason</Label>
              <Select value={payoutEmployee} onValueChange={employee => { setPayoutEmployee(employee); setReason(''); }} disabled={busy}>
                <SelectTrigger id="payout-reason"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="other">Other reason</SelectItem>
                  {payoutEmployees.map(employee => <SelectItem key={employee.id} value={employee.id}>
                    {employee.full_name} ({employee.role === 'manager' ? 'Manager' : 'Staff'})
                  </SelectItem>)}
                  <SelectItem value="gift">Gift</SelectItem>
                </SelectContent>
              </Select>
              {loadingEmployees && <p role="status" className="text-sm text-muted-foreground">Loading employees…</p>}
              {employeesError && <div role="alert" className="text-sm text-red-600">
                <p>Employee options could not be loaded.</p>
                <Button type="button" variant="outline" size="sm" disabled={loadingEmployees} onClick={() => void reloadEmployees()}>Retry</Button>
              </div>}
              {employeePayout && <p className="text-sm text-muted-foreground">Deducted from this employee’s remaining salary balance.</p>}
            </div>}
            {(action !== 'cash_out' || payoutEmployee === 'other') && <>
              <Label htmlFor="cash-drawer-reason">{action === 'credit_payment' ? 'Note (optional)' : action === 'cash_out' ? 'Other reason' : 'Reason'}</Label>
              <Input id="cash-drawer-reason" value={reason} disabled={busy} onChange={event => setReason(event.target.value)} />
            </>}
          </div>
        </div>
        {action === 'credit_payment' && (customerLoadError || (!loadingCustomers && !payableCustomers.length && (
          <p role="status" className="text-sm text-muted-foreground">No customers with an outstanding balance.</p>
        )))}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      </>
    ),
  } : null;

  const openMovement = (nextAction: 'cash_in' | 'cash_out' | 'credit_payment', beforeOpen: () => void) => {
    beforeOpen();
    if (!drawerPanelOpen || action !== nextAction) selectAction(nextAction);
    setDrawerPanelOpen(true);
  };

  return <><Dialog open={lookupOpen} onOpenChange={open => {
    setLookupOpen(open);
    if (!open) {
      setCustomerSearch('');
      setLookupCustomerId(null);
    }
  }}>
    {children((closeDisabled, beforeOpen, paymentDisabled) => ({
      payIn: (
        <Button type="button" variant="outline" disabled={drawer.needsClosing || busy}
          aria-pressed={drawerPanelOpen && action === 'cash_in'} title="Record cash in"
          onClick={() => openMovement('cash_in', beforeOpen)}>
          PAYIN
        </Button>
      ),
      payOut: (
        <Button type="button" variant="outline" disabled={drawer.needsClosing || busy}
          aria-pressed={drawerPanelOpen && action === 'cash_out'} title="Record cash out"
          onClick={() => openMovement('cash_out', beforeOpen)}>
          PAYOUT
        </Button>
      ),
      customerLookup: (
        <DialogTrigger asChild>
          <Button type="button" variant="outline" disabled={busy} title="Look up customer balances and invoices">
            CUSTLUK
          </Button>
        </DialogTrigger>
      ),
      customerPayment: (
        <Button type="button" variant="outline" disabled={drawer.needsClosing || busy || paymentDisabled}
          aria-haspopup="dialog" aria-expanded={drawerPanelOpen && action === 'credit_payment'} title="Record a customer credit payment"
          onClick={() => openMovement('credit_payment', beforeOpen)}>
          CSTPAY
        </Button>
      ),
      closeDrawer: (
        <Button ref={closeDrawerButton} type="button" variant="outline" disabled={closeDisabled || busy}
          className="register-close-drawer col-span-2"
          aria-haspopup="dialog" aria-expanded={closeOpen}
          title={closeDisabled ? 'Complete, hold, or clear the current bill before closing.' : undefined}
          onClick={() => {
            beforeOpen();
            if (!drawerPanelOpen || action !== 'close') selectAction('close');
            setDrawerPanelOpen(true);
          }}>
          Close Drawer
        </Button>
      ),
    }), drawer.needsClosing, panel)}
    <DialogContent className={`flex max-h-[90dvh] w-[calc(100%-2rem)] flex-col ${lookupCustomer ? 'max-w-3xl' : 'max-w-xl'}`}>
      <DialogHeader>
        <DialogTitle>{lookupCustomer?.name ?? 'Credit customers'}</DialogTitle>
        <DialogDescription>{lookupCustomer
          ? 'Outstanding balance ' + formatCash(Number(lookupCustomer.outstanding_balance))
          : 'Select a customer to view their invoices and credit payments.'}</DialogDescription>
      </DialogHeader>
      {lookupCustomer ? (
        <>
          <Button type="button" variant="outline" size="sm" className="self-start" autoFocus
            onClick={() => setLookupCustomerId(null)}>Back to customers</Button>
          <CustomerLookupHistory key={lookupCustomer.id} customerId={lookupCustomer.id} sessionId={drawer.session.id} />
        </>
      ) : (
        <>
          <div className="space-y-1.5">
            <Label htmlFor="credit-customer-search">Search by name</Label>
            <Input id="credit-customer-search" autoFocus value={customerSearch} onChange={event => setCustomerSearch(event.target.value)} />
          </div>
          {customerLoadError || (loadingCustomers ? <p role="status" className="text-sm">Loading customer balances…</p>
            : matchingCustomers.length ? (
              <ul className="min-h-0 divide-y overflow-y-auto rounded-lg border">
                {matchingCustomers.map(customer => (
                  <li key={customer.id}>
                    <Button type="button" variant="ghost"
                      className="h-auto min-h-12 w-full justify-between gap-3 whitespace-normal rounded-none px-3 py-2 text-left"
                      onClick={() => setLookupCustomerId(customer.id)}>
                      <span>{customer.name}</span>
                      <span className="shrink-0 text-right tabular-nums">{formatCash(Number(customer.outstanding_balance))}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted-foreground">{customers.length ? 'No matching customers.' : 'No active credit customers.'}</p>)}
        </>
      )}
    </DialogContent>
  </Dialog>
    <Dialog open={closeOpen} onOpenChange={open => { if (!open && !busy) setDrawerPanelOpen(false); }}>
      <DialogContent
        className="!inset-0 !flex h-dvh !max-w-none !translate-x-0 !translate-y-0 flex-col !gap-0 overflow-hidden !rounded-none !border-0 bg-slate-50 !p-0 print:hidden [&>button]:hidden"
        onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}
        onOpenAutoFocus={event => {
          if (closeDrawerTitle.current) {
            event.preventDefault();
            closeDrawerTitle.current.focus();
          }
        }}
        onCloseAutoFocus={event => {
          if (closeDrawerButton.current) {
            event.preventDefault();
            closeDrawerButton.current.focus();
          }
        }}
      >
        <header className="shrink-0 border-b border-indigo-100 bg-white">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6 sm:py-5">
            <DialogHeader className="text-left">
              <DialogTitle ref={closeDrawerTitle} tabIndex={-1} className="text-xl focus:outline-none sm:text-2xl">Close cash drawer</DialogTitle>
              <DialogDescription>
                Count the notes and coins in the drawer.
                {dailyDrawer && !drawer.needsClosing && ' Closing ends your sales for today.'}
              </DialogDescription>
            </DialogHeader>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto grid max-w-6xl items-start gap-4 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
            <section className="space-y-4 rounded-2xl border border-indigo-100 bg-white p-4 sm:p-5" aria-labelledby="close-drawer-count">
              <dl className="grid grid-cols-2 gap-3 rounded-lg bg-indigo-50 p-3 text-sm sm:grid-cols-3" aria-live="polite">
                <div><dt>Expected cash</dt><dd className="font-semibold">{expected === null ? expectedUnavailable ? 'Unavailable' : 'Loading…' : formatCash(expected)}</dd></div>
                <div><dt>Counted cash</dt><dd className="font-semibold">{formatCash(counted?.total ?? null)}</dd></div>
                {difference !== null && <div><dt>{difference < 0 ? 'Shortage' : difference > 0 ? 'Overage' : 'Difference'}</dt><dd className="font-semibold">{formatCash(Math.abs(difference))}</dd></div>}
              </dl>
              <div>
                <h2 id="close-drawer-count" className="font-semibold text-slate-900">Denomination counts</h2>
                <p className="text-sm text-muted-foreground">Select a denomination to enter its count. Enter zero for an empty drawer.</p>
              </div>
              <CashDenominationFields counts={counts} onChange={updateCount} disabled={busy}
                selectedValue={activeDenomination} onSelect={setActiveDenomination} />
              {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            </section>
            <RegisterKeypad
              label={activeDenomination ? 'Count Rs ' + activeDenomination : 'Select a denomination'}
              integerOnly digitsDisabled={busy || !activeDenomination}
              onKey={key => {
                if (activeDenomination) updateCount(activeDenomination, editNumberDraft(counts[activeDenomination] ?? '', key, true));
              }}
              onClear={() => { if (activeDenomination) updateCount(activeDenomination, ''); }}
            />
          </div>
        </div>
        <footer className="shrink-0 border-t border-indigo-100 bg-white">
          <div className="mx-auto flex max-w-6xl justify-end gap-3 p-4 sm:px-6">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setDrawerPanelOpen(false)}>Cancel</Button>
            <Button type="button" disabled={!canSubmit} onClick={() => void submit()}>{busy ? 'Closing…' : 'Close session'}</Button>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  </>;
}
