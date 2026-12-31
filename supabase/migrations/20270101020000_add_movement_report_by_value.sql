BEGIN;

CREATE FUNCTION public.sales_detail_by_product(p_from date, p_to date, p_excluded_skus text[])
RETURNS TABLE (
  product_id uuid, supplier_id uuid, category_id uuid, quantity numeric, tran_amount numeric,
  disc_amount numeric, cost numeric, missing_cost boolean, uses_catalog_cost boolean
)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
    WITH pos_lines AS (
      SELECT t.id AS bill_id, i.product_id, i.line_type,
        coalesce(source_bill.sale_date, original.sale_date, t.sale_date) AS cost_date,
        sum(CASE WHEN i.line_type = 'sale' THEN i.quantity ELSE -i.quantity END) AS quantity,
        sum(CASE WHEN i.line_type = 'sale' THEN i.quantity ELSE -i.quantity END * i.unit_price) AS tran_amount,
        CASE WHEN t.kind = 'reversal' THEN -coalesce(original.discount_amount, 0) ELSE t.discount_amount END AS bill_discount,
        CASE WHEN t.kind = 'reversal' THEN 'return' ELSE 'sale' END AS discount_line_type
      FROM public.sale_transactions t
      JOIN public.sale_transaction_items i ON i.transaction_id = t.id
      LEFT JOIN public.transaction_corrections c ON c.reversal_transaction_id = t.id AND t.kind = 'reversal'
      LEFT JOIN public.sale_transactions original ON original.id = c.original_transaction_id
      LEFT JOIN public.sale_transaction_items source ON source.id = i.source_sale_item_id
      LEFT JOIN public.sale_transactions source_bill ON source_bill.id = source.transaction_id
      WHERE t.status = 'completed' AND t.kind IN ('sale', 'return', 'exchange', 'reversal')
        AND t.sale_date BETWEEN p_from AND p_to
      GROUP BY t.id, i.product_id, i.line_type, cost_date, bill_discount, discount_line_type
    ), discount_weights AS (
      SELECT *, CASE WHEN line_type = discount_line_type THEN abs(tran_amount) ELSE 0 END AS weight
      FROM pos_lines
    ), discount_shares AS (
      SELECT *, sum(weight) OVER (PARTITION BY bill_id) AS total_weight,
        sum(weight) OVER (PARTITION BY bill_id ORDER BY product_id, line_type, cost_date ROWS UNBOUNDED PRECEDING) AS running_weight
      FROM discount_weights
    ), manual_restorations AS (
      -- Databases with the original restoration workflow have no linked adjustment ID.
      SELECT (to_jsonb(r)->>'adjustment_sale_id')::uuid AS adjustment_id, r.sale_id
      FROM public.sales_restorations r
      WHERE r.sale_date BETWEEN p_from AND p_to
    ), sales_lines AS (
      -- Allocate the bill discount to merchandise by value, preserving cents across the report.
      SELECT product_id, cost_date, quantity, tran_amount,
        coalesce(round(bill_discount * running_weight / nullif(total_weight, 0), 2)
          - round(bill_discount * (running_weight - weight) / nullif(total_weight, 0), 2), 0) AS disc_amount
      FROM discount_shares
      UNION ALL
      SELECT s.product_id, coalesce(original.sale_date, s.sale_date), s.quantity, s.revenue, 0
      FROM public.sales s
      LEFT JOIN manual_restorations r ON r.adjustment_id = s.id
      LEFT JOIN public.sales original ON original.id = r.sale_id
      WHERE s.sale_date BETWEEN p_from AND p_to
        AND (r.adjustment_id IS NOT NULL OR (
          s.quantity > 0 AND s.revenue >= 0 AND (
            to_jsonb(s)->>'manual_request_id' IS NOT NULL OR NOT EXISTS (
              -- Legacy sales rows have no source ID and may already be represented by a POS bill.
              SELECT 1 FROM public.sale_transaction_items i
              JOIN public.sale_transactions t ON t.id = i.transaction_id
              WHERE i.product_id = s.product_id AND t.status = 'completed'
                AND (t.sale_date = s.sale_date OR (t.created_at AT TIME ZONE 'Asia/Colombo')::date = s.sale_date)
            )
          )
        ))
    ), product_sales AS (
      SELECT product_id, cost_date, sum(quantity) AS quantity,
        sum(tran_amount) AS tran_amount, sum(disc_amount) AS disc_amount
      FROM sales_lines GROUP BY product_id, cost_date
    ), costed_sales AS (
      SELECT sale.product_id, coalesce(purchase.supplier_id, product.supplier_id) AS supplier_id,
        product.category_id, sale.quantity, sale.tran_amount, sale.disc_amount,
        sale.quantity * coalesce(purchase.cost_per_piece, product.purchase_price) AS cost,
        sale.quantity <> 0 AND purchase.cost_per_piece IS NULL AND product.purchase_price IS NULL AS missing_cost,
        sale.quantity <> 0 AND purchase.cost_per_piece IS NULL AND product.purchase_price IS NOT NULL AS uses_catalog_cost
      FROM product_sales sale
      LEFT JOIN public.products product ON product.id = sale.product_id
      LEFT JOIN LATERAL (
        -- POS does not track lots. Use the last supplier receipt available on the sale date.
        SELECT invoice.supplier_id,
          coalesce(line.net_amount, line.quantity * line.unit_cost)
            / nullif(line.quantity::numeric + line.free_quantity, 0) AS cost_per_piece
        FROM public.supplier_invoice_lines line
        JOIN public.supplier_invoices invoice ON invoice.id = line.invoice_id
        WHERE line.product_id = sale.product_id
          AND invoice.invoice_date <= sale.cost_date AND invoice.received_date <= sale.cost_date
        ORDER BY invoice.received_date DESC, invoice.invoice_date DESC, invoice.created_at DESC, invoice.id DESC
        LIMIT 1
      ) purchase ON true
      -- Filter after allocating discounts so other items keep their original net sales.
      WHERE NOT (coalesce(upper(btrim(product.sku)), '') = ANY(p_excluded_skus))
    )
    SELECT * FROM costed_sales;
$$;

REVOKE ALL ON FUNCTION public.sales_detail_by_product(date, date, text[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.monthly_sales_detail(p_from date, p_to date, p_excluded_skus text[])
RETURNS TABLE (
  supplier_id uuid, category_id uuid, quantity numeric, tran_amount numeric,
  disc_amount numeric, cost numeric, missing_cost boolean, uses_catalog_cost boolean
)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
    SELECT supplier_id, category_id, quantity, tran_amount, disc_amount, cost, missing_cost, uses_catalog_cost
    FROM public.sales_detail_by_product(p_from, p_to, p_excluded_skus);
$$;

REVOKE ALL ON FUNCTION public.monthly_sales_detail(date, date, text[]) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.inventory_report_unit_cost(p_product uuid, p_date date, p_catalog_cost numeric)
RETURNS numeric LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce((
    SELECT coalesce(line.net_amount, line.quantity * line.unit_cost)
      / nullif(line.quantity::numeric + line.free_quantity, 0)
    FROM public.supplier_invoice_lines line
    JOIN public.supplier_invoices invoice ON invoice.id = line.invoice_id
    WHERE line.product_id = p_product AND invoice.invoice_date <= p_date AND invoice.received_date <= p_date
    ORDER BY invoice.received_date DESC, invoice.invoice_date DESC, invoice.created_at DESC, invoice.id DESC
    LIMIT 1
  ), p_catalog_cost);
$$;

REVOKE ALL ON FUNCTION public.inventory_report_unit_cost(uuid, date, numeric) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.get_movement_value_report(p_from date, p_to date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  stock jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role = 'manager') THEN
    RAISE EXCEPTION 'Manager access is required' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_from > p_to
    OR p_to > (now() AT TIME ZONE 'Asia/Colombo')::date THEN
    RAISE EXCEPTION 'Select a valid report date range' USING ERRCODE = '22023';
  END IF;

  stock := public.get_item_movement_report(p_from, p_to);
  IF stock->'rows' = 'null'::jsonb THEN
    RETURN stock;
  END IF;

  RETURN (
    WITH purchase_lines AS (
      SELECT purchase.product_id, coalesce(line.net_amount, line.quantity * line.unit_cost,
               purchase.quantity * public.inventory_report_unit_cost(purchase.product_id, purchase.purchase_date, product.purchase_price)) AS purchase_value
      FROM public.purchases purchase
      LEFT JOIN public.supplier_invoice_lines line ON line.invoice_id = purchase.receipt_id AND line.product_id = purchase.product_id
      LEFT JOIN public.products product ON product.id = purchase.product_id
      WHERE purchase.purchase_date BETWEEN p_from AND p_to
    ), period_purchases AS (
      SELECT product_id, CASE WHEN count(*) = count(purchase_value) THEN sum(purchase_value) END AS purchase_value
      FROM purchase_lines GROUP BY product_id
    ), period_sales AS (
      SELECT product_id, CASE WHEN NOT bool_or(missing_cost) THEN coalesce(sum(cost), 0) END AS sales_cost,
        sum(tran_amount - disc_amount) AS retail
      FROM public.sales_detail_by_product(p_from, p_to, ARRAY[]::text[]) GROUP BY product_id
    ), stock_quantities AS (
      SELECT * FROM jsonb_to_recordset(stock->'rows') AS movement(id uuid, opening numeric, closing numeric)
    ), item_ids AS (
      SELECT id FROM stock_quantities
      UNION SELECT product_id FROM period_purchases
      UNION SELECT product_id FROM period_sales
    ), amounts AS (
      SELECT item.id, coalesce(product.sku, '') AS code, coalesce(product.name, 'Deleted or unidentified product') AS description,
        coalesce(main.name, category.name, 'Uncategorized') AS main_group,
        CASE WHEN main.id IS NOT NULL THEN category.name END AS subgroup,
        CASE WHEN product.id IS NULL THEN NULL WHEN coalesce(quantity.opening, 0) = 0 THEN 0
          ELSE round(quantity.opening * public.inventory_report_unit_cost(product.id, p_from - 1, product.purchase_price), 2) END AS opening,
        CASE WHEN purchases.product_id IS NULL THEN 0 ELSE round(purchases.purchase_value, 2) END AS purchases,
        CASE WHEN sales.retail IS NULL THEN 0 ELSE round(sales.sales_cost, 2) END AS sales_cost,
        round(coalesce(sales.retail, 0), 2) AS retail, 0 AS transfer,
        CASE WHEN product.id IS NULL THEN NULL WHEN coalesce(quantity.closing, 0) = 0 THEN 0
          ELSE round(quantity.closing * public.inventory_report_unit_cost(product.id, p_to, product.purchase_price), 2) END AS closing
      FROM item_ids item LEFT JOIN public.products product ON product.id = item.id
      LEFT JOIN stock_quantities quantity ON quantity.id = product.id
      LEFT JOIN period_purchases purchases ON purchases.product_id = item.id
      LEFT JOIN period_sales sales ON sales.product_id IS NOT DISTINCT FROM item.id
      LEFT JOIN public.categories category ON category.id = product.category_id
      LEFT JOIN public.main_categories main ON main.id = category.main_category_id
    )
    SELECT jsonb_build_object('available_from', stock->'available_from', 'rows', coalesce(jsonb_agg(
      to_jsonb(amounts) || jsonb_build_object('adjustment', closing - opening - purchases + sales_cost - transfer)
      ORDER BY main_group, subgroup NULLS FIRST, code, description, id
    ), '[]'::jsonb)) FROM amounts
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_movement_value_report(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_movement_value_report(date, date) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

