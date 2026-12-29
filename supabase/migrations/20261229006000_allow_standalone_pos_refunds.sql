BEGIN;

CREATE OR REPLACE FUNCTION private.validate_pos_refund_sources(p_sales jsonb, p_returns jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  invoice_id uuid;
  invoice_count integer;
  returned_item record;
BEGIN
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_sales) i WHERE i ? 'source_sale_item_id') THEN
    RAISE EXCEPTION 'Only returned items can reference a refund invoice';
  END IF;
  IF jsonb_array_length(p_returns) = 0 THEN RETURN; END IF;

  -- Standalone refunds use the current catalog price. Keep product rows
  -- locked until checkout records the payout and stock movement.
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_returns) item WHERE item ? 'source_sale_item_id') THEN
    IF jsonb_array_length(p_sales) > 0 THEN
      RAISE EXCEPTION 'Unlinked returns must be recorded as a standalone refund';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_returns) item WHERE item->>'unit_price' IS NULL) THEN
      RAISE EXCEPTION 'A catalog price is required for every returned item';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
    FOR returned_item IN
      SELECT item.unit_price, product.price AS catalog_price
      FROM jsonb_to_recordset(p_returns) item(product_id uuid, unit_price numeric)
      JOIN public.products product ON product.id = item.product_id
      ORDER BY product.id
      FOR UPDATE OF product
    LOOP
      IF returned_item.unit_price IS DISTINCT FROM returned_item.catalog_price THEN
        RAISE EXCEPTION 'An item price has changed. Review the bill before completing it.';
      END IF;
    END LOOP;
    RETURN;
  END IF;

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

COMMIT;
