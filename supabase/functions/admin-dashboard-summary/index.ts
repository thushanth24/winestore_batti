// Edge function for an external admin dashboard.
// Returns daily sales, damages, returns, and current stock summary.
// Auth: shared secret via `x-api-key` header (checked against DASHBOARD_API_KEY secret).
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-api-key",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function relatedOne(value: unknown) {
  return Array.isArray(value) ? value[0] : value;
}

function dateRange(startDate: string, endDate: string) {
  const dates: string[] = [];
  const current = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  while (current <= end) {
    dates.push(current.toISOString().slice(0, 10));
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return dates;
}

function aggregateProductRows(rows: any[], lineType: "sale" | "return") {
  const byProduct = new Map<string, any>();
  for (const row of rows.filter((item) => item.line_type === lineType)) {
    const product = relatedOne(row.products) as any;
    const category = relatedOne(product?.categories) as any;
    const key = row.product_id || product?.name || row.id;
    const quantity = Math.abs(Number(row.quantity || 0));
    const revenue = quantity * Number(row.unit_price || 0);
    const existing = byProduct.get(key);
    if (existing) {
      existing.quantity += quantity;
      existing.revenue += revenue;
    } else {
      byProduct.set(key, {
        product_name: product?.name || "Unknown Product",
        category_name: category?.name || "Uncategorized",
        quantity,
        revenue,
      });
    }
  }
  return Array.from(byProduct.values());
}

function buildDailyReports({
  startDate,
  endDate,
  posItems,
  posPayments,
  posTransactions,
  posBottles,
  expenses,
  otherIncome,
  damageRows,
}: {
  startDate: string;
  endDate: string;
  posItems: any[];
  posPayments: any[];
  posTransactions: any[];
  posBottles: any[];
  expenses: any[];
  otherIncome: any[];
  damageRows: any[];
}) {
  return dateRange(startDate, endDate)
    .map((date) => {
      const itemsForDay = posItems.filter((item) => {
        const tx = relatedOne(item.sale_transactions) as any;
        return tx?.sale_date === date;
      });
      const paymentsForDay = posPayments.filter((payment) => {
        const tx = relatedOne(payment.sale_transactions) as any;
        return tx?.sale_date === date;
      });
      const transactionsForDay = posTransactions.filter((tx) => tx.sale_date === date);
      const bottlesForDay = posBottles.filter((bottle) => {
        const tx = relatedOne(bottle.sale_transactions) as any;
        return tx?.sale_date === date;
      });
      const expensesForDay = expenses.filter((expense) => expense.expense_date === date);
      const incomeForDay = otherIncome.filter((income) => income.income_date === date);
      const damagesForDay = damageRows.filter((damage) => damage.damage_date === date);

      const products = aggregateProductRows(itemsForDay, "sale");
      const returns = aggregateProductRows(itemsForDay, "return");

      const damagesByProduct = new Map<string, any>();
      for (const row of damagesForDay) {
        const product = relatedOne(row.products) as any;
        const category = relatedOne(product?.categories) as any;
        const key = row.product_id || product?.name || row.id;
        const quantity = Math.abs(Number(row.quantity || 0));
        const revenue = quantity * Number(product?.price || 0);
        const existing = damagesByProduct.get(key);
        if (existing) {
          existing.quantity += quantity;
          existing.revenue += revenue;
        } else {
          damagesByProduct.set(key, {
            product_name: product?.name || "Unknown Product",
            category_name: category?.name || "Uncategorized",
            quantity,
            revenue,
          });
        }
      }
      const damages = Array.from(damagesByProduct.values());

      const paymentTotals = { cash: 0, seylan: 0, dfcc: 0, credit: 0 };
      for (const payment of paymentsForDay) {
        const method = payment.method as keyof typeof paymentTotals;
        if (method in paymentTotals) paymentTotals[method] += Number(payment.amount || 0);
      }

      const bottlesByType = new Map<string, any>();
      for (const bottle of bottlesForDay) {
        const quantity = Number(bottle.quantity || 0);
        const unitPrice = Number(bottle.unit_price || 0);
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
      }
      const bottles = Array.from(bottlesByType.values());

      const creditCollections = incomeForDay.filter((row) => row.label === "Credit");
      const otherIncomeEntries = incomeForDay.filter((row) => row.label !== "Credit");
      const productSalesTotal = products.reduce((sum, row) => sum + row.revenue, 0);
      const returnTotal = returns.reduce((sum, row) => sum + row.revenue, 0);
      const damageTotal = damages.reduce((sum, row) => sum + row.revenue, 0);
      const expenseTotal = expensesForDay.reduce((sum, row) => sum + Number(row.amount || 0), 0);
      const creditCollectedTotal = creditCollections.reduce((sum, row) => sum + Number(row.amount || 0), 0);
      const otherIncomeTotal = otherIncomeEntries.reduce((sum, row) => sum + Number(row.amount || 0), 0);
      const bottleDeductions = bottles.reduce((sum, row) => sum + row.total_value, 0);
      const discountTotal = transactionsForDay.reduce((sum, row) => sum + Number(row.discount_amount || 0), 0);

      return {
        date,
        paymentTotals,
        products,
        returns,
        damages,
        bottles,
        expenses: expensesForDay.map((row) => ({
          label: row.label,
          amount: Number(row.amount || 0),
          created_at: row.created_at,
        })),
        otherIncome: otherIncomeEntries.map((row) => ({
          label: row.label,
          amount: Number(row.amount || 0),
          created_at: row.created_at,
        })),
        productSalesTotal,
        returnTotal,
        damageTotal,
        returnCount: returns.reduce((sum, row) => sum + row.quantity, 0),
        itemCount: products.reduce((sum, row) => sum + row.quantity, 0),
        bottleDeductions,
        discountTotal,
        bottleCount: bottles.reduce((sum, row) => sum + row.quantity, 0),
        expenseTotal,
        otherIncomeTotal,
        creditCollectedTotal,
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: CORS_HEADERS });
  }

  if (req.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const expectedKey = Deno.env.get("DASHBOARD_API_KEY");
  const providedKey = req.headers.get("x-api-key");
  if (!expectedKey || providedKey !== expectedKey) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  const url = new URL(req.url);
  const fallbackDate = url.searchParams.get("date") ?? new Date().toISOString().slice(0, 10);
  const startDate = url.searchParams.get("start_date") ?? fallbackDate;
  const endDate = url.searchParams.get("end_date") ?? fallbackDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || startDate > endDate) {
    return jsonResponse({ error: "Invalid date range, expected YYYY-MM-DD" }, 400);
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const [
    salesRes,
    damagesRes,
    returnsRes,
    stockRes,
    posItemsRes,
    posPaymentsRes,
    posTransactionsRes,
    posBottlesRes,
    expensesRes,
    otherIncomeRes,
    posDamagesRes,
  ] = await Promise.all([
    supabase
      .from("sales")
      .select("id, product_id, quantity, revenue, sale_date, products(name, sku)")
      .gte("sale_date", startDate)
      .lte("sale_date", endDate)
      .order("sale_date", { ascending: false }),
    supabase
      .from("damages")
      .select("id, product_id, quantity, reason, damage_date, products(name, sku)")
      .gte("damage_date", startDate)
      .lte("damage_date", endDate)
      .order("damage_date", { ascending: false }),
    supabase
      .from("returns")
      .select("id, product_id, quantity, reason, return_date, products(name, sku)")
      .gte("return_date", startDate)
      .lte("return_date", endDate)
      .order("return_date", { ascending: false }),
    supabase
      .from("products")
      .select("id, name, sku, price, current_stock")
      .order("name"),
    supabase
      .from("sale_transaction_items")
      .select("id, product_id, quantity, unit_price, line_type, sale_transactions!inner(status, sale_date), products(name, categories(name))")
      .eq("sale_transactions.status", "completed")
      .gte("sale_transactions.sale_date", startDate)
      .lte("sale_transactions.sale_date", endDate)
      .order("id", { ascending: true }),
    supabase
      .from("sale_transaction_payments")
      .select("id, method, amount, sale_transactions!inner(status, sale_date)")
      .eq("sale_transactions.status", "completed")
      .gte("sale_transactions.sale_date", startDate)
      .lte("sale_transactions.sale_date", endDate)
      .order("id", { ascending: true }),
    supabase
      .from("sale_transactions")
      .select("id, sale_date, discount_amount")
      .eq("status", "completed")
      .gte("sale_date", startDate)
      .lte("sale_date", endDate)
      .order("id", { ascending: true }),
    supabase
      .from("sale_transaction_bottles")
      .select("id, type, unit, unit_price, quantity, sale_transactions!inner(status, sale_date)")
      .eq("sale_transactions.status", "completed")
      .gte("sale_transactions.sale_date", startDate)
      .lte("sale_transactions.sale_date", endDate)
      .order("id", { ascending: true }),
    supabase
      .from("other_expense_entries")
      .select("id, expense_date, label, amount, created_at")
      .gte("expense_date", startDate)
      .lte("expense_date", endDate)
      .neq("label", "Credit")
      .order("created_at", { ascending: true }),
    supabase
      .from("other_income_entries")
      .select("id, income_date, label, amount, created_at")
      .gte("income_date", startDate)
      .lte("income_date", endDate)
      .order("created_at", { ascending: true }),
    supabase
      .from("damages")
      .select("id, product_id, quantity, damage_date, products(name, price, categories(name))")
      .gte("damage_date", startDate)
      .lte("damage_date", endDate)
      .order("id", { ascending: true }),
  ]);

  for (const [label, res] of [
    ["sales", salesRes],
    ["damages", damagesRes],
    ["returns", returnsRes],
    ["stock", stockRes],
    ["pos items", posItemsRes],
    ["pos payments", posPaymentsRes],
    ["pos transactions", posTransactionsRes],
    ["pos bottles", posBottlesRes],
    ["expenses", expensesRes],
    ["other income", otherIncomeRes],
    ["pos damages", posDamagesRes],
  ] as const) {
    if (res.error) {
      return jsonResponse({ error: `Failed to fetch ${label}: ${res.error.message}` }, 500);
    }
  }

  const sales = salesRes.data ?? [];
  const damages = damagesRes.data ?? [];
  const returns = returnsRes.data ?? [];
  const stock = stockRes.data ?? [];
  const dailyReports = buildDailyReports({
    startDate,
    endDate,
    posItems: posItemsRes.data ?? [],
    posPayments: posPaymentsRes.data ?? [],
    posTransactions: posTransactionsRes.data ?? [],
    posBottles: posBottlesRes.data ?? [],
    expenses: expensesRes.data ?? [],
    otherIncome: otherIncomeRes.data ?? [],
    damageRows: posDamagesRes.data ?? [],
  });

  return jsonResponse({
    date: startDate === endDate ? startDate : `${startDate} to ${endDate}`,
    sales: {
      total_quantity: sales.reduce((sum, s) => sum + s.quantity, 0),
      total_revenue: sales.reduce((sum, s) => sum + Number(s.revenue), 0),
      items: sales,
    },
    damages: {
      total_quantity: damages.reduce((sum, d) => sum + d.quantity, 0),
      items: damages,
    },
    returns: {
      total_quantity: returns.reduce((sum, r) => sum + r.quantity, 0),
      items: returns,
    },
    stock_summary: {
      total_products: stock.length,
      total_units: stock.reduce((sum, p) => sum + p.current_stock, 0),
      items: stock,
    },
    daily_reports: dailyReports,
  });
});
