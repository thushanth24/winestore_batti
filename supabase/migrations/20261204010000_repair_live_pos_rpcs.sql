-- Targeted compatibility repair; preserves the deployed four-digit PIN system.
-- Stage 6: sale_transactions is the authoritative bill header. The legacy
-- sales table remains an immutable reporting projection written in this same
-- transaction for compatibility with existing reports.

CREATE OR REPLACE FUNCTION public.pos_complete_operation(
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
  v_sale_total numeric(12,2) := 0;
  v_return_total numeric(12,2) := 0;
  v_bottle_credit numeric(12,2) := 0;
  v_total numeric(12,2);
  v_payment_total numeric(12,2) := 0;
  v_credit_amount numeric(12,2) := 0;
  v_method_count integer := 0;
  v_payment_count integer := 0;
  v_price numeric(12,2);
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
  FOR v_bottle IN SELECT btrim(i->>'type') type,btrim(i->>'unit') unit,(i->>'quantity')::integer qty
    FROM jsonb_array_elements(p_bottles) i LOOP
    IF v_bottle.type='' OR v_bottle.unit='' OR v_bottle.qty<=0 THEN RAISE EXCEPTION 'Invalid bottle entry'; END IF;
    SELECT price INTO v_price FROM public.bottle_prices WHERE is_active
      AND lower(type)=lower(v_bottle.type) AND lower(unit)=lower(v_bottle.unit) LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'Bottle price not found'; END IF;
    v_bottle_credit := v_bottle_credit + v_price*v_bottle.qty;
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
  RETURNING id INTO v_transaction_id;

  INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type)
    SELECT v_transaction_id,p.id,(i->>'quantity')::integer,p.price,'sale'
    FROM jsonb_array_elements(p_sale_items) i JOIN public.products p ON p.id=(i->>'product_id')::uuid;
  INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type)
    SELECT v_transaction_id,p.id,(i->>'quantity')::integer,p.price,'return'
    FROM jsonb_array_elements(p_return_items) i JOIN public.products p ON p.id=(i->>'product_id')::uuid;
  INSERT INTO public.sale_transaction_bottles(transaction_id,type,unit,unit_price,quantity)
    SELECT v_transaction_id,b.type,b.unit,bp.price,b.qty FROM (
      SELECT btrim(i->>'type') type,btrim(i->>'unit') unit,sum((i->>'quantity')::integer)::integer qty
      FROM jsonb_array_elements(p_bottles) i GROUP BY 1,2) b
    JOIN public.bottle_prices bp ON bp.is_active AND lower(bp.type)=lower(b.type) AND lower(bp.unit)=lower(b.unit);
  INSERT INTO public.sale_transaction_payments(transaction_id,method,amount)
    SELECT v_transaction_id,x->>'method',(x->>'amount')::numeric FROM jsonb_array_elements(p_payments) x;

  INSERT INTO public.sales(product_id,quantity,revenue,sale_date)
    SELECT product_id,CASE WHEN line_type='sale' THEN quantity ELSE -quantity END,
      CASE WHEN line_type='sale' THEN quantity*unit_price ELSE -(quantity*unit_price) END,
      (p_created_at AT TIME ZONE 'Asia/Colombo')::date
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

REVOKE ALL ON FUNCTION public.pos_complete_operation(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_complete_operation(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz) TO authenticated;


-- Stage 10 integration closure. Existing pending transactions are intentionally
-- preserved for the legacy Manager queue; only new pos_complete_operation calls
-- bypass approval.

CREATE OR REPLACE FUNCTION public.pos_monitor_heartbeat_v2(
  p_device_id uuid,p_current_path text DEFAULT NULL,p_app_version text DEFAULT NULL,
  p_is_online boolean DEFAULT true,p_queue_count integer DEFAULT 0,
  p_last_sync_at timestamptz DEFAULT NULL,p_last_error_code text DEFAULT NULL,
  p_last_error_message text DEFAULT NULL,p_user_agent text DEFAULT NULL,p_platform text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_profile public.profiles%ROWTYPE;
BEGIN
  SELECT * INTO v_profile FROM public.profiles WHERE id=auth.uid() AND is_active;
  IF NOT FOUND OR p_device_id IS NULL THEN RAISE EXCEPTION 'Active account and terminal required' USING ERRCODE='42501'; END IF;
  PERFORM public.register_pos_terminal(p_device_id,p_user_agent);
  INSERT INTO public.pos_device_health(device_id,user_id,terminal_name,role,current_path,app_version,is_online,
    queue_count,last_seen,last_sync_at,last_error_at,last_error_code,last_error_message,user_agent,platform,updated_at)
  VALUES(p_device_id,auth.uid(),left(v_profile.full_name,120),v_profile.role::text,left(p_current_path,300),
    left(p_app_version,40),coalesce(p_is_online,true),greatest(coalesce(p_queue_count,0),0),now(),p_last_sync_at,
    CASE WHEN p_last_error_message IS NOT NULL THEN now() END,left(p_last_error_code,80),left(p_last_error_message,1000),
    left(p_user_agent,500),left(p_platform,120),now())
  ON CONFLICT(device_id) DO UPDATE SET user_id=excluded.user_id,terminal_name=excluded.terminal_name,
    role=excluded.role,current_path=excluded.current_path,app_version=excluded.app_version,
    is_online=excluded.is_online,queue_count=excluded.queue_count,last_seen=now(),
    last_sync_at=coalesce(excluded.last_sync_at,pos_device_health.last_sync_at),
    last_error_at=coalesce(excluded.last_error_at,pos_device_health.last_error_at),
    last_error_code=coalesce(excluded.last_error_code,pos_device_health.last_error_code),
    last_error_message=coalesce(excluded.last_error_message,pos_device_health.last_error_message),
    user_agent=excluded.user_agent,platform=excluded.platform,updated_at=now();
END;
$$;
REVOKE ALL ON FUNCTION public.pos_monitor_heartbeat_v2(uuid,text,text,boolean,integer,timestamptz,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_monitor_heartbeat_v2(uuid,text,text,boolean,integer,timestamptz,text,text,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.pos_monitor_heartbeat(
  p_device_id uuid,p_current_path text DEFAULT NULL,p_app_version text DEFAULT NULL,
  p_is_online boolean DEFAULT true,p_queue_count integer DEFAULT 0,
  p_last_sync_at timestamptz DEFAULT NULL,p_last_error_code text DEFAULT NULL,
  p_last_error_message text DEFAULT NULL,p_user_agent text DEFAULT NULL,p_platform text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM public.pos_monitor_heartbeat_v2(p_device_id,p_current_path,p_app_version,p_is_online,p_queue_count,
    p_last_sync_at,p_last_error_code,p_last_error_message,p_user_agent,p_platform);
END;
$$;

