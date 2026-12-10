CREATE TABLE public.staff_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.profiles(id),
  terminal_id uuid REFERENCES public.pos_terminals(id),
  scheduled_start timestamp without time zone,
  scheduled_end timestamp without time zone,
  clock_in timestamp without time zone,
  clock_out timestamp without time zone,
  absent boolean NOT NULL DEFAULT false,
  notes text NOT NULL DEFAULT '',
  shift_date date GENERATED ALWAYS AS (COALESCE(scheduled_start, clock_in)::date) STORED,
  created_by uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((scheduled_start IS NULL AND scheduled_end IS NULL) OR
         (scheduled_start IS NOT NULL AND scheduled_end IS NOT NULL AND scheduled_end > scheduled_start)),
  CHECK (clock_out IS NULL OR (clock_in IS NOT NULL AND clock_out > clock_in)),
  CHECK (scheduled_start IS NOT NULL OR clock_in IS NOT NULL),
  CHECK (NOT absent OR (scheduled_start IS NOT NULL AND clock_in IS NULL))
);

CREATE INDEX staff_shifts_date_idx ON public.staff_shifts (shift_date, id);

CREATE TRIGGER update_staff_shifts_updated_at
  BEFORE UPDATE ON public.staff_shifts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.staff_shifts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_shifts FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.staff_shifts TO authenticated;
GRANT INSERT (id, employee_id, terminal_id, scheduled_start, scheduled_end, clock_in, clock_out, absent, notes),
      UPDATE (terminal_id, scheduled_start, scheduled_end, clock_in, clock_out, absent, notes)
  ON public.staff_shifts TO authenticated;

CREATE POLICY "Managers can view staff shifts"
  ON public.staff_shifts FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager', 'admin', 'super_admin')));

CREATE POLICY "Managers can add staff shifts"
  ON public.staff_shifts FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
      AND role IN ('manager', 'admin', 'super_admin'))
    AND EXISTS (SELECT 1 FROM public.profiles WHERE id = employee_id AND is_active
      AND role IN ('staff', 'manager'))
  );

CREATE POLICY "Managers can update staff shifts"
  ON public.staff_shifts FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager', 'admin', 'super_admin')))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager', 'admin', 'super_admin')));

CREATE POLICY "Managers can cancel planned shifts"
  ON public.staff_shifts FOR DELETE TO authenticated
  USING (clock_in IS NULL AND NOT absent AND EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
      AND role IN ('manager', 'admin', 'super_admin')));
