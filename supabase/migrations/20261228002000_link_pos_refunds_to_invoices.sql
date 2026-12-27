BEGIN;

ALTER TABLE public.sale_transaction_items
  ADD COLUMN source_sale_item_id uuid REFERENCES public.sale_transaction_items(id),
  ADD CONSTRAINT sale_item_refund_source_check
    CHECK (source_sale_item_id IS NULL OR line_type = 'return');

CREATE INDEX sale_transaction_items_refund_source_idx
  ON public.sale_transaction_items (source_sale_item_id)
  WHERE source_sale_item_id IS NOT NULL;

CREATE FUNCTION public.pos_get_refund_invoice(p_invoice_id uuid)
RETURNS TABLE (
  source_sale_item_id uuid, product_id uuid, name text, sku text, barcode text,
  current_stock integer, remaining_quantity integer, unit_price numeric
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT item.id, product.id, product.name, product.sku, product.barcode,
    product.current_stock, (item.quantity - COALESCE(refunds.quantity, 0))::integer,
    trunc(item.unit_price * LEAST(1, invoice.total / NULLIF(invoice.gross_total, 0)), 2)
  FROM public.sale_transactions invoice
  JOIN public.sale_transaction_items item ON item.transaction_id = invoice.id AND item.line_type = 'sale'
  JOIN public.products product ON product.id = item.product_id
  LEFT JOIN LATERAL (
    SELECT sum(returned.quantity) AS quantity
    FROM public.sale_transaction_items returned
    JOIN public.sale_transactions refund ON refund.id = returned.transaction_id
    WHERE returned.source_sale_item_id = item.id
      AND refund.status = 'completed' AND refund.correction_state <> 'reversed'
  ) refunds ON true
  WHERE invoice.id = p_invoice_id AND invoice.cashier_id = auth.uid()
    AND invoice.status = 'completed' AND invoice.correction_state <> 'reversed'
    AND invoice.kind IN ('sale', 'exchange') AND invoice.total > 0 AND invoice.gross_total > 0
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND is_active AND role IN ('staff', 'admin', 'super_admin')
    )
    AND EXISTS (
      SELECT 1 FROM public.sale_transaction_payments payment
      WHERE payment.transaction_id = invoice.id
      HAVING sum(payment.amount) = invoice.total AND NOT bool_or(payment.method = 'credit')
    )
    AND item.quantity > COALESCE(refunds.quantity, 0)
  ORDER BY product.name, item.id;
$$;

REVOKE ALL ON FUNCTION public.pos_get_refund_invoice(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pos_get_refund_invoice(uuid) TO authenticated;

CREATE FUNCTION private.validate_pos_refund_sources(p_sales jsonb, p_returns jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  invoice_id uuid;
  invoice_count integer;
BEGIN
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_sales) i WHERE i ? 'source_sale_item_id') THEN
    RAISE EXCEPTION 'Only returned items can reference a refund invoice';
  END IF;
  IF jsonb_array_length(p_returns) = 0 THEN RETURN; END IF;

  SELECT count(DISTINCT item.transaction_id), min(item.transaction_id::text)::uuid
  INTO invoice_count, invoice_id
  FROM jsonb_to_recordset(p_returns) r(source_sale_item_id uuid)
  JOIN public.sale_transaction_items item ON item.id = r.source_sale_item_id;
  IF invoice_count <> 1 THEN
    RAISE EXCEPTION 'Select one original invoice for all returned items';
  END IF;

  -- The checkout and correction RPCs take this same lock before changing a bill.
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(p_returns) r(source_sale_item_id uuid, product_id uuid, quantity integer, unit_price numeric)
    LEFT JOIN public.pos_get_refund_invoice(invoice_id) quote
      ON quote.source_sale_item_id = r.source_sale_item_id
    GROUP BY r.source_sale_item_id, quote.source_sale_item_id, quote.remaining_quantity
    HAVING quote.source_sale_item_id IS NULL
      OR bool_or(r.product_id IS DISTINCT FROM quote.product_id
        OR r.unit_price IS DISTINCT FROM quote.unit_price
        OR r.quantity IS NULL OR r.quantity <= 0)
      OR sum(r.quantity) > quote.remaining_quantity
  ) THEN
    RAISE EXCEPTION 'Refund items, quantities or prices no longer match the original invoice. Reopen OLDINV.';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private.validate_pos_refund_sources(jsonb,jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.protect_refunded_invoice()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.sale_transaction_items source
    JOIN public.sale_transaction_items returned ON returned.source_sale_item_id = source.id
    JOIN public.sale_transactions refund ON refund.id = returned.transaction_id
    WHERE source.transaction_id = OLD.id
      AND refund.status = 'completed' AND refund.correction_state <> 'reversed'
  ) THEN
    RAISE EXCEPTION 'Reverse the linked refunds before correcting the original invoice';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER protect_refunded_invoice
  BEFORE UPDATE OF correction_state ON public.sale_transactions
  FOR EACH ROW WHEN (OLD.correction_state <> 'reversed' AND NEW.correction_state = 'reversed')
  EXECUTE FUNCTION private.protect_refunded_invoice();

DO $migration$
DECLARE
  checkout regprocedure := 'public.pos_complete_operation_internal(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(checkout);
  validation text := $old$IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_sale_items||p_return_items) i
    WHERE coalesce((i->>'quantity')::integer,0)<=0$old$;
  total_pattern text := $old$SELECT coalesce\(sum\(\(i->>'quantity'\)::integer\*(?:p\.price|public\.pos_checkout_price\(p\.id,p\.price,i,p_created_at,v_opened_at\))\),0\) INTO v_return_total$old$;
  insert_pattern text := $old$INSERT INTO public\.sale_transaction_items\(transaction_id,product_id,quantity,unit_price,line_type\)[[:space:]]+SELECT v_transaction_id,p\.id,\(i->>'quantity'\)::integer,(?:p\.price|public\.pos_checkout_price\(p\.id,p\.price,i,p_created_at,v_opened_at\)),'return'$old$;
  price_check text := $old$WHERE i ? 'unit_price'$old$;
  checkout_lock constant text := $sql$PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));$sql$;
  legacy_invoice_lock constant text := $sql$SELECT * INTO v_original FROM public.sale_transactions
    WHERE id=p_original_transaction_id FOR UPDATE;$sql$;
  routine record;
  installed_routine regprocedure;
  refund_guard text;
BEGIN
  IF cardinality(string_to_array(definition, validation)) <> 2
    OR cardinality(string_to_array(definition, price_check)) > 2
    OR (SELECT count(*) FROM regexp_matches(definition, total_pattern, 'g')) <> 1
    OR (SELECT count(*) FROM regexp_matches(definition, insert_pattern, 'g')) <> 1 THEN
    RAISE EXCEPTION 'Could not identify the checkout return validation and pricing';
  END IF;
  definition := replace(definition, validation,
    E'PERFORM private.validate_pos_refund_sources(p_sale_items, p_return_items);\n  ' || validation);
  definition := replace(definition, price_check, price_check || $new$ AND NOT (i ? 'source_sale_item_id')$new$);
  definition := regexp_replace(definition, total_pattern,
    $new$SELECT coalesce(sum((i->>'quantity')::integer*(i->>'unit_price')::numeric),0) INTO v_return_total$new$);
  definition := regexp_replace(definition, insert_pattern,
    $new$INSERT INTO public.sale_transaction_items(transaction_id,product_id,quantity,unit_price,line_type,source_sale_item_id)
    SELECT v_transaction_id,p.id,(i->>'quantity')::integer,(i->>'unit_price')::numeric,'return',(i->>'source_sale_item_id')::uuid$new$);
  EXECUTE definition;

  -- Managers can cancel a linked refund, which restores its refundable quantity.
  -- A replacement must be issued through the invoice picker to retain its source.
  FOR routine IN SELECT * FROM (VALUES
    ('public.correct_pos_transaction(uuid,uuid,text,uuid,jsonb)', 'p_original_id', 'p_replacement', true),
    ('public.reverse_completed_transaction(uuid,text,text,uuid)', 'p_original_transaction_id', 'p_replacement_transaction_id', false),
    ('public.reverse_completed_transaction(uuid,text,text,uuid,uuid)', 'p_original_transaction_id', 'p_replacement_transaction_id', false)
  ) AS target(signature, id_argument, replacement_argument, required)
  LOOP
    installed_routine := to_regprocedure(routine.signature);
    IF installed_routine IS NULL THEN
      IF routine.required THEN
        RAISE EXCEPTION 'Required correction function % is missing', routine.signature;
      END IF;
      CONTINUE;
    END IF;

    definition := pg_catalog.pg_get_functiondef(installed_routine);
    refund_guard := format($sql$
  IF %I IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.sale_transaction_items WHERE transaction_id = %I AND source_sale_item_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Cancel the linked refund, then issue a new refund from OLDINV';
  END IF;$sql$, routine.replacement_argument, routine.id_argument);

    IF cardinality(string_to_array(definition, checkout_lock)) = 2 THEN
      definition := replace(definition, checkout_lock, checkout_lock || refund_guard);
    ELSIF NOT routine.required AND strpos(definition, checkout_lock) = 0
        AND cardinality(string_to_array(definition, legacy_invoice_lock)) = 2 THEN
      definition := replace(definition, legacy_invoice_lock,
        checkout_lock || refund_guard || E'\n  ' || legacy_invoice_lock);
    ELSE
      RAISE EXCEPTION 'Could not identify the correction lock in %', routine.signature;
    END IF;
    EXECUTE definition;
  END LOOP;
END;
$migration$;

NOTIFY pgrst, 'reload schema';
COMMIT;
