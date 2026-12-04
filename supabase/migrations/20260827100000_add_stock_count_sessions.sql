-- Multiple stock counts can now be run for the same business date by separating
-- each count into a named session, for example Morning and Evening.

CREATE TABLE IF NOT EXISTS public.stock_count_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  update_date DATE NOT NULL,
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES auth.users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by UUID REFERENCES auth.users(id),
  approved_at TIMESTAMPTZ,
  CONSTRAINT stock_count_sessions_status_check CHECK (status IN ('draft', 'approved')),
  CONSTRAINT stock_count_sessions_date_label_unique UNIQUE (update_date, label)
);

ALTER TABLE public.stock_count_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view stock count sessions" ON public.stock_count_sessions;
CREATE POLICY "Admins can view stock count sessions"
  ON public.stock_count_sessions
  FOR SELECT TO authenticated
  USING (public.get_user_role(auth.uid()) IN ('admin', 'super_admin'));

DROP POLICY IF EXISTS "Admins can insert stock count sessions" ON public.stock_count_sessions;
CREATE POLICY "Admins can insert stock count sessions"
  ON public.stock_count_sessions
  FOR INSERT TO authenticated
  WITH CHECK (
    public.get_user_role(auth.uid()) IN ('admin', 'super_admin')
    AND status = 'draft'
  );

DROP POLICY IF EXISTS "Admins can update draft stock count sessions" ON public.stock_count_sessions;
CREATE POLICY "Admins can update draft stock count sessions"
  ON public.stock_count_sessions
  FOR UPDATE TO authenticated
  USING (
    public.get_user_role(auth.uid()) IN ('admin', 'super_admin')
    AND status = 'draft'
  )
  WITH CHECK (
    public.get_user_role(auth.uid()) IN ('admin', 'super_admin')
    AND status = 'draft'
  );

ALTER TABLE public.stock_updates
  ADD COLUMN IF NOT EXISTS session_id UUID REFERENCES public.stock_count_sessions(id);

-- Put existing stock update history into one default session per date.
INSERT INTO public.stock_count_sessions (
  update_date,
  label,
  status,
  created_by,
  created_at,
  updated_by,
  updated_at,
  approved_by,
  approved_at
)
SELECT
  stock_update.update_date,
  'Session 1',
  CASE
    WHEN bool_and(stock_update.status = 'approved') THEN 'approved'
    ELSE 'draft'
  END,
  (array_agg(stock_update.created_by ORDER BY stock_update.created_at))[1],
  min(stock_update.created_at),
  (array_agg(stock_update.updated_by ORDER BY stock_update.updated_at DESC))[1],
  max(stock_update.updated_at),
  (array_agg(stock_update.approved_by ORDER BY stock_update.approved_at DESC NULLS LAST))[1],
  max(stock_update.approved_at)
FROM public.stock_updates stock_update
GROUP BY stock_update.update_date
ON CONFLICT (update_date, label) DO NOTHING;

UPDATE public.stock_updates stock_update
SET session_id = session.id
FROM public.stock_count_sessions session
WHERE stock_update.session_id IS NULL
  AND session.update_date = stock_update.update_date
  AND session.label = 'Session 1';

ALTER TABLE public.stock_updates
  ALTER COLUMN session_id SET NOT NULL;

ALTER TABLE public.stock_updates
  DROP CONSTRAINT IF EXISTS stock_updates_product_id_update_date_key;

ALTER TABLE public.stock_updates
  DROP CONSTRAINT IF EXISTS stock_updates_product_date_session_unique;

ALTER TABLE public.stock_updates
  ADD CONSTRAINT stock_updates_product_date_session_unique
  UNIQUE (product_id, update_date, session_id);

CREATE INDEX IF NOT EXISTS idx_stock_updates_session_id
  ON public.stock_updates(session_id);

CREATE INDEX IF NOT EXISTS idx_stock_count_sessions_update_date
  ON public.stock_count_sessions(update_date);

DROP FUNCTION IF EXISTS public.save_stock_update_draft(DATE, JSONB);
DROP FUNCTION IF EXISTS public.approve_stock_updates(DATE);

CREATE OR REPLACE FUNCTION public.save_stock_update_draft(
  p_update_date DATE,
  p_session_label TEXT,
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
  v_session_id UUID;
  v_session_label TEXT;
  v_session_status TEXT;
BEGIN
  IF COALESCE(public.get_user_role(auth.uid())::TEXT, '') NOT IN ('admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to save stock counts';
  END IF;

  IF p_update_date IS NULL OR p_update_date > (now() AT TIME ZONE 'Asia/Colombo')::DATE THEN
    RAISE EXCEPTION 'Stock date must be today or earlier';
  END IF;

  v_session_label := NULLIF(btrim(p_session_label), '');
  IF v_session_label IS NULL THEN
    RAISE EXCEPTION 'Stock count session is required';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'At least one stock count is required';
  END IF;

  INSERT INTO public.stock_count_sessions AS session (
    update_date,
    label,
    created_by,
    updated_by,
    status
  )
  VALUES (
    p_update_date,
    v_session_label,
    auth.uid(),
    auth.uid(),
    'draft'
  )
  ON CONFLICT (update_date, label) DO UPDATE
    SET updated_at = now()
  RETURNING session.id, session.status INTO v_session_id, v_session_status;

  IF v_session_status = 'approved' THEN
    RAISE EXCEPTION 'Stock count session has already been approved';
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
      created_by, updated_by, status, session_id
    )
    SELECT product.id, product.current_stock, v_item.actual_stock, p_update_date,
           auth.uid(), auth.uid(), 'draft', v_session_id
    FROM public.products product
    WHERE product.id = v_item.product_id
    ON CONFLICT (product_id, update_date, session_id) DO UPDATE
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

CREATE OR REPLACE FUNCTION public.approve_stock_updates(
  p_update_date DATE,
  p_session_label TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_draft_count INTEGER;
  v_session_id UUID;
  v_session_label TEXT;
BEGIN
  IF COALESCE(public.get_user_role(auth.uid())::TEXT, '') NOT IN ('admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to approve stock counts';
  END IF;

  IF p_update_date IS NULL THEN
    RAISE EXCEPTION 'Stock date is required';
  END IF;

  v_session_label := NULLIF(btrim(p_session_label), '');
  IF v_session_label IS NULL THEN
    RAISE EXCEPTION 'Stock count session is required';
  END IF;

  SELECT session.id INTO v_session_id
  FROM public.stock_count_sessions session
  WHERE session.update_date = p_update_date
    AND session.label = v_session_label;

  IF v_session_id IS NULL THEN
    RAISE EXCEPTION 'Stock count session was not found';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('stock_updates:' || p_update_date::TEXT || ':' || v_session_id::TEXT));

  SELECT count(*) INTO v_draft_count
  FROM public.stock_updates
  WHERE update_date = p_update_date
    AND session_id = v_session_id
    AND status = 'draft';

  IF v_draft_count = 0 THEN
    RAISE EXCEPTION 'There are no draft stock counts to approve';
  END IF;

  PERFORM product.id
  FROM public.products product
  JOIN public.stock_updates stock_update ON stock_update.product_id = product.id
  WHERE stock_update.update_date = p_update_date
    AND stock_update.session_id = v_session_id
    AND stock_update.status = 'draft'
  ORDER BY product.id
  FOR UPDATE OF product, stock_update;

  UPDATE public.products product
  SET current_stock = stock_update.actual_stock,
      updated_at = now()
  FROM public.stock_updates stock_update
  WHERE stock_update.product_id = product.id
    AND stock_update.update_date = p_update_date
    AND stock_update.session_id = v_session_id
    AND stock_update.status = 'draft';

  UPDATE public.stock_updates
  SET status = 'approved',
      approved_by = auth.uid(),
      approved_at = now(),
      updated_by = auth.uid(),
      updated_at = now()
  WHERE update_date = p_update_date
    AND session_id = v_session_id
    AND status = 'draft';

  UPDATE public.stock_count_sessions
  SET status = 'approved',
      approved_by = auth.uid(),
      approved_at = now(),
      updated_by = auth.uid(),
      updated_at = now()
  WHERE id = v_session_id;

  RETURN v_draft_count;
END;
$$;

REVOKE ALL ON FUNCTION public.save_stock_update_draft(DATE, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_stock_update_draft(DATE, TEXT, JSONB) TO authenticated;
REVOKE ALL ON FUNCTION public.approve_stock_updates(DATE, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.approve_stock_updates(DATE, TEXT) TO authenticated;

COMMENT ON TABLE public.stock_count_sessions IS
  'Named physical stock count sessions for a business date, for example Morning and Evening.';
COMMENT ON FUNCTION public.save_stock_update_draft(DATE, TEXT, JSONB) IS
  'Saves editable physical counts for one named session without changing products.current_stock.';
COMMENT ON FUNCTION public.approve_stock_updates(DATE, TEXT) IS
  'Applies saved physical counts for one named session. Products without a draft count stay unchanged.';
