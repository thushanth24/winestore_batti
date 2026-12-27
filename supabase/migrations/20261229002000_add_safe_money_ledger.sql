-- Safe movements are recorded independently of POS and business-day cash.
CREATE TABLE public.safe_money_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  direction text NOT NULL CHECK (direction IN ('deposit', 'withdrawal')),
  entry_date date NOT NULL,
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 500),
  amount numeric(14,2) NOT NULL CHECK (amount > 0 AND amount < 1000000000000),
  recorded_by uuid DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX safe_money_entries_history_idx
  ON public.safe_money_entries (recorded_by, direction, entry_date DESC, created_at DESC, id DESC);

ALTER TABLE public.safe_money_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.safe_money_entries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.safe_money_entries TO authenticated;
GRANT INSERT (id, direction, entry_date, description, amount) ON public.safe_money_entries TO authenticated;

CREATE POLICY "Management reads own safe movements"
  ON public.safe_money_entries FOR SELECT TO authenticated
  USING (recorded_by = (SELECT auth.uid()) AND EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid()) AND is_active AND role IN ('manager', 'admin', 'super_admin')
  ));

CREATE POLICY "Management records safe movements"
  ON public.safe_money_entries FOR INSERT TO authenticated
  WITH CHECK (recorded_by = (SELECT auth.uid()) AND EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid()) AND is_active AND role IN ('manager', 'admin', 'super_admin')
  ));

NOTIFY pgrst, 'reload schema';
