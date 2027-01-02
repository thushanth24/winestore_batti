BEGIN;

ALTER TABLE public.purchase_grn_drafts ADD COLUMN saved_invoice jsonb;
CREATE UNIQUE INDEX purchase_grn_pending_supplier_invoice_key ON public.purchase_grn_drafts (
  (saved_invoice->'invoice'->>'supplier_id'), (lower(saved_invoice->'invoice'->>'invoice_number'))
) WHERE saved_invoice IS NOT NULL;

-- Keep the original draft endpoints from changing invoices that are awaiting receipt.
DO $migration$
DECLARE
  patch record;
  definition text;
BEGIN
  FOR patch IN SELECT * FROM (VALUES
    ('public.save_purchase_grn_draft(uuid,integer,jsonb)'::regprocedure,
      'IF draft.data = p_data', 'IF draft.saved_invoice IS NOT NULL THEN RAISE EXCEPTION ''This invoice is awaiting receipt''; END IF;
    IF draft.data = p_data'),
    ('public.receive_purchase_grn_draft(uuid,integer,jsonb,jsonb)'::regprocedure,
      'IF draft.revision <> p_expected_revision', 'IF draft.saved_invoice IS NOT NULL THEN RAISE EXCEPTION ''Receive this invoice from Saved invoices''; END IF;
  IF draft.revision <> p_expected_revision')
  ) AS patches(signature, original_sql, replacement_sql)
  LOOP
    definition := pg_get_functiondef(patch.signature);
    IF cardinality(string_to_array(definition, patch.original_sql)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition for %', patch.signature;
    END IF;
    EXECUTE replace(definition, patch.original_sql, patch.replacement_sql);
  END LOOP;
END;
$migration$;

CREATE OR REPLACE FUNCTION public.delete_purchase_grn_draft(p_id uuid, p_expected_revision integer)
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
  WHERE id = p_id AND created_by = auth.uid() AND saved_invoice IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  IF draft_revision <> p_expected_revision THEN
    RAISE EXCEPTION 'This draft changed. Review the latest version before deleting it.' USING ERRCODE = '40001';
  END IF;

  DELETE FROM public.purchase_grn_drafts
  WHERE id = p_id AND created_by = auth.uid() AND saved_invoice IS NULL;
END;
$$;

CREATE FUNCTION public.save_purchase_grn_invoice(
  p_id uuid, p_expected_revision integer, p_invoice jsonb, p_items jsonb, p_data jsonb
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  draft public.purchase_grn_drafts%ROWTYPE;
  header record;
  subtotal numeric := 0;
  total numeric;
  saved_grn text;
  line record;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR jsonb_typeof(p_invoice) IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR pg_column_size(p_items) > 131072 THEN
    RAISE EXCEPTION 'Enter the invoice and its products';
  END IF;
  IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'An invoice must have between 1 and 200 products';
  END IF;

  SELECT * INTO header FROM jsonb_to_record(p_invoice) AS h(supplier_id uuid, invoice_number text,
    invoice_date date, received_date date, due_date date, payment_terms text, remarks text, comments text,
    invoice_discount numeric, other_cost numeric, prices_include_vat boolean);
  IF header.supplier_id IS NULL OR char_length(btrim(coalesce(header.invoice_number, ''))) NOT BETWEEN 1 AND 80
    OR header.invoice_date IS NULL OR header.invoice_date > (now() AT TIME ZONE 'Asia/Colombo')::date
    OR header.due_date < header.invoice_date OR header.payment_terms IS NULL OR header.payment_terms NOT IN ('cash', 'credit')
    OR char_length(header.remarks) > 500 OR char_length(header.comments) > 2000
    OR header.prices_include_vat IS DISTINCT FROM true
    OR header.invoice_discount IS NULL OR NOT (header.invoice_discount >= 0 AND header.invoice_discount < 1000000000000)
    OR header.other_cost IS NULL OR NOT (header.other_cost >= 0 AND header.other_cost < 1000000000000)
    OR round(header.invoice_discount, 2) <> header.invoice_discount OR round(header.other_cost, 2) <> header.other_cost THEN
    RAISE EXCEPTION 'Check the supplier, invoice details, dates and amounts';
  END IF;
  p_invoice := p_invoice || jsonb_build_object('supplier_id', header.supplier_id, 'invoice_number', btrim(header.invoice_number));

  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  SELECT * INTO draft FROM public.purchase_grn_drafts WHERE id = p_id;
  IF FOUND AND draft.saved_invoice IS NOT NULL THEN
    IF draft.created_by <> auth.uid() THEN RAISE EXCEPTION 'Purchase unavailable' USING ERRCODE = '42501'; END IF;
    IF draft.data = p_data AND draft.saved_invoice->'invoice' = p_invoice AND draft.saved_invoice->'items' = p_items THEN
      RETURN draft.saved_invoice->>'grn';
    END IF;
    RAISE EXCEPTION 'This invoice is already saved. Open Saved invoices to review it.' USING ERRCODE = '40001';
  END IF;

  IF EXISTS (SELECT 1 FROM public.supplier_invoices
    WHERE supplier_id = header.supplier_id AND lower(btrim(invoice_number)) = lower(btrim(header.invoice_number))) THEN
    RAISE EXCEPTION 'This supplier invoice number has already been received';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_items) AS item(product_id uuid)
    GROUP BY product_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Enter each product once';
  END IF;

  FOR line IN
    SELECT item.*, product.id AS current_product, coalesce(gross_amount, round(quantity * unit_cost, 2)) AS gross
    FROM jsonb_to_recordset(p_items) AS item(product_id uuid, quantity integer, free_quantity integer,
      unit_cost numeric, discount_percent numeric, vat_amount numeric, gross_amount numeric)
    LEFT JOIN public.products product ON product.id = item.product_id
  LOOP
    IF line.current_product IS NULL OR line.quantity IS NULL OR line.quantity < 0
      OR line.free_quantity IS NULL OR line.free_quantity < 0 OR line.quantity::bigint + line.free_quantity NOT BETWEEN 1 AND 2147483647
      OR line.unit_cost IS NULL OR NOT (line.unit_cost >= 0 AND line.unit_cost < 10000000000)
      OR round(line.unit_cost, 3) <> line.unit_cost OR line.discount_percent IS NULL
      OR NOT (line.discount_percent BETWEEN 0 AND 100) OR round(line.discount_percent, 2) <> line.discount_percent
      OR line.vat_amount IS NULL OR NOT (line.vat_amount >= 0 AND line.vat_amount < 1000000000000)
      OR round(line.vat_amount, 2) <> line.vat_amount
      OR (line.gross_amount IS NOT NULL AND (
        line.gross_amount < 0 OR line.gross_amount >= 1000000000000 OR round(line.gross_amount, 2) <> line.gross_amount
        OR line.quantity < 1 OR line.free_quantity <> 0 OR line.discount_percent <> 0
        OR line.unit_cost * 1000 IS DISTINCT FROM
          div(line.gross_amount * 2000 + line.quantity, nullif(line.quantity, 0)::numeric * 2)
      )) THEN
      RAISE EXCEPTION 'Check the product quantities and amounts';
    END IF;
    subtotal := subtotal + line.gross - round(line.gross * line.discount_percent / 100, 2);
  END LOOP;

  total := subtotal - header.invoice_discount + header.other_cost;
  IF header.invoice_discount > subtotal OR (subtotal = 0 AND header.other_cost > 0) OR total >= 1000000000000 THEN
    RAISE EXCEPTION 'Check the invoice discount, other costs and total';
  END IF;

  saved_grn := public.reserve_purchase_grn_number(p_id, header.received_date);
  PERFORM public.save_purchase_grn_draft(p_id, p_expected_revision, p_data);
  UPDATE public.purchase_grn_drafts
  SET saved_invoice = jsonb_build_object('grn', saved_grn, 'invoice', p_invoice, 'items', p_items, 'total', total),
    revision = revision + 1, updated_at = now()
  WHERE id = p_id;
  RETURN saved_grn;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'This supplier invoice number is already saved';
END;
$$;

CREATE FUNCTION public.process_saved_purchase_invoice(p_id uuid, p_expected_revision integer, p_receive_stock boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  draft public.purchase_grn_drafts%ROWTYPE;
  saved_grn text;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_expected_revision IS NULL OR p_receive_stock IS NULL THEN
    RAISE EXCEPTION 'Select a saved invoice';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  SELECT * INTO draft FROM public.purchase_grn_drafts WHERE id = p_id AND created_by = auth.uid();
  IF NOT FOUND THEN
    IF p_receive_stock THEN
      SELECT book_number INTO saved_grn FROM public.supplier_invoices
      WHERE id = p_id AND created_by = auth.uid() AND order_id IS NULL;
      IF FOUND THEN RETURN saved_grn; END IF;
    END IF;
    RAISE EXCEPTION 'Saved invoice unavailable' USING ERRCODE = '42501';
  END IF;
  IF NOT p_receive_stock AND draft.saved_invoice IS NULL AND draft.revision = p_expected_revision + 1 THEN
    RETURN NULL;
  END IF;
  IF draft.saved_invoice IS NULL OR draft.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'This invoice changed. Reopen it from Saved invoices.' USING ERRCODE = '40001';
  END IF;

  IF p_receive_stock THEN
    saved_grn := public.receive_numbered_purchase_grn(p_id, draft.saved_invoice->'invoice', draft.saved_invoice->'items');
    DELETE FROM public.purchase_grn_drafts WHERE id = p_id;
    RETURN saved_grn;
  END IF;

  UPDATE public.purchase_grn_drafts SET saved_invoice = NULL, revision = revision + 1, updated_at = now() WHERE id = p_id;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.save_purchase_grn_invoice(uuid, integer, jsonb, jsonb, jsonb),
  public.process_saved_purchase_invoice(uuid, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_purchase_grn_invoice(uuid, integer, jsonb, jsonb, jsonb),
  public.process_saved_purchase_invoice(uuid, integer, boolean) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
