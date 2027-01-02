BEGIN;

ALTER TABLE public.supplier_invoice_lines ADD COLUMN gross_amount numeric(14,2) CHECK (gross_amount >= 0);
COMMENT ON COLUMN public.supplier_invoice_lines.gross_amount IS
  'Exact line amount before invoice adjustments, in the same VAT basis as the unit cost. Null uses quantity times unit cost.';

DO $migration$
DECLARE
  signature regprocedure;
  definition text;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.receive_direct_purchase_grn(uuid,jsonb,jsonb)'::regprocedure,
    'public.update_supplier_invoice_items(uuid,uuid,integer,jsonb,numeric,numeric,boolean)'::regprocedure
  ] LOOP
    definition := pg_get_functiondef(signature);
    IF cardinality(string_to_array(definition, 'round(quantity * unit_cost, 2) AS gross')) <> 3
      OR cardinality(string_to_array(definition, 'discount_percent numeric, vat_amount numeric)')) <> 4
      OR cardinality(string_to_array(definition, 'discount_percent, vat_amount, net_amount, line_position)')) <> 2
      OR cardinality(string_to_array(definition, 'END, vat_amount, v_prices_include_vat), position::integer')) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition while adding exact line totals to %', signature;
    END IF;
    definition := replace(definition, 'round(quantity * unit_cost, 2) AS gross',
      'coalesce(gross_amount, round(quantity * unit_cost, 2)) AS gross');
    definition := replace(definition, 'discount_percent numeric, vat_amount numeric)',
      'discount_percent numeric, vat_amount numeric, gross_amount numeric)');
    definition := replace(definition, 'discount_percent, vat_amount, net_amount, line_position)',
      'discount_percent, vat_amount, net_amount, line_position, gross_amount)');
    definition := replace(definition, 'END, vat_amount, v_prices_include_vat), position::integer',
      'END, vat_amount, v_prices_include_vat), position::integer, gross_amount');

    IF signature = 'public.receive_direct_purchase_grn(uuid,jsonb,jsonb)'::regprocedure THEN
      IF cardinality(string_to_array(definition, 'OR round(item.vat_amount, 2) <> item.vat_amount')) <> 2 THEN
        RAISE EXCEPTION 'Could not locate GRN line validation';
      END IF;
      definition := replace(definition, 'OR round(item.vat_amount, 2) <> item.vat_amount',
        $sql$OR round(item.vat_amount, 2) <> item.vat_amount
      OR (item.gross_amount IS NOT NULL AND (
        item.gross_amount < 0 OR item.gross_amount >= 1000000000000
        OR round(item.gross_amount, 2) <> item.gross_amount
        OR item.quantity < 1 OR item.free_quantity <> 0 OR item.discount_percent <> 0
        OR item.unit_cost * 1000 IS DISTINCT FROM
          div(item.gross_amount * 2000 + item.quantity, nullif(item.quantity, 0)::numeric * 2)
      ))$sql$);
    ELSE
      IF cardinality(string_to_array(definition, 'SELECT sum(gross - round(gross * discount_percent / 100, 2)), sum(vat_amount),')) <> 2 THEN
        RAISE EXCEPTION 'Could not locate invoice line subtotal calculation';
      END IF;
      -- Carry over the exact amount when the editor keeps the stored quantity and unit cost.
      definition := replace(definition,
        'SELECT sum(gross - round(gross * discount_percent / 100, 2)), sum(vat_amount),',
        $sql$SELECT jsonb_agg((entry - 'gross_amount') || CASE WHEN line.gross_amount IS NULL
    THEN '{}'::jsonb ELSE jsonb_build_object('gross_amount', line.gross_amount) END ORDER BY position)
  INTO p_items
  FROM jsonb_array_elements(p_items) WITH ORDINALITY AS source(entry, position)
  CROSS JOIN LATERAL jsonb_to_record(entry) AS item(product_id uuid, quantity integer, unit_cost numeric)
  LEFT JOIN public.supplier_invoice_lines line ON line.invoice_id = p_invoice_id AND line.product_id = item.product_id
    AND line.quantity = item.quantity AND line.unit_cost = item.unit_cost;

  SELECT sum(gross - round(gross * discount_percent / 100, 2)), sum(vat_amount),$sql$);
    END IF;
    EXECUTE definition;
  END LOOP;
END;
$migration$;

NOTIFY pgrst, 'reload schema';

COMMIT;
