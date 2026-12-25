import { Fragment } from 'react';
import { Barcode, Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { posCardTerminalLabels } from '@/lib/posCardTerminals';

export interface RegisterLine {
  key: string;
  code: string;
  name: string;
  kind: 'sale' | 'return' | 'damage' | 'bottle';
  quantity: number;
  unitPrice: number;
  bottleUnitPrice?: number;
}

export interface RegisterReceipt {
  id: string;
  billReference?: string;
  date: string;
  synced: boolean;
  lines: RegisterLine[];
  payments: { method: string; amount: number }[];
  discount: number;
  total: number;
  cashTendered: number | null;
  customer: string | null;
}

export const formatRegisterMoney = (value: number) =>
  value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const lineAmount = (line: RegisterLine) =>
  (line.kind === 'return' || line.kind === 'bottle' ? -1 : 1) * line.unitPrice * line.quantity;

const kindLabels = { sale: 'Sale', return: 'Return', damage: 'Damage', bottle: 'Empty bottles' };
const adjustmentColors = {
  return: 'bg-amber-100 text-amber-900',
  damage: 'bg-rose-100 text-rose-900',
  bottle: 'bg-teal-100 text-teal-900',
};

export function RegisterBillTable({
  lines, selectedKey, onSelect, onAdjust, emptyMessage, busy, discount,
}: {
  lines: RegisterLine[];
  selectedKey: string | null;
  onSelect: (line: RegisterLine) => void;
  onAdjust?: (line: RegisterLine, delta: number) => void;
  emptyMessage: string;
  busy: boolean;
  discount?: { amount: number; percentage?: number };
}) {
  return (
    <div className="min-h-48 max-h-[50dvh] flex-1 overflow-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 lg:max-h-none" role="region" aria-label="Bill items" tabIndex={0}>
      <table className="w-full text-left text-sm">
        <thead className="sticky top-0 z-10 bg-indigo-50 text-xs font-semibold text-indigo-950 shadow-[0_1px_0_#e0e7ff]">
          <tr>
            <th scope="col" className="hidden px-4 py-2.5 sm:table-cell">#</th>
            <th scope="col" className="hidden px-2 py-2.5 md:table-cell">Item code</th>
            <th scope="col" className="px-3 py-2.5">Description</th>
            <th scope="col" className="hidden px-2 py-2.5 text-right sm:table-cell">Unit price</th>
            <th scope="col" className="px-2 py-2.5 text-center">Qty</th>
            <th scope="col" className="px-3 py-2.5 text-right sm:pr-4">Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 text-slate-800">
          {lines.map((line, index) => {
            const key = line.kind + ':' + line.key;
            const selected = key === selectedKey;
            return (
              <Fragment key={key}>
                <tr className={selected ? 'bg-indigo-50/90' : 'even:bg-slate-50/50 hover:bg-slate-50'}>
                  <td className="hidden px-4 py-2 tabular-nums text-slate-500 sm:table-cell">{index + 1}</td>
                  <td className="hidden max-w-40 break-all px-2 py-2 font-mono text-xs text-slate-600 md:table-cell">{line.code || '—'}</td>
                  <td className="px-3 py-2">
                    {onAdjust ? (
                      <button type="button" className={`text-left font-semibold underline-offset-4 hover:underline focus-visible:underline ${selected ? 'text-indigo-800' : 'text-slate-900'}`} aria-pressed={selected} onClick={() => onSelect(line)} disabled={busy}>
                        {line.name}
                      </button>
                    ) : <span className="font-semibold">{line.name}</span>}
                    {line.kind !== 'sale' && <span className={`mt-0.5 block w-fit rounded-full px-2 py-0.5 text-xs font-medium ${adjustmentColors[line.kind]}`}>{kindLabels[line.kind]}</span>}
                    <span className="block text-xs tabular-nums text-slate-500 sm:hidden">Rs {formatRegisterMoney(line.unitPrice)} each</span>
                  </td>
                  <td className="hidden whitespace-nowrap p-2 text-right tabular-nums sm:table-cell">{formatRegisterMoney(line.unitPrice)}</td>
                  <td className="p-2 text-center tabular-nums">
                    <div className="inline-flex items-center gap-1.5">
                      {onAdjust && <Button size="icon" type="button" variant="outline" className="h-9 w-9 rounded-lg border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-950" disabled={busy} aria-label={'Decrease ' + line.name} onClick={() => onAdjust(line, -1)}><Minus className="h-4 w-4" /></Button>}
                      <span className="min-w-4 font-semibold">{line.quantity}</span>
                      {onAdjust && <Button size="icon" type="button" variant="outline" className="h-9 w-9 rounded-lg border-teal-200 bg-teal-50 text-teal-800 hover:border-teal-400 hover:bg-teal-100 hover:text-teal-950" disabled={busy} aria-label={'Increase ' + line.name} onClick={() => onAdjust(line, 1)}><Plus className="h-4 w-4" /></Button>}
                    </div>
                  </td>
                  <td className={`whitespace-nowrap px-3 py-2 text-right font-bold tabular-nums sm:pr-4 ${lineAmount(line) < 0 ? 'text-amber-800' : 'text-slate-900'}`}>{formatRegisterMoney(lineAmount(line))}</td>
                </tr>
                {!!line.bottleUnitPrice && (
                  <tr className="bg-slate-50 text-slate-600">
                    <td className="hidden sm:table-cell" />
                    <td className="hidden md:table-cell" />
                    <td className="py-2 pl-6 pr-3">
                      Bottle charge
                      <span className="block text-xs tabular-nums sm:hidden">Rs {formatRegisterMoney(line.bottleUnitPrice)} each</span>
                    </td>
                    <td className="hidden p-2 text-right tabular-nums sm:table-cell">{formatRegisterMoney(line.bottleUnitPrice)}</td>
                    <td className="p-2 text-center tabular-nums">{line.quantity}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums sm:pr-4">{formatRegisterMoney(line.bottleUnitPrice * line.quantity)}</td>
                  </tr>
                )}
              </Fragment>
            );
          })}
          {lines.length === 0 && (
            <tr>
              <td colSpan={6} className="px-4 py-10 text-center text-slate-600 sm:py-14">
                <span className="mx-auto mb-3 grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-indigo-100 to-teal-100 text-indigo-700 ring-1 ring-inset ring-indigo-100">
                  <Barcode className="h-7 w-7" aria-hidden="true" />
                </span>
                <span className="font-medium">{emptyMessage}</span>
              </td>
            </tr>
          )}
        </tbody>
        {discount && discount.amount > 0 && (
          <tfoot className="border-t border-indigo-100 bg-indigo-50 font-semibold text-indigo-950">
            <tr>
              <td className="hidden sm:table-cell" />
              <td className="hidden md:table-cell" />
              <th scope="row" className="px-3 py-2.5">Discount{discount.percentage !== undefined && ` (${discount.percentage}%)`}</th>
              <td className="hidden sm:table-cell" />
              <td />
              <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums sm:pr-4">{formatRegisterMoney(-discount.amount)}</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

export function RegisterReceiptPrint({ bill }: { bill: RegisterReceipt }) {
  return (
    <section className="hidden max-w-md text-sm text-black print:block">
      <h1 className="text-lg font-bold">WineStore</h1>
      {bill.billReference && <div className="font-bold">Bill reference: {bill.billReference}</div>}
      <div>Transaction reference: {bill.id}</div>
      <div>{new Date(bill.date).toLocaleString()}</div>
      {bill.customer && <div>Customer: {bill.customer}</div>}
      <div>{bill.synced ? 'Transaction recorded' : 'Saved on register · awaiting sync'}</div>
      <table className="my-3 w-full border-collapse text-left">
        <thead className="border-b border-black">
          <tr><th>Item</th><th className="text-right">Qty</th><th className="text-right">Amount (Rs)</th></tr>
        </thead>
        <tbody>
          {bill.lines.map(line => (
            <Fragment key={line.kind + ':' + line.key}>
              <tr>
                <td>{line.kind === 'return' ? 'Return: ' : ''}{line.name}</td>
                <td className="text-right">{line.quantity}</td>
                <td className="text-right">{formatRegisterMoney(lineAmount(line))}</td>
              </tr>
              {!!line.bottleUnitPrice && (
                <tr>
                  <td className="pl-3">Bottle charge (Rs {formatRegisterMoney(line.bottleUnitPrice)} each)</td>
                  <td className="text-right">{line.quantity}</td>
                  <td className="text-right">{formatRegisterMoney(line.bottleUnitPrice * line.quantity)}</td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {bill.discount > 0 && <div>Discount: Rs {formatRegisterMoney(bill.discount)}</div>}
      <div className="border-t border-black pt-1 font-bold">{bill.total < 0 ? 'Payout' : 'Total'}: Rs {formatRegisterMoney(Math.abs(bill.total))}</div>
      {bill.payments.map(payment => (
        <div key={payment.method}>{payment.amount < 0 ? 'Paid out by ' : ''}
          {payment.method === 'seylan' || payment.method === 'dfcc' ? posCardTerminalLabels[payment.method] : payment.method.toUpperCase()}: Rs {formatRegisterMoney(Math.abs(payment.amount))}
        </div>
      ))}
      {bill.cashTendered !== null && (
        <>
          <div>Cash received: Rs {formatRegisterMoney(bill.cashTendered)}</div>
          <div>Change: Rs {formatRegisterMoney(Math.max(0, bill.cashTendered - bill.total))}</div>
        </>
      )}
    </section>
  );
}
