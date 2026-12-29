import { cashWorksheetRows, formatCash, type CashDrawer } from '@/lib/dailyCashWorksheet';
import { displayName } from '@/lib/displayName';
import { posCardTerminalLabels } from '@/lib/posCardTerminals';

type PayIn = { coins: number; notes: number; total: number };
type CreditActivity = {
  entry_type: 'sale' | 'adjustment' | 'payment';
  name: string;
  amount: number;
  bill_reference: string | null;
  payment_method: string | null;
  payment_breakdown: { method: string; amount: number }[] | null;
};

export type DailyCashReconciliation = {
  date: string;
  snapshot: boolean;
  closed_at: string | null;
  net_sales: number;
  payments: Record<string, number>;
  expenses: Record<string, number>;
  drawers: (CashDrawer & { opening_cash: number })[];
  drawer_pay_ins: Record<string, PayIn> | null;
  cash_movements: { movement_type: 'cash_in' | 'cash_out'; reason: string; cashier: string; amount: number }[];
  safe_totals: { previous: number | null; deposits: number; withdrawals: number; net: number | null };
  safe_movements: { direction: 'deposit' | 'withdrawal'; description: string; amount: number }[];
  credit_balances: { name: string; opening: number; closing: number }[];
  credit_activity: CreditActivity[];
};

type Cell = string | number | null;
type Section = {
  title: string;
  columns: string[];
  rows: Cell[][];
  total?: Cell[];
};

export const reconciliationDataNote = 'Bank terminal readings, cashback and commission, safe coin balances, and handwritten adjustments need their own records. Drawer short or excess uses the saved counts and expected cash.';

const paymentLabels: Record<string, string> = {
  cash: 'Cash', ...posCardTerminalLabels, bank_transfer: 'Bank transfer', split: 'Split payment',
};
const methodLabel = (method: string) => paymentLabels[method] ?? method;
const amountTotal = (rows: number[]) => rows.reduce((cents, amount) => cents + Math.round(amount * 100), 0) / 100;

export function dailyCashReconciliationSections(report: DailyCashReconciliation): Section[] {
  const counts = cashWorksheetRows(report.drawers);
  const payIn = report.cash_movements.filter(movement => movement.movement_type === 'cash_in');
  const cashOut = report.cash_movements.filter(movement => movement.movement_type === 'cash_out');
  const creditSales = report.credit_activity.filter(entry => entry.entry_type !== 'payment');
  const repayments = report.credit_activity.filter(entry => entry.entry_type === 'payment');
  const signedCredit = (entry: CreditActivity) => entry.entry_type === 'sale' ? entry.amount : -entry.amount;
  const { safe_totals: safe } = report;

  return [
    {
      title: 'Pay-in', columns: ['Cashier', 'Reason', 'Amount'],
      rows: payIn.map(row => [displayName(row.cashier, 'Unknown cashier'), row.reason, row.amount]),
      total: ['Total', '', amountTotal(payIn.map(row => row.amount))],
    },
    {
      title: 'Cash out', columns: ['Cashier', 'Reason', 'Amount'],
      rows: cashOut.map(row => [displayName(row.cashier, 'Unknown cashier'), row.reason, row.amount]),
      total: ['Total', '', amountTotal(cashOut.map(row => row.amount))],
    },
    {
      title: 'Safe summary', columns: ['Recorded safe movements', 'Amount'],
      rows: [['Net before date', safe.previous], ['Deposits', safe.deposits], ['Withdrawals', safe.withdrawals]],
      total: ['Recorded net through date', safe.net],
    },
    {
      title: 'Safe activity', columns: ['Movement', 'Description', 'Amount'],
      rows: report.safe_movements.map(row => [row.direction === 'deposit' ? 'Deposit' : 'Withdrawal', row.description, row.amount]),
    },
    {
      title: 'Cash balance', columns: ['Drawer totals', 'Amount'],
      rows: [
        ['Opening cash', report.drawers.length ? amountTotal(report.drawers.map(drawer => drawer.opening_cash)) : null],
        ['Expected cash', counts.expected],
        [counts.complete ? 'Counted cash' : 'Cash counted so far', counts.total],
        ['Counted drawer coins', counts.coins],
      ],
      total: ['Drawer short / excess', counts.difference],
    },
    {
      title: 'Sales and settlement', columns: ['POS records', 'Amount'],
      rows: [
        ['Net POS transactions', report.net_sales],
        ...['cash', 'dfcc', 'seylan', 'bank_transfer', 'credit'].map((method): Cell[] => [
          method === 'credit' ? 'Credit (net)' : methodLabel(method), report.payments[method] ?? 0,
        ]),
      ],
    },
    {
      title: 'Credit sales', columns: ['Bill', 'Customer', 'Activity', 'Amount'],
      rows: creditSales.map(row => [row.bill_reference ?? '—', row.name, row.entry_type === 'sale' ? 'Sale' : 'Adjustment', signedCredit(row)]),
      total: ['Net credit sales', '', '', amountTotal(creditSales.map(signedCredit))],
    },
    {
      title: 'Customer payments', columns: ['Customer', 'Method', 'Amount'],
      rows: repayments.map(row => [row.name, row.payment_breakdown?.length > 1
        ? row.payment_breakdown.map(part => `${methodLabel(part.method)} ${formatCash(part.amount)}`).join(' + ')
        : methodLabel(row.payment_breakdown?.[0]?.method ?? row.payment_method ?? 'Unrecorded'), row.amount]),
      total: ['Total received', '', amountTotal(repayments.map(row => row.amount))],
    },
    {
      title: 'Credit balances', columns: ['Customer', 'Before date', 'End of date'],
      rows: report.credit_balances.map(row => [row.name, row.opening, row.closing]),
      total: ['Total outstanding', amountTotal(report.credit_balances.map(row => row.opening)), amountTotal(report.credit_balances.map(row => row.closing))],
    },
    {
      title: 'Recorded expenses', columns: ['Category', 'Amount'],
      rows: Object.entries(report.expenses),
      total: ['Total expenses', amountTotal(Object.values(report.expenses))],
    },
  ];
}
