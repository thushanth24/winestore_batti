BEGIN;

CREATE FUNCTION public.delete_purchase_grn_draft(p_id uuid, p_expected_revision integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  draft_revision integer;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_expected_revision IS NULL THEN RAISE EXCEPTION 'Select a saved purchase draft'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  SELECT revision INTO draft_revision FROM public.purchase_grn_drafts
  WHERE id = p_id AND created_by = auth.uid();
  IF NOT FOUND THEN RETURN; END IF;
  IF draft_revision <> p_expected_revision THEN
    RAISE EXCEPTION 'This draft changed. Review the latest version before deleting it.' USING ERRCODE = '40001';
  END IF;

  DELETE FROM public.purchase_grn_drafts WHERE id = p_id AND created_by = auth.uid();
END;
$$;

REVOKE ALL ON FUNCTION public.delete_purchase_grn_draft(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_purchase_grn_draft(uuid, integer) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
