import { useSyncExternalStore } from 'react';
import { useAuth } from '@/hooks/useAuth';

function subscribe(onChange: () => void) {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

export function useDashboardPageSize(defaultSize: number, reservedHeight: number, rowHeight: number, mobileRowHeight = rowHeight * 1.5) {
  const { profile } = useAuth();
  const compact = profile?.role === 'manager' || profile?.role === 'admin' || profile?.role === 'super_admin';
  const capacity = useSyncExternalStore(
    subscribe,
    () => {
      const narrow = window.innerWidth < 768;
      const availableHeight = window.innerHeight - reservedHeight - (narrow ? 130 : 0);
      return Math.max(1, Math.min(defaultSize, Math.floor(availableHeight / (narrow ? mobileRowHeight : rowHeight))));
    },
    () => defaultSize,
  );

  return { compact, pageSize: compact ? capacity : defaultSize };
}
