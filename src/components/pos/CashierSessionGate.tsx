import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { drawerNeedsClosing, useCashierSession } from '@/hooks/useCashierSession';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { WalletCards } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { listPOSOperations, withPOSQueueLock } from '@/lib/offlinePos';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CashDenominationFields } from '@/components/pos/CashDenominationFields';
import { formatCash, parseCashCount } from '@/lib/dailyCashWorksheet';

const message = (error: unknown) => error instanceof Error ? error.message : String((error as { message?: string })?.message || error);

export function CashierSessionGate({ children }: { children: (cashDrawerAction: (disabled: boolean) => React.ReactNode, needsClosing: boolean) => React.ReactNode }) {
  const { profile, signOut } = useAuth();
  const dailyDrawer = profile?.role === 'staff';
  const drawer = useCashierSession(profile?.id, dailyDrawer);
  const [opening, setOpening] = useState('');
  const [dialog, setDialog] = useState(false);
  const [action, setAction] = useState<'cash_in' | 'cash_out' | 'credit_payment' | 'close'>('cash_in');
  const [amount, setAmount] = useState('');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [expected, setExpected] = useState<number | null>(null);
  const [expectedUnavailable, setExpectedUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customers,setCustomers]=useState<Array<{id:string;name:string;outstanding_balance:number}>>([]);
  const [customerId,setCustomerId]=useState('');
  const [collectionMethod, setCollectionMethod] = useState<'cash' | 'seylan' | 'dfcc'>('cash');
  const collection = useRef<{ fingerprint: string; id: string } | null>(null);
  const submitting = useRef(false);
  const counted = parseCashCount(counts);
  const difference = expected === null || !counted ? null : Math.round((counted.total - expected) * 100) / 100;
  const openingMismatch = opening !== '' && drawer.assignedOpeningCash !== null && Number(opening) !== drawer.assignedOpeningCash;
  useEffect(()=>{if(dialog&&navigator.onLine)void supabase.from('credit_customers').select('id,name,outstanding_balance').eq('is_active',true).gt('outstanding_balance',0).order('name').then(({data})=>setCustomers((data||[]) as Array<{id:string;name:string;outstanding_balance:number}>));},[dialog]);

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
    <form className="w-full max-w-sm space-y-5 rounded-2xl bg-slate-900 p-6 shadow-xl" onSubmit={async event => {
      event.preventDefault();
      if (busy || opening === '' || openingMismatch) return;
      setBusy(true); setError(null);
      try {
        await drawer.open(Number(opening));
        setOpening('');
      } catch (err) { setError(message(err)); } finally { setBusy(false); }
    }}>
      <div><h1 className="text-2xl font-bold">Open cash drawer</h1><p className="mt-1 text-sm text-slate-400">Count the cash in the drawer and enter the amount to start taking sales.</p></div>
      {drawer.assignedOpeningCash !== null && (
        <p className="rounded-lg bg-slate-800 p-3 text-sm">Assigned opening cash <strong>{formatCash(drawer.assignedOpeningCash)}</strong></p>
      )}
      <div className="space-y-2"><Label htmlFor="opening-cash">Opening cash</Label><Input id="opening-cash" type="number" min="0" step="0.01" value={opening} onChange={e => setOpening(e.target.value)} required className="bg-white text-slate-950" /></div>
      {openingMismatch && <p role="status" className="text-sm text-amber-300">The cash you enter must match the assigned opening amount.</p>}
      {(error || drawer.error) && <p className="text-sm text-red-400">{error || drawer.error}</p>}
      <Button className="w-full" disabled={busy || opening === '' || openingMismatch}>{busy ? 'Opening…' : 'Start session'}</Button>
      <Button type="button" variant="outline" className="w-full border-slate-600 bg-transparent text-white hover:bg-slate-800 hover:text-white" disabled={busy} onClick={() => void signOut()}>
        Back to sign-in
      </Button>
    </form>
  </div>;
  if (drawer.session.terminal_id !== drawer.terminalId) return <div className="grid min-h-screen place-items-center bg-slate-950 p-6 text-white"><div className="max-w-md rounded-2xl bg-slate-900 p-6"><h1 className="text-xl font-bold">Session active on another terminal</h1><p className="mt-2 text-slate-300">Close that drawer first, or ask a Manager or Administrator to reconcile the interrupted session.</p></div></div>;

  const selectAction = (nextAction: typeof action) => {
    setAction(nextAction);
    setError(null);
    if (nextAction !== 'close') return;

    setAmount('');
    setCounts({});
    setExpected(null);
    setExpectedUnavailable(false);
    void drawer.expectedCash().then(setExpected, () => setExpectedUnavailable(true));
  };

  const submit = async () => {
    if (submitting.current) return;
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
      }
      else await drawer.moveCash(action, Number(amount), reason);
      setDialog(false); setAmount(''); setReason(''); setExpected(null); setCustomerId('');
    } catch (err) { setError(message(err)); } finally { submitting.current = false; setBusy(false); }
  };
  return <>
    {children(disabled => (
      <>
        <Button type="button" variant="outline" className="h-11 gap-2" disabled={drawer.needsClosing} onClick={() => {
          if (action === 'close') {
            setAmount('');
            selectAction('cash_in');
          }
          setDialog(true);
        }}>
          <WalletCards className="h-4 w-4" />
          Cash Drawer
        </Button>
        <Button type="button" variant="outline" className="h-11" disabled={disabled}
          title={disabled ? 'Complete, hold, or clear the current bill before closing.' : undefined} onClick={() => {
          setDialog(true);
          selectAction('close');
        }}>
          Close Drawer
        </Button>
      </>
    ), drawer.needsClosing)}
    <Dialog open={dialog} onOpenChange={open => { if (!busy) setDialog(open); }}><DialogContent className={action === 'close' ? 'max-h-[90dvh] overflow-y-auto sm:max-w-xl' : undefined}>
      <DialogHeader>
        <DialogTitle>{action === 'close' ? 'Close cash drawer' : 'Cash Drawer'}</DialogTitle>
        <DialogDescription>
          {action === 'close'
            ? dailyDrawer && !drawer.needsClosing
              ? 'Count each note and coin. Closing ends your sales for today.'
              : 'Count each note and coin to close this drawer.'
            : 'Record cash movements or credit payments.'}
        </DialogDescription>
      </DialogHeader>
      {action !== 'close' && <div className="grid grid-cols-2 gap-2">
        {(['cash_in','cash_out','credit_payment'] as const).map(value => <Button key={value} variant={action===value?'default':'outline'} disabled={busy} onClick={() => selectAction(value)}>{value==='cash_in'?'Cash In':value==='cash_out'?'Cash Out':'Credit Payment'}</Button>)}
      </div>}
      {action === 'close' ? <>
        <dl className="grid grid-cols-2 gap-2 rounded-lg bg-slate-100 p-3 text-sm" aria-live="polite">
          <div><dt>Expected cash</dt><dd className="font-semibold">{expected === null ? expectedUnavailable ? 'Unavailable' : 'Loading…' : formatCash(expected)}</dd></div>
          <div><dt>Counted cash</dt><dd className="font-semibold">{formatCash(counted?.total ?? null)}</dd></div>
          {difference !== null && <div className="col-span-2"><dt>{difference < 0 ? 'Shortage' : difference > 0 ? 'Overage' : 'Difference'}</dt><dd className="font-semibold">{formatCash(Math.abs(difference))}</dd></div>}
        </dl>
        <p className="text-sm text-muted-foreground">Leave unused denominations blank. For an empty drawer, enter zero.</p>
        <CashDenominationFields counts={counts} disabled={busy} onChange={(value, count) => setCounts(previous => ({ ...previous, [value]: count }))} />
      </> : <div className="space-y-2"><Label htmlFor="cash-drawer-amount">Amount</Label><Input id="cash-drawer-amount" type="number" min="0" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)} /></div>}
      {action==='credit_payment'&&<div className="space-y-2"><Label>Customer</Label><Select value={customerId} onValueChange={setCustomerId}><SelectTrigger><SelectValue placeholder="Select customer" /></SelectTrigger><SelectContent>{customers.map(customer=><SelectItem key={customer.id} value={customer.id}>{customer.name} · Rs {Number(customer.outstanding_balance).toFixed(2)}</SelectItem>)}</SelectContent></Select></div>}
      {action === 'credit_payment' && <div className="space-y-2"><Label>Payment method</Label><Select value={collectionMethod} onValueChange={(method: typeof collectionMethod) => setCollectionMethod(method)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="cash">Cash</SelectItem><SelectItem value="seylan">Seylan</SelectItem><SelectItem value="dfcc">DFCC</SelectItem></SelectContent></Select></div>}
      {action!=='close' && <div className="space-y-2"><Label htmlFor="cash-drawer-reason">{action === 'credit_payment' ? 'Note (optional)' : 'Reason'}</Label><Input id="cash-drawer-reason" value={reason} onChange={e=>setReason(e.target.value)} /></div>}
      {error && <p className="text-sm text-red-600">{error}</p>}
      <Button disabled={busy || (action === 'close' ? !counted : !amount || (action === 'credit_payment' ? !customerId || Number(amount) <= 0 : !reason.trim()))} onClick={()=>void submit()}>{busy?'Saving…':action==='close'?'Close session':action==='credit_payment'?'Record collection':'Record movement'}</Button>
    </DialogContent></Dialog>
  </>;
}
