import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatCash } from '@/lib/dailyCashWorksheet';

export type OpeningCashier = { cashier_id: string; cashier: string };
export type CashDistribution = {
  deposit: number;
  opening_date: string;
  allocations: (OpeningCashier & { amount: number })[];
};

export function NextDayCashDistribution({ date, confirmedCash, staff, saved, closed, busy, onSave }: {
  date: string;
  confirmedCash: number | null;
  staff: OpeningCashier[];
  saved: CashDistribution | null;
  closed: boolean;
  busy: boolean;
  onSave: (deposit: number, allocations: Record<string, number>) => void;
}) {
  const [deposit, setDeposit] = useState(saved ? String(saved.deposit) : '');
  const [allocations, setAllocations] = useState<Record<string, string>>(() =>
    Object.fromEntries((saved?.allocations ?? []).map(row => [row.cashier_id, String(row.amount)])),
  );
  const cashiers = [...staff, ...(saved?.allocations ?? []).filter(row => !staff.some(person => person.cashier_id === row.cashier_id))];
  const nextDate = new Date(date + 'T00:00:00Z');
  nextDate.setUTCDate(nextDate.getUTCDate() + 1);
  const openingDate = saved?.opening_date ?? nextDate.toISOString().slice(0, 10);
  const entered = Object.entries(allocations).filter(([, amount]) => amount !== '');
  const validMoney = (amount: string, max: number) =>
    /^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(amount) && Number(amount) <= max;
  const amountsValid = validMoney(deposit, 999999999999.99) && entered.every(([, amount]) => validMoney(amount, 9999999999.99));
  const allocatedCents = entered.reduce((sum, [, amount]) => sum + Math.round(Number(amount) * 100), 0);
  const remaining = confirmedCash === null ? null
    : (Math.round(confirmedCash * 100) - Math.round(Number(deposit || 0) * 100) - allocatedCents) / 100;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !amountsValid || remaining !== 0) return;
    onSave(Number(deposit), Object.fromEntries(entered.map(([id, value]) => [id, Number(value)])));
  }

  return (
    <Card>
      <CardHeader><CardTitle>Deposit and next-day opening cash</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {closed ? saved && <>
          <p>Deposit <strong>{formatCash(saved.deposit)}</strong></p>
          {saved.allocations.length > 0 && <>
            <p className="font-medium">Opening cash for {openingDate}</p>
            <ul className="divide-y text-sm">
              {saved.allocations.map(row => <li key={row.cashier_id} className="flex justify-between gap-3 py-2">
                <span>{row.cashier}</span><strong>{formatCash(row.amount)}</strong>
              </li>)}
            </ul>
          </>}
        </> : confirmedCash === null ? <p className="text-sm text-muted-foreground">Confirm every drawer before assigning the cash.</p> : (
          <form data-confirm-action="Save cash allocation" data-confirm-description="This records the deposit and the cash assigned for the next opening." onSubmit={save} className="space-y-4">
            <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
              <Label className="grid max-w-xs gap-1.5">Deposit amount (Rs)
                <Input value={deposit} onChange={event => setDeposit(event.target.value)} disabled={busy}
                  type="number" inputMode="decimal" min="0" max="999999999999.99" step="0.01" required />
              </Label>
              <div className="text-sm"><p>Confirmed cash</p><strong>{formatCash(confirmedCash)}</strong></div>
              <div className="text-sm" aria-live="polite">
                <p>{remaining !== null && remaining < 0 ? 'Over allocated' : 'Cash left to assign'}</p>
                <strong>{remaining === null ? 'Unrecorded' : formatCash(Math.abs(remaining))}</strong>
              </div>
            </div>
            {cashiers.length > 0 && <fieldset className="space-y-2" disabled={busy}>
              <legend className="font-semibold">Opening cash for {openingDate}</legend>
              <p className="text-sm text-muted-foreground">Leave the amount blank for staff who have no assignment.</p>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {cashiers.map(person => <Label key={person.cashier_id} className="grid gap-1.5">{person.cashier}
                  <Input value={allocations[person.cashier_id] ?? ''} type="number" inputMode="decimal"
                    min="0" max="9999999999.99" step="0.01" aria-label={person.cashier + ' opening cash'}
                    onChange={event => {
                      const value = event.target.value;
                      setAllocations(previous => ({ ...previous, [person.cashier_id]: value }));
                    }} />
                </Label>)}
              </div>
            </fieldset>}
            <Button type="submit" disabled={busy || !amountsValid || remaining !== 0}>Save deposit and opening amounts</Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
