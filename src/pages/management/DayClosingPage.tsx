import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DailyCashWorksheet } from '@/components/manager/DailyCashWorksheet';
import { cashDenominations as denominations, cashWorksheetRows } from '@/lib/dailyCashWorksheet';
import { ManagerCashLedger } from '@/components/manager/ManagerCashLedger';
import { supabase } from '@/integrations/supabase/client';

type Drawer = {
  id: string;
  counter: string;
  cashier: string;
  status: string;
  opened_at: string;
  closed_at: string | null;
  opening_cash: number;
  expected_cash: number | null;
  actual_cash: number | null;
  counted_cash: number | null;
  difference: number | null;
  counts: Record<string, number> | null;
};
type Report = {
  date: string;
  closed_at: string | null;
  snapshot: boolean;
  sales: number;
  returns: number;
  discounts: number;
  bottle_credit?: number;
  close_blocker?: string | null;
  net: number;
  payments: Record<string, number>;
  expenses: Record<string, number>;
  credit_collections: number;
  safe_cash: number | null;
  next_day_pay_in: number | null;
  counters: { counter: string; cash: number; card: number }[];
  drawers: Drawer[];
  drawer_pay_ins?: Record<string, { coins: number; notes: number; total: number }> | null;
};

const timeZone = 'Asia/Colombo';
const today = () => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
const time = (value: string) => new Intl.DateTimeFormat('en-LK', {
  timeZone, dateStyle: 'medium', timeStyle: 'short',
}).format(new Date(value));
const cash = (value: number | null | undefined) => value == null
  ? 'Unrecorded' : 'Rs ' + value.toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const paymentLabels: Record<string, string> = { cash: 'Cash', seylan: 'Seylan card', dfcc: 'DFCC card', credit: 'Credit sales (net)' };

function totalsFor(report: Report): [string, number | null][] {
  return [
    ['Gross item sales', report.sales],
    ['Returns', report.returns],
    ['Discounts', report.discounts],
    ['Empty bottle credits', report.bottle_credit ?? null],
    ['Net transaction total', report.net],
    ...Object.entries({ cash: 0, seylan: 0, dfcc: 0, credit: 0, ...report.payments })
      .map(([method, amount]): [string, number] => [paymentLabels[method] ?? method, amount]),
    ['Credit repayments collected', report.credit_collections],
    ['Expenses', Object.values(report.expenses).reduce((sum, amount) => sum + amount, 0)],
    ['Safe cash', report.safe_cash],
    ['Next-day pay-in', report.next_day_pay_in],
  ];
}

export default function DayClosingPage() {
  const [date, setDate] = useState(today);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [confirmClose, setConfirmClose] = useState(false);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError('');
    void supabase.rpc('get_day_closing_report', { p_date: date }).then(({ data, error: failure }) => {
      if (!current) return;
      if (failure) setError(failure.message);
      else setReport(data as Report);
      setLoading(false);
    });
    return () => { current = false; };
  }, [date, reload]);

  async function saveCash(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amount = (field: string) => form.get(field) === '' ? null : Number(form.get(field));
    await run(async () => {
      const { error: failure } = await supabase.rpc('save_day_closing_cash', {
        p_date: date, p_safe_cash: amount('safe'), p_next_day_pay_in: amount('payIn'),
      });
      if (failure) throw failure;
      setReload(value => value + 1);
    });
  }

  async function saveCounts(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!drawer) return;
    await run(async () => {
      const { error: failure } = await supabase.rpc('save_day_closing_drawer_count', {
        p_date: date,
        p_session_id: drawer.id,
        p_counts: Object.fromEntries(Object.entries(counts).filter(([, value]) => value !== '')
          .map(([value, count]) => [value, Number(count)])),
      });
      if (failure) throw failure;
      setDrawer(null);
      setReload(value => value + 1);
    });
  }

  async function closeDay() {
    await run(async () => {
      const { data, error: failure } = await supabase.rpc('close_day_and_get_report', { p_date: date });
      if (failure) throw failure;
      setReport(data as Report);
      setConfirmClose(false);
    });
  }

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setActionError('');
    try {
      await action();
    } catch (failure) {
      setActionError((failure as { message?: string }).message ?? 'Unable to complete the request.');
    } finally {
      setBusy(false);
    }
  }

  function downloadReport() {
    if (!report) return;
    void run(async () => {
      const { jsPDF } = await import('jspdf');
      const doc = new jsPDF();
      let y = 18;
      function line(text: string, heading = false) {
        doc.setFont('helvetica', heading ? 'bold' : 'normal');
        doc.setFontSize(heading ? 13 : 10);
        for (const part of doc.splitTextToSize(text, 180)) {
          if (y > 280) {
            doc.addPage();
            y = 18;
          }
          doc.text(part, 15, y);
          y += heading ? 8 : 6;
        }
      }
      line('Day Closing | ' + report.date, true);
      line(report.snapshot && report.closed_at ? 'Final report | ' + time(report.closed_at)
        : report.closed_at ? 'Historical report | Closed ' + time(report.closed_at) : 'Open day preview');
      for (const [label, value] of totalsFor(report)) line(label + ': ' + cash(value));
      if (Object.keys(report.expenses).length) {
        line('Expense breakdown', true);
        for (const [label, value] of Object.entries(report.expenses)) line(label + ': ' + cash(value));
      }
      line('Counter payments', true);
      for (const counter of report.counters) line(counter.counter + ' | Cash ' + cash(counter.cash) + ' | Card ' + cash(counter.card));
      if (!report.counters.length) line('No counter payments recorded.');
      line('Drawer reconciliation', true);
      for (const row of report.drawers) {
        line(row.counter + ' | ' + row.cashier + ' | ' + time(row.opened_at), true);
        line('Opening: ' + cash(row.opening_cash) + ' | Expected: ' + cash(row.expected_cash));
        line('Drawer close: ' + cash(row.actual_cash) + ' | Denomination total: ' + cash(row.counted_cash));
        line('Difference: ' + cash(row.difference));
        if (row.counts) {
          line('Counts: ' + denominations.filter(value => value in row.counts!)
            .map(value => value + ' x ' + row.counts![value]).join(', '));
        }
      }
      if (!report.drawers.length) line('No drawer sessions recorded for this date.');
      doc.save('day-closing-' + report.date + '.pdf');
    });
  }

  function downloadCashExcel(current: Report) {
    void run(async () => {
      const xlsx = await import('xlsx');
      const sheet = cashWorksheetRows(current.drawers);
      const rows = [
        ['Daily cash', current.date],
        ['Denomination', ...current.drawers.map(drawer => drawer.counter + ' · ' + drawer.cashier), 'Total count', 'Amount'],
        ...sheet.denominations.map(row => [row.value, ...row.quantities, sheet.total === null ? null : row.quantity, sheet.total === null ? null : row.amount]),
        [],
        ...totalsFor(current),
        ['Total coins', sheet.coins], [sheet.complete ? 'Total counted' : 'Counted so far', sheet.total],
        ['Should be', sheet.expected], ['Excess / short', sheet.difference],
        ...current.drawers.flatMap(drawer => {
          const payIn = current.drawer_pay_ins?.[drawer.id];
          return payIn ? [[drawer.counter + ' · ' + drawer.cashier + ' pay-in', payIn.total]] : [];
        }),
      ];
      const workbook = xlsx.utils.book_new();
      const worksheet = xlsx.utils.aoa_to_sheet(rows);
      worksheet['!cols'] = [{ wch: 27 }, ...Array.from({ length: current.drawers.length + 2 }, () => ({ wch: 23 }))];
      xlsx.utils.book_append_sheet(workbook, worksheet, 'CASH DAILY');
      xlsx.writeFile(workbook, 'daily-cash-' + current.date + '.xlsx');
    });
  }

  const countTotal = Object.entries(counts).reduce((total, [value, count]) => total + Number(value) * Number(count), 0);
  const visible = !loading && !error && report?.date === date ? report : null;
  const closeBlocker = visible?.close_blocker;

  return (
    <section className="mx-auto max-w-6xl space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Day Closing</h1>
          {visible && <p className="text-sm text-muted-foreground">
            {visible.snapshot && visible.closed_at ? 'Final report · ' + time(visible.closed_at)
              : visible.closed_at ? 'Historical report · ' + time(visible.closed_at) : 'Open day · Sri Lanka time'}
          </p>}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Label className="grid gap-1.5">Business date
            <Input type="date" value={date} max={today()} disabled={busy}
              onChange={event => {
                if (!event.target.value || event.target.value > today()) return;
                setActionError('');
                setDate(event.target.value);
              }} />
          </Label>
          <Button variant="outline" onClick={() => visible && downloadCashExcel(visible)} disabled={!visible || busy}>Download cash Excel</Button>
          <Button variant="outline" onClick={downloadReport} disabled={!visible || busy}>Download PDF</Button>
          {visible && !visible.closed_at && <Button disabled={busy || Boolean(closeBlocker)} aria-describedby={closeBlocker ? 'day-close-blocker' : undefined} onClick={() => {
            setActionError('');
            setConfirmClose(true);
          }}>Close day</Button>}
        </div>
      </header>
      {closeBlocker && <p id="day-close-blocker" className="text-sm text-muted-foreground">
        {closeBlocker}
        {visible?.drawers.some(row => row.status !== 'closed') && (
          <> <Link to="/dashboard/cashier-sessions" className="underline">Cashier Sessions</Link></>
        )}
      </p>}
      {loading && <p role="status">Loading day closing…</p>}
      {error && <div role="alert" className="flex items-center gap-3"><p className="text-destructive">{error}</p>
        <Button variant="outline" onClick={() => setReload(value => value + 1)}>Retry</Button></div>}
      {actionError && !drawer && !confirmClose && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
      {visible && (
        <>
          <Card>
            <CardHeader><CardTitle>Daily totals</CardTitle></CardHeader>
            <CardContent>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                {totalsFor(visible).map(([label, value]) => <div key={label}>
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="font-semibold tabular-nums">{cash(value)}</dd>
                </div>)}
              </dl>
              {!!Object.keys(visible.expenses).length && (
                <details className="mt-4 text-sm">
                  <summary className="cursor-pointer font-medium">Expense breakdown</summary>
                  <ul className="mt-2 space-y-1">{Object.entries(visible.expenses).map(([label, amount]) =>
                    <li key={label}>{label} · {cash(amount)}</li>)}</ul>
                </details>
              )}
            </CardContent>
          </Card>
          {!visible.closed_at && (
            <Card>
              <CardHeader><CardTitle>Safe cash and pay-in</CardTitle></CardHeader>
              <CardContent>
                <form key={JSON.stringify([visible.date, visible.safe_cash, visible.next_day_pay_in])} onSubmit={saveCash} className="flex flex-wrap items-end gap-3">
                  <Label className="grid gap-1.5">Safe cash (Rs)
                    <Input name="safe" type="number" required min="0" step="0.01" max="999999999999.99" defaultValue={visible.safe_cash ?? ''} />
                  </Label>
                  <Label className="grid gap-1.5">Next-day pay-in (Rs)
                    <Input name="payIn" type="number" required min="0" step="0.01" max="999999999999.99" defaultValue={visible.next_day_pay_in ?? ''} />
                  </Label>
                  <Button type="submit" disabled={busy}>Save cash</Button>
                </form>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader><CardTitle>Counter payments</CardTitle></CardHeader>
            <CardContent>
              {visible.counters.length ? <ul className="divide-y">
                {visible.counters.map((counter, index) => <li key={index} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                  <span className="font-medium">{counter.counter}</span>
                  <span>Cash {cash(counter.cash)} · Card {cash(counter.card)}</span>
                </li>)}
              </ul> : <p className="text-sm text-muted-foreground">No counter payments.</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Drawer reconciliation</CardTitle></CardHeader>
            <CardContent>
              {visible.drawers.length ? <ul className="divide-y">
                {visible.drawers.map(row => <li key={row.id} className="space-y-2 py-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div><p className="font-medium">{row.counter} · {row.cashier}</p>
                      <p className="text-muted-foreground">Opened {time(row.opened_at)} · {row.status.replace(/_/g, ' ')}</p></div>
                    {!visible.closed_at && row.status === 'closed' && <Button size="sm" variant="outline" disabled={busy} onClick={() => {
                      setActionError('');
                      setCounts(Object.fromEntries(Object.entries(row.counts ?? {}).map(([value, count]) => [value, String(count)])));
                      setDrawer(row);
                    }}>Count cash</Button>}
                  </div>
                  <p>Opening {cash(row.opening_cash)} · Expected {cash(row.expected_cash)} · Drawer close {cash(row.actual_cash)}</p>
                  <p>Denomination total {cash(row.counted_cash)} · Difference {cash(row.difference)}</p>
                  {row.counts && <details>
                    <summary className="cursor-pointer text-muted-foreground">Denomination counts</summary>
                    <p>{denominations.filter(value => value in row.counts!).map(value => 'Rs ' + value + ' × ' + row.counts![value]).join(' · ')}</p>
                  </details>}
                </li>)}
              </ul> : <p className="text-sm text-muted-foreground">No drawer sessions for this date.</p>}
            </CardContent>
          </Card>
          <DailyCashWorksheet key={visible.date + JSON.stringify(visible.drawer_pay_ins)} drawers={visible.drawers}
            payIns={visible.drawer_pay_ins} closed={!!visible.closed_at} busy={busy} onSave={amounts => {
              void run(async () => {
                const { error: failure } = await supabase.rpc('save_counted_day_cash', { p_date: date, p_notes: amounts });
                if (failure) throw failure;
                setReload(value => value + 1);
              });
            }} />
          <ManagerCashLedger key={visible.date} today={today()} businessDate={visible.date} />
        </>
      )}
      <Dialog open={!!drawer} onOpenChange={open => { if (!open && !busy) { setDrawer(null); setActionError(''); } }}>
        {drawer && <DialogContent className="max-h-[90dvh] overflow-auto">
          <DialogHeader><DialogTitle>Count cash · {drawer.counter}</DialogTitle>
            <DialogDescription>Enter how many notes or coins of each value you counted.</DialogDescription></DialogHeader>
          <form onSubmit={saveCounts} className="space-y-4">
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {denominations.map(value => <Label className="grid gap-1" key={value}>Rs {value}
                <Input type="number" min="0" max="9999999" step="1" inputMode="numeric"
                  value={counts[value] ?? ''} onChange={event => setCounts({ ...counts, [value]: event.target.value })} />
              </Label>)}
            </div>
            <p className="font-semibold">Counted cash {cash(countTotal)}</p>
            {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
            <Button type="submit" disabled={busy || !Object.values(counts).some(value => value !== '')}>Save count</Button>
          </form>
        </DialogContent>}
      </Dialog>
      <Dialog open={confirmClose} onOpenChange={open => { if (!open && !busy) { setConfirmClose(false); setActionError(''); } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Close {date}?</DialogTitle>
            <DialogDescription>
              Closing saves the final report and moves pending sales to the next open business day. Check drawer counts and safe cash before closing.
            </DialogDescription></DialogHeader>
          {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
          <Button onClick={() => void closeDay()} disabled={busy || Boolean(closeBlocker)}>Confirm close</Button>
        </DialogContent>
      </Dialog>
    </section>
  );
}
