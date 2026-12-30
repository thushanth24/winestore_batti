import { Fragment, useEffect, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Check, ChevronDown, Clock3 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DailyCashWorksheet } from '@/components/manager/DailyCashWorksheet';
import { NextDayCashDistribution, type CashDistribution, type OpeningCashier } from '@/components/manager/NextDayCashDistribution';
import { cashDenominations as denominations, cashWorksheetRows, parseCashCount } from '@/lib/dailyCashWorksheet';
import { CashDenominationFields } from '@/components/pos/CashDenominationFields';
import { ManagerCashLedger } from '@/components/manager/ManagerCashLedger';
import { supabase } from '@/integrations/supabase/client';
import { displayName } from '@/lib/displayName';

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
  cashier_counts?: Record<string, number> | null;
  confirmed_at?: string | null;
  confirmed_by_name?: string | null;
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
  counters: { counter: string; cash: number; card: number; bank_transfer?: number }[];
  drawers: Drawer[];
  drawer_pay_ins?: Record<string, { coins: number; notes: number; total: number }> | null;
  cash_distribution?: CashDistribution | null;
  opening_staff?: OpeningCashier[];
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
const paymentLabels: Record<string, string> = { cash: 'Cash', seylan: 'Seylan card', dfcc: 'DFCC card', bank_transfer: 'Bank transfer', credit: 'Credit sales (net)' };

function withDisplayNames(report: Report): Report {
  return {
    ...report,
    counters: report.counters.map(counter => {
      const cashiers = new Set(report.drawers
        .filter(drawer => drawer.counter === counter.counter)
        .map(drawer => displayName(drawer.cashier, '')).filter(Boolean));
      return { ...counter, counter: displayName(counter.counter, [...cashiers].join(', ') || 'Unnamed register') };
    }),
    drawers: report.drawers.map(drawer => ({
      ...drawer,
      counter: displayName(drawer.counter, 'Unnamed register'),
      cashier: displayName(drawer.cashier, 'Unknown cashier'),
      confirmed_by_name: displayName(drawer.confirmed_by_name, ''),
    })),
  };
}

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
    ...(report.cash_distribution ? [
      ['Deposit', report.cash_distribution.deposit],
      ['Next-day opening cash', report.cash_distribution.allocations.reduce((sum, row) => sum + row.amount, 0)],
    ] as [string, number][] : report.closed_at ? [
      ['Safe cash', report.safe_cash], ['Next-day pay-in', report.next_day_pay_in],
    ] as [string, number | null][] : []),
  ];
}

export default function DayClosingPage({ cashierSessionsHref = '/dashboard/cashier-sessions', readOnly = false }: {
  cashierSessionsHref?: string;
  readOnly?: boolean;
}) {
  const queryClient = useQueryClient();
  const [date, setDate] = useState(today);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [expandedDrawer, setExpandedDrawer] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [confirmClose, setConfirmClose] = useState(false);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError('');
    void supabase.rpc('get_day_closing_report', { p_date: date }).then(({ data, error: failure }) => {
      if (!current) return;
      if (failure) setError(failure.message);
      else setReport(withDisplayNames(data as Report));
      setLoading(false);
    });
    return () => { current = false; };
  }, [date, reload]);

  async function saveDistribution(deposit: number, allocations: Record<string, number>) {
    if (readOnly) return;
    await run(async () => {
      const { error: failure } = await supabase.rpc('save_daily_cash_distribution', {
        p_date: date, p_deposit: deposit, p_allocations: allocations,
      });
      if (failure) throw failure;
      setReload(value => value + 1);
      void queryClient.invalidateQueries({ queryKey: ['safe-money'] });
    });
  }

  async function confirmDrawer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || !drawer || !reviewCount) return;
    await run(async () => {
      const { error: failure } = await supabase.rpc('confirm_day_closing_drawer', {
        p_date: date,
        p_session_id: drawer.id,
        p_counts: reviewCount.counts,
      });
      if (failure) throw failure;
      setDrawer(null);
      setReload(value => value + 1);
    });
  }

  async function closeDay() {
    if (readOnly) return;
    await run(async () => {
      const { data, error: failure } = await supabase.rpc('close_day_and_get_report', { p_date: date });
      if (failure) throw failure;
      setReport(withDisplayNames(data as Report));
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
      if (report.cash_distribution?.allocations.length) {
        line('Opening cash for ' + report.cash_distribution.opening_date, true);
        for (const allocation of report.cash_distribution.allocations) line(allocation.cashier + ' | ' + cash(allocation.amount));
      }
      if (Object.keys(report.expenses).length) {
        line('Expense breakdown', true);
        for (const [label, value] of Object.entries(report.expenses)) line(label + ': ' + cash(value));
      }
      line('Counter payments', true);
      for (const counter of report.counters) {
        line(counter.counter + ' | Cash ' + cash(counter.cash) + ' | Card ' + cash(counter.card)
          + (counter.bank_transfer ? ' | Bank transfer ' + cash(counter.bank_transfer) : ''));
      }
      if (!report.counters.length) line('No counter payments recorded.');
      line('Drawer reconciliation', true);
      for (const row of report.drawers) {
        line(row.counter + ' | ' + row.cashier + ' | ' + time(row.opened_at), true);
        line('Opening: ' + cash(row.opening_cash) + ' | Expected: ' + cash(row.expected_cash));
        line('Drawer close: ' + cash(row.actual_cash) + ' | Denomination total: ' + cash(row.counted_cash));
        line('Difference: ' + cash(row.difference));
        const displayCounts = denominations.flatMap(value => {
          const count = row.counts?.[value];
          return count === undefined ? [] : [value + ' x ' + count];
        });
        if (displayCounts.length) line('Counts: ' + displayCounts.join(', '));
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
        ...(current.cash_distribution?.allocations.map(allocation =>
          [allocation.cashier + ' opening cash on ' + current.cash_distribution!.opening_date, allocation.amount],
        ) ?? []),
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

  const reviewCount = parseCashCount(counts, drawer?.counts ?? drawer?.cashier_counts);
  const visible = !loading && !error && report?.date === date ? report : null;
  const closeBlocker = visible?.close_blocker;
  const confirmedCash = visible?.drawers.length && visible.drawers.every(row => row.confirmed_at && row.counted_cash !== null)
    ? Math.round(visible.drawers.reduce((sum, row) => sum + (row.counted_cash ?? 0), 0) * 100) / 100 : null;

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
          {!readOnly && visible && !visible.closed_at && <Button disabled={busy || Boolean(closeBlocker)} aria-describedby={closeBlocker ? 'day-close-blocker' : undefined} onClick={() => {
            setActionError('');
            setConfirmClose(true);
          }}>Close day</Button>}
        </div>
      </header>
      {closeBlocker && <p id="day-close-blocker" className="text-sm text-muted-foreground">
        {closeBlocker}
        {visible?.drawers.some(row => row.status !== 'closed') && (
          <> <Link to={cashierSessionsHref} className="underline">Cashier Sessions</Link></>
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
          <Card>
            <CardHeader><CardTitle>Counter payments</CardTitle></CardHeader>
            <CardContent>
              {visible.counters.length ? <ul className="divide-y">
                {visible.counters.map((counter, index) => <li key={index} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                  <span className="font-medium">{counter.counter}</span>
                  <span>Cash {cash(counter.cash)} · Card {cash(counter.card)}
                    {Boolean(counter.bank_transfer) && <> · Bank transfer {cash(counter.bank_transfer)}</>}
                  </span>
                </li>)}
              </ul> : <p className="text-sm text-muted-foreground">No counter payments.</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Drawer reconciliation</CardTitle></CardHeader>
            <CardContent>
              {visible.drawers.length ? <div className="overflow-hidden rounded-xl border">
                <Table aria-label="Drawer reconciliation" className="min-w-[52rem] [&_td]:px-3 [&_td]:py-4 [&_th]:px-3">
                  <TableHeader className="bg-muted/50 [&_th]:h-10 [&_th]:whitespace-nowrap">
                    <TableRow>
                      <TableHead scope="col"><span className="normal-case tracking-normal text-foreground">Cashier and register</span></TableHead>
                      <TableHead scope="col" className="text-right"><span className="normal-case tracking-normal text-foreground">Opening cash</span></TableHead>
                      <TableHead scope="col" className="text-right"><span className="normal-case tracking-normal text-foreground">Expected cash</span></TableHead>
                      <TableHead scope="col" className="text-right"><span className="normal-case tracking-normal text-foreground">Cashier count</span></TableHead>
                      <TableHead scope="col" className="text-right"><span className="normal-case tracking-normal text-foreground">Manager count</span></TableHead>
                      <TableHead scope="col" className="text-right"><span className="normal-case tracking-normal text-foreground">Difference</span></TableHead>
                      <TableHead scope="col"><span className="normal-case tracking-normal text-foreground">Status</span></TableHead>
                      {!readOnly && <TableHead scope="col"><span className="sr-only">Actions</span></TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visible.drawers.map(row => {
                      const expanded = expandedDrawer === row.id;
                      const countValues = denominations.filter(value => (row.cashier_counts?.[value] ?? 0) > 0 || (row.counts?.[value] ?? 0) > 0);
                      const hasCounts = Boolean(row.cashier_counts || row.counts);
                      const awaitingReview = row.status === 'closed' && !row.confirmed_at && !visible.closed_at;
                      return <Fragment key={row.id}>
                        <TableRow>
                          <TableHead scope="row" className="h-auto min-w-40 max-w-56 py-3 text-foreground">
                            <div className="space-y-1 normal-case tracking-normal">
                              <p className="text-sm font-semibold text-foreground">{row.cashier}</p>
                              <p className="text-xs font-normal leading-relaxed text-muted-foreground">{row.counter} · {time(row.opened_at)}</p>
                              {hasCounts && <button type="button"
                                aria-expanded={expanded} aria-controls={`drawer-counts-${row.id}`}
                                className="inline-flex items-center gap-1 rounded-sm text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                onClick={() => setExpandedDrawer(expanded ? null : row.id)}>
                                <ChevronDown aria-hidden="true" className={`size-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                                Denomination counts
                              </button>}
                            </div>
                          </TableHead>
                          {[row.opening_cash, row.expected_cash, row.actual_cash, row.counted_cash].map((amount, column) => (
                            <TableCell key={column} className={`whitespace-nowrap text-right tabular-nums ${amount === null ? 'text-muted-foreground' : 'font-medium'}`}>{cash(amount)}</TableCell>
                          ))}
                          <TableCell className="whitespace-nowrap text-right font-medium tabular-nums">
                            <span className={row.difference === 0 ? 'text-emerald-700' : row.difference == null ? 'text-muted-foreground' : 'text-amber-800'}>{cash(row.difference)}</span>
                          </TableCell>
                          <TableCell className="min-w-32">
                            {row.confirmed_at ? <>
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800"><Check aria-hidden="true" className="size-3.5" />Confirmed</span>
                              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{time(row.confirmed_at)}{row.confirmed_by_name && ' by ' + row.confirmed_by_name}</p>
                            </> : awaitingReview
                              ? <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900"><Clock3 aria-hidden="true" className="size-3.5" />Awaiting review</span>
                              : <p className="capitalize">{row.status.replace(/_/g, ' ')}</p>}
                          </TableCell>
                          {!readOnly && <TableCell className="text-right">
                            {!visible.closed_at && row.status === 'closed' && <Button size="sm" variant={awaitingReview ? 'default' : 'outline'} disabled={busy} onClick={() => {
                              setActionError('');
                              setCounts(Object.fromEntries(Object.entries(row.counts ?? row.cashier_counts ?? {})
                                .filter(([value]) => denominations.includes(value)).map(([value, count]) => [value, String(count)])));
                              setDrawer(row);
                            }}>Review count</Button>}
                          </TableCell>}
                        </TableRow>
                        {hasCounts && <TableRow id={`drawer-counts-${row.id}`} hidden={!expanded} className="bg-muted/30">
                          <TableCell colSpan={readOnly ? 7 : 8}>
                            <div className="max-w-[min(100%,calc(100vw_-_6rem))]">
                              {countValues.length ? <dl className="flex flex-wrap gap-2">
                                {countValues.map(value => <div key={value} className="min-w-24 rounded-lg border bg-background px-3 py-2">
                                  <dt className="text-sm font-semibold tabular-nums">{cash(Number(value))}</dt>
                                  {row.cashier_counts && <dd className="text-xs text-muted-foreground">Cashier <span className="font-semibold text-foreground">{row.cashier_counts[value] ?? 0}</span></dd>}
                                  {row.counts && <dd className="text-xs text-muted-foreground">Manager <span className="font-semibold text-foreground">{row.counts[value] ?? 0}</span></dd>}
                                </div>)}
                              </dl> : <p className="text-sm text-muted-foreground">No denominations of Rs 1 or more to show.</p>}
                            </div>
                          </TableCell>
                        </TableRow>}
                      </Fragment>;
                    })}
                  </TableBody>
                </Table>
              </div> : <p className="text-sm text-muted-foreground">No drawer sessions for this date.</p>}
            </CardContent>
          </Card>
          {(visible.cash_distribution || (!readOnly && !visible.closed_at && visible.drawers.length > 0)) && (
            <NextDayCashDistribution key={visible.date} date={visible.date} confirmedCash={confirmedCash}
              staff={visible.opening_staff ?? []} saved={visible.cash_distribution ?? null} closed={readOnly || !!visible.closed_at}
              busy={busy} onSave={saveDistribution} />
          )}
          <DailyCashWorksheet drawers={visible.drawers} payIns={visible.drawer_pay_ins} />
          <ManagerCashLedger key={visible.date} today={today()} businessDate={visible.date} readOnly={readOnly} />
        </>
      )}
      {!readOnly && <Dialog open={!!drawer} onOpenChange={open => { if (!open && !busy) { setDrawer(null); setActionError(''); } }}>
        {drawer && <DialogContent className="max-h-[90dvh] overflow-auto">
          <DialogHeader><DialogTitle>Review cash · {drawer.cashier}</DialogTitle>
            <DialogDescription>Check the notes and coins for {drawer.counter}. Update any counts that differ before confirming.</DialogDescription></DialogHeader>
          <form onSubmit={confirmDrawer} className="space-y-4">
            <CashDenominationFields counts={counts} cashierCounts={drawer.cashier_counts} disabled={busy}
              onChange={(value, count) => setCounts(previous => ({ ...previous, [value]: count }))} />
            <dl className="grid grid-cols-3 gap-2 text-sm">
              <div><dt>Expected cash</dt><dd className="font-semibold">{cash(drawer.expected_cash)}</dd></div>
              <div><dt>Cashier counted</dt><dd className="font-semibold">{cash(drawer.actual_cash)}</dd></div>
              <div><dt>Manager count</dt><dd className="font-semibold">{cash(reviewCount?.total)}</dd></div>
            </dl>
            {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
            <Button type="submit" disabled={busy || !reviewCount}>Confirm drawer</Button>
          </form>
        </DialogContent>}
      </Dialog>}
      {!readOnly && <Dialog open={confirmClose} onOpenChange={open => { if (!open && !busy) { setConfirmClose(false); setActionError(''); } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Close {date}?</DialogTitle>
            <DialogDescription>
              Closing saves the final report and moves pending sales to the next open business day. Check the deposit and next-day opening amounts before closing.
            </DialogDescription></DialogHeader>
          {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
          <Button onClick={() => void closeDay()} disabled={busy || Boolean(closeBlocker)}>Confirm close</Button>
        </DialogContent>
      </Dialog>}
    </section>
  );
}
