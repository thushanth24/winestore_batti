import { dailyCashReconciliationSections, type DailyCashReconciliation } from './dailyCashReconciliation';
import { cashWorksheetRows } from './dailyCashWorksheet';

type Value = string | number | null;
type Row = { cells: Value[]; kind?: 'heading' | 'labels' | 'total' };

const coverageNote = 'Blank fields are unrecorded. Safe totals reflect ledger movements. Coin counts are from drawers. Amounts in LKR.';
const columnWidths = [0.29, 0.20, 0.25, 0.26];
const amount = new Intl.NumberFormat('en-LK', { maximumFractionDigits: 2 });

function worksheet(report: DailyCashReconciliation) {
  const sections = new Map(dailyCashReconciliationSections(report).map(section => [section.title, section]));
  const block = (title: string, rows: Value[][], labels?: string[], total?: Value[]): Row[] => [
    { cells: [title], kind: 'heading' },
    ...(labels ? [{ cells: labels, kind: 'labels' as const }] : []),
    ...rows.map(cells => ({ cells })),
    ...(total ? [{ cells: total, kind: 'total' as const }] : []),
    { cells: [] },
  ];
  const section = (name: string, title = name) => {
    const source = sections.get(name)!;
    return block(title, source.rows.length ? source.rows : [source.columns.map(() => null)], source.columns, source.total);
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
  const margin = 18;
  const gap = 5;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const width = (pageWidth - 2 * margin - 2 * gap) / 3;
  const lanes = worksheet(report).map(rows => ({ rows, index: 0, heading: '' }));
  let page = 0;

  function drawRow(row: Row, x: number, y: number, limit: number) {
    if (!row.cells.length) return y + 6;
    const fontSize = row.kind === 'heading' ? 9 : 7.6;
    doc.setFont('helvetica', row.kind ? 'bold' : 'normal');
    doc.setFontSize(fontSize);
    let column = 0;
    const cells = spans(row.cells.length).map((span, index) => {
      const cellWidth = columnWidths.slice(column, column + span).reduce((sum, portion) => sum + portion * width, 0);
      column += span;
      const value = row.cells[index];
      const label = typeof value === 'number' ? amount.format(value) : value ?? '';
      const lines: string[] = doc.splitTextToSize(label, cellWidth - 7);
      return { cellWidth, lines, numeric: typeof value === 'number' };
    });
    const lineHeight = fontSize * 1.17;
    const height = Math.max(15, ...cells.map(cell => cell.lines.length * lineHeight + 6));
    if (y + height > limit) return null;
    for (const { cellWidth, lines, numeric } of cells) {
      if (row.kind === 'heading') doc.setFillColor('#89d0ed');
      else if (row.kind) doc.setFillColor('#e8f5fa');
      doc.setLineWidth(0.4);
      doc.setDrawColor('#43545c');
      doc.rect(x, y, cellWidth, height, row.kind ? 'FD' : 'S');
      const align = row.kind === 'heading' ? 'center' : numeric ? 'right' : 'left';
      const textX = align === 'center' ? x + cellWidth / 2 : numeric ? x + cellWidth - 3 : x + 3;
      doc.text(lines, textX, y + fontSize + 2, { align });
      x += cellWidth;
    }
    return y + height;
  }

  while (lanes.some(lane => lane.index < lane.rows.length)) {
    const start = lanes.reduce((total, lane) => total + lane.index, 0);
    if (page++) doc.addPage();
    doc.setFillColor('#89d0ed');
    doc.rect(margin, margin, pageWidth - 2 * margin, 30, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.text(report.date, pageWidth / 2, margin + 20, { align: 'center' });
    lanes.forEach((lane, column) => {
      let y = margin + 36;
      const x = margin + column * (width + gap);
      if (lane.index < lane.rows.length && !lane.rows[lane.index].kind && lane.heading) {
        y = drawRow({ cells: [lane.heading], kind: 'heading' }, x, y, pageHeight - 38)!;
      }
      while (lane.index < lane.rows.length) {
        const row = lane.rows[lane.index];
        const nextY = drawRow(row, x, y, pageHeight - 38);
        if (nextY === null) break;
        if (row.kind === 'heading') lane.heading = String(row.cells[0]);
        lane.index++;
        y = nextY;
      }
    });
    if (lanes.reduce((total, lane) => total + lane.index, 0) === start) throw new Error('A worksheet row exceeds the PDF page height.');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.text(doc.splitTextToSize(coverageNote, pageWidth - 2 * margin - 25), margin, pageHeight - 24);
    doc.text(String(page), pageWidth - margin, pageHeight - 24, { align: 'right' });
  }
  doc.save(`daily-cash-reconciliation-${report.date}.pdf`);
}

export async function downloadReconciliationExcel(report: DailyCashReconciliation) {
  const module = await import('xlsx');
  const excel = module.default ?? module;
  const { CFB, utils } = excel;
  const lanes = worksheet(report);
  const last = Math.max(...lanes.map(lane => lane.length)) + 2;
  const sheet = utils.aoa_to_sheet([]);
  const styles = new Map<string, number>();
  const merges = sheet['!merges'] = [];
  const heights = sheet['!rows'] = Array.from({ length: last }, () => ({ hpt: 16 }));
  const widths = [12, 9, 11, 12, 2, 12, 9, 11, 12, 2, 12, 9, 11, 12];
  sheet['!cols'] = widths.map(wch => ({ wch }));

  function cell(row: number, col: number, span: number, value: Value, style: number) {
    if (span > 1) merges.push({ s: { r: row, c: col }, e: { r: row, c: col + span - 1 } });
    for (let offset = 0; offset < span; offset++) {
      const address = utils.encode_cell({ r: row, c: col + offset });
      const content = offset === 0 ? value ?? '' : '';
      sheet[address] = { t: typeof content === 'number' ? 'n' : 's', v: content };
      styles.set(address, style);
    }
  }

  cell(0, 0, 14, report.date, 5);
  heights[0].hpt = 28;
  lanes.forEach((lane, index) => lane.forEach((row, offset) => {
    if (!row.cells.length) return;
    let column = index * 5;
    spans(row.cells.length).forEach((span, i) => {
      const value = row.cells[i];
      const style = row.kind === 'heading' ? 1 : row.kind === 'labels' ? 4 : row.kind === 'total'
        ? typeof value === 'number' ? 7 : 6 : typeof value === 'number' ? 3 : 2;
      cell(offset + 1, column, span, value, style);
      const available = widths.slice(column, column + span).reduce((sum, width) => sum + width, 0);
      if (typeof value === 'string') heights[offset + 1].hpt = Math.max(heights[offset + 1].hpt, 15 * Math.ceil(value.length / available));
      column += span;
    });
  }));
  cell(last - 1, 0, 14, coverageNote, 0);
  sheet['!ref'] = `A1:N${last}`;
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, 'Daily Cash');
  const archive = CFB.read(new Uint8Array(excel.write(book, { type: 'array', bookType: 'xlsx' })), { type: 'array' });
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  function writePart(path: string, update: (current: string) => string) {
    const part = CFB.find(archive, path);
    if (!part) throw new Error(`Missing workbook part ${path}`);
    part.content = encoder.encode(update(decoder.decode(part.content)));
    part.size = part.content.length;
  }

  writePart('/xl/styles.xml', () => worksheetStyles);
  writePart('/xl/worksheets/sheet1.xml', xml => xml
    .replace(/<c r="([A-Z]+\d+)"/g, (tag, address: string) => `${tag} s="${styles.get(address) ?? 0}"`)
    .replace(/<pageMargins[^>]*\/>/, '')
    .replace('</worksheet>', '<pageMargins left="0.25" right="0.25" top="0.25" bottom="0.25" header="0" footer="0"/><pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/></worksheet>')
    .replace('<dimension ', '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension '));
  const file = new Blob([new Uint8Array(CFB.write(archive, { fileType: 'zip', type: 'array', compression: true }))], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = `daily-cash-reconciliation-${report.date}.xlsx`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const cellStyle = (font: number, fill: number, border: number, format: number, align: string) =>
  `<xf xfId="0" fontId="${font}" fillId="${fill}" borderId="${border}" numFmtId="${format}" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="${align}" vertical="center" wrapText="1"/></xf>`;

const worksheetStyles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>
<fonts count="3"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="18"/><name val="Calibri"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF89D0ED"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8F5FA"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${['left', 'right', 'top', 'bottom'].map(side => `<${side} style="thin"><color rgb="FF43545C"/></${side}>`).join('')}<diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="8">${[
    cellStyle(0, 0, 0, 0, 'left'), cellStyle(1, 2, 1, 0, 'center'), cellStyle(0, 0, 1, 0, 'left'), cellStyle(0, 0, 1, 164, 'right'),
    cellStyle(1, 3, 1, 0, 'left'), cellStyle(2, 2, 1, 0, 'center'), cellStyle(1, 3, 1, 0, 'left'), cellStyle(1, 3, 1, 164, 'right'),
  ].join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
