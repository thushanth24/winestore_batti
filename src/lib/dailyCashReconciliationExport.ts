import { dailyCashReconciliationSections, type DailyCashReconciliation } from './dailyCashReconciliation';
import { cashWorksheetRows } from './dailyCashWorksheet';
import { reportPdfColors as colors } from './reportTablePdf';
import { saveReportWorkbook, type ReportRowStyle, type ReportSheetStyle } from './reportWorkbookStyle';

type Value = string | number | null;
type Row = { cells: Value[]; kind?: 'heading' | 'labels' | 'total'; widths?: number[] };

const coverageNote = 'Blank fields are unrecorded. Safe totals reflect ledger movements. Coin counts are from drawers. Amounts in LKR.';
const columnWidths = [0.29, 0.20, 0.25, 0.26];
const amount = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function worksheet(report: DailyCashReconciliation) {
  const sections = new Map(dailyCashReconciliationSections(report).map(section => [section.title, section]));
  const block = (title: string, rows: Value[][], labels?: string[], total?: Value[]): Row[] => {
    const widths = labels?.length === 3 && ['Reason', 'Description'].includes(labels[1]) ? [1, 2, 1] : undefined;
    return [
      { cells: [title], kind: 'heading' },
      ...(labels ? [{ cells: labels, kind: 'labels' as const, widths }] : []),
      ...rows.map(cells => ({ cells, widths })),
      ...(total ? [{ cells: total, kind: 'total' as const, widths }] : []),
      { cells: [] },
    ];
  };
  const section = (name: string, title = name) => {
    const source = sections.get(name)!;
    return block(title, source.rows.length ? source.rows : [source.columns.map((_, index) => index === 0 ? 'No activity recorded' : null)], source.columns, source.total);
  };
  const safe = report.safe_totals;
  const counts = cashWorksheetRows(report.drawers);
  return [
    [
      ...section('Pay-in', 'PAY IN'), ...section('Cash out', 'CASH OUT'),
      ...section('Credit balances', 'CREDIT BALANCES'), ...section('Recorded expenses', 'RECORDED EXPENSES'),
    ],
    [
      ...block('SAFE', [['Previous recorded net', safe.previous], ['Adjustment', null], ['Deposits today', safe.deposits],
        ['Withdrawals today', safe.withdrawals]], undefined, ['Recorded net', safe.net]),
      ...section('Safe activity', 'SAFE MOVEMENTS'),
      ...block('COINS', [['Previous safe coins', null], ['Safe coins today', null], ['Adjustments', null]], undefined, ['Counted drawer coins', counts.coins]),
      ...block('CARD', [['HNB (POS)', report.payments.seylan ?? 0], ['DFCC (POS)', report.payments.dfcc ?? 0],
        ['Bank transfer (POS)', report.payments.bank_transfer ?? 0], ['Terminal reading', null], ['Cashback deducted', null], ['Difference', null]]),
      ...block('CASHBACK', [['Terminal reading', null], ['Cash paid out', null], ['Difference / commission', null]]),
      ...section('Sales and settlement', 'POS SETTLEMENT'),
    ],
    [
      ...block('CASH BALANCE', [['Expected cash', counts.expected], ['Counted cash', counts.total],
        ['Short quantity', null], ['Excess quantity', null]], undefined, ['Drawer short / excess', counts.difference]),
      ...block('SHORT / EXCESS', [['Drawer short', counts.difference === null ? null : Math.max(0, -counts.difference)],
        ['Drawer excess', counts.difference === null ? null : Math.max(0, counts.difference)], ['Manual adjustments', null]]),
      ...section('Credit sales', 'CREDIT SALES'), ...section('Customer payments', 'CUSTOMER PAYMENTS'),
    ],
  ];
}

function spans(length: number): number[] {
  if (length === 1) return [4];
  if (length === 2) return [3, 1];
  if (length === 3) return [2, 1, 1];
  return [1, 1, 1, 1];
}

export async function downloadReconciliationPdf(report: DailyCashReconciliation) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  doc.setProperties({ title: 'Daily Cash Reconciliation', subject: report.date });
  const margin = 42;
  const right = doc.internal.pageSize.getWidth() - margin;
  const width = right - margin;
  const pageHeight = doc.internal.pageSize.getHeight();
  const bottom = pageHeight - 54;
  const lineHeight = 12;
  let y = 0;
  let stripe = false;
  const [operations, settlement, cash] = worksheet(report);
  const sections: { title: string; labels?: Row; rows: Row[] }[] = [];
  for (const row of [...cash, ...operations, ...settlement]) {
    if (row.kind === 'heading') sections.push({ title: String(row.cells[0]), rows: [] });
    else if (row.kind === 'labels') sections.at(-1)!.labels = row;
    else if (row.cells.length) sections.at(-1)!.rows.push(row);
  }

  function pageHeading(first: boolean) {
    doc.setFillColor(colors.accent);
    doc.rect(margin, 26, width, 2, 'F');
    doc.setTextColor(colors.ink);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('New Palace Liquor Shop', margin, 44);
    doc.setFontSize(19);
    doc.text('Daily Cash Reconciliation', margin, 68);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(colors.muted);
    doc.text(report.date + '  |  LKR', right, 68, { align: 'right' });
    y = 85;
    if (first) {
      const lines: string[] = doc.splitTextToSize(coverageNote, width - 20);
      const height = 15 + lines.length * 11;
      doc.setFillColor(colors.stripe);
      doc.rect(margin, y, width, height, 'F');
      doc.text(lines, margin + 10, y + 13);
      y += height + 14;
    }
  }

  function measure(row: Row) {
    doc.setFont('helvetica', row.kind ? 'bold' : 'normal');
    doc.setFontSize(10);
    let column = 0;
    const cells = (row.widths ?? spans(row.cells.length)).map((span, index) => {
      const cellWidth = columnWidths.slice(column, column + span).reduce((sum, portion) => sum + width * portion, 0);
      column += span;
      const value = row.cells[index];
      const text = typeof value === 'number' ? amount.format(value) : value ?? '';
      return { cellWidth, lines: doc.splitTextToSize(text, cellWidth - 16) as string[],
        numeric: typeof value === 'number' || (row.kind === 'labels' && /amount|opening|closing/i.test(text)) };
    });
    return { cells, height: Math.max(...cells.map(cell => cell.lines.length)) * lineHeight + 9 };
  }

  function draw(row: Row, cells: ReturnType<typeof measure>['cells'], offset: number, count: number) {
    doc.setFont('helvetica', row.kind ? 'bold' : 'normal');
    doc.setFontSize(10);
    doc.setTextColor(colors.ink);
    doc.setFillColor(row.kind === 'labels' ? colors.section : row.kind === 'total' ? colors.total : stripe ? colors.stripe : '#ffffff');
    const height = count * lineHeight + 9;
    doc.rect(margin, y, width, height, 'F');
    let x = margin;
    for (const { cellWidth, lines, numeric } of cells) {
      doc.text(lines.slice(offset, offset + count), numeric ? x + cellWidth - 8 : x + 8, y + 13,
        { align: numeric ? 'right' : 'left', lineHeightFactor: 1.2 });
      x += cellWidth;
    }
    doc.setDrawColor(colors.line);
    doc.setLineWidth(0.4);
    doc.line(margin, y + height, right, y + height);
    y += height;
  }

  function sectionHeading(section: typeof sections[number], continued: boolean) {
    doc.setFillColor(colors.header);
    doc.rect(margin, y, width, 24, 'F');
    doc.setTextColor('#ffffff');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(continued ? section.title + ' (continued)' : section.title, margin + 8, y + 16);
    y += 24;
    if (section.labels) {
      const heading = measure(section.labels);
      draw(section.labels, heading.cells, 0, (heading.height - 9) / lineHeight);
    }
  }

  pageHeading(true);
  for (const section of sections) {
    const first = section.rows[0];
    const needed = 24 + (section.labels ? measure(section.labels).height : 0) + (first ? Math.min(measure(first).height, 60) : 0);
    if (y + needed > bottom) {
      doc.addPage();
      pageHeading(false);
    }
    stripe = false;
    sectionHeading(section, false);
    for (const row of section.rows) {
      const { cells, height } = measure(row);
      if (y + Math.min(height, 60) > bottom) {
        doc.addPage();
        pageHeading(false);
        sectionHeading(section, true);
      }
      const totalLines = (height - 9) / lineHeight;
      let offset = 0;
      while (offset < totalLines) {
        const count = Math.min(totalLines - offset, Math.max(1, Math.floor((bottom - y - 9) / lineHeight)));
        draw(row, cells, offset, count);
        offset += count;
        if (offset < totalLines) {
          doc.addPage();
          pageHeading(false);
          sectionHeading(section, true);
        }
      }
      stripe = !stripe;
    }
    y += 14;
  }

  const pages = doc.getNumberOfPages();
  for (let index = 1; index <= pages; index++) {
    doc.setPage(index);
    doc.setDrawColor(colors.line);
    doc.line(margin, pageHeight - 36, right, pageHeight - 36);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(colors.muted);
    doc.text('Daily Cash Reconciliation', margin, pageHeight - 23);
    doc.text('Page ' + index + ' of ' + pages, right, pageHeight - 23, { align: 'right' });
  }
  doc.save('daily-cash-reconciliation-' + report.date + '.pdf');
}

export async function downloadReconciliationExcel(report: DailyCashReconciliation) {
  const excel = await import('xlsx');
  const { utils } = excel;
  const [operations, settlement, cash] = worksheet(report);
  const workbook = utils.book_new();
  const layouts: ReportSheetStyle[] = [];
  const sections = [
    { name: 'Daily Cash', label: 'Cash Balance and Credit', rows: cash },
    { name: 'Cash Movements', label: 'Cash Movements and Expenses', rows: operations },
    { name: 'Safe and Settlement', label: 'Safe, Cards and POS Settlement', rows: settlement },
  ];

  for (const section of sections) {
    const records: Value[][] = [['Daily Cash Reconciliation'], ['New Palace Liquor Shop | ' + report.date + ' | LKR'], [coverageNote], [], [section.label]];
    const styles: Record<number, ReportRowStyle> = { 1: 'title', 2: 'note', 3: 'note', 5: 'band' };
    const merge = (r: number, c: number, span: number) => ({ s: { r, c }, e: { r, c: c + span - 1 } });
    const merges = [0, 1, 2, 4].map(row => merge(row, 0, 4));
    const numeric: { r: number; c: number }[] = [];
    const heights = [30, 19, 27, 8, 22];

    for (const row of section.rows) {
      const index = records.length;
      if (!row.cells.length) {
        records.push([]);
        heights.push(8);
        continue;
      }

      const cells: Value[] = [];
      (row.widths ?? spans(row.cells.length)).forEach((span, i) => {
        const column = cells.length;
        const value = row.cells[i];
        cells.push(value, ...Array<string>(span - 1).fill(''));
        if (span > 1) merges.push(merge(index, column, span));
        if (typeof value === 'number') numeric.push({ r: index, c: column });
      });
      if (row.kind) styles[index + 1] = row.kind === 'heading' ? 'section' : row.kind === 'labels' ? 'header' : 'total';
      records.push(cells);
      heights.push(row.kind ? 22 : 19);
    }

    const sheet = utils.aoa_to_sheet(records);
    sheet['!cols'] = [27, 25, 25, 20].map(wch => ({ wch }));
    sheet['!rows'] = heights.map(hpt => ({ hpt }));
    sheet['!merges'] = merges;
    for (const address of numeric) sheet[utils.encode_cell(address)].z = '#,##0.00';
    utils.book_append_sheet(workbook, sheet, section.name);
    layouts.push({ headerRow: 5, printHeaderFrom: 1, landscape: false, rows: styles });
  }
  saveReportWorkbook(excel, workbook, 'daily-cash-reconciliation-' + report.date + '.xlsx', layouts);
}
