-- Stage 1: close broad legacy write paths without changing the POS approval flow.

-- This permissive policy ORs with the super-admin policy and allows a user to
-- update somebody else's profile. Account management remains super-admin only
-- until the actor/target role workflow is introduced separately.
DROP POLICY IF EXISTS "Users cannot update their own role" ON public.profiles;

-- The old restoration UI uses a SECURITY DEFINER function. Direct client writes
-- to the reporting table must not bypass that workflow.
DROP POLICY IF EXISTS "Enable update for authenticated users" ON public.sales;
DROP POLICY IF EXISTS "Enable delete for authenticated users" ON public.sales;
DROP POLICY IF EXISTS "Enable update for users based on user_id" ON public.sales;
DROP POLICY IF EXISTS "Enable delete for users based on user_id" ON public.sales;
DROP POLICY IF EXISTS "Enable insert for admins and staff" ON public.sales_restorations;

-- Keep the administrative Sales Entry screen working, but do not let a cashier
-- manufacture reporting rows through either the table or its legacy RPC.
DROP POLICY IF EXISTS "Allow authenticated users to call insert_sales_records" ON public.sales;
CREATE POLICY "Admins can insert legacy sales" ON public.sales
  FOR INSERT TO authenticated
  WITH CHECK (public.get_user_role(auth.uid()) IN ('admin', 'super_admin'));

CREATE OR REPLACE FUNCTION public.insert_sales_records(p_sales_data JSONB)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('admin', 'super_admin')
     OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Administrator access required';
  END IF;
  IF p_sales_data IS NULL OR jsonb_typeof(p_sales_data) <> 'array' THEN
    RAISE EXCEPTION 'Sales data must be an array';
  END IF;

  INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
  SELECT (item->>'product_id')::uuid,
         (item->>'quantity')::integer,
         (item->>'revenue')::decimal(10,2),
         (item->>'sale_date')::date
  FROM jsonb_array_elements(p_sales_data) AS item;
END;
$$;
REVOKE ALL ON FUNCTION public.insert_sales_records(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.insert_sales_records(JSONB) FROM anon;
GRANT EXECUTE ON FUNCTION public.insert_sales_records(JSONB) TO authenticated;

-- Preserve the legacy restoration implementation behind a checked entry point.
-- Its financial semantics will be replaced by append-only corrections in stage 7.
ALTER FUNCTION public.handle_sales_restoration(UUID, UUID, INTEGER, UUID)
  RENAME TO handle_sales_restoration_legacy_internal;
REVOKE ALL ON FUNCTION public.handle_sales_restoration_legacy_internal(UUID, UUID, INTEGER, UUID)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.handle_sales_restoration(
  p_sale_id UUID, p_product_id UUID, p_quantity INTEGER, p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL
     OR public.get_user_role(auth.uid()) NOT IN ('admin', 'super_admin') THEN
    RAISE EXCEPTION 'Administrator access required';
  END IF;
  IF p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Restoration actor must be the signed-in user';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0
     OR NOT EXISTS (
       SELECT 1 FROM public.sales
       WHERE id = p_sale_id AND product_id = p_product_id
     ) THEN
    RAISE EXCEPTION 'Invalid sale, product or quantity';
  END IF;

  RETURN public.handle_sales_restoration_legacy_internal(
    p_sale_id, p_product_id, p_quantity, p_user_id
  );
END;
$$;
REVOKE ALL ON FUNCTION public.handle_sales_restoration(UUID, UUID, INTEGER, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.handle_sales_restoration(UUID, UUID, INTEGER, UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.handle_sales_restoration(UUID, UUID, INTEGER, UUID) TO authenticated;
