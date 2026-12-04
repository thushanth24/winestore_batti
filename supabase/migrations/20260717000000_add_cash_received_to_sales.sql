-- Staff now enter the cash received at the POS so the manager can see the amount
-- taken and the change owed when confirming a pending sale. Store it on the
-- transaction and thread it through pos_create_sale.

ALTER TABLE public.sale_transactions
  ADD COLUMN cash_received DECIMAL(10,2);

-- Recreate pos_create_sale with an added p_cash_received argument. Keeping the
-- original single-argument signature would leave two overloads and make the RPC
-- call ambiguous, so drop it first.
DROP FUNCTION IF EXISTS public.pos_create_sale(JSONB);

CREATE OR REPLACE FUNCTION public.pos_create_sale(p_items JSONB, p_cash_received DECIMAL DEFAULT NULL)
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

  INSERT INTO public.sale_transactions (cashier_id, status, total, sale_date, cash_received)
  VALUES (auth.uid(), 'pending', v_total, CURRENT_DATE, p_cash_received)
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

GRANT EXECUTE ON FUNCTION public.pos_create_sale(JSONB, DECIMAL) TO authenticated;
