import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';

type Status = 'present' | 'absent';
type Employee = { id: string; full_name: string | null; email: string; role: string; is_active: boolean };
type Mark = { employee_id: string; status: Status };

const todayInColombo = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

export default function DailyAttendance({ readOnly = false }: { readOnly?: boolean }) {
  const [date, setDate] = useState(todayInColombo);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [marks, setMarks] = useState<Record<string, Status>>({});
  const [loadedDate, setLoadedDate] = useState('');
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    async function load() {
      const [profiles, attendance] = await Promise.all([
        supabase.from('profiles').select('id, full_name, email, role, is_active').order('full_name'),
        supabase.from('staff_daily_attendance').select('employee_id, status').eq('attendance_date', date),
      ]);
      if (!active) return;
      const failure = profiles.error || attendance.error;
      if (failure) {
        setError(failure.message);
        return;
      }
      setEmployees(profiles.data);
      setMarks(Object.fromEntries((attendance.data as Mark[]).map(mark => [mark.employee_id, mark.status])));
      setLoadedDate(date);
    }
    void load();
    return () => { active = false; };
  }, [date, reload]);

  async function mark(id: string, status: Status | null) {
    if (readOnly || saving || loadedDate !== date) return;
    setSaving(id);
    setError('');
    try {
      const { error: failure } = status
        ? await supabase.from('staff_daily_attendance').upsert(
          { attendance_date: date, employee_id: id, status },
          { onConflict: 'attendance_date,employee_id' },
        )
        : await supabase.from('staff_daily_attendance').delete()
          .eq('attendance_date', date).eq('employee_id', id);
      if (failure) throw failure;
      setMarks(previous => {
        const next = { ...previous };
        if (status) next[id] = status;
        else delete next[id];
        return next;
      });
    } catch (failure) {
      setError((failure as { message?: string }).message ?? 'Could not save attendance.');
    } finally {
      setSaving('');
    }
  }

  const activeEmployee = (employee: Employee) => employee.is_active && ['staff', 'manager'].includes(employee.role);
  const rows = employees.filter(employee => activeEmployee(employee) || marks[employee.id]);
  const present = rows.filter(employee => marks[employee.id] === 'present').length;
  const absent = rows.filter(employee => marks[employee.id] === 'absent').length;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-3">
        <div className="space-y-2">
          <CardTitle>Daily attendance</CardTitle>
          {loadedDate === date && (
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {present} present · {absent} absent · {rows.length - present - absent} unmarked
            </p>
          )}
        </div>
        <Label className="grid gap-1.5">Date
          <Input type="date" value={date} max={todayInColombo()} disabled={!!saving}
            onChange={event => {
              const next = event.target.value;
              if (!next || next === date || next > todayInColombo()) return;
              setError('');
              setLoadedDate('');
              setDate(next);
            }} />
        </Label>
      </CardHeader>
      <CardContent>
        {error && (
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-destructive">{error}</p>
            {loadedDate !== date && <Button variant="outline" onClick={() => {
              setError('');
              setReload(value => value + 1);
            }}>Retry</Button>}
          </div>
        )}
        {loadedDate !== date ? (
          !error && <p role="status" className="text-sm text-muted-foreground">Loading attendance…</p>
        ) : !rows.length ? (
          <p className="text-sm text-muted-foreground">{readOnly ? 'No attendance records for this date.' : 'No employees to mark.'}</p>
        ) : (
          <ul className="divide-y">
            {rows.map(employee => {
              const name = employee.full_name || employee.email;
              const status = marks[employee.id];
              return (
                <li key={employee.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <span className="break-all text-sm font-medium">{name}</span>
                  {readOnly ? <span className="text-sm capitalize text-muted-foreground">{status ?? 'unmarked'}</span>
                    : <div className="flex flex-wrap items-center gap-2" role="group" aria-label={'Attendance for ' + name}>
                    {(['present', 'absent'] as const).map(option => (
                      <Button key={option} size="sm" variant={status === option ? 'default' : 'outline'}
                        aria-pressed={status === option}
                        disabled={!!saving || !activeEmployee(employee) || status === option}
                        data-confirm-action={`Mark ${option}`} data-confirm-description={`Save this attendance status for ${name} on ${date}.`} onClick={() => void mark(employee.id, option)}>
                        {option === 'present' ? 'Present' : 'Absent'}
                      </Button>
                    ))}
                    <Button size="sm" variant="outline" disabled>Half day</Button>
                    <Button size="sm" variant="outline" disabled>Late</Button>
                    {status && <Button size="sm" variant="ghost" disabled={!!saving || !activeEmployee(employee)}
                      data-confirm-action="Clear attendance" data-confirm-variant="destructive" data-confirm-description={`Remove the attendance mark for ${name} on ${date}.`} onClick={() => void mark(employee.id, null)}>Clear</Button>}
                  </div>}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
