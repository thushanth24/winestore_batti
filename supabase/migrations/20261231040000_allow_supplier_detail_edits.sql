BEGIN;

GRANT UPDATE (name, phone, email) ON public.suppliers TO authenticated;

CREATE POLICY "Purchasing management edits supplier details"
  ON public.suppliers
  FOR UPDATE TO authenticated
  USING (public.can_manage_supplier_purchasing())
  WITH CHECK (public.can_manage_supplier_purchasing());

COMMIT;
