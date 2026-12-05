ALTER TABLE public.products ADD COLUMN is_active boolean NOT NULL DEFAULT true;

CREATE FUNCTION public.check_product_available_for_sale()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_active boolean;
  v_transaction_kind text;
BEGIN
  IF NEW.line_type <> 'sale' THEN RETURN NEW; END IF;

  SELECT kind INTO v_transaction_kind FROM public.sale_transactions WHERE id = NEW.transaction_id;
  IF v_transaction_kind IN ('reversal', 'damage') THEN RETURN NEW; END IF;

  SELECT is_active INTO v_active FROM public.products WHERE id = NEW.product_id FOR SHARE;
  IF v_active IS FALSE THEN RAISE EXCEPTION 'An inactive product cannot be sold'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.check_product_available_for_sale() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER check_product_available_for_sale
  BEFORE INSERT OR UPDATE OF product_id, line_type ON public.sale_transaction_items
  FOR EACH ROW EXECUTE FUNCTION public.check_product_available_for_sale();

CREATE FUNCTION public.normalize_catalog_name(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT lower(btrim(regexp_replace(p_name, '[[:space:]]+', ' ', 'g')));
$$;
REVOKE ALL ON FUNCTION public.normalize_catalog_name(text) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.apply_catalog_price_import(p_updates jsonb, p_additions jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_update record;
  v_addition record;
  v_category_id uuid;
  v_category_count integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid()
    AND is_active AND role IN ('admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Active administrator required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_updates) IS DISTINCT FROM 'array' OR jsonb_typeof(p_additions) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Price changes and new products must be lists';
  END IF;

  -- Serialize catalog writes while checking and applying the preview as one transaction.
  LOCK TABLE public.products, public.categories IN SHARE ROW EXCLUSIVE MODE;

  FOR v_update IN SELECT * FROM jsonb_to_recordset(p_updates)
      AS row(id uuid, name text, category_id uuid, old_price numeric, price numeric)
  LOOP
    IF v_update.price IS NULL OR NOT (v_update.price > 0 AND v_update.price < 10000000000)
      OR round(v_update.price, 2) <> v_update.price THEN
      RAISE EXCEPTION 'Invalid import price for %', v_update.name;
    END IF;

    UPDATE public.products SET price = v_update.price
    WHERE id = v_update.id AND name = v_update.name AND price = v_update.old_price
      AND category_id IS NOT DISTINCT FROM v_update.category_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'The catalog changed after preview. Upload the file again.'; END IF;
  END LOOP;

  FOR v_addition IN SELECT * FROM jsonb_to_recordset(p_additions)
      AS row(name text, category text, price numeric)
  LOOP
    IF coalesce(public.normalize_catalog_name(v_addition.name), '') = ''
      OR coalesce(public.normalize_catalog_name(v_addition.category), '') = ''
      OR v_addition.price IS NULL OR NOT (v_addition.price > 0 AND v_addition.price < 10000000000)
      OR round(v_addition.price, 2) <> v_addition.price THEN
      RAISE EXCEPTION 'Invalid new product or price in import';
    END IF;

    SELECT count(*) INTO v_category_count FROM public.categories
      WHERE public.normalize_catalog_name(name) = public.normalize_catalog_name(v_addition.category);
    IF v_category_count > 1 THEN RAISE EXCEPTION 'More than one catalog category matches %', v_addition.category; END IF;

    SELECT id INTO v_category_id FROM public.categories
      WHERE public.normalize_catalog_name(name) = public.normalize_catalog_name(v_addition.category);
    IF v_category_id IS NULL AND public.normalize_catalog_name(v_addition.category) <> 'uncategorized' THEN
      INSERT INTO public.categories(name, created_by) VALUES (btrim(v_addition.category), auth.uid())
      RETURNING id INTO v_category_id;
    END IF;

    IF EXISTS (SELECT 1 FROM public.products WHERE category_id IS NOT DISTINCT FROM v_category_id
      AND public.normalize_catalog_name(name) = public.normalize_catalog_name(v_addition.name)) THEN
      RAISE EXCEPTION 'Product % already exists in this category. Upload the file again.', v_addition.name;
    END IF;
    INSERT INTO public.products(name, sku, price, category_id, current_stock, created_by)
    VALUES (btrim(v_addition.name), 'IMP-' || gen_random_uuid()::text, v_addition.price, v_category_id, 0, auth.uid());
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.apply_catalog_price_import(jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_catalog_price_import(jsonb,jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
