import { useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { useIsMobile } from '@/hooks/use-mobile';
import { BottomNavigation } from './BottomNavigation';
import { MoreOptionsSheet } from './MoreOptionsSheet';
import { Store } from 'lucide-react';
import { Sidebar } from '@/components/layout/Sidebar';
import { Header } from '@/components/layout/Header';
import { DashboardConfirmation } from '@/components/layout/DashboardConfirmation';
import { SidebarProvider } from '@/components/ui/sidebar';
import { useLocation } from 'react-router-dom';

interface DashboardLayoutProps {
  children: React.ReactNode;
}

export function DashboardLayout({ children }: DashboardLayoutProps) {
  const { profile } = useAuth();
  const location = useLocation();
  const isMobile = useIsMobile();
  const [isMoreSheetOpen, setIsMoreSheetOpen] = useState(false);
  const mobileSidebar = isMobile && location.pathname === '/dashboard/stock-update';
  const showBottomNavigation = isMobile && !mobileSidebar;

  if (!profile) return <div>Loading...</div>;

  return (
    <SidebarProvider className="h-dvh min-h-0 w-full overflow-hidden">
      {!showBottomNavigation && <Sidebar mobile={mobileSidebar} />}
      <div className="flex min-w-0 flex-1 flex-col">
        {showBottomNavigation ? (
          <header
            className="z-50 flex shrink-0 items-center justify-center border-b border-white/10 bg-[#102c39] p-4 text-white shadow-sm"
            style={{ paddingTop: 'calc(0.5rem + env(safe-area-inset-top))', minHeight: '3.5rem' }}
          >
            <div className="flex items-center gap-2">
              <div className="rounded-xl bg-[#e5bf77] p-2 text-[#102c39] shadow-lg">
                <Store className="h-4 w-4" />
              </div>
              <h1 className="font-display text-xl font-semibold">WineStore</h1>
            </div>
          </header>
        ) : (
          <Header showSidebarTrigger={mobileSidebar || profile.role !== 'manager'} />
        )}
        <main className={`min-h-0 w-full flex-1 overflow-auto p-3 ${showBottomNavigation ? 'pb-24' : ''}`}>
          <DashboardConfirmation key={location.pathname}>{children}</DashboardConfirmation>
        </main>
        {showBottomNavigation && (
          <>
            <BottomNavigation onMoreClick={() => setIsMoreSheetOpen(true)} />
            <MoreOptionsSheet isOpen={isMoreSheetOpen} onClose={() => setIsMoreSheetOpen(false)} />
          </>
        )}
      </div>
    </SidebarProvider>
  );
}
