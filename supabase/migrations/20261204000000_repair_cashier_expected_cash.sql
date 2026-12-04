-- Apply the corrected drawer total when installing sessions independently of PIN migrations.
CREATE OR REPLACE FUNCTION public.cashier_session_expected_cash(p_session_id uuid)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_value numeric;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.cashier_sessions s JOIN public.profiles p ON p.id=auth.uid()
    WHERE s.id=p_session_id AND p.is_active AND (s.cashier_id=auth.uid() OR p.role IN ('manager','admin','super_admin'))) THEN
    RAISE EXCEPTION 'Not authorized to view drawer expectation' USING ERRCODE='42501';
  END IF;
  SELECT round(s.opening_cash
    + coalesce((SELECT sum(p.amount) FROM public.sale_transaction_payments p
      JOIN public.sale_transactions t ON t.id=p.transaction_id
      WHERE t.cashier_session_id=s.id AND t.status='completed' AND p.method='cash'),0)
    + coalesce((SELECT sum(c.amount) FILTER (WHERE c.movement_type='cash_in')
      FROM public.cash_movements c WHERE c.session_id=s.id),0)
    - coalesce((SELECT sum(c.amount) FILTER (WHERE c.movement_type='cash_out')
      FROM public.cash_movements c WHERE c.session_id=s.id),0)
    + coalesce((SELECT sum(CASE
        WHEN l.payment_breakdown IS NOT NULL THEN coalesce((SELECT sum((part->>'amount')::numeric)
          FROM jsonb_array_elements(l.payment_breakdown) part WHERE part->>'method'='cash'),0)
        WHEN l.payment_method='cash' THEN l.amount ELSE 0 END)
      FROM public.credit_ledger_entries l
      WHERE l.entry_type='payment' AND l.recorded_by=s.cashier_id
        AND l.created_at>=s.opened_at AND l.created_at<=coalesce(s.closed_at,now())),0),2)
  INTO v_value FROM public.cashier_sessions s WHERE s.id=p_session_id;
  RETURN v_value;
END;
$$;

