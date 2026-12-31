import { jsPDF } from 'jspdf';
import * as XLSX from 'xlsx';
import { reportPdfColors as colors } from './reportTablePdf';
import { saveReportWorkbook, type ReportRowStyle } from './reportWorkbookStyle';

// Interface for product data used in category stock reports
export interface ProductWithStock {
  id: string;
  name: string;
  sku?: string;  // Made optional since we're not using it in exports
  price: number;
  current_stock: number;
  category_name?: string;
}

/** Generates a paginated stock report, grouped alphabetically by category. */
export const generateCategoryStockPDF = (categoryName: string, products: ProductWithStock[]) => {
  const doc = new jsPDF();
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  const margin = 14;
  const right = width - margin;
  const contentWidth = right - margin;
  const bottom = height - 18;
  const ink = colors.ink;
  const muted = colors.muted;
  const accent = colors.header;
  const amber = '#a35b00';
  const red = '#b42318';
  const green = '#187348';
  const count = (value: number) => value.toLocaleString('en-US');
  const money = (value: number) => `Rs ${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const totals = (items: ProductWithStock[]) => ({
    stock: items.reduce((sum, p) => sum + p.current_stock, 0),
    value: items.reduce((sum, p) => sum + p.current_stock * p.price, 0),
    low: items.filter(p => p.current_stock > 0 && p.current_stock <= 10).length,
    out: items.filter(p => p.current_stock <= 0).length,
  });
  // Fit fixed-width numeric cells without spilling into neighboring columns.
  const text = (value: string, x: number, y: number, maxWidth: number, size = 9, align: 'left' | 'right' | 'center' = 'left') => {
    doc.setFontSize(size);
    const measured = doc.getTextWidth(value);
    if (measured > maxWidth) doc.setFontSize(size * maxWidth / measured);
    doc.text(value, x, y, { align });
  };
  const generated = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Colombo' });
  const pageHeader = () => {
    doc.setFillColor(colors.accent);
    doc.rect(margin, 9.5, contentWidth, 0.65, 'F');
    doc.setTextColor(ink);
    doc.setFont('helvetica', 'bold');
    text('New Palace Liquor Shop', margin, 15, contentWidth, 11);
    text('Shelf Stock Report', margin, 23, contentWidth, 17);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(muted);
    text(`${categoryName}  |  LKR`, margin, 30, contentWidth, 9);
  };
  pageHeader();
  let y = 39;
  const newPage = () => {
    doc.addPage();
    pageHeader();
    y = 39;
  };
  const summary = totals(products);
  const cards = [
    { label: 'TOTAL PRODUCTS', value: products.length, color: ink, bg: '#f1f5f9' },
    { label: 'LOW STOCK ITEMS', value: summary.low, color: amber, bg: '#fff4d6' },
    { label: 'OUT OF STOCK ITEMS', value: summary.out, color: red, bg: '#feeceb' },
  ];
  const cardWidth = (contentWidth - 8) / 3;
  cards.forEach((card, i) => {
    const x = margin + i * (cardWidth + 4);
    doc.setFillColor(card.bg);
    doc.roundedRect(x, y, cardWidth, 23, 2, 2, 'F');
    doc.setTextColor(card.color);
    doc.setFont('helvetica', 'bold');
    text(card.label, x + 4, y + 7, cardWidth - 8, 8);
    text(count(card.value), x + 4, y + 18, cardWidth - 8, 19);
  });
  y += 30;
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(muted);
  text('Low stock: 1-10 units   |   Out of stock: 0 or fewer units   |   Counts refer to products', margin, y, contentWidth, 8);
  y += 9;

  const groups = new Map<string, ProductWithStock[]>();
  products.forEach(product => {
    const name = categoryName === 'All Categories'
      ? product.category_name?.trim() || 'Uncategorized'
      : categoryName;
    const items = groups.get(name) || [];
    items.push(product);
    groups.set(name, items);
  });
  // Product 90mm, quantity 22mm, status 34mm, price 36mm on A4.
  const stockRight = margin + 109;
  const statusLeft = margin + 116;
  const nameWidth = 84;
  for (const [name, items] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const subtotal = totals(items);
    const sectionHeader = (continued = false) => {
      doc.setFillColor(colors.section);
      doc.rect(margin, y, contentWidth, 17, 'F');
      doc.setTextColor(accent);
      doc.setFont('helvetica', 'bold');
      text(`${name}${continued ? ' (continued)' : ''}`, margin + 3, y + 6, contentWidth - 6, 11);
      text(`${count(items.length)} products`, margin + 3, y + 13, 65, 8);
      doc.setTextColor(amber);
      text(`Low stock: ${count(subtotal.low)}`, margin + 72, y + 13, 48, 8);
      doc.setTextColor(red);
      text(`Out of stock: ${count(subtotal.out)}`, margin + 126, y + 13, 53, 8);
      y += 17;
      doc.setFillColor(ink);
      doc.rect(margin, y, contentWidth, 8, 'F');
      doc.setTextColor('#ffffff');
      text('PRODUCT', margin + 3, y + 5.5, nameWidth, 8);
      text('STOCK', stockRight, y + 5.5, 20, 8, 'right');
      text('STATUS', statusLeft, y + 5.5, 30, 8);
      text('UNIT PRICE', right - 3, y + 5.5, 32, 8, 'right');
      y += 8;
    };
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    const firstLines = doc.splitTextToSize(items[0].name, nameWidth) as string[];
    if (y + 25 + Math.max(10, firstLines.length * 4.2 + 5) > bottom) newPage();
    sectionHeader();
    items.forEach((product, index) => {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      const lines = doc.splitTextToSize(product.name, nameWidth) as string[];
      // Very long names may span pages; keep their quantity and status on the first segment.
      let offset = 0;
      do {
        if (y + 10 > bottom) {
          newPage();
          sectionHeader(true);
        }
        const availableLines = Math.max(1, Math.floor((bottom - y - 5) / 4.2));
        if (offset === 0 && lines.length > availableLines && lines.length * 4.2 + 5 <= bottom - 64) {
          newPage();
          sectionHeader(true);
        }
        const segment = lines.slice(offset, offset + Math.max(1, Math.floor((bottom - y - 5) / 4.2)));
        const rowHeight = Math.max(10, segment.length * 4.2 + 5);
        doc.setFillColor(index % 2 === 0 ? '#ffffff' : colors.stripe);
        doc.rect(margin, y, contentWidth, rowHeight, 'F');
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(ink);
        doc.text(segment, margin + 3, y + 6, { lineHeightFactor: 1.323 });
        if (offset === 0) {
          const color = product.current_stock <= 0 ? red : product.current_stock <= 10 ? amber : green;
          const label = product.current_stock <= 0 ? 'Out of stock' : product.current_stock <= 10 ? 'Low stock' : 'In stock';
          doc.setTextColor(color);
          doc.setFont('helvetica', 'bold');
          text(count(product.current_stock), stockRight, y + 6, 20, 9, 'right');
          text(label, statusLeft, y + 6, 30, 8);
          doc.setTextColor(ink);
          doc.setFont('helvetica', 'normal');
          text(money(product.price), right - 3, y + 6, 32, 9, 'right');
        }
        doc.setDrawColor(colors.line);
        doc.line(margin, y + rowHeight, right, y + rowHeight);
        y += rowHeight;
        offset += segment.length;
      } while (offset < lines.length);
    });
    if (y + 12 > bottom) {
      newPage();
      sectionHeader(true);
    }
    doc.setFillColor('#f1f5f9');
    doc.rect(margin, y, contentWidth, 12, 'F');
    doc.setTextColor(ink);
    doc.setFont('helvetica', 'bold');
    text(`Category stock: ${count(subtotal.stock)} units`, margin + 3, y + 7.5, 85, 9);
    text(`Value: ${money(subtotal.value)}`, right - 3, y + 7.5, 87, 9, 'right');
    y += 19;
  }
  if (products.length === 0) {
    doc.setTextColor(muted);
    text('No products found for this selection.', margin, y + 6, contentWidth, 10);
    y += 17;
  }
  if (y + 22 > bottom) newPage();
  doc.setFillColor(accent);
  doc.roundedRect(margin, y, contentWidth, 22, 2, 2, 'F');
  doc.setTextColor('#ffffff');
  doc.setFont('helvetica', 'bold');
  text('REPORT TOTAL', margin + 4, y + 8, contentWidth - 8, 10);
  text(`Total stock: ${count(summary.stock)} units`, margin + 4, y + 16, 80, 9);
  text(`Total value: ${money(summary.value)}`, right - 4, y + 16, 90, 10, 'right');

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.setDrawColor(colors.line);
    doc.line(margin, height - 13, right, height - 13);
    doc.setTextColor(muted);
    doc.setFont('helvetica', 'normal');
    text(`Generated ${generated}`, margin, height - 8, 125, 8);
    text(`Page ${page} of ${pages}`, right, height - 8, 40, 8, 'right');
  }
  return doc;
};

/**
 * Downloads a PDF document
 * @param doc - The jsPDF document to download
 * @param filename - Base name for the file
 */
export const downloadPDF = (doc: jsPDF, filename: string) => {
  doc.save(`${filename}_${new Date().toISOString().split('T')[0]}.pdf`);
};

/**
 * Exports category stock data to Excel format
 * @param categoryName - Name of the category
 * @param products - Array of products in the category
 * @param filename - Base name for the file
 */
export const exportToExcel = (categoryName: string, products: ProductWithStock[], filename: string) => {
  const generated = new Date().toLocaleString('en-LK', { timeZone: 'Asia/Colombo' });
  const all = categoryName === 'All Categories';
  const records: (string | number | null)[][] = [
    ['New Palace Liquor Shop'], ['Stock Report - ' + categoryName], ['Generated ' + generated + ' | LKR'], [],
    ['Product Name', 'Stock', 'Unit Price', 'Total Value'],
  ];
  const roles: Record<number, ReportRowStyle> = { 1: 'note', 2: 'title', 3: 'note' };
  const mergedRows = [0, 1, 2];
  const groups = new Map<string, ProductWithStock[]>();
  for (const product of products) {
    const group = all ? product.category_name?.trim() || 'Uncategorized' : categoryName;
    const items = groups.get(group) ?? [];
    items.push(product);
    groups.set(group, items);
  }

  for (const [category, items] of [...groups].sort(([left], [right]) => left.localeCompare(right))) {
    if (all) {
      mergedRows.push(records.length);
      roles[records.length + 1] = 'section';
      records.push([category]);
    }
    for (const product of items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      records.push([product.name, product.current_stock, product.price, product.price * product.current_stock]);
    }
    if (all) {
      roles[records.length + 1] = 'section';
      records.push(['Subtotal | ' + category, items.reduce((sum, product) => sum + product.current_stock, 0), null,
        items.reduce((sum, product) => sum + product.price * product.current_stock, 0)]);
    }
  }

  roles[records.length + 1] = 'total';
  records.push(['Total products', products.length]);
  roles[records.length + 1] = 'total';
  records.push(['Total stock', products.reduce((sum, product) => sum + product.current_stock, 0)]);
  roles[records.length + 1] = 'total';
  records.push(['Total value', null, null, products.reduce((sum, product) => sum + product.current_stock * product.price, 0)]);

  const sheet = XLSX.utils.aoa_to_sheet(records);
  sheet['!cols'] = [52, 15, 20, 22].map(wch => ({ wch }));
  sheet['!rows'] = records.map((row, index) => ({ hpt: index === 1 ? 28 : index === 3 ? 8 : Math.max(18, 15 * Math.ceil(String(row[0] ?? '').length / 46)) }));
  sheet['!merges'] = mergedRows.map(r => ({ s: { r, c: 0 }, e: { r, c: 3 } }));
  for (const [row, cells] of records.entries()) {
    for (const [col, value] of cells.entries()) {
      if (typeof value === 'number') sheet[XLSX.utils.encode_cell({ r: row, c: col })].z = col === 1 ? '#,##0' : '#,##0.00';
    }
  }
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Stock Report');
  saveReportWorkbook(XLSX, workbook, filename + '_' + new Date().toISOString().slice(0, 10) + '.xlsx', [{ headerRow: 5, rows: roles }]);
};
