import { useEffect, useRef } from 'react';

import { useAuth } from '@/hooks/useAuth';
import { countPOSOperations, POS_QUEUE_CHANGED_EVENT } from '@/lib/offlinePos';
import {
  addDiagnosticBreadcrumb,
  recordDiagnosticError,
  sendDeviceHeartbeat,
} from '@/lib/deviceMonitoring';

const HEARTBEAT_INTERVAL_MS = 10 * 60_000;

export function DeviceMonitoringProvider({ children }: { children: React.ReactNode }) {
  const { profile } = useAuth();
  const profileRef = useRef(profile);
  profileRef.current = profile;

  useEffect(() => {
    if (!profile || !['staff', 'manager'].includes(profile.role)) return;
    let disposed = false;

    const heartbeat = async (force = false) => {
      if (disposed || !profileRef.current || !navigator.onLine) return;
      try {
        const queueCount = await countPOSOperations().catch(() => 0);
        await sendDeviceHeartbeat(queueCount, { force });
      } catch {
        // Monitoring is intentionally best-effort and never surfaces in checkout.
      }
    };

    const report = (error: unknown, source: string) => {
      void countPOSOperations()
        .catch(() => 0)
        .then((queueCount) => recordDiagnosticError(error, { source, queueCount }))
        .catch(() => undefined);
    };
    const onWindowError = (event: ErrorEvent) => report(event.error || event.message, 'window-error');
    const onRejection = (event: PromiseRejectionEvent) => report(event.reason, 'unhandled-promise');
    const onQueueChanged = () => void heartbeat();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void heartbeat();
    };
    const onOnline = () => {
      addDiagnosticBreadcrumb('network', 'Connection restored');
      void heartbeat(true);
    };
    const onOffline = () => addDiagnosticBreadcrumb('network', 'Connection lost');

    addDiagnosticBreadcrumb('session', `${profile.role} session active`);
    void heartbeat(true);
    const timer = window.setInterval(() => void heartbeat(), HEARTBEAT_INTERVAL_MS);
    window.addEventListener('error', onWindowError);
    window.addEventListener('unhandledrejection', onRejection);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener(POS_QUEUE_CHANGED_EVENT, onQueueChanged);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('unhandledrejection', onRejection);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener(POS_QUEUE_CHANGED_EVENT, onQueueChanged);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [profile?.id, profile?.role]);

  return <>{children}</>;
}
