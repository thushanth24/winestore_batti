CREATE TABLE public.staff_daily_attendance (
  attendance_date date NOT NULL,
  employee_id uuid NOT NULL REFERENCES public.profiles(id),
  status text NOT NULL CHECK (status IN ('present', 'absent')),
  PRIMARY KEY (attendance_date, employee_id)
);

ALTER TABLE public.staff_daily_attendance ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_daily_attendance FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.staff_daily_attendance TO authenticated;

CREATE POLICY "Management can mark daily attendance"
  ON public.staff_daily_attendance FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager', 'admin', 'super_admin')))
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
      AND role IN ('manager', 'admin', 'super_admin'))
    AND EXISTS (SELECT 1 FROM public.profiles WHERE id = employee_id AND is_active
      AND role IN ('staff', 'manager'))
  );
