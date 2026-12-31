import { displayName } from '@/lib/displayName';
import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useSearchParams } from 'react-router-dom';
import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { usePagination } from '@/hooks/usePagination';
import { toast } from '@/hooks/use-toast';
import { downloadReportWorkbook } from '@/lib/reportWorkbookStyle';
import DailyAttendance from './DailyAttendance';

type ReportShift = {
  employee_id: string;
  scheduled_start: string | null;
  clock_in: string | null;
  clock_out: string | null;
};
type Employee = { id: string; full_name: string | null; role: string; is_active: boolean };
type DailyMark = { employee_id: string; status: 'present' | 'absent' };
type Totals = { late: number; present: number; absent: number; minutes: number };

const timeZone = 'Asia/Colombo';
const currentMonth = () => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit',
}).format(new Date()).slice(0, 7);
const minutesBetween = (start: string, end: string) =>
  Math.max(0, Math.round((Date.parse(end + 'Z') - Date.parse(start + 'Z')) / 60_000));
const workedMinutes = (shift: ReportShift) =>
  shift.clock_in && shift.clock_out ? minutesBetween(shift.clock_in, shift.clock_out) : 0;
const lateMinutes = (shift: ReportShift) =>
  shift.scheduled_start && shift.clock_in ? minutesBetween(shift.scheduled_start, shift.clock_in) : 0;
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

function MonthlyAttendanceReport({ styled }: { styled: boolean }) {
  const [month, setMonth] = useState(currentMonth);
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [shifts, setShifts] = useState<ReportShift[]>([]);
  const [dailyMarks, setDailyMarks] = useState<DailyMark[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const activeEmployees = employees.filter(employee => employee.is_active && ['staff', 'manager'].includes(employee.role));
  const employeeIds = new Set([...activeEmployees.map(employee => employee.id), ...shifts.map(shift => shift.employee_id), ...dailyMarks.map(mark => mark.employee_id)]);
  const employeeNames = new Map(employees.map(employee => [employee.id, employee.full_name]));
  const employeeName = (id: string) => displayName(employeeNames.get(id), 'Unknown staff member');
  const summary = new Map<string, Totals>();
  function totalsFor(id: string) {
    const totals = summary.get(id) ?? { late: 0, present: 0, absent: 0, minutes: 0 };
    summary.set(id, totals);
    return totals;
  }
  for (const shift of shifts) {
    if (employeeFilter && shift.employee_id !== employeeFilter) continue;
    const totals = totalsFor(shift.employee_id);
    totals.late += Number(lateMinutes(shift) > 0);
    totals.minutes += workedMinutes(shift);
  }
  for (const mark of dailyMarks) {
    if (employeeFilter && mark.employee_id !== employeeFilter) continue;
    totalsFor(mark.employee_id)[mark.status]++;
  }
  const summaryRows = [...summary].sort(([left], [right]) => employeeName(left).localeCompare(employeeName(right)));
  const summaryPage = usePagination({ data: summaryRows, itemsPerPage: 15 });

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError('');
      try {
        const employeeResult = await supabase.from('profiles')
          .select('id, full_name, role, is_active').order('full_name');
        if (employeeResult.error) throw employeeResult.error;
        const nextMonth = new Date(month + '-01T00:00:00Z');
        nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
        const end = nextMonth.toISOString().slice(0, 10);
        const rows: ReportShift[] = [];
        const batchSize = 500;
        while (!cancelled) {
          const { data, error: shiftError } = await supabase.from('staff_shifts')
            .select('employee_id, scheduled_start, clock_in, clock_out')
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
        setEmployees(employeeResult.data);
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

  async function exportSummary() {
    const headers = ['Month', 'Employee', 'Present days', 'Half days', 'Absent days', 'Late arrivals', 'Worked hours'];
    const records = summaryRows.map(([id, totals]) => [
        month, employeeName(id), totals.present, '', totals.absent, totals.late,
        styled ? totals.minutes / 60 : (totals.minutes / 60).toFixed(2),
      ]);
    if (styled) {
      try {
        await downloadReportWorkbook({ title: 'Monthly Attendance', filename: `attendance-summary-${month}`, sheetName: 'Attendance',
          context: `New Palace Liquor Shop | ${month} | ${employeeFilter ? employeeName(employeeFilter) : 'All employees'}`,
          headers, records, widths: [12, 32, 16, 13, 16, 16, 16],
          numericFormats: { 2: '#,##0', 3: '#,##0', 4: '#,##0', 5: '#,##0', 6: '#,##0.00' }, freezeColumns: 2 });
      } catch {
        toast({ title: 'Excel download failed', description: 'Try exporting the attendance report again.', variant: 'destructive' });
      }
      return;
    }
    downloadCsv(`attendance-summary-${month}.csv`, [headers, ...records]);
  }

  return (
    <section className="mx-auto max-w-7xl space-y-5">
      <Card>
        <CardContent className="grid gap-3 pt-5 sm:grid-cols-2">
          <Label className="grid gap-1.5">Month
            <Input type="month" value={month} onChange={event => {
              if (!/^\d{4}-\d{2}$/.test(event.target.value)) return;
              setMonth(event.target.value);
              summaryPage.goToPage(1);
            }} />
          </Label>
          <Label className="grid gap-1.5">Employee
            <select className={selectStyle} value={employeeFilter} onChange={event => {
              setEmployeeFilter(event.target.value);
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
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
            <CardTitle>Monthly report</CardTitle>
            <Button variant="outline" onClick={() => void exportSummary()} disabled={!summaryRows.length}>
              {styled ? 'Download Excel' : 'Export report'}
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            {!summaryRows.length ? <p className="text-sm text-muted-foreground">No attendance totals for these filters.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full whitespace-nowrap text-left text-sm">
                  <thead className="bg-muted"><tr>
                    {['Employee', 'Present days', 'Half days', 'Absent days', 'Late arrivals', 'Worked hours'].map(label =>
                      <th scope="col" className="px-3 py-2" key={label}>{label}</th>)}
                  </tr></thead>
                  <tbody>{summaryPage.currentData.map(([id, totals]) => (
                    <tr className="border-b tabular-nums" key={id}>
                      <td className="p-3 font-medium">{employeeName(id)}</td>
                      <td className="p-3">{totals.present}</td>
                      <td className="p-3" />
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
      )}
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
      <TabsContent value="shifts"><MonthlyAttendanceReport styled={readOnly} /></TabsContent>
    </Tabs>
  );
}
