BEGIN;

CREATE FUNCTION public.update_supplier_invoice_details(p_invoice_id uuid, p_expected jsonb, p_details jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  invoice public.supplier_invoices%ROWTYPE;
  details record;
  previous jsonb;
  updated jsonb;
  conflict_name text;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_invoice_id IS NULL OR jsonb_typeof(p_expected) IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_details) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Select a supplier invoice and enter its details';
  END IF;

  SELECT btrim(invoice_number) AS invoice_number, invoice_date, due_date,
    nullif(btrim(payment_terms), '') AS payment_terms,
    nullif(btrim(remarks), '') AS remarks, nullif(btrim(comments), '') AS comments
  INTO details FROM jsonb_to_record(p_details) AS fields(
    invoice_number text, invoice_date date, due_date date, payment_terms text, remarks text, comments text
  );
  IF coalesce(char_length(details.invoice_number), 0) NOT BETWEEN 1 AND 80
    OR details.invoice_date IS NULL OR details.invoice_date > (now() AT TIME ZONE 'Asia/Colombo')::date
    OR details.due_date < details.invoice_date
    OR details.payment_terms NOT IN ('cash', 'credit')
    OR char_length(details.remarks) > 500 OR char_length(details.comments) > 2000 THEN
    RAISE EXCEPTION 'Check the invoice number, dates, payment terms and notes';
  END IF;

  -- Serialize reference edits with tax posting and invoice changes with payment recording.
  PERFORM pg_advisory_xact_lock(hashtextextended('tax-workspace', 0));
  SELECT * INTO invoice FROM public.supplier_invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice not found'; END IF;
  SELECT jsonb_build_object('invoice_number', invoice.invoice_number, 'invoice_date', invoice.invoice_date,
    'due_date', invoice.due_date, 'payment_terms', invoice.payment_terms,
    'remarks', invoice.remarks, 'comments', invoice.comments)
  INTO previous;
  updated := to_jsonb(details);
  IF updated = previous THEN RETURN; END IF;
  IF p_expected IS DISTINCT FROM previous THEN
    RAISE EXCEPTION 'This invoice was changed. Refresh the register and reopen it before editing.' USING ERRCODE = '40001';
  END IF;

  IF (details.invoice_number IS DISTINCT FROM invoice.invoice_number OR details.invoice_date <> invoice.invoice_date)
    AND EXISTS (SELECT 1 FROM public.tax_register_documents WHERE supplier_invoice_id = p_invoice_id) THEN
    RAISE EXCEPTION 'The invoice number and date are locked because the invoice has been posted to the tax register';
  END IF;
  IF details.invoice_date <> invoice.invoice_date AND EXISTS (
    SELECT 1 FROM public.supplier_invoice_payments
    WHERE invoice_id = p_invoice_id AND payment_date < details.invoice_date
  ) THEN
    RAISE EXCEPTION 'The invoice date cannot be later than a recorded payment';
  END IF;

  UPDATE public.supplier_invoices SET
    invoice_number = details.invoice_number,
    invoice_date = details.invoice_date,
    due_date = details.due_date,
    payment_terms = details.payment_terms,
    remarks = details.remarks,
    comments = details.comments
  WHERE id = p_invoice_id;
EXCEPTION WHEN unique_violation THEN
  GET STACKED DIAGNOSTICS conflict_name = CONSTRAINT_NAME;
  IF conflict_name = 'supplier_invoice_number_key' THEN
    RAISE EXCEPTION 'This invoice number is already used by the supplier' USING ERRCODE = '23505';
  END IF;
  RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.update_supplier_invoice_details(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_supplier_invoice_details(uuid, jsonb, jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
