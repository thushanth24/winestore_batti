BEGIN;

CREATE OR REPLACE FUNCTION public.pos_get_customer_invoices(
  p_session_id uuid, p_customer_id uuid, p_page integer DEFAULT 0
) RETURNS TABLE (
  id uuid,
  bill_reference text,
  sale_date date,
  kind text,
  status text,
  correction_state text,
  total numeric,
  discount_amount numeric,
  cash_received numeric,
  payment_method text,
  items jsonb,
  bottles jsonb,
  payments jsonb
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.cashier_sessions drawer
    JOIN public.profiles cashier ON cashier.id = drawer.cashier_id
    WHERE drawer.id = p_session_id AND drawer.cashier_id = auth.uid() AND drawer.status = 'active'
      AND cashier.is_active AND cashier.role IN ('staff', 'admin', 'super_admin')
  ) THEN
    RAISE EXCEPTION 'Active cashier session required' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.credit_customers customer WHERE customer.id = p_customer_id AND customer.is_active) THEN
    RAISE EXCEPTION 'Active credit customer required';
  END IF;

  RETURN QUERY
  SELECT bill.id, bill.bill_reference, bill.sale_date, bill.kind::text, bill.status::text,
    bill.correction_state::text, bill.total, bill.discount_amount, bill.cash_received, bill.payment_method::text,
    coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', item.id, 'name', coalesce(product.name, 'Unavailable product'), 'quantity', item.quantity,
        'unit_price', item.unit_price, 'bottle_unit_price', item.bottle_unit_price, 'line_type', item.line_type
      ) ORDER BY item.line_type, product.name, item.id)
      FROM public.sale_transaction_items item
      LEFT JOIN public.products product ON product.id = item.product_id
      WHERE item.transaction_id = bill.id
    ), '[]'::jsonb),
    coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', bottle.id, 'name', concat_ws(' ', bottle.type, bottle.unit),
        'quantity', bottle.quantity, 'unit_price', bottle.unit_price
      ) ORDER BY bottle.type, bottle.unit, bottle.id)
      FROM public.sale_transaction_bottles bottle WHERE bottle.transaction_id = bill.id
    ), '[]'::jsonb),
    coalesce((
      SELECT jsonb_agg(jsonb_build_object('method', payment.method, 'amount', payment.amount)
        ORDER BY payment.method, payment.id)
      FROM public.sale_transaction_payments payment WHERE payment.transaction_id = bill.id
    ), '[]'::jsonb)
  FROM (
    SELECT sale.id, sale.bill_reference, sale.sale_date, sale.created_at, sale.kind, sale.status,
      sale.correction_state, sale.total, sale.discount_amount, sale.cash_received, sale.payment_method
    FROM public.sale_transactions sale
    WHERE sale.credit_customer_id = p_customer_id AND sale.kind IN ('sale', 'return', 'exchange', 'bottle_purchase')
    ORDER BY sale.sale_date DESC, sale.created_at DESC, sale.id DESC
    LIMIT 21 OFFSET greatest(coalesce(p_page, 0), 0)::bigint * 20
  ) bill
  ORDER BY bill.sale_date DESC, bill.created_at DESC, bill.id DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_get_customer_invoices(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_get_customer_invoices(uuid, uuid, integer) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
