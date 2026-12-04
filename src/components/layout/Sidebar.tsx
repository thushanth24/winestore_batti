import type { LucideIcon } from 'lucide-react';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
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
} from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';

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

const navigationItems: NavigationItem[] = [
  { icon: PanelsTopLeft, label: 'Store Pulse', href: '/dashboard' },
  { icon: Wine, label: 'Catalog', href: '/dashboard/products', roles: ['manager', 'admin', 'super_admin'] },
  { icon: Tags, label: 'Categories', href: '/dashboard/categories', roles: ['manager', 'admin', 'super_admin'] },
  { icon: ShoppingCart, label: 'Add Purchase', href: '/dashboard/purchases' },
  { icon: ClipboardCheck, label: 'Stock Update', href: '/dashboard/stock-update', roles: ['manager', 'admin', 'super_admin'] },
  { icon: Boxes, label: 'Shelf Stock', href: '/dashboard/stock-overview', roles: ['manager', 'admin', 'super_admin'] },
  { icon: Recycle, label: 'Bottles', href: '/dashboard/bottles' },
  { icon: AlertTriangle, label: 'Report Damage', href: '/dashboard/damages' },
  { icon: BarChart3, label: 'Store Reports', href: '/dashboard/reports' },
  { icon: Wallet, label: 'Other Income', href: '/dashboard/other-income' },
  { icon: Receipt, label: 'Other Expenses', href: '/dashboard/other-expenses' },
  { icon: AlertTriangle, label: 'Damage Reports', href: '/dashboard/damage-reports' },
  { icon: FileSpreadsheet, label: 'Price Import', href: '/dashboard/price-import' },
  { icon: Activity, label: 'Device Health', href: '/dashboard/device-health' },
  { icon: Wallet, label: 'Cashier Sessions', href: '/dashboard/cashier-sessions', roles: ['manager','admin','super_admin'] },
  { icon: Receipt, label: 'Corrections', href: '/dashboard/transaction-corrections', roles: ['manager','admin','super_admin'] },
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

export function Sidebar() {
  const location = useLocation();
  const { profile, signOut } = useAuth();
  const role = profile?.role as AdminRole | undefined;

  const visibleItems = navigationItems.filter(
    (item) => role === 'manager'
      ? item.roles?.includes('manager') ?? false
      : !item.roles || (role ? item.roles.includes(role) : false),
  );

  return (
    <SidebarBase className="border-r border-[#1e4a58] bg-[#102c39] shadow-none [&_[data-sidebar=sidebar]]:bg-[#102c39]">
      <SidebarHeader className="border-b border-white/10 px-5 py-6">
        <div className="flex items-center gap-3">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-[#e5bf77] text-[#102c39] shadow-lg shadow-black/10">
            <Store className="size-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className="font-display truncate text-xl font-semibold tracking-tight text-white">
              WineStore
            </p>
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#e5bf77]">Store operations</p>
          </div>
        </div>
      </SidebarHeader>

      <SidebarContent className="gap-1 px-3 py-5">
        <SidebarGroup className="p-0">
          <SidebarMenu className="gap-1.5">
            {visibleItems.map((item) => {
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
        </SidebarGroup>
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
