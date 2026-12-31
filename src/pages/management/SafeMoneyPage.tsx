import { useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { DashboardFormRows } from '@/components/layout/DashboardFormRows';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PaginationControls } from '@/components/ui/PaginationControls';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { usePageSize } from '@/hooks/usePageSize';
import { supabase } from '@/integrations/supabase/client';

type Direction = 'deposit' | 'withdrawal';
type Draft = { id: string; description: string; amount: string };
type Entry = { id: string; entry_date: string; description: string; amount: number; day_closing_date?: string | null };
type SafeDay = {
  date: string;
  opening_cash: number;
  deposits: number;
  withdrawals: number;
  expected_cash: number;
  counted_cash: number | null;
  difference: number | null;
  counted_at: string | null;
  close_blocker?: string | null;
};

const maxAmount = 999999999999.99;
const currency = new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR' });
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Colombo' }).format(new Date());
const newDraft = (): Draft => ({ id: crypto.randomUUID(), description: '', amount: '' });
const validAmount = (value: string) => /^\d*(?:\.\d{1,2})?$/.test(value) && Number(value) > 0 && Number(value) <= maxAmount;
const validSafeCount = (value: string) => /^\d{1,12}(?:\.\d{1,2})?$/.test(value) && Number(value) <= maxAmount;

function SafeMovements({ direction, active, readOnly }: { direction: Direction; active: boolean; readOnly: boolean }) {
  const deposit = direction === 'deposit';
  const [date, setDate] = useState(today);
  const [drafts, setDrafts] = useState(() => [newDraft()]);
  const [filterDate, setFilterDate] = useState('');
  const [page, setPage] = useState(1);
  const historySize = usePageSize(10, () => setPage(1));
  const historyPageSize = historySize.pageSize;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Entry | null>(null);
  const [editError, setEditError] = useState('');
  const pending = useRef<{ fingerprint: string; ids: string[] } | null>(null);
  const submitting = useRef(false);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { profile } = useAuth();
  const canRead = profile?.is_active && (profile.role === 'manager' || profile.role === 'admin');
  const canEdit = !readOnly && canRead && profile.role === 'manager';
  const historyKey = ['safe-money', profile?.id, profile?.role, direction];

  const history = useQuery({
    queryKey: [...historyKey, filterDate, page, historyPageSize],
    enabled: active && Boolean(canRead),
    queryFn: async ({ signal }) => {
      if (!canRead) throw new Error('Safe Money is available to managers and admins.');
      const from = (page - 1) * historyPageSize;
      const loadEntries = (columns: string) => {
        const request = supabase.from('safe_money_entries').select(columns, { count: 'exact' }).eq('direction', direction);
        if (filterDate) request.eq('entry_date', filterDate);
        return request.order('entry_date', { ascending: false }).order('created_at', { ascending: false }).order('id', { ascending: false })
          .range(from, from + historyPageSize - 1).abortSignal(signal).overrideTypes<Entry[], { merge: false }>();
      };
      const columns = 'id,entry_date,description,amount';
      const result = await loadEntries(`${columns},day_closing_date`);
      const { data, count, error } = result.error?.code === '42703' ? await loadEntries(columns) : result;
      if (error) throw error;
      return { rows: data ?? [], totalPages: Math.ceil((count ?? 0) / historyPageSize) };
    },
  });

  function updateDraft(id: string, field: 'description' | 'amount', value: string) {
    setError('');
    setDrafts(rows => rows.map(row => row.id === id ? { ...row, [field]: value } : row));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !canEdit) return;
    setError('');
    const rows = drafts.map(row => ({ description: row.description.trim(), amount: row.amount.trim() }))
      .filter(row => row.description || row.amount);
    if (!rows.length || rows.some(row => !row.description || !validAmount(row.amount))) {
      setError('Enter a description and an amount greater than zero for each entry.');
      return;
    }
    const entries = rows.map(row => ({ ...row, direction, entry_date: date }));
    const fingerprint = JSON.stringify(entries);
    if (pending.current?.fingerprint !== fingerprint) {
      pending.current = { fingerprint, ids: entries.map(() => crypto.randomUUID()) };
    }
    const ids = pending.current.ids;
    submitting.current = true;
    setBusy(true);
    try {
      const { error: failure } = await supabase.from('safe_money_entries').upsert(
        entries.map((entry, index) => ({ ...entry, id: ids[index] })),
        { onConflict: 'id', ignoreDuplicates: true },
      );
      if (failure) throw failure;
      pending.current = null;
      setDrafts([newDraft()]);
      setPage(1);
      void queryClient.invalidateQueries({ queryKey: historyKey });
      toast({ title: deposit ? 'Safe deposit recorded' : 'Safe withdrawal recorded' });
    } catch (failure) {
      setError((failure as { message?: string })?.message ?? 'The safe entry could not be saved.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !canEdit || submitting.current) return;
    setEditError('');
    const data = new FormData(event.currentTarget);
    const entryDate = String(data.get('date') ?? '');
    const description = String(data.get('description') ?? '').trim();
    const amount = String(data.get('amount') ?? '').trim();
    if (!entryDate || !description || !validAmount(amount)) {
      setEditError('Enter a date, description, and amount greater than zero.');
      return;
    }

    submitting.current = true;
    setBusy(true);
    try {
      const { data: updated, error: failure } = await supabase.from('safe_money_entries')
        .update({ entry_date: entryDate, description, amount })
        .eq('id', editing.id).eq('entry_date', editing.entry_date)
        .eq('description', editing.description).eq('amount', editing.amount)
        .select('id').maybeSingle();
      if (failure) throw failure;
      void queryClient.invalidateQueries({ queryKey: historyKey });
      if (!updated) {
        setEditError('This entry was changed. Reopen it to see the latest details.');
        return;
      }
      setEditing(null);
      setPage(1);
      toast({ title: deposit ? 'Safe deposit updated' : 'Safe withdrawal updated' });
    } catch (failure) {
      setEditError((failure as { message?: string })?.message ?? 'The safe entry could not be updated.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const totalPages = history.data?.totalPages ?? 0;
  return <div className={`grid min-w-0 gap-4 ${canEdit ? 'xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]' : ''}`}>
    {canEdit && <Card>
      <CardHeader><CardTitle className="text-lg">{deposit ? 'Record deposits' : 'Record withdrawals'}</CardTitle></CardHeader>
      <CardContent>
        <form onSubmit={save}>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <Label className="grid max-w-48 gap-1.5">Date
              <Input type="date" value={date} onChange={event => setDate(event.target.value)} required />
            </Label>
            <DashboardFormRows rows={drafts} pageSize={4} rowKey={row => row.id}>
              {(row, index) => <div className="grid grid-cols-[minmax(0,1fr)_minmax(5rem,8rem)_auto] items-end gap-2">
                <Label className="grid min-w-0 gap-1.5">Description
                  <Input aria-label={`Description for ${direction} ${index + 1}`} value={row.description} maxLength={500}
                    onChange={event => updateDraft(row.id, 'description', event.target.value)} />
                </Label>
                <Label className="grid min-w-0 gap-1.5">Amount (Rs)
                  <Input aria-label={`Amount for ${direction} ${index + 1}`} type="number" inputMode="decimal"
                    step="0.01" min="0.01" max={maxAmount} value={row.amount}
                    onChange={event => updateDraft(row.id, 'amount', event.target.value)} />
                </Label>
                <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${direction} ${index + 1}`} disabled={drafts.length === 1}
                  onClick={() => setDrafts(rows => rows.filter(entry => entry.id !== row.id))}><Trash2 className="size-4" /></Button>
              </div>}
            </DashboardFormRows>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={() => setDrafts(rows => [...rows, newDraft()])}><Plus className="mr-1 size-4" />Add row</Button>
              <Button type="submit">{busy ? 'Saving…' : 'Save entries'}</Button>
            </div>
          </fieldset>
        </form>
      </CardContent>
    </Card>}
    <Card className="min-w-0">
      <CardHeader className="flex flex-wrap gap-2 sm:flex-row sm:items-end sm:justify-between">
        <CardTitle className="text-lg">{deposit ? 'Deposit history' : 'Withdrawal history'}</CardTitle>
        <Label className="grid min-w-0 gap-1.5">Filter by date
          <Input type="date" value={filterDate} onChange={event => { setFilterDate(event.target.value); setPage(1); }} />
        </Label>
      </CardHeader>
      <CardContent className="space-y-3">
        {history.isPending ? <p role="status" className="text-sm">Loading entries…</p>
          : history.isError ? <div role="alert" className="text-sm text-destructive">
            Could not load safe entries. <Button type="button" variant="link" onClick={() => void history.refetch()}>Retry</Button>
          </div>
            : history.data?.rows.length ? <>
              <Table>
                <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Description</TableHead><TableHead className="text-right">Amount</TableHead>
                  {canEdit && <TableHead><span className="sr-only">Actions</span></TableHead>}
                </TableRow></TableHeader>
                <TableBody>{history.data.rows.map(row => <TableRow key={row.id}>
                  <TableCell className="whitespace-nowrap">{row.entry_date}</TableCell>
                  <TableCell className="min-w-24 break-words">{row.description}</TableCell>
                  <TableCell className="whitespace-nowrap text-right tabular-nums">{currency.format(Number(row.amount))}</TableCell>
                  {canEdit && <TableCell className="pr-2 text-right">
                    {row.day_closing_date ? <span className="whitespace-nowrap text-xs text-muted-foreground">From Day Closing</span>
                      : <Button type="button" variant="ghost" size="icon" aria-label={`Edit ${direction}: ${row.description}`} disabled={busy}
                        onClick={() => { setEditing(row); setEditError(''); }}><Pencil className="size-4" /></Button>}
                  </TableCell>}
                </TableRow>)}</TableBody>
              </Table>
              <PaginationControls currentPage={page} onPageChange={setPage} totalPages={totalPages}
                canGoPrevious={page > 1} canGoNext={page < totalPages} sizeControl={historySize} compact />
            </> : <p className="text-sm text-muted-foreground">No safe {direction}s {filterDate ? 'on this date.' : 'recorded yet.'}</p>}
      </CardContent>
    </Card>
    {canEdit && <Dialog open={editing !== null} onOpenChange={open => { if (!open && !busy) setEditing(null); }}>
      {editing && <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{deposit ? 'Edit safe deposit' : 'Edit safe withdrawal'}</DialogTitle>
          <DialogDescription>Update the date, description, or amount.</DialogDescription>
        </DialogHeader>
        <form onSubmit={saveEdit}>
          <fieldset disabled={busy} className="space-y-4">
            <Label className="grid gap-1.5">Date<Input name="date" type="date" defaultValue={editing.entry_date} required /></Label>
            <Label className="grid gap-1.5">Description<Input name="description" defaultValue={editing.description} maxLength={500} required /></Label>
            <Label className="grid gap-1.5">Amount (Rs)
              <Input name="amount" type="number" inputMode="decimal" min="0.01" max={maxAmount} step="0.01" defaultValue={editing.amount} required />
            </Label>
            {editError && <p role="alert" className="text-sm text-destructive">{editError}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
              <Button type="submit">{busy ? 'Saving…' : 'Save changes'}</Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>}
    </Dialog>}
  </div>;
}

function SafeDayClosing({ active, readOnly }: { active: boolean; readOnly: boolean }) {
  const { profile } = useAuth();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [date, setDate] = useState(today);
  const [countedCash, setCountedCash] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canRead = profile?.is_active && (profile.role === 'manager' || profile.role === 'admin');
  const canClose = canRead && !readOnly && profile.role === 'manager';
  const queryKey = ['safe-money', profile?.id, profile?.role, 'safe-day', date];
  const day = useQuery({
    queryKey,
    enabled: active && Boolean(canRead),
    queryFn: async ({ signal }) => {
      const { data, error: failure } = await supabase.rpc('get_safe_cash_day', { p_date: date }).abortSignal(signal);
      if (failure) throw failure;
      return data as SafeDay;
    },
  });
  const summary = day.data;
  const closed = Boolean(summary?.counted_at);
  const difference = summary && validSafeCount(countedCash)
    ? (Math.round(Number(countedCash) * 100) - Math.round(summary.expected_cash * 100)) / 100 : null;

  async function closeSafeDay() {
    if (busy || !canClose || !summary || closed || summary.close_blocker || !validSafeCount(countedCash)) return;
    setBusy(true);
    setError('');
    try {
      const { data, error: failure } = await supabase.rpc('close_safe_cash_day', {
        p_date: date, p_counted_cash: Number(countedCash), p_expected_safe_cash: summary.expected_cash,
      });
      if (failure) throw failure;
      queryClient.setQueryData(queryKey, data as SafeDay);
      setConfirmOpen(false);
      setCountedCash('');
      toast({ title: 'Safe day closed' });
    } catch (failure) {
      const message = (failure as { message?: string })?.message ?? 'Could not close the safe day.';
      setError(message);
      if (message.startsWith('Safe cash has changed.')) {
        setConfirmOpen(false);
        void day.refetch();
      }
    } finally {
      setBusy(false);
    }
  }

  return <Card className="max-w-3xl">
    <CardHeader className="flex flex-wrap gap-3 sm:flex-row sm:items-end sm:justify-between">
      <CardTitle className="text-lg">Safe cash closing</CardTitle>
      <Label className="grid gap-1.5">Safe date
        <Input type="date" value={date} max={today()} disabled={busy} onChange={event => {
          if (!event.target.value || event.target.value > today()) return;
          setDate(event.target.value);
          setCountedCash('');
          setError('');
        }} />
      </Label>
    </CardHeader>
    <CardContent className="space-y-4">
      {day.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading safe cash…</p>
        : day.isError ? <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className="text-sm text-destructive">Could not load safe cash.</p>
          <Button type="button" variant="outline" onClick={() => void day.refetch()}>Retry</Button>
        </div> : summary && <>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            {([
              ['Opening safe cash', summary.opening_cash], ['Deposits', summary.deposits],
              ['Withdrawals', summary.withdrawals], ['Expected safe cash', summary.expected_cash],
              ...(closed ? [['Final safe cash', summary.counted_cash], ['Difference', summary.difference]] : []),
            ] as [string, number | null][]).map(([label, amount]) => <div key={label}>
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="font-semibold tabular-nums">{amount === null ? 'Unrecorded' : currency.format(amount)}</dd>
            </div>)}
          </dl>
          {closed && <p className="text-sm font-medium text-emerald-800" role="status">Safe day closed</p>}
          {summary.close_blocker && <p className="text-sm text-muted-foreground">{summary.close_blocker}</p>}
          {canClose && !closed && !summary.close_blocker && <form className="space-y-3" onSubmit={event => {
            event.preventDefault();
            if (!validSafeCount(countedCash)) return;
            setError('');
            setConfirmOpen(true);
          }}>
            <Label className="grid max-w-xs gap-1.5">Counted safe cash (Rs)
              <Input type="number" inputMode="decimal" min="0" max={maxAmount} step="0.01" value={countedCash} required
                disabled={busy} onChange={event => setCountedCash(event.target.value)} />
            </Label>
            {difference !== null && <p aria-live="polite" className="text-sm">Difference <strong>{currency.format(difference)}</strong></p>}
            <p className="text-sm text-muted-foreground">Record all deposits and withdrawals for this date before closing the safe.</p>
            <Button type="submit" disabled={busy || day.isFetching || !validSafeCount(countedCash)}>Close safe day</Button>
          </form>}
        </>}
      {error && !confirmOpen && <p className="text-sm text-destructive" role="alert">{error}</p>}
    </CardContent>
    <Dialog open={confirmOpen} onOpenChange={open => { if (!busy) setConfirmOpen(open); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Close safe cash for {date}?</DialogTitle>
          <DialogDescription>Finalize the safe count of {currency.format(Number(countedCash))}. Further deposits or withdrawals cannot be posted to this safe date.</DialogDescription>
        </DialogHeader>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmOpen(false)}>Cancel</Button>
          <Button type="button" disabled={busy} onClick={() => void closeSafeDay()}>{busy ? 'Closing…' : 'Confirm safe close'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </Card>;
}

export default function SafeMoneyPage({ readOnly = false }: { readOnly?: boolean }) {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab');
  const active = tab === 'withdrawal' || tab === 'closing' ? tab : 'deposit';
  const { profile } = useAuth();
  return <section className="space-y-4">
    <header className="space-y-1">
      <h1 className="text-2xl font-semibold">Safe Money</h1>
      <p className="text-sm text-muted-foreground">{readOnly || profile?.role === 'admin' ? 'View deposits and withdrawals for the shared safe.' : 'Record deposits and withdrawals for the shared safe.'}</p>
    </header>
    <Tabs value={active} onValueChange={tab => setParams({ tab }, { replace: true })}>
      <TabsList className="h-auto flex-wrap justify-start">
        <TabsTrigger value="deposit">Deposits</TabsTrigger>
        <TabsTrigger value="withdrawal">Withdrawals</TabsTrigger>
        <TabsTrigger value="closing">{readOnly || profile?.role === 'admin' ? 'Safe closing' : 'Close safe day'}</TabsTrigger>
      </TabsList>
      <TabsContent value="deposit" forceMount className="data-[state=inactive]:hidden">
        <SafeMovements key={profile?.id} direction="deposit" active={active === 'deposit'} readOnly={readOnly} />
      </TabsContent>
      <TabsContent value="withdrawal" forceMount className="data-[state=inactive]:hidden">
        <SafeMovements key={profile?.id} direction="withdrawal" active={active === 'withdrawal'} readOnly={readOnly} />
      </TabsContent>
      <TabsContent value="closing" forceMount className="data-[state=inactive]:hidden">
        <SafeDayClosing key={profile?.id} active={active === 'closing'} readOnly={readOnly} />
      </TabsContent>
    </Tabs>
  </section>;
}
