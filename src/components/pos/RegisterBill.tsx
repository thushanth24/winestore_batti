import { Fragment, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Barcode, ChevronDown, ChevronUp, Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { posCardTerminalLabels } from '@/lib/posCardTerminals';
import './registerReceipt.css';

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
  clerk: string;
  terminalId: string;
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
  lines, selectedKey, onSelect, onAdjust, onVoid, emptyMessage, busy, discount,
}: {
  lines: RegisterLine[];
  selectedKey: string | null;
  onSelect: (line: RegisterLine) => void;
  onAdjust?: (line: RegisterLine, delta: number) => void;
  onVoid?: (line: RegisterLine) => void;
  emptyMessage: string;
  busy: boolean;
  discount?: { amount: number; percentage?: number };
}) {
  const scrollRegion = useRef<HTMLDivElement>(null);
  const tableHeader = useRef<HTMLTableSectionElement>(null);
  const selectedRow = useRef<HTMLTableRowElement>(null);
  const selectedIndex = lines.findIndex(line => line.kind + ':' + line.key === selectedKey);
  const previousLine = lines[selectedIndex < 0 ? lines.length - 1 : selectedIndex - 1];
  const nextLine = lines[selectedIndex + 1];
  const activeLine = lines[selectedIndex];

  useEffect(() => {
    const region = scrollRegion.current;
    const row = selectedRow.current;
    if (!region || !row) return;

    const regionBounds = region.getBoundingClientRect();
    const rowBounds = row.getBoundingClientRect();
    const visibleTop = regionBounds.top + (tableHeader.current?.offsetHeight ?? 0);
    const visibleBottom = regionBounds.top + region.clientHeight;
    if (rowBounds.top < visibleTop) {
      region.scrollTop += rowBounds.top - visibleTop;
    } else if (rowBounds.bottom > visibleBottom) {
      region.scrollTop += rowBounds.bottom - visibleBottom;
    }
  }, [selectedIndex, selectedKey]);

  return (
    <div className="flex min-h-48 max-h-[50dvh] flex-1 lg:max-h-none">
      <div ref={scrollRegion} className="min-w-0 flex-1 overflow-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500" role="region" aria-label="Bill items" tabIndex={0}>
        <table className="w-full text-left text-sm">
          <thead ref={tableHeader} className="sticky top-0 z-10 bg-indigo-50 text-xs font-semibold text-indigo-950 shadow-[0_1px_0_#e0e7ff]">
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
                  <tr ref={selected ? selectedRow : undefined} className={selected ? 'bg-indigo-100' : 'even:bg-slate-50/50 hover:bg-slate-50'}>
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
      {onVoid && (
        <div className="flex w-16 shrink-0 flex-col justify-center gap-3 border-l border-indigo-200 bg-gradient-to-b from-slate-50 to-indigo-50/80 p-2 sm:w-24 sm:px-3"
          role="group" aria-label="Bill item controls">
          <Button type="button" variant="outline" aria-label="Select previous bill item" title="Select previous bill item"
            className="h-11 w-full shrink-0 rounded-xl border-indigo-300 bg-indigo-100 p-0 text-indigo-950 shadow-sm hover:border-indigo-500 hover:bg-indigo-200 focus-visible:ring-indigo-500 disabled:border-slate-200 disabled:bg-white disabled:text-slate-500 disabled:opacity-100 sm:h-12"
            disabled={busy || !previousLine} onClick={() => onSelect(previousLine)}>
            <ChevronUp className="!h-6 !w-6" aria-hidden="true" />
          </Button>
          <Button type="button" variant="outline" title={activeLine ? 'Void ' + activeLine.name : 'Select an item to void'}
            className="h-[3.25rem] w-full shrink-0 rounded-xl border-rose-300 bg-rose-100 p-0.5 text-xs font-bold leading-none text-rose-950 shadow-sm hover:border-rose-400 hover:bg-rose-200 focus-visible:ring-rose-500 disabled:border-rose-200 disabled:bg-rose-50 disabled:text-rose-700 disabled:opacity-100"
            disabled={busy || !activeLine} onClick={() => onVoid(activeLine)}>
            Void
          </Button>
          <Button type="button" variant="outline" aria-label="Select next bill item" title="Select next bill item"
            className="h-11 w-full shrink-0 rounded-xl border-indigo-300 bg-indigo-100 p-0 text-indigo-950 shadow-sm hover:border-indigo-500 hover:bg-indigo-200 focus-visible:ring-indigo-500 disabled:border-slate-200 disabled:bg-white disabled:text-slate-500 disabled:opacity-100 sm:h-12"
            disabled={busy || !nextLine} onClick={() => onSelect(nextLine)}>
            <ChevronDown className="!h-6 !w-6" aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>
  );
}

const receiptDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo', day: '2-digit', month: 'short', year: 'numeric',
});

export function RegisterReceiptPrint({ bill }: { bill: RegisterReceipt }) {
  const isPayout = bill.total < 0;
  const credit = bill.payments.find(payment => payment.method === 'credit')?.amount ?? 0;
  const paid = bill.cashTendered ?? Math.abs(bill.total - credit);
  const balance = bill.cashTendered === null ? credit : bill.cashTendered - bill.total;
  const quantity = bill.lines.reduce((sum, line) => sum + line.quantity, 0);
  const totals = [
    { label: isPayout ? 'Payout Amount' : 'Bill Amount', value: Math.abs(bill.total) },
    { label: isPayout ? 'Paid Out' : 'Paid Amount', value: paid },
    ...(!isPayout ? [{ label: 'Balance Amount', value: balance }] : []),
  ];

  return createPortal(
    <section className="register-receipt" aria-label="Receipt">
      <header>
        <h1>New Palace Liquor Shop</h1>
        <div>No.39, Trinco Road.</div>
        <div>Batticaloa.</div>
        <div>065-2222642</div>
      </header>
      <div className="register-receipt-meta">
        <div>{receiptDate.format(new Date(bill.date)).replace(/\s+/g, '-')}</div>
        <div className="register-receipt-clerk">
          <span>M#: {bill.terminalId.slice(0, 8)}</span>
          <span>Clerk: {bill.clerk}</span>
        </div>
        <div>{bill.billReference ? `Bill: ${bill.billReference}` : `Ref: ${bill.id}`}</div>
        {bill.customer && <div>Customer: {bill.customer}</div>}
        {!bill.synced && <div>Saved on register · awaiting sync</div>}
      </div>
      <table>
        <thead>
          <tr><th scope="col">No.</th><th scope="col">Description</th><th scope="col">Qty</th><th scope="col">Amount</th></tr>
        </thead>
        {bill.lines.map((line, index) => (
          <tbody key={line.kind + ':' + line.key}>
            <tr>
              <td className="register-receipt-number">{index + 1}</td>
              <td className="register-receipt-item">
                {line.kind === 'return' ? 'Return: ' : ''}{line.name}
                {line.code && <div>{line.code}</div>}
              </td>
              <td className="register-receipt-number">{formatRegisterMoney(line.quantity)}</td>
              <td className="register-receipt-number">{formatRegisterMoney(lineAmount(line))}</td>
            </tr>
            {!!line.bottleUnitPrice && (
              <tr>
                <td />
                <td className="register-receipt-item">Bottle charge</td>
                <td className="register-receipt-number">{formatRegisterMoney(line.quantity)}</td>
                <td className="register-receipt-number">{formatRegisterMoney(line.bottleUnitPrice * line.quantity)}</td>
              </tr>
            )}
          </tbody>
        ))}
        <tbody>
          {bill.discount > 0 && (
            <tr><td colSpan={3}>Discount</td><td className="register-receipt-number">{formatRegisterMoney(-bill.discount)}</td></tr>
          )}
          {bill.payments.map(({ method, amount }) => (
            <tr key={method}>
              <td colSpan={3}>*** {amount < 0 ? 'PAID OUT BY ' : ''}
                {method === 'seylan' || method === 'dfcc' ? posCardTerminalLabels[method] : method.toUpperCase()}
              </td>
              <td className="register-receipt-number">{formatRegisterMoney(Math.abs(amount))}</td>
            </tr>
          ))}
          {totals.map(({ label, value }, index) => (
            <tr key={label} className={index === 0 ? 'register-receipt-total' : undefined}>
              <td colSpan={3}>
                <div className="register-receipt-total-label">
                  {index === 0 && <span>Qty:{formatRegisterMoney(quantity)}</span>}
                  <span>{label} : LKR</span>
                </div>
              </td>
              <td className="register-receipt-number">{formatRegisterMoney(value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <footer>----THANK YOU COME AGAIN----</footer>
    </section>,
    document.body,
  );
}
