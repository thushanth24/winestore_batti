import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';
import {
  buildItemMovementExport, downloadItemMovementReport, itemMovementHeaders as headers, type ItemMovement,
} from '@/lib/itemMovementExport';

type Report = { available_from: string | null; rows: ItemMovement[] | null };

export function ItemMovementReport() {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Colombo' }).format(new Date());
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null);

  const orderedReport = report?.rows?.length ? buildItemMovementExport(report.rows) : null;
  const totals = orderedReport?.rows.find(row => row.kind === 'total')?.cells.slice(3) ?? [];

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

  async function exportReport(format: 'xlsx' | 'pdf') {
    if (!report?.rows?.length || exporting) return;
    setExporting(format);
    setError('');
    try {
      await downloadItemMovementReport(format, from, to, report.rows);
    } catch {
      setError(`The ${format === 'xlsx' ? 'Excel' : 'PDF'} file could not be downloaded.`);
    } finally {
      setExporting(null);
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle>Item Movement Report By Group</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={loadReport} className="flex flex-wrap items-end gap-3">
          <Label className="grid gap-1.5">Location<Input value="All" readOnly className="w-24" /></Label>
          <Label className="grid gap-1.5">Date
            <Input type="date" required max={to} value={from} disabled={busy || !!exporting}
              onChange={event => { setFrom(event.target.value); setReport(null); setError(''); }} />
          </Label>
          <Label className="grid gap-1.5">To
            <Input type="date" required min={from} max={today} value={to} disabled={busy || !!exporting}
              onChange={event => { setTo(event.target.value); setReport(null); setError(''); }} />
          </Label>
          <Button type="submit" disabled={busy || !!exporting}>{busy ? 'Loading…' : 'Run report'}</Button>
          <Button type="button" variant="outline" onClick={() => void exportReport('xlsx')} disabled={!report?.rows?.length || !!exporting}>
            {exporting === 'xlsx' ? 'Downloading…' : 'Download Excel'}
          </Button>
          <Button type="button" variant="outline" onClick={() => void exportReport('pdf')} disabled={!report?.rows?.length || !!exporting}>
            {exporting === 'pdf' ? 'Downloading…' : 'Download PDF'}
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
          {orderedReport?.notes.map(note => <p key={note} className="text-sm text-muted-foreground">{note}</p>)}
          <div className="overflow-x-auto rounded-md border">
            <table aria-label="Item movement report by group" className="w-full min-w-[110rem] text-sm">
              <thead className="bg-muted">
                <tr>{headers.map((header, index) => (
                  <th scope="col" key={header} className={`whitespace-nowrap p-2 ${index < 3 ? 'text-left' : 'text-right'}`}>{header}</th>
                ))}</tr>
              </thead>
              <tbody>
                {orderedReport?.rows.filter(row => row.kind !== 'total').map((row, index) => (
                  row.kind === 'group' || row.kind === 'subgroup' ? (
                    <tr key={index} className={`border-y ${row.kind === 'group' ? 'bg-muted' : 'bg-muted/50'}`}>
                      <td className="p-2 font-semibold">{row.cells[0]}</td>
                      <th colSpan={headers.length - 1} className="p-2 text-left">{row.cells[1]}</th>
                    </tr>
                  ) : (
                    <tr key={index} className={`border-b ${row.kind === 'subtotal' ? 'bg-muted/30 font-semibold' : ''}`}>
                      {row.cells.map((cell, column) => column === 1 ? (
                        <th key={column} scope="row" className="p-2 text-left font-normal">{cell}</th>
                      ) : <td key={column} className={`p-2 ${column >= 3 ? 'text-right tabular-nums' : ''}`}>{cell ?? '—'}</td>)}
                    </tr>
                  )
                ))}
              </tbody>
              <tfoot className="bg-muted font-semibold">
                <tr>
                  <th scope="row" colSpan={3} className="p-2 text-left">Total</th>
                  {totals.map((total, index) => <td key={headers[index + 3]} className="p-2 text-right tabular-nums">{total ?? '—'}</td>)}
                </tr>
              </tfoot>
            </table>
          </div>
        </>}
      </CardContent>
    </Card>
  );
}
