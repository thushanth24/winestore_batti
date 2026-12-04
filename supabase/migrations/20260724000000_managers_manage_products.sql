-- The 'manager' role (added in 20260707010000) manages the product catalogue —
-- including editing prices from the Manager console — but the original products
-- INSERT/UPDATE policies only allowed ('staff', 'admin', 'super_admin'). RLS
-- therefore silently filtered a manager's UPDATE to zero rows: the save looked
-- successful but the price reverted. Recreate both policies to include managers.
DROP POLICY IF EXISTS "Staff and above can insert products" ON public.products;
CREATE POLICY "Staff and above can insert products" ON public.products
  FOR INSERT TO authenticated
  WITH CHECK (public.get_user_role(auth.uid()) IN ('staff', 'manager', 'admin', 'super_admin'));

DROP POLICY IF EXISTS "Staff and above can update products" ON public.products;
CREATE POLICY "Staff and above can update products" ON public.products
  FOR UPDATE TO authenticated
  USING (public.get_user_role(auth.uid()) IN ('staff', 'manager', 'admin', 'super_admin'));
