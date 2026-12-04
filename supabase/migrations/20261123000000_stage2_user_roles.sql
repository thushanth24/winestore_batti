-- Stage 2: account management is available only through checked RPCs.
DROP POLICY IF EXISTS "Super admins can update profiles" ON public.profiles;

CREATE TABLE public.user_account_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES public.profiles(id),
  target_id uuid NOT NULL REFERENCES public.profiles(id),
  action text NOT NULL CHECK (action IN ('created', 'updated', 'role_changed', 'activated', 'deactivated')),
  old_role public.user_role,
  new_role public.user_role,
  old_active boolean,
  new_active boolean,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.user_account_audit ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Administrators read account audit" ON public.user_account_audit
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid()
      AND p.is_active AND p.role IN ('admin', 'super_admin'))
  );
REVOKE ALL ON public.user_account_audit FROM anon, authenticated;
GRANT SELECT ON public.user_account_audit TO authenticated;

DROP POLICY IF EXISTS "Admins can view role audit logs" ON public.role_change_audit;
CREATE POLICY "Active administrators read role audit" ON public.role_change_audit
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid()
      AND p.is_active AND p.role IN ('admin', 'super_admin'))
  );

-- New Auth signups start inactive. Existing accounts are untouched.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, role, is_active)
  VALUES (NEW.id, NEW.email, COALESCE(NULLIF(NEW.raw_user_meta_data->>'full_name', ''), NEW.email), 'staff', false);
  RETURN NEW;
END;
$$;

-- Product catalogue edits are operational management. Cashiers retain the
-- existing direct current_stock update used by legacy POS checkout.
CREATE OR REPLACE FUNCTION public.can_manage_inventory() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid()
    AND is_active AND role IN ('manager', 'admin', 'super_admin'));
$$;
REVOKE ALL ON FUNCTION public.can_manage_inventory() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_manage_inventory() TO authenticated;

DROP POLICY IF EXISTS "Staff and above can insert products" ON public.products;
CREATE POLICY "Managers insert products" ON public.products
  FOR INSERT TO authenticated WITH CHECK (public.can_manage_inventory());
DROP POLICY IF EXISTS "Staff and above can update products" ON public.products;
CREATE POLICY "Operational product updates" ON public.products
  FOR UPDATE TO authenticated
  USING (public.can_manage_inventory() OR public.get_user_role(auth.uid()) = 'staff')
  WITH CHECK (public.can_manage_inventory() OR public.get_user_role(auth.uid()) = 'staff');

CREATE OR REPLACE FUNCTION public.limit_cashier_product_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF public.get_user_role(auth.uid()) = 'staff' AND
    (NEW.current_stock > OLD.current_stock OR
     (to_jsonb(NEW) - ARRAY['current_stock', 'updated_at']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['current_stock', 'updated_at'])) THEN
    RAISE EXCEPTION 'Cashiers cannot edit product catalogue fields' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER limit_cashier_product_update
  BEFORE UPDATE ON public.products FOR EACH ROW
  EXECUTE FUNCTION public.limit_cashier_product_update();

DROP POLICY IF EXISTS "Staff and above can insert categories" ON public.categories;
CREATE POLICY "Managers insert categories" ON public.categories
  FOR INSERT TO authenticated WITH CHECK (public.can_manage_inventory());
DROP POLICY IF EXISTS "Staff and above can update categories" ON public.categories;
CREATE POLICY "Managers update categories" ON public.categories
  FOR UPDATE TO authenticated USING (public.can_manage_inventory())
  WITH CHECK (public.can_manage_inventory());

-- Keep the existing four-digit PIN implementation for this stage while
-- allowing active Admins to administer Cashier PINs.
DO $$
DECLARE v_sig text; v_def text; v_old text; v_new text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.admin_set_staff_pin(uuid,text)',
    'public.admin_clear_staff_pin(uuid)'
  ] LOOP
    v_def := pg_get_functiondef(v_sig::regprocedure);
    v_old := 'public.get_user_role(auth.uid()) <> ''super_admin''';
    IF position(v_old IN v_def) = 0 THEN
      RAISE EXCEPTION 'Unexpected PIN function definition: %', v_sig;
    END IF;
    v_new := replace(v_def, v_old,
      'NOT EXISTS (SELECT 1 FROM public.profiles actor, public.profiles target'
      || ' WHERE actor.id = auth.uid() AND actor.is_active'
      || ' AND actor.role IN (''admin'', ''super_admin'')'
      || ' AND target.id = p_user_id AND target.role = ''staff'')');
    EXECUTE v_new;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.manage_user_account(
  p_target_id uuid, p_action text, p_full_name text DEFAULT NULL,
  p_role public.user_role DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_target public.profiles%ROWTYPE;
  v_new_role public.user_role;
  v_new_name text;
BEGIN
  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND OR NOT v_actor.is_active OR v_actor.role NOT IN ('admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to manage users' USING ERRCODE = '42501';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('create', 'update', 'activate', 'deactivate') THEN
    RAISE EXCEPTION 'Invalid account action';
  END IF;
  SELECT * INTO v_target FROM public.profiles WHERE id = p_target_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'User not found'; END IF;
  IF v_actor.role = 'admin' AND v_target.role NOT IN ('manager', 'staff') THEN
    RAISE EXCEPTION 'Admins can only manage Managers and Cashiers' USING ERRCODE = '42501';
  END IF;
  IF v_target.id = v_actor.id AND
     (p_action = 'deactivate' OR (p_action = 'update' AND p_role IS DISTINCT FROM v_target.role)) THEN
    RAISE EXCEPTION 'Cannot remove your own administrative access' USING ERRCODE = '42501';
  END IF;

  v_new_role := COALESCE(p_role, v_target.role);
  v_new_name := COALESCE(NULLIF(btrim(p_full_name), ''), v_target.full_name);
  IF v_actor.role = 'admin' AND v_new_role NOT IN ('manager', 'staff') THEN
    RAISE EXCEPTION 'Admins cannot assign Admin or Super Admin' USING ERRCODE = '42501';
  END IF;
  IF p_action = 'create' AND v_new_role = 'super_admin' THEN
    RAISE EXCEPTION 'New Super Admin accounts require separate bootstrap' USING ERRCODE = '42501';
  END IF;

  IF p_action = 'create' THEN
    IF v_target.is_active OR v_target.role <> 'staff'
       OR v_target.created_at < now() - interval '10 minutes'
       OR EXISTS (SELECT 1 FROM public.user_account_audit a WHERE a.target_id = p_target_id) THEN
      RAISE EXCEPTION 'User cannot be finalized as a new account' USING ERRCODE = '42501';
    END IF;
    IF p_full_name IS NULL OR btrim(p_full_name) = '' OR p_role IS NULL THEN
      RAISE EXCEPTION 'Name and role are required';
    END IF;
  ELSIF p_action = 'update' THEN
    IF p_full_name IS NULL OR btrim(p_full_name) = '' OR p_role IS NULL THEN
      RAISE EXCEPTION 'Name and role are required';
    END IF;
  END IF;

  UPDATE public.profiles SET
    full_name = CASE WHEN p_action IN ('create', 'update') THEN v_new_name ELSE full_name END,
    role = CASE WHEN p_action IN ('create', 'update') THEN v_new_role ELSE role END,
    is_active = CASE WHEN p_action IN ('create', 'activate') THEN true
                     WHEN p_action = 'deactivate' THEN false ELSE is_active END
  WHERE id = p_target_id;

  INSERT INTO public.user_account_audit
    (actor_id, target_id, action, old_role, new_role, old_active, new_active)
  VALUES (v_actor.id, p_target_id,
    CASE WHEN p_action = 'update' AND v_target.role <> v_new_role THEN 'role_changed'
         WHEN p_action = 'create' THEN 'created'
         WHEN p_action = 'activate' THEN 'activated'
         WHEN p_action = 'deactivate' THEN 'deactivated' ELSE 'updated' END,
    v_target.role, CASE WHEN p_action IN ('create', 'update') THEN v_new_role ELSE v_target.role END,
    v_target.is_active,
    CASE WHEN p_action IN ('create', 'activate') THEN true
         WHEN p_action = 'deactivate' THEN false ELSE v_target.is_active END);
END;
$$;
REVOKE ALL ON FUNCTION public.manage_user_account(uuid, text, text, public.user_role) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manage_user_account(uuid, text, text, public.user_role) TO authenticated;

DROP POLICY IF EXISTS "Admins can insert draft stock updates" ON public.stock_updates;
DROP POLICY IF EXISTS "Admins can update draft stock updates" ON public.stock_updates;
CREATE POLICY "Managers insert draft stock updates" ON public.stock_updates
  FOR INSERT TO authenticated WITH CHECK (public.can_manage_inventory() AND status = 'draft');
CREATE POLICY "Managers update draft stock updates" ON public.stock_updates
  FOR UPDATE TO authenticated USING (public.can_manage_inventory() AND status = 'draft')
  WITH CHECK (public.can_manage_inventory() AND status = 'draft');

DROP POLICY IF EXISTS "Admins can view stock count sessions" ON public.stock_count_sessions;
DROP POLICY IF EXISTS "Admins can insert stock count sessions" ON public.stock_count_sessions;
DROP POLICY IF EXISTS "Admins can update draft stock count sessions" ON public.stock_count_sessions;
CREATE POLICY "Managers view stock count sessions" ON public.stock_count_sessions
  FOR SELECT TO authenticated USING (public.can_manage_inventory());
CREATE POLICY "Managers insert stock count sessions" ON public.stock_count_sessions
  FOR INSERT TO authenticated WITH CHECK (public.can_manage_inventory() AND status = 'draft');
CREATE POLICY "Managers update draft stock count sessions" ON public.stock_count_sessions
  FOR UPDATE TO authenticated USING (public.can_manage_inventory() AND status = 'draft')
  WITH CHECK (public.can_manage_inventory() AND status = 'draft');

-- Keep the current stock-count implementations and their approval semantics;
-- replace only their actor gate after checking the expected deployed definition.
DO $$
DECLARE v_sig text; v_def text; v_new text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.save_stock_update_draft(date,text,jsonb)',
    'public.approve_stock_updates(date,text)'
  ] LOOP
    v_def := pg_get_functiondef(v_sig::regprocedure);
    IF position('COALESCE(public.get_user_role(auth.uid())::TEXT, '''') NOT IN (''admin'', ''super_admin'')' IN v_def) = 0 THEN
      RAISE EXCEPTION 'Unexpected stock count function definition: %', v_sig;
    END IF;
    v_new := replace(v_def,
      'COALESCE(public.get_user_role(auth.uid())::TEXT, '''') NOT IN (''admin'', ''super_admin'')',
      'NOT public.can_manage_inventory()');
    EXECUTE v_new;
  END LOOP;
END;
$$;
