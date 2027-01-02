BEGIN;

ALTER TABLE public.supplier_invoices
  ADD COLUMN purchase_form_data jsonb,
  ADD COLUMN purchase_form_revision integer;

DO $migration$
DECLARE
  patch record;
  definition text;
BEGIN
  FOR patch IN SELECT * FROM (VALUES
    ('public.update_supplier_invoice_details(uuid,jsonb,jsonb)'::regprocedure,
      'IF NOT FOUND THEN RAISE EXCEPTION ''Supplier invoice not found''; END IF;',
      'IF NOT FOUND THEN RAISE EXCEPTION ''Supplier invoice not found''; END IF;
  IF invoice.order_id IS NULL THEN RAISE EXCEPTION ''Unpublish this GRN before editing it''; END IF;'),
    ('public.update_supplier_invoice_items(uuid,uuid,integer,jsonb,numeric,numeric,boolean)'::regprocedure,
      'IF NOT FOUND THEN RAISE EXCEPTION ''Supplier invoice not found''; END IF;',
      'IF NOT FOUND THEN RAISE EXCEPTION ''Supplier invoice not found''; END IF;
  IF invoice.order_id IS NULL THEN RAISE EXCEPTION ''Unpublish this GRN before editing it''; END IF;'),
    ('public.save_purchase_grn_invoice(uuid,integer,jsonb,jsonb,jsonb)'::regprocedure,
      'subtotal numeric := 0;', 'subtotal numeric := 0;
  calculated_vat numeric := 0;'),
    ('public.save_purchase_grn_invoice(uuid,integer,jsonb,jsonb,jsonb)'::regprocedure,
      'OR header.prices_include_vat IS DISTINCT FROM true', 'OR header.prices_include_vat IS NULL'),
    ('public.save_purchase_grn_invoice(uuid,integer,jsonb,jsonb,jsonb)'::regprocedure,
      'OR line.quantity < 1 OR line.free_quantity <> 0 OR line.discount_percent <> 0', 'OR line.quantity < 1'),
    ('public.save_purchase_grn_invoice(uuid,integer,jsonb,jsonb,jsonb)'::regprocedure,
      'subtotal := subtotal + line.gross', 'calculated_vat := calculated_vat + line.vat_amount;
    subtotal := subtotal + line.gross'),
    ('public.save_purchase_grn_invoice(uuid,integer,jsonb,jsonb,jsonb)'::regprocedure,
      'total := subtotal - header.invoice_discount + header.other_cost;',
      'total := subtotal - header.invoice_discount + header.other_cost + CASE WHEN header.prices_include_vat THEN 0 ELSE calculated_vat END;'),
    ('public.receive_direct_purchase_grn(uuid,jsonb,jsonb)'::regprocedure,
      'OR item.quantity < 1 OR item.free_quantity <> 0 OR item.discount_percent <> 0', 'OR item.quantity < 1'),
    ('public.process_saved_purchase_invoice(uuid,integer,boolean)'::regprocedure,
      'saved_grn := public.receive_numbered_purchase_grn',
      'PERFORM set_config(''app.publishing_saved_grn'', p_id::text, true);
    saved_grn := public.receive_numbered_purchase_grn'),
    ('public.process_saved_purchase_invoice(uuid,integer,boolean)'::regprocedure,
      'DELETE FROM public.purchase_grn_drafts WHERE id = p_id;',
      'PERFORM set_config(''app.publishing_saved_grn'', '''', true);
    DELETE FROM public.purchase_grn_drafts WHERE id = p_id;'),
    ('public.check_purchase_grn_reservation()'::regprocedure,
      'IF NEW.order_id IS NULL AND v_prefix IS NOT NULL THEN', 'IF NEW.order_id IS NULL THEN'),
    ('public.check_purchase_grn_reservation()'::regprocedure,
      'hashtextextended(v_prefix, 0)', 'hashtextextended(coalesce(v_prefix, v_number), 0)'),
    ('public.reserve_purchase_grn_number(uuid,date)'::regprocedure,
      'INSERT INTO public.purchase_grn_daily_numbers AS daily',
      'SELECT greatest(v_number, coalesce(max(substring(lower(grn_number) FROM
    (''^'' || lower(v_prefix) || ''([0-9]{3,})$''))::numeric), 0) + 1)
  INTO v_number FROM public.purchase_grn_number_reservations
  WHERE lower(grn_number) LIKE lower(v_prefix) || ''%'';

  INSERT INTO public.purchase_grn_daily_numbers AS daily')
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

CREATE FUNCTION public.assert_purchase_printed_amounts(p_data jsonb, p_snapshot jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  printed_input text := btrim(coalesce(p_data->>'printedTotal', ''));
  printed_total numeric;
  printed_vat numeric;
  calculated_vat numeric;
BEGIN
  IF printed_input = '' THEN RETURN; END IF;
  IF printed_input !~ '^([0-9]+([.][0-9]{0,2})?|[.][0-9]{1,2})$' THEN
    RAISE EXCEPTION 'Enter a valid printed invoice total';
  END IF;
  printed_total := printed_input::numeric;
  printed_vat := round(printed_total * 18 / 118, 2);
  SELECT coalesce(sum((item->>'vat_amount')::numeric), 0)
  INTO calculated_vat FROM jsonb_array_elements(p_snapshot->'items') AS lines(item);
  IF printed_total IS DISTINCT FROM (p_snapshot->>'total')::numeric OR printed_vat IS DISTINCT FROM calculated_vat THEN
    RAISE EXCEPTION 'The printed invoice total and VAT must match the calculated amounts';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_saved_purchase_printed_amounts()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  -- Unpublishing restores the recorded invoice before removing it from the register.
  IF TG_OP = 'INSERT' AND EXISTS (
    SELECT 1 FROM public.supplier_invoices WHERE id = NEW.id AND order_id IS NULL AND book_number = NEW.saved_invoice->>'grn'
  ) THEN RETURN NEW; END IF;
  PERFORM public.assert_purchase_printed_amounts(NEW.data, NEW.saved_invoice);
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.capture_published_purchase_form()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  draft public.purchase_grn_drafts%ROWTYPE;
BEGIN
  IF NEW.order_id IS NOT NULL THEN RETURN NEW; END IF;
  SELECT * INTO draft FROM public.purchase_grn_drafts WHERE id = NEW.id AND saved_invoice IS NOT NULL;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF current_setting('app.publishing_saved_grn', true) IS DISTINCT FROM NEW.id::text OR draft.created_by IS DISTINCT FROM NEW.created_by
    OR NEW.grn_request->'invoice' IS DISTINCT FROM (draft.saved_invoice->'invoice' || jsonb_build_object('grn_number', draft.saved_invoice->>'grn'))
    OR NEW.grn_request->'items' IS DISTINCT FROM draft.saved_invoice->'items' THEN
    RAISE EXCEPTION 'Publish this GRN from Saved invoices';
  END IF;
  PERFORM public.assert_purchase_printed_amounts(draft.data, draft.saved_invoice);
  NEW.purchase_form_data := draft.data;
  NEW.purchase_form_revision := draft.revision;
  RETURN NEW;
END;
$$;

CREATE TRIGGER capture_published_purchase_form
BEFORE INSERT ON public.supplier_invoices
FOR EACH ROW EXECUTE FUNCTION public.capture_published_purchase_form();

CREATE FUNCTION public.unpublish_purchase_grn(p_id uuid, p_expected_published_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  actor uuid := auth.uid();
  invoice public.supplier_invoices%ROWTYPE;
  receipt public.purchase_receipts%ROWTYPE;
  form_data jsonb;
  form_lines jsonb;
  receipt_items jsonb;
  restored jsonb;
  grn text;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_expected_published_at IS NULL THEN RAISE EXCEPTION 'Select a published GRN'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('tax-workspace', 0));
  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  SELECT * INTO invoice FROM public.supplier_invoices WHERE id = p_id AND order_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    SELECT to_jsonb(draft) INTO restored FROM public.purchase_grn_drafts draft
    WHERE id = p_id AND created_by = actor AND saved_invoice IS NOT NULL;
    IF FOUND THEN RETURN restored; END IF;
    RAISE EXCEPTION 'Published GRN unavailable' USING ERRCODE = '40001';
  END IF;
  IF invoice.created_at IS DISTINCT FROM p_expected_published_at THEN
    RAISE EXCEPTION 'This GRN was republished. Reopen it before unpublishing.' USING ERRCODE = '40001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_invoice_payments WHERE invoice_id = p_id) THEN
    RAISE EXCEPTION 'This invoice has a recorded supplier payment and cannot be unpublished';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tax_register_documents WHERE supplier_invoice_id = p_id) THEN
    RAISE EXCEPTION 'This invoice is posted to the tax register and cannot be unpublished';
  END IF;
  SELECT * INTO receipt FROM public.purchase_receipts WHERE id = p_id AND managed_by_invoice FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'The GRN has no linked stock receipt'; END IF;

  IF NOT EXISTS (SELECT 1 FROM public.purchases WHERE receipt_id = p_id) OR EXISTS (
    SELECT 1 FROM (SELECT product_id, quantity FROM public.purchases WHERE receipt_id = p_id) received
    FULL JOIN (SELECT product_id, quantity::bigint + free_quantity AS quantity
      FROM public.supplier_invoice_lines WHERE invoice_id = p_id) line USING (product_id)
    WHERE received.quantity IS DISTINCT FROM line.quantity
  ) THEN
    RAISE EXCEPTION 'The invoice quantities do not match its stock receipt';
  END IF;
  PERFORM product.id FROM public.products product JOIN public.purchases purchase ON purchase.product_id = product.id
  WHERE purchase.receipt_id = p_id ORDER BY product.id FOR UPDATE OF product;
  IF EXISTS (SELECT 1 FROM public.purchases purchase JOIN public.products product ON product.id = purchase.product_id
    WHERE purchase.receipt_id = p_id AND coalesce(product.current_stock, 0) < purchase.quantity) THEN
    RAISE EXCEPTION 'There is insufficient stock to reverse this GRN';
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
    'product_id', line.product_id, 'quantity', line.quantity, 'free_quantity', line.free_quantity,
    'unit_cost', line.unit_cost::text, 'discount_percent', line.discount_percent::text, 'vat_amount', line.vat_amount::text
  ) || CASE WHEN line.gross_amount IS NULL THEN '{}'::jsonb
    ELSE jsonb_build_object('gross_amount', line.gross_amount::text) END
    ORDER BY line.line_position NULLS LAST, line.product_id),
  jsonb_agg(jsonb_build_object(
    'product', jsonb_build_object('id', product.id, 'name', product.name, 'sku', product.sku, 'barcode', product.barcode, 'price', product.price),
    'quantity', line.quantity::text, 'free', line.free_quantity::text, 'unitCost', line.unit_cost::text,
    'discount', line.discount_percent::text, 'vat', line.vat_amount::text
  ) || CASE WHEN line.gross_amount IS NULL THEN '{}'::jsonb
    ELSE jsonb_build_object('lineTotal', line.gross_amount::text) END ORDER BY line.line_position NULLS LAST, line.product_id)
  INTO receipt_items, form_lines
  FROM public.supplier_invoice_lines line JOIN public.products product ON product.id = line.product_id
  WHERE line.invoice_id = p_id;

  form_data := invoice.purchase_form_data;
  IF form_data IS NULL THEN
    SELECT jsonb_build_object(
      'supplierId', invoice.supplier_id, 'supplierName', supplier.name, 'lines', form_lines,
      'invoiceNumber', invoice.invoice_number, 'invoiceDate', invoice.invoice_date, 'receivedDate', invoice.received_date,
      'dueDate', coalesce(invoice.due_date::text, ''), 'terms', invoice.payment_terms, 'remarks', coalesce(invoice.remarks, ''),
      'comments', coalesce(invoice.comments, ''), 'invoiceDiscount', invoice.invoice_discount::text,
      'otherCost', invoice.other_cost::text, 'printedTotal', '', 'printedVat', '', 'pricesIncludeVat', invoice.prices_include_vat
    ) INTO STRICT form_data FROM public.suppliers supplier WHERE supplier.id = invoice.supplier_id;
  END IF;

  grn := btrim(invoice.book_number);
  UPDATE public.purchase_grn_number_reservations SET created_by = actor WHERE receipt_id = p_id;
  INSERT INTO public.purchase_grn_number_reservations (receipt_id, received_date, created_by, grn_number)
  VALUES (p_id, invoice.received_date, actor, grn)
  ON CONFLICT (receipt_id, received_date) DO UPDATE SET grn_number = EXCLUDED.grn_number;

  INSERT INTO public.purchase_grn_drafts (id, created_by, data, revision, saved_invoice)
  VALUES (p_id, actor, form_data, greatest(receipt.revision, coalesce(invoice.purchase_form_revision, 0)) + 1,
    jsonb_build_object('grn', grn, 'total', invoice.total_amount, 'items', receipt_items, 'invoice', jsonb_build_object(
      'supplier_id', invoice.supplier_id, 'invoice_number', invoice.invoice_number, 'received_date', invoice.received_date,
      'invoice_date', invoice.invoice_date, 'due_date', invoice.due_date, 'payment_terms', invoice.payment_terms,
      'remarks', coalesce(invoice.remarks, ''), 'comments', coalesce(invoice.comments, ''),
      'invoice_discount', invoice.invoice_discount::text, 'other_cost', invoice.other_cost::text,
      'prices_include_vat', invoice.prices_include_vat)))
  RETURNING to_jsonb(purchase_grn_drafts) INTO restored;

  PERFORM set_config('app.inventory_reason', 'Purchase unpublished', true);
  PERFORM set_config('app.inventory_reference', p_id::text, true);
  UPDATE public.products product SET current_stock = product.current_stock - purchase.quantity, updated_at = now()
  FROM public.purchases purchase WHERE purchase.receipt_id = p_id AND purchase.product_id = product.id;
  DELETE FROM public.supplier_invoice_lines WHERE invoice_id = p_id;
  DELETE FROM public.supplier_invoices WHERE id = p_id;
  DELETE FROM public.purchases WHERE receipt_id = p_id;
  DELETE FROM public.purchase_receipts WHERE id = p_id;
  RETURN restored;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_purchase_printed_amounts(jsonb, jsonb), public.capture_published_purchase_form(),
  public.unpublish_purchase_grn(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unpublish_purchase_grn(uuid, timestamptz) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
