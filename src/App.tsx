import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Navigate, createBrowserRouter, RouterProvider, useLocation, useParams } from "react-router-dom";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { useOnlineStatus } from "@/hooks/useOnlineStatus";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { PWAInstallPrompt } from "@/components/PWAInstallPrompt";
import { DeviceMonitoringProvider } from "@/components/monitoring/DeviceMonitoringProvider";
import LoginPage from "@/components/auth/LoginPage";
import PinLoginPage from "@/components/auth/PinLoginPage";
import POSPage from "@/pages/pos/POSPage";
import { lazy, Suspense } from "react";
import { ManagerCatalogGate } from "@/components/ManagerCatalogGate";
import { CashierSessionGate } from "@/components/pos/CashierSessionGate";

// The cashier route stays eager. Reporting, PDFs and administration are split
// into separate chunks so an offline POS does not parse code it never uses.
const Dashboard = lazy(() => import("@/pages/Dashboard"));
const ProductsPage = lazy(() => import("@/pages/staff/ProductsPage"));
const PurchasesPage = lazy(() => import("@/pages/staff/PurchasesPage"));
const SupplierPurchasingPage = lazy(() => import("@/pages/admin/SupplierPurchasingPage"));
const StockUpdatePage = lazy(() => import("@/pages/staff/StockUpdatePage"));
const DamagesPage = lazy(() => import("@/pages/staff/DamagesPage"));
const RestoreSalesPage = lazy(() => import("@/pages/staff/RestoreSalesPage"));
const SalesEntryPage = lazy(() => import("@/pages/staff/SalesEntryPage"));
const ReportsPage = lazy(() => import("@/pages/admin/ReportsPage"));
const ManagerReportsPage = lazy(() => import("@/pages/management/ManagerReportsPage"));
const StockOverviewPage = lazy(() => import("@/pages/admin/StockOverviewPage"));
const DamageReportsPage = lazy(() => import("@/pages/admin/DamageReportsPage"));
const SafeMoneyPage = lazy(() => import("@/pages/management/SafeMoneyPage"));
const CategoriesPage = lazy(() => import("@/pages/admin/CategoriesPage"));
const UserManagementPage = lazy(() => import("@/pages/admin/UserManagementPage"));
const SettingsPage = lazy(() => import("@/pages/admin/SettingsPage"));
const AuditLogsPage = lazy(() => import("@/pages/admin/AuditLogsPage"));
const PriceImportPage = lazy(() => import("@/pages/admin/PriceImportPage"));
const BottlesPage = lazy(() => import("@/pages/BottlesPage"));
const DeviceHealthPage = lazy(() => import("@/pages/admin/DeviceHealthPage"));
const CustomersCreditPage = lazy(() => import("@/pages/management/CustomersCreditPage"));
const TaxWorkspacePage = lazy(() => import("@/pages/admin/TaxWorkspacePage"));
const PayrollPage = lazy(() => import("@/pages/management/PayrollPage"));
const DayClosingPage = lazy(() => import("@/pages/management/DayClosingPage"));
const StaffAttendancePage = lazy(() => import("@/pages/management/StaffAttendancePage"));
const StaffManagementPage = lazy(() => import("@/pages/management/StaffManagementPage"));
const CashierSessionsPage = lazy(() => import("@/pages/management/CashierSessionsPage"));
const TransactionCorrectionsPage = lazy(() => import("@/pages/management/TransactionCorrectionsPage"));
const NotFound = lazy(() => import("./pages/NotFound"));

const queryClient = new QueryClient();

function DashboardReports() {
  const { profile } = useAuth();
  const { report } = useParams();
  if (profile?.role === 'manager') return <ManagerReportsPage />;
  return report ? <Navigate to="/dashboard/reports" replace /> : <ReportsPage />;
}

// Create a layout component that includes DashboardLayout
const DashboardLayoutWrapper = ({ children, plainBackground = false }: { children: React.ReactNode; plainBackground?: boolean }) => {
  const location = useLocation();
  const isStorePulse = location.pathname === '/dashboard';

  return (
    <DashboardLayout>
      <div
        className={isStorePulse ? undefined : 'admin-pulse-page'}
        style={plainBackground ? { backgroundImage: 'none' } : undefined}
      >
        {children}
      </div>
    </DashboardLayout>
  );
};

// Built once at module scope. Creating it inside App would hand RouterProvider
// a new router on every re-render — including the offline banner toggling —
// which remounts the entire tree and wipes auth state and any in-progress sale.
const router = createBrowserRouter([
  {
    path: "/",
    element: <Navigate to="/auth" replace />
  },
  {
    path: "/auth",
    element: <PinLoginPage />
  },
  {
    path: "/login",
    element: <LoginPage />
  },
  {
    path: "/dashboard",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><Dashboard /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/products",
    element: <ProtectedRoute allowedRoles={['manager', 'admin', 'super_admin']}><DashboardLayoutWrapper><ManagerCatalogGate><ProductsPage /></ManagerCatalogGate></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/purchases",
    element: <ProtectedRoute allowedRoles={['manager', 'admin', 'super_admin']}><DashboardLayoutWrapper><PurchasesPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/supplier-purchasing",
    element: <ProtectedRoute allowedRoles={['manager', 'admin', 'super_admin']}><DashboardLayoutWrapper plainBackground><SupplierPurchasingPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/stock-update",
    element: <ProtectedRoute allowedRoles={['manager', 'admin', 'super_admin']}><DashboardLayoutWrapper><StockUpdatePage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/sales-entry",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><SalesEntryPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/pos",
    element: <ProtectedRoute allowedRoles={['staff', 'admin', 'super_admin']}><CashierSessionGate>{(cashDrawerAction, needsClosing, drawerPanel) => <POSPage cashDrawerAction={cashDrawerAction} needsClosing={needsClosing} drawerPanel={drawerPanel} />}</CashierSessionGate></ProtectedRoute>,
  },
  {
    path: "/manager",
    element: <ProtectedRoute allowedRoles={['manager', 'admin', 'super_admin']}><Navigate to="/dashboard/stock-overview" replace /></ProtectedRoute>,
  },
  {
    path: "/dashboard/damages",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><DamagesPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/reports/:report?",
    element: <ProtectedRoute allowedRoles={['manager', 'admin', 'super_admin']}><DashboardLayoutWrapper><DashboardReports /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/stock-overview",
    element: <ProtectedRoute allowedRoles={['manager', 'admin', 'super_admin']}><DashboardLayoutWrapper><StockOverviewPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/damage-reports",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><DamageReportsPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/safe-money",
    element: <ProtectedRoute allowedRoles={['manager', 'admin']}><DashboardLayoutWrapper><SafeMoneyPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/other-income",
    element: <Navigate to="/dashboard/safe-money?tab=deposit" replace />,
  },
  {
    path: "/dashboard/other-expenses",
    element: <Navigate to="/dashboard/safe-money?tab=withdrawal" replace />,
  },
  {
    path: "/dashboard/categories",
    element: <ProtectedRoute allowedRoles={['manager', 'admin', 'super_admin']}><DashboardLayoutWrapper><CategoriesPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/price-import",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><PriceImportPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/users",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><UserManagementPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/settings",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><SettingsPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/audit-logs",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><AuditLogsPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/device-health",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><DeviceHealthPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/customers-credit",
    element: <ProtectedRoute allowedRoles={['manager', 'admin', 'super_admin']}><DashboardLayoutWrapper><CustomersCreditPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/tax",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><TaxWorkspacePage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/payroll",
    element: <ProtectedRoute allowedRoles={['manager', 'admin', 'super_admin']}><DashboardLayoutWrapper><PayrollPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/day-closing",
    element: <ProtectedRoute allowedRoles={['manager', 'admin', 'super_admin']}><DashboardLayoutWrapper><DayClosingPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/staff-attendance",
    element: <ProtectedRoute allowedRoles={['manager', 'admin', 'super_admin']}><DashboardLayoutWrapper><StaffAttendancePage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/staff-management",
    element: <ProtectedRoute allowedRoles={['manager']}><DashboardLayoutWrapper><StaffManagementPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/cashier-sessions",
    element: <ProtectedRoute allowedRoles={['manager','admin','super_admin']}><DashboardLayoutWrapper><CashierSessionsPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/transaction-corrections",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><TransactionCorrectionsPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/bottles",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><BottlesPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "/dashboard/restore-sales",
    element: <ProtectedRoute allowedRoles={['admin', 'super_admin']}><DashboardLayoutWrapper><RestoreSalesPage /></DashboardLayoutWrapper></ProtectedRoute>,
  },
  {
    path: "*",
    element: <NotFound />
  }
]);

const App = () => {
  const isOnline = useOnlineStatus();

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <DeviceMonitoringProvider>
        <TooltipProvider>
          <Toaster />
          <Sonner />
          <Suspense fallback={
            <div className="flex min-h-screen items-center justify-center bg-slate-100 text-sm font-medium text-slate-500">
              Loading…
            </div>
          }>
            <RouterProvider
              router={router}
              future={{
                v7_startTransition: true
              }}
            />
          </Suspense>
          <PWAInstallPrompt />
          {/* Keep the app interactive offline. The POS stores cash operations
              locally and synchronizes them after the connection returns. */}
          {!isOnline && (
            <div className="pointer-events-none fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-full bg-slate-950 px-4 py-2 text-sm font-semibold text-white shadow-xl">
              Offline · POS cash transactions are being saved on this device
            </div>
          )}
        </TooltipProvider>
        </DeviceMonitoringProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
};

export default App;
