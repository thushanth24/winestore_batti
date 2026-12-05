CREATE UNIQUE INDEX cashier_sessions_one_active_per_cashier_terminal
  ON public.cashier_sessions(cashier_id, terminal_id) WHERE status = 'active';
DROP INDEX public.cashier_sessions_one_active_per_cashier;

CREATE OR REPLACE FUNCTION public.get_active_cashier_session(p_terminal_id uuid)
RETURNS SETOF public.cashier_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role = 'staff') THEN
    RAISE EXCEPTION 'Active Cashier account required' USING ERRCODE = '42501';
  END IF;
  PERFORM public.register_pos_terminal(p_terminal_id, NULL);
  RETURN QUERY SELECT * FROM public.cashier_sessions
    WHERE cashier_id = auth.uid() AND terminal_id = p_terminal_id AND status = 'active';
END;
$$;

CREATE OR REPLACE FUNCTION public.open_cashier_session(p_terminal_id uuid, p_opening_cash numeric)
RETURNS public.cashier_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_result public.cashier_sessions;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role = 'staff') THEN
    RAISE EXCEPTION 'Active Cashier account required' USING ERRCODE = '42501';
  END IF;
  IF p_opening_cash IS NULL OR p_opening_cash < 0 THEN
    RAISE EXCEPTION 'Opening cash must be zero or greater';
  END IF;
  PERFORM public.register_pos_terminal(p_terminal_id, NULL);
  INSERT INTO public.cashier_sessions(cashier_id, terminal_id, opening_cash)
  VALUES (auth.uid(), p_terminal_id, p_opening_cash)
  ON CONFLICT (cashier_id, terminal_id) WHERE status = 'active' DO NOTHING
  RETURNING * INTO v_result;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cashier already has an open drawer on this terminal' USING ERRCODE = '23505';
  END IF;
  RETURN v_result;
END;
$$;

ALTER TABLE public.credit_ledger_entries
  ADD COLUMN IF NOT EXISTS cashier_session_id uuid REFERENCES public.cashier_sessions(id);

CREATE OR REPLACE FUNCTION public.cashier_session_expected_cash(p_session_id uuid)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
    + coalesce((SELECT sum(CASE c.movement_type WHEN 'cash_in' THEN c.amount ELSE -c.amount END)
      FROM public.cash_movements c WHERE c.session_id=s.id),0)
    + coalesce((SELECT sum(CASE
        WHEN l.payment_breakdown IS NOT NULL THEN coalesce((SELECT sum((part->>'amount')::numeric)
          FROM jsonb_array_elements(l.payment_breakdown) part WHERE part->>'method'='cash'),0)
        WHEN l.payment_method='cash' THEN l.amount ELSE 0 END)
      FROM public.credit_ledger_entries l WHERE l.entry_type='payment'
        AND (l.cashier_session_id=s.id OR (l.cashier_session_id IS NULL AND l.recorded_by=s.cashier_id
          AND l.created_at>=s.opened_at AND l.created_at<=coalesce(s.closed_at,now())
          -- A legacy payment can be assigned only if exactly one drawer was open.
          AND NOT EXISTS (SELECT 1 FROM public.cashier_sessions other
            WHERE other.cashier_id=s.cashier_id AND other.id<>s.id
              AND l.created_at>=other.opened_at AND l.created_at<=coalesce(other.closed_at,now()))))),0),2)
  INTO v_value FROM public.cashier_sessions s WHERE s.id=p_session_id;
  RETURN v_value;
END;
$$;

NOTIFY pgrst, 'reload schema';
