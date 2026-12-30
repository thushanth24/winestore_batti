BEGIN;

CREATE TABLE public.pos_product_payouts (
  id uuid PRIMARY KEY,
  cashier_id uuid NOT NULL REFERENCES public.profiles(id),
  session_id uuid NOT NULL REFERENCES public.cashier_sessions(id),
  terminal_id uuid NOT NULL REFERENCES public.pos_terminals(id),
  business_date date NOT NULL,
  reason text NOT NULL CHECK (reason IN ('gift', 'damage')),
  items jsonb NOT NULL,
  total numeric(12,2) NOT NULL CHECK (total >= 0),
  expense_id bigint NOT NULL UNIQUE REFERENCES public.other_expense_entries(id),
  recorded_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.pos_product_payouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_product_payouts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.pos_product_payouts TO authenticated;
CREATE POLICY "Cashiers and management view product payouts" ON public.pos_product_payouts
  FOR SELECT TO authenticated USING (cashier_id = auth.uid() OR public.can_manage_payroll());

CREATE FUNCTION public.record_pos_product_payout(
  p_id uuid, p_session_id uuid, p_terminal_id uuid, p_reason text, p_items jsonb
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  existing public.pos_product_payouts%ROWTYPE;
  payout_date date;
  payout_total numeric(12,2);
  payout_expense bigint;
  payout_label text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('staff', 'admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Active POS account required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_session_id IS NULL OR p_terminal_id IS NULL
    OR p_reason IS NULL OR p_reason NOT IN ('gift', 'damage')
    OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'Select Gift or Damage and at least one product';
  END IF;
  IF jsonb_array_length(p_items) = 0 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) i
    WHERE coalesce((i->>'quantity')::numeric, 0) NOT BETWEEN 1 AND 99999
      OR (i->>'quantity')::numeric <> trunc((i->>'quantity')::numeric)
      OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = (i->>'product_id')::uuid)
  ) THEN RAISE EXCEPTION 'Invalid product or quantity'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('product-payout:' || p_id::text, 0));
  SELECT * INTO existing FROM public.pos_product_payouts WHERE id = p_id;
  IF FOUND THEN
    IF existing.cashier_id = auth.uid() AND existing.session_id = p_session_id
      AND existing.terminal_id = p_terminal_id AND existing.reason = p_reason AND existing.items = p_items THEN
      RETURN existing.id;
    END IF;
    RAISE EXCEPTION 'This product payout ID has already been used';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  SELECT coalesce((to_jsonb(s)->>'business_date')::date, (to_jsonb(s)->>'daily_drawer_date')::date,
    (s.opened_at AT TIME ZONE 'Asia/Colombo')::date) INTO payout_date
    FROM public.cashier_sessions s WHERE s.id = p_session_id AND s.cashier_id = auth.uid()
      AND s.terminal_id = p_terminal_id AND s.status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active cashier session required' USING ERRCODE = '42501'; END IF;
  IF payout_date <> (now() AT TIME ZONE 'Asia/Colombo')::date
    OR EXISTS (SELECT 1 FROM public.business_day_closures WHERE business_date = payout_date) THEN
    RAISE EXCEPTION 'Open today’s drawer before recording a product payout';
  END IF;

  PERFORM p.id FROM public.products p WHERE p.id IN (
    SELECT (i->>'product_id')::uuid FROM jsonb_array_elements(p_items) i
  ) ORDER BY p.id FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) i JOIN public.products p ON p.id = (i->>'product_id')::uuid
    WHERE (i->>'unit_price')::numeric IS DISTINCT FROM public.pos_bag_checkout_price(p.id, p.price, i)
      OR coalesce((i->>'bottle_unit_price')::numeric, 0) IS DISTINCT FROM public.pos_bottle_unit_price(p)
  ) THEN RAISE EXCEPTION 'An item price has changed. Refresh item data before recording the payout.'; END IF;
  IF EXISTS (
    SELECT 1 FROM (SELECT (i->>'product_id')::uuid AS id, sum((i->>'quantity')::integer) AS quantity
      FROM jsonb_array_elements(p_items) i GROUP BY 1) requested
    JOIN public.products p ON p.id = requested.id WHERE requested.quantity > p.current_stock
  ) THEN RAISE EXCEPTION 'Insufficient stock for this product payout'; END IF;

  SELECT sum((i->>'quantity')::integer * ((i->>'unit_price')::numeric + coalesce((i->>'bottle_unit_price')::numeric, 0)))
    INTO payout_total FROM jsonb_array_elements(p_items) i;
  payout_label := CASE p_reason WHEN 'gift' THEN 'Gift' ELSE 'Damage' END;
  INSERT INTO public.other_expense_entries (expense_date, label, amount, user_id)
    VALUES (payout_date, payout_label, payout_total, auth.uid()) RETURNING id INTO payout_expense;

  INSERT INTO public.pos_product_payouts
    (id, cashier_id, session_id, terminal_id, business_date, reason, items, total, expense_id)
    VALUES (p_id, auth.uid(), p_session_id, p_terminal_id, payout_date, p_reason, p_items, payout_total, payout_expense);

  PERFORM set_config('app.inventory_reason', 'POS payout - ' || payout_label, true);
  PERFORM set_config('app.inventory_reference', p_id::text, true);
  UPDATE public.products p SET current_stock = current_stock - requested.quantity, updated_at = now()
    FROM (SELECT (i->>'product_id')::uuid AS id, sum((i->>'quantity')::integer)::integer AS quantity
      FROM jsonb_array_elements(p_items) i GROUP BY 1) requested WHERE p.id = requested.id;
  IF p_reason = 'damage' THEN
    INSERT INTO public.damages (product_id, quantity, reason, damage_date, created_by)
      SELECT (i->>'product_id')::uuid, (i->>'quantity')::integer, 'POS payout - Damage (' || p_id::text || ')',
        payout_date, auth.uid() FROM jsonb_array_elements(p_items) i;
  END IF;
  RETURN p_id;
END;
$$;

REVOKE ALL ON FUNCTION public.record_pos_product_payout(uuid,uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_pos_product_payout(uuid,uuid,uuid,text,jsonb) TO authenticated;

-- Product expenses affect reporting while the cash paid out remains zero.
DO $migration$
DECLARE
  definition text := pg_get_functiondef('public.manager_close_sales_day(date)'::regprocedure);
  cash_expression text := 'v_cash + v_income - v_expenses';
BEGIN
  IF position(cash_expression IN definition) = 0 THEN
    RAISE EXCEPTION 'Could not locate the day closing cash calculation';
  END IF;
  definition := replace(definition, cash_expression, cash_expression ||
    ' + coalesce((SELECT sum(total) FROM public.pos_product_payouts WHERE business_date = p_close_date), 0)');
  EXECUTE definition;
END;
$migration$;

COMMIT;
