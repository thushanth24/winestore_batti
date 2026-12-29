BEGIN;

CREATE OR REPLACE FUNCTION public.pos_get_customer_payments(
  p_session_id uuid, p_customer_id uuid, p_page integer DEFAULT 0
) RETURNS TABLE (
  id uuid,
  entry_date date,
  amount numeric,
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
  SELECT entry.id, entry.entry_date, entry.amount,
    coalesce((
      SELECT jsonb_agg(jsonb_build_object('method', part->>'method', 'amount', part->'amount') ORDER BY ordinal)
      FROM jsonb_array_elements(entry.payment_breakdown) WITH ORDINALITY AS split(part, ordinal)
    ),
      jsonb_build_array(jsonb_build_object('method', entry.payment_method, 'amount', entry.amount)))
  FROM public.credit_ledger_entries entry
  WHERE entry.customer_id = p_customer_id AND entry.entry_type = 'payment'
  ORDER BY entry.created_at DESC, entry.id DESC
  LIMIT 21 OFFSET greatest(coalesce(p_page, 0), 0)::bigint * 20;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_get_customer_payments(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_get_customer_payments(uuid, uuid, integer) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
