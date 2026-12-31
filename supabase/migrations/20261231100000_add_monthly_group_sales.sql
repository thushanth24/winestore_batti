BEGIN;

CREATE FUNCTION public.monthly_sales_detail(p_from date, p_to date)
RETURNS TABLE (
  supplier_id uuid, category_id uuid, quantity numeric, tran_amount numeric,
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
      SELECT coalesce(purchase.supplier_id, product.supplier_id) AS supplier_id,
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
    )
    SELECT * FROM costed_sales;
$$;

REVOKE ALL ON FUNCTION public.monthly_sales_detail(date, date) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.get_monthly_group_sales(p_month date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Colombo')::date;
  period_end date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role = 'manager') THEN
    RAISE EXCEPTION 'Manager access is required' USING ERRCODE = '42501';
  END IF;
  IF p_month IS NULL OR NOT isfinite(p_month) OR extract(day FROM p_month) <> 1 OR p_month > today THEN
    RAISE EXCEPTION 'Select a valid report month' USING ERRCODE = '22023';
  END IF;
  period_end := least((p_month + interval '1 month')::date - 1, today);

  RETURN (
    WITH group_codes (description, code) AS (
      VALUES ('ARRACK', '01'), ('BEER', '02'), ('VODKA', '03'), ('WHISKY', '04'), ('BRANDY', '05'),
        ('WINE', '06'), ('GIN', '07'), ('RUM', '08'), ('EMPTY', '09'), ('TEQUILA', '10'), ('TODDY', '11')
    ), group_sales AS (
      SELECT coalesce(main.id, category.id) AS group_id,
        coalesce(main.name, category.name, 'Uncategorized') AS description, detail.*
      FROM public.monthly_sales_detail(p_month, period_end) detail
      LEFT JOIN public.categories category ON category.id = detail.category_id
      LEFT JOIN public.main_categories main ON main.id = category.main_category_id
    ), summary AS (
      SELECT group_id, grouping(group_id) = 1 AS is_total,
        CASE WHEN grouping(group_id) = 1 THEN 'Total' ELSE description END AS description,
        coalesce(sum(quantity), 0) AS quantity, coalesce(sum(disc_amount), 0) AS disc_amount,
        coalesce(sum(tran_amount - disc_amount), 0) AS net_amount,
        coalesce(bool_or(uses_catalog_cost), false) AS uses_catalog_cost,
        CASE WHEN NOT coalesce(bool_or(missing_cost), false) THEN coalesce(sum(cost), 0) END AS total_cost
      FROM group_sales GROUP BY GROUPING SETS ((group_id, description), ())
    ), amounts AS (
      SELECT summary.*, group_codes.code, net_amount - total_cost AS profit_amount
      FROM summary LEFT JOIN group_codes ON group_codes.description = upper(btrim(summary.description))
    ), report_rows AS (
      SELECT row.*, round(row.profit_amount * 100 / nullif(row.net_amount, 0), 2) AS gp_percent,
        CASE WHEN NOT row.is_total THEN round(row.net_amount * 100 / nullif(total.net_amount, 0), 2) END AS sales_contribution_percent,
        CASE WHEN NOT row.is_total THEN round(row.profit_amount * 100 / nullif(total.profit_amount, 0), 2) END AS profit_contribution_percent
      FROM amounts row CROSS JOIN (SELECT net_amount, profit_amount FROM amounts WHERE is_total) total
    )
    SELECT jsonb_build_object(
      'from', p_month, 'to', period_end,
      'rows', coalesce(jsonb_agg(to_jsonb(report_rows) - 'is_total'
        ORDER BY group_id IS NULL, code NULLS LAST, description) FILTER (WHERE NOT is_total), '[]'::jsonb),
      'total', (jsonb_agg(to_jsonb(report_rows) - 'is_total') FILTER (WHERE is_total))->0
    ) FROM report_rows
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_monthly_group_sales(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_monthly_group_sales(date) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_monthly_supplier_sales(p_month date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Colombo')::date;
  period_end date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role = 'manager') THEN
    RAISE EXCEPTION 'Manager access is required' USING ERRCODE = '42501';
  END IF;
  IF p_month IS NULL OR NOT isfinite(p_month) OR extract(day FROM p_month) <> 1 OR p_month > today THEN
    RAISE EXCEPTION 'Select a valid report month' USING ERRCODE = '22023';
  END IF;
  period_end := least((p_month + interval '1 month')::date - 1, today);

  RETURN (
    WITH summary AS (
      SELECT supplier_id, grouping(supplier_id) = 1 AS is_total,
        coalesce(sum(quantity), 0) AS quantity, coalesce(sum(tran_amount), 0) AS tran_amount,
        coalesce(sum(disc_amount), 0) AS disc_amount, coalesce(sum(tran_amount - disc_amount), 0) AS net_amount,
        coalesce(bool_or(uses_catalog_cost), false) AS uses_catalog_cost,
        CASE WHEN NOT coalesce(bool_or(missing_cost), false) THEN coalesce(sum(cost), 0) END AS total_cost
      FROM public.monthly_sales_detail(p_month, period_end) GROUP BY GROUPING SETS ((supplier_id), ())
    ), report_rows AS (
      SELECT summary.*, supplier.code,
        CASE WHEN is_total THEN 'Total' ELSE coalesce(supplier.name, 'Unassigned supplier') END AS description,
        CASE WHEN net_amount <> 0 THEN round((net_amount - total_cost) * 100 / net_amount, 2) END AS gp_percent
      FROM summary LEFT JOIN public.suppliers supplier ON supplier.id = summary.supplier_id
    )
    SELECT jsonb_build_object(
      'from', p_month, 'to', period_end,
      'rows', coalesce(jsonb_agg(to_jsonb(report_rows) - 'is_total'
        ORDER BY supplier_id IS NULL, code NULLS LAST, description) FILTER (WHERE NOT is_total), '[]'::jsonb),
      'total', (jsonb_agg(to_jsonb(report_rows) - 'is_total') FILTER (WHERE is_total))->0
    ) FROM report_rows
  );
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;

