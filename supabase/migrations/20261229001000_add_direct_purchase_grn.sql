ALTER TABLE public.supplier_invoices
  ALTER COLUMN order_id DROP NOT NULL,
  ADD COLUMN payment_terms text CHECK (payment_terms IN ('cash', 'credit')),
  ADD COLUMN remarks text,
  ADD COLUMN comments text,
  ADD COLUMN invoice_discount numeric(14,2) NOT NULL DEFAULT 0 CHECK (invoice_discount >= 0),
  ADD COLUMN other_cost numeric(14,2) NOT NULL DEFAULT 0 CHECK (other_cost >= 0),
  ADD COLUMN grn_request jsonb;

CREATE UNIQUE INDEX supplier_invoices_direct_grn_number_key
  ON public.supplier_invoices (lower(btrim(book_number)))
  WHERE order_id IS NULL;

ALTER TABLE public.supplier_invoice_lines
  ALTER COLUMN unit_cost TYPE numeric(13,3),
  DROP CONSTRAINT supplier_invoice_lines_quantity_check,
  ADD COLUMN free_quantity integer NOT NULL DEFAULT 0 CHECK (free_quantity >= 0),
  ADD COLUMN discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  ADD COLUMN net_amount numeric(14,2) CHECK (net_amount >= 0),
  ADD COLUMN line_position integer CHECK (line_position > 0),
  ADD CONSTRAINT supplier_invoice_lines_received_quantity_check
    CHECK (quantity >= 0 AND quantity::bigint + free_quantity BETWEEN 1 AND 2147483647);

CREATE FUNCTION public.receive_direct_purchase_grn(p_id uuid, p_invoice jsonb, p_items jsonb)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_header record;
  v_existing public.supplier_invoices%ROWTYPE;
  v_request jsonb;
  v_subtotal numeric;
  v_vat numeric;
  v_stock_items jsonb;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR jsonb_typeof(p_invoice) IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'GRN details and product lines are required';
  END IF;
  IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'A GRN must contain between 1 and 200 product lines';
  END IF;

  SELECT * INTO v_header
  FROM jsonb_to_record(p_invoice) AS h(supplier_id uuid, grn_number text, invoice_number text,
    invoice_date date, received_date date, due_date date, payment_terms text, remarks text, comments text,
    invoice_discount numeric, other_cost numeric);
  IF v_header.supplier_id IS NULL OR char_length(btrim(coalesce(v_header.grn_number, ''))) NOT BETWEEN 1 AND 80
    OR char_length(btrim(coalesce(v_header.invoice_number, ''))) NOT BETWEEN 1 AND 80
    OR v_header.received_date IS NULL OR v_header.invoice_date IS NULL
    OR greatest(v_header.received_date, v_header.invoice_date) > (now() AT TIME ZONE 'Asia/Colombo')::date
    OR v_header.due_date < v_header.invoice_date
    OR v_header.payment_terms IS NULL OR v_header.payment_terms NOT IN ('cash', 'credit')
    OR char_length(v_header.remarks) > 500 OR char_length(v_header.comments) > 2000
    OR v_header.invoice_discount IS NULL OR NOT (v_header.invoice_discount >= 0 AND v_header.invoice_discount < 1000000000000)
    OR v_header.other_cost IS NULL OR NOT (v_header.other_cost >= 0 AND v_header.other_cost < 1000000000000)
    OR round(v_header.invoice_discount, 2) <> v_header.invoice_discount
    OR round(v_header.other_cost, 2) <> v_header.other_cost THEN
    RAISE EXCEPTION 'Check the supplier, GRN and invoice numbers, dates, payment terms and amounts';
  END IF;

  v_request := jsonb_build_object('invoice', p_invoice, 'items', p_items);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  SELECT * INTO v_existing FROM public.supplier_invoices WHERE id = p_id;
  IF FOUND THEN
    IF v_existing.grn_request = v_request AND v_existing.created_by = auth.uid() THEN RETURN p_id; END IF;
    RAISE EXCEPTION 'This receipt ID already belongs to another invoice';
  END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_invoices WHERE order_id IS NULL
       AND lower(btrim(book_number)) = lower(btrim(v_header.grn_number))) THEN
    RAISE EXCEPTION 'This GRN number has already been received';
  END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_invoices WHERE supplier_id = v_header.supplier_id
       AND lower(btrim(invoice_number)) = lower(btrim(v_header.invoice_number))) THEN
    RAISE EXCEPTION 'This supplier invoice number has already been received';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_items) AS item(product_id uuid, quantity integer, free_quantity integer,
      unit_cost numeric, discount_percent numeric, vat_amount numeric)
    LEFT JOIN public.products p ON p.id = item.product_id
    WHERE p.id IS NULL OR item.quantity IS NULL OR item.quantity < 0 OR item.free_quantity IS NULL OR item.free_quantity < 0
      OR item.quantity::bigint + item.free_quantity NOT BETWEEN 1 AND 2147483647
      OR item.unit_cost IS NULL OR NOT (item.unit_cost >= 0 AND item.unit_cost < 10000000000)
      OR round(item.unit_cost, 3) <> item.unit_cost
      OR item.discount_percent IS NULL OR NOT (item.discount_percent BETWEEN 0 AND 100)
      OR round(item.discount_percent, 2) <> item.discount_percent
      OR item.vat_amount IS NULL OR NOT (item.vat_amount >= 0 AND item.vat_amount < 1000000000000)
      OR round(item.vat_amount, 2) <> item.vat_amount
  ) OR EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_items) AS item(product_id uuid)
    GROUP BY product_id HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Check quantities, unit costs, line discounts and VAT. Each product may appear once';
  END IF;

  SELECT sum(gross - round(gross * discount_percent / 100, 2)), sum(vat_amount),
    jsonb_agg(jsonb_build_object('product_id', product_id, 'quantity', quantity + free_quantity))
  INTO v_subtotal, v_vat, v_stock_items
  FROM (
    SELECT item.*, round(quantity * unit_cost, 2) AS gross
    FROM jsonb_to_recordset(p_items) AS item(product_id uuid, quantity integer, free_quantity integer,
      unit_cost numeric, discount_percent numeric, vat_amount numeric)
  ) AS lines;
  IF v_header.invoice_discount > v_subtotal OR (v_subtotal = 0 AND v_header.other_cost > 0) THEN
    RAISE EXCEPTION 'The invoice discount exceeds the line subtotal or there is no line amount to allocate other costs';
  END IF;
  IF v_subtotal - v_header.invoice_discount + v_header.other_cost + v_vat >= 1000000000000 THEN
    RAISE EXCEPTION 'The invoice total exceeds the supported amount';
  END IF;
  IF EXISTS (SELECT 1 FROM public.purchase_receipts WHERE id = p_id) THEN
    RAISE EXCEPTION 'This receipt ID is already in use';
  END IF;

  PERFORM public.save_purchase_receipt(p_id, p_id, NULL, v_header.received_date, v_stock_items);
  UPDATE public.purchase_receipts SET managed_by_invoice = true WHERE id = p_id;
  INSERT INTO public.supplier_invoices(id, supplier_id, book_number, invoice_number, invoice_date,
    received_date, due_date, subtotal, vat_total, created_by, payment_terms, remarks, comments,
    invoice_discount, other_cost, grn_request)
  VALUES (p_id, v_header.supplier_id, btrim(v_header.grn_number), btrim(v_header.invoice_number),
    v_header.invoice_date, v_header.received_date, v_header.due_date,
    v_subtotal - v_header.invoice_discount + v_header.other_cost, v_vat, auth.uid(),
    v_header.payment_terms, nullif(btrim(v_header.remarks), ''), nullif(btrim(v_header.comments), ''),
    v_header.invoice_discount, v_header.other_cost, v_request);

  -- Allocate invoice-level adjustments to the lines. Cumulative rounding
  -- keeps the saved line amounts equal to the invoice subtotal to the cent.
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
  SELECT p_id, product_id, quantity, free_quantity, unit_cost, discount_percent, vat_amount,
    CASE WHEN v_subtotal = 0 THEN line_amount ELSE line_amount
      - (round(v_header.invoice_discount * running_amount / v_subtotal, 2)
        - round(v_header.invoice_discount * (running_amount - line_amount) / v_subtotal, 2))
      + (round(v_header.other_cost * running_amount / v_subtotal, 2)
        - round(v_header.other_cost * (running_amount - line_amount) / v_subtotal, 2))
    END, position::integer
  FROM cumulative;
  RETURN p_id;
EXCEPTION WHEN unique_violation THEN
  IF EXISTS (SELECT 1 FROM public.supplier_invoices WHERE order_id IS NULL
       AND lower(btrim(book_number)) = lower(btrim(v_header.grn_number))) THEN
    RAISE EXCEPTION 'This GRN number has already been received';
  END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_invoices WHERE supplier_id = v_header.supplier_id
       AND lower(btrim(invoice_number)) = lower(btrim(v_header.invoice_number))) THEN
    RAISE EXCEPTION 'This supplier invoice number has already been received';
  END IF;
  RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.receive_direct_purchase_grn(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.receive_direct_purchase_grn(uuid, jsonb, jsonb) TO authenticated;

-- Direct GRN lines include their allocated invoice-level adjustments.
CREATE OR REPLACE FUNCTION public.post_tax_register_document(
  p_id uuid, p_kind text, p_date date, p_reference text,
  p_source uuid DEFAULT NULL, p_original uuid DEFAULT NULL,
  p_claim_vat numeric DEFAULT 0, p_note text DEFAULT '', p_line_items jsonb DEFAULT '[]'
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_document public.tax_register_documents%ROWTYPE;
  v_original public.tax_register_documents%ROWTYPE;
  v_purchase public.supplier_invoices%ROWTYPE;
  v_sale public.sale_transactions%ROWTYPE;
  v_rule public.tax_workspace_rules%ROWTYPE;
  v_item record;
  v_line public.tax_register_lines%ROWTYPE;
  v_request jsonb;
  v_supplier text;
  v_direction text;
  v_sign integer;
  v_gross numeric;
  v_price numeric;
  v_discount numeric;
  v_seen numeric := 0;
  v_allocated numeric := 0;
  v_vat numeric;
  v_net numeric;
  v_turnover numeric;
  v_treatment text;
  v_adjustment_vat numeric := 0;
  v_remaining_net numeric;
  v_remaining_vat numeric;
  v_remaining_claim numeric;
BEGIN
  IF NOT public.can_manage_tax_workspace() THEN RAISE EXCEPTION 'Tax workspace access is restricted' USING ERRCODE = '42501'; END IF;
  IF p_id IS NULL OR p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date
    OR COALESCE(btrim(p_reference), '') = '' OR length(p_reference) > 160
    OR p_kind IS NULL OR p_kind NOT IN ('purchase', 'sale', 'return', 'credit_note', 'debit_note')
    OR p_claim_vat IS NULL OR NOT (p_claim_vat >= 0 AND p_claim_vat < 1000000000000 AND round(p_claim_vat, 2) = p_claim_vat) THEN
    RAISE EXCEPTION 'Enter a valid date, reference and VAT amount';
  END IF;
  v_request := jsonb_build_array(p_kind, p_date, btrim(p_reference), p_source, p_original, p_claim_vat, btrim(p_note), p_line_items);
  PERFORM pg_advisory_xact_lock(hashtextextended('tax-workspace', 0));
  SELECT * INTO v_document FROM public.tax_register_documents WHERE id = p_id;
  IF FOUND THEN
    IF v_document.request = v_request THEN RETURN p_id; END IF;
    RAISE EXCEPTION 'This reference has changed since the previous posting attempt';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tax_filing_months WHERE filing_month >= date_trunc('month', p_date)::date) THEN
    RAISE EXCEPTION 'That tax month is already filed or predates a filed month';
  END IF;

  IF p_kind = 'purchase' THEN
    SELECT * INTO v_purchase FROM public.supplier_invoices WHERE id = p_source;
    IF NOT FOUND OR p_date < v_purchase.invoice_date OR p_claim_vat > v_purchase.vat_total THEN
      RAISE EXCEPTION 'Select a supplier invoice and enter eligible VAT within its invoiced VAT';
    END IF;
    SELECT name INTO v_supplier FROM public.suppliers WHERE id = v_purchase.supplier_id;
    INSERT INTO public.tax_register_documents
      (id,tax_date,direction,kind,reference,counterparty,supplier_invoice_id,claim_vat,note,created_by,request)
    VALUES (p_id,p_date,'input',p_kind,btrim(p_reference),v_supplier,p_source,p_claim_vat,COALESCE(btrim(p_note),''),auth.uid(),v_request);
    INSERT INTO public.tax_register_lines (document_id,product_id,description,quantity,vat_treatment,net_amount,vat_amount)
    SELECT p_id,l.product_id,p.name,l.quantity,
      CASE WHEN l.vat_amount > 0 THEN 'taxable' ELSE COALESCE(c.vat_treatment, 'unclassified') END,
      coalesce(l.net_amount, round(l.quantity * l.unit_cost,2)),l.vat_amount
    FROM public.supplier_invoice_lines l JOIN public.products p ON p.id = l.product_id
    LEFT JOIN LATERAL (
      SELECT vat_treatment FROM public.tax_product_classifications
      WHERE product_id = l.product_id AND effective_from <= v_purchase.invoice_date
      ORDER BY effective_from DESC, created_at DESC, id DESC LIMIT 1
    ) c ON true WHERE l.invoice_id = p_source;
    IF NOT FOUND THEN RAISE EXCEPTION 'This supplier invoice has no lines'; END IF;
  ELSIF p_kind = 'sale' THEN
    SELECT * INTO v_sale FROM public.sale_transactions WHERE id = p_source AND status = 'completed' AND kind IN ('sale', 'exchange');
    IF NOT FOUND OR p_date <> v_sale.sale_date THEN RAISE EXCEPTION 'Select a completed POS sale on its business date'; END IF;
    SELECT * INTO v_rule FROM public.tax_workspace_rules WHERE effective_from <= p_date
    ORDER BY effective_from DESC, created_at DESC, id DESC LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'Configure a tax rule effective on this sale date'; END IF;
    SELECT sum(abs(quantity) * unit_price) INTO v_gross FROM public.sale_transaction_items
    WHERE transaction_id = p_source AND line_type = 'sale';
    IF v_gross IS NULL OR v_gross <= 0 THEN RAISE EXCEPTION 'This POS sale has no positive sales lines'; END IF;
    IF COALESCE(v_sale.bottle_credit, 0) <> 0 AND COALESCE(btrim(p_note), '') = '' THEN
      RAISE EXCEPTION 'Review the bottle credit and record the basis for treating it as settlement';
    END IF;
    v_discount := COALESCE(v_sale.discount_amount, 0);
    IF v_discount < 0 OR v_discount > v_gross THEN RAISE EXCEPTION 'Sale discount exceeds the item value'; END IF;
    INSERT INTO public.tax_register_documents (id,tax_date,direction,kind,reference,pos_transaction_id,note,created_by,request)
    VALUES (p_id,p_date,'output',p_kind,btrim(p_reference),p_source,COALESCE(btrim(p_note),''),auth.uid(),v_request);
    FOR v_item IN
      SELECT l.product_id,p.name,abs(l.quantity) AS quantity,abs(l.quantity) * l.unit_price AS gross,
        c.vat_treatment,c.sscl_applicable
      FROM public.sale_transaction_items l LEFT JOIN public.products p ON p.id = l.product_id
      LEFT JOIN LATERAL (
        SELECT vat_treatment,sscl_applicable FROM public.tax_product_classifications
        WHERE product_id = l.product_id AND effective_from <= p_date
        ORDER BY effective_from DESC, created_at DESC, id DESC LIMIT 1
      ) c ON true WHERE l.transaction_id = p_source AND l.line_type = 'sale' ORDER BY l.id
    LOOP
      IF v_item.vat_treatment IS NULL THEN
        RAISE EXCEPTION 'Set the tax treatment for % before posting', COALESCE(v_item.name, 'an uncatalogued product');
      END IF;
      v_seen := v_seen + v_item.gross;
      v_price := v_item.gross - (round(v_discount * v_seen / v_gross,2) - v_allocated);
      v_allocated := round(v_discount * v_seen / v_gross,2);
      v_vat := CASE WHEN v_item.vat_treatment <> 'taxable' THEN 0 WHEN v_rule.pos_vat_inclusive
        THEN round(v_price * v_rule.vat_rate / (100 + v_rule.vat_rate),2)
        ELSE round(v_price * v_rule.vat_rate / 100,2) END;
      v_net := v_price - CASE WHEN v_rule.pos_vat_inclusive THEN v_vat ELSE 0 END;
      v_turnover := CASE WHEN v_item.sscl_applicable THEN v_net * v_rule.sscl_turnover_share / 100 ELSE 0 END;
      INSERT INTO public.tax_register_lines
        (document_id,product_id,description,quantity,vat_treatment,net_amount,vat_amount,sscl_applicable,sscl_turnover,sscl_amount,rule_id)
      VALUES (p_id,v_item.product_id,v_item.name,v_item.quantity,v_item.vat_treatment,v_net,v_vat,
        v_item.sscl_applicable,v_turnover,v_turnover * v_rule.sscl_rate / 100,v_rule.id);
    END LOOP;
  ELSE
    SELECT * INTO v_original FROM public.tax_register_documents WHERE id = p_original AND original_id IS NULL;
    IF NOT FOUND OR p_date < v_original.tax_date OR COALESCE(btrim(p_note),'') = '' THEN
      RAISE EXCEPTION 'An original registered invoice, a later date and an adjustment reason are required';
    END IF;
    IF jsonb_typeof(p_line_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_line_items) = 0 THEN
      RAISE EXCEPTION 'Enter at least one adjustment line';
    END IF;
    IF p_source IS NOT NULL THEN
      SELECT * INTO v_sale FROM public.sale_transactions WHERE id = p_source AND status = 'completed'
        AND kind IN ('return','exchange','reversal');
      IF NOT FOUND OR v_original.direction <> 'output' OR p_date <> v_sale.sale_date THEN
        RAISE EXCEPTION 'Select a completed POS return, exchange or reversal on its business date';
      END IF;
      IF v_sale.kind = 'reversal' AND NOT EXISTS (
        SELECT 1 FROM public.transaction_corrections WHERE reversal_transaction_id = p_source
          AND original_transaction_id = v_original.pos_transaction_id
      ) THEN RAISE EXCEPTION 'The POS reversal is linked to a different original sale'; END IF;
      IF v_sale.kind <> 'reversal' AND p_kind NOT IN ('return','credit_note') THEN
        RAISE EXCEPTION 'POS returns must reduce the original invoice';
      END IF;
    END IF;
    v_direction := v_original.direction;
    v_sign := CASE WHEN p_kind = 'debit_note' THEN 1 ELSE -1 END;
    INSERT INTO public.tax_register_documents
      (id,tax_date,direction,kind,reference,counterparty,pos_transaction_id,original_id,note,created_by,request)
    VALUES (p_id,p_date,v_direction,p_kind,btrim(p_reference),v_original.counterparty,p_source,p_original,btrim(p_note),auth.uid(),v_request);
    FOR v_item IN SELECT * FROM jsonb_to_recordset(p_line_items) AS item(line_id uuid, net numeric, vat numeric, treatment text) LOOP
      SELECT * INTO v_line FROM public.tax_register_lines WHERE id = v_item.line_id AND document_id = p_original;
      IF NOT FOUND THEN RAISE EXCEPTION 'Select a line on the original invoice'; END IF;
      v_treatment := COALESCE(v_item.treatment, v_line.vat_treatment);
      IF v_item.net IS NULL OR v_item.vat IS NULL
        OR NOT (v_item.net >= 0 AND v_item.vat >= 0 AND v_item.net + v_item.vat > 0
          AND v_item.net = round(v_item.net,2) AND v_item.vat = round(v_item.vat,2))
        OR v_treatment NOT IN ('taxable','exempt','zero_rated','unclassified')
        OR (v_sign = -1 AND v_treatment <> v_line.vat_treatment)
        OR (v_treatment IN ('exempt','zero_rated') AND v_item.vat <> 0) THEN
        RAISE EXCEPTION 'Enter valid amounts for a line on the original invoice';
      END IF;
      IF p_source IS NOT NULL AND v_sale.kind <> 'reversal' AND NOT EXISTS (
        SELECT 1 FROM public.sale_transaction_items WHERE transaction_id = p_source
          AND line_type = 'return' AND product_id = v_line.product_id
      ) THEN RAISE EXCEPTION 'An adjusted product is missing from the linked POS return'; END IF;
      SELECT v_line.net_amount + COALESCE(sum(net_amount),0), v_line.vat_amount + COALESCE(sum(vat_amount),0)
      INTO v_remaining_net,v_remaining_vat FROM public.tax_register_lines WHERE original_line_id = v_line.id;
      IF v_sign = -1 AND (v_item.net > v_remaining_net OR v_item.vat > v_remaining_vat) THEN
        RAISE EXCEPTION 'Credit exceeds the remaining value of the original line';
      END IF;
      v_adjustment_vat := v_adjustment_vat + v_item.vat;
      SELECT * INTO v_rule FROM public.tax_workspace_rules WHERE id = v_line.rule_id;
      v_turnover := CASE WHEN v_line.sscl_applicable AND v_rule.id IS NOT NULL
        THEN v_item.net * v_rule.sscl_turnover_share / 100 ELSE 0 END;
      INSERT INTO public.tax_register_lines
        (document_id,original_line_id,product_id,description,vat_treatment,net_amount,vat_amount,sscl_applicable,sscl_turnover,sscl_amount,rule_id)
      VALUES (p_id,v_line.id,v_line.product_id,v_line.description,v_treatment,v_sign*v_item.net,
        v_sign*v_item.vat,v_line.sscl_applicable,v_sign*v_turnover,v_sign*v_turnover*COALESCE(v_rule.sscl_rate,0)/100,v_line.rule_id);
    END LOOP;
    IF v_direction = 'input' THEN
      SELECT v_original.claim_vat + COALESCE(sum(claim_vat),0) INTO v_remaining_claim
      FROM public.tax_register_documents WHERE original_id = p_original;
      IF p_claim_vat > v_adjustment_vat OR (v_sign = -1 AND p_claim_vat > v_remaining_claim) THEN
        RAISE EXCEPTION 'Eligible VAT adjustment exceeds VAT on the note or remaining claim';
      END IF;
      IF v_remaining_claim + v_sign*p_claim_vat > (
        SELECT COALESCE(sum(l.vat_amount),0) FROM public.tax_register_documents d
        JOIN public.tax_register_lines l ON l.document_id = d.id
        WHERE d.id = p_original OR d.original_id = p_original
      ) THEN RAISE EXCEPTION 'The remaining input claim would exceed remaining invoiced VAT'; END IF;
      UPDATE public.tax_register_documents SET claim_vat = v_sign*p_claim_vat WHERE id = p_id;
    END IF;
  END IF;
  RETURN p_id;
END;
$$;

NOTIFY pgrst, 'reload schema';
