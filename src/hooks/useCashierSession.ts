import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { getDeviceId } from '@/lib/deviceMonitoring';

export interface CashierSession {
  id: string;
  cashier_id: string;
  terminal_id: string;
  status: 'active' | 'closed' | 'pending_reconciliation';
  opening_cash: number;
  opened_at: string;
  business_date: string;
  expected_cash: number | null;
  actual_cash: number | null;
  cash_difference: number | null;
}

const cacheKey = (userId: string) => `winestore-pos:cashier-session:${userId}`;

export function getCachedCashierSession(userId: string): CashierSession | null {
  try {
    const value = JSON.parse(localStorage.getItem(cacheKey(userId)) || 'null') as CashierSession | null;
    return value?.status === 'active' && value.cashier_id === userId && value.terminal_id === getDeviceId()
      ? value
      : null;
  } catch { return null; }
}

export function useCashierSession(userId?: string) {
  const terminalId = getDeviceId();
  const [session, setSession] = useState<CashierSession | null>(() => userId ? getCachedCashierSession(userId) : null);
  const [loading, setLoading] = useState(Boolean(userId));
  const [error, setError] = useState<string | null>(null);

  const save = useCallback((next: CashierSession | null) => {
    setSession(next);
    if (!userId) return;
    if (next?.status === 'active') localStorage.setItem(cacheKey(userId), JSON.stringify(next));
    else localStorage.removeItem(cacheKey(userId));
  }, [userId]);

  const refresh = useCallback(async (showLoading = true) => {
    if (!userId) { setLoading(false); return; }
    if (!navigator.onLine) { setLoading(false); return; }
    if (showLoading) setLoading(true);
    setError(null);
    const { data, error: requestError } = await supabase.rpc('get_active_cashier_session', { p_terminal_id: terminalId });
    if (requestError) setError(requestError.message);
    else save((Array.isArray(data) ? data[0] : data) as CashierSession || null);
    setLoading(false);
  }, [save, terminalId, userId]);

  useEffect(() => {
    void refresh();
    const reconnect = () => { void refresh(false); };
    window.addEventListener('online', reconnect);
    return () => window.removeEventListener('online', reconnect);
  }, [refresh]);

  const open = async (openingCash: number) => {
    const { data, error: requestError } = await supabase.rpc('open_cashier_session', {
      p_terminal_id: terminalId, p_opening_cash: openingCash,
    });
    if (requestError) throw requestError;
    save(data as unknown as CashierSession); return data as unknown as CashierSession;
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
  const close = async (actualCash: number) => {
    if (!session) throw new Error('No active Cashier session');
    const { data, error: requestError } = await supabase.rpc('close_cashier_session', {
      p_session_id: session.id, p_terminal_id: terminalId, p_actual_cash: actualCash,
    });
    if (requestError) throw requestError;
    save(null); return data as unknown as CashierSession;
  };
  const collectCredit = async (customerId: string, amount: number, method: 'cash' | 'seylan' | 'dfcc', note: string, requestId: string) => {
    if (!session) throw new Error('No active Cashier session');
    const { error: requestError } = await supabase.rpc('cashier_record_credit_payment', {
      p_session_id: session.id, p_terminal_id: terminalId, p_customer_id: customerId,
      p_payments: [{ method, amount }], p_note: note || null, p_request_id: requestId,
    });
    if (requestError) throw requestError;
  };
  return { session, terminalId, loading, error, refresh, open, moveCash, expectedCash, close, collectCredit };
}

