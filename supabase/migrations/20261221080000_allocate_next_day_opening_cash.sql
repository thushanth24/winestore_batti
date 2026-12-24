CREATE TABLE public.daily_cash_distributions (
  business_date date PRIMARY KEY,
  deposit_amount numeric(14,2) NOT NULL CHECK (deposit_amount >= 0),
  updated_by uuid NOT NULL REFERENCES public.profiles(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.cashier_opening_allocations (
  business_date date NOT NULL REFERENCES public.daily_cash_distributions(business_date),
  cashier_id uuid NOT NULL REFERENCES public.profiles(id),
  amount numeric(12,2) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (business_date, cashier_id)
);

ALTER TABLE public.daily_cash_distributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cashier_opening_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.daily_cash_distributions, public.cashier_opening_allocations FROM PUBLIC, anon, authenticated;

ALTER TABLE public.cashier_sessions ADD COLUMN assigned_opening_cash numeric(12,2)
  CHECK (assigned_opening_cash IS NULL OR assigned_opening_cash = opening_cash);

CREATE FUNCTION public.get_assigned_opening_cash() RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.amount
  FROM public.cashier_opening_allocations a
  JOIN public.profiles p ON p.id = a.cashier_id AND p.role = 'staff' AND p.is_active
  WHERE a.cashier_id = auth.uid() AND a.business_date = (now() AT TIME ZONE 'Asia/Colombo')::date - 1
$$;

CREATE OR REPLACE FUNCTION public.require_open_day_for_cashier_drawer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Colombo')::date;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF EXISTS (SELECT 1 FROM public.business_day_closures WHERE business_date = v_today) THEN
    RAISE EXCEPTION 'The business day has already been confirmed';
  END IF;
  SELECT a.amount INTO NEW.assigned_opening_cash
  FROM public.cashier_opening_allocations a
  JOIN public.profiles p ON p.id = a.cashier_id AND p.role = 'staff'
  WHERE a.cashier_id = NEW.cashier_id AND a.business_date = v_today - 1;

  IF NEW.assigned_opening_cash IS NOT NULL AND NEW.opening_cash IS DISTINCT FROM NEW.assigned_opening_cash THEN
    RAISE EXCEPTION 'The cash you entered must match your assigned opening cash of Rs %', NEW.assigned_opening_cash;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.open_cashier_session(uuid,numeric) RENAME TO open_cashier_session_internal;

CREATE FUNCTION public.open_cashier_session(p_terminal_id uuid, p_opening_cash numeric)
RETURNS public.cashier_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_opening_cash IS NULL OR p_opening_cash < 0 OR p_opening_cash > 9999999999.99
    OR p_opening_cash <> round(p_opening_cash, 2) THEN
    RAISE EXCEPTION 'Enter opening cash as a non-negative amount with up to two decimal places';
  END IF;
  RETURN public.open_cashier_session_internal(p_terminal_id, p_opening_cash);
END;
$$;

CREATE FUNCTION public.save_daily_cash_distribution(p_date date, p_deposit numeric, p_allocations jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_total numeric;
  v_all_confirmed boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Only management can allocate opening cash' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));

  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date OR EXISTS (
    SELECT 1 FROM public.business_day_closures WHERE business_date = p_date
  ) THEN
    RAISE EXCEPTION 'Allocations can only be saved for an open business date that has started';
  END IF;
  IF p_deposit IS NULL OR p_deposit < 0 OR p_deposit > 999999999999.99 OR p_deposit <> round(p_deposit, 2)
    OR jsonb_typeof(p_allocations) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Enter a valid deposit and opening amounts';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_each(p_allocations) entry
    LEFT JOIN public.profiles p ON p.id::text = entry.key AND p.role = 'staff'
    LEFT JOIN public.cashier_opening_allocations a ON a.business_date = p_date AND a.cashier_id = p.id
    WHERE p.id IS NULL OR CASE WHEN jsonb_typeof(entry.value) <> 'number' THEN true
      ELSE entry.value::text::numeric < 0 OR entry.value::text::numeric > 9999999999.99
        OR entry.value::text::numeric <> round(entry.value::text::numeric, 2)
        OR (NOT p.is_active AND a.amount IS DISTINCT FROM entry.value::text::numeric) END
  ) THEN
    RAISE EXCEPTION 'Enter non-negative opening amounts for staff cashiers';
  END IF;

  SELECT sum(c.counted_cash), bool_and(s.status = 'closed' AND s.closed_at IS NOT NULL AND c.confirmed_at IS NOT NULL)
  INTO v_total, v_all_confirmed
  FROM public.cashier_sessions s LEFT JOIN public.day_closing_drawer_counts c ON c.session_id = s.id
  WHERE public.cashier_drawer_review_date(s) = p_date;
  IF v_all_confirmed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Confirm every drawer before allocating cash'; END IF;
  IF v_total IS DISTINCT FROM p_deposit + (SELECT coalesce(sum(value::numeric), 0) FROM jsonb_each_text(p_allocations)) THEN
    RAISE EXCEPTION 'The deposit plus all assigned opening cash must equal the confirmed cash';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.cashier_sessions s WHERE s.daily_drawer_date = p_date + 1
      AND s.assigned_opening_cash IS NOT NULL
      AND s.assigned_opening_cash IS DISTINCT FROM (p_allocations->>s.cashier_id::text)::numeric
  ) THEN
    RAISE EXCEPTION 'An opening amount cannot change after the cashier has opened with it';
  END IF;

  INSERT INTO public.daily_cash_distributions (business_date, deposit_amount, updated_by)
  VALUES (p_date, p_deposit, auth.uid())
  ON CONFLICT (business_date) DO UPDATE SET deposit_amount = excluded.deposit_amount,
    updated_by = excluded.updated_by, updated_at = now();

  DELETE FROM public.cashier_opening_allocations a
  WHERE a.business_date = p_date AND NOT (p_allocations ? a.cashier_id::text);
  INSERT INTO public.cashier_opening_allocations (business_date, cashier_id, amount)
  SELECT p_date, key::uuid, value::numeric FROM jsonb_each_text(p_allocations)
  ON CONFLICT (business_date, cashier_id) DO UPDATE SET amount = excluded.amount;
END;
$$;

CREATE OR REPLACE FUNCTION public.day_closing_blocker(p_date date) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN bool_or(s.status <> 'closed' OR s.closed_at IS NULL)
      THEN 'Close or reconcile every drawer for this date.'
    WHEN bool_or(c.confirmed_at IS NULL)
      THEN 'Confirm the cash count for every drawer.'
    WHEN count(*) > 0 AND NOT EXISTS (SELECT 1 FROM public.daily_cash_distributions WHERE business_date = p_date)
      THEN 'Save the deposit and next-day opening amounts.'
    WHEN count(*) > 0 AND sum(c.counted_cash) IS DISTINCT FROM (
      SELECT d.deposit_amount + coalesce((SELECT sum(amount) FROM public.cashier_opening_allocations
        WHERE business_date = d.business_date), 0)
      FROM public.daily_cash_distributions d WHERE d.business_date = p_date
    ) THEN 'Update the deposit and opening amounts to match the confirmed cash.'
  END
  FROM public.cashier_sessions s LEFT JOIN public.day_closing_drawer_counts c ON c.session_id = s.id
  WHERE public.cashier_drawer_review_date(s) = p_date
$$;

ALTER FUNCTION public.build_day_closing_report(date) RENAME TO build_day_closing_drawer_report;

CREATE FUNCTION public.build_day_closing_report(p_date date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT public.build_day_closing_drawer_report(p_date) || jsonb_build_object(
    'cash_distribution', (
      SELECT jsonb_build_object(
        'deposit', d.deposit_amount,
        'opening_date', d.business_date + 1,
        'allocations', coalesce((
          SELECT jsonb_agg(jsonb_build_object('cashier_id', p.id, 'cashier', p.full_name, 'amount', a.amount)
            ORDER BY p.full_name, p.id)
          FROM public.cashier_opening_allocations a JOIN public.profiles p ON p.id = a.cashier_id
          WHERE a.business_date = p_date
        ), '[]'::jsonb)
      ) FROM public.daily_cash_distributions d WHERE d.business_date = p_date
    ),
    'opening_staff', CASE WHEN NOT EXISTS (
      SELECT 1 FROM public.business_day_closures WHERE business_date = p_date
    ) THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('cashier_id', id, 'cashier', full_name) ORDER BY full_name, id)
      FROM public.profiles WHERE role = 'staff' AND is_active
    ), '[]'::jsonb) ELSE '[]'::jsonb END
  )
$$;

REVOKE ALL ON FUNCTION public.get_assigned_opening_cash(), public.save_daily_cash_distribution(date,numeric,jsonb),
  public.open_cashier_session(uuid,numeric), public.open_cashier_session_internal(uuid,numeric),
  public.build_day_closing_report(date), public.build_day_closing_drawer_report(date)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_assigned_opening_cash(), public.save_daily_cash_distribution(date,numeric,jsonb),
  public.open_cashier_session(uuid,numeric)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
