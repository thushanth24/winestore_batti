-- Supplier payments remain an administrative operation.
CREATE OR REPLACE FUNCTION public.record_supplier_invoice_payment(p_id uuid, p_invoice_id uuid, p_payment_date date,
  p_method text, p_amount numeric, p_reference text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_invoice public.supplier_invoices%ROWTYPE;
  v_paid numeric;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role IN ('admin','super_admin')
  ) THEN
    RAISE EXCEPTION 'Administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_amount IS NULL OR NOT (p_amount > 0 AND p_amount < 1000000000000) OR round(p_amount,2)<>p_amount
    OR p_payment_date IS NULL OR p_payment_date > (now() AT TIME ZONE 'Asia/Colombo')::date THEN
    RAISE EXCEPTION 'Enter a valid payment date and amount';
  END IF;
  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id=p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice not found'; END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_invoice_payments WHERE id=p_id) THEN
    IF EXISTS (SELECT 1 FROM public.supplier_invoice_payments WHERE id=p_id AND invoice_id=p_invoice_id
      AND payment_date=p_payment_date AND method=p_method AND amount=p_amount
      AND reference IS NOT DISTINCT FROM nullif(btrim(p_reference),'')) THEN RETURN p_id; END IF;
    RAISE EXCEPTION 'This payment ID already belongs to another payment';
  END IF;
  IF p_payment_date < v_invoice.invoice_date THEN RAISE EXCEPTION 'Payment date cannot precede the invoice'; END IF;
  SELECT coalesce(sum(amount),0) INTO v_paid FROM public.supplier_invoice_payments WHERE invoice_id=p_invoice_id;
  IF v_paid+p_amount>v_invoice.total_amount THEN RAISE EXCEPTION 'Payment exceeds the outstanding invoice balance'; END IF;
  INSERT INTO public.supplier_invoice_payments(id,invoice_id,payment_date,method,amount,reference,recorded_by)
    VALUES(p_id,p_invoice_id,p_payment_date,p_method,p_amount,nullif(btrim(p_reference),''),auth.uid());
  RETURN p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.can_manage_supplier_purchasing()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role IN ('manager','admin','super_admin'));
$$;

ALTER POLICY "Administrators read purchase receipts" ON public.purchase_receipts
  USING (public.can_manage_supplier_purchasing());
ALTER POLICY "Administrators read purchase receipts" ON public.purchase_receipts
  RENAME TO "Management reads purchase receipts";

CREATE OR REPLACE FUNCTION public.save_purchase_receipt(p_receipt_id uuid, p_request_id uuid, p_expected_revision integer,
  p_purchase_date date, p_items jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_receipt public.purchase_receipts%ROWTYPE;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_purchase_date IS NULL OR p_request_id IS NULL OR p_receipt_id IS NULL
    OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'A receipt date and items are required'; END IF;
  IF jsonb_array_length(p_items) = 0 OR EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_items) AS item(product_id uuid, quantity integer)
    LEFT JOIN public.products p ON p.id = item.product_id
    GROUP BY item.product_id HAVING count(*) > 1 OR count(p.id) = 0 OR bool_or(item.quantity IS NULL OR item.quantity <= 0)
  ) THEN RAISE EXCEPTION 'Each product must appear once with a positive whole quantity'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_receipt_id::text, 0));
  SELECT * INTO v_receipt FROM public.purchase_receipts WHERE id = p_receipt_id FOR UPDATE;
  IF FOUND THEN
    IF v_receipt.last_request_id = p_request_id THEN RETURN v_receipt.revision; END IF;
    IF v_receipt.revision IS DISTINCT FROM p_expected_revision THEN
      RAISE EXCEPTION 'This receipt changed. Open it again before saving';
    END IF;
  ELSE
    IF p_expected_revision IS NOT NULL THEN RAISE EXCEPTION 'Receipt not found'; END IF;
    INSERT INTO public.purchase_receipts(id, purchase_date, created_by)
    VALUES (p_receipt_id, p_purchase_date, auth.uid());
  END IF;

  PERFORM id FROM public.products WHERE id IN (
    SELECT product_id FROM public.purchases WHERE receipt_id = p_receipt_id
    UNION SELECT product_id FROM jsonb_to_recordset(p_items) AS item(product_id uuid, quantity integer)
  ) ORDER BY id FOR UPDATE;

  PERFORM set_config('app.inventory_reason', CASE WHEN p_expected_revision IS NULL THEN 'Purchase received' ELSE 'Receipt updated' END, true);
  PERFORM set_config('app.inventory_reference', p_receipt_id::text, true);
  WITH changes AS (
    SELECT product_id, sum(quantity)::integer AS delta FROM (
      SELECT product_id, quantity FROM jsonb_to_recordset(p_items) AS item(product_id uuid, quantity integer)
      UNION ALL SELECT product_id, -quantity FROM public.purchases WHERE receipt_id = p_receipt_id
    ) AS entries GROUP BY product_id
  )
  UPDATE public.products p SET current_stock = p.current_stock + changes.delta, updated_at = now()
  FROM changes WHERE p.id = changes.product_id AND changes.delta <> 0;
  IF EXISTS (SELECT 1 FROM public.products WHERE current_stock < 0 AND id IN (
    SELECT product_id FROM public.purchases WHERE receipt_id = p_receipt_id
  )) THEN RAISE EXCEPTION 'This change would reduce stock below zero'; END IF;

  INSERT INTO public.purchases(receipt_id, product_id, quantity, purchase_date, created_by)
  SELECT p_receipt_id, product_id, quantity, p_purchase_date, auth.uid()
  FROM jsonb_to_recordset(p_items) AS item(product_id uuid, quantity integer)
  ON CONFLICT (receipt_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity, purchase_date = EXCLUDED.purchase_date;
  DELETE FROM public.purchases WHERE receipt_id = p_receipt_id AND product_id NOT IN (
    SELECT product_id FROM jsonb_to_recordset(p_items) AS item(product_id uuid, quantity integer)
  );
  UPDATE public.purchase_receipts SET purchase_date = p_purchase_date, revision = revision + 1, last_request_id = p_request_id
  WHERE id = p_receipt_id RETURNING revision INTO v_receipt.revision;
  RETURN v_receipt.revision;
END;
$$;

NOTIFY pgrst, 'reload schema';
