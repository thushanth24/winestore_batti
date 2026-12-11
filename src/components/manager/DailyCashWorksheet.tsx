import type { FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { cashWorksheetRows, formatCash, type CashDrawer } from '@/lib/dailyCashWorksheet';

type PayIn = { coins: number; notes: number; total: number };

export function DailyCashWorksheet({ drawers, payIns, closed, busy, onSave }: {
  drawers: CashDrawer[]; payIns: Record<string, PayIn> | null | undefined;
  closed: boolean; busy: boolean; onSave: (amounts: Record<string, number>) => void;
}) {
  const sheet = cashWorksheetRows(drawers);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onSave(Object.fromEntries(drawers.map(drawer => [drawer.id, Number(form.get(drawer.id))])));
  }
  return (
    <Card>
      <CardHeader><CardTitle>Daily cash worksheet</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {!drawers.length ? <p>No drawer sessions for this date.</p> : <>
          <div className="overflow-x-auto rounded-md border">
            <table aria-label="Cash count by denomination and drawer" className="w-full text-sm">
              <thead className="bg-muted"><tr>
                <th scope="col" className="p-2 text-left">Denomination</th>
                {drawers.map(drawer => <th scope="col" key={drawer.id} className="whitespace-nowrap p-2 text-right">{drawer.counter} · {drawer.cashier}</th>)}
                <th scope="col" className="p-2 text-right">Total count</th>
                <th scope="col" className="p-2 text-right">Amount</th>
              </tr></thead>
              <tbody>{sheet.denominations.map(row => <tr key={row.value} className="border-t">
                <th scope="row" className="p-2 text-left font-medium">Rs {row.value}</th>
                {row.quantities.map((quantity, index) => <td key={drawers[index].id} className="p-2 text-right">{quantity ?? '—'}</td>)}
                <td className="p-2 text-right">{sheet.total === null ? '—' : row.quantity}</td>
                <td className="whitespace-nowrap p-2 text-right">{sheet.total === null ? '—' : formatCash(row.amount)}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <p className="text-sm">
            {sheet.complete ? 'Counted cash' : 'Cash counted so far'} {formatCash(sheet.total)} · Coins {formatCash(sheet.coins)} · Should be {formatCash(sheet.expected)}
            {sheet.difference !== null && <> · {sheet.difference < 0 ? 'Short' : sheet.difference > 0 ? 'Excess' : 'Balanced'} {formatCash(Math.abs(sheet.difference))}</>}
          </p>
          {payIns && <ul className="space-y-1 text-sm">{drawers.map(drawer => {
            const payIn = payIns[drawer.id];
            return payIn && <li key={drawer.id}>{drawer.counter} · {drawer.cashier} · Pay-in {formatCash(payIn.total)}</li>;
          })}</ul>}
          {!closed && sheet.complete && <form onSubmit={submit} className="space-y-3">
            <p className="text-sm text-muted-foreground">Pay-in includes counted coins at Rs 10 and below plus the notes you set aside. The rest goes to safe cash.</p>
            <div className="flex flex-wrap items-end gap-3">
              {drawers.map(drawer => <Label className="grid gap-1" key={drawer.id}>
                {drawer.counter} · {drawer.cashier} pay-in notes (Rs)
                <Input name={drawer.id} type="number" required min="0" step="0.01" defaultValue={payIns?.[drawer.id]?.notes ?? 0} />
              </Label>)}
              <Button type="submit" disabled={busy}>Calculate and save pay-in</Button>
            </div>
          </form>}
        </>}
      </CardContent>
    </Card>
  );
}
