ALTER TABLE public.cashier_sessions ADD COLUMN daily_drawer_date date;

-- Let open drawers finish the rollout day, including transactions already queued offline.
UPDATE public.cashier_sessions s
SET daily_drawer_date = (now() AT TIME ZONE 'Asia/Colombo')::date
FROM public.profiles p
WHERE s.cashier_id = p.id AND p.role = 'staff' AND s.status = 'active';

CREATE INDEX cashier_sessions_cashier_opened_idx
  ON public.cashier_sessions(cashier_id, opened_at DESC);

CREATE FUNCTION public.enforce_daily_cashier_drawer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Colombo')::date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = NEW.cashier_id AND role = 'staff') THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-drawer:' || NEW.cashier_id::text, 0));
  IF EXISTS (
    SELECT 1 FROM public.cashier_sessions WHERE cashier_id = NEW.cashier_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Close your open drawer on its original register before starting another.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.cashier_sessions
    WHERE cashier_id = NEW.cashier_id
      AND coalesce(daily_drawer_date, (opened_at AT TIME ZONE 'Asia/Colombo')::date) = v_today
  ) THEN
    RAISE EXCEPTION 'You already used your drawer for today. You can open a new one tomorrow.';
  END IF;

  NEW.daily_drawer_date := v_today;
  RETURN NEW;
END;
$$;

CREATE TRIGGER enforce_daily_cashier_drawer
  BEFORE INSERT ON public.cashier_sessions FOR EACH ROW
  EXECUTE FUNCTION public.enforce_daily_cashier_drawer();

CREATE FUNCTION public.get_cashier_drawer_day_status() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cashier uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'Asia/Colombo')::date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_cashier AND is_active AND role = 'staff') THEN
    RAISE EXCEPTION 'Active Cashier account required' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.cashier_sessions WHERE cashier_id = v_cashier AND status = 'active'
  ) THEN
    RETURN 'drawer_open';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.cashier_sessions
    WHERE cashier_id = v_cashier
      AND coalesce(daily_drawer_date, (opened_at AT TIME ZONE 'Asia/Colombo')::date) = v_today
  ) THEN
    RETURN 'day_finished';
  END IF;
  RETURN 'ready';
END;
$$;

CREATE FUNCTION public.enforce_cashier_drawer_transaction_date() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.cashier_sessions
    WHERE id = NEW.cashier_session_id
      AND daily_drawer_date < (coalesce(NEW.offline_created_at, NEW.created_at, now()) AT TIME ZONE 'Asia/Colombo')::date
  ) THEN
    RAISE EXCEPTION 'Close the previous day''s drawer before making a new sale.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER enforce_cashier_drawer_transaction_date
  BEFORE INSERT ON public.sale_transactions FOR EACH ROW
  WHEN (NEW.cashier_session_id IS NOT NULL)
  EXECUTE FUNCTION public.enforce_cashier_drawer_transaction_date();

REVOKE ALL ON FUNCTION public.enforce_daily_cashier_drawer(),
  public.enforce_cashier_drawer_transaction_date(), public.get_cashier_drawer_day_status()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_cashier_drawer_day_status() TO authenticated;

NOTIFY pgrst, 'reload schema';
