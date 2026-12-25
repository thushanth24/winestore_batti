ALTER TABLE public.sale_transaction_items
  ADD COLUMN bottle_unit_price numeric(10,2) NOT NULL DEFAULT 0
  CHECK (bottle_unit_price = 0 OR bottle_unit_price BETWEEN 0 AND unit_price);

COMMENT ON COLUMN public.sale_transaction_items.bottle_unit_price IS
  'The portion of the charged unit_price attributable to the bottle.';

-- Computed product field used by the register and validated again at checkout.
CREATE FUNCTION public.pos_bottle_unit_price(product public.products)
RETURNS numeric LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN product.name !~* '(^|[^[:alnum:]])(cans?|cider|sake)([^[:alnum:]]|$)'
    -- The catalog labels small bottles explicitly and lists standard beer bottles as 625 ml.
    AND (
      product.name ~* '(^|[^[:alnum:]])bottles?([^[:alnum:]]|$)'
      OR product.volume_ml = 625
      OR product.name ~* '(^|[^0-9])625[[:space:]]*ml([^[:alnum:]]|$)'
    )
    AND EXISTS (
      SELECT 1
      FROM public.categories category
      LEFT JOIN public.main_categories main ON main.id = category.main_category_id
      WHERE category.id = product.category_id
        AND (lower(btrim(category.name)) IN ('beer','heineken')
          OR lower(btrim(main.name)) IN ('beer','heineken'))
    )
    THEN 100::numeric ELSE 0::numeric END;
$$;

REVOKE ALL ON FUNCTION public.pos_bottle_unit_price(public.products) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pos_bottle_unit_price(public.products) TO authenticated, service_role;

-- The live checkout and the full migration replay use different product pricing
-- logic. Add the fee to the existing sale calculation and line insert on either.
DO $migration$
DECLARE
  checkout regprocedure := 'public.pos_complete_operation_internal(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(checkout);
  sale_total_pattern text := '(SELECT coalesce\(sum\(\(i->>''quantity''\)::integer)\*(p\.price|public\.pos_checkout_price\(p\.id,p\.price,i,p_created_at,v_opened_at\))\),0\) INTO v_sale_total';
  sale_insert_pattern text := '(INSERT INTO public\.sale_transaction_items\(transaction_id,product_id,quantity,unit_price,line_type)\)([[:space:]]+SELECT v_transaction_id,p\.id,\(i->>''quantity''\)::integer,)(p\.price|public\.pos_checkout_price\(p\.id,p\.price,i,p_created_at,v_opened_at\)),''sale''';
BEGIN
  IF definition !~ sale_total_pattern OR definition !~ sale_insert_pattern THEN
    RAISE EXCEPTION 'Could not locate the checkout sale total and item insert';
  END IF;

  definition := regexp_replace(definition, sale_total_pattern, $patch$
  -- Existing offline bills omit the fee because their payments were already calculated.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_sale_items) i
    JOIN public.products p ON p.id=(i->>'product_id')::uuid
    WHERE i ? 'bottle_unit_price'
      AND (i->>'bottle_unit_price')::numeric IS DISTINCT FROM public.pos_bottle_unit_price(p)
  ) THEN RAISE EXCEPTION 'An item price has changed. Review the bottle charges before completing the bill.'; END IF;

  \1*(\2 + coalesce((i->>'bottle_unit_price')::numeric,0))),0) INTO v_sale_total$patch$);
  definition := regexp_replace(definition, sale_insert_pattern, $patch$\1,bottle_unit_price)\2
      \3 + coalesce((i->>'bottle_unit_price')::numeric,0),'sale',coalesce((i->>'bottle_unit_price')::numeric,0)$patch$);

  EXECUTE definition;
END;
$migration$;

CREATE OR REPLACE FUNCTION public.correct_pos_transaction(
  p_original_id uuid, p_request_id uuid, p_reason text, p_drawer_id uuid DEFAULT NULL,
  p_replacement jsonb DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_original public.sale_transactions%ROWTYPE;
  v_drawer public.cashier_sessions%ROWTYPE;
  v_reversal uuid;
  v_replacement uuid;
  v_day date := (now() AT TIME ZONE 'Asia/Colombo')::date;
  v_original_credit numeric;
  v_credit_posted timestamptz;
  v_customer uuid;
  v_credit numeric := 0;
  v_items jsonb := coalesce(p_replacement->'items', '[]');
  v_bottles jsonb := coalesce(p_replacement->'bottles', '[]');
  v_payments jsonb := coalesce(p_replacement->'payments', '[]');
  v_discount numeric := coalesce((p_replacement->>'discount_amount')::numeric, 0);
  v_tender numeric := (p_replacement->>'cash_received')::numeric;
  v_sales numeric;
  v_returns numeric;
  v_bottle_credit numeric;
  v_total numeric;
  v_cash numeric;
  v_method text;
  v_kind text;
  v_has_sale boolean;
  v_has_return boolean;
  v_old_cash boolean;
  v_stock_short boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=v_actor AND is_active AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Manager or Administrator access required' USING ERRCODE='42501';
  END IF;
  IF p_request_id IS NULL OR length(btrim(coalesce(p_reason,''))) < 3 THEN
    RAISE EXCEPTION 'A reason is required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  SELECT * INTO v_original FROM public.sale_transactions WHERE id=p_original_id FOR UPDATE;
  IF NOT FOUND OR v_original.status<>'completed' OR v_original.kind IN ('reversal','damage') THEN
    RAISE EXCEPTION 'Transaction is not eligible for correction';
  END IF;

  SELECT c.reversal_transaction_id INTO v_reversal
  FROM public.transaction_corrections c JOIN public.sale_transactions t ON t.id=c.reversal_transaction_id
  WHERE c.original_transaction_id=p_original_id AND c.performed_by=v_actor AND t.client_operation_id=p_request_id;
  IF FOUND THEN RETURN v_reversal; END IF;
  IF v_original.correction_state='reversed' THEN RAISE EXCEPTION 'This transaction has already been corrected'; END IF;
  IF ((v_original.gross_total<>0 OR v_original.return_total<>0) AND NOT EXISTS (
    SELECT 1 FROM public.sale_transaction_items WHERE transaction_id=p_original_id
  )) OR (v_original.bottle_credit<>0 AND NOT EXISTS (
    SELECT 1 FROM public.sale_transaction_bottles WHERE transaction_id=p_original_id
  )) OR (v_original.total<>0 AND NOT EXISTS (
    SELECT 1 FROM public.sale_transaction_payments WHERE transaction_id=p_original_id
  )) THEN RAISE EXCEPTION 'The original bill is missing saved lines or payments and cannot be corrected safely'; END IF;

  IF p_replacement IS NOT NULL AND (
    jsonb_typeof(p_replacement) IS DISTINCT FROM 'object' OR
    jsonb_typeof(v_items) IS DISTINCT FROM 'array' OR jsonb_typeof(v_bottles) IS DISTINCT FROM 'array' OR
    jsonb_typeof(v_payments) IS DISTINCT FROM 'array'
  ) THEN RAISE EXCEPTION 'Invalid replacement bill'; END IF;

  SELECT coalesce(sum(amount) FILTER (WHERE method='credit'),0), coalesce(bool_or(method='cash' AND amount<>0),false)
  INTO v_original_credit, v_old_cash FROM public.sale_transaction_payments WHERE transaction_id=p_original_id;

  SELECT coalesce(sum(x.amount) FILTER (WHERE x.method='cash'),0),
         coalesce(sum(x.amount) FILTER (WHERE x.method='credit'),0),
         CASE count(*) WHEN 0 THEN NULL WHEN 1 THEN min(x.method) ELSE 'split' END
  INTO v_cash, v_credit, v_method
  FROM jsonb_to_recordset(v_payments) x(method text,amount numeric);
  IF v_old_cash OR v_cash<>0 THEN
    SELECT * INTO v_drawer FROM public.cashier_sessions s
    WHERE s.id=coalesce(p_drawer_id,v_original.cashier_session_id) AND s.status='active'
      AND public.cashier_drawer_review_date(s)=v_day FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Select an open drawer for today to handle the cash'; END IF;
  END IF;
  v_day := public.resolve_open_business_date(v_day);

  -- Lock every affected product in checkout order, then validate against those prices.
  PERFORM p.id FROM public.products p WHERE p.id IN (
    SELECT product_id FROM public.sale_transaction_items WHERE transaction_id=p_original_id
    UNION SELECT i.product_id FROM jsonb_to_recordset(v_items) i(product_id uuid)
  ) ORDER BY p.id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(v_items) i(product_id uuid,line_type text,quantity numeric,unit_price numeric,bottle_unit_price numeric)
    LEFT JOIN public.products p ON p.id=i.product_id
    WHERE p.id IS NULL OR i.line_type IS NULL OR i.line_type NOT IN ('sale','return')
      OR i.quantity IS NULL OR i.quantity<1 OR i.quantity>2147483647 OR i.quantity<>trunc(i.quantity)
      OR i.unit_price IS NULL OR i.unit_price<0 OR i.unit_price<>round(i.unit_price,2)
      OR (i.line_type='sale' AND NOT p.is_active)
      OR NOT (
        (i.unit_price = p.price + coalesce(i.bottle_unit_price,0)
          AND coalesce(i.bottle_unit_price,0) = CASE WHEN i.line_type='sale'
            THEN public.pos_bottle_unit_price(p) ELSE 0 END)
        OR EXISTS (
          SELECT 1 FROM public.sale_transaction_items original
          WHERE original.transaction_id=p_original_id AND original.product_id=i.product_id
            AND original.line_type=i.line_type AND original.unit_price=i.unit_price
            AND original.bottle_unit_price=coalesce(i.bottle_unit_price,0)
        )
      )
  ) THEN RAISE EXCEPTION 'Check item quantities, availability and prices'; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(v_bottles) b(type text,unit text,quantity numeric,unit_price numeric)
    WHERE coalesce(btrim(b.type),'')='' OR coalesce(btrim(b.unit),'')=''
      OR b.quantity IS NULL OR b.quantity<1 OR b.quantity>2147483647 OR b.quantity<>trunc(b.quantity)
      OR b.unit_price IS NULL OR b.unit_price NOT BETWEEN 0.01 AND 99999999.99 OR b.unit_price<>round(b.unit_price,2)
      OR (
        NOT EXISTS (SELECT 1 FROM public.bottle_prices p WHERE p.is_active AND lower(p.type)=lower(b.type) AND lower(p.unit)=lower(b.unit))
        AND NOT EXISTS (SELECT 1 FROM public.sale_transaction_bottles old WHERE old.transaction_id=p_original_id
          AND lower(old.type)=lower(b.type) AND lower(old.unit)=lower(b.unit))
      )
  ) OR EXISTS (
    SELECT 1 FROM jsonb_to_recordset(v_bottles) b(type text,unit text)
    GROUP BY lower(btrim(b.type)),lower(btrim(b.unit)) HAVING count(*)>1
  ) THEN RAISE EXCEPTION 'Check empty bottle quantities, types and prices'; END IF;

  IF p_replacement IS NOT NULL THEN
    SELECT coalesce(sum(quantity*unit_price) FILTER (WHERE line_type='sale'),0),
           coalesce(sum(quantity*unit_price) FILTER (WHERE line_type='return'),0),
           coalesce(bool_or(line_type='sale'),false), coalesce(bool_or(line_type='return'),false)
    INTO v_sales,v_returns,v_has_sale,v_has_return
    FROM jsonb_to_recordset(v_items) i(line_type text,quantity numeric,unit_price numeric);
    SELECT coalesce(sum(quantity*unit_price),0) INTO v_bottle_credit
    FROM jsonb_to_recordset(v_bottles) b(quantity numeric,unit_price numeric);
    IF NOT v_has_sale AND NOT v_has_return AND v_bottles='[]' THEN
      RAISE EXCEPTION 'Enter at least one item or empty bottle, or cancel the sale';
    END IF;
    v_kind := CASE WHEN v_has_sale AND v_has_return THEN 'exchange' WHEN v_has_return THEN 'return'
      WHEN v_has_sale THEN 'sale' ELSE 'bottle_purchase' END;
    IF v_discount<0 OR v_discount<>round(v_discount,2)
      OR (v_discount>0 AND v_discount>=v_sales-v_returns-v_bottle_credit) THEN
      RAISE EXCEPTION 'Discount must be smaller than the amount due before discount';
    END IF;
    v_total := v_sales-v_returns-v_bottle_credit-v_discount;
    IF EXISTS (
      SELECT 1 FROM jsonb_to_recordset(v_payments) x(method text,amount numeric)
      WHERE x.method IS NULL OR x.method NOT IN ('cash','seylan','dfcc','credit')
        OR x.amount IS NULL OR x.amount=0 OR x.amount<>round(x.amount,2) OR sign(x.amount)<>sign(v_total)
        OR (v_total<0 AND x.method='credit')
    ) OR EXISTS (
      SELECT 1 FROM jsonb_to_recordset(v_payments) x(method text) GROUP BY x.method HAVING count(*)>1
    ) OR v_total <> (SELECT coalesce(sum(amount),0) FROM jsonb_to_recordset(v_payments) x(amount numeric))
      OR (v_total<0 AND jsonb_array_length(v_payments)<>1) THEN
      RAISE EXCEPTION 'Payments must match the corrected total. Refunds require one cash or card payment';
    END IF;
    IF v_tender IS NOT NULL AND (v_cash<=0 OR v_tender<v_cash OR v_tender<>round(v_tender,2)) THEN
      RAISE EXCEPTION 'Cash received must cover the cash payment';
    END IF;
    IF v_credit>0 THEN
      v_customer := nullif(p_replacement->>'credit_customer_id','')::uuid;
      IF v_customer IS NULL THEN RAISE EXCEPTION 'Select a credit customer'; END IF;
    END IF;
  END IF;

  PERFORM id FROM public.credit_customers WHERE id IN (v_original.credit_customer_id,v_customer) ORDER BY id FOR UPDATE;
  IF v_original_credit>0 THEN
    SELECT max(created_at) INTO v_credit_posted FROM public.credit_ledger_entries
    WHERE sale_transaction_id=p_original_id AND entry_type='sale';
    IF v_credit_posted IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.credit_customers WHERE id=v_original.credit_customer_id AND outstanding_balance>=v_original_credit
    ) OR EXISTS (
      SELECT 1 FROM public.credit_ledger_entries WHERE customer_id=v_original.credit_customer_id
        AND entry_type='payment' AND created_at>=v_credit_posted
    ) THEN RAISE EXCEPTION 'Reconcile the credit repayments before correcting this sale'; END IF;
  END IF;

  -- The reversal and replacement can be individually out of stock even when their combined movement is valid.
  PERFORM set_config('app.inventory_reason', CASE WHEN p_replacement IS NULL THEN 'Sale cancellation' ELSE 'Sale correction' END, true);
  PERFORM set_config('app.inventory_reference', p_original_id::text, true);
  WITH movements AS (
    SELECT product_id, CASE WHEN line_type='sale' THEN quantity ELSE -quantity END AS delta
    FROM public.sale_transaction_items WHERE transaction_id=p_original_id
    UNION ALL
    SELECT product_id, CASE WHEN line_type='return' THEN quantity ELSE -quantity END
    FROM jsonb_to_recordset(v_items) i(product_id uuid,line_type text,quantity numeric)
  ), net AS (
    SELECT product_id, sum(delta) AS quantity FROM movements GROUP BY product_id HAVING sum(delta)<>0
  ), updated AS (
    UPDATE public.products p SET current_stock=(p.current_stock+net.quantity)::integer,updated_at=now()
    FROM net WHERE p.id=net.product_id AND p.current_stock+net.quantity>=0
    RETURNING p.id
  )
  SELECT EXISTS (SELECT 1 FROM net WHERE NOT EXISTS (SELECT 1 FROM updated WHERE updated.id=net.product_id))
  INTO v_stock_short;
  IF v_stock_short THEN RAISE EXCEPTION 'This correction would make product stock negative'; END IF;

  IF v_bottles<>'[]' OR EXISTS (SELECT 1 FROM public.sale_transaction_bottles WHERE transaction_id=p_original_id) THEN
    LOCK TABLE public.bottles IN SHARE ROW EXCLUSIVE MODE;
    IF EXISTS (
      WITH changes AS (
        SELECT lower(btrim(type)) AS type, lower(btrim(unit)) AS unit, -quantity::numeric AS delta
        FROM public.sale_transaction_bottles WHERE transaction_id=p_original_id
        UNION ALL
        SELECT lower(btrim(type)),lower(btrim(unit)),quantity
        FROM jsonb_to_recordset(v_bottles) b(type text,unit text,quantity numeric)
      ), net AS (
        SELECT type,unit,sum(delta) AS quantity FROM changes GROUP BY type,unit HAVING sum(delta)<0
      )
      SELECT 1 FROM net WHERE net.quantity+coalesce((
        SELECT sum(CASE WHEN b.operation_type='clear' THEN -abs(b.quantity) ELSE abs(b.quantity) END)
        FROM public.bottles b WHERE lower(btrim(b.type))=net.type AND lower(btrim(b.unit))=net.unit
      ),0)<0
    ) THEN RAISE EXCEPTION 'This correction would make empty bottle stock negative'; END IF;
  END IF;

  INSERT INTO public.sale_transactions
    (cashier_id,kind,status,total,gross_total,return_total,bottle_credit,discount_amount,sale_date,confirmed_by,confirmed_at,
     client_operation_id,terminal_id,cashier_session_id,payment_method,correction_state,credit_customer_id)
  VALUES (v_original.cashier_id,'reversal','completed',-v_original.total,v_original.return_total,v_original.gross_total,0,0,
    v_day,v_actor,now(),p_request_id,coalesce(v_drawer.terminal_id,v_original.terminal_id),
    CASE WHEN v_old_cash THEN v_drawer.id END,v_original.payment_method,'replacement',v_original.credit_customer_id)
  RETURNING id INTO v_reversal;

  INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type,bottle_unit_price)
  SELECT v_reversal,product_id,quantity,unit_price,CASE WHEN line_type='sale' THEN 'return' ELSE 'sale' END,bottle_unit_price
  FROM public.sale_transaction_items WHERE transaction_id=p_original_id;
  INSERT INTO public.sale_transaction_payments(transaction_id,method,amount)
  SELECT v_reversal,method,-amount FROM public.sale_transaction_payments WHERE transaction_id=p_original_id;
  INSERT INTO public.bottles(type,unit,price,quantity,date,user_id,operation_type)
  SELECT type,unit,unit_price,quantity,v_day,v_actor,'clear'
  FROM public.sale_transaction_bottles WHERE transaction_id=p_original_id;

  IF v_original_credit>0 THEN
    UPDATE public.credit_customers SET outstanding_balance=outstanding_balance-v_original_credit,updated_at=now()
    WHERE id=v_original.credit_customer_id;
    INSERT INTO public.credit_ledger_entries(customer_id,entry_type,amount,balance_after,sale_transaction_id,note,recorded_by)
    SELECT id,'adjustment',v_original_credit,outstanding_balance,v_reversal,'Sale correction: '||btrim(p_reason),v_actor
    FROM public.credit_customers WHERE id=v_original.credit_customer_id;
  END IF;

  IF p_replacement IS NOT NULL THEN
    IF v_credit>0 AND NOT EXISTS (
      SELECT 1 FROM public.credit_customers WHERE id=v_customer AND is_active
        AND (credit_limit IS NULL OR outstanding_balance+v_credit<=credit_limit)
    ) THEN RAISE EXCEPTION 'The credit customer is unavailable or would exceed their credit limit'; END IF;

    INSERT INTO public.sale_transactions
      (cashier_id,kind,status,total,gross_total,return_total,bottle_credit,discount_amount,sale_date,confirmed_by,confirmed_at,
       terminal_id,cashier_session_id,payment_method,credit_customer_id,cash_received,correction_state)
    VALUES (v_original.cashier_id,v_kind,'pending',v_total,v_sales,v_returns,v_bottle_credit,v_discount,
      v_day,v_actor,now(),coalesce(v_drawer.terminal_id,v_original.terminal_id),
      CASE WHEN v_cash<>0 THEN v_drawer.id END,v_method,v_customer,v_tender,'replacement')
    RETURNING id INTO v_replacement;
    INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type,bottle_unit_price)
    SELECT v_replacement,product_id,quantity,unit_price,line_type,coalesce(bottle_unit_price,0)
    FROM jsonb_to_recordset(v_items) i(product_id uuid,quantity integer,unit_price numeric,line_type text,bottle_unit_price numeric);
    INSERT INTO public.sale_transaction_bottles(transaction_id,type,unit,unit_price,quantity)
    SELECT v_replacement,btrim(type),btrim(unit),unit_price,quantity
    FROM jsonb_to_recordset(v_bottles) b(type text,unit text,quantity integer,unit_price numeric);
    INSERT INTO public.sale_transaction_payments(transaction_id,method,amount)
    SELECT v_replacement,method,amount FROM jsonb_to_recordset(v_payments) x(method text,amount numeric);

    IF v_credit>0 THEN
      UPDATE public.credit_customers SET outstanding_balance=outstanding_balance+v_credit,updated_at=now() WHERE id=v_customer;
      INSERT INTO public.credit_ledger_entries(customer_id,entry_type,amount,balance_after,sale_transaction_id,recorded_by)
      SELECT id,'sale',v_credit,outstanding_balance,v_replacement,v_actor FROM public.credit_customers WHERE id=v_customer;
    END IF;
    -- Completing the replacement adds the new empty bottle quantities through the POS bottle trigger.
    UPDATE public.sale_transactions SET status='completed' WHERE id=v_replacement;
  END IF;

  INSERT INTO public.sales(product_id,quantity,revenue,sale_date)
  SELECT product_id,CASE WHEN line_type='sale' THEN quantity ELSE -quantity END,
    (CASE WHEN line_type='sale' THEN quantity ELSE -quantity END)*unit_price,v_day
  FROM public.sale_transaction_items WHERE transaction_id IN (v_reversal,v_replacement);

  UPDATE public.sale_transactions SET correction_state='reversed' WHERE id=p_original_id;
  INSERT INTO public.transaction_corrections
    (original_transaction_id,reversal_transaction_id,replacement_transaction_id,correction_type,reason,performed_by)
  VALUES (p_original_id,v_reversal,v_replacement,CASE WHEN v_replacement IS NULL THEN 'reversal' ELSE 'correction' END,btrim(p_reason),v_actor);
  RETURN v_reversal;
END;
$$;

-- Copy the stored breakdown through the legacy reversal entry point as well.
DO $migration$
DECLARE
  reversal regprocedure;
  definition text;
  item_insert text := $line$INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type)
    SELECT v_reversal,product_id,quantity,unit_price,CASE WHEN line_type='sale' THEN 'return' ELSE 'sale' END$line$;
  new_item_insert text := $line$INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type,bottle_unit_price)
    SELECT v_reversal,product_id,quantity,unit_price,CASE WHEN line_type='sale' THEN 'return' ELSE 'sale' END,bottle_unit_price$line$;
BEGIN
  FOR reversal IN
    SELECT oid FROM pg_catalog.pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname = 'reverse_completed_transaction'
  LOOP
    definition := pg_catalog.pg_get_functiondef(reversal);
    IF strpos(definition, item_insert) = 0 THEN
      RAISE EXCEPTION 'Could not locate the sale-item insert in %', reversal;
    END IF;
    EXECUTE replace(definition, item_insert, new_item_insert);
  END LOOP;
END;
$migration$;

NOTIFY pgrst, 'reload schema';
