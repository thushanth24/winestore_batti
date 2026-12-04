-- Sale approval workflow: staff check out a sale at the POS, which lands as a
-- 'pending' transaction. A manager reviews the queue and confirms it, which is
-- the point at which it becomes a real row in public.sales (and therefore shows
-- up in existing reports/dashboards, which are unchanged).

CREATE TABLE public.sale_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cashier_id UUID REFERENCES public.profiles(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed')),
  total DECIMAL(10,2) NOT NULL DEFAULT 0,
  sale_date DATE NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  confirmed_by UUID REFERENCES public.profiles(id),
  confirmed_at TIMESTAMP WITH TIME ZONE
);

CREATE TABLE public.sale_transaction_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES public.sale_transactions(id) ON DELETE CASCADE,
  product_id UUID REFERENCES public.products(id),
  quantity INTEGER NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL
);

ALTER TABLE public.sale_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_transaction_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Cashiers and managers can view sale transactions"
  ON public.sale_transactions
  FOR SELECT
  TO authenticated
  USING (
    cashier_id = auth.uid()
    OR public.get_user_role(auth.uid()) IN ('manager', 'admin', 'super_admin')
  );

CREATE POLICY "Cashiers and managers can view sale transaction items"
  ON public.sale_transaction_items
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sale_transactions st
      WHERE st.id = transaction_id
        AND (st.cashier_id = auth.uid() OR public.get_user_role(auth.uid()) IN ('manager', 'admin', 'super_admin'))
    )
  );

-- Creates a pending sale transaction from a POS cart. Callable by staff/admin/super_admin.
CREATE OR REPLACE FUNCTION public.pos_create_sale(p_items JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_transaction_id UUID;
  v_total DECIMAL(10,2);
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('staff', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to create sales';
  END IF;

  SELECT COALESCE(SUM((item->>'quantity')::integer * (item->>'unit_price')::decimal), 0)
  INTO v_total
  FROM jsonb_array_elements(p_items) AS item;

  INSERT INTO public.sale_transactions (cashier_id, status, total, sale_date)
  VALUES (auth.uid(), 'pending', v_total, CURRENT_DATE)
  RETURNING id INTO v_transaction_id;

  INSERT INTO public.sale_transaction_items (transaction_id, product_id, quantity, unit_price)
  SELECT
    v_transaction_id,
    (item->>'product_id')::uuid,
    (item->>'quantity')::integer,
    (item->>'unit_price')::decimal
  FROM jsonb_array_elements(p_items) AS item;

  RETURN v_transaction_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.pos_create_sale(JSONB) TO authenticated;

-- Confirms a pending sale transaction, writing it into public.sales. Callable by
-- manager/admin/super_admin.
CREATE OR REPLACE FUNCTION public.manager_confirm_sale(p_transaction_id UUID)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale_date DATE;
  v_status TEXT;
BEGIN
  IF public.get_user_role(auth.uid()) NOT IN ('manager', 'admin', 'super_admin') THEN
    RAISE EXCEPTION 'Not authorized to confirm sales';
  END IF;

  SELECT sale_date, status INTO v_sale_date, v_status
  FROM public.sale_transactions
  WHERE id = p_transaction_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sale transaction not found';
  END IF;

  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'Sale transaction is not pending';
  END IF;

  INSERT INTO public.sales (product_id, quantity, revenue, sale_date)
  SELECT product_id, quantity, quantity * unit_price, v_sale_date
  FROM public.sale_transaction_items
  WHERE transaction_id = p_transaction_id;

  UPDATE public.sale_transactions
  SET status = 'completed', confirmed_by = auth.uid(), confirmed_at = now()
  WHERE id = p_transaction_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.manager_confirm_sale(UUID) TO authenticated;
