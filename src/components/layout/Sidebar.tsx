import type { LucideIcon } from 'lucide-react';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  CalendarClock,
  ClipboardCheck,
  FileSpreadsheet,
  PanelsTopLeft,
  LogOut,
  Wine,
  Receipt,
  Recycle,
  Settings,
  ShoppingCart,
  Tags,
  Users,
  Wallet,
  Store,
  Activity,
  ChevronDown,
} from 'lucide-react';
import { Link, useLocation, matchPath } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';

import { Button } from '@/components/ui/button';
import {
  Sidebar as SidebarBase,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar';
import { useAuth } from '@/hooks/useAuth';

type AdminRole = 'manager' | 'admin' | 'super_admin';

interface NavigationItem {
  icon: LucideIcon;
  label: string;
  href: string;
  roles?: AdminRole[];
}

const navigationGroups: { label: string; items: string[] }[] = [
  { label: 'Products & Stock', items: ['/dashboard/products', '/dashboard/categories', '/dashboard/stock-update', '/dashboard/stock-overview', '/dashboard/damages', '/dashboard/price-import'] },
  { label: 'Finance & Reports', items: ['/dashboard/tax', '/dashboard/payroll', '/dashboard/day-closing', '/dashboard/reports', '/dashboard/damage-reports', '/dashboard/sales-entry', '/dashboard/restore-sales', '/dashboard/cashier-sessions', '/dashboard/transaction-corrections'] },
  { label: 'Administration', items: ['/dashboard/staff-attendance', '/dashboard/device-health', '/dashboard/settings', '/dashboard/users', '/dashboard/audit-logs'] },
];

const navigationItems: NavigationItem[] = [
  { icon: PanelsTopLeft, label: 'Dashboard', href: '/dashboard' },
  { icon: Wine, label: 'Catalog', href: '/dashboard/products', roles: ['manager', 'admin', 'super_admin'] },
  { icon: Tags, label: 'Categories', href: '/dashboard/categories', roles: ['manager', 'admin', 'super_admin'] },
  { icon: ShoppingCart, label: 'Add Purchase', href: '/dashboard/purchases', roles: ['manager', 'admin', 'super_admin'] },
  { icon: ClipboardCheck, label: 'Stock Update', href: '/dashboard/stock-update', roles: ['manager', 'admin', 'super_admin'] },
  { icon: Boxes, label: 'Shelf Stock', href: '/dashboard/stock-overview', roles: ['manager', 'admin', 'super_admin'] },
  { icon: Recycle, label: 'Bottles', href: '/dashboard/bottles' },
  { icon: AlertTriangle, label: 'Report Damage', href: '/dashboard/damages' },
  { icon: BarChart3, label: 'Store Reports', href: '/dashboard/reports', roles: ['admin', 'super_admin'] },
  { icon: BarChart3, label: 'Reports', href: '/dashboard/reports', roles: ['manager'] },
  { icon: Receipt, label: 'Manual Sales Entry', href: '/dashboard/sales-entry' },
  { icon: Recycle, label: 'Restore Sales', href: '/dashboard/restore-sales' },
  { icon: Wallet, label: 'Safe Money', href: '/dashboard/safe-money', roles: ['manager', 'admin'] },
  { icon: AlertTriangle, label: 'Damage Reports', href: '/dashboard/damage-reports' },
  { icon: FileSpreadsheet, label: 'Price Import', href: '/dashboard/price-import' },
  { icon: Activity, label: 'Device Health', href: '/dashboard/device-health' },
  { icon: Users, label: 'Customers & Credit', href: '/dashboard/customers-credit', roles: ['manager'] },
  { icon: CalendarClock, label: 'Staff Attendance', href: '/dashboard/staff-attendance', roles: ['manager', 'admin', 'super_admin'] },
  { icon: Users, label: 'Staff Management', href: '/dashboard/staff-management', roles: ['manager'] },
  { icon: FileSpreadsheet, label: 'VAT & SSCL', href: '/dashboard/tax' },
  { icon: Receipt, label: 'Payroll', href: '/dashboard/payroll', roles: ['manager', 'admin', 'super_admin'] },
  { icon: FileSpreadsheet, label: 'Day Closing', href: '/dashboard/day-closing', roles: ['manager', 'admin', 'super_admin'] },
  { icon: Wallet, label: 'Cashier Sessions', href: '/dashboard/cashier-sessions', roles: ['manager','admin','super_admin'] },
  { icon: Receipt, label: 'Corrections', href: '/dashboard/transaction-corrections', roles: ['admin', 'super_admin'] },
  {
    icon: Settings,
    label: 'Settings',
    href: '/dashboard/settings',
    roles: ['admin', 'super_admin'],
  },
  {
    icon: Users,
    label: 'User Management',
    href: '/dashboard/users',
    roles: ['admin', 'super_admin'],
  },
  { icon: Activity, label: 'Audit Logs', href: '/dashboard/audit-logs', roles: ['admin', 'super_admin'] },
];

function formatRole(role?: string) {
  if (!role) return 'Administrator';

  return role
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function getInitials(name?: string, email?: string) {
  const source = name?.trim() || email?.trim() || 'Admin';
  const words = source.split(/\s+/).filter(Boolean);

  if (words.length > 1) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }

  return source.slice(0, 2).toUpperCase();
}

export function Sidebar({ mobile = false }: { mobile?: boolean }) {
  const location = useLocation();
  const { profile, signOut } = useAuth();
  const role = profile?.role as AdminRole | undefined;
  const activeGroup = navigationGroups.find(group => group.items.some(href => matchPath({ path: href, end: true }, location.pathname)))?.label;
  const [openGroup, setOpenGroup] = useState(activeGroup || 'Products & Stock');
  useEffect(() => { if (activeGroup) setOpenGroup(activeGroup); }, [activeGroup]);

  const visibleItems = navigationItems.filter(
    (item) => role === 'manager'
      ? item.roles?.includes('manager') ?? false
      : !item.roles || (role ? item.roles.includes(role) : false),
  );

  return (
    <SidebarBase collapsible={role === 'manager' && !mobile ? 'none' : 'offcanvas'} className="shrink-0 border-r border-[#1e4a58] bg-[#102c39] shadow-none [&_[data-sidebar=sidebar]]:bg-[#102c39]">
      <SidebarHeader className="border-b border-white/10 px-5 py-6">
        <div className="flex items-center gap-3">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-[#e5bf77] text-[#102c39] shadow-lg shadow-black/10">
            <Store className="size-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="font-display truncate text-xl font-semibold tracking-tight text-white">
              {role === 'manager' ? 'New Palace' : 'WineStore'}
            </p>
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#e5bf77]">Store operations</p>
          </div>
        </div>
      </SidebarHeader>

      <SidebarContent className="gap-1 px-3 py-5">
        {role === 'manager' ? (
          <SidebarMenu className="gap-1">
            {visibleItems.map(({ icon: Icon, href, label }) => (
              <SidebarMenuItem key={href}>
                <SidebarMenuButton
                  asChild
                  isActive={location.pathname === href || (href === '/dashboard/reports' && location.pathname.startsWith(`${href}/`))}
                  className="h-10 rounded-xl px-3 text-sm font-medium text-white/70 transition-colors hover:bg-white/10 hover:text-white data-[active=true]:bg-[#e5bf77] data-[active=true]:font-semibold data-[active=true]:text-[#102c39] data-[active=true]:hover:bg-[#e5bf77] data-[active=true]:hover:text-[#102c39]"
                >
                  <Link to={href} aria-current={location.pathname === href ? 'page' : undefined}>
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-white/10">
                      <Icon className="size-[18px]" aria-hidden="true" />
                    </span>
                    <span>{label}</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        ) : (
          <>
            {visibleItems.filter(item => ['/dashboard', '/dashboard/purchases', '/dashboard/bottles', '/dashboard/safe-money'].includes(item.href)).map(item => {
              const Icon = item.icon;
              return <SidebarGroup key={item.href} className="p-0"><SidebarMenu><SidebarMenuItem><SidebarMenuButton asChild isActive={location.pathname === item.href} tooltip={item.label} className="h-11 rounded-2xl px-3 text-sm font-medium text-white/70 transition-colors hover:bg-white/10 hover:text-white data-[active=true]:bg-[#e5bf77] data-[active=true]:font-semibold data-[active=true]:text-[#102c39]"><Link to={item.href}><span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-white/10"><Icon className="size-[18px]" aria-hidden="true" /></span><span>{item.label}</span></Link></SidebarMenuButton></SidebarMenuItem></SidebarMenu></SidebarGroup>;
            })}
            {navigationGroups.map(group => {
              const items = visibleItems.filter(item => group.items.includes(item.href));
              if (!items.length) return null;
              const isOpen = openGroup === group.label;
              return <Collapsible key={group.label} open={isOpen} onOpenChange={open => setOpenGroup(open ? group.label : '')}>
                <SidebarGroup className="p-0">
                  <CollapsibleTrigger className="flex h-11 w-full items-center justify-between rounded-xl px-3 text-xs font-bold uppercase tracking-wider text-white/60 hover:bg-white/10 hover:text-white">
                    {group.label}<ChevronDown className={`size-4 transition-transform ${isOpen ? '' : '-rotate-90'}`} />
                  </CollapsibleTrigger>
                  <CollapsibleContent>
              <SidebarMenu className="gap-1.5 pt-1">
                {items.map((item) => {
                  const Icon = item.icon;
                  const isActive = location.pathname === item.href;

                  return (
                    <SidebarMenuItem key={item.href}>
                      <SidebarMenuButton
                        asChild
                        isActive={isActive}
                        tooltip={item.label}
                        className="h-11 rounded-2xl px-3 text-sm font-medium text-white/70 transition-colors hover:bg-white/10 hover:text-white data-[active=true]:bg-[#e5bf77] data-[active=true]:font-semibold data-[active=true]:text-[#102c39] data-[active=true]:hover:bg-[#e5bf77] data-[active=true]:hover:text-[#102c39]"
                      >
                        <Link to={item.href}>
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-white/10 group-data-[active=true]:bg-[#102c39]/10"><Icon className="size-[18px]" aria-hidden="true" /></span>
                          <span>{item.label}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
                  </CollapsibleContent>
                </SidebarGroup>
              </Collapsible>;
            })}
          </>
        )}
      </SidebarContent>

      <SidebarFooter className="border-t border-white/10 p-3">
        <div className="flex items-center gap-3 rounded-2xl bg-white/10 p-2.5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#e5bf77] text-xs font-semibold text-[#102c39]">
            {getInitials(profile?.full_name, profile?.email)}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-white">
              {profile?.full_name || profile?.email || 'Administrator'}
            </p>
            <p className="truncate text-xs text-white/60">{formatRole(profile?.role)}</p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => void signOut()}
            className="size-9 shrink-0 text-white/60 hover:bg-white/10 hover:text-white"
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </SidebarFooter>
    </SidebarBase>
  );
}
