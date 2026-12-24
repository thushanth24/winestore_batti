ALTER TABLE public.cashier_sessions ADD COLUMN cashier_counts jsonb;
ALTER TABLE public.day_closing_drawer_counts
  ADD COLUMN confirmed_at timestamptz,
  ADD COLUMN confirmed_by uuid REFERENCES public.profiles(id);

CREATE FUNCTION public.cash_count_total(p_counts jsonb) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_total numeric := 0;
  v_denomination text;
  v_quantity jsonb;
BEGIN
  IF jsonb_typeof(p_counts) IS DISTINCT FROM 'object' OR p_counts = '{}'::jsonb THEN
    RAISE EXCEPTION 'Enter at least one denomination count, or enter zero for an empty drawer';
  END IF;
  FOR v_denomination, v_quantity IN SELECT key, value FROM jsonb_each(p_counts) LOOP
    IF v_denomination NOT IN ('5000','2000','1000','500','100','50','20','10','5','2','1','0.50','0.25','0.10','0.05','0.02','0.01')
      OR jsonb_typeof(v_quantity) <> 'number' OR v_quantity::text !~ '^[0-9]{1,7}$' THEN
      RAISE EXCEPTION 'Denomination counts must be non-negative whole numbers';
    END IF;
    v_total := v_total + v_denomination::numeric * v_quantity::text::numeric;
  END LOOP;
  RETURN v_total;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_cashier_session(p_session_id uuid, p_terminal_id uuid, p_actual_cash numeric)
RETURNS public.cashier_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_session public.cashier_sessions;
  v_expected numeric;
BEGIN
  IF p_actual_cash IS NULL OR p_actual_cash < 0 THEN RAISE EXCEPTION 'Actual cash must be zero or greater'; END IF;
  SELECT s.* INTO v_session FROM public.cashier_sessions s
  JOIN public.profiles p ON p.id = s.cashier_id
  WHERE s.id = p_session_id AND s.cashier_id = auth.uid() AND s.terminal_id = p_terminal_id
    AND s.status = 'active' AND p.is_active
  FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active Cashier session required' USING ERRCODE = '42501'; END IF;
  IF (v_session.cashier_counts IS NOT NULL OR EXISTS (
    SELECT 1 FROM public.profiles WHERE id = v_session.cashier_id AND role = 'staff'
  )) AND (v_session.cashier_counts IS NULL OR public.cash_count_total(v_session.cashier_counts) <> p_actual_cash) THEN
    RAISE EXCEPTION 'Close the drawer with the number of notes and coins counted';
  END IF;

  v_expected := public.cashier_session_expected_cash(p_session_id);
  UPDATE public.cashier_sessions SET status = 'closed', closed_at = now(), expected_cash = v_expected,
    actual_cash = p_actual_cash, cash_difference = p_actual_cash - v_expected, closed_by = auth.uid()
  WHERE id = p_session_id RETURNING * INTO v_session;
  RETURN v_session;
END;
$$;

CREATE FUNCTION public.close_cashier_session_with_count(p_session_id uuid, p_terminal_id uuid, p_counts jsonb)
RETURNS public.cashier_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_total numeric := public.cash_count_total(p_counts);
  v_session public.cashier_sessions;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  SELECT s.* INTO v_session FROM public.cashier_sessions s
  JOIN public.profiles p ON p.id = s.cashier_id
  WHERE s.id = p_session_id AND s.cashier_id = auth.uid() AND s.terminal_id = p_terminal_id AND p.is_active
  FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cashier session not found on this register' USING ERRCODE = '42501'; END IF;

  IF v_session.status = 'closed' AND v_session.cashier_counts = p_counts THEN
    RETURN v_session;
  END IF;
  IF v_session.status <> 'active' THEN RAISE EXCEPTION 'Active Cashier session required' USING ERRCODE = '42501'; END IF;

  UPDATE public.cashier_sessions SET cashier_counts = p_counts WHERE id = p_session_id;
  RETURN public.close_cashier_session(p_session_id, p_terminal_id, v_total);
END;
$$;

-- Use the date assigned to the drawer, even if it was counted after midnight.
CREATE FUNCTION public.cashier_drawer_review_date(p_session public.cashier_sessions) RETURNS date
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(p_session.daily_drawer_date, (to_jsonb(p_session)->>'business_date')::date,
    (coalesce(p_session.closed_at, p_session.opened_at) AT TIME ZONE 'Asia/Colombo')::date)
$$;

CREATE OR REPLACE FUNCTION public.save_day_closing_drawer_count(
  p_date date, p_session_id uuid, p_counts jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_total numeric;
  v_previous jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Only management can record drawer counts' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date OR EXISTS (
    SELECT 1 FROM public.business_day_closures WHERE business_date = p_date
  ) THEN
    RAISE EXCEPTION 'The business date is closed or has not started';
  END IF;
  PERFORM 1 FROM public.cashier_sessions s WHERE s.id = p_session_id AND s.status = 'closed'
    AND s.closed_at IS NOT NULL AND public.cashier_drawer_review_date(s) = p_date
  FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Select a closed drawer for this business date'; END IF;

  v_total := public.cash_count_total(p_counts);
  SELECT counts INTO v_previous FROM public.day_closing_drawer_counts WHERE session_id = p_session_id;
  IF v_previous IS DISTINCT FROM p_counts THEN
    INSERT INTO public.day_closing_drawer_counts (session_id, counts, counted_cash)
    VALUES (p_session_id, p_counts, v_total)
    ON CONFLICT (session_id) DO UPDATE SET counts = excluded.counts, counted_cash = excluded.counted_cash,
      confirmed_at = NULL, confirmed_by = NULL;

    UPDATE public.day_closing_cash SET safe_cash = NULL, next_day_pay_in = NULL, drawer_pay_ins = NULL
    WHERE business_date = p_date;
  END IF;
END;
$$;

CREATE FUNCTION public.confirm_day_closing_drawer(p_date date, p_session_id uuid, p_counts jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.save_day_closing_drawer_count(p_date, p_session_id, p_counts);
  UPDATE public.day_closing_drawer_counts SET confirmed_at = now(), confirmed_by = auth.uid()
  WHERE session_id = p_session_id AND confirmed_at IS NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.day_closing_blocker(p_date date) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN bool_or(s.status <> 'closed' OR s.closed_at IS NULL)
      THEN 'Close or reconcile every drawer for this date.'
    WHEN bool_or(c.confirmed_at IS NULL)
      THEN 'Confirm the cash count for every drawer.'
    WHEN count(*) > 0 AND NOT EXISTS (
      SELECT 1 FROM public.day_closing_cash
      WHERE business_date = p_date AND safe_cash IS NOT NULL AND next_day_pay_in IS NOT NULL
    ) THEN 'Save safe cash and next-day pay-in.'
    WHEN count(*) > 0 AND sum(c.counted_cash) IS DISTINCT FROM (
      SELECT safe_cash + next_day_pay_in FROM public.day_closing_cash WHERE business_date = p_date
    ) THEN 'Safe cash and next-day pay-in must add up to the counted cash.'
  END
  FROM public.cashier_sessions s
  LEFT JOIN public.day_closing_drawer_counts c ON c.session_id = s.id
  WHERE public.cashier_drawer_review_date(s) = p_date;
$$;

CREATE FUNCTION public.require_confirmed_drawers_before_day_close() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_blocker text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  SELECT public.day_closing_blocker(NEW.business_date) INTO v_blocker;
  IF v_blocker IS NOT NULL THEN RAISE EXCEPTION '%', v_blocker; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER require_confirmed_drawers_before_day_close
  BEFORE INSERT ON public.business_day_closures FOR EACH ROW
  EXECUTE FUNCTION public.require_confirmed_drawers_before_day_close();

CREATE FUNCTION public.require_open_day_for_cashier_drawer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF EXISTS (
    SELECT 1 FROM public.business_day_closures WHERE business_date = (now() AT TIME ZONE 'Asia/Colombo')::date
  ) THEN
    RAISE EXCEPTION 'The business day has already been confirmed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_cashier_drawer_business_day
  BEFORE INSERT ON public.cashier_sessions FOR EACH ROW
  EXECUTE FUNCTION public.require_open_day_for_cashier_drawer();

-- Keep the existing sales and expense totals while using the same drawer dates for reports and review.
ALTER FUNCTION public.build_day_closing_report(date) RENAME TO build_day_closing_financial_report;

CREATE FUNCTION public.build_day_closing_report(p_date date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH drawers AS (
    SELECT s.id, s.status, s.opened_at, s.closed_at,
      coalesce(t.label, left(s.terminal_id::text, 8)) AS counter,
      coalesce(p.full_name, left(s.cashier_id::text, 8)) AS cashier,
      s.opening_cash, s.expected_cash, s.actual_cash, s.cashier_counts,
      c.counts, c.counted_cash, c.confirmed_at, manager.full_name AS confirmed_by_name,
      coalesce(c.counted_cash - s.expected_cash, s.cash_difference) AS difference
    FROM public.cashier_sessions s
    LEFT JOIN public.pos_terminals t ON t.id = s.terminal_id
    LEFT JOIN public.profiles p ON p.id = s.cashier_id
    LEFT JOIN public.day_closing_drawer_counts c ON c.session_id = s.id
    LEFT JOIN public.profiles manager ON manager.id = c.confirmed_by
    WHERE public.cashier_drawer_review_date(s) = p_date
  )
  SELECT public.build_day_closing_financial_report(p_date) || jsonb_build_object(
    'drawers', coalesce((SELECT jsonb_agg(to_jsonb(drawers) ORDER BY counter, opened_at, id) FROM drawers), '[]'::jsonb),
    'close_blocker', CASE WHEN NOT EXISTS (
      SELECT 1 FROM public.business_day_closures WHERE business_date = p_date
    ) THEN public.day_closing_blocker(p_date) END
  )
$$;

CREATE OR REPLACE FUNCTION public.save_counted_day_cash(p_date date, p_notes jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cash numeric;
  v_pay_in numeric;
  v_drawers jsonb;
  v_valid boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Only management can record closing cash' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date OR EXISTS (
    SELECT 1 FROM public.business_day_closures WHERE business_date = p_date
  ) THEN
    RAISE EXCEPTION 'Closing cash can only be saved for an open business date that has started';
  END IF;
  IF jsonb_typeof(p_notes) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Enter drawer pay-in amounts'; END IF;

  WITH sessions AS (
    SELECT s.id, s.status, c.counted_cash, c.confirmed_at,
      (SELECT coalesce(sum(key::numeric * value::numeric), 0)
       FROM jsonb_each_text(c.counts) WHERE key::numeric <= 10) AS coins,
      CASE WHEN jsonb_typeof(p_notes->s.id::text) = 'number'
        THEN (p_notes->>s.id::text)::numeric END AS notes
    FROM public.cashier_sessions s
    LEFT JOIN public.day_closing_drawer_counts c ON c.session_id = s.id
    WHERE public.cashier_drawer_review_date(s) = p_date
  )
  SELECT sum(counted_cash), sum(coins + notes),
    jsonb_object_agg(id, jsonb_build_object('coins', coins, 'notes', notes, 'total', coins + notes)),
    count(*) = (SELECT count(*) FROM jsonb_object_keys(p_notes)) AND
      bool_and(status = 'closed' AND confirmed_at IS NOT NULL AND notes IS NOT NULL
        AND notes >= 0 AND notes = round(notes, 2) AND notes + coins <= counted_cash)
  INTO v_cash, v_pay_in, v_drawers, v_valid FROM sessions;

  IF v_valid IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Confirm every closed drawer and keep each pay-in within its counted cash';
  END IF;
  INSERT INTO public.day_closing_cash (business_date, safe_cash, next_day_pay_in, drawer_pay_ins)
  VALUES (p_date, v_cash - v_pay_in, v_pay_in, v_drawers)
  ON CONFLICT (business_date) DO UPDATE SET safe_cash = excluded.safe_cash,
    next_day_pay_in = excluded.next_day_pay_in, drawer_pay_ins = excluded.drawer_pay_ins;
END;
$$;

REVOKE ALL ON FUNCTION public.cash_count_total(jsonb),
  public.cashier_drawer_review_date(public.cashier_sessions), public.require_confirmed_drawers_before_day_close(),
  public.require_open_day_for_cashier_drawer(), public.build_day_closing_report(date),
  public.build_day_closing_financial_report(date), public.day_closing_blocker(date),
  public.close_cashier_session_with_count(uuid,uuid,jsonb), public.confirm_day_closing_drawer(date,uuid,jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_cashier_session_with_count(uuid,uuid,jsonb),
  public.confirm_day_closing_drawer(date,uuid,jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
