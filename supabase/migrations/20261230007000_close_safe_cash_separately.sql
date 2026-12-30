BEGIN;

CREATE TABLE IF NOT EXISTS public.safe_cash_closures (
  business_date date PRIMARY KEY,
  opening_cash numeric NOT NULL,
  deposits numeric NOT NULL CHECK (deposits >= 0),
  withdrawals numeric NOT NULL CHECK (withdrawals >= 0),
  expected_cash numeric GENERATED ALWAYS AS (opening_cash + deposits - withdrawals) STORED,
  counted_cash numeric(14,2) NOT NULL CHECK (counted_cash >= 0),
  difference numeric GENERATED ALWAYS AS (counted_cash - (opening_cash + deposits - withdrawals)) STORED,
  counted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  counted_at timestamptz NOT NULL DEFAULT now()
);
-- Unlink the previous integrated close if that SQL was already applied.
DROP TRIGGER IF EXISTS require_final_safe_count ON public.business_day_closures;
DROP FUNCTION IF EXISTS private.require_final_safe_count();
DROP FUNCTION IF EXISTS public.close_day_and_get_report_with_safe_cash(date,numeric,numeric);
DROP FUNCTION IF EXISTS public.get_day_closing_report_with_safe_cash(date);
ALTER TABLE public.safe_cash_closures DROP CONSTRAINT IF EXISTS safe_cash_closures_business_date_fkey;
ALTER TABLE public.safe_cash_closures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.safe_cash_closures FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.day_safe_cash_totals(p_date date)
RETURNS TABLE (opening_cash numeric, deposits numeric, withdrawals numeric)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH previous_close AS (
    SELECT business_date, counted_cash FROM public.safe_cash_closures
    WHERE business_date < p_date ORDER BY business_date DESC LIMIT 1
  )
  SELECT coalesce((SELECT counted_cash FROM previous_close), 0) + coalesce(sum(
           CASE WHEN entry.direction = 'deposit' THEN entry.amount ELSE -entry.amount END
         ) FILTER (WHERE entry.entry_date < p_date), 0),
         coalesce(sum(entry.amount) FILTER (WHERE entry.entry_date = p_date AND entry.direction = 'deposit'), 0),
         coalesce(sum(entry.amount) FILTER (WHERE entry.entry_date = p_date AND entry.direction = 'withdrawal'), 0)
  FROM public.safe_money_entries entry
  WHERE entry.entry_date <= p_date
    AND entry.entry_date > coalesce((SELECT business_date FROM previous_close), '-infinity'::date);
$$;

CREATE FUNCTION public.get_safe_cash_day(p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  safe jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active
    AND p.role IN ('manager', 'admin')) THEN
    RAISE EXCEPTION 'Safe Money is available to managers and admins' USING ERRCODE = '42501';
  END IF;
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date THEN
    RAISE EXCEPTION 'Select a safe date up to today';
  END IF;
  SELECT jsonb_build_object('date', c.business_date, 'opening_cash', c.opening_cash, 'deposits', c.deposits,
    'withdrawals', c.withdrawals, 'expected_cash', c.expected_cash, 'counted_cash', c.counted_cash,
    'difference', c.difference, 'counted_at', c.counted_at)
  INTO safe FROM public.safe_cash_closures c WHERE c.business_date = p_date;

  IF safe IS NULL THEN
    SELECT to_jsonb(totals) || jsonb_build_object('date', p_date,
      'expected_cash', totals.opening_cash + totals.deposits - totals.withdrawals,
      'counted_cash', NULL, 'difference', NULL, 'counted_at', NULL,
      'close_blocker', CASE WHEN EXISTS (SELECT 1 FROM public.safe_cash_closures c WHERE c.business_date > p_date)
        THEN 'A later safe cash count is already finalized.' END
    ) INTO safe FROM private.day_safe_cash_totals(p_date) totals;
  END IF;
  RETURN safe;
END;
$$;

CREATE FUNCTION public.close_safe_cash_day(
  p_date date, p_counted_cash numeric, p_expected_safe_cash numeric
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  totals record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_active
    AND p.role = 'manager') THEN
    RAISE EXCEPTION 'Manager access is required to close safe cash' USING ERRCODE = '42501';
  END IF;
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date THEN
    RAISE EXCEPTION 'Select a safe date up to today';
  END IF;
  IF p_counted_cash IS NULL OR p_counted_cash < 0 OR p_counted_cash >= 1000000000000
      OR p_counted_cash <> round(p_counted_cash, 2) THEN
    RAISE EXCEPTION 'Enter the counted safe cash amount with at most two decimal places';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF EXISTS (SELECT 1 FROM public.safe_cash_closures c WHERE c.business_date = p_date) THEN
    RETURN public.get_safe_cash_day(p_date);
  END IF;
  IF EXISTS (SELECT 1 FROM public.safe_cash_closures c WHERE c.business_date > p_date) THEN
    RAISE EXCEPTION 'A later safe cash count is already finalized';
  END IF;
  SELECT * INTO totals FROM private.day_safe_cash_totals(p_date);
  IF p_expected_safe_cash IS DISTINCT FROM (totals.opening_cash + totals.deposits - totals.withdrawals) THEN
    RAISE EXCEPTION 'Safe cash has changed. Refresh the report and review the expected cash before closing.';
  END IF;
  INSERT INTO public.safe_cash_closures (business_date, opening_cash, deposits, withdrawals, counted_cash, counted_by)
  VALUES (p_date, totals.opening_cash, totals.deposits, totals.withdrawals, p_counted_cash, auth.uid());
  RETURN public.get_safe_cash_day(p_date);
END;
$$;

-- Serialize safe ledger writes with the close, before changing any ledger row.
CREATE OR REPLACE FUNCTION private.lock_safe_money_for_day_close()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS lock_safe_money_for_day_close ON public.safe_money_entries;
CREATE TRIGGER lock_safe_money_for_day_close
  BEFORE INSERT OR UPDATE OR DELETE ON public.safe_money_entries
  FOR EACH STATEMENT EXECUTE FUNCTION private.lock_safe_money_for_day_close();

CREATE OR REPLACE FUNCTION private.protect_closed_safe_money()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  latest_close date;
BEGIN
  SELECT max(c.business_date) INTO latest_close FROM public.safe_cash_closures c;
  IF (TG_OP <> 'INSERT' AND OLD.entry_date <= latest_close)
    OR (TG_OP <> 'DELETE' AND NEW.entry_date <= latest_close) THEN
    RAISE EXCEPTION 'Safe cash is already finalized for that date';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_closed_safe_money ON public.safe_money_entries;
CREATE TRIGGER protect_closed_safe_money BEFORE INSERT OR UPDATE OF entry_date, direction, amount OR DELETE ON public.safe_money_entries
  FOR EACH ROW EXECUTE FUNCTION private.protect_closed_safe_money();

-- Saving only a drawer allocation after the safe closes must not attempt to
-- reinsert an unchanged deposit into the already finalized safe ledger.
CREATE OR REPLACE FUNCTION private.record_day_closing_safe_deposit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.deposit_amount = 0 THEN
    DELETE FROM public.safe_money_entries WHERE day_closing_date = NEW.business_date;
  ELSE
    INSERT INTO public.safe_money_entries (direction, entry_date, description, amount, recorded_by, day_closing_date)
    SELECT 'deposit', NEW.business_date, 'Day-closing deposit', NEW.deposit_amount, NEW.updated_by, NEW.business_date
    WHERE NOT EXISTS (SELECT 1 FROM public.safe_money_entries
      WHERE day_closing_date = NEW.business_date AND amount = NEW.deposit_amount)
    ON CONFLICT (day_closing_date) DO UPDATE SET amount = EXCLUDED.amount, recorded_by = EXCLUDED.recorded_by;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.day_safe_cash_totals(date),
  private.lock_safe_money_for_day_close(), private.protect_closed_safe_money(),
  private.record_day_closing_safe_deposit() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_safe_cash_day(date), public.close_safe_cash_day(date,numeric,numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_safe_cash_day(date), public.close_safe_cash_day(date,numeric,numeric)
  TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
