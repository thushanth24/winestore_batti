-- Run this statement in the WineStore Supabase SQL Editor to repair checkout.
DO $repair$
DECLARE
  checkout regprocedure := 'public.pos_complete_operation_internal(uuid,text,jsonb,jsonb,jsonb,jsonb,numeric,numeric,uuid,uuid,uuid,timestamptz)'::regprocedure;
  definition text := pg_get_functiondef(checkout);
  old_call constant text := 'public.pos_checkout_bottle_charge(p, i, p_created_at, v_opened_at)';
  new_call constant text := 'public.pos_checkout_bottle_charge(p, i, p_created_at, (SELECT drawer.opened_at FROM public.cashier_sessions drawer WHERE drawer.id = p_cashier_session_id))';
BEGIN
  IF cardinality(string_to_array(definition, old_call)) = 2
    AND strpos(definition, new_call) = 0 THEN
    EXECUTE replace(definition, old_call, new_call);
  ELSIF strpos(definition, old_call) > 0
    OR cardinality(string_to_array(definition, new_call)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected POS bottle-charge validation. Checkout was left unchanged.';
  END IF;
END;
$repair$;
