import { useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';
import { formatCash } from '@/lib/dailyCashWorksheet';

type Ledger = {
  opening: number;
  categories: string[];
  rows: { id: string; entry_date: string; description: string; kind: string; amount: number; balance: number }[];
};

const defaultCategories = [
  'PRINTING & STATIONARY', 'PETROL & TRANSPORT', 'MESS', 'GIFTS', 'EXCESS/SHORT/DAMAGE',
  'CREDIT CUSTOMERS', 'SALES', 'SALARY', 'PURCHASE', 'PACKING MATERIALS', 'SUNDRY',
];

export function ManagerCashLedger({ today, businessDate, readOnly = false }: { today: string; businessDate: string; readOnly?: boolean }) {
  const [category, setCategory] = useState('');
  const [from, setFrom] = useState(businessDate.slice(0, 7) + '-01');
  const [to, setTo] = useState(businessDate);
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [categories, setCategories] = useState(defaultCategories);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef<string | null>(null);

  async function load() {
    const { data, error: failure } = await supabase.rpc('get_manager_cash_ledger', {
      p_category: category, p_from: from, p_to: to,
    });
    if (failure) throw failure;
    const result = data as Ledger;
    setLedger(result);
    setCategories([...new Set([...defaultCategories, ...result.categories])].sort());
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError((failure as { message?: string }).message ?? 'The ledger request could not be completed.');
    } finally {
      setBusy(false);
    }
  }

  function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const id = requestId.current ?? crypto.randomUUID();
    requestId.current = id;
    void run(async () => {
      const { error: failure } = await supabase.rpc('record_manager_cash_ledger', {
        p_id: id, p_date: values.get('date'), p_category: category, p_description: values.get('description'),
        p_kind: values.get('kind'), p_amount: Number(values.get('amount')),
      });
      if (failure) throw failure;
      requestId.current = null;
      form.reset();
      await load();
    });
  }

  function download() {
    if (!ledger) return;
    void run(async () => {
      const xlsx = await import('xlsx');
      const rows = [
        ['Category', category.trim().toUpperCase()], ['Date', from, 'To', to],
        ['Date', 'Category', 'Description', 'Credit/Debit', 'Debit', 'Credit', 'Balance'],
        ['', '', 'Brought forward', '', '', '', ledger.opening],
        ...ledger.rows.map(row => [
          row.entry_date, category.trim().toUpperCase(), row.description, row.kind.toUpperCase(),
          row.kind === 'debit' ? row.amount : '', row.kind === 'credit' ? row.amount : '', row.balance,
        ]),
      ];
      const workbook = xlsx.utils.book_new();
      const sheet = xlsx.utils.aoa_to_sheet(rows);
      sheet['!cols'] = [{ wch: 14 }, { wch: 26 }, { wch: 36 }, { wch: 15 }, { wch: 14 }, { wch: 14 }, { wch: 14 }];
      xlsx.utils.book_append_sheet(workbook, sheet, 'LEDGER BOOK');
      xlsx.writeFile(workbook, `cash-ledger-${from}-to-${to}.xlsx`);
    });
  }

  return (
    <Card>
      <CardHeader><CardTitle>Cash ledger book</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); void run(load); }}>
          <Label className="grid gap-1">Category
            <Input list="cash-ledger-categories" required maxLength={80} value={category} disabled={busy}
              onChange={event => { setCategory(event.target.value); setLedger(null); requestId.current = null; }} />
          </Label>
          <datalist id="cash-ledger-categories">{categories.map(name => <option key={name} value={name} />)}</datalist>
          <Label className="grid gap-1">From
            <Input type="date" required max={to} value={from} disabled={busy}
              onChange={event => { setFrom(event.target.value); setLedger(null); }} />
          </Label>
          <Label className="grid gap-1">To
            <Input type="date" required min={from} max={today} value={to} disabled={busy}
              onChange={event => { setTo(event.target.value); setLedger(null); }} />
          </Label>
          <Button disabled={busy || !category.trim()} type="submit">View ledger</Button>
          <Button disabled={busy || !ledger} type="button" variant="outline" onClick={download}>Download ledger Excel</Button>
        </form>
        {!readOnly && <form data-confirm-action="Save ledger entry" onSubmit={record} onChange={() => { requestId.current = null; }}>
          <fieldset disabled={busy || !category.trim()} className="flex flex-wrap items-end gap-3">
            <Label className="grid gap-1">Entry date<Input name="date" type="date" required defaultValue={businessDate} max={today} /></Label>
            <Label className="grid gap-1">Entry type
              <select name="kind" className="h-10 rounded-md border bg-background px-3" defaultValue="debit">
                <option value="debit">Debit</option><option value="credit">Credit</option><option value="opening">Opening balance</option>
              </select>
            </Label>
            <Label className="grid gap-1">Description<Input name="description" required maxLength={300} /></Label>
            <Label className="grid gap-1">Amount (Rs)<Input name="amount" type="number" required step="0.01" /></Label>
            <Button type="submit">Record ledger entry</Button>
          </fieldset>
        </form>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {ledger && <div className="overflow-x-auto rounded-md border">
          <table aria-label="Category cash ledger" className="w-full text-sm">
            <thead className="bg-muted"><tr>{['Date', 'Description', 'Debit', 'Credit', 'Balance'].map(label => (
              <th key={label} scope="col" className="p-2 text-left">{label}</th>
            ))}</tr></thead>
            <tbody>
              <tr><td className="p-2">{from}</td><th scope="row" className="p-2 text-left">Brought forward</th><td /><td /><td className="p-2">{formatCash(ledger.opening)}</td></tr>
              {ledger.rows.map(row => <tr key={row.id} className="border-t">
                <td className="whitespace-nowrap p-2">{row.entry_date}</td>
                <th scope="row" className="p-2 text-left font-normal">{row.kind === 'opening' ? 'Opening balance · ' : ''}{row.description}</th>
                <td className="whitespace-nowrap p-2">{row.kind === 'debit' ? formatCash(row.amount) : '—'}</td>
                <td className="whitespace-nowrap p-2">{row.kind === 'credit' ? formatCash(row.amount) : '—'}</td>
                <td className="whitespace-nowrap p-2">{formatCash(row.balance)}</td>
              </tr>)}
            </tbody>
          </table>
        </div>}
      </CardContent>
    </Card>
  );
}
