import { useMemo, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';
import { movementTemplate } from '@/lib/itemMovementTemplate';
import { purchasingToday } from '@/lib/purchasing';
import { downloadReportTablePdf } from '@/lib/reportTablePdf';
import { reportHeaderBand, saveReportWorkbook, type ReportRowStyle } from '@/lib/reportWorkbookStyle';

const title = 'Movement Report by Value';
const shop = 'New Palace Liquor Shop';
const columns = [
  ['opening', 'Opening Value'], ['purchases', 'Purchases Value'], ['sales_cost', 'Sales Value'], ['retail', 'Sales Retail'],
  ['gp', 'Sales GP %'], ['transfer', 'Transfer Value'], ['adjustment', 'Adjustment Value'], ['closing', 'Closing Value'],
] as const;
const headers = ['Group / Item', 'Description', ...columns.map(([, label]) => label)];
const exportHeaders = ['Group / Item', 'Description', 'Opening value', 'Purchases value', 'Cost value', 'Retail', 'GP %', 'Transfer', 'Adjustment', 'Closing value'];
const columnGroups = [{ label: 'Product', span: 2 }, { label: 'Stock in', span: 2 }, { label: 'Sales', span: 3 }, { label: 'Stock reconciliation', span: 3 }];
const amountKeys = ['opening', 'purchases', 'sales_cost', 'retail', 'transfer', 'adjustment', 'closing'] as const;
const valuationNotes = [
  'Balances and sales use the latest supplier cost available on their respective dates, with the saved product cost as a fallback.',
  'Purchases use recorded receipt costs when available. Adjustment includes stock changes, timing differences and revaluation.',
];
const money = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const groupCodes = new Map<string, string>();
for (const [kind, code, name] of movementTemplate) {
  if (kind === 'group') groupCodes.set(name.toUpperCase(), code);
}

type Amounts = Record<typeof amountKeys[number], number | null>;
type ProductRow = Amounts & { id: string | null; code: string; description: string; main_group: string; subgroup: string | null };
type DisplayRow = Amounts & { key: string; code: string; description: string; kind: 'group' | 'subgroup' | 'detail' | 'total' };
type Report = { available_from: string | null; rows: ProductRow[] | null };
type ExportFormat = 'xlsx' | 'pdf';

function sumAmounts(rows: ProductRow[]): Amounts {
  const total: Amounts = { opening: 0, purchases: 0, sales_cost: 0, retail: 0, transfer: 0, adjustment: 0, closing: 0 };
  for (const row of rows) {
    for (const key of amountKeys) {
      const value = row[key];
      const sum = total[key];
      total[key] = value === null || sum === null ? null : sum + value;
    }
  }
  return total;
}

function groupRows(items: ProductRow[]): DisplayRow[] {
  const groups = new Map<string, ProductRow[]>();
  for (const item of items) {
    const group = groups.get(item.main_group) ?? [];
    group.push(item);
    groups.set(item.main_group, group);
  }

  const rows: DisplayRow[] = [];
  const codeFor = (name: string) => groupCodes.get(name.toUpperCase());
  const ordered = [...groups].sort(([a], [b]) =>
    (codeFor(a) ?? '99').localeCompare(codeFor(b) ?? '99') || a.localeCompare(b));
  for (const [group, products] of ordered) {
    rows.push({ key: `group:${group}`, code: codeFor(group) ?? '', description: group, kind: 'group', ...sumAmounts(products) });
    let lastSubgroup: string | null = null;
    for (const product of products) {
      if (product.subgroup && product.subgroup !== lastSubgroup) {
        rows.push({ key: `subgroup:${group}/${product.subgroup}`, code: '', description: product.subgroup, kind: 'subgroup',
          ...sumAmounts(products.filter(item => item.subgroup === product.subgroup)) });
      }
      lastSubgroup = product.subgroup;
      rows.push({ ...product, key: `item:${product.id ?? 'unknown'}`, kind: 'detail' });
    }
  }
  return [...rows, { key: 'total', code: '', description: 'Total', kind: 'total', ...sumAmounts(items) }];
}

function amountFor(row: DisplayRow, key: typeof columns[number][0]) {
  if (key !== 'gp') return row[key];
  if (row.kind === 'detail' || row.kind === 'subgroup' || row.retail === null || row.retail === 0 || row.sales_cost === null) return null;
  return (row.retail - row.sales_cost) * 100 / row.retail;
}

function displayedAmount(row: DisplayRow, key: typeof columns[number][0], placeholder = '—') {
  const value = amountFor(row, key);
  return value === null ? placeholder : `${money.format(value)}${key === 'gp' ? '%' : ''}`;
}

export function MovementValueReport() {
  const today = purchasingToday();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [error, setError] = useState('');
  const rows = useMemo(() => report?.rows?.length ? groupRows(report.rows) : [], [report]);
  const notes = report?.rows?.some(row => amountKeys.some(key => row[key] === null))
    ? [...valuationNotes, 'Amounts with missing purchase costs are unavailable, including affected totals.'] : valuationNotes;

  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setReport(null);
    setBusy(true);
    setError('');
    try {
      const { data, error: failure } = await supabase.rpc('get_movement_value_report', { p_from: from, p_to: to });
      if (failure) throw failure;
      setReport(data as Report);
    } catch (failure) {
      const code = (failure as { code?: string } | null)?.code;
      setError(code === 'PGRST202' ? 'The database needs an update to load this report.' : 'The movement value report could not be loaded. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function download(format: ExportFormat) {
    if (!rows.length || exporting) return;
    setExporting(format);
    setError('');
    try {
      const filename = `${title} - ${from}${from === to ? '' : ` to ${to}`}`;
      if (format === 'pdf') {
        await downloadReportTablePdf({
          title, shop, from, to, filename, headers: exportHeaders, columnGroups, widths: [20, 47, 26, 26, 26, 26, 18, 26, 29, 29],
          notes: ['All locations', ...notes],
          rows: rows.map(row => ({
            style: row.kind,
            cells: [row.code, `${row.kind === 'detail' ? '  ' : ''}${row.description}`, ...columns.map(([key]) => displayedAmount(row, key, '-'))],
          })),
        });
        return;
      }
      const XLSX = await import('xlsx');
      const metadata = [[shop], [title], ['Location', 'All', 'From', from, 'To', to, 'Currency', 'LKR'], ...notes.map(note => [note]), []];
      const band = reportHeaderBand(columnGroups, metadata.length);
      const sheet = XLSX.utils.aoa_to_sheet([...metadata, band.cells, exportHeaders, ...rows.map(row => [row.code, row.description, ...columns.map(([key]) => {
        const value = amountFor(row, key);
        return key === 'gp' && value !== null ? value / 100 : value;
      })])]);
      sheet['!cols'] = [16, 38, ...columns.map(([key]) => key === 'gp' ? 14 : 20)].map(wch => ({ wch }));
      sheet['!rows'] = metadata.map((_, index) => ({ hpt: index === 1 ? 28 : index === metadata.length - 1 ? 8 : 19 }));
      sheet['!rows'].push({ hpt: 22 }, { hpt: 24 });
      sheet['!merges'] = [...band.merges, ...metadata.flatMap((row, r) => row.length === 1
        ? [{ s: { r, c: 0 }, e: { r, c: headers.length - 1 } }] : [])];
      for (const [rowIndex] of rows.entries()) {
        for (const [columnIndex, [key]] of columns.entries()) {
          const cell = sheet[XLSX.utils.encode_cell({ r: metadata.length + 2 + rowIndex, c: columnIndex + 2 })];
          if (cell) cell.z = key === 'gp' ? '0.00%' : '#,##0.00';
        }
      }
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, 'Movement by Value');
      const styles: Record<number, ReportRowStyle> = { ...Object.fromEntries(metadata.map((_, i) => [i + 1, 'note'])), 2: 'title', [metadata.length + 1]: 'band' };
      rows.forEach((row, i) => {
        if (row.kind !== 'detail') styles[metadata.length + 3 + i] = row.kind === 'total' ? 'total' : 'section';
      });
      saveReportWorkbook(XLSX, workbook, `${filename}.xlsx`, [{ printHeaderFrom: metadata.length + 1,
        headerRow: metadata.length + 2, freezeColumns: 2, rows: styles }]);
    } catch {
      setError(`The ${format === 'xlsx' ? 'Excel' : 'PDF'} report could not be downloaded.`);
    } finally {
      setExporting(null);
    }
  }

  return <Card>
    <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      <form onSubmit={load} className="flex flex-wrap items-end gap-3">
        <Label className="grid gap-1.5">From
          <Input required type="date" value={from} max={to || today} disabled={busy || !!exporting}
            onChange={event => { setFrom(event.target.value); setReport(null); setError(''); }} />
        </Label>
        <Label className="grid gap-1.5">To
          <Input required type="date" value={to} min={from} max={today} disabled={busy || !!exporting}
            onChange={event => { setTo(event.target.value); setReport(null); setError(''); }} />
        </Label>
        <Button type="submit" disabled={busy || !!exporting}>{busy ? 'Loading…' : 'Run report'}</Button>
        {(['xlsx', 'pdf'] as const).map(format => (
          <Button key={format} type="button" variant="outline" disabled={!rows.length || !!exporting} onClick={() => void download(format)}>
            {exporting === format ? 'Downloading…' : format === 'xlsx' ? 'Download Excel' : 'Download PDF'}
          </Button>
        ))}
      </form>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {report?.rows === null && <p role="status" className="text-sm text-muted-foreground">
        {report.available_from ? `Stock history starts on ${report.available_from}. Select a later date range.` : 'No stock history is available yet.'}
      </p>}
      {report?.rows?.length === 0 && <p role="status" className="text-sm">No products for this date range.</p>}
      {rows.length > 0 && <>
        <p className="text-sm text-muted-foreground">{shop} · All locations · {from} to {to} · LKR</p>
        {notes.map(note => <p key={note} className="text-sm text-muted-foreground">{note}</p>)}
        <div className="overflow-x-auto rounded-md border">
          <table aria-label={title} className="w-full min-w-[67rem] text-sm">
            <thead className="bg-muted"><tr>{headers.map((header, index) => <th scope="col" key={header}
              className={`whitespace-nowrap p-2 ${index < 2 ? 'text-left' : 'text-right'}`}>{header}</th>)}</tr></thead>
            <tbody>{rows.map(row => <tr key={row.key} className={row.kind === 'detail' ? 'border-b' : row.kind === 'subgroup' ? 'border-b bg-muted/40 font-medium' : 'border-b bg-muted font-semibold'}>
              <td className="whitespace-nowrap p-2">{row.code}</td>
              <th scope="row" className={`p-2 text-left ${row.kind === 'detail' ? 'pl-6 font-normal' : 'font-semibold'}`}>{row.description}</th>
              {columns.map(([key]) => <td key={key} className="whitespace-nowrap p-2 text-right tabular-nums">
                {displayedAmount(row, key, (row.kind === 'detail' || row.kind === 'subgroup') && key === 'gp' ? '' : '—')}
              </td>)}
            </tr>)}</tbody>
          </table>
        </div>
      </>}
    </CardContent>
  </Card>;
}
