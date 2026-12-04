-- Bottle returns confirmed at the POS are owned by the cashier who received
-- them. Admin stock clearing must aggregate every cashier's bottle ledger,
-- not only rows whose user_id matches the current admin.

DROP POLICY IF EXISTS "Admins can view all bottle stock" ON public.bottles;

CREATE POLICY "Admins can view all bottle stock"
ON public.bottles
FOR SELECT
TO authenticated
USING (
  public.get_user_role(auth.uid()) IN ('admin', 'super_admin')
);

COMMENT ON POLICY "Admins can view all bottle stock" ON public.bottles IS
  'Allows admins to aggregate POS bottle returns across all staff cashiers.';
