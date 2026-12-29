-- WineStore demo data for 28 December 2026. Run the entire file in Supabase SQL Editor.
-- This is an opt-in seed, not an application migration.
BEGIN;

DO $seed$
DECLARE
  demo_day constant date := DATE '2026-12-28';
  marker constant uuid := '6acbacbd-c11e-4a25-9d31-622602122801';
  manager_id uuid;
  product_row record;
  tx record;
  person record;
  stock_now integer;
  stock_sold integer;
  net_amount numeric;
  previous_day_open boolean;
  collected numeric;
  payment_parts jsonb;
  part record;
  drawer_row record;
  expected numeric;
  counted numeric;
  remainder integer;
  denomination integer;
  notes jsonb;
  total_counted numeric := 0;
  stock_session uuid := gen_random_uuid();
  receipt_id uuid := gen_random_uuid();
  payroll_run uuid;
  demo_loan uuid;
  salary numeric;
  required_table text;
BEGIN
  FOREACH required_table IN ARRAY ARRAY[
    'safe_money_entries', 'cashier_sessions', 'day_closing_drawer_counts', 'cash_movements',
    'inventory_movements', 'staff_daily_attendance', 'staff_shifts', 'employee_salary_rates',
    'employee_payroll_runs', 'employee_payroll_ledger', 'employee_payroll_loans', 'manager_cash_ledger', 'business_day_closures',
    'stock_count_sessions', 'purchase_receipts', 'daily_cash_distributions'
  ] LOOP
    IF to_regclass('public.' || required_table) IS NULL THEN
      RAISE EXCEPTION 'Apply the WineStore migrations first. Missing table: %', required_table;
    END IF;
  END LOOP;

  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF EXISTS (SELECT 1 FROM public.safe_money_entries WHERE id = marker) THEN
    RAISE NOTICE 'The Dec 28 manager report demo is already seeded.';
    RETURN;
  END IF;
  IF demo_day >= (now() AT TIME ZONE 'Asia/Colombo')::date THEN
    RAISE EXCEPTION 'The Dec 28 demo can only be seeded after that business date.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.business_day_closures WHERE business_date = demo_day) THEN
    RAISE EXCEPTION 'Dec 28 is already closed. The seed protects its saved closing report and made no changes.';
  END IF;
  SELECT id INTO manager_id FROM public.profiles
    WHERE role = 'manager' AND is_active ORDER BY id LIMIT 1;
  IF manager_id IS NULL THEN RAISE EXCEPTION 'An active manager account is required for this seed.'; END IF;
  PERFORM set_config('request.jwt.claim.sub', manager_id::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', manager_id, 'role', 'authenticated')::text, true);
  previous_day_open := NOT EXISTS (SELECT 1 FROM public.business_day_closures WHERE business_date = demo_day - 1);

  CREATE TEMP TABLE report_demo_drawers ON COMMIT DROP AS
    SELECT number, gen_random_uuid() AS id, gen_random_uuid() AS terminal_id, 10000 + number * 2500 AS opening
    FROM generate_series(1, 3) number;
  INSERT INTO public.pos_terminals(id, label, first_seen_at, last_seen_at, last_user_id)
    SELECT terminal_id, 'DEMO Dec 28 Register ' || number, (demo_day + TIME '08:45') AT TIME ZONE 'Asia/Colombo',
      (demo_day + TIME '21:00') AT TIME ZONE 'Asia/Colombo', manager_id FROM report_demo_drawers;

  -- Use closed demo drawers under the manager, independent of staff live drawers.
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'cashier_sessions' AND column_name = 'business_date') THEN
    EXECUTE $drawers$
      INSERT INTO public.cashier_sessions(id, cashier_id, terminal_id, status, opening_cash, opened_at, closed_at, daily_drawer_date, business_date, closed_by)
      SELECT id, $2, terminal_id, 'closed', opening, ($1 + TIME '09:00') AT TIME ZONE 'Asia/Colombo',
        ($1 + TIME '21:00') AT TIME ZONE 'Asia/Colombo', $1, $1, $2 FROM report_demo_drawers
    $drawers$ USING demo_day, manager_id;
  ELSE
    INSERT INTO public.cashier_sessions(id, cashier_id, terminal_id, status, opening_cash, opened_at, closed_at, daily_drawer_date, closed_by)
      SELECT id, manager_id, terminal_id, 'closed', opening, (demo_day + TIME '09:00') AT TIME ZONE 'Asia/Colombo',
        (demo_day + TIME '21:00') AT TIME ZONE 'Asia/Colombo', demo_day, manager_id FROM report_demo_drawers;
  END IF;
  INSERT INTO public.cash_movements(session_id, cashier_id, terminal_id, movement_type, amount, reason, recorded_at)
    SELECT drawer.id, manager_id, drawer.terminal_id, movement.kind, movement.amount, 'DEMO ' || movement.reason,
      (demo_day + movement.at_time) AT TIME ZONE 'Asia/Colombo'
    FROM (VALUES (1,'cash_in',5000,'extra change float',TIME '09:30'), (2,'cash_in',2500,'till float top-up',TIME '10:00'),
      (3,'cash_in',1500,'change replenishment',TIME '10:15'), (1,'cash_out',750,'packing supplies',TIME '12:00'),
      (2,'cash_out',2200,'delivery settlement',TIME '13:00'), (3,'cash_out',1800,'staff meals',TIME '15:00'),
      (1,'cash_out',450,'deposit pickup',TIME '17:00'), (3,'cash_out',650,'cleaning supplies',TIME '18:00')
    ) movement(number,kind,amount,reason,at_time) JOIN report_demo_drawers drawer USING (number);

  CREATE TEMP TABLE report_demo_products ON COMMIT DROP AS
    SELECT seed.*, gen_random_uuid() AS id, 'DEMO-2812-' || lpad(number::text, 2, '0') AS sku
    FROM (VALUES (1,'Demo Lager Beer 500ml','Beer',550,180,36), (2,'Demo Strong Beer 625ml','Beer',850,140,24),
      (3,'Demo Reserve Arrack 750ml','Arrack',4800,90,24), (4,'Demo Arrack 375ml','Arrack',2550,110,36),
      (5,'Demo Vodka 750ml','Vodka',6950,70,12), (6,'Demo Brandy 750ml','Brandy',5250,70,12),
      (7,'Demo Dry Gin 750ml','Gin',5600,75,15), (8,'Demo Red Wine 750ml','Wine',4200,75,15)
    ) seed(number,name,category,price,opening,received);
  INSERT INTO public.categories(name)
    SELECT DISTINCT category FROM report_demo_products product
    WHERE NOT EXISTS (SELECT 1 FROM public.categories WHERE lower(name) = lower(product.category))
    ON CONFLICT DO NOTHING;
  INSERT INTO public.products(id, name, sku, price, current_stock, category_id, created_by, created_at)
    SELECT product.id, product.name, product.sku, product.price, product.opening,
      (SELECT id FROM public.categories WHERE lower(name) = lower(product.category) ORDER BY id LIMIT 1), manager_id,
      (demo_day - 1 + TIME '08:00') AT TIME ZONE 'Asia/Colombo' FROM report_demo_products product;
  -- The normal stock trigger created these opening rows during this transaction.
  UPDATE public.inventory_movements movement SET occurred_at = (demo_day - 1 + TIME '08:00') AT TIME ZONE 'Asia/Colombo',
    reason = 'Opening stock', reference = product.sku
    FROM report_demo_products product WHERE movement.product_id = product.id;

  CREATE TEMP TABLE report_demo_customers ON COMMIT DROP AS
    SELECT number, gen_random_uuid() AS id, 'DEMO Dec 28 ' || name AS name, opening
    FROM (VALUES (1,'Hotel',15000), (2,'Restaurant',18000), (3,'Events',21000), (4,'Club',25000)) seed(number,name,opening);
  INSERT INTO public.credit_customers(id,name,credit_limit,created_by)
    SELECT id,name,150000,manager_id FROM report_demo_customers;

  CREATE TEMP TABLE report_demo_sales (
    id uuid PRIMARY KEY, number integer, product_id uuid, quantity integer, day date,
    drawer_number integer, kind text, unit_price numeric, discount numeric, bottle_credit numeric,
    method text, customer_id uuid, total numeric, created_at timestamptz
  ) ON COMMIT DROP;
  INSERT INTO report_demo_sales
    SELECT gen_random_uuid(), n.number, p.id, quantity, demo_day, (n.number - 1) % 3 + 1,
      CASE WHEN n.number = 33 THEN 'return' ELSE 'sale' END, p.price,
      discount, bottle_credit,
      CASE WHEN customer.id IS NOT NULL THEN 'credit' WHEN n.number = 33 THEN 'cash'
        ELSE (ARRAY['cash','dfcc','seylan','bank_transfer','split'])[(n.number - 1) % 5 + 1] END,
      customer.id, CASE WHEN n.number = 33 THEN -p.price * quantity ELSE p.price * quantity - discount - bottle_credit END,
      (demo_day + TIME '09:00' + n.number * interval '18 minutes') AT TIME ZONE 'Asia/Colombo'
    FROM generate_series(1, 33) AS n(number)
    JOIN report_demo_products p ON p.number = (n.number - 1) % 8 + 1
    LEFT JOIN report_demo_customers customer ON customer.number = n.number - 28
    CROSS JOIN LATERAL (SELECT CASE WHEN n.number = 33 THEN 1 ELSE 1 + n.number % 3 END AS quantity,
      CASE WHEN n.number % 8 = 0 THEN 150 ELSE 0 END AS discount,
      CASE WHEN n.number % 8 IN (1,2) AND n.number % 3 = 1 AND n.number <> 33 THEN 50 ELSE 0 END AS bottle_credit) amounts;
  IF previous_day_open THEN
    INSERT INTO report_demo_sales
      SELECT gen_random_uuid(), 100 + customer.number, p.id, 5, demo_day - 1, NULL,
        'sale', customer.opening / 5, 0, 0, 'credit', customer.id, customer.opening,
        (demo_day - 1 + TIME '17:00') AT TIME ZONE 'Asia/Colombo'
      FROM report_demo_customers customer CROSS JOIN report_demo_products p WHERE p.number = 1;
  END IF;

  FOR tx IN SELECT * FROM report_demo_sales ORDER BY day, number LOOP
    INSERT INTO public.sale_transactions(id,cashier_id,terminal_id,cashier_session_id,status,kind,gross_total,return_total,
      bottle_credit,discount_amount,total,payment_method,credit_customer_id,sale_date,created_at,confirmed_by,confirmed_at,cash_received)
      SELECT tx.id, manager_id, drawer.terminal_id, drawer.id, 'completed', tx.kind,
        CASE WHEN tx.kind = 'sale' THEN tx.quantity * tx.unit_price ELSE 0 END,
        CASE WHEN tx.kind = 'return' THEN tx.quantity * tx.unit_price ELSE 0 END,
        tx.bottle_credit, tx.discount, tx.total, tx.method, tx.customer_id, tx.day, tx.created_at, manager_id, tx.created_at,
        CASE WHEN tx.method = 'cash' AND tx.total > 0 THEN ceil(tx.total / 100) * 100 END
      FROM (SELECT 1) singleton LEFT JOIN report_demo_drawers drawer ON drawer.number = tx.drawer_number;
    IF NOT EXISTS (SELECT 1 FROM public.sale_transactions WHERE id = tx.id AND sale_date = tx.day) THEN
      RAISE EXCEPTION 'The database routed a seed sale to another business date. The seed was rolled back.';
    END IF;
    UPDATE public.sale_transactions SET bill_reference = 'DEMO-2812-' || tx.number, bill_reference_date = tx.day WHERE id = tx.id;
    INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type)
      VALUES (tx.id,tx.product_id,tx.quantity,tx.unit_price,tx.kind);
    IF tx.bottle_credit > 0 THEN
      INSERT INTO public.sale_transaction_bottles(transaction_id,type,unit,quantity,unit_price)
        VALUES (tx.id,'Beer','625ml',1,tx.bottle_credit);
    END IF;
    IF tx.method = 'split' THEN
      net_amount := floor(tx.total / 100) * 50;
      INSERT INTO public.sale_transaction_payments(transaction_id,method,amount)
        VALUES (tx.id,'cash',net_amount),(tx.id,'dfcc',tx.total - net_amount);
    ELSE
      INSERT INTO public.sale_transaction_payments(transaction_id,method,amount) VALUES (tx.id,tx.method,tx.total);
    END IF;
    INSERT INTO public.sales(product_id,quantity,revenue,sale_date,created_at)
      VALUES (tx.product_id,CASE WHEN tx.kind = 'return' THEN -tx.quantity ELSE tx.quantity END,
        CASE WHEN tx.kind = 'return' THEN -tx.quantity ELSE tx.quantity END * tx.unit_price,tx.day,tx.created_at);
    IF tx.customer_id IS NOT NULL THEN
      UPDATE public.credit_customers SET outstanding_balance = outstanding_balance + tx.total WHERE id = tx.customer_id RETURNING outstanding_balance INTO collected;
      INSERT INTO public.credit_ledger_entries(customer_id,entry_type,amount,balance_after,sale_transaction_id,recorded_by,entry_date,created_at,note)
        VALUES (tx.customer_id,'sale',tx.total,collected,tx.id,manager_id,tx.day,tx.created_at,'DEMO credit invoice');
    END IF;
  END LOOP;

  FOR person IN SELECT * FROM report_demo_customers WHERE number < 4 LOOP
    SELECT parts INTO payment_parts FROM (VALUES
      (1,'[{"method":"cash","amount":1500}]'::jsonb),(2,'[{"method":"dfcc","amount":1000}]'::jsonb),
      (3,'[{"method":"cash","amount":500},{"method":"seylan","amount":750}]'::jsonb)
    ) breakdown(number,parts) WHERE number = person.number;
    SELECT sum(amount) INTO collected FROM jsonb_to_recordset(payment_parts) AS detail(amount numeric);
    UPDATE public.credit_customers SET outstanding_balance = outstanding_balance - collected WHERE id = person.id RETURNING outstanding_balance INTO net_amount;
    INSERT INTO public.credit_ledger_entries(customer_id,entry_type,amount,balance_after,payment_method,payment_breakdown,recorded_by,cashier_session_id,entry_date,created_at,note)
      SELECT person.id,'payment',collected,net_amount,CASE WHEN jsonb_array_length(payment_parts) = 1 THEN payment_parts->0->>'method' ELSE 'split' END,
        payment_parts,manager_id,drawer.id,demo_day,(demo_day + TIME '19:30') AT TIME ZONE 'Asia/Colombo','DEMO customer repayment'
      FROM report_demo_drawers drawer WHERE drawer.number = person.number;
  END LOOP;

  FOR drawer_row IN SELECT * FROM report_demo_drawers ORDER BY number LOOP
    expected := drawer_row.opening
      + coalesce((SELECT sum(payment.amount) FROM public.sale_transaction_payments payment JOIN public.sale_transactions sale ON sale.id = payment.transaction_id
        WHERE sale.cashier_session_id = drawer_row.id AND payment.method = 'cash'),0)
      + coalesce((SELECT sum(CASE WHEN movement_type = 'cash_in' THEN amount ELSE -amount END) FROM public.cash_movements WHERE session_id = drawer_row.id),0)
      + coalesce((SELECT sum(detail.amount) FROM public.credit_ledger_entries entry CROSS JOIN LATERAL jsonb_to_recordset(entry.payment_breakdown) AS detail(method text,amount numeric)
        WHERE entry.cashier_session_id = drawer_row.id AND entry.entry_type = 'payment' AND detail.method = 'cash'),0);
    counted := expected + (ARRAY[-150,100,0])[drawer_row.number];
    total_counted := total_counted + counted;
    remainder := counted::integer - 30;
    notes := '{"10":3}'::jsonb;
    FOREACH denomination IN ARRAY ARRAY[5000,2000,1000,500,100,50,20,5,2,1] LOOP
      notes := notes || jsonb_build_object(denomination::text, remainder / denomination);
      remainder := remainder % denomination;
    END LOOP;
    UPDATE public.cashier_sessions SET expected_cash = expected, actual_cash = counted, cash_difference = counted - expected, cashier_counts = notes WHERE id = drawer_row.id;
    INSERT INTO public.day_closing_drawer_counts(session_id,counts,counted_cash,confirmed_at,confirmed_by)
      VALUES (drawer_row.id,notes,counted,(demo_day + TIME '21:20') AT TIME ZONE 'Asia/Colombo',manager_id);
  END LOOP;

  INSERT INTO public.purchase_receipts(id,purchase_date,created_by) VALUES (receipt_id,demo_day,manager_id);
  INSERT INTO public.stock_count_sessions(id,update_date,label,status,created_by,created_at,approved_by,approved_at)
    VALUES (stock_session,demo_day,'DEMO Dec 28 evening count','approved',manager_id,
      (demo_day + TIME '20:00') AT TIME ZONE 'Asia/Colombo',manager_id,(demo_day + TIME '20:10') AT TIME ZONE 'Asia/Colombo');
  FOR product_row IN SELECT * FROM report_demo_products ORDER BY number LOOP
    SELECT coalesce(sum(CASE WHEN kind = 'return' THEN -quantity ELSE quantity END),0) INTO stock_sold
      FROM report_demo_sales WHERE product_id = product_row.id AND day = demo_day;
    stock_now := product_row.opening + product_row.received - stock_sold - CASE WHEN product_row.number % 3 = 0 THEN 2 ELSE 0 END;
    PERFORM set_config('app.inventory_reference', product_row.sku, true);
    UPDATE public.products SET current_stock = stock_now WHERE id = product_row.id;
    -- Replace only the automatic stock-change row for this new demo SKU with its dated movements.
    DELETE FROM public.inventory_movements WHERE product_id = product_row.id AND reference = product_row.sku
      AND occurred_at >= date_trunc('second', transaction_timestamp());
    INSERT INTO public.inventory_movements(product_id,product_name,sku,previous_stock,current_stock,reason,reference,actor_id,occurred_at)
      VALUES (product_row.id,product_row.name,product_row.sku,product_row.opening,product_row.opening + product_row.received,
          'Purchase received',product_row.sku,manager_id,(demo_day + TIME '09:15') AT TIME ZONE 'Asia/Colombo'),
        (product_row.id,product_row.name,product_row.sku,product_row.opening + product_row.received,product_row.opening + product_row.received - stock_sold,
          'POS sale',product_row.sku,manager_id,(demo_day + TIME '18:30') AT TIME ZONE 'Asia/Colombo');
    IF product_row.number % 3 = 0 THEN
      INSERT INTO public.inventory_movements(product_id,product_name,sku,previous_stock,current_stock,reason,reference,actor_id,occurred_at)
        VALUES (product_row.id,product_row.name,product_row.sku,stock_now + 2,stock_now,'Damage report',product_row.sku,manager_id,(demo_day + TIME '19:00') AT TIME ZONE 'Asia/Colombo');
      INSERT INTO public.damages(product_id,quantity,reason,damage_date,created_by,created_at)
        VALUES (product_row.id,2,'DEMO damaged stock',demo_day,manager_id,(demo_day + TIME '19:00') AT TIME ZONE 'Asia/Colombo');
    END IF;
    INSERT INTO public.purchases(receipt_id,product_id,quantity,purchase_date,created_by,created_at)
      VALUES (receipt_id,product_row.id,product_row.received,demo_day,manager_id,(demo_day + TIME '09:15') AT TIME ZONE 'Asia/Colombo');
    INSERT INTO public.stock_updates(session_id,product_id,previous_stock,actual_stock,update_date,status,created_by,created_at,approved_by,approved_at)
      VALUES (stock_session,product_row.id,stock_now,stock_now,demo_day,'approved',manager_id,
        (demo_day + TIME '20:00') AT TIME ZONE 'Asia/Colombo',manager_id,(demo_day + TIME '20:10') AT TIME ZONE 'Asia/Colombo');
  END LOOP;

  INSERT INTO public.safe_money_entries(id,direction,entry_date,description,amount,recorded_by,created_at) VALUES
    (gen_random_uuid(),'deposit',demo_day - 1,'DEMO safe opening deposit',135000,manager_id,(demo_day - 1 + TIME '19:00') AT TIME ZONE 'Asia/Colombo'),
    (gen_random_uuid(),'withdrawal',demo_day - 1,'DEMO previous bank collection',25000,manager_id,(demo_day - 1 + TIME '20:00') AT TIME ZONE 'Asia/Colombo'),
    (gen_random_uuid(),'deposit',demo_day,'DEMO management cash transfer',12000,manager_id,(demo_day + TIME '11:00') AT TIME ZONE 'Asia/Colombo'),
    (gen_random_uuid(),'withdrawal',demo_day,'DEMO bank deposit collected',30000,manager_id,(demo_day + TIME '13:15') AT TIME ZONE 'Asia/Colombo'),
    (gen_random_uuid(),'withdrawal',demo_day,'DEMO supplier payment',8500,manager_id,(demo_day + TIME '16:35') AT TIME ZONE 'Asia/Colombo'),
    (marker,'deposit',demo_day,'DEMO Dec 28 closing drawer deposit',total_counted - 10000,manager_id,(demo_day + TIME '21:30') AT TIME ZONE 'Asia/Colombo');

  INSERT INTO public.daily_cash_distributions(business_date,deposit_amount,updated_by,updated_at)
    VALUES (demo_day,total_counted - 10000,manager_id,(demo_day + TIME '21:30') AT TIME ZONE 'Asia/Colombo') ON CONFLICT DO NOTHING;
  IF FOUND THEN
    INSERT INTO public.cashier_opening_allocations(business_date,cashier_id,amount) VALUES (demo_day,manager_id,10000);
  END IF;

  FOR tx IN SELECT * FROM (VALUES ('DEMO Packing supplies',750),('DEMO Delivery settlement',2200),
      ('DEMO Staff meals',1800),('DEMO Cleaning supplies',650)) AS expense(label,amount) LOOP
    INSERT INTO public.other_expense_entries(expense_date,label,amount,user_id,created_at,updated_at)
      VALUES (demo_day,tx.label,tx.amount,manager_id,(demo_day + TIME '18:00') AT TIME ZONE 'Asia/Colombo',now());
    INSERT INTO public.manager_cash_ledger(id,entry_date,category,description,kind,amount,recorded_by)
      VALUES (gen_random_uuid(),demo_day,'DEMO OPERATING COSTS',tx.label,'debit',tx.amount,manager_id);
  END LOOP;

  FOR person IN SELECT id, row_number() OVER (ORDER BY (role = 'manager'),id) AS number
    FROM (SELECT id,role FROM public.profiles WHERE is_active AND role IN ('staff','manager') ORDER BY (role = 'manager'),id LIMIT 4) employees LOOP
    INSERT INTO public.staff_daily_attendance(attendance_date,employee_id,status)
      VALUES (demo_day,person.id,CASE WHEN person.number = 3 THEN 'absent' ELSE 'present' END) ON CONFLICT DO NOTHING;
    INSERT INTO public.staff_shifts(employee_id,scheduled_start,scheduled_end,clock_in,clock_out,absent,notes,created_by)
      SELECT person.id,demo_day + TIME '09:00',demo_day + TIME '18:00',
        CASE WHEN person.number <> 3 THEN demo_day + CASE WHEN person.number = 2 THEN TIME '09:25' ELSE TIME '08:55' END END,
        CASE WHEN person.number <> 3 THEN demo_day + TIME '18:05' END,person.number = 3,'DEMO Dec 28 shift',manager_id
      WHERE NOT EXISTS (SELECT 1 FROM public.staff_shifts WHERE employee_id = person.id AND shift_date = demo_day);

    salary := 32000 + person.number * 3500;
    INSERT INTO public.employee_salary_rates(employee_id,monthly_salary,updated_by)
      VALUES (person.id,salary,manager_id) ON CONFLICT DO NOTHING;
    payroll_run := NULL;
    INSERT INTO public.employee_payroll_runs(employee_id,payroll_month,gross_salary,other_deductions,advance_deduction,loan_deduction,
      deduction_note,present_days,absent_days,posted_by,posted_at)
      VALUES (person.id,DATE '2026-12-01',salary,500,1000,0,'DEMO December payroll',
        CASE WHEN person.number = 3 THEN 0 ELSE 1 END,CASE WHEN person.number = 3 THEN 1 ELSE 0 END,
        manager_id,(demo_day + TIME '20:00') AT TIME ZONE 'Asia/Colombo')
      ON CONFLICT DO NOTHING RETURNING id INTO payroll_run;
    IF payroll_run IS NOT NULL THEN
      INSERT INTO public.employee_payroll_ledger(employee_id,entry_date,kind,amount,payroll_id,note,recorded_by,recorded_at) VALUES
        (person.id,demo_day,'advance',2200,NULL,'DEMO travel advance',manager_id,(demo_day + TIME '09:00') AT TIME ZONE 'Asia/Colombo'),
        (person.id,demo_day,'advance_recovery',1000,payroll_run,'DEMO advance deduction',manager_id,(demo_day + TIME '20:00') AT TIME ZONE 'Asia/Colombo'),
        (person.id,demo_day,'salary_posted',salary - 1500,payroll_run,'DEMO December payroll',manager_id,(demo_day + TIME '20:00') AT TIME ZONE 'Asia/Colombo'),
        (person.id,demo_day,'salary_payment',18000,payroll_run,'DEMO salary part payment',manager_id,(demo_day + TIME '20:10') AT TIME ZONE 'Asia/Colombo');
      IF person.number = 1 THEN
        demo_loan := gen_random_uuid();
        INSERT INTO public.employee_payroll_loans(id,employee_id,issued_on,first_due_month,principal,monthly_installment)
          VALUES (demo_loan,person.id,demo_day,DATE '2027-01-01',12000,2000);
        INSERT INTO public.employee_payroll_ledger(employee_id,entry_date,kind,amount,loan_id,note,recorded_by,recorded_at) VALUES
          (person.id,demo_day,'loan',12000,demo_loan,'DEMO employee loan',manager_id,(demo_day + TIME '12:30') AT TIME ZONE 'Asia/Colombo'),
          (person.id,demo_day,'loan_repayment',1000,demo_loan,'DEMO early loan repayment',manager_id,(demo_day + TIME '20:15') AT TIME ZONE 'Asia/Colombo');
      END IF;
    END IF;
  END LOOP;
  RAISE NOTICE 'Added 33 POS transactions, 3 drawers, 8 stock items, 4 credit accounts, and report samples for %.', demo_day;
END;
$seed$;

COMMIT;

SELECT '2026-12-28' AS business_date,
  (SELECT count(*) FROM public.sale_transactions WHERE bill_reference LIKE 'DEMO-2812-%' AND sale_date = DATE '2026-12-28') AS pos_transactions,
  (SELECT count(*) FROM public.safe_money_entries WHERE description LIKE 'DEMO %' AND entry_date = DATE '2026-12-28') AS safe_movements,
  (SELECT count(*) FROM public.credit_ledger_entries WHERE note = 'DEMO customer repayment' AND entry_date = DATE '2026-12-28') AS customer_payments,
  (SELECT count(*) FROM public.products WHERE sku LIKE 'DEMO-2812-%') AS demo_stock_items;
