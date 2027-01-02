BEGIN;

CREATE FUNCTION public.edit_saved_purchase_invoice(
  p_id uuid, p_expected_revision integer, p_invoice jsonb, p_items jsonb, p_data jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  draft public.purchase_grn_drafts%ROWTYPE;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_expected_revision IS NULL THEN RAISE EXCEPTION 'Select a saved invoice'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  SELECT * INTO draft FROM public.purchase_grn_drafts
  WHERE id = p_id AND created_by = auth.uid() AND saved_invoice IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Saved invoice unavailable' USING ERRCODE = '42501'; END IF;
  IF draft.data = p_data AND draft.saved_invoice->'invoice' = p_invoice AND draft.saved_invoice->'items' = p_items THEN
    RETURN to_jsonb(draft);
  END IF;
  IF draft.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'This invoice changed. Reopen it from Saved invoices before saving.' USING ERRCODE = '40001';
  END IF;

  -- Use the same validation and snapshot creation as a new invoice. Both updates
  -- commit together so a failed edit leaves the original invoice available.
  UPDATE public.purchase_grn_drafts SET saved_invoice = NULL WHERE id = p_id;
  PERFORM public.save_purchase_grn_invoice(p_id, p_expected_revision, p_invoice, p_items, p_data);
  SELECT * INTO STRICT draft FROM public.purchase_grn_drafts WHERE id = p_id;
  RETURN to_jsonb(draft);
END;
$$;

REVOKE ALL ON FUNCTION public.edit_saved_purchase_invoice(uuid, integer, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.edit_saved_purchase_invoice(uuid, integer, jsonb, jsonb, jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
