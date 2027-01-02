BEGIN;

CREATE FUNCTION public.get_last_purchase_unit_costs(p_supplier_id uuid, p_product_ids uuid[])
RETURNS TABLE (product_id uuid, unit_cost numeric, prices_include_vat boolean)
LANGUAGE sql STABLE SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT ON (line.product_id) line.product_id, line.unit_cost, invoice.prices_include_vat
  FROM public.supplier_invoice_lines line
  JOIN public.supplier_invoices invoice ON invoice.id = line.invoice_id
  WHERE (SELECT public.can_manage_supplier_purchasing())
    AND invoice.supplier_id = p_supplier_id AND line.product_id = ANY(p_product_ids)
    AND line.quantity > 0
  ORDER BY line.product_id, invoice.received_date DESC, invoice.invoice_date DESC, invoice.created_at DESC, invoice.id DESC;
$$;

REVOKE ALL ON FUNCTION public.get_last_purchase_unit_costs(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_last_purchase_unit_costs(uuid, uuid[]) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
