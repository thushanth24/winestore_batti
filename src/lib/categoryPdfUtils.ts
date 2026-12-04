import { jsPDF } from 'jspdf';
import * as XLSX from 'xlsx';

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
  const ink = '#1e293b';
  const muted = '#64748b';
  const wine = '#701a3b';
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
  const generated = new Date().toLocaleString('en-GB');
  const pageHeader = () => {
    doc.setFillColor(wine);
    doc.rect(0, 0, width, 31, 'F');
    doc.setTextColor('#ffffff');
    doc.setFont('helvetica', 'bold');
    text('WINESTORE', width / 2, 12, contentWidth, 16, 'center');
    doc.setFont('helvetica', 'normal');
    text(`Stock overview | ${categoryName}`, width / 2, 23, contentWidth, 10, 'center');
  };
  pageHeader();
  let y = 39;
  const newPage = () => {
    doc.addPage();
    y = margin;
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
      doc.setFillColor('#f5eaf0');
      doc.rect(margin, y, contentWidth, 17, 'F');
      doc.setTextColor(wine);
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
        doc.setFillColor(index % 2 === 0 ? '#ffffff' : '#f8fafc');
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
        doc.setDrawColor('#e2e8f0');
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
  doc.setFillColor(wine);
  doc.roundedRect(margin, y, contentWidth, 22, 2, 2, 'F');
  doc.setTextColor('#ffffff');
  doc.setFont('helvetica', 'bold');
  text('REPORT TOTAL', margin + 4, y + 8, contentWidth - 8, 10);
  text(`Total stock: ${count(summary.stock)} units`, margin + 4, y + 16, 80, 9);
  text(`Total value: ${money(summary.value)}`, right - 4, y + 16, 90, 10, 'right');

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.setDrawColor('#e2e8f0');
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
  try {
    const wb = XLSX.utils.book_new();
    const isAllCategories = categoryName === 'All Categories';
    
    if (isAllCategories) {
      // Group products by category
      const categories = new Map<string, ProductWithStock[]>();
      
      products.forEach(product => {
        const category = product.category_name || 'Uncategorized';
        if (!categories.has(category)) {
          categories.set(category, []);
        }
        categories.get(category)?.push(product);
      });
      
      // Sort categories alphabetically
      const sortedCategories = Array.from(categories.entries())
        .sort(([catA], [catB]) => catA.localeCompare(catB));
      
      let rowOffset = 0;
      let allProductsData: (string | number)[][] = [
        ['Stock Report - All Categories'],
        ['Generated on', new Date().toLocaleString()],
        [] // Empty row for spacing
      ];
      
      // Add each category's products
      for (const [category, categoryProducts] of sortedCategories) {
        // Add category header
        allProductsData.push([`Category: ${category}`]);
        allProductsData.push(['Product Name', 'Stock', 'Price', 'Total Value']);
        
        // Add products for this category
        categoryProducts.forEach(product => {
          allProductsData.push([
            product.name,
            product.current_stock,
            product.price,
            product.current_stock * product.price
          ]);
        });
        
        // Add subtotal for the category
        const categoryStock = categoryProducts.reduce((sum, p) => sum + p.current_stock, 0);
        const categoryValue = categoryProducts.reduce((sum, p) => sum + (p.current_stock * p.price), 0);
        
        allProductsData.push([
          `Subtotal (${category})`,
          categoryStock,
          '',
          categoryValue
        ]);
        
        // Add empty row between categories
        allProductsData.push([], []);
      }
      
      // Add grand totals
      const totalProducts = products.length;
      const totalStock = products.reduce((sum, p) => sum + p.current_stock, 0);
      const totalValue = products.reduce((sum, p) => sum + (p.current_stock * p.price), 0);
      
      allProductsData.push(
        ['GRAND TOTAL', '', '', ''],
        ['Total Products', totalProducts],
        ['Total Stock', totalStock],
        ['Total Value', '', '', totalValue]
      );
      
      // Create worksheet
      const ws = XLSX.utils.aoa_to_sheet(allProductsData);
      
      // Set column widths
      const colWidths = [
        { wch: 40 }, // Product Name
        { wch: 12 }, // Stock
        { wch: 15 }, // Price
        { wch: 15 }  // Total Value
      ];
      ws['!cols'] = colWidths;
      
      // Apply styling
      const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
      for (let R = 0; R <= range.e.r; R++) {
        const isHeader = R <= 3; // First 4 rows are headers
        const isCategoryHeader = allProductsData[R]?.[0]?.toString().startsWith('Category:');
        const isSubtotal = allProductsData[R]?.[0]?.toString().startsWith('Subtotal');
        const isGrandTotal = allProductsData[R]?.[0] === 'GRAND TOTAL';
        const isTotalRow = allProductsData[R]?.[0]?.toString().startsWith('Total ');
        
        // Format all cells in the row
        for (let C = 0; C <= range.e.c; C++) {
          const cell = XLSX.utils.encode_cell({r: R, c: C});
          if (!ws[cell]) ws[cell] = {};
          
          // Apply bold to headers and important rows
          if (isHeader || isCategoryHeader || isSubtotal || isGrandTotal || isTotalRow) {
            ws[cell].s = { font: { bold: true } };
          }
          
          // Format numbers
          if (C >= 1 && R >= 3) { // Skip headers
            if (C === 2 || C === 3) { // Price and Total Value columns
              ws[cell].t = 'n';
              ws[cell].z = '#,##0.00';
            } else if (C === 1) { // Stock column
              ws[cell].t = 'n';
            }
          }
        }
      }
      
      // Add worksheet to workbook
      XLSX.utils.book_append_sheet(wb, ws, 'Stock Report');
      
    } else {
      // Single category export (original logic)
      const worksheetData: (string | number)[][] = [
        [`Stock Report - ${categoryName}`],
        ['Generated on', new Date().toLocaleString()],
        [], // Empty row for spacing
        ['Product Name', 'Stock', 'Price', 'Total Value']
      ];

      // Add product rows
      products.forEach(product => {
        worksheetData.push([
          product.name,
          product.current_stock,
          product.price,
          product.current_stock * product.price
        ]);
      });

      // Calculate totals
      const totalStock = products.reduce((sum, p) => sum + p.current_stock, 0);
      const totalValue = products.reduce((sum, p) => sum + (p.current_stock * p.price), 0);
      
      // Add summary rows
      worksheetData.push(
        [], // Empty row for spacing
        ['Total Products', products.length],
        ['Total Stock', totalStock],
        ['Total Value', '', '', totalValue]
      );

      // Create worksheet
      const ws = XLSX.utils.aoa_to_sheet(worksheetData);
      
      // Set column widths
      const colWidths = [
        { wch: 40 }, // Product Name
        { wch: 12 }, // Stock
        { wch: 15 }, // Price
        { wch: 15 }  // Total Value
      ];
      ws['!cols'] = colWidths;
      
      // Apply number formatting
      const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
      for (let R = 4; R <= range.e.r; R++) { // Start from row 5 (0-based index 4) to skip headers
        // Format stock column (column B, 0-based index 1)
        const stockCell = XLSX.utils.encode_cell({r: R, c: 1});
        if (!ws[stockCell]) ws[stockCell] = {};
        ws[stockCell].t = 'n';
        
        // Format price column (column C, 0-based index 2)
        const priceCell = XLSX.utils.encode_cell({r: R, c: 2});
        if (ws[priceCell]) {
          ws[priceCell].t = 'n';
          ws[priceCell].z = '#,##0.00';
        }
        
        // Format total value column (column D, 0-based index 3)
        const totalCell = XLSX.utils.encode_cell({r: R, c: 3});
        if (ws[totalCell]) {
          ws[totalCell].t = 'n';
          ws[totalCell].z = '#,##0.00';
        }
      }
      
      // Make totals bold
      for (let R = range.e.r - 3; R <= range.e.r; R++) {
        for (let C = 0; C <= range.e.c; C++) {
          const cell = XLSX.utils.encode_cell({r: R, c: C});
          if (!ws[cell]) ws[cell] = {};
          if (!ws[cell].s) ws[cell].s = {};
          ws[cell].s.font = { bold: true };
        }
      }
      
      XLSX.utils.book_append_sheet(wb, ws, categoryName.substring(0, 31)); // Sheet name max 31 chars
    }
    
    // Generate Excel file and trigger download
    const excelBuffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const data = new Blob([excelBuffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(data);
    
    const link = document.createElement('a');
    link.href = url;
    link.download = `${filename}_${new Date().toISOString().split('T')[0]}.xlsx`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  } catch (error) {
    console.error('Error exporting to Excel:', error);
    throw error;
  }
};
