-- Cash counts and pay-in must be ready before the closing snapshot is saved.
CREATE FUNCTION public.day_closing_blocker(p_date date) RETURNS text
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
  END
  FROM public.cashier_sessions s
  LEFT JOIN public.day_closing_drawer_counts c ON c.session_id = s.id
  WHERE COALESCE(s.closed_at, s.opened_at) >= p_date::timestamp AT TIME ZONE 'Asia/Colombo'
    AND COALESCE(s.closed_at, s.opened_at) < (p_date + 1)::timestamp AT TIME ZONE 'Asia/Colombo';
$$;
REVOKE ALL ON FUNCTION public.day_closing_blocker(date) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.manager_close_sales_day(p_close_date DATE)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_blocker TEXT;
  v_moved INTEGER := 0;
  v_calendar_date DATE := (now() AT TIME ZONE 'Asia/Colombo')::date;
  v_next_date DATE;
  v_cash NUMERIC(12,2) := 0;
  v_seylan NUMERIC(12,2) := 0;
  v_dfcc NUMERIC(12,2) := 0;
  v_expenses NUMERIC(12,2) := 0;
  v_income NUMERIC(12,2) := 0;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
      AND role IN ('manager', 'admin', 'super_admin')
  ) THEN
    RAISE EXCEPTION 'Only managers can close the sales day';
  END IF;
  IF p_close_date IS NULL THEN RAISE EXCEPTION 'A close date is required'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));

  IF p_close_date > v_calendar_date THEN
    RAISE EXCEPTION 'Business day % cannot be closed before that date starts', p_close_date;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.business_day_closures WHERE business_date = p_close_date
  ) THEN
    RAISE EXCEPTION 'Business day % is already closed', p_close_date;
  END IF;

  v_blocker := public.day_closing_blocker(p_close_date);
  IF v_blocker IS NOT NULL THEN RAISE EXCEPTION '%', v_blocker; END IF;

  v_next_date := public.resolve_open_business_date(p_close_date + 1);

  SELECT
    COALESCE(SUM(payment.amount) FILTER (WHERE payment.method = 'cash'), 0),
    COALESCE(SUM(payment.amount) FILTER (WHERE payment.method = 'seylan'), 0),
    COALESCE(SUM(payment.amount) FILTER (WHERE payment.method = 'dfcc'), 0)
  INTO v_cash, v_seylan, v_dfcc
  FROM public.sale_transaction_payments payment
  JOIN public.sale_transactions sale_tx ON sale_tx.id = payment.transaction_id
  WHERE sale_tx.status = 'completed'
    AND sale_tx.sale_date = p_close_date;

  SELECT COALESCE(SUM(amount), 0) INTO v_expenses
  FROM public.other_expense_entries
  WHERE expense_date = p_close_date
    AND label <> 'Credit';

  SELECT COALESCE(SUM(amount), 0) INTO v_income
  FROM public.other_income_entries
  WHERE income_date = p_close_date;

  INSERT INTO public.business_day_closures (
    business_date, next_business_date, closed_by,
    cash_total, seylan_total, dfcc_total, expense_total, other_income_total
  ) VALUES (
    p_close_date, v_next_date, auth.uid(),
    v_cash + v_income - v_expenses, v_seylan, v_dfcc, v_expenses, v_income
  );

  UPDATE public.sale_transactions
  SET sale_date = v_next_date
  WHERE status = 'pending'
    AND sale_date <= p_close_date;

  GET DIAGNOSTICS v_moved = ROW_COUNT;
  RETURN v_moved;
END;
$$;

REVOKE ALL ON FUNCTION public.manager_close_sales_day(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manager_close_sales_day(DATE) TO authenticated;


-- Reversals return the original bottle credit to the day's net total.
CREATE FUNCTION public.day_closing_bottle_credit(p_date date) RETURNS numeric
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT COALESCE(sum(t.bottle_credit - COALESCE(original.bottle_credit, 0)), 0)
  FROM public.sale_transactions t
  LEFT JOIN public.transaction_corrections c
    ON t.kind = 'reversal' AND c.reversal_transaction_id = t.id
  LEFT JOIN public.sale_transactions original ON original.id = c.original_transaction_id
  WHERE t.sale_date = p_date AND t.status = 'completed' AND t.kind <> 'damage';
$$;
REVOKE ALL ON FUNCTION public.day_closing_bottle_credit(date) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.snapshot_day_closing_report() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.day_closing_report_snapshots (business_date, report)
  VALUES (NEW.business_date, public.build_day_closing_report(NEW.business_date)
    || jsonb_build_object(
      'closed_at', NEW.closed_at,
      'bottle_credit', public.day_closing_bottle_credit(NEW.business_date)
    ));
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_day_closing_report(p_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  snapshot jsonb;
  daily_report jsonb;
  bottle_credit numeric;
  blocker text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Only management can view day closing reports' USING ERRCODE = '42501';
  END IF;
  SELECT report INTO snapshot FROM public.day_closing_report_snapshots WHERE business_date = p_date;
  daily_report := COALESCE(snapshot, public.build_day_closing_report(p_date));
  bottle_credit := COALESCE((daily_report->>'bottle_credit')::numeric, public.day_closing_bottle_credit(p_date));
  IF daily_report->>'closed_at' IS NULL THEN
    blocker := public.day_closing_blocker(p_date);
  END IF;
  RETURN daily_report || jsonb_build_object(
    'snapshot', snapshot IS NOT NULL,
    'bottle_credit', bottle_credit,
    'close_blocker', blocker,
    'drawer_pay_ins', (SELECT drawer_pay_ins FROM public.day_closing_cash WHERE business_date = p_date)
  );
END;
$$;

-- Use the header date after the business-day routing trigger runs.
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
  IF p_created_at > now() + interval '5 minutes' THEN RAISE EXCEPTION 'Transaction timestamp is in the future'; END IF;
  IF p_created_at < now() - interval '30 days' THEN RAISE EXCEPTION 'Offline transaction is too old for automatic posting'; END IF;
  IF p_kind NOT IN ('sale','return','bottle_purchase','exchange') THEN RAISE EXCEPTION 'Invalid transaction kind'; END IF;
  IF jsonb_typeof(p_sale_items) <> 'array' OR jsonb_typeof(p_return_items) <> 'array'
     OR jsonb_typeof(p_bottles) <> 'array' OR jsonb_typeof(p_payments) <> 'array' THEN
    RAISE EXCEPTION 'Transaction collections must be arrays';
  END IF;
  IF coalesce(p_discount_amount,0) < 0 THEN RAISE EXCEPTION 'Discount cannot be negative'; END IF;

  PERFORM public.register_pos_terminal(p_terminal_id, NULL);
  IF v_profile.role='staff' AND NOT EXISTS (
    SELECT 1 FROM public.cashier_sessions s WHERE s.id=p_cashier_session_id
      AND s.cashier_id=auth.uid() AND s.terminal_id=p_terminal_id AND s.status='active'
  ) THEN RAISE EXCEPTION 'ACTIVE_CASHIER_SESSION_REQUIRED' USING ERRCODE='42501'; END IF;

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

  SELECT coalesce(sum((i->>'quantity')::integer*p.price),0) INTO v_sale_total
    FROM jsonb_array_elements(p_sale_items) i JOIN public.products p ON p.id=(i->>'product_id')::uuid;
  SELECT coalesce(sum((i->>'quantity')::integer*p.price),0) INTO v_return_total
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
    SELECT v_transaction_id,p.id,(i->>'quantity')::integer,p.price,'sale'
    FROM jsonb_array_elements(p_sale_items) i JOIN public.products p ON p.id=(i->>'product_id')::uuid;
  INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type)
    SELECT v_transaction_id,p.id,(i->>'quantity')::integer,p.price,'return'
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

REVOKE ALL ON FUNCTION public.pos_complete_operation_internal(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)
  FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
