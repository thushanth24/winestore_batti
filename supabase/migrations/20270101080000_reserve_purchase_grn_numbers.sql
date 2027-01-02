BEGIN;

CREATE TABLE public.purchase_grn_number_reservations (
  receipt_id uuid NOT NULL,
  received_date date NOT NULL,
  created_by uuid NOT NULL,
  grn_number text NOT NULL,
  PRIMARY KEY (receipt_id, received_date)
);

CREATE UNIQUE INDEX purchase_grn_number_reservations_number_key
  ON public.purchase_grn_number_reservations (lower(grn_number));

ALTER TABLE public.purchase_grn_number_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.purchase_grn_number_reservations FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.reserve_purchase_grn_number(p_id uuid, p_received_date date)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_prefix text;
  v_number numeric;
  v_grn_number text;
  v_invoice public.supplier_invoices%ROWTYPE;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL THEN RAISE EXCEPTION 'GRN request ID is required'; END IF;
  IF p_received_date IS NULL OR p_received_date < DATE '0001-01-01'
    OR p_received_date > (now() AT TIME ZONE 'Asia/Colombo')::date THEN
    RAISE EXCEPTION 'Enter a valid received date';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.purchase_grn_drafts WHERE id = p_id AND created_by <> v_user)
    OR EXISTS (SELECT 1 FROM public.purchase_grn_number_reservations
      WHERE receipt_id = p_id AND created_by <> v_user) THEN
    RAISE EXCEPTION 'Purchase unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_invoice FROM public.supplier_invoices WHERE id = p_id;
  IF FOUND THEN
    IF v_invoice.order_id IS NULL AND v_invoice.created_by = v_user AND v_invoice.received_date = p_received_date THEN
      RETURN v_invoice.book_number;
    END IF;
    RAISE EXCEPTION 'Purchase unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT grn_number INTO v_grn_number FROM public.purchase_grn_number_reservations
  WHERE receipt_id = p_id AND received_date = p_received_date;
  IF FOUND THEN RETURN v_grn_number; END IF;

  v_prefix := 'GRN-' || to_char(p_received_date, 'YYYYMMDD') || '-';
  -- Serialize allocation with any direct invoice that still supplies its own GRN number.
  PERFORM pg_advisory_xact_lock(hashtextextended(lower(v_prefix), 0));
  SELECT coalesce(max(substring(lower(btrim(book_number)) FROM
    ('^' || lower(v_prefix) || '([0-9]{3,})$'))::numeric), 0) + 1
  INTO v_number
  FROM public.supplier_invoices
  WHERE order_id IS NULL AND lower(btrim(book_number)) LIKE lower(v_prefix) || '%';

  INSERT INTO public.purchase_grn_daily_numbers AS daily (received_date, last_number)
  VALUES (p_received_date, v_number)
  ON CONFLICT (received_date) DO UPDATE
  SET last_number = greatest(daily.last_number + 1, excluded.last_number)
  RETURNING last_number INTO v_number;

  v_grn_number := v_prefix || lpad(v_number::text, greatest(3, length(v_number::text)), '0');
  INSERT INTO public.purchase_grn_number_reservations (receipt_id, received_date, created_by, grn_number)
  VALUES (p_id, p_received_date, v_user, v_grn_number);
  RETURN v_grn_number;
END;
$$;

CREATE FUNCTION public.check_purchase_grn_reservation()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_number text := lower(btrim(NEW.book_number));
  v_prefix text := substring(v_number FROM '^(grn-[0-9]{8}-)[0-9]{3,}$');
  v_reservation public.purchase_grn_number_reservations%ROWTYPE;
BEGIN
  IF NEW.order_id IS NULL AND v_prefix IS NOT NULL THEN
    SELECT * INTO v_reservation FROM public.purchase_grn_number_reservations WHERE lower(grn_number) = v_number;
    IF NOT FOUND THEN
      PERFORM pg_advisory_xact_lock(hashtextextended(v_prefix, 0));
      SELECT * INTO v_reservation FROM public.purchase_grn_number_reservations WHERE lower(grn_number) = v_number;
    END IF;
    IF FOUND AND (v_reservation.receipt_id IS DISTINCT FROM NEW.id
      OR v_reservation.created_by IS DISTINCT FROM NEW.created_by
      OR v_reservation.received_date IS DISTINCT FROM NEW.received_date) THEN
      RAISE EXCEPTION 'This GRN number is reserved for another purchase';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_purchase_grn_reservation
BEFORE INSERT OR UPDATE OF book_number, order_id ON public.supplier_invoices
FOR EACH ROW EXECUTE FUNCTION public.check_purchase_grn_reservation();

CREATE OR REPLACE FUNCTION public.receive_numbered_purchase_grn(p_id uuid, p_invoice jsonb, p_items jsonb)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_grn_number text;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR jsonb_typeof(p_invoice) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'GRN details and product lines are required';
  END IF;

  -- Keep the receipt request lock through stock receipt and reuse the reserved number on retries.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  v_grn_number := public.reserve_purchase_grn_number(p_id, (p_invoice->>'received_date')::date);
  PERFORM public.receive_direct_purchase_grn(
    p_id, p_invoice || jsonb_build_object('grn_number', v_grn_number), p_items
  );
  RETURN v_grn_number;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_purchase_grn_number(uuid, date),
  public.check_purchase_grn_reservation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_purchase_grn_number(uuid, date) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
