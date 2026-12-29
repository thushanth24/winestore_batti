export const cashDenominations = ['5000', '2000', '1000', '500', '100', '50', '20', '10', '5', '2', '1'];
const legacyCashDenominations = ['0.50', '0.25', '0.10', '0.05', '0.02', '0.01'];
const denominationCents = (value: string) => Math.round(Number(value) * 100);

export const formatCash = (amount: number | null) => amount === null ? 'Unrecorded'
  : `Rs ${amount.toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function parseCashCount(entries: Record<string, string>, previousCounts?: Record<string, number> | null) {
  const filled = cashDenominations.filter(value => (entries[value] ?? '') !== '');
  if (filled.some(value => !/^[0-9]{1,7}$/.test(entries[value]))) return null;
  const counts = Object.fromEntries(filled.map(value => [value, Number(entries[value])]));

  // Keep already recorded fractional coins when management reviews an older count.
  for (const value of legacyCashDenominations) {
    const count = previousCounts?.[value];
    if (count !== undefined) counts[value] = count;
  }
  const rows = Object.entries(counts);
  if (!rows.length) return null;
  const cents = rows.reduce((sum, [value, count]) => sum + denominationCents(value) * count, 0);
  return { counts, total: cents / 100 };
}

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
  const legacyCoinAmount = legacyCashDenominations.reduce((cents, value) =>
    cents + denominationCents(value) * counted.reduce((quantity, drawer) => quantity + (drawer.counts?.[value] ?? 0), 0),
  0) / 100;
  const total = counted.length ? sum([...denominations.map(row => row.amount), legacyCoinAmount]) : null;
  return { denominations, complete, expected, total,
    coins: counted.length ? sum([...denominations.filter(row => row.value <= 10).map(row => row.amount), legacyCoinAmount]) : null,
    difference: complete && total !== null && expected !== null ? sum([total, -expected]) : null,
  };
}
