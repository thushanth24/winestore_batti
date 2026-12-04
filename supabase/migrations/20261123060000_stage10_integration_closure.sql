-- Stage 10 integration closure. Existing pending transactions are intentionally
-- preserved for the legacy Manager queue; only new pos_complete_operation calls
-- bypass approval.

CREATE OR REPLACE FUNCTION public.pos_monitor_heartbeat_v2(
  p_device_id uuid,p_current_path text DEFAULT NULL,p_app_version text DEFAULT NULL,
  p_is_online boolean DEFAULT true,p_queue_count integer DEFAULT 0,
  p_last_sync_at timestamptz DEFAULT NULL,p_last_error_code text DEFAULT NULL,
  p_last_error_message text DEFAULT NULL,p_user_agent text DEFAULT NULL,p_platform text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_profile public.profiles%ROWTYPE;
BEGIN
  SELECT * INTO v_profile FROM public.profiles WHERE id=auth.uid() AND is_active;
  IF NOT FOUND OR p_device_id IS NULL THEN RAISE EXCEPTION 'Active account and terminal required' USING ERRCODE='42501'; END IF;
  PERFORM public.register_pos_terminal(p_device_id,p_user_agent);
  INSERT INTO public.pos_device_health(device_id,user_id,terminal_name,role,current_path,app_version,is_online,
    queue_count,last_seen,last_sync_at,last_error_at,last_error_code,last_error_message,user_agent,platform,updated_at)
  VALUES(p_device_id,auth.uid(),left(v_profile.full_name,120),v_profile.role::text,left(p_current_path,300),
    left(p_app_version,40),coalesce(p_is_online,true),greatest(coalesce(p_queue_count,0),0),now(),p_last_sync_at,
    CASE WHEN p_last_error_message IS NOT NULL THEN now() END,left(p_last_error_code,80),left(p_last_error_message,1000),
    left(p_user_agent,500),left(p_platform,120),now())
  ON CONFLICT(device_id) DO UPDATE SET user_id=excluded.user_id,terminal_name=excluded.terminal_name,
    role=excluded.role,current_path=excluded.current_path,app_version=excluded.app_version,
    is_online=excluded.is_online,queue_count=excluded.queue_count,last_seen=now(),
    last_sync_at=coalesce(excluded.last_sync_at,pos_device_health.last_sync_at),
    last_error_at=coalesce(excluded.last_error_at,pos_device_health.last_error_at),
    last_error_code=coalesce(excluded.last_error_code,pos_device_health.last_error_code),
    last_error_message=coalesce(excluded.last_error_message,pos_device_health.last_error_message),
    user_agent=excluded.user_agent,platform=excluded.platform,updated_at=now();
END;
$$;
REVOKE ALL ON FUNCTION public.pos_monitor_heartbeat_v2(uuid,text,text,boolean,integer,timestamptz,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_monitor_heartbeat_v2(uuid,text,text,boolean,integer,timestamptz,text,text,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.pos_monitor_heartbeat(
  p_device_id uuid,p_current_path text DEFAULT NULL,p_app_version text DEFAULT NULL,
  p_is_online boolean DEFAULT true,p_queue_count integer DEFAULT 0,
  p_last_sync_at timestamptz DEFAULT NULL,p_last_error_code text DEFAULT NULL,
  p_last_error_message text DEFAULT NULL,p_user_agent text DEFAULT NULL,p_platform text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM public.pos_monitor_heartbeat_v2(p_device_id,p_current_path,p_app_version,p_is_online,p_queue_count,
    p_last_sync_at,p_last_error_code,p_last_error_message,p_user_agent,p_platform);
END;
$$;

CREATE OR REPLACE FUNCTION public.cashier_record_credit_payment(
  p_session_id uuid,p_terminal_id uuid,p_customer_id uuid,p_payments jsonb,p_note text DEFAULT NULL
) RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_customer public.credit_customers%ROWTYPE; v_total numeric; v_running numeric; v_payment record;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.cashier_sessions s JOIN public.profiles p ON p.id=s.cashier_id
    WHERE s.id=p_session_id AND s.cashier_id=auth.uid() AND s.terminal_id=p_terminal_id AND s.status='active' AND p.is_active) THEN
    RAISE EXCEPTION 'Active Cashier session required' USING ERRCODE='42501';
  END IF;
  IF jsonb_typeof(p_payments)<>'array' OR jsonb_array_length(p_payments)=0 OR EXISTS(
    SELECT 1 FROM jsonb_array_elements(p_payments) x WHERE x->>'method' NOT IN ('cash','seylan','dfcc') OR (x->>'amount')::numeric<=0
  ) THEN RAISE EXCEPTION 'Valid payment breakdown required'; END IF;
  SELECT coalesce(sum((x->>'amount')::numeric),0) INTO v_total FROM jsonb_array_elements(p_payments) x;
  SELECT * INTO v_customer FROM public.credit_customers WHERE id=p_customer_id AND is_active FOR UPDATE;
  IF NOT FOUND OR v_total>v_customer.outstanding_balance THEN RAISE EXCEPTION 'Payment exceeds active customer balance'; END IF;
  v_running:=v_customer.outstanding_balance;
  FOR v_payment IN SELECT x->>'method' method,(x->>'amount')::numeric amount FROM jsonb_array_elements(p_payments) x LOOP
    v_running:=v_running-v_payment.amount;
    INSERT INTO public.credit_ledger_entries(customer_id,entry_type,amount,balance_after,payment_method,note,recorded_by)
    VALUES(p_customer_id,'payment',v_payment.amount,v_running,v_payment.method,nullif(btrim(p_note),''),auth.uid());
  END LOOP;
  UPDATE public.credit_customers SET outstanding_balance=v_running,updated_at=now() WHERE id=p_customer_id;
  INSERT INTO public.operational_audit(event_type,actor_id,subject_type,subject_id,terminal_id,cashier_session_id,details)
  VALUES('credit_collection',auth.uid(),'credit_customer',p_customer_id::text,p_terminal_id,p_session_id,
    jsonb_build_object('amount',v_total,'payments',p_payments));
  RETURN v_running;
END;
$$;
REVOKE ALL ON FUNCTION public.cashier_record_credit_payment(uuid,uuid,uuid,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cashier_record_credit_payment(uuid,uuid,uuid,jsonb,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.pos_sync_damage_operation_v2(
  p_client_operation_id uuid,p_created_at timestamptz,p_items jsonb,
  p_terminal_id uuid,p_cashier_session_id uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.cashier_sessions s JOIN public.profiles p ON p.id=s.cashier_id
    WHERE s.id=p_cashier_session_id AND s.cashier_id=auth.uid() AND s.terminal_id=p_terminal_id
      AND s.status='active' AND p.is_active) THEN RAISE EXCEPTION 'Active Cashier session required' USING ERRCODE='42501'; END IF;
  v_id:=public.pos_sync_damage_operation(p_client_operation_id,p_created_at,p_items);
  UPDATE public.sale_transactions SET terminal_id=p_terminal_id,cashier_session_id=p_cashier_session_id WHERE id=v_id;
  INSERT INTO public.operational_audit(event_type,actor_id,subject_type,subject_id,terminal_id,cashier_session_id,details)
  VALUES('damage_session_linked',auth.uid(),'sale_transaction',v_id::text,p_terminal_id,p_cashier_session_id,'{}');
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.pos_sync_damage_operation_v2(uuid,timestamptz,jsonb,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_sync_damage_operation_v2(uuid,timestamptz,jsonb,uuid,uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.pos_sync_damage_operation(uuid,timestamptz,jsonb) FROM authenticated;

CREATE OR REPLACE FUNCTION public.forward_authentication_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  INSERT INTO public.operational_audit(event_type,actor_id,subject_type,subject_id,terminal_id,details,occurred_at)
  VALUES(NEW.event_type,NEW.user_id,'authentication',NEW.id::text,NEW.terminal_id,
    jsonb_build_object('reason',NEW.reason,'client_key',NEW.client_key),NEW.occurred_at); RETURN NEW;
END;
$$;
CREATE TRIGGER forward_authentication_audit AFTER INSERT ON public.authentication_audit
  FOR EACH ROW EXECUTE FUNCTION public.forward_authentication_audit();

CREATE OR REPLACE FUNCTION public.audit_profile_security_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF OLD.role IS DISTINCT FROM NEW.role OR OLD.is_active IS DISTINCT FROM NEW.is_active THEN
    INSERT INTO public.operational_audit(event_type,actor_id,subject_type,subject_id,details)
    VALUES(CASE WHEN OLD.role IS DISTINCT FROM NEW.role THEN 'user_role_changed'
      WHEN NEW.is_active THEN 'user_activated' ELSE 'user_deactivated' END,
      auth.uid(),'profile',NEW.id::text,jsonb_build_object('old_role',OLD.role,'new_role',NEW.role,
        'old_active',OLD.is_active,'new_active',NEW.is_active));
  END IF; RETURN NEW;
END;
$$;
CREATE TRIGGER audit_profile_security_change AFTER UPDATE OF role,is_active ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.audit_profile_security_change();

CREATE OR REPLACE FUNCTION public.forward_user_account_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  INSERT INTO public.operational_audit(event_type,actor_id,subject_type,subject_id,details,occurred_at)
  VALUES('user_account_'||NEW.action,NEW.actor_id,'profile',NEW.target_id::text,
    jsonb_build_object('old_role',NEW.old_role,'new_role',NEW.new_role,
      'old_active',NEW.old_active,'new_active',NEW.new_active),NEW.occurred_at); RETURN NEW;
END;
$$;
CREATE TRIGGER forward_user_account_audit AFTER INSERT ON public.user_account_audit
  FOR EACH ROW EXECUTE FUNCTION public.forward_user_account_audit();

CREATE OR REPLACE FUNCTION public.audit_pin_administration() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  INSERT INTO public.operational_audit(event_type,actor_id,subject_type,subject_id,details)
  VALUES(CASE WHEN TG_OP='DELETE' THEN 'cashier_pin_disabled' WHEN TG_OP='INSERT' THEN 'cashier_pin_created'
    ELSE 'cashier_pin_reset' END,CASE WHEN TG_OP='DELETE' THEN auth.uid() ELSE NEW.changed_by END,
    'profile',CASE WHEN TG_OP='DELETE' THEN OLD.user_id::text ELSE NEW.user_id::text END,'{}');
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER audit_pin_administration AFTER INSERT OR UPDATE OR DELETE ON public.cashier_pin_credentials
  FOR EACH ROW EXECUTE FUNCTION public.audit_pin_administration();

CREATE OR REPLACE FUNCTION public.audit_transaction_correction() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  INSERT INTO public.operational_audit(event_type,actor_id,subject_type,subject_id,details)
  VALUES('completed_transaction_correction',NEW.performed_by,'sale_transaction',NEW.original_transaction_id::text,
    jsonb_build_object('correction_id',NEW.id,'reversal_id',NEW.reversal_transaction_id,
      'replacement_id',NEW.replacement_transaction_id,'type',NEW.correction_type,'reason',NEW.reason)); RETURN NEW;
END;
$$;
CREATE TRIGGER audit_transaction_correction AFTER INSERT ON public.transaction_corrections
  FOR EACH ROW EXECUTE FUNCTION public.audit_transaction_correction();

-- Correct a malformed kind/payload combination before it can reach reporting.
CREATE OR REPLACE FUNCTION public.validate_sale_transaction_shape() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind='sale' AND NEW.return_total<>0 OR NEW.kind='return' AND NEW.gross_total<>0 THEN
    RAISE EXCEPTION 'Transaction kind does not match its product movements';
  END IF; RETURN NEW;
END;
$$;
CREATE TRIGGER validate_sale_transaction_shape BEFORE INSERT ON public.sale_transactions
  FOR EACH ROW EXECUTE FUNCTION public.validate_sale_transaction_shape();

