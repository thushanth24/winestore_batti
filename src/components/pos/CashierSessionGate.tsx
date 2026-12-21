import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { useCashierSession } from '@/hooks/useCashierSession';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { WalletCards } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { listPOSOperations, withPOSQueueLock } from '@/lib/offlinePos';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

const message = (error: unknown) => error instanceof Error ? error.message : String((error as { message?: string })?.message || error);

export function CashierSessionGate({ children }: { children: (cashDrawerAction: (disabled: boolean) => React.ReactNode) => React.ReactNode }) {
  const { profile, signOut } = useAuth();
  const drawer = useCashierSession(profile?.id);
  const [opening, setOpening] = useState('');
  const [dialog, setDialog] = useState(false);
  const [action, setAction] = useState<'cash_in' | 'cash_out' | 'credit_payment' | 'close'>('cash_in');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [expected, setExpected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customers,setCustomers]=useState<Array<{id:string;name:string;outstanding_balance:number}>>([]);
  const [customerId,setCustomerId]=useState('');
  const [collectionMethod, setCollectionMethod] = useState<'cash' | 'seylan' | 'dfcc'>('cash');
  const collection = useRef<{ fingerprint: string; id: string } | null>(null);
  const submitting = useRef(false);
  useEffect(()=>{if(dialog&&navigator.onLine)void supabase.from('credit_customers').select('id,name,outstanding_balance').eq('is_active',true).gt('outstanding_balance',0).order('name').then(({data})=>setCustomers((data||[]) as Array<{id:string;name:string;outstanding_balance:number}>));},[dialog]);

  if (drawer.loading) return <div className="grid min-h-screen place-items-center bg-slate-950 text-white">Loading Cashier session…</div>;
  if (!drawer.session) return <div className="grid min-h-screen place-items-center bg-slate-950 p-6 text-white">
    <form className="w-full max-w-sm space-y-5 rounded-2xl bg-slate-900 p-6 shadow-xl" onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError(null);
      try { await drawer.open(Number(opening)); } catch (err) { setError(message(err)); } finally { setBusy(false); }
    }}>
      <div><h1 className="text-2xl font-bold">Open cash drawer</h1><p className="mt-1 text-sm text-slate-400">Enter the cash physically available before taking the first sale.</p></div>
      <div className="space-y-2"><Label htmlFor="opening-cash">Opening cash</Label><Input id="opening-cash" type="number" min="0" step="0.01" value={opening} onChange={e => setOpening(e.target.value)} required className="bg-white text-slate-950" /></div>
      {(error || drawer.error) && <p className="text-sm text-red-400">{error || drawer.error}</p>}
      <Button className="w-full" disabled={busy}>{busy ? 'Opening…' : 'Start session'}</Button>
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
    setExpected(null);
    void drawer.expectedCash().then(setExpected, () => setExpected(null));
  };

  const submit = async () => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true); setError(null);
    try {
      if (action === 'close') {
        await withPOSQueueLock(async () => {
          const pending = await listPOSOperations();
          if (pending.some(operation => operation.cashierId === profile?.id &&
            (!operation.cashierSessionId || operation.cashierSessionId === drawer.session?.id))) {
            throw new Error('Resolve the transactions waiting to sync before closing this drawer.');
          }
          await drawer.close(Number(amount));
        });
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
        <Button type="button" variant="outline" className="h-11 gap-2" onClick={() => {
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
    ))}
    <Dialog open={dialog} onOpenChange={open => { if (!busy) setDialog(open); }}><DialogContent>
      <DialogHeader><DialogTitle>Cash Drawer</DialogTitle><DialogDescription>{drawer.session.business_date && <>Business date {drawer.session.business_date}. </>}Record cash movements or credit payments, or count and close your drawer.</DialogDescription></DialogHeader>
      {action !== 'close' && <div className="grid grid-cols-2 gap-2">
        {(['cash_in','cash_out','credit_payment'] as const).map(value => <Button key={value} variant={action===value?'default':'outline'} disabled={busy} onClick={() => selectAction(value)}>{value==='cash_in'?'Cash In':value==='cash_out'?'Cash Out':'Credit Payment'}</Button>)}
      </div>}
      {action==='close' && expected!==null && <div className="rounded-lg bg-slate-100 p-3 text-sm">Expected drawer cash: <strong>Rs {expected.toFixed(2)}</strong></div>}
      <div className="space-y-2"><Label htmlFor="cash-drawer-amount">{action==='close'?'Actual counted cash':'Amount'}</Label><Input id="cash-drawer-amount" type="number" min="0" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)} /></div>
      {action==='credit_payment'&&<div className="space-y-2"><Label>Customer</Label><Select value={customerId} onValueChange={setCustomerId}><SelectTrigger><SelectValue placeholder="Select customer" /></SelectTrigger><SelectContent>{customers.map(customer=><SelectItem key={customer.id} value={customer.id}>{customer.name} · Rs {Number(customer.outstanding_balance).toFixed(2)}</SelectItem>)}</SelectContent></Select></div>}
      {action === 'credit_payment' && <div className="space-y-2"><Label>Payment method</Label><Select value={collectionMethod} onValueChange={(method: typeof collectionMethod) => setCollectionMethod(method)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="cash">Cash</SelectItem><SelectItem value="seylan">Seylan</SelectItem><SelectItem value="dfcc">DFCC</SelectItem></SelectContent></Select></div>}
      {action!=='close' && <div className="space-y-2"><Label>{action === 'credit_payment' ? 'Note (optional)' : 'Reason'}</Label><Input value={reason} onChange={e=>setReason(e.target.value)} /></div>}
      {error && <p className="text-sm text-red-600">{error}</p>}
      <Button disabled={busy || !amount || ((action === 'cash_in' || action === 'cash_out') && !reason.trim()) || (action === 'credit_payment' && (!customerId || Number(amount) <= 0))} onClick={()=>void submit()}>{busy?'Saving…':action==='close'?'Close session':action==='credit_payment'?'Record collection':'Record movement'}</Button>
    </DialogContent></Dialog>
  </>;
}
