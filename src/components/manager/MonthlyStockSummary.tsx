import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { supabase } from '@/integrations/supabase/client';
import { summarizeMonthlyStock, type StockItem } from '@/lib/monthlyStockSummary';

type MovementResult = { available_from: string | null; rows: StockItem[] | null };
type Summary = ReturnType<typeof summarizeMonthlyStock> & { from: string; to: string; partial: boolean };
const litres = new Intl.NumberFormat('en-LK', { maximumFractionDigits: 3 });
const sheetNames = ['MALT', 'ARRACK', 'SUM', 'SUMMARY'] as const;

async function loadMovements(from: string, to: string) {
  const { data, error } = await supabase.rpc('get_item_movement_report', { p_from: from, p_to: to });
  if (error) throw error;
  return data as MovementResult;
}

export function MonthlyStockSummary() {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Colombo' }).format(new Date());
  const [month, setMonth] = useState(today.slice(0, 7));
  const [summary, setSummary] = useState<Summary | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSummary(null);
    setNotice('');
    setError('');
    setBusy(true);
    try {
      const [year, monthNumber] = month.split('-').map(Number);
      const first = `${month}-01`;
      const last = `${month}-${new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()}`;
      let from = first;
      const to = last > today ? today : last;
      let result = await loadMovements(from, to);
      if (!result.rows && result.available_from && result.available_from <= to) {
        from = result.available_from;
        result = await loadMovements(from, to);
      }
      if (!result.rows) {
        setNotice(result.available_from
          ? `The stock movement ledger starts on ${result.available_from}. It has no data for the selected month.`
          : 'No stock movement history is available yet.');
        return;
      }
      setSummary({ ...summarizeMonthlyStock(result.rows), from, to, partial: from !== first || to !== last });
    } catch {
      setError('The monthly stock summary could not be loaded.');
    } finally {
      setBusy(false);
    }
  }

  async function exportWorkbook() {
    if (!summary) return;
    setExporting(true);
    setError('');
    try {
      const xlsx = await import('xlsx');
      const workbook = xlsx.utils.book_new();
      for (const name of sheetNames) {
        const rows: (string | number)[][] = [
          ['New Palace Liquor Shop'], ['Excise Station – Batticaloa'],
          ['Monthly Stock Summary', month], ['Period', summary.from, 'To', summary.to],
          ['Unit', 'Litres'],
        ];
        if (summary.partial) rows.push(['Partial month']);
        if (summary.skipped.length) rows.push(['Incomplete totals', `${summary.skipped.length} items need a bottle size or category`]);
        rows.push([], ...summary.sheets[name]);
        if (name === 'SUMMARY' && summary.skipped.length) {
          rows.push([], ['Items excluded', 'Item description', 'Catalogue category']);
          rows.push(...summary.skipped.map(item => [item.item_ref, item.description, item.item_group]));
        }
        const sheet = xlsx.utils.aoa_to_sheet(rows);
        sheet['!cols'] = [{ wch: 42 }, ...Array.from({ length: 12 }, () => ({ wch: 18 }))];
        xlsx.utils.book_append_sheet(workbook, sheet, name);
      }
      xlsx.writeFile(workbook, `monthly-stock-summary-${month}.xlsx`);
    } catch {
      setError('The Excel workbook could not be downloaded.');
    } finally {
      setExporting(false);
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle>Monthly Stock Summary</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={run} className="flex flex-wrap items-end gap-3">
          <Label className="grid gap-1.5">Month
            <Input type="month" value={month} max={today.slice(0, 7)} required disabled={busy || exporting}
              onChange={event => { setMonth(event.target.value); setSummary(null); setNotice(''); setError(''); }} />
          </Label>
          <Button type="submit" disabled={busy || exporting}>{busy ? 'Loading…' : 'Run summary'}</Button>
          <Button type="button" variant="outline" disabled={!summary || exporting} onClick={exportWorkbook}>
            {exporting ? 'Downloading…' : 'Download Excel'}
          </Button>
        </form>
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {summary && <>
          <p className="text-sm text-muted-foreground">
            {summary.partial ? 'Partial month · ' : ''}{summary.from} to {summary.to} · quantities in litres.
            Sales are net of returns. The system records retail sales and uses combined inventory.
          </p>
          {!!summary.skipped.length && <details className="rounded-md border p-3">
            <summary className="cursor-pointer font-medium">Incomplete totals · {summary.skipped.length} items need a bottle size or category</summary>
            <ul className="mt-2 list-disc pl-5 text-sm">
              {summary.skipped.map(item => <li key={item.item_ref}>{item.item_ref} · {item.description} · {item.item_group}</li>)}
            </ul>
          </details>}
          <Tabs defaultValue="SUMMARY">
            <TabsList className="h-auto flex-wrap justify-start">
              {sheetNames.map(name => <TabsTrigger key={name} value={name}>{name}</TabsTrigger>)}
            </TabsList>
            {sheetNames.map(name => {
              const [heading, ...rows] = summary.sheets[name];
              return <TabsContent key={name} value={name} className="overflow-x-auto rounded-md border">
                <table aria-label={`${name} monthly stock summary`} className="w-full text-sm">
                  <thead className="bg-muted">
                    <tr>{heading.map((label, index) => <th key={index} scope="col" className="p-2 text-left">{label}</th>)}</tr>
                  </thead>
                  <tbody>{rows.map((row, index) => <tr key={index} className="border-t">
                    <th scope="row" className="p-2 text-left font-medium">{row[0]}</th>
                    {row.slice(1).map((value, column) => (
                      <td key={column} className={`whitespace-nowrap p-2 ${typeof value === 'number' ? 'text-right tabular-nums' : ''}`}>
                        {typeof value === 'number' ? litres.format(value) : value}
                      </td>
                    ))}
                  </tr>)}</tbody>
                </table>
              </TabsContent>;
            })}
          </Tabs>
        </>}
      </CardContent>
    </Card>
  );
}
