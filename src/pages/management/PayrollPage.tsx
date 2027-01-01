import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { usePagination } from '@/hooks/usePagination';
import { supabase } from '@/integrations/supabase/client';
import { toast } from '@/hooks/use-toast';
import { downloadReportWorkbook } from '@/lib/reportWorkbookStyle';

type PayrollRun = {
  gross_salary: number;
  other_deductions: number;
  advance_deduction: number;
  loan_deduction: number;
  net_salary: number;
  deduction_note: string;
};
type Loan = {
  id: string;
  issued_on: string;
  principal: number;
  balance: number;
  due: number;
  first_due_month: string;
  monthly_installment: number;
};
type EmployeePayroll = {
  employee_id: string;
  name: string;
  is_active: boolean;
  monthly_salary: number | null;
  opening_salary: number;
  opening_advance: number;
  opening_loan: number;
  salary_payable: number;
  salary_paid: number;
  advance_outstanding: number;
  loan_outstanding: number;
  present_days: number;
  absent_days: number;
  payroll: PayrollRun | null;
  loans: Loan[];
};
type LedgerEntry = {
  id: string;
  entry_date: string;
  kind: EntryKind | 'salary_posted' | 'loan_recovery' | 'advance_recovery';
  amount: number;
  loan_id: string | null;
  expense_id: number | null;
  income_id: number | null;
  note: string;
};
type EntryKind = 'opening_salary' | 'opening_advance' | 'opening_loan' | 'advance' | 'loan' | 'loan_repayment' | 'salary_payment';
type Editor = { type: 'entry' | 'rate' | 'post'; id: string };
type Draft = {
  p_employee: string;
  p_month: string;
  p_gross: number;
  p_other_deductions: number;
  p_advance_deduction: number;
  p_note: string;
};
type Preview = { values: Draft; net_salary: number; loan_deduction: number };

const entryLabels: Record<LedgerEntry['kind'], string> = {
  opening_salary: 'Opening salary payable',
  opening_advance: 'Opening advance balance',
  opening_loan: 'Opening loan balance',
  advance: 'Pay salary advance',
  loan: 'Issue employee loan',
  loan_repayment: 'Receive loan repayment',
  salary_payment: 'Pay salary',
  salary_posted: 'Salary posted',
  loan_recovery: 'Loan deducted from salary',
  advance_recovery: 'Advance deducted from salary',
};
const entryKinds: EntryKind[] = ['advance', 'salary_payment', 'loan', 'loan_repayment', 'opening_salary', 'opening_advance', 'opening_loan'];
const today = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
const money = (value: number) => 'Rs ' + value.toLocaleString('en-LK', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const nativeSelect = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm';
const amountProps = { type: 'number', inputMode: 'decimal', min: '0', max: '999999999999.99', step: '0.01', required: true } as const;
const endOfMonth = (month: string) => {
  const last = new Date(month + '-01T00:00:00Z');
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return last.toISOString().slice(0, 10);
};

async function exportMonthly(month: string, employees: EmployeePayroll[], styled: boolean) {
  const headers = ['Month', 'Employee', 'Present days', 'Absent days', 'Opening salary payable', 'Gross salary',
      'Other deductions', 'Advance deduction', 'Loan deduction', 'Net salary posted', 'Salary paid',
      'Salary carried forward', 'Opening advances', 'Advances outstanding', 'Opening loans', 'Loans outstanding'];
  const records = employees.map(employee => [
      month, employee.name, employee.present_days, employee.absent_days, employee.opening_salary,
      employee.payroll?.gross_salary ?? '', employee.payroll?.other_deductions ?? '',
      employee.payroll?.advance_deduction ?? '', employee.payroll?.loan_deduction ?? '',
      employee.payroll?.net_salary ?? '', employee.salary_paid, employee.salary_payable,
      employee.opening_advance, employee.advance_outstanding, employee.opening_loan, employee.loan_outstanding,
    ]);
  if (styled) {
    const numericFormats = Object.fromEntries(headers.slice(2).map((_, i) => [i + 2, i < 2 ? '#,##0' : '#,##0.00']));
    try {
      await downloadReportWorkbook({ title: 'Monthly Payroll', filename: `payroll-${month}`, sheetName: 'Payroll',
        context: `New Palace Liquor Shop | ${month} | LKR`, headers, records,
        widths: [12, 32, 14, 14, ...headers.slice(4).map(() => 19)], numericFormats, freezeColumns: 2, paperSize: 8 });
    } catch {
      toast({ title: 'Excel download failed', description: 'Try exporting the payroll report again.', variant: 'destructive' });
    }
    return;
  }
  const rows = [headers, ...records];
  const file = rows.map(row => row.map(value => {
    const text = typeof value === 'string' && /^\s*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : String(value);
    return '"' + text.replace(/"/g, '""') + '"';
  }).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([file], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'payroll-' + month + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function PayrollPage({ readOnly = false }: { readOnly?: boolean }) {
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [rows, setRows] = useState<EmployeePayroll[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [error, setError] = useState('');
  const [ledgerError, setLedgerError] = useState('');
  const [reload, setReload] = useState(0);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [kind, setKind] = useState<EntryKind>('advance');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [formError, setFormError] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);

  const employee = rows.find(row => row.employee_id === selectedId);
  const monthEnd = endOfMonth(month);
  const page = usePagination({ data: ledger, itemsPerPage: 10 });
  const reportPage = usePagination({ data: rows, itemsPerPage: 12 });
  const payable = rows.reduce((sum, row) => sum + row.salary_payable, 0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void supabase.rpc('get_employee_payroll_month', { p_month: month + '-01' }).then(({ data, error: failure }) => {
      if (!active) return;
      if (failure) setError(failure.message);
      else {
        const employees = data as EmployeePayroll[];
        setRows(employees);
        setSelectedId(previous => employees.some(row => row.employee_id === previous)
          ? previous : employees[0]?.employee_id ?? '');
      }
      setLoading(false);
    });
    return () => { active = false; };
  }, [month, reload]);

  useEffect(() => {
    let active = true;
    setLedger([]);
    setLedgerError('');
    if (!selectedId) return;
    setLedgerLoading(true);
    async function loadLedger() {
      const entries: LedgerEntry[] = [];
      const batchSize = 500;
      while (active) {
        const { data, error: failure } = await supabase.from('employee_payroll_ledger')
          .select('id, entry_date, kind, amount, loan_id, expense_id, income_id, note')
          .eq('employee_id', selectedId).gte('entry_date', month + '-01').lte('entry_date', monthEnd)
          .order('entry_date', { ascending: false }).order('recorded_at', { ascending: false }).order('id')
          .range(entries.length, entries.length + batchSize - 1);
        if (!active) return;
        if (failure) {
          setLedgerError(failure.message);
          break;
        }
        entries.push(...data);
        if (data.length < batchSize) {
          setLedger(entries);
          break;
        }
      }
      if (active) setLedgerLoading(false);
    }
    void loadLedger();
    return () => { active = false; };
  }, [selectedId, month, monthEnd, reload]);

  function open(type: Editor['type']) {
    setKind('advance');
    setDraft(null);
    setPreview(null);
    setFormError('');
    setEditor({ type, id: crypto.randomUUID() });
  }

  function refresh() {
    setLoading(true);
    setEditor(null);
    setReload(value => value + 1);
  }

  async function run(action: () => Promise<void>) {
    if (readOnly || saving.current) return;
    saving.current = true;
    setBusy(true);
    setFormError('');
    try {
      await action();
    } catch (failure) {
      setFormError((failure as { message?: string }).message ?? 'Unable to save payroll.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!employee || !editor) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '');
    await run(async () => {
      if (editor.type === 'rate') {
        const { error: failure } = await supabase.rpc('set_employee_monthly_salary', {
          p_employee: employee.employee_id, p_amount: Number(value('amount')),
        });
        if (failure) throw failure;
        refresh();
      } else if (editor.type === 'entry') {
        const { error: failure } = await supabase.rpc('record_employee_payroll_entry', {
          p_id: editor.id, p_employee: employee.employee_id, p_date: value('date'),
          p_kind: kind, p_amount: Number(value('amount')), p_loan: value('loan') || null,
          p_first_due_month: value('firstDue') ? value('firstDue') + '-01' : null,
          p_installment: value('installment') ? Number(value('installment')) : null, p_note: value('note'),
        });
        if (failure) throw failure;
        if (value('date').slice(0, 7) !== month) setMonth(value('date').slice(0, 7));
        refresh();
      } else {
        const values: Draft = {
          p_employee: employee.employee_id, p_month: month + '-01', p_gross: Number(value('amount')),
          p_other_deductions: Number(value('deductions')), p_advance_deduction: Number(value('recover')),
          p_note: value('note'),
        };
        const { data, error: failure } = await supabase.rpc('post_employee_payroll', { ...values, p_preview: true });
        if (failure) throw failure;
        setDraft(values);
        setPreview({ values, net_salary: data.net_salary, loan_deduction: data.loan_deduction });
      }
    });
  }

  function postPayroll() {
    if (!preview) return;
    void run(async () => {
      const { error: failure } = await supabase.rpc('post_employee_payroll', {
        ...preview.values, p_preview: false, p_expected_loan_deduction: preview.loan_deduction,
      });
      if (failure) throw failure;
      refresh();
    });
  }

  const isLoan = kind === 'loan' || kind === 'opening_loan';
  const entryDate = month === today().slice(0, 7) ? today() : monthEnd;

  return (
    <section className="mx-auto max-w-6xl space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-semibold">Payroll</h1>
        <div className="flex flex-wrap items-end gap-2">
          <Label className="grid gap-1.5">Month
            <Input type="month" value={month} max={today().slice(0, 7)} onChange={event => {
              const value = event.target.value;
              if (!/^\d{4}-\d{2}$/.test(value) || value > today().slice(0, 7) || value === month) return;
              setLoading(true);
              page.goToPage(1);
              reportPage.goToPage(1);
              setMonth(value);
            }} />
          </Label>
          <Button variant="outline" onClick={() => void exportMonthly(month, rows, readOnly)} disabled={loading || !!error || !rows.length}>
            {readOnly ? 'Download Excel' : 'Export monthly CSV'}
          </Button>
        </div>
      </header>
      {loading ? <p role="status">Loading payroll…</p> : error ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-destructive">{error}</p>
          <Button variant="outline" onClick={() => setReload(value => value + 1)}>Retry</Button>
        </div>
      ) : (
        <>
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <CardTitle>Monthly payroll</CardTitle>
              <p className="text-sm font-medium">{money(payable)} salary payable</p>
            </CardHeader>
            <CardContent className="space-y-3">
              {!rows.length ? <p className="text-sm text-muted-foreground">No employees for this month.</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full whitespace-nowrap text-left text-sm">
                    <thead className="bg-muted"><tr>
                      {['Employee', 'Present / absent', 'Net salary posted', 'Salary paid', 'Salary payable'].map(label =>
                        <th scope="col" className="p-2" key={label}>{label}</th>)}
                    </tr></thead>
                    <tbody>{reportPage.currentData.map(row => (
                      <tr key={row.employee_id} className="border-b">
                        <td className="p-2"><Button size="sm" variant="link" className="h-auto p-0"
                          onClick={() => { setSelectedId(row.employee_id); page.goToPage(1); }}>
                          {row.name}
                        </Button></td>
                        <td className="p-2">{row.present_days} / {row.absent_days}</td>
                        <td className="p-2">{row.payroll ? money(row.payroll.net_salary) : 'Unposted'}</td>
                        <td className="p-2">{money(row.salary_paid)}</td>
                        <td className="p-2">{money(row.salary_payable)}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
              <DashboardPagination page={reportPage} />
            </CardContent>
          </Card>
          {employee && <Card>
            <CardHeader className="gap-3">
              <CardTitle>Employee ledger</CardTitle>
              <div className="flex flex-wrap items-end justify-between gap-3">
                <Label className="grid gap-1.5">Employee
                  <select className={nativeSelect} value={selectedId} onChange={event => {
                    setSelectedId(event.target.value);
                    page.goToPage(1);
                  }}>
                    {rows.map(row => <option key={row.employee_id} value={row.employee_id}>{row.name}</option>)}
                  </select>
                </Label>
                {!readOnly && <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={() => open('rate')} disabled={!employee.is_active}>Set salary</Button>
                  <Button variant="outline" onClick={() => open('entry')}>Record entry</Button>
                  <Button onClick={() => open('post')} disabled={!!employee.payroll}>Post payroll</Button>
                </div>}
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {([
                  ['Monthly salary rate', employee.monthly_salary],
                  ['Salary payable', employee.salary_payable],
                  ['Advances outstanding', employee.advance_outstanding],
                  ['Loans outstanding', employee.loan_outstanding],
                ] as const).map(([label, value]) => <div className="rounded-md bg-muted/50 p-3" key={label}>
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="font-semibold tabular-nums">{value == null ? 'Unset' : money(value)}</dd>
                </div>)}
              </dl>
              <details className="text-sm">
                <summary className="cursor-pointer font-medium">Opening balances and salary breakdown</summary>
                <ul className="mt-2 grid gap-1 sm:grid-cols-2">
                  <li>Opening salary payable {money(employee.opening_salary)}</li>
                  <li>Opening advances {money(employee.opening_advance)}</li>
                  <li>Opening loans {money(employee.opening_loan)}</li>
                  {employee.payroll && <>
                    <li>Gross salary {money(employee.payroll.gross_salary)}</li>
                    <li>Advance deduction {money(employee.payroll.advance_deduction)}</li>
                    <li>Loan deduction {money(employee.payroll.loan_deduction)}</li>
                    <li>Other deductions {money(employee.payroll.other_deductions)}{employee.payroll.deduction_note && ' · ' + employee.payroll.deduction_note}</li>
                  </>}
                </ul>
              </details>
              {!!employee.loans.length && <details className="text-sm">
                <summary className="cursor-pointer font-medium">Loan repayment schedules</summary>
                <ul className="mt-2 divide-y">
                  {employee.loans.map(loan => <li key={loan.id} className="py-2">
                    <strong>{loan.issued_on} · {money(loan.principal)}</strong>
                    <p>{money(loan.monthly_installment)} per month from {loan.first_due_month.slice(0, 7)} · {money(loan.balance)} outstanding · {money(loan.due)} due</p>
                  </li>)}
                </ul>
              </details>}
              <h3 className="font-semibold">Activity and payment history</h3>
              {ledgerLoading ? <p role="status">Loading entries…</p> : ledgerError ? (
                <p role="alert" className="text-sm text-destructive">{ledgerError}</p>
              ) : !ledger.length ? <p className="text-sm text-muted-foreground">No entries for this month.</p> : (
                <ul className="divide-y">
                  {page.currentData.map(entry => <li key={entry.id} className="flex flex-wrap justify-between gap-2 py-3 text-sm">
                    <div>
                      <p className="font-medium">{entryLabels[entry.kind]}</p>
                      <p className="text-muted-foreground">
                        {entry.entry_date}{entry.expense_id ? ' · Expense #' + entry.expense_id : ''}
                        {entry.income_id ? ' · Income #' + entry.income_id : ''}
                        {entry.note ? ' · ' + entry.note : ''}
                      </p>
                    </div>
                    <span className="tabular-nums">{money(entry.amount)}</span>
                  </li>)}
                </ul>
              )}
              <DashboardPagination page={page} />
            </CardContent>
          </Card>}
        </>
      )}
      {!readOnly && <Dialog open={!!editor} onOpenChange={openNow => { if (!openNow && !saving.current) setEditor(null); }}>
        {editor && employee && <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editor.type === 'rate' ? 'Set monthly salary' : editor.type === 'entry' ? 'Record payroll entry' : 'Post monthly payroll'}</DialogTitle>
            <DialogDescription>{employee.name}{editor.type === 'post' ? ' · ' + month : ''}</DialogDescription>
          </DialogHeader>
          {preview ? (
            <div className="space-y-3">
              <dl className="grid grid-cols-2 gap-y-2 text-sm">
                <dt>Gross salary</dt><dd>{money(preview.values.p_gross)}</dd>
                <dt>Other deductions</dt><dd>{money(preview.values.p_other_deductions)}</dd>
                <dt>Advance deduction</dt><dd>{money(preview.values.p_advance_deduction)}</dd>
                <dt>Scheduled loan deduction</dt><dd>{money(preview.loan_deduction)}</dd>
                <dt className="font-semibold">Net salary to post</dt><dd className="font-semibold">{money(preview.net_salary)}</dd>
              </dl>
              {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => { setFormError(''); setPreview(null); }} disabled={busy}>Back</Button>
                <Button onClick={postPayroll} disabled={busy || monthEnd > today()}>Confirm payroll</Button>
              </div>
            </div>
          ) : <form data-confirm-action={editor.type === 'rate' ? 'Save monthly salary' : editor.type === 'entry' ? 'Save payroll entry' : undefined} onSubmit={submit} className="space-y-4">
            <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
              {editor.type === 'entry' && <>
                <Label className="grid gap-1.5 sm:col-span-2">Entry type
                  <select className={nativeSelect} value={kind} onChange={event => setKind(event.target.value as EntryKind)}>
                    {entryKinds.map(option => <option key={option} value={option}>{entryLabels[option]}</option>)}
                  </select>
                </Label>
                <Label className="grid gap-1.5">Date
                  <Input name="date" type="date" max={today()} defaultValue={entryDate} required />
                </Label>
              </>}
              <Label className="grid gap-1.5">{editor.type === 'post' ? 'Gross salary (Rs)' : 'Amount (Rs)'}
                <Input key={editor.type + kind} name="amount" {...amountProps} min={editor.type === 'entry' ? '0.01' : '0'}
                  defaultValue={editor.type === 'entry' ? '' : draft?.p_gross ?? employee.monthly_salary ?? ''} />
              </Label>
              {editor.type === 'entry' && isLoan && <>
                <Label className="grid gap-1.5">First repayment month
                  <Input name="firstDue" type="month" required />
                </Label>
                <Label className="grid gap-1.5">Monthly installment (Rs)
                  <Input name="installment" {...amountProps} min="0.01" />
                </Label>
              </>}
              {editor.type === 'entry' && kind === 'loan_repayment' && (
                <Label className="grid gap-1.5 sm:col-span-2">Loan
                  <select name="loan" className={nativeSelect} defaultValue="" required>
                    <option value="" disabled>Select outstanding loan</option>
                    {employee.loans.filter(loan => loan.balance > 0).map(loan =>
                      <option key={loan.id} value={loan.id}>{loan.issued_on} · {money(loan.balance)} outstanding</option>)}
                  </select>
                </Label>
              )}
              {editor.type === 'post' && <>
                <Label className="grid gap-1.5">Recover advance (Rs)
                  <Input name="recover" {...amountProps} max={employee.advance_outstanding}
                    defaultValue={draft?.p_advance_deduction ?? 0} />
                </Label>
                <Label className="grid gap-1.5">Other deductions (Rs)
                  <Input name="deductions" {...amountProps} defaultValue={draft?.p_other_deductions ?? 0} />
                </Label>
              </>}
              {editor.type !== 'rate' && <Label className="grid gap-1.5 sm:col-span-2">
                {editor.type === 'post' ? 'Reason for other deductions' : 'Notes'}
                <Input name="note" defaultValue={draft?.p_note} />
              </Label>}
            </fieldset>
            {editor.type === 'entry' && !kind.startsWith('opening_') && (
              <p className="text-sm text-muted-foreground">This cash entry is linked to the finance records.</p>
            )}
            {editor.type === 'post' && monthEnd > today() && (
              <p className="text-sm text-muted-foreground">Payroll can be posted from {monthEnd}.</p>
            )}
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
            <Button type="submit" disabled={busy}>{busy ? 'Working…' : editor.type === 'post' ? 'Preview payroll' : 'Save'}</Button>
          </form>}
        </DialogContent>}
      </Dialog>}
    </section>
  );
}
