BEGIN;

CREATE TABLE public.purchase_grn_drafts (
  id uuid PRIMARY KEY,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  data jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX purchase_grn_drafts_owner_updated ON public.purchase_grn_drafts (created_by, updated_at DESC);
ALTER TABLE public.purchase_grn_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.purchase_grn_drafts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.purchase_grn_drafts TO authenticated;
CREATE POLICY "Management reads own purchase drafts" ON public.purchase_grn_drafts
  FOR SELECT TO authenticated
  USING (created_by = auth.uid() AND public.can_manage_supplier_purchasing());

CREATE FUNCTION public.save_purchase_grn_draft(p_id uuid, p_expected_revision integer, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  draft public.purchase_grn_drafts%ROWTYPE;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR jsonb_typeof(p_data) IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_data->'lines') IS DISTINCT FROM 'array' OR pg_column_size(p_data) > 262144 THEN
    RAISE EXCEPTION 'Invalid purchase draft';
  END IF;
  IF jsonb_array_length(p_data->'lines') > 200 THEN
    RAISE EXCEPTION 'A purchase draft can contain up to 200 products';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['supplierId', 'supplierName', 'invoiceNumber', 'invoiceDate', 'receivedDate',
      'dueDate', 'terms', 'remarks', 'comments', 'invoiceDiscount', 'otherCost', 'printedTotal', 'printedVat']) AS fields(name)
    WHERE jsonb_typeof(p_data->fields.name) IS DISTINCT FROM 'string'
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_data->'lines') AS lines(item)
    WHERE jsonb_typeof(item->'product'->'id') IS DISTINCT FROM 'string'
      OR jsonb_typeof(item->'product'->'name') IS DISTINCT FROM 'string'
      OR jsonb_typeof(item->'product'->'sku') IS DISTINCT FROM 'string'
      OR jsonb_typeof(item->'product'->'price') IS DISTINCT FROM 'number'
      OR EXISTS (
        SELECT 1 FROM unnest(ARRAY['quantity', 'free', 'unitCost', 'discount', 'vat']) AS fields(name)
        WHERE jsonb_typeof(item->fields.name) IS DISTINCT FROM 'string'
      )
  ) THEN
    RAISE EXCEPTION 'Invalid purchase draft';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  SELECT * INTO draft FROM public.purchase_grn_drafts WHERE id = p_id;
  IF FOUND THEN
    IF draft.created_by <> auth.uid() THEN
      RAISE EXCEPTION 'Purchase draft unavailable' USING ERRCODE = '42501';
    END IF;
    IF draft.data = p_data THEN RETURN to_jsonb(draft); END IF;
    IF draft.revision IS DISTINCT FROM p_expected_revision THEN
      RAISE EXCEPTION 'This draft changed. Reopen it from saved drafts before saving again.' USING ERRCODE = '40001';
    END IF;
    UPDATE public.purchase_grn_drafts SET data = p_data, revision = revision + 1, updated_at = now()
    WHERE id = p_id RETURNING * INTO draft;
  ELSE
    IF p_expected_revision IS NOT NULL OR EXISTS (SELECT 1 FROM public.purchase_receipts WHERE id = p_id) THEN
      RAISE EXCEPTION 'This draft is no longer available. Check the invoice register.' USING ERRCODE = '40001';
    END IF;
    INSERT INTO public.purchase_grn_drafts (id, created_by, data) VALUES (p_id, auth.uid(), p_data)
    RETURNING * INTO draft;
  END IF;
  RETURN to_jsonb(draft);
END;
$$;

CREATE FUNCTION public.receive_purchase_grn_draft(
  p_id uuid, p_expected_revision integer, p_invoice jsonb, p_items jsonb
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  draft public.purchase_grn_drafts%ROWTYPE;
  grn_number text;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_expected_revision IS NULL THEN RAISE EXCEPTION 'Select a saved purchase draft'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  SELECT * INTO draft FROM public.purchase_grn_drafts WHERE id = p_id;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.supplier_invoices WHERE id = p_id AND created_by = auth.uid()) THEN
      -- Recover the GRN number when the first save succeeded but its response was lost.
      RETURN public.receive_numbered_purchase_grn(p_id, p_invoice, p_items);
    END IF;
    RAISE EXCEPTION 'Purchase draft unavailable' USING ERRCODE = '42501';
  END IF;
  IF draft.created_by <> auth.uid() THEN
    RAISE EXCEPTION 'Purchase draft unavailable' USING ERRCODE = '42501';
  END IF;
  IF draft.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'This draft changed. Reopen it from saved drafts before receiving stock.' USING ERRCODE = '40001';
  END IF;

  grn_number := public.receive_numbered_purchase_grn(p_id, p_invoice, p_items);
  DELETE FROM public.purchase_grn_drafts WHERE id = p_id;
  RETURN grn_number;
END;
$$;

REVOKE ALL ON FUNCTION public.save_purchase_grn_draft(uuid, integer, jsonb),
  public.receive_purchase_grn_draft(uuid, integer, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_purchase_grn_draft(uuid, integer, jsonb),
  public.receive_purchase_grn_draft(uuid, integer, jsonb, jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
