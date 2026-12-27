-- Share the existing safe ledger with managers and admins without moving its rows.
DROP POLICY "Management reads own safe movements" ON public.safe_money_entries;
DROP POLICY "Management records safe movements" ON public.safe_money_entries;

CREATE POLICY "Managers and admins read safe movements"
  ON public.safe_money_entries FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid()) AND is_active AND role IN ('manager', 'admin')
  ));

CREATE POLICY "Managers record safe movements"
  ON public.safe_money_entries FOR INSERT TO authenticated
  WITH CHECK (recorded_by = (SELECT auth.uid()) AND EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid()) AND is_active AND role = 'manager'
  ));

GRANT UPDATE (entry_date, description, amount) ON public.safe_money_entries TO authenticated;

CREATE POLICY "Managers edit safe movements"
  ON public.safe_money_entries FOR UPDATE TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid()) AND is_active AND role = 'manager'
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid()) AND is_active AND role = 'manager'
  ));

DROP INDEX public.safe_money_entries_history_idx;
CREATE INDEX safe_money_entries_history_idx
  ON public.safe_money_entries (direction, entry_date DESC, created_at DESC, id DESC);

NOTIFY pgrst, 'reload schema';
