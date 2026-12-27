import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';

// Interface for sales and inventory items
export interface FormattedItem {
  // Common fields
  id: string | number;
  quantity: number;
  reason?: string;
  display_date?: string;
  
  // Sales/Damage/Returns fields
  return_date?: string;
  damage_date?: string;
  sale_date?: string;
  category_name?: string;
  product_name?: string;
  unit_price?: number;
  revenue?: number;
  
  // Bottle fields
  type?: string;
  unit?: string;
  price?: number;
  date?: string;
  operation_type?: string;
  total_value?: number;
  income_amount?: number;
  income_date?: string;
  expense_amount?: number;
  expense_date?: string;
  label?: string;
}


const addTableSection = (doc: jsPDF, title: string, data: FormattedItem[], columns: {name: string, width: number, align?: string, key: keyof FormattedItem}[], yPos: number, pageWidth: number, margin: number) => {
  const isEmptyData = data.length === 0 || (data.length === 1 && data[0].id === 'no-returns');
  // Calculate the starting Y position for the table
  let currentY = yPos + 25; // Space for the title

  // Add title
  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(59, 130, 246); // Blue-600
  doc.text(title, margin, yPos + 10);

  // Draw title underline
  doc.setDrawColor(203, 213, 225); // Slate-300
  doc.setLineWidth(0.5);
  doc.line(margin, yPos + 15, margin + 100, yPos + 15);

  // Calculate column positions
  const columnPositions: number[] = [];
  let currentX = margin;

  columns.forEach(column => {
    columnPositions.push(currentX);
    currentX += column.width;
  });

  // Function to draw table header
  const drawTableHeader = (y: number) => {
    doc.setFillColor(248, 250, 252); // Cool gray-50
    doc.roundedRect(margin, y, pageWidth - (margin * 2), 12, 2, 2, 'F');
    doc.setDrawColor(209, 213, 219); // Gray-300
    doc.roundedRect(margin, y, pageWidth - (margin * 2), 12, 2, 2, 'S');

    doc.setFontSize(9);
    doc.setFont('helvetica', 'bold');
    columns.forEach((column, index) => {
      const xPos = columnPositions[index] + 5;
      // Convert alignment to valid jsPDF alignment
      let align: 'left' | 'center' | 'right' | 'justify' = 'left';
      if (column.align === 'right' || column.align === 'center' || column.align === 'justify') {
        align = column.align;
      }
      doc.text(column.name, xPos, y + 8, { align });
    });
    return y + 15; // Return new Y position after header
  };

  // Draw initial table header
  currentY = drawTableHeader(currentY);

  // Draw table rows
  doc.setFont('helvetica', 'normal');
  let totalAmount = 0;
  const totalColumnKey = columns.find(column => column.key === 'revenue' || column.key === 'income_amount' || column.key === 'expense_amount' || column.key === 'total_value')?.key;

  data.forEach((item, rowIndex) => {
    const rowHeight = 10; // Height of each row

    // Check if we need a new page for this row (including header if needed)
    if (currentY + rowHeight > doc.internal.pageSize.getHeight() - 20) {
      doc.addPage();
      currentY = 20;
      // Redraw header on new page
      currentY = drawTableHeader(currentY);
    }

    // Alternate row colors
    const rowBg = rowIndex % 2 === 0 ? [255, 255, 255] : [248, 250, 252];
    doc.setFillColor(rowBg[0], rowBg[1], rowBg[2]);
    doc.roundedRect(margin, currentY - 2, pageWidth - (margin * 2), rowHeight, 1, 1, 'F');

    // Row border
    doc.setDrawColor(226, 232, 240); // Gray-200
    doc.roundedRect(margin, currentY - 2, pageWidth - (margin * 2), rowHeight, 1, 1, 'S');

    // Draw cell content
    doc.setFontSize(9);
    columns.forEach((column, colIndex) => {
      const value = item[column.key];
      if (value !== undefined) {
        const xPos = columnPositions[colIndex] + 5;
        // Convert alignment to valid jsPDF alignment
        let align: 'left' | 'center' | 'right' | 'justify' = 'left';
        if (column.align === 'right' || column.align === 'center' || column.align === 'justify') {
          align = column.align;
        } else if (column.key === 'revenue' || column.key === 'unit_price' || column.key === 'quantity' || column.key === 'price' || column.key === 'total_value' || column.key === 'income_amount' || column.key === 'expense_amount') {
          // Default to right align for numeric columns
          align = 'right';
        }

        const displayValue = (() => {
          if (column.key === 'revenue' || column.key === 'unit_price' || column.key === 'price' || column.key === 'total_value' || column.key === 'income_amount' || column.key === 'expense_amount') {
            return `Rs ${Number(value).toFixed(2)}`;
          }
          return String(value);
        })();

        doc.text(displayValue, xPos, currentY + 6, { align });
      }
    });

    // Add to total if applicable
    if (totalColumnKey) {
      const numericValue = item[totalColumnKey];
      totalAmount += Number(numericValue || 0);
    }

    currentY += rowHeight; // Move to next row
  });

  // Add total row if there's revenue data
  if (totalAmount > 0) {
    const totalRowHeight = 35; // Height of total row + spacing

    // Check if we need a new page for the total row
    if (currentY + totalRowHeight > doc.internal.pageSize.getHeight() - 20) {
      doc.addPage();
      currentY = 20;
    }

    doc.setFillColor(241, 245, 249); // Slate-50
    doc.roundedRect(margin, currentY, pageWidth - (margin * 2), 15, 2, 2, 'F');
    doc.setDrawColor(203, 213, 225); // Slate-300
    doc.roundedRect(margin, currentY, pageWidth - (margin * 2), 15, 2, 2, 'S');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(`TOTAL ${title.toUpperCase()}:`, margin + 10, currentY + 8);
    doc.setTextColor(59, 130, 246); // Blue-600
    doc.text(`Rs ${totalAmount.toFixed(2)}`, pageWidth - margin - 10, currentY + 8, { align: 'right' });

    // Add space after the total row
    currentY += 15;

    // Add a subtle separator line between sections
    doc.setDrawColor(226, 232, 240); // Light gray
    doc.setLineWidth(0.5);
    doc.line(margin, currentY, pageWidth - margin, currentY);

    // Add space after the separator
    currentY += 20;
  }

  return { yPos: currentY, totalAmount };
};



export const generateSalesReportPDF = async (
  salesData: FormattedItem[], 
  damageData: FormattedItem[], 
  date: string, 
  returnsData: FormattedItem[] = [],
  bottlesData: FormattedItem[] = [],
  otherIncomeData: FormattedItem[] = [],
  otherExpenseData: FormattedItem[] = []
) => {
  const doc = new jsPDF();
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 15;
  let yPos = 20;

  // Add header with background color
  doc.setFillColor(59, 130, 246); // Blue-500
  doc.rect(0, 0, pageWidth, 40, 'F');
  
  // Title
  doc.setFontSize(22);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(255, 255, 255);
  doc.text('SALES AND INVENTORY REPORT', pageWidth / 2, 25, { align: 'center' });
  
  // Format the date or date range for display
  let dateDisplay = 'All Time';
  
  if (date) {
    if (date.includes(' to ')) {
      // Handle date range (format: 'YYYY-MM-DD to YYYY-MM-DD')
      const [startDateStr, endDateStr] = date.split(' to ');
      const formatDate = (dateStr: string) => 
        new Date(dateStr).toLocaleDateString('en-US', { 
          year: 'numeric', 
          month: 'short', 
          day: 'numeric' 
        });
      
      dateDisplay = `${formatDate(startDateStr)} - ${formatDate(endDateStr)}`;
    } else {
      // Handle single date
      dateDisplay = new Date(date).toLocaleDateString('en-US', { 
        year: 'numeric', 
        month: 'long', 
        day: 'numeric' 
      });
    }
  }
  
  // Subtitle with date or date range
  doc.setFontSize(12);
  doc.setFont('helvetica', 'normal');
  doc.text(`Report Period: ${dateDisplay}`, pageWidth / 2, 33, { align: 'center' });
  
  // Reset text color for content
  doc.setTextColor(0, 0, 0);
  yPos = 55;
  
  // Common column definitions
  const commonColumns = [
    { name: 'CATEGORY', width: 45, key: 'category_name' as keyof FormattedItem },
    { name: 'PRODUCT', width: 60, key: 'product_name' as keyof FormattedItem },
    { name: 'QTY', width: 20, align: 'right' as const, key: 'quantity' as keyof FormattedItem },
    { name: 'PRICE', width: 30, align: 'right' as const, key: 'unit_price' as keyof FormattedItem },
    { name: 'TOTAL', width: 35, align: 'right' as const, key: 'revenue' as keyof FormattedItem }
  ];
  
  // Bottles column definitions
  const bottlesColumns = [
    { name: 'TYPE', width: 50, key: 'type' as keyof FormattedItem },
    { name: 'UNIT', width: 30, key: 'unit' as keyof FormattedItem },
    { name: 'QTY', width: 25, align: 'right' as const, key: 'quantity' as keyof FormattedItem },
    { name: 'PRICE', width: 30, align: 'right' as const, key: 'price' as keyof FormattedItem },
    { name: 'DATE', width: 40, align: 'right' as const, key: 'display_date' as keyof FormattedItem },
    { name: 'TOTAL', width: 35, align: 'right' as const, key: 'total_value' as keyof FormattedItem }
  ];
  
  // Sales Section
  if (salesData.length > 0) {
    // Check if we need a new page before adding sales section
    if (yPos > doc.internal.pageSize.getHeight() - 150) {
      doc.addPage();
      yPos = 20;
    } else if (yPos > 20) {
      // Add extra space at the top if not at the start of the page
      yPos += 15;
    }
    
    const { yPos: newYPos } = addTableSection(
      doc,
      'SALES DETAILS',
      salesData,
      commonColumns,
      yPos,
      pageWidth,
      margin
    );
    yPos = newYPos;
  }
  
  // Damage Section
  if (damageData.length > 0) {
    // Add page break if needed
    if (yPos > doc.internal.pageSize.getHeight() - 150) {
      doc.addPage();
      yPos = 20;
    } else {
      // Add extra space between sections
      yPos += 25;
    }
    
    const damageColumns = [
      { name: 'CATEGORY', width: 45, key: 'category_name' as keyof FormattedItem },
      { name: 'PRODUCT', width: 80, key: 'product_name' as keyof FormattedItem },
      { name: 'QTY', width: 25, align: 'right' as const, key: 'quantity' as keyof FormattedItem },
      { name: 'VALUE', width: 40, align: 'right' as const, key: 'revenue' as keyof FormattedItem }
    ];
    
    // Format the damage data to include the total value
    const formattedDamageData = damageData.map(item => ({
      ...item,
      revenue: (item.unit_price || 0) * item.quantity
    }));
    
    const { yPos: newYPos } = addTableSection(
      doc,
      'DAMAGE REPORTS',
      formattedDamageData,
      damageColumns,
      yPos,
      pageWidth,
      margin
    );
    yPos = newYPos;
  }
  
  // Returns Section
  // Add page break if needed
  if (yPos > doc.internal.pageSize.getHeight() - 150) {
    doc.addPage();
    yPos = 20;
  } else if (damageData.length > 0 || salesData.length > 0) {
    // Add extra space between sections if there was a previous section
    yPos += 25;
  }

  const returnsColumns = [
    { name: 'CATEGORY', width: 60, key: 'category_name' as keyof FormattedItem },
    { name: 'PRODUCT', width: 80, key: 'product_name' as keyof FormattedItem },
    { name: 'QTY', width: 25, align: 'right' as const, key: 'quantity' as keyof FormattedItem },
    { name: 'VALUE', width: 50, align: 'right' as const, key: 'revenue' as keyof FormattedItem }
  ];

  // Always show returns section, even if empty
  const { yPos: newYPos } = addTableSection(
    doc,
    'RETURN REPORTS',
    returnsData.length > 0 ? returnsData : [{
      id: 'no-returns',
      category_name: 'No returns found',
      product_name: '',
      quantity: 0,
      unit_price: 0,
      display_date: ''
    }],
    returnsData.length > 0 ? returnsColumns : returnsColumns.filter(col => 
      col.key === 'category_name' || col.key === 'product_name'
    ),
    yPos,
    pageWidth,
    margin
  );
  yPos = newYPos;

  // Other Income Section
  if (otherIncomeData.length > 0) {
    if (yPos > doc.internal.pageSize.getHeight() - 150) {
      doc.addPage();
      yPos = 20;
    } else {
      yPos += 25;
    }

    const otherIncomeColumns = [
      { name: 'DATE', width: 45, key: 'income_date' as keyof FormattedItem },
      { name: 'DESCRIPTION', width: 85, key: 'label' as keyof FormattedItem },
      { name: 'AMOUNT', width: 45, align: 'right' as const, key: 'income_amount' as keyof FormattedItem }
    ];

    const formattedOtherIncome = otherIncomeData.map(item => ({
      ...item,
      income_date: item.income_date || item.display_date || ''
    }));

    const { yPos: otherIncomeY } = addTableSection(
      doc,
      'OTHER INCOME',
      formattedOtherIncome,
      otherIncomeColumns,
      yPos,
      pageWidth,
      margin
    );
    yPos = otherIncomeY;
  }

  // Other Expenses Section
  if (otherExpenseData.length > 0) {
    if (yPos > doc.internal.pageSize.getHeight() - 150) {
      doc.addPage();
      yPos = 20;
    } else {
      yPos += 25;
    }

    const otherExpenseColumns = [
      { name: 'DATE', width: 45, key: 'expense_date' as keyof FormattedItem },
      { name: 'DESCRIPTION', width: 85, key: 'label' as keyof FormattedItem },
      { name: 'AMOUNT', width: 45, align: 'right' as const, key: 'expense_amount' as keyof FormattedItem }
    ];

    const formattedOtherExpenses = otherExpenseData.map(item => ({
      ...item,
      expense_date: item.expense_date || item.display_date || ''
    }));

    const { yPos: otherExpenseY } = addTableSection(
      doc,
      'OTHER EXPENSES',
      formattedOtherExpenses,
      otherExpenseColumns,
      yPos,
      pageWidth,
      margin
    );
    yPos = otherExpenseY;
  }

  // Bottles Section
  if (bottlesData.length > 0) {
    // Add page break if needed
    if (yPos > doc.internal.pageSize.getHeight() - 150) {
      doc.addPage();
      yPos = 20;
    } else {
      // Add extra space between sections
      yPos += 25;
    }
    
    const { yPos: newYPos, totalAmount: totalBottles } = addTableSection(
      doc,
      'BOTTLE REPORTS (ADDED)',
      bottlesData,
      bottlesColumns,
      yPos,
      pageWidth,
      margin
    );
    yPos = newYPos;
  }
  
  // Calculate totals (use 0 if no data)
  const totalSales = salesData.reduce((sum, item) => sum + (item.revenue || 0), 0);
  const totalDamages = damageData.reduce((sum, item) => sum + ((item.unit_price || 0) * item.quantity), 0);
  const totalReturns = returnsData.reduce((sum, item) => sum + (item.revenue || 0), 0);
  const totalBottles = bottlesData.reduce((sum, item) => sum + (item.total_value || 0), 0);
  const totalOtherIncome = otherIncomeData.reduce((sum, item) => sum + (item.income_amount || 0), 0);
  const totalOtherExpenses = otherExpenseData.reduce((sum, item) => sum + (item.expense_amount || 0), 0);

  // Calculate required height for summary section
  const summaryHeaderHeight = 15; // Space for "SUMMARY" header
  const additionalSummaryRows =
    (totalReturns > 0 ? 1 : 0) +
    (totalBottles > 0 ? 1 : 0) +
    (totalDamages > 0 ? 1 : 0) +
    (totalOtherIncome > 0 ? 1 : 0) +
    (totalOtherExpenses > 0 ? 1 : 0);
  const summaryContentHeight = 70 + additionalSummaryRows * 10;
  const totalSummaryHeight = summaryHeaderHeight + summaryContentHeight;

  // Check if we need a new page for the summary
  if (yPos + totalSummaryHeight > doc.internal.pageSize.getHeight() - margin) {
    doc.addPage();
    yPos = 20;
  } else {
    // Add some space before the summary if we're not at the top of the page
    yPos += 20;
  }

  // Summary Section
  const summaryY = doc.internal.pageSize.getHeight() - summaryContentHeight;
  yPos = summaryY;

  // Add summary section background
  doc.setFillColor(249, 250, 251); // Gray-50
  doc.rect(margin, summaryY - 10, pageWidth - (margin * 2), summaryContentHeight, 'F');
  doc.roundedRect(margin, summaryY - 10, pageWidth - (margin * 2), summaryContentHeight, 3, 3, 'S');

  // Summary title
  doc.setFontSize(12);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(31, 41, 55); // Gray-800
  doc.text('SUMMARY', margin + 10, summaryY + 5);

  // If no data at all, show a message
  if (salesData.length === 0 && damageData.length === 0 && returnsData.length === 0 && bottlesData.length === 0 && otherIncomeData.length === 0 && otherExpenseData.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setTextColor(100, 100, 100);
    doc.text('No data available for the selected period.', margin + 10, summaryY + 25);
    return doc;
  }

  // Summary values
  doc.setFont('helvetica', 'normal');
  let currentY = summaryY + 20;

  // Total Sales
  doc.text('Total Sales:', margin + 20, currentY);
  doc.text(`Rs ${totalSales.toFixed(2)}`, pageWidth - margin - 20, currentY, { align: 'right' });

  // Returns (if any)
  if (totalReturns > 0) {
    currentY += 10;
    doc.text('Total Returns:', margin + 20, currentY);
    doc.text(`- Rs ${totalReturns.toFixed(2)}`, pageWidth - margin - 20, currentY, { align: 'right' });
  }

  // Bottles (if any)
  if (totalBottles > 0) {
    currentY += 10;
    doc.text('Bottles Added:', margin + 20, currentY);
    doc.text(`- Rs ${totalBottles.toFixed(2)}`, pageWidth - margin - 20, currentY, { align: 'right' });
  }

  // Damages (if any)
  if (totalDamages > 0) {
    currentY += 10;
    doc.text('Damages:', margin + 20, currentY);
    doc.text(`- Rs ${totalDamages.toFixed(2)}`, pageWidth - margin - 20, currentY, { align: 'right' });
  }

  // Other Income (if any)
  if (totalOtherIncome > 0) {
    currentY += 10;
    doc.text('Other Income:', margin + 20, currentY);
    doc.text(`+ Rs ${totalOtherIncome.toFixed(2)}`, pageWidth - margin - 20, currentY, { align: 'right' });
  }

  // Other Expenses (if any)
  if (totalOtherExpenses > 0) {
    currentY += 10;
    doc.text('Other Expenses:', margin + 20, currentY);
    doc.text(`- Rs ${totalOtherExpenses.toFixed(2)}`, pageWidth - margin - 20, currentY, { align: 'right' });
  }

  // Net Total
  currentY += 15;
  doc.setFont('helvetica', 'bold');
  doc.text('Net Total (Before Damages):', margin + 20, currentY);
  const netTotal = totalSales - totalReturns - totalBottles + totalOtherIncome - totalOtherExpenses;
  doc.text(`Rs ${netTotal.toFixed(2)}`, pageWidth - margin - 20, currentY, { align: 'right' });
  
  // Show damages as informational
  if (totalDamages > 0) {
    currentY += 10;
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(100, 100, 100);
    doc.text('(Damages not included in total):', margin + 20, currentY);
    doc.text(`- Rs ${totalDamages.toFixed(2)}`, pageWidth - margin - 20, currentY, { align: 'right' });
  }

  // Add a line above the summary
  doc.setDrawColor(209, 213, 219); // Gray-300
  doc.setLineWidth(0.5);
  doc.line(margin, summaryY - 15, pageWidth - margin, summaryY - 15);

  // Add footer with timestamp
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139); // Slate-500
  doc.text(
    `Generated on ${new Date().toLocaleString()}`, 
    pageWidth / 2, 
    doc.internal.pageSize.getHeight() - 10, 
    { align: 'center' }
  );
  
  return doc;
};

// ---------------------------------------------------------------------------
// Manager day-closing report
//
// A compact, tightly-aligned PDF built for the end-of-day close: the money
// collected by method, the sales/credit/bottle breakdown, and the per-product
// and per-bottle detail — no wasted vertical space, no empty sections.
// ---------------------------------------------------------------------------

export interface DayClosingProduct {
  product_name: string;
  category_name: string;
  quantity: number;
  revenue: number;
}

export interface DayClosingBottle {
  type: string;
  unit: string;
  unit_price: number;
  quantity: number;
  total_value: number;
}

export interface DayClosingExpense {
  label: string;
  amount: number;
  created_at: string;
}

export interface DayClosingIncome {
  label: string;
  amount: number;
  created_at: string;
}

export interface DayClosingData {
  date: string;
  /** Optional display label for a multi-day report; single-day reports use date. */
  dateLabel?: string;
  managerName?: string;
  paymentTotals: { cash: number; seylan: number; dfcc: number; credit: number; bank_transfer: number };
  products: DayClosingProduct[];
  /** Confirmed returns for the day. Quantities and revenue are positive magnitudes. */
  returns: DayClosingProduct[];
  /** Damaged products are shown as an equal deduction from their synthetic sale. */
  damages: DayClosingProduct[];
  bottles: DayClosingBottle[];
  expenses: DayClosingExpense[];
  otherIncome: DayClosingIncome[];
  /** Gross product sales before returns, bottle credits, and discounts. */
  productSalesTotal: number;
  returnTotal: number;
  damageTotal: number;
  returnCount: number;
  itemCount: number;
  bottleDeductions: number;
  discountTotal: number;
  bottleCount: number;
  expenseTotal: number;
  otherIncomeTotal: number;
  creditCollectedTotal: number;
}

export const generateDayClosingPDF = (data: DayClosingData): jsPDF => {
  const doc = new jsPDF();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 15;
  const contentWidth = pageWidth - margin * 2;
  const rightEdge = margin + contentWidth;

  const money = (v: number) =>
    `Rs ${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  // The manager screen ranks products by revenue, but the exported closing
  // report is easier to count and reconcile when every category stays
  // together. Keep the ordering local to the PDF so the on-screen ranking is
  // unchanged.
  const productCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  const categoryName = (row: DayClosingProduct) => row.category_name?.trim() || 'Uncategorized';
  const arrangeByCategory = (rows: DayClosingProduct[]) => [...rows].sort((a, b) => {
    const categoryOrder = productCollator.compare(categoryName(a), categoryName(b));
    if (categoryOrder !== 0) return categoryOrder;
    return productCollator.compare(a.product_name || 'Unknown Product', b.product_name || 'Unknown Product');
  });

  // Trim a string with an ellipsis so it never spills past its column.
  const fit = (text: string, maxWidth: number) => {
    let t = String(text ?? '');
    if (doc.getTextWidth(t) <= maxWidth) return t;
    while (t.length > 1 && doc.getTextWidth(`${t}…`) > maxWidth) t = t.slice(0, -1);
    return `${t}…`;
  };

  const collectedCashBeforeExpenses = data.paymentTotals.cash;
  const collectedCash = collectedCashBeforeExpenses
    + data.creditCollectedTotal
    + data.otherIncomeTotal
    - data.expenseTotal;
  const collectedSeylan = data.paymentTotals.seylan;
  const collectedDfcc = data.paymentTotals.dfcc;
  const collectedBankTransfer = data.paymentTotals.bank_transfer;
  const moneyReceived = collectedCash + collectedSeylan + collectedDfcc + collectedBankTransfer;

  const dateLabel = data.dateLabel || (data.date
    ? new Date(data.date).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
    : '');

  // --- Header band -----------------------------------------------------------
  doc.setFillColor(30, 41, 59); // slate-800
  doc.rect(0, 0, pageWidth, 30, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text('DAY CLOSING REPORT', pageWidth / 2, 14, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  doc.text(dateLabel, pageWidth / 2, 23, { align: 'center' });

  let y = 38;

  // Sub-line: who closed + when generated.
  doc.setTextColor(100, 116, 139);
  doc.setFontSize(8.5);
  if (data.managerName) doc.text(`Closed by: ${data.managerName}`, margin, y);
  doc.text(`Generated: ${new Date().toLocaleString()}`, rightEdge, y, { align: 'right' });
  y += 6;

  // --- Key/value panel helper ------------------------------------------------
  const colW = contentWidth / 2;
  const kv = (label: string, value: number, col: 0 | 1, rowY: number, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(71, 85, 105);
    doc.text(label, margin + col * colW + 4, rowY);
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.text(money(value), margin + col * colW + colW - 4, rowY, { align: 'right' });
  };

  const panelTitle = (title: string, top: number) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text(title, margin + 4, top + 5.5);
  };

  // --- Panel A: money collected by method -----------------------------------
  const panelAHeight = 55;
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.roundedRect(margin, y, contentWidth, panelAHeight, 2, 2, 'S');
  panelTitle('MONEY COLLECTED (BY METHOD)', y);
  kv('Cash sales', data.paymentTotals.cash, 0, y + 15);
  kv('Seylan sales', collectedSeylan, 1, y + 15);
  kv('DFCC sales', collectedDfcc, 0, y + 23);
  kv('Bank transfer', collectedBankTransfer, 1, y + 23);
  kv('Credit collected', data.creditCollectedTotal, 0, y + 31);
  kv('Other income', data.otherIncomeTotal, 1, y + 31);
  kv('Expenses deducted', data.expenseTotal, 0, y + 39);
  // Highlighted total-received bar.
  const barTop = y + 43;
  doc.setFillColor(30, 41, 59);
  doc.roundedRect(margin + 3, barTop, contentWidth - 6, 9, 1.5, 1.5, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('MONEY RECEIVED', margin + 7, barTop + 6);
  doc.text(money(moneyReceived), rightEdge - 4, barTop + 6, { align: 'right' });
  y += panelAHeight + 6;

  // --- Panel B: sales / credit / bottle breakdown ---------------------------
  // A red, signed line for anything taken off the day's takings.
  const deduction = (label: string, value: number, col: 0 | 1, rowY: number) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(71, 85, 105);
    doc.text(label, margin + col * colW + 4, rowY);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(180, 35, 24);
    doc.text(`- ${money(value)}`, margin + col * colW + colW - 4, rowY, { align: 'right' });
  };

  const breakdownEntries: Array<{
    label: string;
    value: number;
    kind: 'income' | 'deduction';
  }> = [
    { label: 'Product Sales (gross)', value: data.productSalesTotal, kind: 'income' },
  ];

  if (data.returnTotal > 0) {
    breakdownEntries.push({ label: 'Returns Refunded', value: data.returnTotal, kind: 'deduction' });
  }
  if (data.damageTotal > 0) {
    breakdownEntries.push({ label: 'Damage Deduction', value: data.damageTotal, kind: 'deduction' });
  }
  if (data.bottleDeductions > 0) {
    breakdownEntries.push({ label: 'Bottle Deductions', value: data.bottleDeductions, kind: 'deduction' });
  }
  if (data.paymentTotals.credit > 0) {
    breakdownEntries.push({ label: 'Credit Sales Today', value: data.paymentTotals.credit, kind: 'deduction' });
  }
  if (data.discountTotal > 0) {
    breakdownEntries.push({ label: 'Staff Discounts', value: data.discountTotal, kind: 'deduction' });
  }
  if (data.expenseTotal > 0) {
    breakdownEntries.push({ label: 'Expenses', value: data.expenseTotal, kind: 'deduction' });
  }
  if (data.otherIncomeTotal > 0) {
    breakdownEntries.push({ label: 'Other Income', value: data.otherIncomeTotal, kind: 'income' });
  }

  const breakdownRowCount = Math.ceil(breakdownEntries.length / 2);
  const panelBHeight = 11 + breakdownRowCount * 8;
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, y, contentWidth, panelBHeight, 2, 2, 'S');
  panelTitle('SALES BREAKDOWN', y);
  breakdownEntries.forEach((entry, index) => {
    const col = (index % 2) as 0 | 1;
    const rowY = y + 15 + Math.floor(index / 2) * 8;
    if (entry.kind === 'deduction') {
      deduction(entry.label, entry.value, col, rowY);
    } else {
      kv(entry.label, entry.value, col, rowY, true);
    }
  });
  y += panelBHeight + 4;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `${data.itemCount} item${data.itemCount === 1 ? '' : 's'} sold   •   ${data.bottleCount} bottle${data.bottleCount === 1 ? '' : 's'} collected` +
      (data.returnTotal > 0 ? `   •   ${data.returnCount} item${data.returnCount === 1 ? '' : 's'} returned` : ''),
    margin,
    y
  );
  y += 8;

  // --- Generic table renderer -----------------------------------------------
  type Col = { header: string; width: number; align: 'left' | 'right'; render: (row: any) => string };
  const drawTable = (
    cols: Col[],
    rows: any[],
    startY: number,
    totalLabel?: string,
    totalValue?: number,
    groupBy?: (row: any) => string,
  ) => {
    const xs: number[] = [];
    let cx = margin;
    cols.forEach((c) => {
      xs.push(cx);
      cx += c.width;
    });
    const pad = 3;
    const headerH = 8;
    const groupH = 7;
    const rowH = 7;
    let ty = startY;
    const startPage = doc.getNumberOfPages();
    let currentGroup: string | null = null;

    const drawHeader = () => {
      doc.setFillColor(30, 41, 59);
      doc.rect(margin, ty, contentWidth, headerH, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      cols.forEach((c, i) => {
        if (c.align === 'right') doc.text(c.header, xs[i] + c.width - pad, ty + headerH - 2.6, { align: 'right' });
        else doc.text(c.header, xs[i] + pad, ty + headerH - 2.6);
      });
      ty += headerH;
    };

    const drawGroup = (group: string) => {
      doc.setFillColor(226, 232, 240);
      doc.rect(margin, ty, contentWidth, groupH, 'F');
      doc.setTextColor(51, 65, 85);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text(fit(group, contentWidth - pad * 2), margin + pad, ty + groupH - 2.2);
      ty += groupH;
    };

    drawHeader();
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    rows.forEach((row, idx) => {
      const rowGroup = groupBy?.(row) || null;
      const startsGroup = rowGroup !== null && rowGroup !== currentGroup;
      const requiredHeight = rowH + (startsGroup ? groupH : 0);

      if (ty + requiredHeight > pageHeight - 16) {
        doc.addPage();
        ty = 18;
        drawHeader();
        // Repeat the category band when a category continues onto a new page,
        // so no product row loses its category context.
        if (rowGroup !== null) drawGroup(rowGroup);
        currentGroup = rowGroup;
      } else if (startsGroup && rowGroup !== null) {
        drawGroup(rowGroup);
        currentGroup = rowGroup;
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      if (idx % 2 === 1) {
        doc.setFillColor(241, 245, 249);
        doc.rect(margin, ty, contentWidth, rowH, 'F');
      }
      doc.setTextColor(31, 41, 55);
      cols.forEach((c, i) => {
        const text = c.render(row);
        if (c.align === 'right') doc.text(text, xs[i] + c.width - pad, ty + rowH - 2.2, { align: 'right' });
        else doc.text(fit(text, c.width - pad * 2), xs[i] + pad, ty + rowH - 2.2);
      });
      ty += rowH;
    });

    if (totalLabel) {
      if (ty + rowH > pageHeight - 16) {
        doc.addPage();
        ty = 18;
      }
      doc.setFillColor(226, 232, 240);
      doc.rect(margin, ty, contentWidth, rowH + 1, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(15, 23, 42);
      doc.text(totalLabel, xs[0] + pad, ty + rowH - 1.4);
      doc.text(money(totalValue || 0), rightEdge - pad, ty + rowH - 1.4, { align: 'right' });
      ty += rowH + 1;
    }

    // Outer border around the whole table — only when it stayed on one page, so
    // a paginated table doesn't get one giant misplaced rectangle.
    if (doc.getNumberOfPages() === startPage) {
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.3);
      doc.rect(margin, startY, contentWidth, ty - startY, 'S');
    }
    return ty;
  };

  const sectionLabel = (label: string) => {
    if (y + 24 > pageHeight - 16) {
      doc.addPage();
      y = 18;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(30, 41, 59);
    doc.text(label, margin, y + 4);
    y += 8;
  };

  // --- Product sales table ---------------------------------------------------
  sectionLabel('PRODUCT SALES');
  if (data.products.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9.5);
    doc.setTextColor(100, 116, 139);
    doc.text('No completed sales for this day.', margin + 2, y + 4);
    y += 10;
  } else {
    const arrangedProducts = arrangeByCategory(data.products);
    const productCols: Col[] = [
      { header: 'PRODUCT', width: 128, align: 'left', render: (r) => r.product_name || 'Unknown' },
      { header: 'QTY', width: 20, align: 'right', render: (r) => String(r.quantity) },
      { header: 'REVENUE', width: 34, align: 'right', render: (r) => money(r.revenue) },
    ];
    // Gross: this table lists sold rows only, so its total must not be netted
    // against the returns listed in their own section below.
    const grossSalesTotal = data.products.reduce((sum, row) => sum + Number(row.revenue), 0);
    y = drawTable(
      productCols,
      arrangedProducts,
      y,
      'TOTAL PRODUCT SALES',
      grossSalesTotal,
      (row: DayClosingProduct) => categoryName(row),
    );
    y += 8;
  }

  // --- Returns table ---------------------------------------------------------
  if (data.returns.length > 0) {
    sectionLabel('PRODUCTS RETURNED');
    const arrangedReturns = arrangeByCategory(data.returns);
    const returnCols: Col[] = [
      { header: 'PRODUCT', width: 128, align: 'left', render: (r) => r.product_name || 'Unknown' },
      { header: 'QTY', width: 20, align: 'right', render: (r) => `- ${r.quantity}` },
      { header: 'REFUNDED', width: 34, align: 'right', render: (r) => `- ${money(r.revenue)}` },
    ];
    y = drawTable(
      returnCols,
      arrangedReturns,
      y,
      'TOTAL REFUNDED',
      data.returnTotal,
      (row: DayClosingProduct) => categoryName(row),
    );
    y += 8;
  }

  // --- Bottles table ---------------------------------------------------------
  if (data.bottles.length > 0) {
    sectionLabel('EMPTY BOTTLES COLLECTED');
    const bottleCols: Col[] = [
      { header: 'BOTTLE', width: 56, align: 'left', render: (r) => r.type },
      { header: 'UNIT', width: 36, align: 'left', render: (r) => r.unit },
      { header: 'PRICE', width: 30, align: 'right', render: (r) => money(r.unit_price) },
      { header: 'QTY', width: 22, align: 'right', render: (r) => String(r.quantity) },
      { header: 'DEDUCTION', width: 38, align: 'right', render: (r) => money(r.total_value) },
    ];
    y = drawTable(bottleCols, data.bottles, y, 'TOTAL DEDUCTION', data.bottleDeductions);
    y += 6;
  }

  // --- Damage table ----------------------------------------------------------
  if (data.damages.length > 0) {
    sectionLabel('PRODUCTS DAMAGED');
    const arrangedDamages = arrangeByCategory(data.damages);
    const damageCols: Col[] = [
      { header: 'PRODUCT', width: 128, align: 'left', render: (r) => r.product_name || 'Unknown' },
      { header: 'QTY', width: 20, align: 'right', render: (r) => String(r.quantity) },
      { header: 'DEDUCTION', width: 34, align: 'right', render: (r) => `- ${money(r.revenue)}` },
    ];
    y = drawTable(
      damageCols,
      arrangedDamages,
      y,
      'TOTAL DAMAGE DEDUCTION',
      data.damageTotal,
      (row: DayClosingProduct) => categoryName(row),
    );
    y += 8;
  }

  // --- Other income table ---------------------------------------------------
  if (data.otherIncome.length > 0) {
    sectionLabel('OTHER INCOME (ADDED TO CASH)');
    const incomeCols: Col[] = [
      { header: 'INCOME', width: 92, align: 'left', render: (r) => r.label || 'Other Income' },
      {
        header: 'TIME',
        width: 45,
        align: 'left',
        render: (r) => new Date(r.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
      { header: 'AMOUNT', width: 45, align: 'right', render: (r) => `+ ${money(r.amount)}` },
    ];
    y = drawTable(incomeCols, data.otherIncome, y, 'TOTAL OTHER INCOME', data.otherIncomeTotal);
    y += 6;
  }

  // --- Expenses table -------------------------------------------------------
  if (data.expenses.length > 0) {
    sectionLabel('EXPENSES (DEDUCTED FROM CASH)');
    const expenseCols: Col[] = [
      { header: 'EXPENSE', width: 92, align: 'left', render: (r) => r.label || 'Other' },
      {
        header: 'TIME',
        width: 45,
        align: 'left',
        render: (r) => new Date(r.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
      { header: 'AMOUNT', width: 45, align: 'right', render: (r) => `- ${money(r.amount)}` },
    ];
    y = drawTable(expenseCols, data.expenses, y, 'TOTAL EXPENSES', data.expenseTotal);
    y += 6;
  }

  // --- Page footers ----------------------------------------------------------
  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i += 1) {
    doc.setPage(i);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text(`Page ${i} of ${pageCount}`, rightEdge, pageHeight - 8, { align: 'right' });
    doc.text('Day Closing Report', margin, pageHeight - 8);
  }

  return doc;
};

// Function to download a PDF document
export const downloadPDF = (doc: jsPDF, filename: string) => {
  doc.save(`${filename}_${new Date().toISOString().split('T')[0]}.pdf`);
};

