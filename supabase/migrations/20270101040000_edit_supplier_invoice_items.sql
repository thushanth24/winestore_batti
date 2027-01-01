BEGIN;

ALTER FUNCTION public.save_purchase_receipt(uuid, uuid, integer, date, jsonb) RENAME TO save_purchase_receipt_internal;
REVOKE ALL ON FUNCTION public.save_purchase_receipt_internal(uuid, uuid, integer, date, jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.save_purchase_receipt(p_receipt_id uuid, p_request_id uuid, p_expected_revision integer,
  p_purchase_date date, p_items jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_receipt_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.purchase_receipts WHERE id = p_receipt_id AND managed_by_invoice) THEN
    RAISE EXCEPTION 'Edit the supplier invoice to change this receipt';
  END IF;
  RETURN public.save_purchase_receipt_internal(p_receipt_id, p_request_id, p_expected_revision, p_purchase_date, p_items);
END;
$$;
REVOKE ALL ON FUNCTION public.save_purchase_receipt(uuid, uuid, integer, date, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_purchase_receipt(uuid, uuid, integer, date, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_invoice_receipt_edit()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.managed_by_invoice AND (
    current_user <> (SELECT pg_get_userbyid(proowner) FROM pg_proc
      WHERE oid = 'public.save_purchase_receipt_internal(uuid,uuid,integer,date,jsonb)'::regprocedure)
    OR current_setting('app.supplier_invoice_receipt_edit', true) IS DISTINCT FROM OLD.id::text
  ) THEN
    RAISE EXCEPTION 'This receipt is linked to a supplier invoice';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.update_supplier_invoice_items(
  p_invoice_id uuid, p_request_id uuid, p_expected_revision integer,
  p_items jsonb, p_invoice_discount numeric, p_other_cost numeric
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  invoice public.supplier_invoices%ROWTYPE;
  receipt public.purchase_receipts%ROWTYPE;
  line_subtotal numeric;
  invoice_vat numeric;
  stock_items jsonb;
  received_items jsonb;
  order_changes jsonb;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_invoice_id IS NULL OR p_request_id IS NULL OR p_expected_revision IS NULL
    OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Select an invoice and enter its items';
  END IF;
  IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'An invoice must have between 1 and 200 items';
  END IF;
  IF p_invoice_discount IS NULL OR NOT (p_invoice_discount >= 0 AND p_invoice_discount < 1000000000000)
    OR p_other_cost IS NULL OR NOT (p_other_cost >= 0 AND p_other_cost < 1000000000000)
    OR round(p_invoice_discount, 2) <> p_invoice_discount OR round(p_other_cost, 2) <> p_other_cost THEN
    RAISE EXCEPTION 'Enter a valid invoice discount and other costs';
  END IF;

  -- Use the same lock order as tax posting and purchase-order receiving.
  PERFORM pg_advisory_xact_lock(hashtextextended('tax-workspace', 0));
  PERFORM id FROM public.supplier_purchase_orders
  WHERE id = (SELECT order_id FROM public.supplier_invoices WHERE id = p_invoice_id) FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_invoice_id::text, 0));
  SELECT * INTO invoice FROM public.supplier_invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice not found'; END IF;
  SELECT * INTO receipt FROM public.purchase_receipts WHERE id = p_invoice_id AND managed_by_invoice FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'The invoice has no linked stock receipt'; END IF;
  IF receipt.last_request_id = p_request_id THEN
    IF receipt.revision = p_expected_revision + 1 THEN RETURN; END IF;
    RAISE EXCEPTION 'This request ID has already been used for the receipt';
  END IF;
  IF receipt.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'The invoice items have changed. Refresh the register and reopen the invoice.' USING ERRCODE = '40001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tax_register_documents WHERE supplier_invoice_id = p_invoice_id) THEN
    RAISE EXCEPTION 'Invoice items are locked because the invoice has been posted to the tax register';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_items) AS item(product_id uuid, quantity integer, free_quantity integer,
      unit_cost numeric, discount_percent numeric, vat_amount numeric)
    LEFT JOIN public.products product ON product.id = item.product_id
    WHERE product.id IS NULL OR item.quantity IS NULL OR item.quantity < 0
      OR item.free_quantity IS NULL OR item.free_quantity < 0
      OR item.quantity::bigint + item.free_quantity NOT BETWEEN 1 AND 2147483647
      OR item.unit_cost IS NULL OR NOT (item.unit_cost >= 0 AND item.unit_cost < 10000000000)
      OR round(item.unit_cost, 3) <> item.unit_cost
      OR item.discount_percent IS NULL OR NOT (item.discount_percent BETWEEN 0 AND 100)
      OR round(item.discount_percent, 2) <> item.discount_percent
      OR item.vat_amount IS NULL OR NOT (item.vat_amount >= 0 AND item.vat_amount < 1000000000000)
      OR round(item.vat_amount, 2) <> item.vat_amount
      OR (invoice.order_id IS NULL AND product.supplier_id IS DISTINCT FROM invoice.supplier_id AND NOT EXISTS (
        SELECT 1 FROM public.supplier_invoice_lines line
        WHERE line.invoice_id = p_invoice_id AND line.product_id = item.product_id
      ))
  ) OR EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_items) AS item(product_id uuid)
    GROUP BY product_id HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Check the supplier products, quantities, costs, discounts and VAT. Enter each product once.';
  END IF;

  SELECT sum(gross - round(gross * discount_percent / 100, 2)), sum(vat_amount),
    jsonb_agg(jsonb_build_object('product_id', product_id, 'quantity', quantity + free_quantity) ORDER BY product_id)
  INTO line_subtotal, invoice_vat, stock_items
  FROM (
    SELECT item.*, round(quantity * unit_cost, 2) AS gross
    FROM jsonb_to_recordset(p_items) AS item(product_id uuid, quantity integer, free_quantity integer,
      unit_cost numeric, discount_percent numeric, vat_amount numeric)
  ) AS lines;
  IF p_invoice_discount > line_subtotal OR (line_subtotal = 0 AND p_other_cost > 0)
    OR line_subtotal - p_invoice_discount + p_other_cost + invoice_vat >= 1000000000000 THEN
    RAISE EXCEPTION 'Check the invoice discount, other costs and total';
  END IF;
  IF (SELECT coalesce(sum(amount), 0) FROM public.supplier_invoice_payments WHERE invoice_id = p_invoice_id)
    > line_subtotal - p_invoice_discount + p_other_cost + invoice_vat THEN
    RAISE EXCEPTION 'The revised invoice total cannot be lower than recorded payments';
  END IF;

  IF invoice.order_id IS NOT NULL THEN
    SELECT jsonb_agg(to_jsonb(changes)) INTO order_changes FROM (
      SELECT product_id, sum(units)::integer AS delta FROM (
        SELECT product_id, quantity AS units FROM jsonb_to_recordset(stock_items) AS item(product_id uuid, quantity integer)
        UNION ALL
        SELECT product_id, -(quantity + free_quantity) FROM public.supplier_invoice_lines WHERE invoice_id = p_invoice_id
      ) AS entries GROUP BY product_id
    ) changes;
    IF EXISTS (
      SELECT 1 FROM jsonb_to_recordset(order_changes) AS changes(product_id uuid, delta integer)
      LEFT JOIN public.supplier_purchase_order_lines line
        ON line.order_id = invoice.order_id AND line.product_id = changes.product_id
      WHERE line.product_id IS NULL OR line.received_quantity::bigint + changes.delta NOT BETWEEN 0 AND line.quantity
    ) THEN
      RAISE EXCEPTION 'The edited quantities must fit within the purchase order';
    END IF;
    UPDATE public.supplier_purchase_order_lines line SET received_quantity = line.received_quantity + changes.delta
    FROM jsonb_to_recordset(order_changes) AS changes(product_id uuid, delta integer)
    WHERE line.order_id = invoice.order_id AND line.product_id = changes.product_id AND changes.delta <> 0;
  END IF;

  SELECT jsonb_agg(jsonb_build_object('product_id', product_id, 'quantity', quantity) ORDER BY product_id)
  INTO received_items FROM public.purchases WHERE receipt_id = p_invoice_id;
  PERFORM set_config('app.supplier_invoice_receipt_edit', p_invoice_id::text, true);
  IF stock_items IS DISTINCT FROM received_items THEN
    PERFORM public.save_purchase_receipt_internal(p_invoice_id, p_request_id, p_expected_revision, receipt.purchase_date, stock_items);
  ELSE
    UPDATE public.purchase_receipts SET revision = revision + 1, last_request_id = p_request_id WHERE id = p_invoice_id;
  END IF;
  PERFORM set_config('app.supplier_invoice_receipt_edit', '', true);

  UPDATE public.supplier_invoices SET subtotal = line_subtotal - p_invoice_discount + p_other_cost, vat_total = invoice_vat,
    invoice_discount = p_invoice_discount, other_cost = p_other_cost WHERE id = p_invoice_id;

  DELETE FROM public.supplier_invoice_lines WHERE invoice_id = p_invoice_id;
  WITH entered AS (
    SELECT item.*, position, round(quantity * unit_cost, 2) AS gross
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS source(entry, position)
    CROSS JOIN LATERAL jsonb_to_record(entry) AS item(product_id uuid, quantity integer, free_quantity integer,
      unit_cost numeric, discount_percent numeric, vat_amount numeric)
  ), discounted AS (
    SELECT *, gross - round(gross * discount_percent / 100, 2) AS line_amount FROM entered
  ), cumulative AS (
    SELECT *, sum(line_amount) OVER (ORDER BY position) AS running_amount FROM discounted
  )
  INSERT INTO public.supplier_invoice_lines(invoice_id, product_id, quantity, free_quantity, unit_cost,
    discount_percent, vat_amount, net_amount, line_position)
  SELECT p_invoice_id, product_id, quantity, free_quantity, unit_cost, discount_percent, vat_amount,
    CASE WHEN line_subtotal = 0 THEN line_amount ELSE line_amount
      - (round(p_invoice_discount * running_amount / line_subtotal, 2)
        - round(p_invoice_discount * (running_amount - line_amount) / line_subtotal, 2))
      + (round(p_other_cost * running_amount / line_subtotal, 2)
        - round(p_other_cost * (running_amount - line_amount) / line_subtotal, 2))
    END, position::integer
  FROM cumulative;
END;
$$;

REVOKE ALL ON FUNCTION public.update_supplier_invoice_items(uuid, uuid, integer, jsonb, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_supplier_invoice_items(uuid, uuid, integer, jsonb, numeric, numeric) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
