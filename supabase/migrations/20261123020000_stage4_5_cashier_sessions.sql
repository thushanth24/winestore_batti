-- Stages 4 and 5: reusable terminals and concurrency-safe cashier drawers.
CREATE TABLE public.pos_terminals (
  id uuid PRIMARY KEY,
  label text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_user_id uuid REFERENCES public.profiles(id),
  user_agent text
);

CREATE TABLE public.cashier_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cashier_id uuid NOT NULL REFERENCES public.profiles(id),
  terminal_id uuid NOT NULL REFERENCES public.pos_terminals(id),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'closed', 'pending_reconciliation')),
  opening_cash numeric(12,2) NOT NULL CHECK (opening_cash >= 0),
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  expected_cash numeric(12,2),
  actual_cash numeric(12,2),
  cash_difference numeric(12,2),
  closed_by uuid REFERENCES public.profiles(id),
  reconciled_by uuid REFERENCES public.profiles(id),
  reconciliation_note text,
  CHECK ((status = 'active' AND closed_at IS NULL) OR status <> 'active')
);
CREATE UNIQUE INDEX cashier_sessions_one_active_per_cashier
  ON public.cashier_sessions(cashier_id) WHERE status = 'active';
CREATE INDEX cashier_sessions_terminal_opened_idx ON public.cashier_sessions(terminal_id, opened_at DESC);

CREATE TABLE public.cash_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.cashier_sessions(id),
  cashier_id uuid NOT NULL REFERENCES public.profiles(id),
  terminal_id uuid NOT NULL REFERENCES public.pos_terminals(id),
  movement_type text NOT NULL CHECK (movement_type IN ('cash_in', 'cash_out')),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cash_movements_session_idx ON public.cash_movements(session_id, recorded_at);

ALTER TABLE public.sale_transactions ADD COLUMN terminal_id uuid REFERENCES public.pos_terminals(id);
ALTER TABLE public.sale_transactions ADD COLUMN cashier_session_id uuid REFERENCES public.cashier_sessions(id);
CREATE INDEX sale_transactions_session_idx ON public.sale_transactions(cashier_session_id, created_at);

ALTER TABLE public.pos_terminals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cashier_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_movements ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users view relevant terminals" ON public.pos_terminals FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active
    AND p.role IN ('manager','admin','super_admin')));
CREATE POLICY "Cashiers and management view sessions" ON public.cashier_sessions FOR SELECT TO authenticated
  USING (cashier_id = auth.uid() OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid()
    AND p.is_active AND p.role IN ('manager','admin','super_admin')));
CREATE POLICY "Cashiers and management view movements" ON public.cash_movements FOR SELECT TO authenticated
  USING (cashier_id = auth.uid() OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid()
    AND p.is_active AND p.role IN ('manager','admin','super_admin')));
REVOKE INSERT, UPDATE, DELETE ON public.pos_terminals, public.cashier_sessions, public.cash_movements FROM authenticated;
GRANT SELECT ON public.pos_terminals, public.cashier_sessions, public.cash_movements TO authenticated;

CREATE OR REPLACE FUNCTION public.register_pos_terminal(p_terminal_id uuid, p_user_agent text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active) THEN
    RAISE EXCEPTION 'Active account required' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.pos_terminals(id, last_user_id, user_agent)
  VALUES (p_terminal_id, auth.uid(), left(p_user_agent, 500))
  ON CONFLICT (id) DO UPDATE SET last_seen_at = now(), last_user_id = auth.uid(),
    user_agent = coalesce(excluded.user_agent, pos_terminals.user_agent);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_active_cashier_session(p_terminal_id uuid)
RETURNS SETOF public.cashier_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role = 'staff') THEN
    RAISE EXCEPTION 'Active Cashier account required' USING ERRCODE = '42501';
  END IF;
  PERFORM public.register_pos_terminal(p_terminal_id, NULL);
  RETURN QUERY SELECT * FROM public.cashier_sessions
    WHERE cashier_id = auth.uid() AND status = 'active' ORDER BY opened_at DESC LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.open_cashier_session(p_terminal_id uuid, p_opening_cash numeric)
RETURNS public.cashier_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_result public.cashier_sessions;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role = 'staff') THEN
    RAISE EXCEPTION 'Active Cashier account required' USING ERRCODE = '42501';
  END IF;
  IF p_opening_cash IS NULL OR p_opening_cash < 0 THEN RAISE EXCEPTION 'Opening cash must be zero or greater'; END IF;
  PERFORM public.register_pos_terminal(p_terminal_id, NULL);
  PERFORM pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 0));
  IF EXISTS (SELECT 1 FROM public.cashier_sessions WHERE cashier_id = auth.uid() AND status = 'active') THEN
    RAISE EXCEPTION 'Cashier already has an active session';
  END IF;
  INSERT INTO public.cashier_sessions(cashier_id, terminal_id, opening_cash)
  VALUES (auth.uid(), p_terminal_id, p_opening_cash) RETURNING * INTO v_result;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_cash_movement(
  p_session_id uuid, p_terminal_id uuid, p_type text, p_amount numeric, p_reason text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  IF p_type NOT IN ('cash_in','cash_out') OR p_amount IS NULL OR p_amount <= 0 OR nullif(btrim(p_reason),'') IS NULL THEN
    RAISE EXCEPTION 'Valid type, amount and reason are required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cashier_sessions s JOIN public.profiles p ON p.id = s.cashier_id
    WHERE s.id = p_session_id AND s.cashier_id = auth.uid() AND s.terminal_id = p_terminal_id
      AND s.status = 'active' AND p.is_active) THEN
    RAISE EXCEPTION 'Active Cashier session required' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.cash_movements(session_id,cashier_id,terminal_id,movement_type,amount,reason)
  VALUES (p_session_id,auth.uid(),p_terminal_id,p_type,p_amount,btrim(p_reason)) RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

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
    + coalesce((SELECT sum(l.amount) FROM public.credit_ledger_entries l
      WHERE l.recorded_by=s.cashier_id AND l.payment_method='cash'
        AND l.created_at >= s.opened_at AND l.created_at <= coalesce(s.closed_at,now())),0), 2)
  INTO v_value FROM public.cashier_sessions s WHERE s.id=p_session_id;
  RETURN v_value;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_cashier_session(p_session_id uuid, p_terminal_id uuid, p_actual_cash numeric)
RETURNS public.cashier_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_expected numeric; v_result public.cashier_sessions;
BEGIN
  IF p_actual_cash IS NULL OR p_actual_cash < 0 THEN RAISE EXCEPTION 'Actual cash must be zero or greater'; END IF;
  PERFORM 1 FROM public.cashier_sessions s JOIN public.profiles p ON p.id=s.cashier_id
    WHERE s.id=p_session_id AND s.cashier_id=auth.uid() AND s.terminal_id=p_terminal_id
      AND s.status='active' AND p.is_active FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active Cashier session required' USING ERRCODE='42501'; END IF;
  v_expected := public.cashier_session_expected_cash(p_session_id);
  UPDATE public.cashier_sessions SET status='closed', closed_at=now(), expected_cash=v_expected,
    actual_cash=p_actual_cash, cash_difference=p_actual_cash-v_expected, closed_by=auth.uid()
  WHERE id=p_session_id RETURNING * INTO v_result;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.register_pos_terminal(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_active_cashier_session(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.open_cashier_session(uuid,numeric) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_cash_movement(uuid,uuid,text,numeric,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cashier_session_expected_cash(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.close_cashier_session(uuid,uuid,numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_pos_terminal(uuid,text), public.get_active_cashier_session(uuid),
  public.open_cashier_session(uuid,numeric), public.record_cash_movement(uuid,uuid,text,numeric,text),
  public.cashier_session_expected_cash(uuid), public.close_cashier_session(uuid,uuid,numeric) TO authenticated;

