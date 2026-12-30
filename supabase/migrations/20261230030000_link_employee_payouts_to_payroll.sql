BEGIN;

ALTER TABLE public.employee_payroll_ledger
  ADD COLUMN IF NOT EXISTS cash_movement_id uuid UNIQUE REFERENCES public.cash_movements(id);

CREATE OR REPLACE FUNCTION public.get_cash_payout_employees()
RETURNS TABLE (id uuid, full_name text, role text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE profiles.id = auth.uid()
    AND is_active AND profiles.role IN ('staff', 'admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Active POS account required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT p.id, coalesce(nullif(btrim(p.full_name), ''), p.role::text), p.role::text
    FROM public.profiles p WHERE p.is_active AND p.role IN ('staff', 'manager')
    ORDER BY p.role, p.full_name, p.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_employee_cash_payout(
  p_id uuid, p_employee uuid, p_session_id uuid, p_terminal_id uuid,
  p_amount numeric, p_note text DEFAULT ''
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  existing public.employee_payroll_ledger%ROWTYPE;
  movement public.cash_movements%ROWTYPE;
  employee_name text;
  movement_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid()
    AND is_active AND role IN ('staff', 'admin', 'super_admin')) THEN
    RAISE EXCEPTION 'Active POS account required' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_employee IS NULL OR p_session_id IS NULL OR p_terminal_id IS NULL
    OR p_amount IS NULL OR NOT (p_amount BETWEEN 0.01 AND 9999999999.99)
    OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'Enter a valid employee and positive amount with up to two decimal places';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('employee-payout:' || p_id::text, 0));
  SELECT * INTO existing FROM public.employee_payroll_ledger WHERE id = p_id;
  IF FOUND THEN
    SELECT * INTO movement FROM public.cash_movements WHERE id = existing.cash_movement_id;
    IF existing.employee_id = p_employee AND existing.kind = 'salary_payment'
      AND existing.amount = p_amount AND existing.note = coalesce(btrim(p_note), '')
      AND existing.recorded_by = auth.uid() AND movement.cashier_id = auth.uid()
      AND movement.session_id = p_session_id AND movement.terminal_id = p_terminal_id
      AND movement.movement_type = 'cash_out' AND movement.amount = p_amount THEN
      RETURN existing.cash_movement_id;
    END IF;
    RAISE EXCEPTION 'This payout ID has already been used';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('employee-payroll:' || p_employee::text, 0));
  SELECT coalesce(nullif(btrim(full_name), ''), role::text) INTO employee_name
    FROM public.profiles WHERE id = p_employee AND is_active AND role IN ('staff', 'manager') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Select an active staff member or manager'; END IF;

  -- The existing drawer operation enforces session ownership and terminal status.
  movement_id := public.record_cash_movement(p_session_id, p_terminal_id, 'cash_out', p_amount,
    'Salary payout - ' || employee_name || CASE WHEN nullif(btrim(p_note), '') IS NULL THEN '' ELSE ': ' || btrim(p_note) END);

  -- Both records commit together. Salary already paid is carried forward even before payroll is posted.
  INSERT INTO public.employee_payroll_ledger
    (id, employee_id, entry_date, kind, amount, note, recorded_by, cash_movement_id)
  VALUES (p_id, p_employee, (now() AT TIME ZONE 'Asia/Colombo')::date, 'salary_payment',
    p_amount, coalesce(btrim(p_note), ''), auth.uid(), movement_id);
  RETURN movement_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_cash_payout_employees(),
  public.record_employee_cash_payout(uuid,uuid,uuid,uuid,numeric,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_cash_payout_employees(),
  public.record_employee_cash_payout(uuid,uuid,uuid,uuid,numeric,text) TO authenticated;

COMMIT;
