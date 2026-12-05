CREATE TABLE public.purchase_receipts (
  id uuid PRIMARY KEY,
  purchase_date date NOT NULL,
  created_by uuid REFERENCES public.profiles(id),
  revision integer NOT NULL DEFAULT 0,
  last_request_id uuid
);
ALTER TABLE public.purchase_receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Administrators read purchase receipts" ON public.purchase_receipts FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role IN ('admin','super_admin')));
REVOKE ALL ON public.purchase_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.purchase_receipts TO authenticated;

ALTER TABLE public.purchases ADD COLUMN receipt_id uuid REFERENCES public.purchase_receipts(id);
-- Historical rows have no reliable receipt ID. Preserve each as an independently editable receipt.
INSERT INTO public.purchase_receipts(id, purchase_date, created_by)
SELECT id, purchase_date, (SELECT id FROM public.profiles WHERE id = purchases.created_by) FROM public.purchases;
UPDATE public.purchases SET receipt_id = id;
ALTER TABLE public.purchases ALTER COLUMN receipt_id SET NOT NULL;
CREATE UNIQUE INDEX purchases_receipt_product ON public.purchases(receipt_id, product_id);
REVOKE INSERT, UPDATE, DELETE ON public.purchases FROM PUBLIC, anon, authenticated;

CREATE TABLE public.inventory_movements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id uuid NOT NULL,
  product_name text NOT NULL,
  sku text NOT NULL,
  previous_stock integer NOT NULL,
  current_stock integer NOT NULL,
  reason text NOT NULL,
  reference text,
  actor_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inventory_movements_product_time ON public.inventory_movements(product_id, id DESC);
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Management reads inventory movements" ON public.inventory_movements FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role IN ('manager','admin','super_admin')));
REVOKE ALL ON public.inventory_movements FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.inventory_movements TO authenticated;

CREATE FUNCTION public.record_inventory_movement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_previous integer := CASE WHEN TG_OP = 'INSERT' THEN 0 ELSE coalesce(OLD.current_stock, 0) END;
BEGIN
  IF coalesce(NEW.current_stock, 0) <> v_previous THEN
    INSERT INTO public.inventory_movements(product_id, product_name, sku, previous_stock, current_stock, reason, reference, actor_id)
    VALUES (NEW.id, NEW.name, NEW.sku, v_previous, coalesce(NEW.current_stock, 0),
      coalesce(nullif(current_setting('app.inventory_reason', true), ''), CASE WHEN TG_OP = 'INSERT' THEN 'Opening stock' ELSE 'Stock adjustment' END),
      nullif(current_setting('app.inventory_reference', true), ''), auth.uid());
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.record_inventory_movement() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER record_inventory_movement AFTER INSERT OR UPDATE OF current_stock ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.record_inventory_movement();

CREATE FUNCTION public.save_purchase_receipt(p_receipt_id uuid, p_request_id uuid, p_expected_revision integer,
  p_purchase_date date, p_items jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_receipt public.purchase_receipts%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role IN ('admin','super_admin')) THEN
    RAISE EXCEPTION 'Active administrator required' USING ERRCODE = '42501';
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
REVOKE ALL ON FUNCTION public.save_purchase_receipt(uuid,uuid,integer,date,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_purchase_receipt(uuid,uuid,integer,date,jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.pos_sync_damage_operation_v2(
  p_client_operation_id uuid, p_created_at timestamptz, p_items jsonb,
  p_terminal_id uuid, p_cashier_session_id uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_existing public.sale_transactions%ROWTYPE;
  v_id uuid;
BEGIN
  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND OR NOT v_actor.is_active OR v_actor.role NOT IN ('staff','admin','super_admin') THEN
    RAISE EXCEPTION 'Active POS account required' USING ERRCODE = '42501';
  END IF;
  IF p_client_operation_id IS NULL OR p_terminal_id IS NULL THEN RAISE EXCEPTION 'Operation and terminal are required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_operation_id::text, 0));
  SELECT * INTO v_existing FROM public.sale_transactions WHERE client_operation_id = p_client_operation_id;
  IF FOUND THEN
    IF v_existing.cashier_id IS DISTINCT FROM auth.uid() OR v_existing.kind <> 'damage' THEN
      RAISE EXCEPTION 'Operation belongs to another transaction';
    END IF;
    RETURN v_existing.id;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF v_actor.role = 'staff' THEN
    PERFORM id FROM public.cashier_sessions WHERE id = p_cashier_session_id
      AND cashier_id = auth.uid() AND terminal_id = p_terminal_id AND status = 'active' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ACTIVE_CASHIER_SESSION_REQUIRED' USING ERRCODE = '42501'; END IF;
  END IF;
  PERFORM public.register_pos_terminal(p_terminal_id, NULL);
  PERFORM set_config('app.inventory_reason', 'POS damage', true);
  PERFORM set_config('app.inventory_reference', p_client_operation_id::text, true);
  v_id := public.pos_sync_damage_operation(p_client_operation_id, p_created_at, p_items);
  UPDATE public.sale_transactions SET terminal_id = p_terminal_id,
    cashier_session_id = CASE WHEN v_actor.role = 'staff' THEN p_cashier_session_id ELSE NULL END WHERE id = v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.pos_sync_damage_operation_v2(uuid,timestamptz,jsonb,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_sync_damage_operation_v2(uuid,timestamptz,jsonb,uuid,uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.pos_sync_damage_operation(uuid,timestamptz,jsonb) FROM PUBLIC, anon, authenticated;

ALTER FUNCTION public.approve_stock_updates(date,text) RENAME TO approve_stock_updates_internal;
REVOKE ALL ON FUNCTION public.approve_stock_updates_internal(date,text) FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.approve_stock_updates(p_update_date date, p_session_label text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role IN ('admin','super_admin')) THEN
    RAISE EXCEPTION 'Active administrator required' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('app.inventory_reason', 'Stock count approved', true);
  PERFORM set_config('app.inventory_reference', concat(p_update_date, ' / ', btrim(p_session_label)), true);
  RETURN public.approve_stock_updates_internal(p_update_date, p_session_label);
END;
$$;
REVOKE ALL ON FUNCTION public.approve_stock_updates(date,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_stock_updates(date,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.handle_damage_report(damage_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_line jsonb;
  v_product uuid;
  v_quantity integer;
  v_damage uuid;
  v_results jsonb := '[]';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role IN ('admin','super_admin')) THEN
    RAISE EXCEPTION 'Active administrator required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(damage_data) = 'object' THEN damage_data := damage_data->'damage_data'; END IF;
  IF jsonb_typeof(damage_data) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Provide a list of damaged products'; END IF;

  -- Use a stable order when two reports contain the same products.
  FOR v_line IN SELECT value FROM jsonb_array_elements(damage_data) ORDER BY value->>'product_id'
  LOOP
    BEGIN
      v_product := (v_line->>'product_id')::uuid;
      v_quantity := (v_line->>'quantity')::integer;
      IF v_product IS NULL OR coalesce(v_quantity, 0) <= 0 OR coalesce(btrim(v_line->>'reason'), '') = '' THEN
        RAISE EXCEPTION 'Product, positive quantity and reason are required';
      END IF;
      INSERT INTO public.damages(product_id, quantity, reason, damage_date, created_by)
      VALUES (v_product, v_quantity, btrim(v_line->>'reason'), coalesce((v_line->>'damage_date')::date, current_date), auth.uid())
      RETURNING id INTO v_damage;
      PERFORM set_config('app.inventory_reason', 'Damage report', true);
      PERFORM set_config('app.inventory_reference', v_damage::text, true);
      UPDATE public.products SET current_stock = current_stock - v_quantity, updated_at = now()
        WHERE id = v_product AND current_stock >= v_quantity;
      IF NOT FOUND THEN RAISE EXCEPTION 'Insufficient stock for this damage report'; END IF;
      v_results := v_results || jsonb_build_array(jsonb_build_object('product_id', v_product, 'damage_id', v_damage, 'stock_update', 'updated'));
    EXCEPTION WHEN OTHERS THEN
      v_results := v_results || jsonb_build_array(jsonb_build_object('product_id', v_line->>'product_id', 'error', SQLERRM));
    END;
  END LOOP;
  RETURN jsonb_build_object('success', jsonb_array_length(v_results) > 0, 'results', v_results);
END;
$$;
REVOKE ALL ON FUNCTION public.handle_damage_report(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.handle_damage_report(jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
