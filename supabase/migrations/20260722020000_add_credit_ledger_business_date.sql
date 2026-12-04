-- Store the Sri Lankan business date on credit ledger entries so Today and
-- Yesterday reports do not depend on the browser or database UTC boundary.

ALTER TABLE public.credit_ledger_entries
  ADD COLUMN entry_date DATE;

UPDATE public.credit_ledger_entries
SET entry_date = (created_at AT TIME ZONE 'Asia/Colombo')::date
WHERE entry_date IS NULL;

ALTER TABLE public.credit_ledger_entries
  ALTER COLUMN entry_date SET DEFAULT ((now() AT TIME ZONE 'Asia/Colombo')::date),
  ALTER COLUMN entry_date SET NOT NULL;

CREATE INDEX credit_ledger_entry_date_type_idx
  ON public.credit_ledger_entries (entry_date, entry_type);
