import { displayName } from '@/lib/displayName';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useSearchParams } from 'react-router-dom';
import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { usePagination } from '@/hooks/usePagination';
import DailyAttendance from './DailyAttendance';

type Shift = {
  id: string;
  employee_id: string;
  terminal_id: string | null;
  scheduled_start: string | null;
  scheduled_end: string | null;
  clock_in: string | null;
  clock_out: string | null;
  absent: boolean;
  notes: string;
  shift_date: string;
  updated_at: string;
};
type Employee = { id: string; full_name: string | null; email: string; role: string; is_active: boolean };
type Terminal = { id: string; label: string | null };
type DailyMark = { employee_id: string; status: 'present' | 'absent' };
type Totals = { shifts: number; late: number; present: number; absent: number; minutes: number };

const timeZone = 'Asia/Colombo';
const currentMonth = () => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit',
}).format(new Date()).slice(0, 7);
const localTime = (value: string | null) => value?.slice(0, 16) ?? '';
const timeOfDay = (value?: string | null) => value?.slice(11, 16) ?? '';
const nextDay = (date: string) => {
  const next = new Date(date + 'T00:00:00Z');
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
};
function overrideEndDate(shift?: Shift) {
  if (!shift?.scheduled_start || !shift.scheduled_end) return '';
  const date = shift.scheduled_start.slice(0, 10);
  const end = shift.scheduled_end.slice(0, 10);
  const inferred = timeOfDay(shift.scheduled_end) < timeOfDay(shift.scheduled_start) ? nextDay(date) : date;
  return inferred === end ? '' : end;
}
const today = () => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
const minutesBetween = (start: string, end: string) =>
  Math.max(0, Math.round((Date.parse(end + 'Z') - Date.parse(start + 'Z')) / 60_000));
const workedMinutes = (shift: Shift) =>
  shift.clock_in && shift.clock_out ? minutesBetween(shift.clock_in, shift.clock_out) : 0;
const lateMinutes = (shift: Shift) =>
  shift.scheduled_start && shift.clock_in ? minutesBetween(shift.scheduled_start, shift.clock_in) : 0;
const attendanceStatus = (shift: Shift) => {
  if (shift.absent) return 'Absent';
  if (!shift.clock_in) return 'Scheduled';
  return shift.clock_out ? 'Completed' : 'Clocked in';
};

function downloadCsv(filename: string, data: (string | number)[][]) {
  const csv = data.map(row => row.map(value => {
    const plain = String(value);
    const safe = typeof value === 'string' && /^[\s\u0000-\u0020]*[=+@-]|^[\t\r\n]/.test(plain)
      ? "'" + plain : plain;
    return '"' + safe.replace(/"/g, '""') + '"';
  }).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const selectStyle = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm';

function ShiftRegister({ readOnly }: { readOnly: boolean }) {
  const [month, setMonth] = useState(currentMonth);
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [counterFilter, setCounterFilter] = useState('');
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [terminals, setTerminals] = useState<Terminal[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [dailyMarks, setDailyMarks] = useState<DailyMark[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [editor, setEditor] = useState<{ id: string; shift?: Shift } | null>(null);
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);

  const activeEmployees = employees.filter(employee => employee.is_active && ['staff', 'manager'].includes(employee.role));
  const employeeIds = new Set([...activeEmployees.map(employee => employee.id), ...shifts.map(shift => shift.employee_id), ...dailyMarks.map(mark => mark.employee_id)]);
  const employeeNames = new Map(employees.map(employee => [employee.id, employee.full_name]));
  const terminalNames = new Map(terminals.map(terminal => [terminal.id, terminal.label]));
  const employeeName = (id: string) => displayName(employeeNames.get(id), 'Unknown staff member');
  const counterName = (id: string | null) => id ? displayName(terminalNames.get(id), 'Unnamed register') : 'Unassigned';
  const visibleShifts = shifts.filter(shift => (!employeeFilter || shift.employee_id === employeeFilter)
    && (!counterFilter || (shift.terminal_id ?? 'unassigned') === counterFilter));
  const summary = new Map<string, Totals>();
  function totalsFor(id: string) {
    const totals = summary.get(id) ?? { shifts: 0, late: 0, present: 0, absent: 0, minutes: 0 };
    summary.set(id, totals);
    return totals;
  }
  for (const shift of shifts) {
    if (employeeFilter && shift.employee_id !== employeeFilter) continue;
    const totals = totalsFor(shift.employee_id);
    totals.shifts += Number(Boolean(shift.scheduled_start));
    totals.late += Number(lateMinutes(shift) > 0);
    totals.minutes += workedMinutes(shift);
  }
  for (const mark of dailyMarks) {
    if (employeeFilter && mark.employee_id !== employeeFilter) continue;
    totalsFor(mark.employee_id)[mark.status]++;
  }
  const summaryRows = [...summary].sort(([left], [right]) => employeeName(left).localeCompare(employeeName(right)));
  const page = usePagination({ data: visibleShifts, itemsPerPage: 15 });
  const summaryPage = usePagination({ data: summaryRows, itemsPerPage: 15 });

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError('');
      try {
        const [employeeResult, terminalResult] = await Promise.all([
          supabase.from('profiles').select('id, full_name, email, role, is_active').order('full_name'),
          supabase.from('pos_terminals').select('id, label').order('label'),
        ]);
        if (employeeResult.error) throw employeeResult.error;
        if (terminalResult.error) throw terminalResult.error;
        const nextMonth = new Date(month + '-01T00:00:00Z');
        nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
        const end = nextMonth.toISOString().slice(0, 10);
        const rows: Shift[] = [];
        const batchSize = 500;
        while (!cancelled) {
          const { data, error: shiftError } = await supabase.from('staff_shifts').select('*')
            .gte('shift_date', month + '-01').lt('shift_date', end)
            .order('shift_date').order('id').range(rows.length, rows.length + batchSize - 1);
          if (shiftError) throw shiftError;
          rows.push(...data);
          if (data.length < batchSize) break;
        }
        const marks: DailyMark[] = [];
        while (!cancelled) {
          const { data, error: markError } = await supabase.from('staff_daily_attendance')
            .select('employee_id, status').gte('attendance_date', month + '-01').lt('attendance_date', end)
            .order('attendance_date').order('employee_id').range(marks.length, marks.length + batchSize - 1);
          if (markError) throw markError;
          marks.push(...data);
          if (data.length < batchSize) break;
        }
        if (cancelled) return;
        rows.sort((left, right) => (left.scheduled_start ?? left.clock_in ?? '')
          .localeCompare(right.scheduled_start ?? right.clock_in ?? ''));
        setEmployees(employeeResult.data);
        setTerminals(terminalResult.data);
        setShifts(rows);
        setDailyMarks(marks);
      } catch (failure) {
        if (!cancelled) setError((failure as { message?: string }).message ?? 'Unable to load attendance.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [month, reload]);

  function openEditor(shift?: Shift) {
    setFormError('');
    setEditor({ id: shift?.id ?? crypto.randomUUID(), shift });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || !editor || saving.current) return;
    const form = new FormData(event.currentTarget);
    const time = (key: string) => String(form.get(key) ?? '') || null;
    const date = time('date');
    const start = time('start');
    const end = time('end');
    if ((start || end) && (!date || !start || !end)) {
      setFormError('Enter the shift date, start and end time.');
      return;
    }
    const endDate = date && start && end
      ? time('endDate') ?? (end < start ? nextDay(date) : date)
      : date;
    const values = {
      terminal_id: time('terminal'),
      scheduled_start: date && start ? date + 'T' + start : null,
      scheduled_end: endDate && end ? endDate + 'T' + end : null,
      clock_in: time('in'),
      clock_out: time('out'),
      absent: form.get('absent') === 'on',
      notes: String(form.get('notes') ?? '').trim(),
    };
    const { scheduled_start, scheduled_end, clock_in, clock_out, absent } = values;
    if (Boolean(scheduled_start) !== Boolean(scheduled_end) ||
        (scheduled_start && scheduled_end && scheduled_end <= scheduled_start)) {
      setFormError('Enter a scheduled start and an end after it.');
      return;
    }
    if (!scheduled_start && !clock_in) {
      setFormError('Enter a scheduled shift or a clock-in time.');
      return;
    }
    if (clock_out && (!clock_in || clock_out <= clock_in)) {
      setFormError('Clock-out must be after clock-in.');
      return;
    }
    if (absent && (!scheduled_start || clock_in)) {
      setFormError('Only scheduled shifts without a clock-in can be marked absent.');
      return;
    }
    saving.current = true;
    setBusy(true);
    setFormError('');
    try {
      const { data, error: saveError } = editor.shift
        ? await supabase.from('staff_shifts').update(values).eq('id', editor.id)
          .eq('updated_at', editor.shift.updated_at).select('id').maybeSingle()
        : await supabase.from('staff_shifts').upsert(
          { ...values, id: editor.id, employee_id: form.get('employee') },
          { onConflict: 'id', ignoreDuplicates: true },
        );
      if (saveError) throw saveError;
      if (editor.shift && !data) throw new Error('This shift has changed. Close the form and reload before editing it.');
      const savedMonth = (scheduled_start ?? clock_in)?.slice(0, 7);
      if (savedMonth && savedMonth !== month) setMonth(savedMonth);
      setEditor(null);
      setReload(value => value + 1);
    } catch (failure) {
      setFormError((failure as { message?: string }).message ?? 'Unable to save attendance.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function cancelShift() {
    const shift = editor?.shift;
    if (readOnly || !shift || saving.current || !window.confirm('Cancel this planned shift?')) return;
    saving.current = true;
    setBusy(true);
    setFormError('');
    try {
      const { data, error: deleteError } = await supabase.from('staff_shifts').delete()
        .eq('id', shift.id).eq('updated_at', shift.updated_at).select('id').maybeSingle();
      if (deleteError) throw deleteError;
      if (!data) throw new Error('This shift has changed. Close the form and reload before editing it.');
      setEditor(null);
      setReload(value => value + 1);
    } catch (failure) {
      setFormError((failure as { message?: string }).message ?? 'Unable to cancel the shift.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function exportDetails() {
    downloadCsv('attendance-' + month + '.csv', [
      ['Employee', 'Counter', 'Shift date', 'Scheduled start', 'Scheduled end', 'Clock-in', 'Clock-out', 'Status', 'Late minutes', 'Worked hours', 'Notes'],
      ...visibleShifts.map(shift => [
        employeeName(shift.employee_id), counterName(shift.terminal_id), shift.shift_date,
        localTime(shift.scheduled_start), localTime(shift.scheduled_end), localTime(shift.clock_in),
        localTime(shift.clock_out), attendanceStatus(shift), lateMinutes(shift),
        shift.clock_out ? (workedMinutes(shift) / 60).toFixed(2) : '', shift.notes,
      ]),
    ]);
  }

  function exportSummary() {
    downloadCsv('attendance-summary-' + month + '.csv', [
      ['Month', 'Employee', 'Scheduled shifts', 'Present days', 'Absent days', 'Late arrivals', 'Worked hours'],
      ...summaryRows.map(([id, totals]) => [
        month, employeeName(id), totals.shifts, totals.present, totals.absent, totals.late,
        (totals.minutes / 60).toFixed(2),
      ]),
    ]);
  }

  return (
    <section className="mx-auto max-w-7xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Times are shown in Sri Lanka time.</p>
        {!readOnly && <Button onClick={() => openEditor()} disabled={loading || !!error || !activeEmployees.length}>
          Add shift
        </Button>}
      </header>
      <Card>
        <CardContent className="grid gap-3 pt-5 sm:grid-cols-2">
          <Label className="grid gap-1.5">Month
            <Input type="month" value={month} onChange={event => {
              if (!/^\d{4}-\d{2}$/.test(event.target.value)) return;
              setMonth(event.target.value);
              page.goToPage(1);
              summaryPage.goToPage(1);
            }} />
          </Label>
          <Label className="grid gap-1.5">Employee
            <select className={selectStyle} value={employeeFilter} onChange={event => {
              setEmployeeFilter(event.target.value);
              page.goToPage(1);
              summaryPage.goToPage(1);
            }}>
              <option value="">All employees</option>
              {employees.filter(employee => employeeIds.has(employee.id))
                .map(employee => <option key={employee.id} value={employee.id}>{employeeName(employee.id)}</option>)}
            </select>
          </Label>
        </CardContent>
      </Card>
      {loading ? <p role="status">Loading attendance…</p> : error ? (
        <div className="flex flex-wrap items-center gap-3" role="alert">
          <p className="text-destructive">{error}</p>
          <Button variant="outline" onClick={() => setReload(value => value + 1)}>Retry</Button>
        </div>
      ) : (
        <>
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <CardTitle>Shifts</CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <select aria-label="Filter shifts by counter" className={selectStyle + ' w-auto'} value={counterFilter}
                  onChange={event => { setCounterFilter(event.target.value); page.goToPage(1); }}>
                  <option value="">All counters</option>
                  <option value="unassigned">Unassigned</option>
                  {terminals.map(terminal => <option key={terminal.id} value={terminal.id}>{counterName(terminal.id)}</option>)}
                </select>
                <Button variant="outline" onClick={exportDetails} disabled={!visibleShifts.length}>Export shifts</Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {!visibleShifts.length ? <p className="text-sm text-muted-foreground">No shifts for these filters.</p> : (
                <ul className="divide-y">
                  {page.currentData.map(shift => {
                    const start = timeOfDay(shift.scheduled_start);
                    const end = timeOfDay(shift.scheduled_end);
                    const endDate = shift.scheduled_end?.slice(0, 10);
                    return (
                      <li key={shift.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                        <div>
                          <p className="font-medium">{employeeName(shift.employee_id)}</p>
                          <p className="text-muted-foreground">
                            {shift.shift_date} · {start && end
                              ? start + '–' + end + (endDate !== shift.shift_date ? ' (' + endDate + ')' : '')
                              : 'Unscheduled'} · {counterName(shift.terminal_id)}
                          </p>
                        </div>
                        <div className="flex items-center gap-3">
                          <span>{attendanceStatus(shift)}{lateMinutes(shift) ? ' · ' + lateMinutes(shift) + ' min late' : ''}</span>
                          {!readOnly && <Button size="sm" variant="outline" onClick={() => openEditor(shift)}>Edit</Button>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
              <DashboardPagination page={page} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <CardTitle>Monthly report</CardTitle>
              <Button variant="outline" onClick={exportSummary} disabled={!summaryRows.length}>Export report</Button>
            </CardHeader>
            <CardContent className="space-y-4">
              {!summaryRows.length ? <p className="text-sm text-muted-foreground">No attendance totals for these filters.</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full whitespace-nowrap text-left text-sm">
                    <thead className="bg-muted"><tr>
                      {['Employee', 'Shifts', 'Present days', 'Absent days', 'Late arrivals', 'Worked hours'].map(label =>
                        <th scope="col" className="px-3 py-2" key={label}>{label}</th>)}
                    </tr></thead>
                    <tbody>{summaryPage.currentData.map(([id, totals]) => (
                      <tr className="border-b tabular-nums" key={id}>
                        <td className="p-3 font-medium">{employeeName(id)}</td>
                        <td className="p-3">{totals.shifts}</td>
                        <td className="p-3">{totals.present}</td>
                        <td className="p-3">{totals.absent}</td>
                        <td className="p-3">{totals.late}</td>
                        <td className="p-3">{(totals.minutes / 60).toFixed(2)}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
              <DashboardPagination page={summaryPage} />
            </CardContent>
          </Card>
        </>
      )}
      {!readOnly && <Dialog open={!!editor} onOpenChange={open => { if (!open && !saving.current) setEditor(null); }}>
        {editor && <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{editor.shift ? 'Edit shift' : 'Add shift'}</DialogTitle>
            <DialogDescription>Shifts that end before their start time finish the next day.</DialogDescription>
          </DialogHeader>
          <form onSubmit={save} className="space-y-4">
            <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
              <Label className="grid gap-1.5">Employee
                {editor.shift ? <Input value={employeeName(editor.shift.employee_id)} readOnly /> : (
                  <select name="employee" className={selectStyle} defaultValue="" required>
                    <option value="" disabled>Choose employee</option>
                    {activeEmployees.map(employee => <option key={employee.id} value={employee.id}>{employeeName(employee.id)}</option>)}
                  </select>
                )}
              </Label>
              <Label className="grid gap-1.5">Counter
                <select name="terminal" className={selectStyle} defaultValue={editor.shift?.terminal_id ?? ''}>
                  <option value="">Unassigned</option>
                  {terminals.map(terminal => <option key={terminal.id} value={terminal.id}>{counterName(terminal.id)}</option>)}
                </select>
              </Label>
              <Label className="grid gap-1.5 sm:col-span-2">Date
                <Input name="date" type="date" defaultValue={editor.shift?.shift_date ?? (today().startsWith(month) ? today() : month + '-01')} required />
              </Label>
              <Label className="grid gap-1.5">Start time
                <Input name="start" type="time" defaultValue={timeOfDay(editor.shift?.scheduled_start)} />
              </Label>
              <Label className="grid gap-1.5">End time
                <Input name="end" type="time" defaultValue={timeOfDay(editor.shift?.scheduled_end)} />
              </Label>
              <details className="sm:col-span-2">
                <summary className="cursor-pointer text-sm font-medium">Attendance &amp; notes</summary>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <Label className="grid gap-1.5">Clock-in
                    <Input name="in" type="datetime-local" defaultValue={localTime(editor.shift?.clock_in ?? null)} />
                  </Label>
                  <Label className="grid gap-1.5">Clock-out
                    <Input name="out" type="datetime-local" defaultValue={localTime(editor.shift?.clock_out ?? null)} />
                  </Label>
                  <Label className="grid gap-1.5">End date override
                    <Input name="endDate" type="date" defaultValue={overrideEndDate(editor.shift)} />
                  </Label>
                  <Label className="flex items-center gap-2">
                    <input type="checkbox" name="absent" defaultChecked={editor.shift?.absent} /> Mark shift absent
                  </Label>
                  <Label className="grid gap-1.5 sm:col-span-2">Notes
                    <Input name="notes" defaultValue={editor.shift?.notes} />
                  </Label>
                </div>
              </details>
            </fieldset>
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              {editor.shift && !editor.shift.clock_in && !editor.shift.absent && (
                <Button type="button" variant="outline" disabled={busy} onClick={() => void cancelShift()}>Cancel shift</Button>
              )}
              <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
            </div>
          </form>
        </DialogContent>}
      </Dialog>}
    </section>
  );
}

export default function StaffAttendancePage({ readOnly = false }: { readOnly?: boolean }) {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'shifts' ? 'shifts' : 'daily';
  return (
    <Tabs value={tab} onValueChange={value => setParams(value === 'shifts' ? { tab: value } : {}, { replace: true })}
      className="mx-auto max-w-7xl space-y-4">
      <h1 className="text-2xl font-semibold">Staff Attendance</h1>
      <TabsList aria-label="Attendance views">
        <TabsTrigger value="daily">Daily attendance</TabsTrigger>
        <TabsTrigger value="shifts">Shifts &amp; reports</TabsTrigger>
      </TabsList>
      <TabsContent value="daily"><DailyAttendance readOnly={readOnly} /></TabsContent>
      <TabsContent value="shifts"><ShiftRegister readOnly={readOnly} /></TabsContent>
    </Tabs>
  );
}
