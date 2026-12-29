BEGIN;

CREATE OR REPLACE FUNCTION public.get_daily_cash_reconciliation(p_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE closing jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role = 'manager') THEN
    RAISE EXCEPTION 'Manager access is required' USING ERRCODE = '42501';
  END IF;
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date THEN
    RAISE EXCEPTION 'Select a business date up to today' USING ERRCODE = '22023';
  END IF;

  closing := public.get_day_closing_report(p_date);

  RETURN (
    WITH drawer_movements AS (
      SELECT movement.id, movement.movement_type, movement.reason, movement.amount, movement.recorded_at,
        coalesce(cashier.full_name, 'Unknown cashier') AS cashier
      FROM public.cash_movements movement
      LEFT JOIN public.profiles cashier ON cashier.id = movement.cashier_id
      -- Reuse the drawer IDs on the selected closing report for both live and saved days.
      WHERE EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(coalesce(nullif(closing->'drawers', 'null'::jsonb), '[]'::jsonb)) AS drawer(id uuid)
        WHERE drawer.id = movement.session_id
      )
    ), safe_totals AS (
      SELECT sum(CASE WHEN direction = 'deposit' THEN amount ELSE -amount END)
          FILTER (WHERE entry_date < p_date) AS previous,
        coalesce(sum(amount) FILTER (WHERE entry_date = p_date AND direction = 'deposit'), 0) AS deposits,
        coalesce(sum(amount) FILTER (WHERE entry_date = p_date AND direction = 'withdrawal'), 0) AS withdrawals,
        sum(CASE WHEN direction = 'deposit' THEN amount ELSE -amount END) AS net
      FROM public.safe_money_entries WHERE entry_date <= p_date
    ), credit_balances AS (
      SELECT entry.customer_id, customer.name,
        coalesce(sum(delta.amount) FILTER (WHERE entry.entry_date < p_date), 0) AS opening,
        sum(delta.amount) AS closing
      FROM public.credit_ledger_entries entry
      JOIN public.credit_customers customer ON customer.id = entry.customer_id
      CROSS JOIN LATERAL (SELECT CASE WHEN entry.entry_type = 'sale' THEN entry.amount ELSE -entry.amount END AS amount) delta
      WHERE entry.entry_date <= p_date
      GROUP BY entry.customer_id, customer.name
      HAVING sum(delta.amount) <> 0 OR bool_or(entry.entry_date = p_date)
    ), credit_activity AS (
      SELECT entry.id, entry.entry_type, entry.amount, entry.created_at, customer.name,
        sale.bill_reference, entry.payment_method,
        CASE WHEN entry.entry_type = 'payment' THEN entry.payment_breakdown END AS payment_breakdown
      FROM public.credit_ledger_entries entry
      JOIN public.credit_customers customer ON customer.id = entry.customer_id
      LEFT JOIN public.sale_transactions sale ON sale.id = entry.sale_transaction_id
      WHERE entry.entry_date = p_date
    )
    SELECT jsonb_build_object(
      'date', p_date,
      'snapshot', closing->'snapshot', 'closed_at', closing->'closed_at',
      'net_sales', closing->'net', 'payments', closing->'payments', 'expenses', closing->'expenses',
      'drawers', closing->'drawers', 'drawer_pay_ins', closing->'drawer_pay_ins',
      'cash_movements', coalesce((SELECT jsonb_agg(to_jsonb(m) - 'recorded_at' ORDER BY m.recorded_at, m.id) FROM drawer_movements m), '[]'::jsonb),
      'safe_totals', to_jsonb(safe_totals),
      'safe_movements', coalesce((
        SELECT jsonb_agg(jsonb_build_object('direction', direction, 'description', description, 'amount', amount) ORDER BY created_at, id)
        FROM public.safe_money_entries WHERE entry_date = p_date
      ), '[]'::jsonb),
      'credit_balances', coalesce((SELECT jsonb_agg(to_jsonb(b) - 'customer_id' ORDER BY lower(b.name), b.customer_id) FROM credit_balances b), '[]'::jsonb),
      'credit_activity', coalesce((SELECT jsonb_agg(to_jsonb(a) - 'created_at' ORDER BY a.created_at, a.id) FROM credit_activity a), '[]'::jsonb)
    ) FROM safe_totals
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_daily_cash_reconciliation(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_daily_cash_reconciliation(date) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
