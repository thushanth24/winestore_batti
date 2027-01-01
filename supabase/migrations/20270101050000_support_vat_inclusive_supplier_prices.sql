BEGIN;

ALTER TABLE public.supplier_invoices ADD COLUMN prices_include_vat boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.supplier_invoices.prices_include_vat IS
  'Whether the invoice unit prices include VAT. Invoice and line net amounts always exclude VAT.';

CREATE FUNCTION public.supplier_invoice_net_amount(p_amount numeric, p_vat numeric, p_prices_include_vat boolean)
RETURNS numeric LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT p_prices_include_vat THEN RETURN p_amount; END IF;
  IF p_vat > p_amount THEN
    RAISE EXCEPTION 'Included VAT cannot exceed the amount it applies to';
  END IF;
  RETURN p_amount - p_vat;
END;
$$;
REVOKE ALL ON FUNCTION public.supplier_invoice_net_amount(numeric, numeric, boolean) FROM PUBLIC, anon, authenticated;

DO $patch$
DECLARE
  target record;
  definition text;
  loaded regprocedure;
BEGIN
  FOR target IN SELECT * FROM (VALUES
    (
      1, 'public.receive_direct_purchase_grn(uuid,jsonb,jsonb)'::regprocedure,
      $old$v_stock_items jsonb;$old$,
      $new$v_stock_items jsonb;
  v_prices_include_vat boolean := coalesce((p_invoice->>'prices_include_vat')::boolean, false);$new$
    ),
    (
      2, 'public.receive_direct_purchase_grn(uuid,jsonb,jsonb)'::regprocedure,
      $old$v_subtotal - v_header.invoice_discount + v_header.other_cost + v_vat >=$old$,
      $new$v_subtotal - v_header.invoice_discount + v_header.other_cost + (CASE WHEN v_prices_include_vat THEN 0 ELSE v_vat END) >=$new$
    ),
    (
      3, 'public.receive_direct_purchase_grn(uuid,jsonb,jsonb)'::regprocedure,
      $old$invoice_discount, other_cost, grn_request)$old$,
      $new$invoice_discount, other_cost, grn_request, prices_include_vat)$new$
    ),
    (
      4, 'public.receive_direct_purchase_grn(uuid,jsonb,jsonb)'::regprocedure,
      $old$v_subtotal - v_header.invoice_discount + v_header.other_cost, v_vat, auth.uid(),$old$,
      $new$public.supplier_invoice_net_amount(v_subtotal - v_header.invoice_discount + v_header.other_cost, v_vat, v_prices_include_vat),
    v_vat, auth.uid(),$new$
    ),
    (
      5, 'public.receive_direct_purchase_grn(uuid,jsonb,jsonb)'::regprocedure,
      $old$v_header.invoice_discount, v_header.other_cost, v_request);$old$,
      $new$v_header.invoice_discount, v_header.other_cost, v_request, v_prices_include_vat);$new$
    ),
    (
      6, 'public.receive_direct_purchase_grn(uuid,jsonb,jsonb)'::regprocedure,
      $old$CASE WHEN v_subtotal = 0 THEN line_amount ELSE line_amount$old$,
      $new$public.supplier_invoice_net_amount(CASE WHEN v_subtotal = 0 THEN line_amount ELSE line_amount$new$
    ),
    (
      7, 'public.receive_direct_purchase_grn(uuid,jsonb,jsonb)'::regprocedure,
      $old$END, position::integer$old$,
      $new$END, vat_amount, v_prices_include_vat), position::integer$new$
    ),
    (
      8, 'public.update_supplier_invoice_items(uuid,uuid,integer,jsonb,numeric,numeric)'::regprocedure,
      $old$p_other_cost numeric)$old$,
      $new$p_other_cost numeric, p_prices_include_vat boolean)$new$
    ),
    (
      9, 'public.update_supplier_invoice_items(uuid,uuid,integer,jsonb,numeric,numeric)'::regprocedure,
      $old$order_changes jsonb;$old$,
      $new$order_changes jsonb;
  v_prices_include_vat boolean;
  payable numeric;$new$
    ),
    (
      10, 'public.update_supplier_invoice_items(uuid,uuid,integer,jsonb,numeric,numeric)'::regprocedure,
      $old$IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice not found'; END IF;$old$,
      $new$IF NOT FOUND THEN RAISE EXCEPTION 'Supplier invoice not found'; END IF;
  IF p_prices_include_vat IS NULL AND invoice.prices_include_vat THEN
    RAISE EXCEPTION 'Refresh the app before editing a VAT-inclusive invoice';
  END IF;
  v_prices_include_vat := coalesce(p_prices_include_vat, invoice.prices_include_vat);$new$
    ),
    (
      11, 'public.update_supplier_invoice_items(uuid,uuid,integer,jsonb,numeric,numeric)'::regprocedure,
      $old$IF p_invoice_discount > line_subtotal OR (line_subtotal = 0 AND p_other_cost > 0)$old$,
      $new$payable := line_subtotal - p_invoice_discount + p_other_cost + (CASE WHEN v_prices_include_vat THEN 0 ELSE invoice_vat END);
  IF p_invoice_discount > line_subtotal OR (line_subtotal = 0 AND p_other_cost > 0)$new$
    ),
    (
      12, 'public.update_supplier_invoice_items(uuid,uuid,integer,jsonb,numeric,numeric)'::regprocedure,
      $old$line_subtotal - p_invoice_discount + p_other_cost + invoice_vat >=$old$,
      $new$payable >=$new$
    ),
    (
      13, 'public.update_supplier_invoice_items(uuid,uuid,integer,jsonb,numeric,numeric)'::regprocedure,
      $old$> line_subtotal - p_invoice_discount + p_other_cost + invoice_vat THEN$old$,
      $new$> payable THEN$new$
    ),
    (
      14, 'public.update_supplier_invoice_items(uuid,uuid,integer,jsonb,numeric,numeric)'::regprocedure,
      $old$SET subtotal = line_subtotal - p_invoice_discount + p_other_cost, vat_total = invoice_vat,$old$,
      $new$SET subtotal = public.supplier_invoice_net_amount(line_subtotal - p_invoice_discount + p_other_cost, invoice_vat, v_prices_include_vat),
    vat_total = invoice_vat, prices_include_vat = v_prices_include_vat,$new$
    ),
    (
      15, 'public.update_supplier_invoice_items(uuid,uuid,integer,jsonb,numeric,numeric)'::regprocedure,
      $old$CASE WHEN line_subtotal = 0 THEN line_amount ELSE line_amount$old$,
      $new$public.supplier_invoice_net_amount(CASE WHEN line_subtotal = 0 THEN line_amount ELSE line_amount$new$
    ),
    (
      16, 'public.update_supplier_invoice_items(uuid,uuid,integer,jsonb,numeric,numeric)'::regprocedure,
      $old$END, position::integer$old$,
      $new$END, vat_amount, v_prices_include_vat), position::integer$new$
    )
  ) AS patches(position, signature, original_sql, replacement_sql)
  ORDER BY position
  LOOP
    IF loaded IS DISTINCT FROM target.signature THEN
      IF loaded IS NOT NULL THEN EXECUTE definition; END IF;
      definition := pg_get_functiondef(target.signature);
      loaded := target.signature;
    END IF;
    IF cardinality(string_to_array(definition, target.original_sql)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition while enabling VAT-inclusive pricing for %', target.signature;
    END IF;
    definition := replace(definition, target.original_sql, target.replacement_sql);
  END LOOP;
  EXECUTE definition;
END;
$patch$;

-- Keep the old endpoint for clients editing invoices that were entered before VAT.
CREATE OR REPLACE FUNCTION public.update_supplier_invoice_items(
  p_invoice_id uuid, p_request_id uuid, p_expected_revision integer,
  p_items jsonb, p_invoice_discount numeric, p_other_cost numeric
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.update_supplier_invoice_items(p_invoice_id, p_request_id, p_expected_revision,
    p_items, p_invoice_discount, p_other_cost, NULL::boolean);
$$;

REVOKE ALL ON FUNCTION public.update_supplier_invoice_items(uuid, uuid, integer, jsonb, numeric, numeric, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_supplier_invoice_items(uuid, uuid, integer, jsonb, numeric, numeric, boolean) TO authenticated;
NOTIFY pgrst, 'reload schema';

COMMIT;
