import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Banknote, Download, FileText, Info, Scale, Vault } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import { drawerDate } from '@/lib/cashierDrawerDate';
import { dailyCashReconciliationSections, reconciliationDataNote, type DailyCashReconciliation } from '@/lib/dailyCashReconciliation';
import { cashWorksheetRows, formatCash } from '@/lib/dailyCashWorksheet';
import { displayName } from '@/lib/displayName';
import { DailyCashWorksheet } from './DailyCashWorksheet';

export function DailyCashReconciliationReport() {
  const { profile } = useAuth();
  const [date, setDate] = useState(() => drawerDate());
  const [exporting, setExporting] = useState<'pdf' | 'xlsx' | null>(null);
  const [exportError, setExportError] = useState('');
  const today = drawerDate();
  const validDate = Boolean(date) && date <= today;
  const report = useQuery({
    queryKey: ['daily-cash-reconciliation', profile?.id, date],
    enabled: validDate,
    retry: false,
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc('get_daily_cash_reconciliation', { p_date: date }).abortSignal(signal);
      if (error) throw new Error(error.message);
      return data as DailyCashReconciliation;
    },
  });
  const sections = report.data ? dailyCashReconciliationSections(report.data) : [];
  const status = report.data?.snapshot ? 'Saved closing totals' : report.data?.closed_at ? 'Closed business day' : 'Open business day';
  const variance = report.data ? cashWorksheetRows(report.data.drawers).difference : null;

  async function exportReport(format: 'pdf' | 'xlsx') {
    if (!report.data || exporting) return;
    const data = report.data;
    setExporting(format);
    setExportError('');
    try {
      const { downloadReconciliationExcel, downloadReconciliationPdf } = await import('@/lib/dailyCashReconciliationExport');
      await (format === 'pdf' ? downloadReconciliationPdf(data) : downloadReconciliationExcel(data));
    } catch {
      setExportError('Could not export the report. Try again.');
    } finally {
      setExporting(null);
    }
  }

  return (
    <section className="min-w-0 space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 rounded-[1.4rem] border border-[#e5ddce] bg-[#fffdf8] px-4 py-4 sm:px-5">
        <div className="min-w-0 space-y-2">
          {report.data && !report.isError && <p className="inline-flex items-center gap-2 rounded-full bg-[#e7f0e9] px-2.5 py-1 text-xs font-semibold text-[#235b4c]">
            <span className="size-1.5 rounded-full bg-[#307461]" aria-hidden="true" />{status}
          </p>}
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Daily cash reconciliation</h1>
        </div>
        <div className="grid w-full min-w-0 grid-cols-2 items-end gap-2 sm:w-auto sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-3">
          <div className="col-span-2 min-w-0 space-y-1.5 sm:col-span-1">
            <Label htmlFor="cash-reconciliation-date" className="text-xs font-semibold text-[#44605e]">Business date</Label>
            <Input id="cash-reconciliation-date" className="min-w-0 rounded-xl border-[#d7ddcf] bg-[#fffefb] px-2 sm:px-3" type="date" value={date} max={today}
              onChange={event => { setDate(event.target.value); setExportError(''); }} />
          </div>
          <Button type="button" variant="outline" className="rounded-xl px-3 sm:px-4" disabled={!report.data || report.isError || !!exporting}
            onClick={() => void exportReport('pdf')}>
            <FileText aria-hidden="true" />{exporting === 'pdf' ? 'Exporting…' : 'Export PDF'}
          </Button>
          <Button type="button" className="rounded-xl px-3 sm:px-4" disabled={!report.data || report.isError || !!exporting}
            onClick={() => void exportReport('xlsx')}>
            <Download aria-hidden="true" />{exporting === 'xlsx' ? 'Exporting…' : 'Export Excel'}
          </Button>
        </div>
      </header>
      {exportError && <p role="alert" className="text-sm text-destructive">{exportError}</p>}
      {!validDate ? <p className="text-sm text-muted-foreground">Select a business date up to today.</p>
        : report.isPending ? <p role="status" className="text-sm">Loading cash reconciliation…</p>
        : report.isError ? <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-destructive">{report.error.message}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void report.refetch()}>Try again</Button>
        </div> : <>
          <dl className="grid gap-2.5 sm:grid-cols-3 sm:gap-3">
            {[
              { label: 'Net POS transactions', value: report.data.net_sales, icon: Banknote },
              { label: 'Recorded safe net', value: report.data.safe_totals.net, icon: Vault },
              { label: 'Drawer short / excess', value: variance, icon: Scale },
            ].map(({ label, value, icon: Icon }) => (
              <div key={label} className="flex min-w-0 items-center gap-3 rounded-2xl border border-[#d5e4d7] bg-[#edf5ec] px-4 py-3.5 sm:items-start">
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[#dcebe2] text-[#215f51]"><Icon className="size-4" aria-hidden="true" /></span>
                <div className="min-w-0">
                  <dt className="text-xs font-semibold text-[#406158]">{label}</dt>
                  <dd className="break-words text-lg font-semibold tabular-nums text-[#153d35] sm:text-xl">{formatCash(value)}</dd>
                </div>
              </div>
            ))}
          </dl>
          <details className="rounded-xl border border-[#e5ddce] bg-[#fffdf8] px-4 py-2.5 text-sm text-[#4d635c]">
            <summary className="cursor-pointer font-semibold text-[#254d46]">
              <Info className="mx-1 inline size-4 align-text-bottom" aria-hidden="true" />Data coverage
            </summary>
            <p className="mt-2 pl-5 leading-relaxed">{reconciliationDataNote} Safe balances show the net of recorded Safe Money entries.</p>
          </details>
          <div className="grid items-start gap-4 xl:grid-cols-2">
            {sections.map(section => (
              <Card key={section.title} className="min-w-0 overflow-hidden">
                <CardHeader className="border-b border-[#e5ddce] bg-[#fffdf8] px-4 py-3.5">
                  <CardTitle className="text-lg">{section.title}</CardTitle>
                </CardHeader>
                <CardContent className="p-0">
                  <Table aria-label={section.title} className="[&_td]:px-3 [&_td]:py-3 [&_th]:h-10 [&_th]:px-3 sm:[&_td]:px-4 sm:[&_th]:px-4">
                    <TableHeader><TableRow>{section.columns.map(column => (
                      <TableHead key={column} scope="col" className={/^(Amount|Before date|End of date)$/.test(column) ? 'text-right' : undefined}>{column}</TableHead>
                    ))}</TableRow></TableHeader>
                    <TableBody>
                      {section.rows.map((row, index) => <TableRow key={index}>{row.map((cell, column) => (
                        <TableCell key={column} className={typeof cell === 'string' ? undefined : 'whitespace-nowrap text-right tabular-nums'}>
                          {typeof cell === 'string' ? cell : formatCash(cell)}
                        </TableCell>
                      ))}</TableRow>)}
                      {!section.rows.length && <TableRow><TableCell colSpan={section.columns.length} className="text-muted-foreground">No entries for this date.</TableCell></TableRow>}
                    </TableBody>
                    {section.total && <TableFooter><TableRow>{section.total.map((cell, column) => (
                      <TableCell key={column} className={typeof cell === 'string' ? undefined : 'whitespace-nowrap text-right tabular-nums'}>
                        {typeof cell === 'string' ? cell : formatCash(cell)}
                      </TableCell>
                    ))}</TableRow></TableFooter>}
                  </Table>
                </CardContent>
              </Card>
            ))}
          </div>
          <DailyCashWorksheet payIns={report.data.drawer_pay_ins} drawers={report.data.drawers.map(drawer => ({
            ...drawer, counter: displayName(drawer.counter, 'Unnamed register'), cashier: displayName(drawer.cashier, 'Unknown cashier'),
          }))} />
        </>}
    </section>
  );
}
