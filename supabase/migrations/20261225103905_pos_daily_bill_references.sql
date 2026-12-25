CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE private.pos_bill_prefixes (
  cashier_id uuid PRIMARY KEY,
  prefix text NOT NULL UNIQUE
);

CREATE TABLE private.pos_bill_counters (
  cashier_id uuid NOT NULL,
  bill_date date NOT NULL,
  last_number bigint NOT NULL CHECK (last_number > 0),
  PRIMARY KEY (cashier_id, bill_date)
);

REVOKE ALL ON private.pos_bill_prefixes, private.pos_bill_counters FROM PUBLIC, anon, authenticated;

ALTER TABLE public.sale_transactions
  ADD COLUMN bill_reference text,
  ADD COLUMN bill_reference_date date;

CREATE UNIQUE INDEX sale_transactions_daily_bill_reference_idx
  ON public.sale_transactions (bill_reference_date, bill_reference)
  WHERE bill_reference IS NOT NULL;

CREATE FUNCTION private.assign_pos_bill_reference() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_prefix text;
  v_prefix_count bigint;
  v_number bigint;
BEGIN
  IF NEW.client_operation_id IS NULL OR NEW.cashier_session_id IS NULL
      OR NEW.kind NOT IN ('sale', 'return', 'exchange', 'bottle_purchase')
      OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = NEW.cashier_id AND role = 'staff') THEN
    NEW.bill_reference := NULL;
    NEW.bill_reference_date := NULL;
    RETURN NEW;
  END IF;

  SELECT prefix INTO v_prefix FROM private.pos_bill_prefixes WHERE cashier_id = NEW.cashier_id;
  IF NOT FOUND THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(894230, 1);
    SELECT prefix INTO v_prefix FROM private.pos_bill_prefixes WHERE cashier_id = NEW.cashier_id;
    IF NOT FOUND THEN
      SELECT count(*) INTO v_prefix_count FROM private.pos_bill_prefixes;
      v_prefix := CASE v_prefix_count WHEN 0 THEN 'S' WHEN 1 THEN 'L' ELSE 'T' || (v_prefix_count + 1) || '-' END;
      INSERT INTO private.pos_bill_prefixes(cashier_id, prefix) VALUES (NEW.cashier_id, v_prefix);
    END IF;
  END IF;

  SELECT daily_drawer_date INTO NEW.bill_reference_date
  FROM public.cashier_sessions WHERE id = NEW.cashier_session_id;
  NEW.bill_reference_date := coalesce(NEW.bill_reference_date,
    (coalesce(NEW.offline_created_at, NEW.created_at) AT TIME ZONE 'Asia/Colombo')::date, NEW.sale_date);

  INSERT INTO private.pos_bill_counters AS counters (cashier_id, bill_date, last_number)
  VALUES (NEW.cashier_id, NEW.bill_reference_date, 1)
  ON CONFLICT (cashier_id, bill_date) DO UPDATE SET last_number = counters.last_number + 1
  RETURNING last_number INTO v_number;

  NEW.bill_reference := v_prefix || v_number;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.assign_pos_bill_reference() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER assign_pos_bill_reference
  BEFORE INSERT ON public.sale_transactions
  FOR EACH ROW EXECUTE FUNCTION private.assign_pos_bill_reference();
