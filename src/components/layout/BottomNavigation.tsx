import { useLocation, useNavigate } from 'react-router-dom';
import { PanelsTopLeft, ShoppingBasket, Ellipsis } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';

const navigationItems = [
  {
    id: 'dashboard',
    label: 'Store Pulse',
    icon: PanelsTopLeft,
    path: '/dashboard',
  },
  {
    id: 'purchases',
    label: 'Purchases',
    icon: ShoppingBasket,
    path: '/dashboard/purchases',
  },
  {
    id: 'more',
    label: 'More',
    icon: Ellipsis,
    path: '/dashboard/more',
  },
];

interface BottomNavigationProps {
  onMoreClick: () => void;
}

export function BottomNavigation({ onMoreClick }: BottomNavigationProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { profile } = useAuth();
  const items = profile?.role === 'manager' ? [
    { id: 'inventory', label: 'Shelf Stock', icon: PanelsTopLeft, path: '/dashboard/stock-overview' },
    { id: 'stock', label: 'Stock Counts', icon: ShoppingBasket, path: '/dashboard/stock-update' },
    { id: 'more', label: 'More', icon: Ellipsis, path: '/dashboard/more' },
  ] : navigationItems;

  const handleItemClick = (item: typeof navigationItems[0]) => {
    if (item.id === 'more') {
      onMoreClick();
    } else {
      navigate(item.path);
    }
  };

  return (
    <nav className="fixed left-0 right-0 z-50 border-t border-[#e8e1d3] bg-[#fbf8f1] pt-1 shadow-sm" style={{ 
      bottom: 'calc(env(safe-area-inset-bottom) + 0px)'
    }}>
      <div className="flex items-center justify-around h-20 px-2">
        {items.map((item) => {
          const isActive = item.id === 'more' ? false : location.pathname === item.path;
          const Icon = item.icon;

          return (
            <button
              key={item.id}
              onClick={() => handleItemClick(item)}
              className={cn(
                "flex items-center justify-center flex-1 py-3 px-2 transition-all duration-200",
                "active:scale-95 rounded-xl mx-1"
              )}
            >
              <div className={cn(
                "flex flex-col items-center justify-center py-2 px-1 rounded-xl transition-all duration-200 min-w-[60px]"
              )}>
                <div className={cn(
                  "p-1.5 rounded-lg transition-all duration-200"
                )}>
                  <Icon 
                    className={cn(
                      "h-5 w-5 mx-auto transition-all duration-200",
                      isActive ? "text-[#176a63]" : "text-[#71818a]",
                      isActive && "scale-110"
                    )} 
                  />
                </div>
                <span className={cn(
                  "mt-1 text-xs font-semibold text-[#264458] transition-all duration-200"
                )}>
                  {item.label}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
