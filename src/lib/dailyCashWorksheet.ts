export const cashDenominations = ['5000', '2000', '1000', '500', '100', '50', '20', '10', '5', '2', '1', '0.50', '0.25', '0.10', '0.05', '0.02', '0.01'];
export const formatCash = (amount: number | null) => amount === null ? 'Unrecorded'
  : `Rs ${amount.toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export type CashDrawer = {
  id: string; counter: string; cashier: string; closed_at: string | null;
  counts: Record<string, number> | null; counted_cash: number | null; expected_cash: number | null;
};
export function cashWorksheetRows(drawers: CashDrawer[]) {
  const counted = drawers.filter(drawer => drawer.counts !== null);
  const denominations = cashDenominations.map(value => {
    const quantities = drawers.map(drawer => drawer.counts ? drawer.counts[value] ?? 0 : null);
    const quantity = quantities.reduce<number>((sum, count) => sum + (count ?? 0), 0);
    return { value: Number(value), quantities, quantity, amount: Math.round(Number(value) * quantity * 100) / 100 };
  });
  const sum = (amounts: number[]) => Math.round(amounts.reduce((total, amount) => total + amount, 0) * 100) / 100;
  const complete = drawers.length > 0 && counted.length === drawers.length && drawers.every(drawer => drawer.closed_at);
  const expected = drawers.length && drawers.every(drawer => drawer.expected_cash !== null)
    ? sum(drawers.map(drawer => drawer.expected_cash ?? 0)) : null;
  const total = counted.length ? sum(denominations.map(row => row.amount)) : null;
  return { denominations, complete, expected, total,
    coins: counted.length ? sum(denominations.filter(row => row.value <= 10).map(row => row.amount)) : null,
    difference: complete && total !== null && expected !== null ? sum([total, -expected]) : null,
  };
}
