CREATE TABLE public.day_closing_cash (
  business_date date PRIMARY KEY,
  safe_cash numeric(14,2) CHECK (safe_cash >= 0),
  next_day_pay_in numeric(14,2) CHECK (next_day_pay_in >= 0)
);

CREATE TABLE public.day_closing_drawer_counts (
  session_id uuid PRIMARY KEY REFERENCES public.cashier_sessions(id),
  counts jsonb NOT NULL,
  counted_cash numeric(14,2) NOT NULL
);

CREATE TABLE public.day_closing_report_snapshots (
  business_date date PRIMARY KEY REFERENCES public.business_day_closures(business_date),
  report jsonb NOT NULL
);

ALTER TABLE public.day_closing_cash ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.day_closing_drawer_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.day_closing_report_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.day_closing_cash, public.day_closing_drawer_counts,
  public.day_closing_report_snapshots FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.build_day_closing_report(p_date date) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH transactions AS (
    SELECT * FROM public.sale_transactions WHERE sale_date = p_date AND status = 'completed'
  ), payment_totals AS (
    SELECT method, sum(amount) AS total
    FROM public.sale_transaction_payments JOIN transactions ON transactions.id = transaction_id
    GROUP BY method
  ), counter_payments AS (
    SELECT COALESCE(t.label, left(tx.terminal_id::text, 8), 'Unassigned') AS counter,
           COALESCE(sum(pay.amount) FILTER (WHERE pay.method = 'cash'), 0) AS cash,
           COALESCE(sum(pay.amount) FILTER (WHERE pay.method IN ('seylan', 'dfcc')), 0) AS card
    FROM transactions tx JOIN public.sale_transaction_payments pay ON pay.transaction_id = tx.id
    LEFT JOIN public.pos_terminals t ON t.id = tx.terminal_id
    GROUP BY tx.terminal_id, t.label
  ), item_totals AS (
    SELECT
      COALESCE(sum(abs(i.quantity) * i.unit_price) FILTER (WHERE i.line_type = 'sale'), 0) AS sales,
      COALESCE(sum(abs(i.quantity) * i.unit_price) FILTER (WHERE i.line_type = 'return'), 0) AS returns
    FROM transactions t JOIN public.sale_transaction_items i ON i.transaction_id = t.id
    WHERE t.kind <> 'damage'
  ), expense_totals AS (
    SELECT label, sum(amount) AS total FROM public.other_expense_entries
    WHERE expense_date = p_date AND label <> 'Credit' GROUP BY label
  ), drawers AS (
    SELECT s.id, s.status, s.opened_at, s.closed_at,
           COALESCE(t.label, left(s.terminal_id::text, 8)) AS counter,
           COALESCE(p.full_name, left(s.cashier_id::text, 8)) AS cashier,
           s.opening_cash, s.expected_cash, s.actual_cash, c.counts, c.counted_cash,
           COALESCE(c.counted_cash - s.expected_cash, s.cash_difference) AS difference
    FROM public.cashier_sessions s
    LEFT JOIN public.pos_terminals t ON t.id = s.terminal_id
    LEFT JOIN public.profiles p ON p.id = s.cashier_id
    LEFT JOIN public.day_closing_drawer_counts c ON c.session_id = s.id
    WHERE COALESCE(s.closed_at, s.opened_at) >= p_date::timestamp AT TIME ZONE 'Asia/Colombo'
      AND COALESCE(s.closed_at, s.opened_at) < (p_date + 1)::timestamp AT TIME ZONE 'Asia/Colombo'
  )
  SELECT jsonb_build_object(
    'date', p_date,
    'closed_at', (SELECT closed_at FROM public.business_day_closures WHERE business_date = p_date),
    'sales', item_totals.sales,
    'returns', item_totals.returns,
    'discounts', COALESCE((SELECT sum(discount_amount) FROM transactions), 0),
    'net', COALESCE((SELECT sum(total) FROM transactions WHERE kind <> 'damage'), 0),
    'payments', COALESCE((SELECT jsonb_object_agg(method, total) FROM payment_totals), '{}'::jsonb),
    'counters', COALESCE((SELECT jsonb_agg(to_jsonb(counter_payments) ORDER BY counter) FROM counter_payments), '[]'::jsonb),
    'expenses', COALESCE((SELECT jsonb_object_agg(label, total) FROM expense_totals), '{}'::jsonb),
    'credit_collections', COALESCE((SELECT sum(amount) FROM public.credit_ledger_entries
      WHERE entry_type = 'payment' AND entry_date = p_date), 0),
    'safe_cash', (SELECT safe_cash FROM public.day_closing_cash WHERE business_date = p_date),
    'next_day_pay_in', (SELECT next_day_pay_in FROM public.day_closing_cash WHERE business_date = p_date),
    'drawers', COALESCE((SELECT jsonb_agg(to_jsonb(drawers) ORDER BY counter, opened_at, id) FROM drawers), '[]'::jsonb)
  )
  FROM item_totals;
$$;

CREATE FUNCTION public.snapshot_day_closing_report() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.day_closing_report_snapshots (business_date, report)
  VALUES (NEW.business_date, public.build_day_closing_report(NEW.business_date)
    || jsonb_build_object('closed_at', NEW.closed_at));
  RETURN NEW;
END;
$$;

CREATE TRIGGER snapshot_day_closing_report
  AFTER INSERT ON public.business_day_closures
  FOR EACH ROW EXECUTE FUNCTION public.snapshot_day_closing_report();

CREATE FUNCTION public.get_day_closing_report(p_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE snapshot jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager', 'admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Only management can view day closing reports' USING ERRCODE = '42501';
  END IF;
  SELECT report INTO snapshot FROM public.day_closing_report_snapshots WHERE business_date = p_date;
  RETURN COALESCE(snapshot, public.build_day_closing_report(p_date))
    || jsonb_build_object('snapshot', snapshot IS NOT NULL);
END;
$$;

CREATE FUNCTION public.save_day_closing_cash(
  p_date date, p_safe_cash numeric, p_next_day_pay_in numeric
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager', 'admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Only management can record closing cash' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date OR EXISTS (
    SELECT 1 FROM public.business_day_closures WHERE business_date = p_date
  ) THEN
    RAISE EXCEPTION 'Closing cash can only be saved for an open business date that has started';
  END IF;
  INSERT INTO public.day_closing_cash VALUES (p_date, p_safe_cash, p_next_day_pay_in)
  ON CONFLICT (business_date) DO UPDATE SET
    safe_cash = excluded.safe_cash, next_day_pay_in = excluded.next_day_pay_in;
END;
$$;

CREATE FUNCTION public.save_day_closing_drawer_count(p_date date, p_session_id uuid, p_counts jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE counted numeric := 0;
DECLARE denomination text;
DECLARE quantity jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager', 'admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Only management can record drawer counts' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date OR EXISTS (
    SELECT 1 FROM public.business_day_closures WHERE business_date = p_date
  ) THEN
    RAISE EXCEPTION 'The business date is closed or has not started';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.cashier_sessions WHERE id = p_session_id AND closed_at IS NOT NULL
      AND (closed_at AT TIME ZONE 'Asia/Colombo')::date = p_date
    FOR UPDATE
  ) THEN
    RAISE EXCEPTION 'Select a drawer closed on this date';
  END IF;
  IF jsonb_typeof(p_counts) IS DISTINCT FROM 'object' OR p_counts = '{}'::jsonb THEN
    RAISE EXCEPTION 'Enter at least one denomination count';
  END IF;
  FOR denomination, quantity IN SELECT key, value FROM jsonb_each(p_counts) LOOP
    IF denomination NOT IN ('5000','2000','1000','500','100','50','20','10','5','2','1','0.50','0.25','0.10','0.05','0.02','0.01')
      OR jsonb_typeof(quantity) <> 'number' OR quantity::text !~ '^[0-9]{1,7}$' THEN
      RAISE EXCEPTION 'Counts must be non-negative whole numbers';
    END IF;
    counted := counted + denomination::numeric * quantity::text::numeric;
  END LOOP;
  INSERT INTO public.day_closing_drawer_counts VALUES (p_session_id, p_counts, counted)
  ON CONFLICT (session_id) DO UPDATE SET counts = excluded.counts, counted_cash = excluded.counted_cash;
END;
$$;

CREATE FUNCTION public.close_day_and_get_report(p_date date) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager', 'admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Only management can close the business day' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF NOT EXISTS (SELECT 1 FROM public.business_day_closures WHERE business_date = p_date) THEN
    PERFORM public.manager_close_sales_day(p_date);
  END IF;
  RETURN public.get_day_closing_report(p_date);
END;
$$;

REVOKE ALL ON FUNCTION public.build_day_closing_report(date), public.snapshot_day_closing_report(),
  public.get_day_closing_report(date), public.save_day_closing_cash(date, numeric, numeric),
  public.save_day_closing_drawer_count(date, uuid, jsonb), public.close_day_and_get_report(date)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_day_closing_report(date), public.save_day_closing_cash(date, numeric, numeric),
  public.save_day_closing_drawer_count(date, uuid, jsonb), public.close_day_and_get_report(date) TO authenticated;
