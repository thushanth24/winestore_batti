export type ReportColumnGroup = { label: string; span: number };
type ReportPdfRow = { cells: string[]; style: 'detail' | 'group' | 'subgroup' | 'subtotal' | 'total' };
type ReportPdf = {
  title: string;
  shop: string;
  from: string;
  to: string;
  filename: string;
  headers: string[];
  columnGroups?: ReportColumnGroup[];
  widths: number[];
  notes: string[];
  rows: ReportPdfRow[];
  paper?: 'a4' | 'a3';
  textColumns?: number;
  fontSize?: number;
  units?: string;
};

export const reportPdfColors = {
  ink: '#172e35', muted: '#52666b', header: '#193b43', line: '#dbe4e2', stripe: '#f5f8f7', section: '#eaf2ef', total: '#dceae4', accent: '#b39256',
};

export async function downloadReportTablePdf({ title, shop, from, to, filename, headers, columnGroups, widths, notes, rows,
  paper = 'a4', textColumns = 2, fontSize = 9, units = 'LKR' }: ReportPdf) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'landscape', format: paper });
  doc.setProperties({ title, subject: `${from} to ${to}` });
  const left = 12;
  const tableWidth = widths.reduce((sum, width) => sum + width, 0);
  const bottom = doc.internal.pageSize.getHeight() - 16;
  const colors = reportPdfColors;
  const lineHeight = fontSize * 0.42;
  let y = 0;
  let detailIndex = 0;
  let group = '';
  let subgroup = '';

  function measure(values: string[], style: 'header' | ReportPdfRow['style']) {
    doc.setFont('helvetica', style === 'detail' ? 'normal' : 'bold');
    doc.setFontSize(fontSize);
    const lines = widths.map((width, index): string[] => doc.splitTextToSize(values[index] ?? '', width - 4));
    return { lines, height: Math.max(...lines.map(parts => parts.length)) * lineHeight + 3.4 };
  }

  function paint(lines: string[][], height: number, style: 'header' | ReportPdfRow['style']) {
    const dark = (style === 'header' && !columnGroups) || style === 'group';
    doc.setFont('helvetica', style === 'detail' ? 'normal' : 'bold');
    doc.setFontSize(fontSize);
    doc.setTextColor(dark ? '#ffffff' : colors.ink);
    doc.setFillColor(dark ? colors.header : style === 'total' ? colors.total :
      style !== 'detail' ? colors.section : detailIndex % 2 ? colors.stripe : '#ffffff');
    doc.rect(left, y, tableWidth, height, 'F');
    doc.setDrawColor(colors.line);
    doc.setLineWidth(0.2);
    doc.line(left, y + height, left + tableWidth, y + height);
    let x = left;
    for (const [index, parts] of lines.entries()) {
      const rightAligned = index >= textColumns;
      doc.text(parts, rightAligned ? x + widths[index] - 2 : x + 2, y + lineHeight + 0.8, {
        align: rightAligned ? 'right' : 'left', lineHeightFactor: 1.17,
      });
      x += widths[index];
    }
    y += height;
  }

  function drawHeader(firstPage: boolean, continued = '') {
    doc.setFillColor(colors.accent);
    doc.rect(left, 9.5, tableWidth, 0.65, 'F');
    doc.setTextColor(colors.ink);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(shop, left, 15);
    doc.setFontSize(17);
    doc.text(title, left, 23);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(colors.muted);
    doc.text(`${from === to ? from : `${from} to ${to}`}  |  ${units}`, left + tableWidth, 23, { align: 'right' });
    y = 29;
    if (firstPage && notes.length) {
      const lines = notes.flatMap((note): string[] => doc.splitTextToSize(note, tableWidth - 8));
      const height = 6 + lines.length * 3.7;
      doc.setFillColor(colors.stripe);
      doc.rect(left, y, tableWidth, height, 'F');
      doc.text(lines, left + 4, y + 4.5);
      y += height + 4;
    }
    if (continued) {
      const lines: string[] = doc.splitTextToSize(`${continued} (continued)`, tableWidth - 6);
      doc.setFillColor(colors.total);
      doc.rect(left, y, tableWidth, lines.length * 4 + 2, 'F');
      doc.text(lines, left + 3, y + 4);
      y += lines.length * 4 + 2;
    }
    if (columnGroups) {
      const bandHeight = 7;
      let x = left;
      let index = 0;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(fontSize);
      for (const { label, span } of columnGroups) {
        const width = widths.slice(index, index + span).reduce((sum, part) => sum + part, 0);
        doc.setFillColor(colors.header);
        doc.rect(x, y, width, bandHeight, 'F');
        doc.setTextColor('#ffffff');
        doc.text(label, x + width / 2, y + 4.7, { align: 'center' });
        doc.setDrawColor('#648084');
        doc.line(x + width, y + 1.4, x + width, y + bandHeight - 1.4);
        index += span;
        x += width;
      }
      y += bandHeight;
    }
    const header = measure(headers, 'header');
    paint(header.lines, header.height, 'header');
  }

  const continuation = () => [group, subgroup].filter(Boolean).join(' / ');
  function nextPage(context: string) {
    doc.addPage();
    drawHeader(false, context);
  }

  drawHeader(true);
  for (const [index, row] of rows.entries()) {
    const current = measure(row.cells, row.style);
    let needed = current.height;
    if (row.style === 'group' || row.style === 'subgroup') {
      for (const next of rows.slice(index + 1, index + 4)) {
        needed += measure(next.cells, next.style).height;
        if (next.style !== 'group' && next.style !== 'subgroup') break;
      }
    } else if (row.style === 'detail' && rows[index + 1]?.style === 'total') {
      needed += measure(rows[index + 1].cells, 'total').height;
    }
    if (y + Math.min(needed, 45) > bottom || (current.height <= 120 && y + current.height > bottom)) {
      nextPage(row.style === 'group' ? '' : row.style === 'subgroup' ? group : continuation());
    }
    if (row.style === 'group') {
      group = row.cells[1] || row.cells[0];
      subgroup = '';
    }
    if (row.style === 'subgroup') subgroup = row.cells[1] || row.cells[0];
    const maxLines = Math.max(...current.lines.map(lines => lines.length));
    let offset = 0;
    while (offset < maxLines) {
      const available = Math.max(1, Math.floor((bottom - y - 3.4 + 0.01) / lineHeight));
      const count = Math.min(available, maxLines - offset);
      paint(current.lines.map(lines => lines.slice(offset, offset + count)), count * lineHeight + 3.4, row.style);
      offset += count;
      if (offset < maxLines) nextPage(continuation());
    }
    if (row.style === 'detail') detailIndex++;
  }

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(colors.muted);
    doc.setDrawColor(colors.line);
    doc.line(left, bottom + 2, left + tableWidth, bottom + 2);
    doc.text(`Page ${page} of ${pages}`, left + tableWidth, bottom + 8, { align: 'right' });
  }
  doc.save(`${filename}.pdf`);
}
