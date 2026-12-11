CREATE FUNCTION public.get_item_movement_report(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_from timestamptz;
  v_until timestamptz;
  v_coverage date;
  v_rows jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
      AND role IN ('manager', 'admin', 'super_admin')
  ) THEN
    RAISE EXCEPTION 'Stock report access is restricted' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
    OR p_to > (now() AT TIME ZONE 'Asia/Colombo')::date THEN
    RAISE EXCEPTION 'Select a valid report date range' USING ERRCODE = '22023';
  END IF;

  v_from := p_from::timestamp AT TIME ZONE 'Asia/Colombo';
  v_until := (p_to + 1)::timestamp AT TIME ZONE 'Asia/Colombo';
  SELECT (min(occurred_at) AT TIME ZONE 'Asia/Colombo')::date INTO v_coverage
  FROM public.inventory_movements;
  IF v_coverage IS NULL OR p_from < v_coverage THEN
    RETURN jsonb_build_object('available_from', v_coverage, 'rows', NULL);
  END IF;

  WITH changes AS (
    SELECT product_id, current_stock::bigint - previous_stock AS quantity,
      CASE
        WHEN reason = 'Purchase received' THEN 'received'
        WHEN reason IN ('POS sale', 'POS return', 'POS exchange', 'Sale reversal') THEN 'issue'
        ELSE 'adjustment'
      END AS movement_type
    FROM public.inventory_movements
    WHERE occurred_at >= v_from AND occurred_at < v_until
  ), totals AS (
    SELECT product_id,
      sum(quantity) FILTER (WHERE movement_type = 'received') AS received,
      sum(quantity) FILTER (WHERE movement_type = 'issue') AS issue,
      sum(quantity) FILTER (WHERE movement_type = 'adjustment') AS adjustment
    FROM changes GROUP BY product_id
  ), report AS (
    SELECT p.id, p.sku AS item_ref, p.name AS description, 'PCS' AS packing,
      coalesce(c.name, 'Uncategorized') AS item_group,
      coalesce(receipt.quantity, 0) AS last_received,
      coalesce(before_range.current_stock, since_start.previous_stock, p.current_stock, 0) AS opening,
      coalesce(t.received, 0) AS received, coalesce(t.issue, 0) AS issue,
      0 AS transfer, coalesce(t.adjustment, 0) AS adjustment,
      coalesce(before_range.current_stock, since_start.previous_stock, p.current_stock, 0)
        + coalesce(t.received, 0) + coalesce(t.issue, 0)
        + coalesce(t.adjustment, 0) AS closing
    FROM public.products p
    LEFT JOIN public.categories c ON c.id = p.category_id
    LEFT JOIN totals t ON t.product_id = p.id
    LEFT JOIN LATERAL (
      SELECT m.current_stock FROM public.inventory_movements m
      WHERE m.product_id = p.id AND m.occurred_at < v_from ORDER BY m.id DESC LIMIT 1
    ) before_range ON true
    LEFT JOIN LATERAL (
      SELECT m.previous_stock FROM public.inventory_movements m
      WHERE m.product_id = p.id AND m.occurred_at >= v_from ORDER BY m.id LIMIT 1
    ) since_start ON true
    LEFT JOIN LATERAL (
      SELECT pr.quantity FROM public.purchases pr
      WHERE pr.product_id = p.id AND pr.purchase_date < p_from
      ORDER BY pr.purchase_date DESC, pr.created_at DESC, pr.id DESC LIMIT 1
    ) receipt ON true
    WHERE p.created_at < v_until OR t.product_id IS NOT NULL
  )
  SELECT coalesce(jsonb_agg(to_jsonb(report) ORDER BY item_group, item_ref, description, id), '[]') INTO v_rows
  FROM report;

  RETURN jsonb_build_object('available_from', v_coverage, 'rows', v_rows);
END;
$$;

REVOKE ALL ON FUNCTION public.get_item_movement_report(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_item_movement_report(date, date) TO authenticated;
