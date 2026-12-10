import { useSyncExternalStore } from 'react';
import { useAuth } from '@/hooks/useAuth';

function subscribe(onChange: () => void) {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

export function useManagerPageSize(defaultSize: number, reservedHeight: number, rowHeight: number, mobileRowHeight = rowHeight * 1.5) {
  const { profile } = useAuth();
  const isManager = profile?.role === 'manager';
  const capacity = useSyncExternalStore(
    subscribe,
    () => {
      const narrow = window.innerWidth < 768;
      const availableHeight = window.innerHeight - reservedHeight - (narrow ? 130 : 0);
      return Math.max(1, Math.min(defaultSize, Math.floor(availableHeight / (narrow ? mobileRowHeight : rowHeight))));
    },
    () => defaultSize,
  );

  return { isManager, pageSize: isManager ? capacity : defaultSize };
}
