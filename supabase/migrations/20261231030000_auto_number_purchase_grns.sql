BEGIN;

CREATE TABLE public.purchase_grn_daily_numbers (
  received_date date PRIMARY KEY,
  last_number numeric NOT NULL CHECK (last_number >= 1 AND last_number = trunc(last_number))
);

ALTER TABLE public.purchase_grn_daily_numbers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.purchase_grn_daily_numbers FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.receive_numbered_purchase_grn(p_id uuid, p_invoice jsonb, p_items jsonb)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_received_date date;
  v_prefix text;
  v_number numeric;
  v_grn_number text;
BEGIN
  IF NOT public.can_manage_supplier_purchasing() THEN
    RAISE EXCEPTION 'Active manager or administrator required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR jsonb_typeof(p_invoice) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'GRN details and product lines are required';
  END IF;

  -- Use the same request lock as the receipt writer so retries reuse the saved number.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  SELECT book_number INTO v_grn_number
  FROM public.supplier_invoices
  WHERE id = p_id AND order_id IS NULL;

  IF NOT FOUND THEN
    v_received_date := (p_invoice->>'received_date')::date;
    IF v_received_date IS NULL OR v_received_date < DATE '0001-01-01'
      OR v_received_date > (now() AT TIME ZONE 'Asia/Colombo')::date THEN
      RAISE EXCEPTION 'Enter a valid received date';
    END IF;
    v_prefix := 'GRN-' || to_char(v_received_date, 'YYYYMMDD') || '-';

    -- Account for manually entered GRNs that already use this format.
    SELECT coalesce(max(substring(lower(btrim(book_number)) FROM
      ('^' || lower(v_prefix) || '([0-9]{3,})$'))::numeric), 0) + 1
    INTO v_number
    FROM public.supplier_invoices
    WHERE order_id IS NULL
      AND lower(btrim(book_number)) LIKE lower(v_prefix) || '%';

    INSERT INTO public.purchase_grn_daily_numbers AS daily (received_date, last_number)
    VALUES (v_received_date, v_number)
    ON CONFLICT (received_date) DO UPDATE
    SET last_number = greatest(daily.last_number + 1, excluded.last_number)
    RETURNING last_number INTO v_number;

    v_grn_number := v_prefix || lpad(v_number::text, greatest(3, length(v_number::text)), '0');
  END IF;

  PERFORM public.receive_direct_purchase_grn(
    p_id, p_invoice || jsonb_build_object('grn_number', v_grn_number), p_items
  );
  RETURN v_grn_number;
END;
$$;

REVOKE ALL ON FUNCTION public.receive_numbered_purchase_grn(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.receive_numbered_purchase_grn(uuid, jsonb, jsonb) TO authenticated;

COMMIT;
