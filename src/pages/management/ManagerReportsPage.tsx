import { lazy, Suspense, type ComponentType } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight, BarChart3, Boxes, CalendarClock, ChartNoAxesCombined, ChevronDown, Receipt, Users, Wallet, type LucideIcon } from 'lucide-react';
import { DailyCashReconciliationReport } from '@/components/manager/DailyCashReconciliationReport';
import { InventoryMovementHistory } from '@/components/manager/InventoryMovementHistory';
import { ItemMovementReport } from '@/components/manager/ItemMovementReport';
import { MovementValueReport } from '@/components/manager/MovementValueReport';
import { MonthlyStockSummary } from '@/components/manager/MonthlyStockSummary';
import { MonthlyGroupSalesReport, MonthlySupplierSalesReport } from '@/components/manager/MonthlySalesReport';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import './managerReports.css';

const SafeMoneyPage = lazy(() => import('./SafeMoneyPage'));
const CustomersCreditPage = lazy(() => import('./CustomersCreditPage'));
const StockOverviewPage = lazy(() => import('@/pages/admin/StockOverviewPage'));
const PayrollPage = lazy(() => import('./PayrollPage'));
const StaffAttendancePage = lazy(() => import('./StaffAttendancePage'));

const reportsPath = '/dashboard/reports';
type ReportEntry = {
  id: string;
  title: string;
  description: string;
  query?: string;
  icon: LucideIcon;
  View: ComponentType;
};

const reportGroups: { title: string; entries: ReportEntry[] }[] = [
  { title: 'Cash and sales', entries: [
    { id: 'daily-cash', title: 'Daily cash reconciliation', description: 'Pay-ins, cash-outs, safe activity, drawer variances, credit sales and repayments.', icon: BarChart3, View: DailyCashReconciliationReport },
    { id: 'monthly-supplier-sales', title: 'Monthly Sales by Supplier', description: 'Pieces sold, discounts, purchase costs and gross margin by supplier.', icon: BarChart3, View: MonthlySupplierSalesReport },
    { id: 'monthly-group-sales', title: 'Monthly Sales by Group', description: 'Net sales, cost, profit and contribution by product group.', icon: BarChart3, View: MonthlyGroupSalesReport },
    { id: 'safe-money', title: 'Safe Money', description: 'Deposit and withdrawal history.', icon: Wallet, View: () => <SafeMoneyPage readOnly /> },
    { id: 'customers-credit', title: 'Customers & Credit', description: 'Account balances, purchases and credit ledger history.', icon: Users, View: () => <CustomersCreditPage readOnly /> },
  ] },
  { title: 'Inventory', entries: [
    { id: 'item-movement', title: 'Item movement report', description: 'Opening stock, purchases, sales, damages and closing stock for a date range.', icon: Boxes, View: ItemMovementReport },
    { id: 'movement-value', title: 'Movement Report by Value', description: 'Opening and closing inventory value, purchases, retail sales and margin by group.', icon: Boxes, View: MovementValueReport },
    { id: 'monthly-stock', title: 'Monthly stock summary', description: 'Stock movement by item and month.', icon: CalendarClock, View: MonthlyStockSummary },
    { id: 'stock-history', title: 'Inventory movement history', description: 'Stock movements and their source records.', icon: Boxes, View: InventoryMovementHistory },
    { id: 'shelf-stock', title: 'Shelf Stock', description: 'Current stock and category exports.', icon: Boxes, View: () => <StockOverviewPage showReportsLink={false} /> },
  ] },
  { title: 'Staff', entries: [
    { id: 'payroll', title: 'Payroll', description: 'Payroll totals, payment history and deductions.', icon: Receipt, View: () => <PayrollPage readOnly /> },
    { id: 'attendance', title: 'Attendance reports', description: 'Shift history and the monthly attendance export.', query: '?tab=shifts', icon: CalendarClock, View: () => <StaffAttendancePage readOnly /> },
  ] },
];
const reportEntries = reportGroups.flatMap(group => group.entries);
const reportHref = (entry: ReportEntry) => `${reportsPath}/${entry.id}${entry.query ?? ''}`;

export default function ManagerReportsPage() {
  const { report } = useParams();
  const navigate = useNavigate();
  const selected = reportEntries.find(entry => entry.id === report);

  if (report && !selected) return <Navigate to={reportsPath} replace />;

  return (
    <section className="manager-reports mx-auto min-w-0 max-w-7xl space-y-7 px-1 py-2 sm:px-4 sm:py-4">
      <header className="reports-banner flex flex-wrap items-end justify-between gap-5 rounded-[1.6rem] px-5 py-5 sm:px-7 sm:py-6">
        <div className="min-w-0 space-y-3">
          {selected && <Button asChild size="sm" variant="ghost" className="-ml-2 h-8 gap-1.5 px-2 text-[#f5dca7] hover:bg-white/10 hover:text-white">
            <Link to={reportsPath}><ArrowLeft className="size-4" aria-hidden="true" />All reports</Link>
          </Button>}
          <div className="flex items-center gap-3.5">
            <span className="grid size-11 shrink-0 place-items-center rounded-[0.9rem] bg-[#e5bf77] text-[#102c39]" aria-hidden="true">
              <ChartNoAxesCombined className="size-5" />
            </span>
            <h1 className={selected ? 'text-3xl font-semibold leading-none' : 'text-4xl font-semibold leading-none sm:text-5xl'}>Reports</h1>
          </div>
        </div>
        {selected && <div className="w-full max-w-sm space-y-1.5 sm:w-72">
          <Label htmlFor="manager-report-view" className="text-xs font-semibold text-[#f5dca7]">Switch report</Label>
          <div className="relative">
            <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-[#f5dca7]" />
            <select id="manager-report-view" value={selected.id} className="reports-switch h-11 w-full appearance-none rounded-xl border border-white/25 pl-3 pr-9 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e5bf77]"
            onChange={event => {
              const entry = reportEntries.find(item => item.id === event.target.value);
              if (entry) navigate(reportHref(entry));
            }}>
            {reportGroups.map(group => <optgroup key={group.title} label={group.title}>
              {group.entries.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
            </optgroup>)}
            </select>
          </div>
        </div>}
      </header>
      {selected ? (
        <section aria-label={selected.title} className="reports-panel min-w-0">
          <Suspense fallback={<p role="status" className="rounded-2xl border border-[#e8e1d3] bg-[#fffdf7] p-5 text-sm text-[#44605e]">Loading report…</p>}>
            <selected.View />
          </Suspense>
        </section>
      ) : reportGroups.map(group => (
        <section key={group.title} className="space-y-3.5">
          <div className="flex items-center gap-4">
            <h2 className="shrink-0 text-xl font-semibold">{group.title}</h2>
            <span aria-hidden="true" className="h-px flex-1 bg-[#dfd7c7]" />
          </div>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {group.entries.map(entry => (
              <li key={entry.id} className="min-w-0">
                <Link to={reportHref(entry)} className="report-tile group flex h-full min-h-28 items-start gap-3.5 rounded-2xl border px-4 py-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:flex-col sm:gap-3 sm:p-5"
                  data-featured={entry.id === 'daily-cash' ? 'true' : undefined}>
                  <span className="report-tile-icon grid size-10 shrink-0 place-items-center rounded-xl"><entry.icon className="size-[19px]" aria-hidden="true" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-display text-base font-semibold leading-snug">{entry.title}</span>
                    <span className="report-tile-description mt-1 block text-sm leading-snug">{entry.description}</span>
                  </span>
                  <ArrowUpRight className="report-tile-arrow mt-1 size-4 shrink-0 transition-transform motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:translate-x-0.5 sm:absolute sm:right-5 sm:top-5" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}
