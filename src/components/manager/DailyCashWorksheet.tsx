import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

import { cashWorksheetRows, formatCash, type CashDrawer } from '@/lib/dailyCashWorksheet';

type PayIn = { coins: number; notes: number; total: number };

export function DailyCashWorksheet({ drawers, payIns }: {
  drawers: CashDrawer[]; payIns: Record<string, PayIn> | null | undefined;
}) {
  const sheet = cashWorksheetRows(drawers);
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
        </>}
      </CardContent>
    </Card>
  );
}
