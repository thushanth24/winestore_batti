BEGIN;

ALTER TABLE public.safe_money_entries
  ADD COLUMN day_closing_date date UNIQUE REFERENCES public.daily_cash_distributions(business_date) ON DELETE CASCADE,
  ADD CONSTRAINT safe_money_day_closing_deposit CHECK (
    day_closing_date IS NULL OR (direction = 'deposit' AND entry_date = day_closing_date)
  );

ALTER POLICY "Managers edit safe movements" ON public.safe_money_entries
  USING (day_closing_date IS NULL AND EXISTS (
    SELECT 1 FROM public.profiles WHERE id = (SELECT auth.uid()) AND is_active AND role = 'manager'
  ))
  WITH CHECK (day_closing_date IS NULL AND EXISTS (
    SELECT 1 FROM public.profiles WHERE id = (SELECT auth.uid()) AND is_active AND role = 'manager'
  ));

CREATE FUNCTION private.record_day_closing_safe_deposit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.deposit_amount = 0 THEN
    DELETE FROM public.safe_money_entries WHERE day_closing_date = NEW.business_date;
  ELSE
    INSERT INTO public.safe_money_entries (direction, entry_date, description, amount, recorded_by, day_closing_date)
    VALUES ('deposit', NEW.business_date, 'Day-closing deposit', NEW.deposit_amount, NEW.updated_by, NEW.business_date)
    ON CONFLICT (day_closing_date) DO UPDATE SET
      amount = EXCLUDED.amount,
      recorded_by = EXCLUDED.recorded_by
    WHERE safe_money_entries.amount IS DISTINCT FROM EXCLUDED.amount;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.record_day_closing_safe_deposit() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER record_day_closing_safe_deposit
  AFTER INSERT OR UPDATE OF deposit_amount ON public.daily_cash_distributions
  FOR EACH ROW EXECUTE FUNCTION private.record_day_closing_safe_deposit();

NOTIFY pgrst, 'reload schema';

COMMIT;
