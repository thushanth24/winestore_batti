import { Fragment, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';

const quantityColumns = [
  ['last_received', 'Last Rec'],
  ['opening', 'Op Balance'],
  ['received', 'Received'],
  ['issue', 'Issue'],
  ['transfer', 'Transfer'],
  ['adjustment', 'Adjustment'],
  ['closing', 'Closing'],
] as const;

type Quantity = typeof quantityColumns[number][0];
type ItemMovement = Record<Quantity, number> & {
  id: string;
  item_ref: string;
  description: string;
  packing: string;
  item_group: string;
};
type Report = { available_from: string | null; rows: ItemMovement[] | null };
const headers = ['Item Ref', 'Description', 'Packing', ...quantityColumns.map(([, label]) => label)];

export function ItemMovementReport() {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Colombo' }).format(new Date());
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);

  const groups = new Map<string, ItemMovement[]>();
  const totals = quantityColumns.map(() => 0);
  for (const row of report?.rows ?? []) {
    const group = groups.get(row.item_group) ?? [];
    group.push(row);
    groups.set(row.item_group, group);
    quantityColumns.forEach(([key], index) => { totals[index] += row[key]; });
  }

  async function loadReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setReport(null);
    try {
      const { data, error: failure } = await supabase.rpc('get_item_movement_report', {
        p_from: from, p_to: to,
      });
      if (failure) throw failure;
      setReport(data as Report);
    } catch {
      setError('The item movement report could not be loaded.');
    } finally {
      setBusy(false);
    }
  }

  async function exportExcel() {
    const reportFrom = from;
    const reportTo = to;
    setExporting(true);
    setError('');
    try {
      const xlsx = await import('xlsx');
      const rows: (string | number)[][] = [
        ['Item Movement Report By Group'],
        ['Location', 'All'],
        ['Date', reportFrom, 'To', reportTo],
        headers,
        ['', '', '', ...quantityColumns.map(() => 'Quantity')],
      ];
      for (const [group, items] of groups) {
        rows.push(['', group]);
        for (const row of items) {
          rows.push([row.item_ref, row.description, row.packing, ...quantityColumns.map(([key]) => row[key])]);
        }
      }
      rows.push(['Total', '', '', ...totals]);
      const sheet = xlsx.utils.aoa_to_sheet(rows);
      sheet['!cols'] = [{ wch: 14 }, { wch: 44 }, { wch: 10 }, ...quantityColumns.map(() => ({ wch: 13 }))];
      const workbook = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(workbook, sheet, 'Item Movement');
      xlsx.writeFile(workbook, `item-movement-${reportFrom}-to-${reportTo}.xlsx`);
    } catch {
      setError('The Excel file could not be downloaded.');
    } finally {
      setExporting(false);
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle>Item Movement Report By Group</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={loadReport} className="flex flex-wrap items-end gap-3">
          <Label className="grid gap-1.5">Location<Input value="All" readOnly className="w-24" /></Label>
          <Label className="grid gap-1.5">Date
            <Input type="date" required max={to} value={from} disabled={busy || exporting}
              onChange={event => { setFrom(event.target.value); setReport(null); setError(''); }} />
          </Label>
          <Label className="grid gap-1.5">To
            <Input type="date" required min={from} max={today} value={to} disabled={busy || exporting}
              onChange={event => { setTo(event.target.value); setReport(null); setError(''); }} />
          </Label>
          <Button type="submit" disabled={busy || exporting}>{busy ? 'Loading…' : 'Run report'}</Button>
          <Button type="button" variant="outline" onClick={exportExcel} disabled={!report?.rows?.length || exporting}>
            {exporting ? 'Downloading…' : 'Download Excel'}
          </Button>
        </form>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {report?.rows === null && (
          <p role="status" className="text-sm text-muted-foreground">
            {report.available_from
              ? `Stock movement history starts on ${report.available_from}. Select a date range starting on or after that date.`
              : 'No stock movement history is available yet.'}
          </p>
        )}
        {report?.rows?.length === 0 && <p role="status" className="text-sm">No products for this period.</p>}
        {!!report?.rows?.length && <>
          <p className="text-sm text-muted-foreground">
            Last Rec is the latest receipt quantity before the start date. Transfers are zero because inventory is tracked across one combined location.
          </p>
          <div className="overflow-x-auto rounded-md border">
            <table aria-label="Item movement report by group" className="w-full min-w-[64rem] text-sm">
              <thead className="bg-muted">
                <tr>{headers.map((header, index) => (
                  <th scope="col" key={header} className={`whitespace-nowrap p-2 ${index < 3 ? 'text-left' : 'text-right'}`}>{header}</th>
                ))}</tr>
              </thead>
              {[...groups].map(([group, rows]) => (
                <tbody key={group}>
                  <tr className="border-y bg-muted/50">
                    <th scope="rowgroup" colSpan={headers.length} className="p-2 text-left">{group}</th>
                  </tr>
                  {rows.map(row => (
                    <tr key={row.id} className="border-b">
                      <td className="p-2">{row.item_ref}</td>
                      <th scope="row" className="p-2 text-left font-normal">{row.description}</th>
                      <td className="p-2">{row.packing}</td>
                      {quantityColumns.map(([key]) => <td key={key} className="p-2 text-right tabular-nums">{row[key]}</td>)}
                    </tr>
                  ))}
                </tbody>
              ))}
              <tfoot className="bg-muted font-semibold">
                <tr>
                  <th scope="row" colSpan={3} className="p-2 text-left">Total</th>
                  {totals.map((total, index) => <td key={quantityColumns[index][0]} className="p-2 text-right tabular-nums">{total}</td>)}
                </tr>
              </tfoot>
            </table>
          </div>
        </>}
      </CardContent>
    </Card>
  );
}
