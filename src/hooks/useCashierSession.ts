import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { getDeviceId } from '@/lib/deviceMonitoring';
import { drawerDate } from '@/lib/cashierDrawerDate';

export interface CashierSession {
  id: string;
  cashier_id: string;
  terminal_id: string;
  status: 'active' | 'closed' | 'pending_reconciliation';
  opening_cash: number;
  opened_at: string;
  business_date: string;
  daily_drawer_date?: string | null;
  expected_cash: number | null;
  actual_cash: number | null;
  cash_difference: number | null;
}

const cacheKey = (userId: string) => `winestore-pos:cashier-session:${userId}`;
type DrawerDayStatus = 'ready' | 'drawer_open' | 'day_finished';

export function drawerNeedsClosing(session: CashierSession, today = drawerDate()) {
  return (session.daily_drawer_date ?? drawerDate(new Date(session.opened_at))) !== today;
}

export function getCachedCashierSession(userId: string): CashierSession | null {
  try {
    const value = JSON.parse(localStorage.getItem(cacheKey(userId)) || 'null') as CashierSession | null;
    return value?.status === 'active' && value.cashier_id === userId && value.terminal_id === getDeviceId()
      ? value
      : null;
  } catch { return null; }
}

export function useCashierSession(userId?: string, dailyDrawer = false) {
  const terminalId = getDeviceId();
  const [session, setSession] = useState<CashierSession | null>(() => userId ? getCachedCashierSession(userId) : null);
  const [loading, setLoading] = useState(Boolean(userId));
  const [error, setError] = useState<string | null>(null);
  const [dayStatus, setDayStatus] = useState<DrawerDayStatus | null>(null);
  const [assignedOpeningCash, setAssignedOpeningCash] = useState<number | null>(null);
  const [today, setToday] = useState(() => drawerDate());
  const lookup = useRef(0);

  const save = useCallback((next: CashierSession | null) => {
    setSession(next);
    if (!userId) return;
    if (next?.status === 'active') localStorage.setItem(cacheKey(userId), JSON.stringify(next));
    else localStorage.removeItem(cacheKey(userId));
  }, [userId]);

  const refresh = useCallback(async (showLoading = true) => {
    if (!userId) { setLoading(false); return; }
    if (!navigator.onLine) { setLoading(false); return; }
    const request = ++lookup.current;
    if (showLoading) setLoading(true);
    setError(null);
    const { data, error: requestError } = await supabase.rpc('get_active_cashier_session', { p_terminal_id: terminalId });
    if (request !== lookup.current) return;
    if (requestError) {
      setError(requestError.message);
    } else {
      const active = (Array.isArray(data) ? data[0] : data) as CashierSession | null | undefined;
      save(active ?? null);
      if (!active && dailyDrawer) {
        const { data: status, error: statusError } = await supabase.rpc<DrawerDayStatus>('get_cashier_drawer_day_status');
        if (request !== lookup.current) return;
        if (!statusError && status === 'ready') {
          const { data: assigned, error: assignmentError } = await supabase.rpc('get_assigned_opening_cash');
          if (request !== lookup.current) return;
          setAssignedOpeningCash(assigned === null ? null : Number(assigned));
          setDayStatus(assignmentError ? null : status);
          if (assignmentError) setError(assignmentError.message);
        } else {
          setAssignedOpeningCash(null);
          setDayStatus(status);
          if (statusError) setError(statusError.message);
        }
      } else {
        setDayStatus(null);
      }
    }
    setLoading(false);
  }, [dailyDrawer, save, terminalId, userId]);

  useEffect(() => {
    const updateDate = () => setToday(drawerDate());
    const timer = window.setInterval(updateDate, 30_000);
    document.addEventListener('visibilitychange', updateDate);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', updateDate);
    };
  }, []);

  useEffect(() => {
    void refresh(false);
    const reconnect = () => { void refresh(false); };
    window.addEventListener('online', reconnect);
    return () => {
      lookup.current++;
      window.removeEventListener('online', reconnect);
    };
  }, [refresh, today]);

  const open = async (openingCash: number) => {
    const { data, error: requestError } = await supabase.rpc('open_cashier_session', {
      p_terminal_id: terminalId, p_opening_cash: openingCash,
    });
    if (requestError) {
      if (dailyDrawer) await refresh(false);
      throw requestError;
    }
    lookup.current++;
    save(data as unknown as CashierSession);
    return data as unknown as CashierSession;
  };
  const moveCash = async (type: 'cash_in' | 'cash_out', amount: number, reason: string) => {
    if (!session) throw new Error('No active Cashier session');
    const { error: requestError } = await supabase.rpc('record_cash_movement', {
      p_session_id: session.id, p_terminal_id: terminalId, p_type: type, p_amount: amount, p_reason: reason,
    });
    if (requestError) throw requestError;
  };
  const expectedCash = async () => {
    if (!session) return 0;
    const { data, error: requestError } = await supabase.rpc('cashier_session_expected_cash', { p_session_id: session.id });
    if (requestError) throw requestError;
    return Number(data || 0);
  };
  const close = async (counts: Record<string, number>) => {
    if (!session) throw new Error('No active Cashier session');
    const { data, error: requestError } = await supabase.rpc('close_cashier_session_with_count', {
      p_session_id: session.id, p_terminal_id: terminalId, p_counts: counts,
    });
    if (requestError) throw requestError;
    lookup.current++;
    setDayStatus(dailyDrawer && session && !drawerNeedsClosing(session) ? 'day_finished' : null);
    save(null);
    if (dailyDrawer) await refresh(false);
    return data as unknown as CashierSession;
  };
  const collectCredit = async (customerId: string, amount: number, method: 'cash' | 'seylan' | 'dfcc', note: string, requestId: string) => {
    if (!session) throw new Error('No active Cashier session');
    const { error: requestError } = await supabase.rpc('cashier_record_credit_payment', {
      p_session_id: session.id, p_terminal_id: terminalId, p_customer_id: customerId,
      p_payments: [{ method, amount }], p_note: note || null, p_request_id: requestId,
    });
    if (requestError) throw requestError;
  };
  return {
    session, terminalId, loading, error, dayStatus, assignedOpeningCash, refresh, open, moveCash, expectedCash, close, collectCredit,
    needsClosing: dailyDrawer && Boolean(session && drawerNeedsClosing(session, today)),
  };
}

