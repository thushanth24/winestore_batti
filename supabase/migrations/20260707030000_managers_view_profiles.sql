-- Managers (and admins) need to see which staff member rang up a pending sale.
-- Previously only super_admin could view profiles other than their own.
CREATE POLICY "Managers and admins can view all profiles"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (public.get_user_role(auth.uid()) IN ('manager', 'admin', 'super_admin'));
