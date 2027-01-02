BEGIN;

CREATE FUNCTION public.delete_saved_purchase_invoice(p_id uuid, p_expected_revision integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  invoice public.purchase_grn_drafts%ROWTYPE;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_expected_revision IS NULL THEN RAISE EXCEPTION 'Select a saved invoice'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.supplier_invoices WHERE id = p_id) THEN
    RAISE EXCEPTION 'Unpublish this GRN before deleting the invoice' USING ERRCODE = '40001';
  END IF;
  SELECT * INTO invoice FROM public.purchase_grn_drafts WHERE id = p_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF invoice.created_by IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Saved invoice unavailable' USING ERRCODE = '42501';
  END IF;
  IF invoice.saved_invoice IS NULL OR invoice.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'This invoice changed. Reopen it before deleting.' USING ERRCODE = '40001';
  END IF;

  DELETE FROM public.purchase_grn_drafts WHERE id = p_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_saved_purchase_invoice(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_saved_purchase_invoice(uuid, integer) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
