CREATE TABLE public.employee_salary_rates (
  employee_id uuid PRIMARY KEY REFERENCES public.profiles(id),
  monthly_salary numeric(14,2) NOT NULL CHECK (monthly_salary >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES public.profiles(id)
);

CREATE TABLE public.employee_payroll_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.profiles(id),
  payroll_month date NOT NULL CHECK (EXTRACT(DAY FROM payroll_month) = 1),
  gross_salary numeric(14,2) NOT NULL CHECK (gross_salary >= 0),
  other_deductions numeric(14,2) NOT NULL CHECK (other_deductions >= 0),
  advance_deduction numeric(14,2) NOT NULL CHECK (advance_deduction >= 0),
  loan_deduction numeric(14,2) NOT NULL CHECK (loan_deduction >= 0),
  net_salary numeric(14,2) GENERATED ALWAYS AS
    (gross_salary - other_deductions - advance_deduction - loan_deduction) STORED,
  deduction_note text NOT NULL DEFAULT '',
  present_days integer NOT NULL,
  absent_days integer NOT NULL,
  posted_by uuid NOT NULL REFERENCES public.profiles(id),
  posted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, payroll_month),
  CHECK (gross_salary >= other_deductions + advance_deduction + loan_deduction)
);

CREATE TABLE public.employee_payroll_loans (
  id uuid PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES public.profiles(id),
  issued_on date NOT NULL,
  first_due_month date NOT NULL CHECK (EXTRACT(DAY FROM first_due_month) = 1),
  principal numeric(14,2) NOT NULL CHECK (principal > 0),
  monthly_installment numeric(14,2) NOT NULL CHECK (monthly_installment > 0 AND monthly_installment <= principal),
  is_opening_balance boolean NOT NULL DEFAULT false
);

CREATE TABLE public.employee_payroll_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.profiles(id),
  entry_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('opening_salary', 'opening_advance', 'opening_loan',
    'advance', 'loan', 'loan_repayment', 'salary_payment', 'salary_posted', 'advance_recovery', 'loan_recovery')),
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  loan_id uuid REFERENCES public.employee_payroll_loans(id),
  payroll_id uuid REFERENCES public.employee_payroll_runs(id),
  expense_id bigint REFERENCES public.other_expense_entries(id),
  income_id bigint REFERENCES public.other_income_entries(id),
  note text NOT NULL DEFAULT '',
  recorded_by uuid NOT NULL REFERENCES public.profiles(id),
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX employee_payroll_ledger_employee_date ON public.employee_payroll_ledger (employee_id, entry_date, recorded_at, id);
CREATE INDEX employee_payroll_ledger_loan ON public.employee_payroll_ledger (loan_id) WHERE loan_id IS NOT NULL;
CREATE UNIQUE INDEX employee_payroll_opening_balance ON public.employee_payroll_ledger (employee_id, kind)
  WHERE kind IN ('opening_salary', 'opening_advance');

CREATE FUNCTION public.can_manage_payroll() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager', 'admin', 'super_admin'));
$$;
REVOKE ALL ON FUNCTION public.can_manage_payroll() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_manage_payroll() TO authenticated;

ALTER TABLE public.employee_salary_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_payroll_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_payroll_loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_payroll_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.employee_salary_rates, public.employee_payroll_runs,
  public.employee_payroll_loans, public.employee_payroll_ledger FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.employee_salary_rates, public.employee_payroll_runs,
  public.employee_payroll_loans, public.employee_payroll_ledger TO authenticated;
CREATE POLICY "Management reads salary rates" ON public.employee_salary_rates FOR SELECT TO authenticated
  USING (public.can_manage_payroll());
CREATE POLICY "Management reads payroll runs" ON public.employee_payroll_runs FOR SELECT TO authenticated
  USING (public.can_manage_payroll());
CREATE POLICY "Management reads employee loans" ON public.employee_payroll_loans FOR SELECT TO authenticated
  USING (public.can_manage_payroll());
CREATE POLICY "Management reads payroll ledger" ON public.employee_payroll_ledger FOR SELECT TO authenticated
  USING (public.can_manage_payroll());

CREATE FUNCTION public.set_employee_monthly_salary(p_employee uuid, p_amount numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.can_manage_payroll() THEN RAISE EXCEPTION 'Payroll access is restricted' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_employee AND is_active AND role IN ('staff', 'manager')) THEN
    RAISE EXCEPTION 'Select an active employee';
  END IF;
  INSERT INTO public.employee_salary_rates (employee_id, monthly_salary, updated_by)
  VALUES (p_employee, p_amount, auth.uid())
  ON CONFLICT (employee_id) DO UPDATE SET monthly_salary = excluded.monthly_salary,
    updated_at = now(), updated_by = excluded.updated_by;
END;
$$;

CREATE FUNCTION public.payroll_balances(p_employee uuid, p_before date)
RETURNS TABLE (salary numeric, advance numeric, loan numeric)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT
    COALESCE(sum(CASE WHEN kind IN ('opening_salary', 'salary_posted') THEN amount WHEN kind = 'salary_payment' THEN -amount END), 0),
    COALESCE(sum(CASE WHEN kind IN ('opening_advance', 'advance') THEN amount WHEN kind = 'advance_recovery' THEN -amount END), 0),
    COALESCE(sum(CASE WHEN kind IN ('opening_loan', 'loan') THEN amount WHEN kind IN ('loan_recovery', 'loan_repayment') THEN -amount END), 0)
  FROM public.employee_payroll_ledger WHERE employee_id = p_employee AND entry_date < p_before;
$$;

CREATE FUNCTION public.payroll_loan_balances(p_employee uuid, p_before date, p_month date)
RETURNS TABLE (id uuid, principal numeric, balance numeric, due numeric,
  issued_on date, first_due_month date, monthly_installment numeric)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH amounts AS (
    SELECT l.*, COALESCE(sum(e.amount), 0) AS repaid
    FROM public.employee_payroll_loans l
    LEFT JOIN public.employee_payroll_ledger e ON e.loan_id = l.id AND e.entry_date < p_before
      AND e.kind IN ('loan_repayment', 'loan_recovery')
    WHERE l.employee_id = p_employee AND l.issued_on < p_before
    GROUP BY l.id
  )
  SELECT id, principal, principal - repaid,
    greatest(0, least(principal, monthly_installment * greatest(0,
      (extract(year FROM p_month) - extract(year FROM first_due_month)) * 12 +
      extract(month FROM p_month) - extract(month FROM first_due_month) + 1)) - repaid),
    issued_on, first_due_month, monthly_installment
  FROM amounts ORDER BY first_due_month, issued_on, id;
$$;

CREATE FUNCTION public.record_employee_payroll_entry(
  p_id uuid, p_employee uuid, p_date date, p_kind text, p_amount numeric,
  p_loan uuid DEFAULT NULL, p_first_due_month date DEFAULT NULL,
  p_installment numeric DEFAULT NULL, p_note text DEFAULT ''
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_existing public.employee_payroll_ledger%ROWTYPE;
  v_balances record;
  v_loan_balance numeric;
  v_loan_id uuid;
  v_expense bigint;
  v_income bigint;
  v_label text;
BEGIN
  IF NOT public.can_manage_payroll() THEN RAISE EXCEPTION 'Payroll access is restricted' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('employee-payroll:' || p_employee::text, 0));
  SELECT * INTO v_existing FROM public.employee_payroll_ledger WHERE id = p_id;
  IF FOUND THEN
    IF v_existing.employee_id = p_employee AND v_existing.entry_date = p_date
      AND v_existing.kind = p_kind AND v_existing.amount = p_amount
      AND v_existing.note = COALESCE(btrim(p_note), '')
      AND (p_kind NOT IN ('loan', 'opening_loan', 'loan_repayment')
        OR (p_kind = 'loan_repayment' AND v_existing.loan_id = p_loan)
        OR EXISTS (SELECT 1 FROM public.employee_payroll_loans
          WHERE id = p_id AND first_due_month = p_first_due_month AND monthly_installment = p_installment)) THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'This entry ID has already been used';
  END IF;
  IF p_id IS NULL OR p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date OR
     p_amount IS NULL OR NOT (p_amount > 0 AND p_amount < 1000000000000 AND p_amount = round(p_amount, 2)) THEN
    RAISE EXCEPTION 'Enter a valid date and positive amount with at most two decimal places';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_employee AND role IN ('staff', 'manager')) THEN
    RAISE EXCEPTION 'Select an employee';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('opening_salary', 'opening_advance', 'opening_loan', 'advance', 'loan', 'loan_repayment', 'salary_payment') THEN
    RAISE EXCEPTION 'Unknown payroll entry';
  END IF;
  IF EXISTS (SELECT 1 FROM public.employee_payroll_ledger WHERE employee_id = p_employee AND entry_date > p_date) THEN
    RAISE EXCEPTION 'Entry date cannot be earlier than the employee''s latest ledger entry';
  END IF;
  IF p_kind LIKE 'opening_%' AND EXISTS (
    SELECT 1 FROM public.employee_payroll_ledger WHERE employee_id = p_employee AND kind NOT LIKE 'opening_%'
  ) THEN
    RAISE EXCEPTION 'Opening balances must be entered before regular payroll activity';
  END IF;
  SELECT * INTO v_balances FROM public.payroll_balances(p_employee, p_date + 1);
  IF p_kind = 'salary_payment' AND p_amount > v_balances.salary THEN
    RAISE EXCEPTION 'Payment exceeds outstanding salary';
  END IF;
  IF p_kind IN ('loan', 'opening_loan') THEN
    IF p_first_due_month IS NULL OR p_installment IS NULL OR
       NOT (p_installment > 0 AND p_installment <= p_amount AND p_installment = round(p_installment, 2)) OR
       (p_kind = 'loan' AND p_first_due_month < date_trunc('month', p_date)::date) THEN
      RAISE EXCEPTION 'Enter a valid first repayment month and monthly installment';
    END IF;
    INSERT INTO public.employee_payroll_loans VALUES
      (p_id, p_employee, p_date, p_first_due_month, p_amount, p_installment, p_kind = 'opening_loan');
    v_loan_id := p_id;
  ELSIF p_kind = 'loan_repayment' THEN
    SELECT balance INTO v_loan_balance FROM public.payroll_loan_balances(
      p_employee, p_date + 1, date_trunc('month', p_date)::date) WHERE id = p_loan;
    IF v_loan_balance IS NULL OR p_amount > v_loan_balance THEN
      RAISE EXCEPTION 'Select an outstanding loan and enter an amount within its balance';
    END IF;
    v_loan_id := p_loan;
  END IF;
  v_label := CASE p_kind WHEN 'salary_payment' THEN 'Salary payment'
    WHEN 'advance' THEN 'Salary advance' WHEN 'loan' THEN 'Employee loan disbursement' END;
  IF v_label IS NOT NULL THEN
    INSERT INTO public.other_expense_entries (expense_date, label, amount, user_id)
    VALUES (p_date, v_label, p_amount, auth.uid()) RETURNING id INTO v_expense;
  ELSIF p_kind = 'loan_repayment' THEN
    INSERT INTO public.other_income_entries (income_date, label, amount, user_id)
    VALUES (p_date, 'Employee loan repayment', p_amount, auth.uid()) RETURNING id INTO v_income;
  END IF;
  INSERT INTO public.employee_payroll_ledger
    (id, employee_id, entry_date, kind, amount, loan_id, expense_id, income_id, note, recorded_by)
  VALUES (p_id, p_employee, p_date, p_kind, p_amount, v_loan_id, v_expense, v_income, COALESCE(btrim(p_note), ''), auth.uid());
END;
$$;

CREATE FUNCTION public.post_employee_payroll(
  p_employee uuid, p_month date, p_gross numeric, p_other_deductions numeric,
  p_advance_deduction numeric, p_note text DEFAULT '', p_preview boolean DEFAULT true,
  p_expected_loan_deduction numeric DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_end date;
  v_run public.employee_payroll_runs%ROWTYPE;
  v_balances record;
  v_loan record;
  v_take numeric;
  v_loan_total numeric := 0;
  v_available numeric;
  v_present integer;
  v_absent integer;
  v_allocations jsonb := '[]';
BEGIN
  IF NOT public.can_manage_payroll() THEN RAISE EXCEPTION 'Payroll access is restricted' USING ERRCODE = '42501'; END IF;
  IF p_month IS NULL OR EXTRACT(DAY FROM p_month) <> 1 THEN RAISE EXCEPTION 'Select a payroll month'; END IF;
  v_end := (p_month + interval '1 month')::date;
  IF p_gross IS NULL OR p_other_deductions IS NULL OR p_advance_deduction IS NULL OR NOT (
    p_gross >= 0 AND p_gross < 1000000000000 AND p_gross = round(p_gross, 2)
    AND p_other_deductions >= 0 AND p_other_deductions = round(p_other_deductions, 2)
    AND p_advance_deduction >= 0 AND p_advance_deduction = round(p_advance_deduction, 2)
    AND p_other_deductions + p_advance_deduction <= p_gross
  ) THEN RAISE EXCEPTION 'Enter valid salary and deduction amounts'; END IF;
  IF p_other_deductions > 0 AND COALESCE(btrim(p_note), '') = '' THEN
    RAISE EXCEPTION 'Explain the other deduction';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_employee AND role IN ('staff', 'manager')) THEN
    RAISE EXCEPTION 'Select an employee';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('employee-payroll:' || p_employee::text, 0));
  SELECT * INTO v_run FROM public.employee_payroll_runs WHERE employee_id = p_employee AND payroll_month = p_month;
  IF FOUND THEN
    IF p_preview OR (p_gross = v_run.gross_salary AND p_other_deductions = v_run.other_deductions
      AND p_advance_deduction = v_run.advance_deduction AND COALESCE(btrim(p_note), '') = v_run.deduction_note) THEN
      RETURN to_jsonb(v_run);
    END IF;
    RAISE EXCEPTION 'Payroll for this employee and month is already posted';
  END IF;
  IF NOT p_preview AND v_end - 1 > (now() AT TIME ZONE 'Asia/Colombo')::date THEN
    RAISE EXCEPTION 'Payroll can be posted on or after the last day of the month';
  END IF;
  IF EXISTS (SELECT 1 FROM public.employee_payroll_runs WHERE employee_id = p_employee AND payroll_month > p_month) THEN
    RAISE EXCEPTION 'A later payroll month has already been posted';
  END IF;
  SELECT * INTO v_balances FROM public.payroll_balances(p_employee, v_end);
  IF p_advance_deduction > v_balances.advance THEN RAISE EXCEPTION 'Advance deduction exceeds the outstanding balance'; END IF;
  v_available := p_gross - p_other_deductions - p_advance_deduction;
  FOR v_loan IN
    SELECT due_loan.id, least(due_loan.due, current_loan.balance) AS due
    FROM public.payroll_loan_balances(p_employee, v_end, p_month) due_loan
    JOIN public.payroll_loan_balances(p_employee, 'infinity'::date, p_month) current_loan USING (id)
    WHERE due_loan.due > 0 AND current_loan.balance > 0
    ORDER BY due_loan.first_due_month, due_loan.issued_on, due_loan.id
  LOOP
    EXIT WHEN v_available = 0;
    v_take := least(v_available, v_loan.due);
    v_allocations := v_allocations || jsonb_build_array(jsonb_build_object('loan_id', v_loan.id, 'amount', v_take));
    v_loan_total := v_loan_total + v_take;
    v_available := v_available - v_take;
  END LOOP;
  SELECT count(*) FILTER (WHERE status = 'present'), count(*) FILTER (WHERE status = 'absent')
  INTO v_present, v_absent FROM public.staff_daily_attendance
  WHERE employee_id = p_employee AND attendance_date >= p_month AND attendance_date < v_end;
  IF p_preview THEN
    RETURN jsonb_build_object('net_salary', v_available, 'loan_deduction', v_loan_total,
      'present_days', v_present, 'absent_days', v_absent);
  END IF;
  IF p_expected_loan_deduction IS DISTINCT FROM v_loan_total THEN
    RAISE EXCEPTION 'The loan deduction changed. Preview payroll again.';
  END IF;
  INSERT INTO public.employee_payroll_runs (employee_id, payroll_month, gross_salary, other_deductions,
    advance_deduction, loan_deduction, deduction_note, present_days, absent_days, posted_by)
  VALUES (p_employee, p_month, p_gross, p_other_deductions, p_advance_deduction, v_loan_total,
    COALESCE(btrim(p_note), ''), v_present, v_absent, auth.uid()) RETURNING * INTO v_run;
  INSERT INTO public.employee_payroll_ledger (employee_id, entry_date, kind, amount, payroll_id, recorded_by)
  VALUES (p_employee, v_end - 1, 'salary_posted', v_available, v_run.id, auth.uid());
  IF p_advance_deduction > 0 THEN
    INSERT INTO public.employee_payroll_ledger (employee_id, entry_date, kind, amount, payroll_id, recorded_by)
    VALUES (p_employee, v_end - 1, 'advance_recovery', p_advance_deduction, v_run.id, auth.uid());
  END IF;
  INSERT INTO public.employee_payroll_ledger (employee_id, entry_date, kind, amount, loan_id, payroll_id, recorded_by)
  SELECT p_employee, v_end - 1, 'loan_recovery', amount, loan_id, v_run.id, auth.uid()
  FROM jsonb_to_recordset(v_allocations) AS recovery(loan_id uuid, amount numeric);
  RETURN to_jsonb(v_run);
END;
$$;

CREATE FUNCTION public.get_employee_payroll_month(p_month date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_end date;
  v_result jsonb;
BEGIN
  IF NOT public.can_manage_payroll() THEN RAISE EXCEPTION 'Payroll access is restricted' USING ERRCODE = '42501'; END IF;
  IF p_month IS NULL OR EXTRACT(DAY FROM p_month) <> 1 THEN RAISE EXCEPTION 'Select a payroll month'; END IF;
  v_end := (p_month + interval '1 month')::date;
  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.name, r.employee_id), '[]') INTO v_result
  FROM (
    SELECT p.id AS employee_id, COALESCE(NULLIF(p.full_name, ''), p.email) AS name, p.is_active,
      rate.monthly_salary,
      o.salary + initial.salary AS opening_salary, o.advance + initial.advance AS opening_advance,
      o.loan + initial.loan AS opening_loan,
      c.salary AS salary_payable, c.advance AS advance_outstanding, c.loan AS loan_outstanding,
      COALESCE(paid.amount, 0) AS salary_paid,
      COALESCE(run.present_days, attendance.present) AS present_days,
      COALESCE(run.absent_days, attendance.absent) AS absent_days,
      to_jsonb(run) AS payroll,
      loans.entries AS loans
    FROM public.profiles p
    LEFT JOIN public.employee_salary_rates rate ON rate.employee_id = p.id
    LEFT JOIN public.employee_payroll_runs run ON run.employee_id = p.id AND run.payroll_month = p_month
    CROSS JOIN LATERAL public.payroll_balances(p.id, p_month) o
    CROSS JOIN LATERAL public.payroll_balances(p.id, v_end) c
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(amount) FILTER (WHERE kind = 'opening_salary'), 0) AS salary,
        COALESCE(sum(amount) FILTER (WHERE kind = 'opening_advance'), 0) AS advance,
        COALESCE(sum(amount) FILTER (WHERE kind = 'opening_loan'), 0) AS loan
      FROM public.employee_payroll_ledger WHERE employee_id = p.id AND entry_date >= p_month AND entry_date < v_end
        AND kind IN ('opening_salary', 'opening_advance', 'opening_loan')
    ) initial
    CROSS JOIN LATERAL (SELECT sum(amount) AS amount FROM public.employee_payroll_ledger
      WHERE employee_id = p.id AND kind = 'salary_payment' AND entry_date >= p_month AND entry_date < v_end) paid
    CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE status = 'present') AS present,
      count(*) FILTER (WHERE status = 'absent') AS absent FROM public.staff_daily_attendance
      WHERE employee_id = p.id AND attendance_date >= p_month AND attendance_date < v_end) attendance
    CROSS JOIN LATERAL (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.first_due_month, l.issued_on, l.id), '[]') AS entries
      FROM public.payroll_loan_balances(p.id, v_end, p_month) l) loans
    WHERE (p.role IN ('manager', 'staff') AND p.is_active) OR EXISTS (
      SELECT 1 FROM public.employee_payroll_ledger WHERE employee_id = p.id AND entry_date < v_end
    )
  ) r;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.payroll_balances(uuid,date), public.payroll_loan_balances(uuid,date,date),
  public.set_employee_monthly_salary(uuid,numeric),
  public.record_employee_payroll_entry(uuid,uuid,date,text,numeric,uuid,date,numeric,text),
  public.post_employee_payroll(uuid,date,numeric,numeric,numeric,text,boolean,numeric),
  public.get_employee_payroll_month(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_employee_monthly_salary(uuid,numeric),
  public.record_employee_payroll_entry(uuid,uuid,date,text,numeric,uuid,date,numeric,text),
  public.post_employee_payroll(uuid,date,numeric,numeric,numeric,text,boolean,numeric),
  public.get_employee_payroll_month(date) TO authenticated;
