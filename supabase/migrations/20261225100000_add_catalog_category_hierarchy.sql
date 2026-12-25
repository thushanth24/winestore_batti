CREATE TABLE public.main_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  description text
);

ALTER TABLE public.categories
  ADD COLUMN main_category_id uuid REFERENCES public.main_categories(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX main_categories_name_unique
  ON public.main_categories (lower(btrim(name)));

CREATE UNIQUE INDEX categories_name_per_main_unique
  ON public.categories (main_category_id, lower(btrim(name)))
  WHERE main_category_id IS NOT NULL;

ALTER TABLE public.main_categories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.main_categories FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.main_categories TO authenticated;
GRANT ALL ON public.main_categories TO service_role;

CREATE POLICY "Authenticated users read main categories"
  ON public.main_categories FOR SELECT TO authenticated USING (true);

CREATE POLICY "Management inserts main categories"
  ON public.main_categories FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND is_active AND role IN ('manager', 'admin', 'super_admin')));

CREATE POLICY "Management updates main categories"
  ON public.main_categories FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND is_active AND role IN ('manager', 'admin', 'super_admin')));

DROP POLICY IF EXISTS "Staff and above can insert categories" ON public.categories;
DROP POLICY IF EXISTS "Staff and above can update categories" ON public.categories;
DROP POLICY IF EXISTS "Managers insert categories" ON public.categories;
DROP POLICY IF EXISTS "Managers update categories" ON public.categories;

CREATE POLICY "Management inserts subcategories"
  ON public.categories FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND is_active AND role IN ('manager', 'admin', 'super_admin')));

CREATE POLICY "Management updates subcategories"
  ON public.categories FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND is_active AND role IN ('manager', 'admin', 'super_admin')));
