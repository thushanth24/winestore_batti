ALTER TABLE public.sales
  ADD COLUMN manual_request_id uuid,
  ADD COLUMN manual_recorded_by uuid REFERENCES auth.users(id),
  ADD CONSTRAINT sales_manual_actor_check
    CHECK ((manual_request_id IS NULL) = (manual_recorded_by IS NULL));
CREATE UNIQUE INDEX sales_manual_request_product_idx
  ON public.sales(manual_request_id, product_id) WHERE manual_request_id IS NOT NULL;

ALTER POLICY "Admins can insert legacy sales" ON public.sales
  WITH CHECK (
    public.get_user_role(auth.uid()) IN ('admin', 'super_admin')
    AND manual_request_id IS NULL AND manual_recorded_by IS NULL
  );

ALTER TABLE public.sales_restorations
  ADD COLUMN adjustment_sale_id uuid UNIQUE REFERENCES public.sales(id),
  ADD COLUMN request_id uuid,
  ADD CONSTRAINT sales_restorations_request_check
    CHECK ((adjustment_sale_id IS NULL) = (request_id IS NULL));
CREATE UNIQUE INDEX sales_restorations_request_sale_idx
  ON public.sales_restorations(request_id, sale_id) WHERE request_id IS NOT NULL;

CREATE FUNCTION public.record_manual_sales(p_request_id uuid, p_date date, p_items jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_saved jsonb;
  v_actor uuid;
  v_date date;
  v_items jsonb;
  v_item record;
  v_price numeric;
BEGIN
  IF NOT COALESCE(public.get_user_role(auth.uid()) IN ('admin', 'super_admin'), false) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date
    OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Select a valid sale date and enter quantities';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_items) AS i(product_id uuid, quantity integer)
    WHERE i.product_id IS NULL OR i.quantity IS NULL OR i.quantity <= 0)
    OR (SELECT count(DISTINCT i.product_id) FROM jsonb_to_recordset(p_items) AS i(product_id uuid)) <> jsonb_array_length(p_items)
  THEN RAISE EXCEPTION 'Enter one positive quantity per product'; END IF;

  SELECT jsonb_agg(to_jsonb(i) ORDER BY i.product_id) INTO v_items
  FROM jsonb_to_recordset(p_items) AS i(product_id uuid, quantity integer);
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  SELECT jsonb_agg(jsonb_build_object('product_id', product_id, 'quantity', quantity) ORDER BY product_id),
    (array_agg(manual_recorded_by))[1], min(sale_date)
  INTO v_saved, v_actor, v_date
  FROM public.sales WHERE manual_request_id = p_request_id;
  IF v_saved IS NOT NULL THEN
    IF v_actor IS DISTINCT FROM auth.uid() OR v_date IS DISTINCT FROM p_date OR v_saved <> v_items THEN
      RAISE EXCEPTION 'This submission belongs to a different manual sale';
    END IF;
    RETURN jsonb_array_length(v_saved);
  END IF;

  IF EXISTS (SELECT 1 FROM public.business_day_closures WHERE business_date = p_date) THEN
    RAISE EXCEPTION 'Select an open date for the manual sale';
  END IF;

  PERFORM set_config('app.inventory_reason', 'Manual sale', true);
  PERFORM set_config('app.inventory_reference', p_request_id::text, true);
  FOR v_item IN SELECT * FROM jsonb_to_recordset(v_items) AS i(product_id uuid, quantity integer)
    ORDER BY i.product_id
  LOOP
    UPDATE public.products SET current_stock = current_stock - v_item.quantity, updated_at = now()
    WHERE id = v_item.product_id AND is_active AND current_stock >= v_item.quantity
    RETURNING price INTO v_price;
    IF NOT FOUND THEN RAISE EXCEPTION 'A product is unavailable or has insufficient stock'; END IF;
    INSERT INTO public.sales (product_id, quantity, revenue, sale_date, manual_request_id, manual_recorded_by)
    VALUES (v_item.product_id, v_item.quantity, v_price * v_item.quantity,
      p_date, p_request_id, auth.uid());
  END LOOP;
  RETURN jsonb_array_length(v_items);
END;
$$;

-- Older reporting rows have no source ID. Exclude those sharing a product
-- and date with a POS transaction, where the origin cannot be determined.
CREATE FUNCTION public.is_restorable_manual_sale(p_sale public.sales)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT p_sale.quantity > 0 AND p_sale.revenue >= 0 AND (
    p_sale.manual_request_id IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM public.sale_transaction_items i
      JOIN public.sale_transactions t ON t.id = i.transaction_id
      WHERE i.product_id = p_sale.product_id AND t.status = 'completed'
        AND (t.sale_date = p_sale.sale_date
          OR (t.created_at AT TIME ZONE 'Asia/Colombo')::date = p_sale.sale_date)
    )
  );
$$;

CREATE FUNCTION public.get_restorable_manual_sales(p_date date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT COALESCE(public.get_user_role(auth.uid()) IN ('admin', 'super_admin'), false) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.product_name, r.id), '[]'::jsonb)
    FROM (
      SELECT s.id, p.name AS product_name, p.sku AS product_sku, p.category_id,
        s.quantity AS sold, s.quantity - COALESCE(a.quantity, 0) AS remaining,
        s.revenue / s.quantity AS unit_price
      FROM public.sales s JOIN public.products p ON p.id = s.product_id
      LEFT JOIN LATERAL (
        SELECT sum(quantity_restored)::integer AS quantity FROM public.sales_restorations
        WHERE sale_id = s.id AND adjustment_sale_id IS NOT NULL
      ) a ON true
      WHERE s.sale_date = p_date AND public.is_restorable_manual_sale(s)
        AND s.quantity > COALESCE(a.quantity, 0)
    ) r
  );
END;
$$;

CREATE FUNCTION public.restore_manual_sales(p_request_id uuid, p_items jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_items jsonb;
  v_saved jsonb;
  v_actor uuid;
  v_date date;
  v_item record;
  v_sale public.sales%ROWTYPE;
  v_restored integer;
  v_adjustment uuid;
  v_revenue numeric;
BEGIN
  IF NOT COALESCE(public.get_user_role(auth.uid()) IN ('admin', 'super_admin'), false) THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Enter quantities to restore';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_items) AS i(sale_id uuid, quantity integer)
    WHERE i.sale_id IS NULL OR i.quantity IS NULL OR i.quantity <= 0)
    OR (SELECT count(DISTINCT i.sale_id) FROM jsonb_to_recordset(p_items) AS i(sale_id uuid)) <> jsonb_array_length(p_items)
  THEN RAISE EXCEPTION 'Enter one positive quantity per sale'; END IF;

  SELECT jsonb_agg(to_jsonb(i) ORDER BY i.sale_id) INTO v_items
  FROM jsonb_to_recordset(p_items) AS i(sale_id uuid, quantity integer);
  v_date := public.resolve_open_business_date();
  SELECT jsonb_agg(jsonb_build_object('sale_id', sale_id, 'quantity', quantity_restored) ORDER BY sale_id),
    (array_agg(restored_by))[1]
  INTO v_saved, v_actor FROM public.sales_restorations WHERE request_id = p_request_id;
  IF v_saved IS NOT NULL THEN
    IF v_actor IS DISTINCT FROM auth.uid() OR v_saved <> v_items THEN
      RAISE EXCEPTION 'This submission belongs to a different restoration';
    END IF;
    RETURN jsonb_array_length(v_saved);
  END IF;

  PERFORM set_config('app.inventory_reason', 'Manual sale restoration', true);
  PERFORM set_config('app.inventory_reference', p_request_id::text, true);
  FOR v_item IN SELECT * FROM jsonb_to_recordset(v_items) AS i(sale_id uuid, quantity integer)
    ORDER BY i.sale_id
  LOOP
    SELECT * INTO v_sale FROM public.sales WHERE id = v_item.sale_id FOR UPDATE;
    IF NOT FOUND OR NOT public.is_restorable_manual_sale(v_sale) THEN
      RAISE EXCEPTION 'This sale cannot be restored here. Use Transaction Corrections for POS bills.';
    END IF;
    SELECT COALESCE(sum(quantity_restored), 0)::integer INTO v_restored
    FROM public.sales_restorations WHERE sale_id = v_sale.id AND adjustment_sale_id IS NOT NULL;
    IF v_item.quantity > v_sale.quantity - v_restored THEN
      RAISE EXCEPTION 'The available quantity has changed. Reload this date and update the restoration.';
    END IF;

    v_revenue := round(v_sale.revenue * (v_restored + v_item.quantity) / v_sale.quantity, 2)
      - round(v_sale.revenue * v_restored / v_sale.quantity, 2);
    INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
    VALUES (v_sale.product_id, -v_item.quantity, -v_revenue, v_date)
    RETURNING id INTO v_adjustment;
    INSERT INTO public.sales_restorations (sale_id, product_id, quantity_restored, restored_by,
      original_quantity, sale_date, adjustment_sale_id, request_id)
    VALUES (v_sale.id, v_sale.product_id, v_item.quantity, auth.uid(), v_sale.quantity,
      v_sale.sale_date, v_adjustment, p_request_id);
    UPDATE public.products SET current_stock = current_stock + v_item.quantity, updated_at = now()
    WHERE id = v_sale.product_id;
  END LOOP;
  RETURN jsonb_array_length(v_items);
END;
$$;

REVOKE ALL ON FUNCTION public.is_restorable_manual_sale(public.sales),
  public.record_manual_sales(uuid,date,jsonb), public.get_restorable_manual_sales(date),
  public.restore_manual_sales(uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_manual_sales(uuid,date,jsonb),
  public.get_restorable_manual_sales(date), public.restore_manual_sales(uuid,jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
