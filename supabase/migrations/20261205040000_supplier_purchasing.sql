CREATE TABLE public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  phone text,
  email text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX suppliers_name_key ON public.suppliers (lower(btrim(name)));

CREATE TABLE public.supplier_purchase_orders (
  id uuid PRIMARY KEY,
  order_number bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id),
  order_date date NOT NULL,
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.supplier_purchase_order_lines (
  order_id uuid NOT NULL REFERENCES public.supplier_purchase_orders(id),
  product_id uuid NOT NULL REFERENCES public.products(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  received_quantity integer NOT NULL DEFAULT 0 CHECK (received_quantity BETWEEN 0 AND quantity),
  unit_cost numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (order_id, product_id)
);

ALTER TABLE public.purchase_receipts ADD COLUMN managed_by_invoice boolean NOT NULL DEFAULT false;
CREATE FUNCTION public.guard_invoice_receipt_edit()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.managed_by_invoice THEN RAISE EXCEPTION 'This receipt is linked to a supplier invoice'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_invoice_receipt_edit BEFORE UPDATE ON public.purchase_receipts
  FOR EACH ROW EXECUTE FUNCTION public.guard_invoice_receipt_edit();

CREATE TABLE public.supplier_invoices (
  id uuid PRIMARY KEY REFERENCES public.purchase_receipts(id),
  order_id uuid NOT NULL REFERENCES public.supplier_purchase_orders(id),
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id),
  book_number text NOT NULL CHECK (btrim(book_number) <> ''),
  invoice_number text NOT NULL CHECK (btrim(invoice_number) <> ''),
  invoice_date date NOT NULL,
  received_date date NOT NULL,
  due_date date CHECK (due_date >= invoice_date),
  subtotal numeric(14,2) NOT NULL CHECK (subtotal >= 0),
  vat_total numeric(14,2) NOT NULL CHECK (vat_total >= 0),
  total_amount numeric(14,2) GENERATED ALWAYS AS (subtotal + vat_total) STORED,
  created_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX supplier_invoice_number_key ON public.supplier_invoices (supplier_id, lower(btrim(invoice_number)));
CREATE INDEX supplier_invoice_date_idx ON public.supplier_invoices(invoice_date, id);
CREATE INDEX supplier_invoice_order_idx ON public.supplier_invoices(order_id);
CREATE TABLE public.supplier_invoice_lines (
  invoice_id uuid NOT NULL REFERENCES public.supplier_invoices(id),
  product_id uuid NOT NULL REFERENCES public.products(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_cost numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  vat_amount numeric(14,2) NOT NULL CHECK (vat_amount >= 0),
  PRIMARY KEY (invoice_id, product_id)
);
CREATE TABLE public.supplier_invoice_payments (
  id uuid PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES public.supplier_invoices(id),
  payment_date date NOT NULL,
  method text NOT NULL CHECK (method IN ('cash','bank_transfer','card','cheque','other')),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  reference text,
  recorded_by uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX supplier_invoice_payments_invoice_idx ON public.supplier_invoice_payments(invoice_id);

CREATE FUNCTION public.can_manage_supplier_purchasing()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role IN ('admin','super_admin'));
$$;
REVOKE ALL ON FUNCTION public.can_manage_supplier_purchasing() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_manage_supplier_purchasing() TO authenticated;

DO $$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['suppliers','supplier_purchase_orders','supplier_purchase_order_lines',
    'supplier_invoices','supplier_invoice_lines','supplier_invoice_payments'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', v_table);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', v_table);
    EXECUTE format('CREATE POLICY "Purchasing administrators read" ON public.%I FOR SELECT TO authenticated USING (public.can_manage_supplier_purchasing())', v_table);
  END LOOP;
END;
$$;
GRANT INSERT ON public.suppliers TO authenticated;
CREATE POLICY "Purchasing administrators add suppliers" ON public.suppliers FOR INSERT TO authenticated
  WITH CHECK (public.can_manage_supplier_purchasing());

CREATE FUNCTION public.create_supplier_purchase_order(p_id uuid, p_supplier_id uuid, p_order_date date, p_items jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN RAISE EXCEPTION 'Administrator required' USING ERRCODE = '42501'; END IF;
  IF p_id IS NULL OR p_supplier_id IS NULL OR p_order_date IS NULL OR p_order_date > (now() AT TIME ZONE 'Asia/Colombo')::date
    OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'A supplier, order date and product lines are required'; END IF;
  IF jsonb_array_length(p_items) = 0 OR EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_items) AS item(product_id uuid, quantity integer, unit_cost numeric)
    WHERE product_id IS NULL OR quantity IS NULL OR quantity <= 0 OR unit_cost IS NULL
      OR NOT (unit_cost >= 0 AND unit_cost < 10000000000) OR round(unit_cost, 2) <> unit_cost
  ) THEN RAISE EXCEPTION 'Enter a positive whole quantity and valid unit cost for each product'; END IF;

  INSERT INTO public.supplier_purchase_orders(id,supplier_id,order_date,created_by)
  VALUES(p_id,p_supplier_id,p_order_date,auth.uid()) ON CONFLICT (id) DO NOTHING;
  IF FOUND THEN
    INSERT INTO public.supplier_purchase_order_lines(order_id,product_id,quantity,unit_cost)
    SELECT p_id,product_id,quantity,unit_cost
    FROM jsonb_to_recordset(p_items) AS item(product_id uuid,quantity integer,unit_cost numeric);
  ELSIF NOT EXISTS (SELECT 1 FROM public.supplier_purchase_orders WHERE id=p_id AND supplier_id=p_supplier_id AND order_date=p_order_date)
    OR EXISTS (SELECT 1 FROM jsonb_to_recordset(p_items) AS item(product_id uuid,quantity integer,unit_cost numeric)
      WHERE NOT EXISTS (SELECT 1 FROM public.supplier_purchase_order_lines line WHERE line.order_id=p_id
        AND line.product_id=item.product_id AND line.quantity=item.quantity AND line.unit_cost=item.unit_cost))
    OR jsonb_array_length(p_items) <> (SELECT count(*) FROM public.supplier_purchase_order_lines WHERE order_id=p_id) THEN
    RAISE EXCEPTION 'This order ID already belongs to another order';
  END IF;
  RETURN p_id;
END;
$$;

CREATE FUNCTION public.receive_supplier_invoice(p_id uuid, p_order_id uuid, p_book_number text, p_invoice_number text,
  p_invoice_date date, p_received_date date, p_due_date date, p_items jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_order public.supplier_purchase_orders%ROWTYPE;
  v_existing public.supplier_invoices%ROWTYPE;
  v_subtotal numeric;
  v_vat numeric;
  v_receipt_items jsonb;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN RAISE EXCEPTION 'Administrator required' USING ERRCODE = '42501'; END IF;
  IF p_id IS NULL OR p_order_id IS NULL OR p_invoice_date IS NULL OR p_received_date IS NULL
    OR p_received_date > (now() AT TIME ZONE 'Asia/Colombo')::date OR coalesce(btrim(p_book_number),'') = ''
    OR coalesce(btrim(p_invoice_number),'') = '' OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'An order, book number, invoice number, dates and product lines are required';
  END IF;

  SELECT * INTO v_order FROM public.supplier_purchase_orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase order not found'; END IF;
  SELECT * INTO v_existing FROM public.supplier_invoices WHERE id=p_id;
  IF FOUND THEN
    IF v_existing.order_id=p_order_id AND v_existing.invoice_number=btrim(p_invoice_number)
      AND v_existing.book_number=btrim(p_book_number) AND v_existing.invoice_date=p_invoice_date
      AND v_existing.received_date=p_received_date AND v_existing.due_date IS NOT DISTINCT FROM p_due_date
      AND jsonb_array_length(p_items) = (SELECT count(*) FROM public.supplier_invoice_lines WHERE invoice_id=p_id)
      AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(p_items) AS item(product_id uuid,quantity integer,unit_cost numeric,vat_amount numeric)
        WHERE NOT EXISTS (SELECT 1 FROM public.supplier_invoice_lines line WHERE line.invoice_id=p_id
          AND line.product_id=item.product_id AND line.quantity=item.quantity AND line.unit_cost=item.unit_cost AND line.vat_amount=item.vat_amount)) THEN
      RETURN p_id;
    END IF;
    RAISE EXCEPTION 'This receipt ID already belongs to another invoice';
  END IF;
  IF p_received_date < v_order.order_date THEN RAISE EXCEPTION 'Receiving date cannot precede the purchase order'; END IF;
  IF EXISTS (SELECT 1 FROM public.purchase_receipts WHERE id=p_id) THEN RAISE EXCEPTION 'This receipt ID is already in use'; END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_invoices WHERE supplier_id=v_order.supplier_id AND lower(invoice_number)=lower(btrim(p_invoice_number))) THEN
    RAISE EXCEPTION 'This supplier invoice number has already been received';
  END IF;

  IF jsonb_array_length(p_items) = 0 OR EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_items) AS item(product_id uuid,quantity integer,unit_cost numeric,vat_amount numeric)
    LEFT JOIN public.supplier_purchase_order_lines line ON line.order_id=p_order_id AND line.product_id=item.product_id
    WHERE line.product_id IS NULL OR item.quantity IS NULL OR item.quantity <= 0
      OR item.quantity > line.quantity-line.received_quantity OR item.unit_cost IS NULL
      OR NOT (item.unit_cost >= 0 AND item.unit_cost < 10000000000) OR round(item.unit_cost,2) <> item.unit_cost
      OR item.vat_amount IS NULL OR NOT (item.vat_amount >= 0 AND item.vat_amount < 1000000000000)
      OR round(item.vat_amount,2) <> item.vat_amount
  ) THEN RAISE EXCEPTION 'Check the remaining quantities, invoice costs and VAT amounts'; END IF;

  SELECT sum(quantity*unit_cost),sum(vat_amount),jsonb_agg(jsonb_build_object('product_id',product_id,'quantity',quantity))
    INTO v_subtotal,v_vat,v_receipt_items
    FROM jsonb_to_recordset(p_items) AS item(product_id uuid,quantity integer,unit_cost numeric,vat_amount numeric);
  PERFORM public.save_purchase_receipt(p_id,p_id,NULL,p_received_date,v_receipt_items);
  UPDATE public.purchase_receipts SET managed_by_invoice=true WHERE id=p_id;
  INSERT INTO public.supplier_invoices(id,order_id,supplier_id,book_number,invoice_number,invoice_date,received_date,due_date,subtotal,vat_total,created_by)
    VALUES(p_id,p_order_id,v_order.supplier_id,btrim(p_book_number),btrim(p_invoice_number),p_invoice_date,p_received_date,p_due_date,v_subtotal,v_vat,auth.uid());
  INSERT INTO public.supplier_invoice_lines(invoice_id,product_id,quantity,unit_cost,vat_amount)
    SELECT p_id,product_id,quantity,unit_cost,vat_amount
    FROM jsonb_to_recordset(p_items) AS item(product_id uuid,quantity integer,unit_cost numeric,vat_amount numeric);
  UPDATE public.supplier_purchase_order_lines line SET received_quantity=line.received_quantity+item.quantity
    FROM jsonb_to_recordset(p_items) AS item(product_id uuid,quantity integer)
    WHERE line.order_id=p_order_id AND line.product_id=item.product_id;
  RETURN p_id;
END;
$$;

CREATE FUNCTION public.record_supplier_invoice_payment(p_id uuid, p_invoice_id uuid, p_payment_date date,
  p_method text, p_amount numeric, p_reference text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_invoice public.supplier_invoices%ROWTYPE;
  v_paid numeric;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN RAISE EXCEPTION 'Administrator required' USING ERRCODE = '42501'; END IF;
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

REVOKE ALL ON FUNCTION public.create_supplier_purchase_order(uuid,uuid,date,jsonb),
  public.receive_supplier_invoice(uuid,uuid,text,text,date,date,date,jsonb),
  public.record_supplier_invoice_payment(uuid,uuid,date,text,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_supplier_purchase_order(uuid,uuid,date,jsonb),
  public.receive_supplier_invoice(uuid,uuid,text,text,date,date,date,jsonb),
  public.record_supplier_invoice_payment(uuid,uuid,date,text,numeric,text) TO authenticated;
NOTIFY pgrst, 'reload schema';
