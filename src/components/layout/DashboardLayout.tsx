import { useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { BottomNavigation } from './BottomNavigation';
import { MoreOptionsSheet } from './MoreOptionsSheet';
import { Store } from 'lucide-react';
import { Sidebar } from '@/components/layout/Sidebar';
import { Header } from '@/components/layout/Header';
import { SidebarProvider } from '@/components/ui/sidebar';
import { useLocation } from 'react-router-dom';

interface DashboardLayoutProps {
  children: React.ReactNode;
}

export function DashboardLayout({ children }: DashboardLayoutProps) {
  const { profile } = useAuth();
  const location = useLocation();
  const [isMoreSheetOpen, setIsMoreSheetOpen] = useState(false);
  const useMobileSidebar = location.pathname === '/dashboard/stock-update';

  if (!profile) {
    return <div>Loading...</div>;
  }

  return (
    <div
      className="min-h-screen w-full md:h-dvh md:min-h-0 md:overflow-hidden"
      style={{ backgroundColor: 'hsl(var(--background))' }}
    >
      {useMobileSidebar ? (
        <div className="md:hidden h-screen w-full">
          <SidebarProvider>
            <div className="flex h-screen w-full">
              <Sidebar mobile />
              <div className="flex min-w-0 flex-1 flex-col">
                <Header showSidebarTrigger />
                <main className="flex-1 overflow-auto p-3 w-full">
                  {children}
                </main>
              </div>
            </div>
          </SidebarProvider>
        </div>
      ) : (
        /* Mobile layout */
        <div className="flex flex-col md:hidden h-screen w-full">
          {/* Mobile Header */}
          <header
            className="flex items-center justify-center border-b border-white/10 bg-[#102c39] p-4 text-white shadow-sm z-50"
            style={{
              paddingTop: `calc(0.5rem + env(safe-area-inset-top))`,
              minHeight: `3.5rem`,
            }}
          >
            <div className="flex items-center gap-2">
              <div className="rounded-xl bg-[#e5bf77] p-2 text-[#102c39] shadow-sm">
                <Store className="h-4 w-4" />
              </div>
              <h1 className="font-display text-xl font-semibold text-white">
                WineStore
              </h1>
            </div>
          </header>

          {/* Main Content (mobile) */}
          <main className={`flex-1 overflow-auto p-4 w-full ${profile.role === 'manager' ? 'pb-24' : ''}`}>
            {children}
          </main>

          {/* Bottom Navigation (mobile only) */}
          <BottomNavigation onMoreClick={() => setIsMoreSheetOpen(true)} />

          {/* More Options Bottom Sheet */}
          <MoreOptionsSheet
            isOpen={isMoreSheetOpen}
            onClose={() => setIsMoreSheetOpen(false)}
          />
        </div>
      )}

      {/* Desktop / Tablet layout */}
      <div className="hidden h-full w-full md:block">
        <SidebarProvider className="h-full min-h-0">
          <div className="flex h-full min-h-0 w-full">
            <Sidebar />
            <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
              <Header showSidebarTrigger={profile.role !== 'manager'} />
              <main className={`min-h-0 w-full flex-1 overflow-auto ${profile.role === 'manager' ? 'p-3' : 'p-6'}`}>
                <div className="w-full">
                  {children}
                </div>
              </main>
            </div>
          </div>
        </SidebarProvider>
      </div>
    </div>
  );
}
