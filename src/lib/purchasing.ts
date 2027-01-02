export async function readAllPurchasingRows<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
) {
  const rows: T[] = [];
  for (let from = 0; ; from += 200) {
    const { data, error } = await fetchPage(from, from + 199);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < 200) return rows;
  }
}

export const purchasingToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Colombo' }).format(new Date());

const currency = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const purchaseMoney = (cents: bigint) => `Rs ${currency.format(Number(cents) / 100)}`;

export function purchaseDecimal(value: string, places: number) {
  const match = /^(\d*)(?:\.(\d*))?$/.exec(value.trim());
  if (!match || (!match[1] && !match[2]) || (match[2]?.length ?? 0) > places) return null;
  return BigInt(match[1] + (match[2] ?? '').padEnd(places, '0'));
}

export const defaultPurchaseVatRate = 18n;

export function purchaseAmount(amount: bigint, places: 2 | 3 = 2) {
  const digits = amount.toString().padStart(places + 1, '0');
  return digits.slice(0, -places) + '.' + digits.slice(-places);
}

type PurchaseAmountInput = { quantity: string; unitCost: string; discount: string; vat: string; lineTotal?: string };
const roundedDivision = (amount: bigint, divisor: bigint) => (amount + divisor / 2n) / divisor;

export function purchaseUnitPrice(lineTotal: bigint, quantity: bigint) {
  return roundedDivision(lineTotal * 10n, quantity);
}

export function purchaseLineTotal(
  unitCost: bigint, quantity: bigint, costIncludesVat: boolean, totalIncludesVat: boolean,
) {
  const vatFactor = 100n + defaultPurchaseVatRate;
  const numerator = totalIncludesVat ? vatFactor : 100n;
  const denominator = costIncludesVat ? vatFactor : 100n;
  return roundedDivision(unitCost * quantity * numerator, 10n * denominator);
}

export function purchaseVat(amount: bigint, pricesIncludeVat: boolean) {
  const divisor = pricesIncludeVat ? 100n + defaultPurchaseVatRate : 100n;
  return roundedDivision(amount * defaultPurchaseVatRate, divisor);
}

export function purchaseInvoiceAmounts(
  lines: readonly PurchaseAmountInput[], invoiceDiscount: bigint, otherCosts: bigint, pricesIncludeVat = false,
) {
  const details = lines.map(line => {
    const quantity = purchaseDecimal(line.quantity, 0) ?? 0n;
    const unitCost = purchaseDecimal(line.unitCost, 3) ?? 0n;
    const discount = purchaseDecimal(line.discount || '0', 2) ?? 0n;
    const gross = line.lineTotal === undefined
      ? roundedDivision(quantity * unitCost, 10n)
      : purchaseDecimal(line.lineTotal, 2) ?? 0n;
    const lineDiscount = roundedDivision(gross * discount, 10000n);
    return { gross, lineDiscount, net: gross - lineDiscount };
  });
  const gross = details.reduce((sum, line) => sum + line.gross, 0n);
  const discounts = details.reduce((sum, line) => sum + line.lineDiscount, 0n);
  const lineSubtotal = gross - discounts;
  const canAllocate = lineSubtotal > 0n && invoiceDiscount <= lineSubtotal;
  let running = 0n;
  let previousDiscount = 0n;
  let previousCost = 0n;
  const rows = details.map((line, index) => {
    let amount = line.net;
    if (canAllocate) {
      // Match the GRN's cumulative rounding so the VAT basis agrees with the saved line amount.
      running += line.net;
      const discount = roundedDivision(invoiceDiscount * running, lineSubtotal);
      const cost = roundedDivision(otherCosts * running, lineSubtotal);
      amount += cost - previousCost - (discount - previousDiscount);
      previousDiscount = discount;
      previousCost = cost;
    }
    const vatBasis = amount > 0n ? amount : 0n;
    const defaultVat = purchaseVat(vatBasis, pricesIncludeVat);
    const vat = lines[index].vat.trim() ? purchaseDecimal(lines[index].vat, 2) ?? 0n : defaultVat;
    return { net: pricesIncludeVat ? amount - vat : amount, defaultVat, vat, lineSubtotal: line.net };
  });
  const adjustedSubtotal = lineSubtotal - invoiceDiscount + otherCosts;
  const vat = rows.reduce((sum, line) => sum + line.vat, 0n);
  const net = pricesIncludeVat ? adjustedSubtotal - vat : adjustedSubtotal;
  return { gross, discounts, lineSubtotal, net, vat, payable: net + vat, rows };
}
