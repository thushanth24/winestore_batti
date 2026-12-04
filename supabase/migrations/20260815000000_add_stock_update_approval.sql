-- Physical stock counts are drafts until an administrator approves the whole
-- date. Draft saves must never change products.current_stock.

DROP TRIGGER IF EXISTS trigger_stock_update_sync_product_stock ON public.stock_updates;
DROP TRIGGER IF EXISTS trigger_stock_update_calculate_sales ON public.stock_updates;
DROP FUNCTION IF EXISTS public.sync_product_stock_from_stock_update();

ALTER TABLE public.stock_updates
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

ALTER TABLE public.stock_updates
  DROP CONSTRAINT IF EXISTS stock_updates_status_check;

ALTER TABLE public.stock_updates
  ADD CONSTRAINT stock_updates_status_check
  CHECK (status IN ('draft', 'approved'));

-- Rows created before this workflow already changed product stock and therefore
-- remain approved history. New rows are drafts.
UPDATE public.stock_updates SET status = 'approved' WHERE status IS NULL;
ALTER TABLE public.stock_updates ALTER COLUMN status SET DEFAULT 'draft';

DROP POLICY IF EXISTS "Staff and above can insert stock updates" ON public.stock_updates;
DROP POLICY IF EXISTS "Staff can update last stock date only" ON public.stock_updates;

CREATE POLICY "Admins can insert draft stock updates"
  ON public.stock_updates
  FOR INSERT TO authenticated
  WITH CHECK (
    public.get_user_role(auth.uid()) IN ('admin', 'super_admin')
    AND status = 'draft'
  );

CREATE POLICY "Admins can update draft stock updates"
  ON public.stock_updates
  FOR UPDATE TO authenticated
  USING (
    public.get_user_role(auth.uid()) IN ('admin', 'super_admin')
    AND status = 'draft'
  )
  WITH CHECK (
    public.get_user_role(auth.uid()) IN ('admin', 'super_admin')
    AND status = 'draft'
  );

CREATE OR REPLACE FUNCTION public.save_stock_update_draft(
  p_update_date DATE,
  p_items JSONB
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item RECORD;
  v_saved INTEGER := 0;
BEGIN
  IF COALESCE(public.get_user_role(auth.uid())::TEXT, '') NOT IN ('admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to save stock counts';
  END IF;

  IF p_update_date IS NULL OR p_update_date > (now() AT TIME ZONE 'Asia/Colombo')::DATE THEN
    RAISE EXCEPTION 'Stock date must be today or earlier';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one stock count is required';
  END IF;

  -- A date becomes immutable as soon as it is approved.
  IF EXISTS (
    SELECT 1 FROM public.stock_updates
    WHERE update_date = p_update_date AND status = 'approved'
  ) THEN
    RAISE EXCEPTION 'Stock updates for this date have already been approved';
  END IF;

  FOR v_item IN
    SELECT (item->>'product_id')::UUID AS product_id,
           (item->>'actual_stock')::INTEGER AS actual_stock
    FROM jsonb_array_elements(p_items) item
  LOOP
    IF v_item.actual_stock IS NULL OR v_item.actual_stock < 0 THEN
      RAISE EXCEPTION 'Actual stock must be zero or greater';
    END IF;

    INSERT INTO public.stock_updates AS stock_update (
      product_id, previous_stock, actual_stock, update_date,
      created_by, updated_by, status
    )
    SELECT product.id, product.current_stock, v_item.actual_stock, p_update_date,
           auth.uid(), auth.uid(), 'draft'
    FROM public.products product
    WHERE product.id = v_item.product_id
    ON CONFLICT (product_id, update_date) DO UPDATE
      SET actual_stock = EXCLUDED.actual_stock,
          updated_by = auth.uid(),
          updated_at = now()
      WHERE stock_update.status = 'draft';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Product not found or stock count is no longer editable';
    END IF;

    v_saved := v_saved + 1;
  END LOOP;

  RETURN v_saved;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_stock_updates(p_update_date DATE)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_draft_count INTEGER;
  v_product_count INTEGER;
BEGIN
  IF COALESCE(public.get_user_role(auth.uid())::TEXT, '') NOT IN ('admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to approve stock counts';
  END IF;

  IF p_update_date IS NULL THEN
    RAISE EXCEPTION 'Stock date is required';
  END IF;

  -- Serialize approvals for the same date so a double click or two open admin
  -- screens cannot approve the same draft twice.
  PERFORM pg_advisory_xact_lock(hashtext('stock_updates:' || p_update_date::TEXT));

  SELECT count(*) INTO v_draft_count
  FROM public.stock_updates
  WHERE update_date = p_update_date AND status = 'draft';

  IF v_draft_count = 0 THEN
    RAISE EXCEPTION 'There are no draft stock counts to approve';
  END IF;

  SELECT count(*) INTO v_product_count FROM public.products;
  IF v_draft_count <> v_product_count THEN
    RAISE EXCEPTION 'Every product must be counted before approval (% of % completed)',
      v_draft_count, v_product_count;
  END IF;

  -- Lock all affected inventory rows. The approval either applies every count
  -- or rolls the whole operation back.
  PERFORM product.id
  FROM public.products product
  JOIN public.stock_updates stock_update ON stock_update.product_id = product.id
  WHERE stock_update.update_date = p_update_date
    AND stock_update.status = 'draft'
  ORDER BY product.id
  FOR UPDATE OF product, stock_update;

  UPDATE public.products product
  SET current_stock = stock_update.actual_stock,
      updated_at = now()
  FROM public.stock_updates stock_update
  WHERE stock_update.product_id = product.id
    AND stock_update.update_date = p_update_date
    AND stock_update.status = 'draft';

  UPDATE public.stock_updates
  SET status = 'approved',
      approved_by = auth.uid(),
      approved_at = now(),
      updated_by = auth.uid(),
      updated_at = now()
  WHERE update_date = p_update_date
    AND status = 'draft';

  RETURN v_draft_count;
END;
$$;

REVOKE ALL ON FUNCTION public.save_stock_update_draft(DATE, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_stock_update_draft(DATE, JSONB) TO authenticated;
REVOKE ALL ON FUNCTION public.approve_stock_updates(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.approve_stock_updates(DATE) TO authenticated;

COMMENT ON FUNCTION public.save_stock_update_draft(DATE, JSONB) IS
  'Saves editable physical counts without changing products.current_stock.';
COMMENT ON FUNCTION public.approve_stock_updates(DATE) IS
  'Atomically applies every physical count for a date and marks the rows approved.';
