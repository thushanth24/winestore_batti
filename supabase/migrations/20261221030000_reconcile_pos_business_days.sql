-- Assign the business date once, when the drawer opens.
ALTER TABLE public.cashier_sessions ADD COLUMN business_date date;

WITH reported_drawers AS (
  SELECT (drawer->>'id')::uuid AS id, min(report.business_date) AS business_date
  FROM public.day_closing_report_snapshots report
  CROSS JOIN LATERAL jsonb_array_elements(report.report->'drawers') AS drawer
  GROUP BY 1
), drawer_sales AS (
  SELECT cashier_session_id, min(sale_date) AS business_date
  FROM public.sale_transactions
  WHERE cashier_session_id IS NOT NULL AND status = 'completed' AND kind <> 'damage'
  GROUP BY cashier_session_id
)
UPDATE public.cashier_sessions s
SET business_date = CASE
  WHEN s.status = 'closed' THEN COALESCE(
    (SELECT business_date FROM reported_drawers WHERE id = s.id),
    (SELECT business_date FROM drawer_sales WHERE cashier_session_id = s.id),
    (s.opened_at AT TIME ZONE 'Asia/Colombo')::date
  )
  ELSE public.resolve_open_business_date((s.opened_at AT TIME ZONE 'Asia/Colombo')::date)
END;

ALTER TABLE public.cashier_sessions ALTER COLUMN business_date SET NOT NULL;
CREATE INDEX cashier_sessions_business_date_idx ON public.cashier_sessions(business_date);

CREATE FUNCTION public.set_cashier_session_business_date() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.business_date := public.resolve_open_business_date((NEW.opened_at AT TIME ZONE 'Asia/Colombo')::date);
  RETURN NEW;
END;
$$;
CREATE TRIGGER set_cashier_session_business_date
  BEFORE INSERT ON public.cashier_sessions
  FOR EACH ROW EXECUTE FUNCTION public.set_cashier_session_business_date();

CREATE OR REPLACE FUNCTION public.get_active_cashier_session(p_terminal_id uuid)
RETURNS SETOF public.cashier_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role IN ('staff', 'admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Active Cashier account required' USING ERRCODE = '42501';
  END IF;
  PERFORM public.register_pos_terminal(p_terminal_id, NULL);
  RETURN QUERY SELECT * FROM public.cashier_sessions
    WHERE cashier_id = auth.uid() AND terminal_id = p_terminal_id AND status = 'active';
END;
$$;

CREATE OR REPLACE FUNCTION public.open_cashier_session(p_terminal_id uuid, p_opening_cash numeric)
RETURNS public.cashier_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_result public.cashier_sessions;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active AND role IN ('staff', 'admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Active Cashier account required' USING ERRCODE = '42501';
  END IF;
  IF p_opening_cash IS NULL OR p_opening_cash < 0 THEN
    RAISE EXCEPTION 'Opening cash must be zero or greater';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  PERFORM public.register_pos_terminal(p_terminal_id, NULL);
  INSERT INTO public.cashier_sessions(cashier_id, terminal_id, opening_cash)
  VALUES (auth.uid(), p_terminal_id, p_opening_cash)
  ON CONFLICT (cashier_id, terminal_id) WHERE status = 'active' DO NOTHING
  RETURNING * INTO v_result;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cashier already has an open drawer on this terminal' USING ERRCODE = '23505';
  END IF;
  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.route_sale_transaction_business_date()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_requested_date DATE;
BEGIN
  v_requested_date := CASE
    WHEN TG_OP = 'INSERT' THEN COALESCE(
      (SELECT business_date FROM public.cashier_sessions WHERE id = NEW.cashier_session_id),
      (COALESCE(NEW.offline_created_at, NEW.created_at, now()) AT TIME ZONE 'Asia/Colombo')::date
    )
    ELSE NEW.sale_date
  END;
  NEW.sale_date := public.resolve_open_business_date(v_requested_date);
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.route_credit_ledger_business_date() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.entry_date := public.resolve_open_business_date(COALESCE(
    (SELECT sale_date FROM public.sale_transactions WHERE id = NEW.sale_transaction_id),
    (SELECT business_date FROM public.cashier_sessions WHERE id = NEW.cashier_session_id),
    NEW.entry_date
  ));
  RETURN NEW;
END;
$$;
CREATE TRIGGER route_credit_ledger_business_date
  BEFORE INSERT ON public.credit_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.route_credit_ledger_business_date();

CREATE OR REPLACE FUNCTION public.cashier_record_credit_payment(
  p_session_id uuid, p_terminal_id uuid, p_customer_id uuid, p_payments jsonb,
  p_request_id uuid, p_note text DEFAULT NULL
) RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_previous public.credit_ledger_entries%ROWTYPE;
  v_balance numeric;
  v_total numeric;
  v_count integer;
  v_cash_count integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=auth.uid() AND is_active AND role IN ('staff','admin','super_admin')) THEN
    RAISE EXCEPTION 'Active cashier required' USING ERRCODE='42501';
  END IF;
  IF p_request_id IS NULL OR jsonb_typeof(p_payments) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'A collection ID and payment details are required';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_payments) AS part(method text, amount numeric)
    WHERE method IS NULL OR method NOT IN ('cash','seylan','dfcc') OR amount IS NULL
      OR NOT (amount > 0 AND amount <= 9999999999.99) OR round(amount,2) <> amount) THEN
    RAISE EXCEPTION 'Enter a valid amount and payment method';
  END IF;
  SELECT sum(amount),count(*),count(*) FILTER (WHERE method='cash') INTO v_total,v_count,v_cash_count
    FROM jsonb_to_recordset(p_payments) AS part(method text, amount numeric);
  IF v_count NOT IN (1,2) OR (v_count=2 AND v_cash_count<>1) THEN
    RAISE EXCEPTION 'Choose one method or cash plus one card';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  SELECT * INTO v_previous FROM public.credit_ledger_entries WHERE id=p_request_id;
  IF FOUND THEN
    IF v_previous.recorded_by=auth.uid() AND v_previous.cashier_session_id=p_session_id
      AND v_previous.customer_id=p_customer_id AND v_previous.entry_type='payment'
      AND v_previous.payment_breakdown=p_payments AND v_previous.note IS NOT DISTINCT FROM nullif(btrim(p_note),'')
      AND EXISTS (SELECT 1 FROM public.cashier_sessions WHERE id=p_session_id AND terminal_id=p_terminal_id) THEN
      RETURN v_previous.balance_after;
    END IF;
    RAISE EXCEPTION 'This collection ID already belongs to another payment';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day',0));
  PERFORM id FROM public.cashier_sessions WHERE id=p_session_id AND cashier_id=auth.uid()
    AND terminal_id=p_terminal_id AND status='active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active cashier session required' USING ERRCODE='42501'; END IF;

  UPDATE public.credit_customers SET outstanding_balance=outstanding_balance-v_total,updated_at=now()
    WHERE id=p_customer_id AND is_active AND outstanding_balance>=v_total RETURNING outstanding_balance INTO v_balance;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment exceeds the active customer balance'; END IF;
  INSERT INTO public.credit_ledger_entries(id,customer_id,entry_type,amount,balance_after,payment_method,payment_breakdown,note,recorded_by,cashier_session_id)
  VALUES(p_request_id,p_customer_id,'payment',v_total,v_balance,CASE WHEN v_count=1 THEN p_payments->0->>'method' ELSE 'split' END,
    p_payments,nullif(btrim(p_note),''),auth.uid(),p_session_id);
  RETURN v_balance;
END;
$$;

CREATE OR REPLACE FUNCTION public.manager_record_credit_payment(
  p_customer_id UUID,
  p_payments JSONB,
  p_note TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_balance DECIMAL(12,2);
  v_new_balance DECIMAL(12,2);
  v_total DECIMAL(12,2);
  v_payment_count INTEGER;
  v_method_count INTEGER;
  v_cash_count INTEGER;
  v_card_count INTEGER;
  v_entry_id UUID;
  v_payment RECORD;
  v_summary_method TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
      AND role IN ('manager', 'admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Not authorized to record credit payments';
  END IF;

  IF p_payments IS NULL OR jsonb_typeof(p_payments) <> 'array' OR jsonb_array_length(p_payments) = 0 THEN
    RAISE EXCEPTION 'At least one payment is required';
  END IF;

  SELECT
    COALESCE(SUM((payment->>'amount')::decimal), 0),
    COUNT(*),
    COUNT(DISTINCT payment->>'method'),
    COUNT(*) FILTER (WHERE payment->>'method' = 'cash'),
    COUNT(*) FILTER (WHERE payment->>'method' IN ('seylan', 'dfcc'))
  INTO v_total, v_payment_count, v_method_count, v_cash_count, v_card_count
  FROM jsonb_array_elements(p_payments) AS payment;

  IF v_payment_count > 2 OR v_method_count <> v_payment_count THEN
    RAISE EXCEPTION 'Use one method or cash plus one card';
  END IF;

  FOR v_payment IN
    SELECT payment->>'method' AS method, (payment->>'amount')::decimal AS amount
    FROM jsonb_array_elements(p_payments) AS payment
  LOOP
    IF v_payment.method NOT IN ('cash', 'seylan', 'dfcc') THEN
      RAISE EXCEPTION 'Invalid payment method';
    END IF;
    IF v_payment.amount IS NULL OR v_payment.amount <= 0 THEN
      RAISE EXCEPTION 'Payment amounts must be greater than zero';
    END IF;
  END LOOP;

  IF v_payment_count = 2 AND (v_cash_count <> 1 OR v_card_count <> 1) THEN
    RAISE EXCEPTION 'Combined payment must contain cash plus one card';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));

  SELECT outstanding_balance INTO v_balance
  FROM public.credit_customers
  WHERE id = p_customer_id AND is_active
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Credit customer is not active or does not exist';
  END IF;

  IF v_total <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero';
  END IF;

  IF v_total > v_balance THEN
    RAISE EXCEPTION 'Payment cannot exceed outstanding balance (%)', v_balance;
  END IF;

  v_new_balance := v_balance - v_total;
  v_summary_method := CASE
    WHEN v_payment_count = 1 THEN p_payments->0->>'method'
    ELSE 'split'
  END;

  UPDATE public.credit_customers
  SET outstanding_balance = v_new_balance, updated_at = now()
  WHERE id = p_customer_id;

  INSERT INTO public.credit_ledger_entries (
    customer_id, entry_type, amount, balance_after, payment_method,
    payment_breakdown, note, recorded_by
  ) VALUES (
    p_customer_id, 'payment', v_total, v_new_balance, v_summary_method,
    p_payments, NULLIF(trim(p_note), ''), auth.uid()
  )
  RETURNING id INTO v_entry_id;

  RETURN v_entry_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_cash_movement(
  p_session_id uuid, p_terminal_id uuid, p_type text, p_amount numeric, p_reason text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  IF p_type NOT IN ('cash_in','cash_out') OR p_amount IS NULL OR p_amount <= 0 OR nullif(btrim(p_reason),'') IS NULL THEN
    RAISE EXCEPTION 'Valid type, amount and reason are required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.cashier_sessions s JOIN public.profiles p ON p.id = s.cashier_id
    WHERE s.id = p_session_id AND s.cashier_id = auth.uid() AND s.terminal_id = p_terminal_id
      AND s.status = 'active' AND p.is_active FOR UPDATE OF s) THEN
    RAISE EXCEPTION 'Active Cashier session required' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.cash_movements(session_id,cashier_id,terminal_id,movement_type,amount,reason)
  VALUES (p_session_id,auth.uid(),p_terminal_id,p_type,p_amount,btrim(p_reason)) RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_cashier_session(
  p_session_id uuid,p_actual_cash numeric,p_note text
) RETURNS public.cashier_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_actor public.profiles%ROWTYPE; v_session public.cashier_sessions;
BEGIN
  SELECT * INTO v_actor FROM public.profiles WHERE id=auth.uid();
  IF NOT FOUND OR NOT v_actor.is_active OR v_actor.role NOT IN ('manager','admin','super_admin') THEN
    RAISE EXCEPTION 'Management access required' USING ERRCODE='42501';
  END IF;
  IF p_actual_cash IS NULL OR p_actual_cash<0 OR nullif(btrim(p_note),'') IS NULL THEN
    RAISE EXCEPTION 'Actual cash and reconciliation note are required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  SELECT * INTO v_session FROM public.cashier_sessions
    WHERE id=p_session_id AND status IN ('active', 'pending_reconciliation') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This drawer has already been closed'; END IF;
  IF v_session.status = 'active' THEN
    v_session.expected_cash := public.cashier_session_expected_cash(p_session_id);
  END IF;
  UPDATE public.cashier_sessions SET status='closed',actual_cash=p_actual_cash,expected_cash=v_session.expected_cash,
    cash_difference=p_actual_cash-v_session.expected_cash,reconciled_by=auth.uid(),closed_by=auth.uid(),
    reconciliation_note=btrim(p_note),closed_at=coalesce(closed_at,now()) WHERE id=p_session_id RETURNING * INTO v_session;
  RETURN v_session;
END;
$$;

CREATE OR REPLACE FUNCTION public.build_day_closing_report(p_date date) RETURNS jsonb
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
    WHERE s.business_date = p_date
  )
  SELECT jsonb_build_object(
    'date', p_date,
    'closed_at', (SELECT closed_at FROM public.business_day_closures WHERE business_date = p_date),
    'sales', item_totals.sales,
    'returns', item_totals.returns,
    'discounts', COALESCE((SELECT sum(t.discount_amount - COALESCE(original.discount_amount, 0))
      FROM transactions t
      LEFT JOIN public.transaction_corrections c ON c.reversal_transaction_id = t.id
      LEFT JOIN public.sale_transactions original ON original.id = c.original_transaction_id), 0),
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

CREATE OR REPLACE FUNCTION public.save_day_closing_drawer_count(p_date date, p_session_id uuid, p_counts jsonb)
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
      AND status = 'closed' AND business_date = p_date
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
  ON CONFLICT (session_id) DO UPDATE SET counts = excluded.counts, counted_cash = excluded.counted_cash
  WHERE day_closing_drawer_counts.counts IS DISTINCT FROM excluded.counts;
END;
$$;

CREATE OR REPLACE FUNCTION public.clear_changed_drawer_pay_ins() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.day_closing_cash SET safe_cash = NULL, next_day_pay_in = NULL, drawer_pay_ins = NULL
  WHERE business_date = (SELECT business_date FROM public.cashier_sessions WHERE id = NEW.session_id)
    AND NOT EXISTS (SELECT 1 FROM public.business_day_closures WHERE business_date = day_closing_cash.business_date);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_counted_day_cash(p_date date, p_notes jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cash numeric;
  v_pay_in numeric;
  v_drawers jsonb;
  v_valid boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Only management can record closing cash' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF jsonb_typeof(p_notes) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Enter drawer pay-in amounts'; END IF;

  WITH sessions AS (
    SELECT s.id, s.closed_at, c.counted_cash,
      (SELECT coalesce(sum(key::numeric * value::numeric), 0)
       FROM jsonb_each_text(c.counts) WHERE key::numeric <= 10) AS coins,
      CASE WHEN jsonb_typeof(p_notes->s.id::text) = 'number'
        THEN (p_notes->>s.id::text)::numeric END AS notes
    FROM public.cashier_sessions s
    LEFT JOIN public.day_closing_drawer_counts c ON c.session_id = s.id
    WHERE s.business_date = p_date
  )
  SELECT sum(counted_cash), sum(coins + notes),
    jsonb_object_agg(id, jsonb_build_object('coins', coins, 'notes', notes, 'total', coins + notes)),
    count(*) = (SELECT count(*) FROM jsonb_object_keys(p_notes)) AND
      bool_and(closed_at IS NOT NULL AND counted_cash IS NOT NULL AND notes IS NOT NULL
        AND notes >= 0 AND notes = round(notes, 2) AND notes + coins <= counted_cash)
  INTO v_cash, v_pay_in, v_drawers, v_valid FROM sessions;

  IF v_valid IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Count every closed drawer and keep each pay-in within its counted cash';
  END IF;

  PERFORM public.save_day_closing_cash(p_date, v_cash - v_pay_in, v_pay_in);
  UPDATE public.day_closing_cash SET drawer_pay_ins = v_drawers WHERE business_date = p_date;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_day_closing_cash(p_date date, p_safe_cash numeric, p_next_day_pay_in numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Only management can record closing cash' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date OR EXISTS (
    SELECT 1 FROM public.business_day_closures WHERE business_date = p_date
  ) THEN
    RAISE EXCEPTION 'Closing cash can only be saved for an open business date that has started';
  END IF;
  IF p_safe_cash IS NULL OR p_next_day_pay_in IS NULL
    OR p_safe_cash < 0 OR p_next_day_pay_in < 0
    OR p_safe_cash <> round(p_safe_cash, 2) OR p_next_day_pay_in <> round(p_next_day_pay_in, 2) THEN
    RAISE EXCEPTION 'Enter valid safe cash and next-day pay-in amounts';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.cashier_sessions s
    LEFT JOIN public.day_closing_drawer_counts c ON c.session_id = s.id
    WHERE s.business_date = p_date
    HAVING COALESCE(bool_and(s.status = 'closed' AND c.counted_cash IS NOT NULL), true)
      AND COALESCE(sum(c.counted_cash), 0) = p_safe_cash + p_next_day_pay_in
  ) THEN
    RAISE EXCEPTION 'Count every closed drawer. Safe cash and next-day pay-in must add up to the counted cash.';
  END IF;
  INSERT INTO public.day_closing_cash (business_date, safe_cash, next_day_pay_in)
  VALUES (p_date, p_safe_cash, p_next_day_pay_in)
  ON CONFLICT (business_date) DO UPDATE SET
    safe_cash = excluded.safe_cash, next_day_pay_in = excluded.next_day_pay_in, drawer_pay_ins = NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.day_closing_blocker(p_date date) RETURNS text
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN bool_or(s.status <> 'closed' OR s.closed_at IS NULL)
      THEN 'Close or reconcile every drawer for this date.'
    WHEN bool_or(c.counted_cash IS NULL)
      THEN 'Save the note and coin counts for every drawer.'
    WHEN count(*) > 0 AND NOT EXISTS (
      SELECT 1 FROM public.day_closing_cash
      WHERE business_date = p_date AND safe_cash IS NOT NULL AND next_day_pay_in IS NOT NULL
    ) THEN 'Save safe cash and next-day pay-in.'
    WHEN count(*) > 0 AND sum(c.counted_cash) IS DISTINCT FROM (
      SELECT safe_cash + next_day_pay_in FROM public.day_closing_cash WHERE business_date = p_date
    ) THEN 'Safe cash and next-day pay-in must add up to the counted cash.'
  END
  FROM public.cashier_sessions s
  LEFT JOIN public.day_closing_drawer_counts c ON c.session_id = s.id
  WHERE s.business_date = p_date;
$$;

-- Keep the former catalog price for transactions created before a price change.
CREATE TABLE public.pos_product_price_history (
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  changed_at timestamptz NOT NULL,
  previous_price numeric(10,2) NOT NULL
);
CREATE INDEX pos_product_price_history_product_date_idx
  ON public.pos_product_price_history(product_id, changed_at);
ALTER TABLE public.pos_product_price_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_product_price_history FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.record_pos_product_price_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.pos_product_price_history(product_id, changed_at, previous_price)
    VALUES (OLD.id, clock_timestamp(), OLD.price);
  RETURN NEW;
END;
$$;
CREATE TRIGGER record_pos_product_price_change AFTER UPDATE OF price ON public.products
  FOR EACH ROW WHEN (OLD.price IS DISTINCT FROM NEW.price)
  EXECUTE FUNCTION public.record_pos_product_price_change();

CREATE FUNCTION public.pos_checkout_price(
  p_product_id uuid, p_current_price numeric, p_item jsonb, p_created_at timestamptz, p_opened_at timestamptz
) RETURNS numeric LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    -- A disconnected register can still display a price changed since its drawer opened.
    WHEN p_item @> '{"use_queued_price": true}' AND EXISTS (
      SELECT 1 FROM public.pos_product_price_history
      WHERE product_id = p_product_id AND changed_at >= GREATEST(p_opened_at, p_created_at - interval '30 days')
        AND previous_price = (p_item->>'unit_price')::numeric
    ) THEN (p_item->>'unit_price')::numeric
    ELSE COALESCE((
      SELECT previous_price FROM public.pos_product_price_history
      WHERE product_id = p_product_id AND changed_at > p_created_at
      ORDER BY changed_at
      LIMIT 1
    ), p_current_price)
  END;
$$;
REVOKE ALL ON FUNCTION public.pos_checkout_price(uuid,numeric,jsonb,timestamptz,timestamptz),
  public.record_pos_product_price_change() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.pos_complete_operation_internal(
  p_client_operation_id uuid,
  p_kind text,
  p_sale_items jsonb DEFAULT '[]'::jsonb,
  p_return_items jsonb DEFAULT '[]'::jsonb,
  p_bottles jsonb DEFAULT '[]'::jsonb,
  p_payments jsonb DEFAULT '[]'::jsonb,
  p_discount_amount numeric DEFAULT 0,
  p_cash_received numeric DEFAULT NULL,
  p_credit_customer_id uuid DEFAULT NULL,
  p_terminal_id uuid DEFAULT NULL,
  p_cashier_session_id uuid DEFAULT NULL,
  p_created_at timestamptz DEFAULT now()
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_existing public.sale_transactions%ROWTYPE;
  v_transaction_id uuid;
  v_business_date date;
  v_opened_at timestamptz;
  v_sale_total numeric(12,2) := 0;
  v_return_total numeric(12,2) := 0;
  v_bottle_credit numeric(12,2) := 0;
  v_total numeric(12,2);
  v_payment_total numeric(12,2) := 0;
  v_credit_amount numeric(12,2) := 0;
  v_method_count integer := 0;
  v_payment_count integer := 0;
  v_price numeric;
  v_priced_bottles jsonb := '[]'::jsonb;
  v_bottle record;
  v_customer public.credit_customers%ROWTYPE;
BEGIN
  SELECT * INTO v_profile FROM public.profiles WHERE id=auth.uid();
  IF NOT FOUND OR NOT v_profile.is_active OR v_profile.role NOT IN ('staff','admin','super_admin') THEN
    RAISE EXCEPTION 'Active POS account required' USING ERRCODE='42501';
  END IF;
  IF p_client_operation_id IS NULL OR p_terminal_id IS NULL THEN
    RAISE EXCEPTION 'Operation and terminal identifiers are required';
  END IF;
  IF p_created_at IS NULL THEN RAISE EXCEPTION 'Transaction timestamp is required'; END IF;
  IF p_created_at > now() + interval '5 minutes' THEN RAISE EXCEPTION 'Transaction timestamp is in the future'; END IF;
  IF p_created_at < now() - interval '30 days' THEN RAISE EXCEPTION 'Offline transaction is too old for automatic posting'; END IF;
  IF p_kind NOT IN ('sale','return','bottle_purchase','exchange') THEN RAISE EXCEPTION 'Invalid transaction kind'; END IF;
  IF jsonb_typeof(p_sale_items) <> 'array' OR jsonb_typeof(p_return_items) <> 'array'
     OR jsonb_typeof(p_bottles) <> 'array' OR jsonb_typeof(p_payments) <> 'array' THEN
    RAISE EXCEPTION 'Transaction collections must be arrays';
  END IF;
  IF coalesce(p_discount_amount,0) < 0 THEN RAISE EXCEPTION 'Discount cannot be negative'; END IF;

  PERFORM public.register_pos_terminal(p_terminal_id, NULL);
  SELECT s.opened_at INTO v_opened_at FROM public.cashier_sessions s WHERE s.id=p_cashier_session_id
    AND s.cashier_id=auth.uid() AND s.terminal_id=p_terminal_id AND s.status='active';
  IF NOT FOUND THEN RAISE EXCEPTION 'ACTIVE_CASHIER_SESSION_REQUIRED' USING ERRCODE='42501'; END IF;
  IF p_created_at < v_opened_at - interval '5 minutes' THEN
    RAISE EXCEPTION 'The transaction predates this drawer session';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_operation_id::text,0));
  SELECT * INTO v_existing FROM public.sale_transactions WHERE client_operation_id=p_client_operation_id;
  IF FOUND THEN
    IF v_existing.cashier_id <> auth.uid() THEN RAISE EXCEPTION 'Operation belongs to another Cashier'; END IF;
    RETURN v_existing.id;
  END IF;

  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_sale_items||p_return_items) i
    WHERE coalesce((i->>'quantity')::integer,0)<=0
       OR NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id=(i->>'product_id')::uuid)) THEN
    RAISE EXCEPTION 'Invalid product or quantity';
  END IF;
  IF p_kind='sale' AND jsonb_array_length(p_sale_items)=0 THEN RAISE EXCEPTION 'Sale items are required'; END IF;
  IF p_kind='return' AND jsonb_array_length(p_return_items)=0 THEN RAISE EXCEPTION 'Return items are required'; END IF;
  IF p_kind='exchange' AND jsonb_array_length(p_return_items)=0 THEN RAISE EXCEPTION 'Exchange return items are required'; END IF;
  IF p_kind='bottle_purchase' AND (jsonb_array_length(p_sale_items)>0 OR jsonb_array_length(p_return_items)>0
      OR jsonb_array_length(p_bottles)=0) THEN RAISE EXCEPTION 'Bottle purchase payload is invalid'; END IF;

  PERFORM 1 FROM public.products p WHERE p.id IN (
    SELECT (i->>'product_id')::uuid FROM jsonb_array_elements(p_sale_items||p_return_items) i
  ) ORDER BY p.id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.products p
    LEFT JOIN (SELECT (i->>'product_id')::uuid id,sum((i->>'quantity')::integer) qty
      FROM jsonb_array_elements(p_sale_items) i GROUP BY 1) sold ON sold.id=p.id
    LEFT JOIN (SELECT (i->>'product_id')::uuid id,sum((i->>'quantity')::integer) qty
      FROM jsonb_array_elements(p_return_items) i GROUP BY 1) returned ON returned.id=p.id
    WHERE coalesce(sold.qty,0) > p.current_stock + coalesce(returned.qty,0)
  ) THEN RAISE EXCEPTION 'Insufficient stock'; END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_sale_items||p_return_items) i
    JOIN public.products p ON p.id=(i->>'product_id')::uuid
    WHERE i ? 'unit_price'
      AND (i->>'unit_price')::numeric IS DISTINCT FROM public.pos_checkout_price(p.id, p.price, i, p_created_at, v_opened_at)
  ) THEN RAISE EXCEPTION 'An item price has changed. Review the bill before completing it.'; END IF;

  SELECT coalesce(sum((i->>'quantity')::integer*public.pos_checkout_price(p.id,p.price,i,p_created_at,v_opened_at)),0) INTO v_sale_total
    FROM jsonb_array_elements(p_sale_items) i JOIN public.products p ON p.id=(i->>'product_id')::uuid;
  SELECT coalesce(sum((i->>'quantity')::integer*public.pos_checkout_price(p.id,p.price,i,p_created_at,v_opened_at)),0) INTO v_return_total
    FROM jsonb_array_elements(p_return_items) i JOIN public.products p ON p.id=(i->>'product_id')::uuid;
  FOR v_bottle IN
    SELECT btrim(i->>'type') AS type, btrim(i->>'unit') AS unit,
      (i->>'quantity')::integer AS qty, i ? 'unit_price' AS has_price, i->>'unit_price' AS unit_price
    FROM jsonb_array_elements(p_bottles) i
  LOOP
    IF coalesce(v_bottle.type, '') = '' OR coalesce(v_bottle.unit, '') = '' OR coalesce(v_bottle.qty, 0) <= 0 THEN
      RAISE EXCEPTION 'Invalid bottle entry';
    END IF;
    SELECT price INTO v_price FROM public.bottle_prices WHERE is_active
      AND lower(type) = lower(v_bottle.type) AND lower(unit) = lower(v_bottle.unit);
    IF NOT FOUND THEN RAISE EXCEPTION 'Bottle price not found'; END IF;

    IF v_bottle.has_price THEN
      v_price := v_bottle.unit_price::numeric;
    END IF;
    IF v_price IS NULL OR v_price NOT BETWEEN 0.01 AND 99999999.99 OR v_price <> trunc(v_price, 2) THEN
      RAISE EXCEPTION 'Invalid bottle unit price';
    END IF;
    v_bottle_credit := v_bottle_credit + v_price * v_bottle.qty;
    v_priced_bottles := v_priced_bottles || jsonb_build_object(
      'type', v_bottle.type, 'unit', v_bottle.unit, 'unit_price', v_price, 'quantity', v_bottle.qty
    );
  END LOOP;
  v_total := v_sale_total-v_return_total-v_bottle_credit-coalesce(p_discount_amount,0);
  IF p_discount_amount>0 AND (v_sale_total-v_return_total-v_bottle_credit<=0 OR
      p_discount_amount>=v_sale_total-v_return_total-v_bottle_credit) THEN RAISE EXCEPTION 'Invalid discount'; END IF;

  SELECT coalesce(sum((x->>'amount')::numeric),0),count(*),count(distinct x->>'method'),
    coalesce(sum((x->>'amount')::numeric) FILTER (WHERE x->>'method'='credit'),0)
  INTO v_payment_total,v_payment_count,v_method_count,v_credit_amount FROM jsonb_array_elements(p_payments) x;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_payments) x
    WHERE x->>'method' NOT IN ('cash','seylan','dfcc','credit') OR (x->>'amount')::numeric=0) THEN
    RAISE EXCEPTION 'Invalid payment';
  END IF;
  IF (v_total>0 AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_payments) x WHERE (x->>'amount')::numeric<=0))
     OR (v_total<0 AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_payments) x WHERE (x->>'amount')::numeric>=0)) THEN
    RAISE EXCEPTION 'Payment direction does not match the transaction total';
  END IF;
  IF v_payment_count<>v_method_count THEN RAISE EXCEPTION 'Duplicate payment method'; END IF;
  IF v_total=0 AND v_payment_count<>0 THEN RAISE EXCEPTION 'Zero total cannot have payments'; END IF;
  IF v_total<>0 AND (v_payment_count=0 OR v_payment_total<>v_total) THEN
    RAISE EXCEPTION 'Payments (%) do not equal total (%)',v_payment_total,v_total;
  END IF;
  IF v_total<0 AND (v_payment_count<>1 OR (p_payments->0->>'method')='credit') THEN
    RAISE EXCEPTION 'Refund requires one cash or card method';
  END IF;
  IF v_credit_amount>0 THEN
    IF p_credit_customer_id IS NULL THEN RAISE EXCEPTION 'Credit customer is required'; END IF;
    SELECT * INTO v_customer FROM public.credit_customers WHERE id=p_credit_customer_id AND is_active FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Credit customer is not active'; END IF;
    IF v_customer.credit_limit IS NOT NULL AND v_customer.outstanding_balance+v_credit_amount>v_customer.credit_limit THEN
      RAISE EXCEPTION 'Credit limit exceeded';
    END IF;
  ELSIF p_credit_customer_id IS NOT NULL THEN RAISE EXCEPTION 'Credit customer supplied without credit payment';
  END IF;

  INSERT INTO public.sale_transactions(cashier_id,kind,status,total,gross_total,return_total,bottle_credit,
    discount_amount,sale_date,cash_received,credit_customer_id,created_at,confirmed_by,confirmed_at,
    client_operation_id,offline_created_at,terminal_id,cashier_session_id,payment_method)
  VALUES(auth.uid(),p_kind,'pending',v_total,v_sale_total,v_return_total,v_bottle_credit,
    coalesce(p_discount_amount,0),(p_created_at AT TIME ZONE 'Asia/Colombo')::date,p_cash_received,
    p_credit_customer_id,p_created_at,auth.uid(),now(),p_client_operation_id,p_created_at,p_terminal_id,
    p_cashier_session_id,CASE WHEN v_payment_count=0 THEN NULL WHEN v_payment_count=1 THEN p_payments->0->>'method' ELSE 'split' END)
  RETURNING id, sale_date INTO v_transaction_id, v_business_date;

  INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type)
    SELECT v_transaction_id,p.id,(i->>'quantity')::integer,public.pos_checkout_price(p.id,p.price,i,p_created_at,v_opened_at),'sale'
    FROM jsonb_array_elements(p_sale_items) i JOIN public.products p ON p.id=(i->>'product_id')::uuid;
  INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type)
    SELECT v_transaction_id,p.id,(i->>'quantity')::integer,public.pos_checkout_price(p.id,p.price,i,p_created_at,v_opened_at),'return'
    FROM jsonb_array_elements(p_return_items) i JOIN public.products p ON p.id=(i->>'product_id')::uuid;
  INSERT INTO public.sale_transaction_bottles(transaction_id,type,unit,unit_price,quantity)
    SELECT v_transaction_id, b.type, b.unit, b.unit_price, sum(b.quantity)::integer
    FROM jsonb_to_recordset(v_priced_bottles) AS b(type text, unit text, unit_price numeric, quantity integer)
    GROUP BY b.type, b.unit, b.unit_price;
  INSERT INTO public.sale_transaction_payments(transaction_id,method,amount)
    SELECT v_transaction_id,x->>'method',(x->>'amount')::numeric FROM jsonb_array_elements(p_payments) x;

  INSERT INTO public.sales(product_id,quantity,revenue,sale_date)
    SELECT product_id,CASE WHEN line_type='sale' THEN quantity ELSE -quantity END,
      CASE WHEN line_type='sale' THEN quantity*unit_price ELSE -(quantity*unit_price) END,
      v_business_date
    FROM public.sale_transaction_items WHERE transaction_id=v_transaction_id;
  UPDATE public.products p SET current_stock=p.current_stock+m.delta,updated_at=now()
    FROM (SELECT product_id,sum(CASE WHEN line_type='return' THEN quantity ELSE -quantity END)::integer delta
      FROM public.sale_transaction_items WHERE transaction_id=v_transaction_id GROUP BY product_id) m
    WHERE p.id=m.product_id;

  IF v_credit_amount>0 THEN
    UPDATE public.credit_customers SET outstanding_balance=outstanding_balance+v_credit_amount,updated_at=now()
      WHERE id=p_credit_customer_id RETURNING * INTO v_customer;
    INSERT INTO public.credit_ledger_entries(customer_id,entry_type,amount,balance_after,sale_transaction_id,recorded_by)
      VALUES(p_credit_customer_id,'sale',v_credit_amount,v_customer.outstanding_balance,v_transaction_id,auth.uid());
  END IF;
  UPDATE public.sale_transactions SET status='completed' WHERE id=v_transaction_id;
  RETURN v_transaction_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.pos_complete_operation(
  p_client_operation_id uuid, p_kind text,
  p_sale_items jsonb DEFAULT '[]', p_return_items jsonb DEFAULT '[]',
  p_bottles jsonb DEFAULT '[]', p_payments jsonb DEFAULT '[]',
  p_discount_amount numeric DEFAULT 0, p_cash_received numeric DEFAULT NULL,
  p_credit_customer_id uuid DEFAULT NULL, p_terminal_id uuid DEFAULT NULL,
  p_cashier_session_id uuid DEFAULT NULL, p_created_at timestamptz DEFAULT now()
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_existing public.sale_transactions%ROWTYPE;
  v_credit_payment boolean := coalesce(p_payments @> '[{"method":"credit"}]'::jsonb, false);
  v_bill_id uuid;
BEGIN
  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND OR NOT v_actor.is_active OR v_actor.role NOT IN ('staff', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Active POS account required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_operation_id::text, 0));
  SELECT * INTO v_existing FROM public.sale_transactions WHERE client_operation_id = p_client_operation_id;
  IF FOUND THEN
    IF v_existing.cashier_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Operation belongs to another cashier'; END IF;
    IF v_existing.status <> 'completed' THEN RAISE EXCEPTION 'This bill is already in the legacy transaction workflow'; END IF;
    RETURN v_existing.id;
  END IF;

  IF p_credit_customer_id IS NOT NULL AND NOT v_credit_payment
    AND NOT EXISTS (SELECT 1 FROM public.credit_customers WHERE id = p_credit_customer_id AND is_active) THEN
    RAISE EXCEPTION 'Credit customer is not active';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  PERFORM id FROM public.cashier_sessions WHERE id = p_cashier_session_id
    AND cashier_id = auth.uid() AND terminal_id = p_terminal_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACTIVE_CASHIER_SESSION_REQUIRED' USING ERRCODE = '42501'; END IF;

  PERFORM set_config('app.inventory_reason', CASE p_kind
    WHEN 'return' THEN 'POS return' WHEN 'exchange' THEN 'POS exchange' ELSE 'POS sale' END, true);
  PERFORM set_config('app.inventory_reference', p_client_operation_id::text, true);
  v_bill_id := public.pos_complete_operation_internal(p_client_operation_id, p_kind, p_sale_items, p_return_items,
    p_bottles, p_payments, p_discount_amount, p_cash_received, CASE WHEN v_credit_payment THEN p_credit_customer_id END, p_terminal_id,
    p_cashier_session_id, p_created_at);
  IF p_credit_customer_id IS NOT NULL AND NOT v_credit_payment THEN
    UPDATE public.sale_transactions SET credit_customer_id = p_credit_customer_id WHERE id = v_bill_id;
  END IF;
  RETURN v_bill_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.pos_sync_damage_operation_v2(
  p_client_operation_id uuid, p_created_at timestamptz, p_items jsonb,
  p_terminal_id uuid, p_cashier_session_id uuid
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_transaction_id UUID;
  v_existing public.sale_transactions%ROWTYPE;
  v_business_date DATE;
  v_damage_total DECIMAL(10,2);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=auth.uid()
      AND is_active AND role IN ('staff', 'admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Active POS account required' USING ERRCODE = '42501';
  END IF;
  IF p_client_operation_id IS NULL THEN
    RAISE EXCEPTION 'A client operation ID is required';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one damaged product is required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_operation_id::text, 0));

  SELECT * INTO v_existing FROM public.sale_transactions
    WHERE client_operation_id = p_client_operation_id;
  IF FOUND THEN
    IF v_existing.cashier_id IS DISTINCT FROM auth.uid() OR v_existing.kind <> 'damage' THEN
      RAISE EXCEPTION 'Operation belongs to another transaction';
    END IF;
    RETURN v_existing.id;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  SELECT business_date INTO v_business_date FROM public.cashier_sessions
    WHERE id=p_cashier_session_id AND cashier_id=auth.uid()
      AND terminal_id=p_terminal_id AND status='active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACTIVE_CASHIER_SESSION_REQUIRED' USING ERRCODE = '42501'; END IF;

  PERFORM public.register_pos_terminal(p_terminal_id, NULL);
  PERFORM set_config('app.inventory_reason', 'POS damage', true);
  PERFORM set_config('app.inventory_reference', p_client_operation_id::text, true);

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_items) item
    WHERE COALESCE((item->>'quantity')::integer, 0) <= 0
       OR NOT EXISTS (
         SELECT 1 FROM public.products product
         WHERE product.id = (item->>'product_id')::uuid
       )
  ) THEN
    RAISE EXCEPTION 'Invalid damaged product or quantity';
  END IF;

  PERFORM 1
  FROM public.products product
  WHERE product.id IN (
    SELECT (item->>'product_id')::uuid
    FROM jsonb_array_elements(p_items) item
  )
  ORDER BY product.id FOR UPDATE;

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT (item->>'product_id')::uuid AS product_id,
             SUM((item->>'quantity')::integer)::integer AS quantity
      FROM jsonb_array_elements(p_items) item
      GROUP BY (item->>'product_id')::uuid
    ) requested
    JOIN public.products product ON product.id = requested.product_id
    WHERE requested.quantity > product.current_stock
  ) THEN
    RAISE EXCEPTION 'Damaged quantity exceeds available stock';
  END IF;

  SELECT SUM(requested.quantity * product.price)
  INTO v_damage_total
  FROM (
    SELECT (item->>'product_id')::uuid AS product_id,
           SUM((item->>'quantity')::integer)::integer AS quantity
    FROM jsonb_array_elements(p_items) item
    GROUP BY (item->>'product_id')::uuid
  ) requested
  JOIN public.products product ON product.id = requested.product_id;

  INSERT INTO public.sale_transactions (
    cashier_id, kind, status, total, gross_total, return_total, bottle_credit,
    discount_amount, sale_date, created_at, confirmed_at, client_operation_id,
    offline_created_at, terminal_id, cashier_session_id
  ) VALUES (
    auth.uid(), 'damage', 'completed', 0, v_damage_total, 0, 0,
    0, v_business_date, COALESCE(p_created_at, now()), now(),
    p_client_operation_id, COALESCE(p_created_at, now()), p_terminal_id, p_cashier_session_id
  )
  RETURNING id INTO v_transaction_id;

  INSERT INTO public.sale_transaction_items (
    transaction_id, product_id, quantity, unit_price, line_type
  )
  SELECT v_transaction_id, requested.product_id, requested.quantity,
         product.price, 'sale'
  FROM (
    SELECT (item->>'product_id')::uuid AS product_id,
           SUM((item->>'quantity')::integer)::integer AS quantity
    FROM jsonb_array_elements(p_items) item
    GROUP BY (item->>'product_id')::uuid
  ) requested
  JOIN public.products product ON product.id = requested.product_id;

  INSERT INTO public.sales (product_id, quantity, revenue, sale_date, created_at)
  SELECT item.product_id, item.quantity, item.quantity * item.unit_price,
         v_business_date, COALESCE(p_created_at, now())
  FROM public.sale_transaction_items item
  WHERE item.transaction_id = v_transaction_id;

  INSERT INTO public.damages (
    product_id, quantity, reason, damage_date, created_by, created_at,
    source_transaction_id
  )
  SELECT item.product_id, item.quantity, 'Recorded from staff POS',
         v_business_date, auth.uid(), COALESCE(p_created_at, now()),
         v_transaction_id
  FROM public.sale_transaction_items item
  WHERE item.transaction_id = v_transaction_id;

  UPDATE public.products product
  SET current_stock = product.current_stock - movement.quantity,
      updated_at = now()
  FROM (
    SELECT product_id, SUM(quantity)::integer AS quantity
    FROM public.sale_transaction_items
    WHERE transaction_id = v_transaction_id
    GROUP BY product_id
  ) movement
  WHERE product.id = movement.product_id;

  RETURN v_transaction_id;
END;
$$;

DROP FUNCTION public.reverse_completed_transaction(uuid,text,text,uuid);

CREATE OR REPLACE FUNCTION public.reverse_completed_transaction(
  p_original_transaction_id uuid, p_reason text,
  p_correction_type text DEFAULT 'reversal', p_replacement_transaction_id uuid DEFAULT NULL,
  p_cashier_session_id uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_actor public.profiles%ROWTYPE; v_original public.sale_transactions%ROWTYPE;
  v_reversal uuid; v_credit numeric(12,2); v_customer public.credit_customers%ROWTYPE;
  v_session public.cashier_sessions%ROWTYPE; v_day date; v_credit_posted_at timestamptz;
BEGIN
  SELECT * INTO v_actor FROM public.profiles WHERE id=auth.uid();
  IF NOT FOUND OR NOT v_actor.is_active OR v_actor.role NOT IN ('manager','admin','super_admin') THEN
    RAISE EXCEPTION 'Manager or Administrator access required' USING ERRCODE='42501';
  END IF;
  IF p_correction_type IS NULL OR p_correction_type NOT IN ('reversal','correction')
     OR length(btrim(coalesce(p_reason,'')))<3
     OR (p_correction_type = 'correction') <> (p_replacement_transaction_id IS NOT NULL) THEN
    RAISE EXCEPTION 'A correction type and reason are required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  v_day := public.resolve_open_business_date((now() AT TIME ZONE 'Asia/Colombo')::date);
  -- Lock both bills in the same order before checking correction eligibility.
  PERFORM id FROM public.sale_transactions WHERE id IN (p_original_transaction_id, p_replacement_transaction_id)
    ORDER BY id FOR UPDATE;
  SELECT * INTO v_original FROM public.sale_transactions
    WHERE id=p_original_transaction_id FOR UPDATE;
  IF NOT FOUND OR v_original.status<>'completed' OR v_original.kind IN ('reversal','damage')
     OR v_original.correction_state<>'none' THEN RAISE EXCEPTION 'Transaction is not reversible'; END IF;
  IF p_replacement_transaction_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.sale_transactions WHERE id=p_replacement_transaction_id
      AND status='completed' AND correction_state='none' AND id<>p_original_transaction_id
  ) THEN RAISE EXCEPTION 'Replacement transaction must be completed'; END IF;

  -- Cash effects must be recorded in an open drawer, where they can be counted.
  IF EXISTS (SELECT 1 FROM public.sale_transaction_payments WHERE transaction_id=v_original.id AND method='cash' AND amount<>0) THEN
    SELECT * INTO v_session FROM public.cashier_sessions
    WHERE id=COALESCE(p_cashier_session_id, v_original.cashier_session_id) AND status='active' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Select the open drawer handling the cash reversal'; END IF;
    v_day := v_session.business_date;
  ELSIF p_cashier_session_id IS NOT NULL THEN
    RAISE EXCEPTION 'Select a drawer only for a cash reversal';
  END IF;

  -- Use the same product lock order as checkout before checking stock again.
  PERFORM id FROM public.products WHERE id IN (
    SELECT product_id FROM public.sale_transaction_items WHERE transaction_id=v_original.id
  ) ORDER BY id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.products p JOIN (
      SELECT product_id,sum(CASE WHEN line_type='sale' THEN quantity ELSE -quantity END)::integer delta
      FROM public.sale_transaction_items WHERE transaction_id=v_original.id GROUP BY product_id
    ) x ON x.product_id=p.id WHERE p.current_stock+x.delta<0) THEN
    RAISE EXCEPTION 'Reversal would make stock negative';
  END IF;

  SELECT coalesce(sum(amount),0) INTO v_credit FROM public.sale_transaction_payments
    WHERE transaction_id=v_original.id AND method='credit';
  IF v_credit>0 THEN
    SELECT * INTO v_customer FROM public.credit_customers WHERE id=v_original.credit_customer_id FOR UPDATE;
    SELECT max(created_at) INTO v_credit_posted_at FROM public.credit_ledger_entries
      WHERE sale_transaction_id=v_original.id AND entry_type='sale';
    IF v_customer.id IS NULL OR v_credit_posted_at IS NULL OR v_customer.outstanding_balance<v_credit
       OR EXISTS (SELECT 1 FROM public.credit_ledger_entries WHERE customer_id=v_customer.id
         AND entry_type='payment' AND created_at>=v_credit_posted_at) THEN
      RAISE EXCEPTION 'This credit sale requires repayment reconciliation before reversal';
    END IF;
  END IF;

  INSERT INTO public.sale_transactions(cashier_id,kind,status,total,gross_total,return_total,bottle_credit,
    discount_amount,sale_date,confirmed_by,confirmed_at,client_operation_id,terminal_id,cashier_session_id,
    payment_method,correction_state,credit_customer_id)
  VALUES(v_original.cashier_id,'reversal','completed',-v_original.total,coalesce(v_original.return_total,0),
    coalesce(v_original.gross_total,0),0,0,
    v_day,auth.uid(),now(),gen_random_uuid(),
    COALESCE(v_session.terminal_id,v_original.terminal_id),v_session.id,v_original.payment_method,'replacement',v_original.credit_customer_id) RETURNING id INTO v_reversal;

  INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type)
    SELECT v_reversal,product_id,quantity,unit_price,CASE WHEN line_type='sale' THEN 'return' ELSE 'sale' END
    FROM public.sale_transaction_items
    WHERE transaction_id=v_original.id;
  INSERT INTO public.sale_transaction_payments(transaction_id,method,amount)
    SELECT v_reversal,method,-amount FROM public.sale_transaction_payments WHERE transaction_id=v_original.id;
  INSERT INTO public.sales(product_id,quantity,revenue,sale_date)
    SELECT product_id,-CASE WHEN line_type='sale' THEN quantity ELSE -quantity END,
      -CASE WHEN line_type='sale' THEN quantity*unit_price ELSE -(quantity*unit_price) END,
      v_day
    FROM public.sale_transaction_items WHERE transaction_id=v_original.id;
  PERFORM set_config('app.inventory_reason', 'Sale reversal', true);
  PERFORM set_config('app.inventory_reference', v_original.id::text, true);
  UPDATE public.products p SET current_stock=p.current_stock+x.delta,updated_at=now()
    FROM (SELECT product_id,sum(CASE WHEN line_type='sale' THEN quantity ELSE -quantity END)::integer delta
      FROM public.sale_transaction_items WHERE transaction_id=v_original.id GROUP BY product_id) x
    WHERE p.id=x.product_id;

  INSERT INTO public.bottles(type,unit,price,quantity,date,user_id,operation_type)
    SELECT type,unit,unit_price,quantity,v_day,auth.uid(),'clear'
    FROM public.sale_transaction_bottles WHERE transaction_id=v_original.id;

  IF v_credit>0 THEN
    UPDATE public.credit_customers SET outstanding_balance=outstanding_balance-v_credit,updated_at=now()
      WHERE id=v_customer.id;
    INSERT INTO public.credit_ledger_entries(customer_id,entry_type,amount,balance_after,sale_transaction_id,note,recorded_by)
    VALUES(v_customer.id,'adjustment',v_credit,v_customer.outstanding_balance-v_credit,v_reversal,
      'Reversal of transaction '||v_original.id::text,auth.uid());
  END IF;

  UPDATE public.sale_transactions SET correction_state='reversed' WHERE id=v_original.id;
  IF p_replacement_transaction_id IS NOT NULL THEN
    UPDATE public.sale_transactions SET correction_state='replacement' WHERE id=p_replacement_transaction_id;
  END IF;
  INSERT INTO public.transaction_corrections(original_transaction_id,reversal_transaction_id,
    replacement_transaction_id,correction_type,reason,performed_by)
  VALUES(v_original.id,v_reversal,p_replacement_transaction_id,p_correction_type,btrim(p_reason),auth.uid());
  RETURN v_reversal;
END;
$$;

REVOKE ALL ON FUNCTION public.reverse_completed_transaction(uuid,text,text,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_completed_transaction(uuid,text,text,uuid,uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
