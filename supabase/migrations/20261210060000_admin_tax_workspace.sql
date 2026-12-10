CREATE FUNCTION public.can_manage_tax_workspace() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('admin', 'super_admin'));
$$;

CREATE TABLE public.tax_workspace_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  effective_from date NOT NULL,
  vat_rate numeric(7,4) NOT NULL CHECK (vat_rate BETWEEN 0 AND 100),
  pos_vat_inclusive boolean NOT NULL,
  sscl_rate numeric(7,4) NOT NULL CHECK (sscl_rate BETWEEN 0 AND 100),
  sscl_turnover_share numeric(7,4) NOT NULL CHECK (sscl_turnover_share BETWEEN 0 AND 100),
  reference text NOT NULL CHECK (btrim(reference) <> ''),
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.tax_product_classifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id),
  effective_from date NOT NULL,
  vat_treatment text NOT NULL CHECK (vat_treatment IN ('taxable', 'exempt', 'zero_rated')),
  sscl_applicable boolean NOT NULL,
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tax_product_classifications_lookup ON public.tax_product_classifications(product_id, effective_from DESC, created_at DESC);

CREATE TABLE public.tax_register_documents (
  id uuid PRIMARY KEY,
  tax_date date NOT NULL,
  direction text NOT NULL CHECK (direction IN ('input', 'output')),
  kind text NOT NULL CHECK (kind IN ('purchase', 'sale', 'credit_note', 'return', 'debit_note')),
  reference text NOT NULL CHECK (btrim(reference) <> ''),
  counterparty text,
  supplier_invoice_id uuid UNIQUE REFERENCES public.supplier_invoices(id),
  pos_transaction_id uuid REFERENCES public.sale_transactions(id),
  original_id uuid REFERENCES public.tax_register_documents(id),
  note text NOT NULL DEFAULT '',
  claim_vat numeric(14,2) NOT NULL DEFAULT 0,
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  request jsonb NOT NULL,
  CHECK ((kind IN ('purchase', 'sale')) = (original_id IS NULL))
);
CREATE INDEX tax_register_documents_date ON public.tax_register_documents(tax_date, id);
CREATE INDEX tax_register_documents_original ON public.tax_register_documents(original_id);
CREATE UNIQUE INDEX tax_register_posted_pos_sale ON public.tax_register_documents(pos_transaction_id)
  WHERE kind = 'sale' AND pos_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX tax_register_posted_pos_adjustment ON public.tax_register_documents(pos_transaction_id)
  WHERE original_id IS NOT NULL AND pos_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX tax_register_adjustment_reference ON public.tax_register_documents(direction, lower(reference))
  WHERE original_id IS NOT NULL;

CREATE TABLE public.tax_register_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.tax_register_documents(id),
  original_line_id uuid REFERENCES public.tax_register_lines(id),
  product_id uuid REFERENCES public.products(id),
  description text NOT NULL,
  quantity numeric,
  vat_treatment text NOT NULL CHECK (vat_treatment IN ('taxable','exempt','zero_rated','unclassified')),
  net_amount numeric(14,2) NOT NULL,
  vat_amount numeric(14,2) NOT NULL,
  sscl_applicable boolean NOT NULL DEFAULT false,
  sscl_turnover numeric(18,6) NOT NULL DEFAULT 0,
  sscl_amount numeric(20,8) NOT NULL DEFAULT 0,
  rule_id uuid REFERENCES public.tax_workspace_rules(id),
  CHECK (original_line_id IS NOT NULL OR (net_amount >= 0 AND vat_amount >= 0))
);
CREATE INDEX tax_register_lines_document ON public.tax_register_lines(document_id);
CREATE INDEX tax_register_lines_original ON public.tax_register_lines(original_line_id);

CREATE TABLE public.tax_filing_months (
  filing_month date PRIMARY KEY CHECK (extract(day FROM filing_month) = 1),
  summary jsonb NOT NULL,
  closed_by uuid NOT NULL REFERENCES public.profiles(id),
  closed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.tax_workspace_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tax_product_classifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tax_register_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tax_register_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tax_filing_months ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tax_workspace_rules, public.tax_product_classifications, public.tax_register_documents,
  public.tax_register_lines, public.tax_filing_months FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.tax_workspace_rules, public.tax_product_classifications, public.tax_register_documents,
  public.tax_register_lines, public.tax_filing_months TO authenticated;
GRANT INSERT (effective_from, vat_rate, pos_vat_inclusive, sscl_rate, sscl_turnover_share, reference)
  ON public.tax_workspace_rules TO authenticated;
GRANT INSERT (product_id, effective_from, vat_treatment, sscl_applicable)
  ON public.tax_product_classifications TO authenticated;

CREATE POLICY "Admins read tax rules" ON public.tax_workspace_rules FOR SELECT TO authenticated USING (public.can_manage_tax_workspace());
CREATE POLICY "Admins add tax rules" ON public.tax_workspace_rules FOR INSERT TO authenticated WITH CHECK (public.can_manage_tax_workspace());
CREATE POLICY "Admins read product tax classifications" ON public.tax_product_classifications FOR SELECT TO authenticated USING (public.can_manage_tax_workspace());
CREATE POLICY "Admins add product tax classifications" ON public.tax_product_classifications FOR INSERT TO authenticated WITH CHECK (public.can_manage_tax_workspace());
CREATE POLICY "Admins read tax documents" ON public.tax_register_documents FOR SELECT TO authenticated USING (public.can_manage_tax_workspace());
CREATE POLICY "Admins read tax lines" ON public.tax_register_lines FOR SELECT TO authenticated USING (public.can_manage_tax_workspace());
CREATE POLICY "Admins read filed tax months" ON public.tax_filing_months FOR SELECT TO authenticated USING (public.can_manage_tax_workspace());

CREATE FUNCTION public.tax_source_inbox(p_month date, p_kind text, p_offset integer DEFAULT 0)
RETURNS TABLE (id uuid, source_date date, reference text, counterparty text, amount numeric, vat numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_end date := (p_month + interval '1 month')::date;
BEGIN
  IF NOT public.can_manage_tax_workspace() THEN RAISE EXCEPTION 'Tax workspace access is restricted' USING ERRCODE = '42501'; END IF;
  IF p_month IS NULL OR extract(day FROM p_month) <> 1 OR p_offset IS NULL OR p_offset < 0 THEN
    RAISE EXCEPTION 'Select a valid month and page';
  END IF;
  IF p_kind = 'purchase' THEN
    RETURN QUERY SELECT i.id, i.invoice_date, i.invoice_number, s.name, i.subtotal, i.vat_total
      FROM public.supplier_invoices i JOIN public.suppliers s ON s.id = i.supplier_id
      WHERE i.invoice_date >= p_month AND i.invoice_date < v_end AND NOT EXISTS (
        SELECT 1 FROM public.tax_register_documents d WHERE d.supplier_invoice_id = i.id
      ) ORDER BY i.invoice_date, i.id LIMIT 26 OFFSET p_offset;
  ELSIF p_kind IN ('sale', 'adjustment') THEN
    RETURN QUERY SELECT t.id, t.sale_date, t.id::text, t.kind, t.total::numeric, NULL::numeric
      FROM public.sale_transactions t
      WHERE t.status = 'completed' AND t.sale_date >= p_month AND t.sale_date < v_end
        AND (
          (p_kind = 'sale' AND t.kind IN ('sale', 'exchange') AND EXISTS (
            SELECT 1 FROM public.sale_transaction_items l WHERE l.transaction_id = t.id AND l.line_type = 'sale'
          ))
          OR (p_kind = 'adjustment' AND (t.kind = 'reversal' OR EXISTS (
            SELECT 1 FROM public.sale_transaction_items l WHERE l.transaction_id = t.id AND l.line_type = 'return'
          )) AND t.kind IN ('return','exchange','reversal'))
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.tax_register_documents d WHERE d.pos_transaction_id = t.id
            AND ((p_kind = 'sale' AND d.kind = 'sale') OR (p_kind = 'adjustment' AND d.original_id IS NOT NULL))
        ) ORDER BY t.sale_date, t.id LIMIT 26 OFFSET p_offset;
  ELSE RAISE EXCEPTION 'Invalid source type';
  END IF;
END;
$$;

CREATE FUNCTION public.post_tax_register_document(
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
      round(l.quantity * l.unit_cost,2),l.vat_amount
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

CREATE FUNCTION public.post_tax_sales_batch(p_ids uuid[])
RETURNS TABLE (source_id uuid, posted boolean, issue text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid;
DECLARE v_date date;
BEGIN
  IF NOT public.can_manage_tax_workspace() THEN RAISE EXCEPTION 'Tax workspace access is restricted' USING ERRCODE = '42501'; END IF;
  IF p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 25 THEN
    RAISE EXCEPTION 'Select up to 25 sales';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tax-workspace', 0));
  FOREACH v_id IN ARRAY p_ids LOOP
    BEGIN
      SELECT sale_date INTO v_date FROM public.sale_transactions WHERE id = v_id;
      PERFORM public.post_tax_register_document(v_id,'sale',v_date,v_id::text,v_id);
      RETURN QUERY SELECT v_id,true,NULL::text;
    EXCEPTION WHEN OTHERS THEN
      RETURN QUERY SELECT v_id,false,SQLERRM;
    END;
  END LOOP;
END;
$$;

CREATE FUNCTION public.build_tax_month_summary(p_month date, p_opening numeric) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH totals AS (
    SELECT
      COALESCE(sum(l.net_amount) FILTER (WHERE d.direction = 'output' AND l.vat_treatment = 'taxable'),0) AS taxable_sales,
      COALESCE(sum(l.net_amount) FILTER (WHERE d.direction = 'output' AND l.vat_treatment = 'exempt'),0) AS exempt_sales,
      COALESCE(sum(l.net_amount) FILTER (WHERE d.direction = 'output' AND l.vat_treatment = 'zero_rated'),0) AS zero_rated_sales,
      COALESCE(sum(l.vat_amount) FILTER (WHERE d.direction = 'output'),0) AS output_vat,
      COALESCE(sum(l.vat_amount) FILTER (WHERE d.direction = 'input'),0) AS input_vat_invoiced,
      round(COALESCE(sum(l.sscl_turnover),0),2) AS sscl_turnover,
      round(COALESCE(sum(l.sscl_amount),0),2) AS sscl_due
    FROM public.tax_register_documents d JOIN public.tax_register_lines l ON l.document_id = d.id
    WHERE d.tax_date >= p_month AND d.tax_date < p_month + interval '1 month'
  ), input AS (
    SELECT COALESCE(sum(claim_vat),0) AS input_vat
    FROM public.tax_register_documents WHERE direction = 'input'
      AND tax_date >= p_month AND tax_date < p_month + interval '1 month'
  ), quarter AS (
    SELECT round(COALESCE(sum(l.sscl_amount),0),2) AS sscl_quarter_to_date
    FROM public.tax_register_documents d JOIN public.tax_register_lines l ON l.document_id = d.id
    WHERE d.tax_date >= date_trunc('quarter',p_month)::date AND d.tax_date < p_month + interval '1 month'
  )
  SELECT to_jsonb(totals) || to_jsonb(input) || to_jsonb(quarter) || jsonb_build_object(
    'opening_credit', p_opening,
    'vat_payable', greatest(0, output_vat - input_vat - p_opening),
    'carry_forward', greatest(0, input_vat + p_opening - output_vat)
  ) FROM totals CROSS JOIN input CROSS JOIN quarter;
$$;

CREATE FUNCTION public.get_tax_month_summary(
  p_month date, p_opening numeric DEFAULT 0, p_finalize boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_previous public.tax_filing_months%ROWTYPE;
DECLARE v_filed public.tax_filing_months%ROWTYPE;
DECLARE v_summary jsonb;
DECLARE v_opening numeric;
BEGIN
  IF NOT public.can_manage_tax_workspace() THEN RAISE EXCEPTION 'Tax workspace access is restricted' USING ERRCODE = '42501'; END IF;
  IF p_month IS NULL OR extract(day FROM p_month) <> 1 OR p_opening IS NULL
    OR NOT (p_opening >= 0 AND p_opening < 1000000000000 AND round(p_opening,2) = p_opening) THEN
    RAISE EXCEPTION 'Select a valid month and opening VAT credit';
  END IF;
  IF p_finalize THEN PERFORM pg_advisory_xact_lock(hashtextextended('tax-workspace', 0)); END IF;
  SELECT * INTO v_filed FROM public.tax_filing_months WHERE filing_month = p_month;
  IF FOUND THEN RETURN v_filed.summary || jsonb_build_object('filed_at',v_filed.closed_at); END IF;
  SELECT * INTO v_previous FROM public.tax_filing_months WHERE filing_month < p_month ORDER BY filing_month DESC LIMIT 1;
  v_opening := CASE WHEN v_previous.filing_month IS NULL THEN p_opening ELSE (v_previous.summary->>'carry_forward')::numeric END;
  v_summary := public.build_tax_month_summary(p_month,v_opening)
    || jsonb_build_object('opening_from_month',v_previous.filing_month,'filed_at',NULL,
      'has_unposted_sources',
      EXISTS (SELECT 1 FROM public.tax_source_inbox(p_month,'sale'))
      OR EXISTS (SELECT 1 FROM public.tax_source_inbox(p_month,'purchase'))
      OR EXISTS (SELECT 1 FROM public.tax_source_inbox(p_month,'adjustment')));
  IF p_finalize THEN
    IF p_month + interval '1 month' > (now() AT TIME ZONE 'Asia/Colombo')::date THEN
      RAISE EXCEPTION 'A tax month can be finalized after it ends';
    END IF;
    IF (v_previous.filing_month IS NOT NULL AND v_previous.filing_month + interval '1 month' <> p_month)
      OR EXISTS (SELECT 1 FROM public.tax_filing_months WHERE filing_month > p_month) THEN
      RAISE EXCEPTION 'Finalize tax months in consecutive order';
    END IF;
    INSERT INTO public.tax_filing_months (filing_month,summary,closed_by)
    VALUES (p_month,v_summary,auth.uid()) RETURNING * INTO v_filed;
    RETURN v_summary || jsonb_build_object('filed_at',v_filed.closed_at);
  END IF;
  RETURN v_summary;
END;
$$;

REVOKE ALL ON FUNCTION public.can_manage_tax_workspace(), public.tax_source_inbox(date,text,integer),
  public.post_tax_register_document(uuid,text,date,text,uuid,uuid,numeric,text,jsonb),
  public.post_tax_sales_batch(uuid[]), public.build_tax_month_summary(date,numeric), public.get_tax_month_summary(date,numeric,boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_manage_tax_workspace(), public.tax_source_inbox(date,text,integer),
  public.post_tax_register_document(uuid,text,date,text,uuid,uuid,numeric,text,jsonb),
  public.post_tax_sales_batch(uuid[]), public.get_tax_month_summary(date,numeric,boolean) TO authenticated;
