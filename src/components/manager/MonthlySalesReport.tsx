import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';
import { purchasingToday } from '@/lib/purchasing';
import { downloadReportTablePdf } from '@/lib/reportTablePdf';
import { reportHeaderBand, saveReportWorkbook, type ReportRowStyle } from '@/lib/reportWorkbookStyle';

type MonthlySales = {
  supplier_id?: string | null;
  group_id?: string | null;
  code: string | null;
  description: string;
  quantity: number;
  tran_amount?: number;
  disc_amount: number;
  net_amount: number;
  total_cost: number | null;
  gp_percent: number | null;
  sales_contribution_percent?: number | null;
  profit_amount?: number | null;
  profit_contribution_percent?: number | null;
  uses_catalog_cost?: boolean;
};

type Report = { from: string; to: string; rows: MonthlySales[]; total: MonthlySales };
type ExportFormat = 'xlsx' | 'pdf';
type Column = {
  label: string;
  value: (row: MonthlySales) => number | null | undefined;
  format: 'quantity' | 'money' | 'percent';
  pdfWidth: number;
  pdfLabel?: string;
  excelWidth?: number;
};
const supplierColumns: Column[] = [
  { label: 'Quantity', value: row => row.quantity, format: 'quantity', pdfWidth: 22, excelWidth: 12 },
  { label: 'Tran Amt', value: row => row.tran_amount, format: 'money', pdfWidth: 35 },
  { label: 'Disc Amt', value: row => row.disc_amount, format: 'money', pdfWidth: 29 },
  { label: 'Net Amt', value: row => row.net_amount, format: 'money', pdfWidth: 35 },
  { label: 'Tot Cost', value: row => row.total_cost, format: 'money', pdfWidth: 36 },
  { label: 'GP %', value: row => row.gp_percent, format: 'percent', pdfWidth: 28, excelWidth: 12 },
];
const groupColumns: Column[] = [
  { label: 'Quantity', value: row => row.quantity, format: 'quantity', pdfWidth: 18, excelWidth: 12 },
  { label: 'Disc', value: row => row.disc_amount, format: 'money', pdfWidth: 19 },
  { label: 'Sales Amt', value: row => row.net_amount, format: 'money', pdfWidth: 27 },
  { label: 'Sales Contribution %', value: row => row.sales_contribution_percent, format: 'percent', pdfWidth: 27, pdfLabel: 'Sales\nContribution %', excelWidth: 23 },
  { label: 'Cost', value: row => row.total_cost, format: 'money', pdfWidth: 27 },
  { label: 'Profit Amount', value: row => row.profit_amount, format: 'money', pdfWidth: 27 },
  { label: 'GP %', value: row => row.gp_percent, format: 'percent', pdfWidth: 16, excelWidth: 12 },
  { label: 'Profit Contribution %', value: row => row.profit_contribution_percent, format: 'percent', pdfWidth: 27, pdfLabel: 'Profit\nContribution %', excelWidth: 23 },
  { label: 'GP Target', value: () => null, format: 'percent', pdfWidth: 19, excelWidth: 12 },
  { label: 'Diff. GP %', value: () => null, format: 'percent', pdfWidth: 20, excelWidth: 12 },
];
const supplierBands = [{ label: 'Supplier', span: 2 }, { label: 'Sales', span: 4 }, { label: 'Profitability', span: 2 }];
const groupBands = [{ label: 'Product group', span: 2 }, { label: 'Sales', span: 4 },
  { label: 'Profitability', span: 4 }, { label: 'GP targets', span: 2 }];
const shop = 'New Palace Liquor Shop';
const catalogCostNote = 'When a historical purchase is unavailable, the report uses the product’s current purchase price.';
const missingCostNote = 'Cost and profit figures are blank where neither a historical purchase nor a product purchase price is available.';
const pieces = new Intl.NumberFormat('en-LK');
const money = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function reportNotes(report: Report) {
  const notes: string[] = [];
  if (report.total.uses_catalog_cost) notes.push(catalogCostNote);
  if (report.total.total_cost === null) notes.push(missingCostNote);
  return notes;
}

function formatValue(row: MonthlySales, column: Column, empty = '—') {
  const value = column.value(row);
  if (value == null) return empty;
  if (column.format === 'quantity') return pieces.format(value);
  return `${money.format(value)}${column.format === 'percent' ? '%' : ''}`;
}

function AmountCells({ row, columns }: { row: MonthlySales; columns: Column[] }) {
  return columns.map(column => (
    <td key={column.label} className="whitespace-nowrap p-2 text-right tabular-nums">
      {formatValue(row, column)}
    </td>
  ));
}

async function downloadPdf(report: Report, filename: string, title: string, byGroup: boolean, columns: Column[]) {
  await downloadReportTablePdf({
    title, shop, filename, from: report.from, to: report.to, notes: reportNotes(report),
    headers: [byGroup ? 'Group' : 'Code', 'Description', ...columns.map(column => column.pdfLabel ?? column.label)],
    columnGroups: byGroup ? groupBands : supplierBands,
    widths: [...(byGroup ? [16, 30] : [25, 63]), ...columns.map(column => column.pdfWidth)],
    rows: [
      ...report.rows.map(row => ({
        style: 'detail' as const,
        cells: [row.code ?? '-', row.description, ...columns.map(column => formatValue(row, column, '-'))],
      })),
      { style: 'total', cells: ['', 'Total', ...columns.map(column => formatValue(report.total, column, '-'))] },
    ],
  });
}

export function MonthlySupplierSalesReport() {
  return <MonthlySalesReport byGroup={false} />;
}

export function MonthlyGroupSalesReport() {
  return <MonthlySalesReport byGroup />;
}

function MonthlySalesReport({ byGroup }: { byGroup: boolean }) {
  const title = byGroup ? 'Monthly Sales by Group' : 'Monthly Sales by Supplier';
  const columns = byGroup ? groupColumns : supplierColumns;
  const headers = [byGroup ? 'Group' : 'Code', 'Description', ...columns.map(column => column.label)];
  const currentMonth = purchasingToday().slice(0, 7);
  const [month, setMonth] = useState(currentMonth);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [error, setError] = useState('');

  async function loadReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setReport(null);
    try {
      const { data, error: failure } = await supabase.rpc(byGroup ? 'get_monthly_group_sales' : 'get_monthly_supplier_sales', { p_month: `${month}-01` });
      if (failure) throw failure;
      setReport(data as Report);
    } catch (failure) {
      const code = (failure as { code?: unknown } | null)?.code;
      if (code === '42501') setError('An active manager account is required to load this report.');
      else if (code === 'PGRST202' || code === '42703' || code === '42883') {
        setError(`The database needs an update to load this report (${code}).`);
      } else setError(`${title} could not be loaded. Try again.`);
    } finally {
      setBusy(false);
    }
  }

  async function downloadReport(format: ExportFormat) {
    if (!report?.rows.length || exporting) return;
    setExporting(format);
    setError('');
    try {
      const filename = `${title} - ${report.from.slice(0, 7)}`;
      if (format === 'pdf') {
        await downloadPdf(report, filename, title, byGroup, columns);
        return;
      }
      const XLSX = await import('xlsx');
      const rows = [...report.rows, report.total];
      const detail = rows.map(row => {
        const values = columns.map(column => {
          const value = column.value(row);
          return value == null ? null : column.format === 'percent' ? value / 100 : value;
        });
        return [row.code, row.description, ...values];
      });
      const metadata = [[shop], [title], ['From', report.from, 'To', report.to], ...reportNotes(report).map(note => [note]), []];
      const band = reportHeaderBand(byGroup ? groupBands : supplierBands, metadata.length);
      const sheet = XLSX.utils.aoa_to_sheet([...metadata, band.cells, headers, ...detail]);
      sheet['!cols'] = [14, 32, ...columns.map(column => column.excelWidth ?? 17)].map(wch => ({ wch }));
      sheet['!rows'] = metadata.map((_, index) => ({ hpt: index === 1 ? 28 : index === metadata.length - 1 ? 8 : 19 }));
      sheet['!rows'].push({ hpt: 22 }, { hpt: 30 });
      sheet['!merges'] = [...band.merges, ...metadata.flatMap((row, r) => row.length === 1
        ? [{ s: { r, c: 0 }, e: { r, c: headers.length - 1 } }] : [])];
      for (let row = metadata.length + 2; row < metadata.length + rows.length + 2; row++) {
        for (const [index, column] of columns.entries()) {
          const cell = sheet[XLSX.utils.encode_cell({ r: row, c: index + 2 })];
          if (cell) cell.z = column.format === 'quantity' ? '#,##0' : column.format === 'percent' ? '0.00%' : '#,##0.00';
        }
      }
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, byGroup ? 'Sales by Group' : 'Sales by Supplier');
      const styles: Record<number, ReportRowStyle> = {
        ...Object.fromEntries(metadata.map((_, i) => [i + 1, 'note'])),
        2: 'title', [metadata.length + 1]: 'band', [metadata.length + rows.length + 2]: 'total',
      };
      saveReportWorkbook(XLSX, workbook, `${filename}.xlsx`, [{ headerRow: metadata.length + 2,
        printHeaderFrom: metadata.length + 1, freezeColumns: 2, rows: styles }]);
    } catch {
      setError(`The ${format === 'xlsx' ? 'Excel' : 'PDF'} report could not be downloaded.`);
    } finally {
      setExporting(null);
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={loadReport} className="flex flex-wrap items-end gap-3">
          <Label className="grid gap-1.5">Month
            <Input type="month" required max={currentMonth} value={month} disabled={busy || !!exporting}
              onChange={event => { setMonth(event.target.value); setReport(null); setError(''); }} />
          </Label>
          <Button type="submit" disabled={busy || !!exporting}>{busy ? 'Loading…' : 'Run report'}</Button>
          <Button type="button" variant="outline" onClick={() => void downloadReport('xlsx')} disabled={!report?.rows.length || !!exporting}>
            {exporting === 'xlsx' ? 'Downloading…' : 'Download Excel'}
          </Button>
          <Button type="button" variant="outline" onClick={() => void downloadReport('pdf')} disabled={!report?.rows.length || !!exporting}>
            {exporting === 'pdf' ? 'Downloading…' : 'Download PDF'}
          </Button>
        </form>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {report && (
          <p className="text-sm text-muted-foreground">{shop} · {report.from} to {report.to} · LKR</p>
        )}
        {report?.rows.length === 0 && <p role="status" className="text-sm">No sales for this month.</p>}
        {!!report?.rows.length && <>
          {reportNotes(report).map(note => <p key={note} className="text-sm text-muted-foreground">{note}</p>)}
          <div className="overflow-x-auto rounded-md border">
            <table aria-label={title} className={`w-full text-sm ${byGroup ? 'min-w-[69rem]' : 'min-w-[48rem]'}`}>
              <thead className="bg-muted">
                <tr>{headers.map((header, index) => (
                  <th key={header} scope="col" className={`whitespace-nowrap p-2 ${index < 2 ? 'text-left' : 'text-right'}`}>{header}</th>
                ))}</tr>
              </thead>
              <tbody>{report.rows.map(row => (
                <tr key={(byGroup ? row.group_id : row.supplier_id) ?? 'unassigned'} className="border-b">
                  <td className="whitespace-nowrap p-2">{row.code ?? '—'}</td>
                  <th scope="row" className="p-2 text-left font-medium">{row.description}</th>
                  <AmountCells row={row} columns={columns} />
                </tr>
              ))}</tbody>
              <tfoot className="bg-muted font-semibold">
                <tr>
                  <th scope="row" colSpan={2} className="p-2 text-left">Total</th>
                  <AmountCells row={report.total} columns={columns} />
                </tr>
              </tfoot>
            </table>
          </div>
        </>}
      </CardContent>
    </Card>
  );
}
