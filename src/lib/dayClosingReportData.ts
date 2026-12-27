import { supabase } from '@/integrations/supabase/client';
import type { DayClosingData, DayClosingProduct } from '@/lib/pdfUtils';

const REPORT_PAGE_SIZE = 1000;

type PaymentMethod = keyof DayClosingData['paymentTotals'];

interface POSItemRow {
  id: string;
  transaction_id: string;
  product_id: string | null;
  quantity: number;
  unit_price: number;
  line_type: 'sale' | 'return';
  sale_transactions: { sale_date: string } | null;
  products: { name: string; categories: { name: string } | null } | null;
}

interface PaymentRow {
  id: string;
  transaction_id: string;
  method: string;
  amount: number;
}

interface TransactionRow {
  id: string;
  discount_amount: number;
}

interface BottleRow {
  id: string;
  transaction_id: string;
  type: string;
  unit: string;
  unit_price: number;
  quantity: number;
}

interface ExpenseRow {
  id: number;
  label: string;
  amount: number;
  created_at: string;
}

interface IncomeRow {
  id: number;
  label: string;
  amount: number;
  created_at: string;
}

interface DamageRow {
  id: string;
  product_id: string | null;
  quantity: number;
  products: { name: string; price: number; categories: { name: string } | null } | null;
}

async function fetchAllRows<T>(
  loadPage: (from: number, to: number) => Promise<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];

  for (let from = 0; ; from += REPORT_PAGE_SIZE) {
    const { data, error } = await loadPage(from, from + REPORT_PAGE_SIZE - 1);
    if (error) throw error;
    const page = data || [];
    rows.push(...page);
    if (page.length < REPORT_PAGE_SIZE) break;
  }

  return rows;
}

function aggregateProducts(rows: POSItemRow[], lineType: 'sale' | 'return'): DayClosingProduct[] {
  const products = new Map<string, DayClosingProduct>();

  rows.filter((row) => row.line_type === lineType).forEach((row) => {
    const key = row.product_id || row.products?.name || row.id;
    const quantity = Math.abs(Number(row.quantity));
    const revenue = quantity * Number(row.unit_price);
    const existing = products.get(key);

    if (existing) {
      existing.quantity += quantity;
      existing.revenue += revenue;
    } else {
      products.set(key, {
        product_name: row.products?.name || 'Unknown Product',
        category_name: row.products?.categories?.name || 'Uncategorized',
        quantity,
        revenue,
      });
    }
  });

  return Array.from(products.values());
}

/**
 * Loads the same completed-POS data used by the manager's day-closing report.
 * A date range is supported for the admin dashboard; selecting one day yields
 * the same figures as exporting that date from Manager Console.
 */
export async function fetchDayClosingReportData(
  fromDate: string,
  toDate: string,
  managerName?: string,
): Promise<DayClosingData> {
  // Resolve the parent transactions first. Embedded relation filters were
  // intermittently returning HTTP 500 from PostgREST during PDF export.
  const transactions = await fetchAllRows<TransactionRow>(async (from, to) => {
      const { data, error } = await supabase
        .from('sale_transactions')
        .select('id, discount_amount')
        .eq('status', 'completed')
        .gte('sale_date', fromDate)
        .lte('sale_date', toDate)
        .order('id', { ascending: true })
        .range(from, to)
        .overrideTypes<TransactionRow[], { merge: false }>();
      return { data, error };
    });

  const transactionIds = transactions.map((transaction) => transaction.id);
  const transactionIdChunks = Array.from({ length: Math.ceil(transactionIds.length / 100) }, (_, index) =>
    transactionIds.slice(index * 100, index * 100 + 100),
  );

  const [items, payments, bottleRows, expenses, otherIncome, damageRows] = await Promise.all([
    Promise.all(transactionIdChunks.map((ids) => fetchAllRows<POSItemRow>(async (from, to) => {
      const { data, error } = await supabase
        .from('sale_transaction_items')
        .select('id, transaction_id, product_id, quantity, unit_price, line_type, products(name, categories(name))')
        .in('transaction_id', ids)
        .order('id', { ascending: true })
        .range(from, to)
        .overrideTypes<POSItemRow[], { merge: false }>();
      return { data, error };
    }))).then((pages) => pages.flat()),
    Promise.all(transactionIdChunks.map((ids) => fetchAllRows<PaymentRow>(async (from, to) => {
      const { data, error } = await supabase
        .from('sale_transaction_payments')
        .select('id, transaction_id, method, amount')
        .in('transaction_id', ids)
        .order('id', { ascending: true })
        .range(from, to)
        .overrideTypes<PaymentRow[], { merge: false }>();
      return { data, error };
    }))).then((pages) => pages.flat()),
    Promise.all(transactionIdChunks.map((ids) => fetchAllRows<BottleRow>(async (from, to) => {
      const { data, error } = await supabase
        .from('sale_transaction_bottles')
        .select('id, transaction_id, type, unit, unit_price, quantity')
        .in('transaction_id', ids)
        .order('id', { ascending: true })
        .range(from, to)
        .overrideTypes<BottleRow[], { merge: false }>();
      return { data, error };
    }))).then((pages) => pages.flat()),
    fetchAllRows<ExpenseRow>(async (from, to) => {
      const { data, error } = await supabase
        .from('other_expense_entries')
        .select('id, label, amount, created_at')
        .gte('expense_date', fromDate)
        .lte('expense_date', toDate)
        .neq('label', 'Credit')
        .order('created_at', { ascending: true })
        .range(from, to)
        .overrideTypes<ExpenseRow[], { merge: false }>();
      return { data, error };
    }),
    fetchAllRows<IncomeRow>(async (from, to) => {
      const { data, error } = await supabase
        .from('other_income_entries')
        .select('id, label, amount, created_at')
        .gte('income_date', fromDate)
        .lte('income_date', toDate)
        .order('created_at', { ascending: true })
        .range(from, to)
        .overrideTypes<IncomeRow[], { merge: false }>();
      return { data, error };
    }),
    fetchAllRows<DamageRow>(async (from, to) => {
      const { data, error } = await supabase
        .from('damages')
        .select('id, product_id, quantity, products(name, price, categories(name))')
        .gte('damage_date', fromDate)
        .lte('damage_date', toDate)
        .order('id', { ascending: true })
        .range(from, to)
        .overrideTypes<DamageRow[], { merge: false }>();
      return { data, error };
    }),
  ]);

  const products = aggregateProducts(items, 'sale');
  const returns = aggregateProducts(items, 'return');
  const damagesByProduct = new Map<string, DayClosingProduct>();
  damageRows.forEach((row) => {
    const key = row.product_id || row.products?.name || row.id;
    const quantity = Math.abs(Number(row.quantity));
    const revenue = quantity * Number(row.products?.price || 0);
    const existing = damagesByProduct.get(key);
    if (existing) {
      existing.quantity += quantity;
      existing.revenue += revenue;
    } else {
      damagesByProduct.set(key, {
        product_name: row.products?.name || 'Unknown Product',
        category_name: row.products?.categories?.name || 'Uncategorized',
        quantity,
        revenue,
      });
    }
  });
  const damages = Array.from(damagesByProduct.values());
  const paymentTotals: DayClosingData['paymentTotals'] = { cash: 0, seylan: 0, dfcc: 0, credit: 0, bank_transfer: 0 };
  payments.forEach((payment) => {
    if (payment.method in paymentTotals) {
      paymentTotals[payment.method as PaymentMethod] += Number(payment.amount);
    }
  });

  const bottlesByType = new Map<string, DayClosingData['bottles'][number]>();
  bottleRows.forEach((bottle) => {
    const quantity = Number(bottle.quantity);
    const unitPrice = Number(bottle.unit_price);
    const key = `${bottle.type}::${bottle.unit}::${unitPrice}`;
    const existing = bottlesByType.get(key);
    if (existing) {
      existing.quantity += quantity;
      existing.total_value += quantity * unitPrice;
    } else {
      bottlesByType.set(key, {
        type: bottle.type,
        unit: bottle.unit,
        unit_price: unitPrice,
        quantity,
        total_value: quantity * unitPrice,
      });
    }
  });

  const bottles = Array.from(bottlesByType.values());
  const productSalesTotal = products.reduce((sum, row) => sum + row.revenue, 0);
  const returnTotal = returns.reduce((sum, row) => sum + row.revenue, 0);
  const damageTotal = damages.reduce((sum, row) => sum + row.revenue, 0);
  const creditCollections = otherIncome.filter((row) => row.label === 'Credit');
  const otherIncomeEntries = otherIncome.filter((row) => row.label !== 'Credit');
  const expenseTotal = expenses.reduce((sum, row) => sum + Number(row.amount), 0);
  const creditCollectedTotal = creditCollections.reduce((sum, row) => sum + Number(row.amount), 0);
  const otherIncomeTotal = otherIncomeEntries.reduce((sum, row) => sum + Number(row.amount), 0);

  return {
    date: fromDate,
    dateLabel: fromDate === toDate
      ? undefined
      : `${new Date(fromDate).toLocaleDateString()} - ${new Date(toDate).toLocaleDateString()}`,
    managerName,
    paymentTotals,
    products,
    returns,
    damages,
    bottles,
    expenses: expenses.map((row) => ({ label: row.label, amount: Number(row.amount), created_at: row.created_at })),
    otherIncome: otherIncomeEntries.map((row) => ({ label: row.label, amount: Number(row.amount), created_at: row.created_at })),
    productSalesTotal,
    returnTotal,
    damageTotal,
    returnCount: returns.reduce((sum, row) => sum + row.quantity, 0),
    itemCount: products.reduce((sum, row) => sum + row.quantity, 0),
    bottleDeductions: bottles.reduce((sum, row) => sum + row.total_value, 0),
    discountTotal: transactions.reduce((sum, row) => sum + Number(row.discount_amount), 0),
    bottleCount: bottles.reduce((sum, row) => sum + row.quantity, 0),
    expenseTotal,
    otherIncomeTotal,
    creditCollectedTotal,
  };
}
