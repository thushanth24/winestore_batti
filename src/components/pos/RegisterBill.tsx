import { Fragment, useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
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
  discountPercentage?: number;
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
  lines, selectedKey, onSelect, onAdjust, onEditQuantity, onVoid, onVoidDiscount, emptyMessage, busy, discount, actionBelowNavigation,
}: {
  lines: RegisterLine[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onAdjust?: (line: RegisterLine, delta: number) => void;
  onEditQuantity?: (line: RegisterLine) => void;
  onVoid?: (line: RegisterLine) => void;
  onVoidDiscount?: () => void;
  emptyMessage: string;
  busy: boolean;
  actionBelowNavigation?: ReactNode;
  discount?: { amount: number; percentage?: number };
}) {
  const scrollRegion = useRef<HTMLDivElement>(null);
  const tableHeader = useRef<HTMLTableSectionElement>(null);
  const selectedRow = useRef<HTMLTableRowElement>(null);
  const visibleDiscount = discount && discount.amount > 0 ? discount : null;
  const discountLabel = visibleDiscount?.percentage === undefined ? 'Discount' : `Discount (${visibleDiscount.percentage}%)`;
  const discountKey = 'discount';
  const discountSelected = selectedKey === discountKey;
  const canSelectItems = Boolean(onAdjust || onVoid);
  const selectableRows = lines.map(line => ({
    key: line.kind + ':' + line.key,
    name: line.name,
    onRemove: onVoid ? () => onVoid(line) : undefined,
  }));
  if (visibleDiscount && onVoidDiscount) {
    selectableRows.push({ key: discountKey, name: 'discount', onRemove: onVoidDiscount });
  }
  const selectedIndex = selectableRows.findIndex(row => row.key === selectedKey);
  const previousRow = selectableRows[selectedIndex < 0 ? selectableRows.length - 1 : selectedIndex - 1];
  const nextRow = selectableRows[selectedIndex + 1];
  const activeRow = selectableRows[selectedIndex];

  const selectRowOnClick = (event: MouseEvent<HTMLTableRowElement>, key: string) => {
    if (busy || (event.target instanceof Element && event.target.closest('button'))) return;
    onSelect(key);
  };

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
    <div className={`flex max-h-[50dvh] flex-1 lg:max-h-none ${actionBelowNavigation ? 'min-h-60' : 'min-h-48'}`}>
      <div ref={scrollRegion} className="min-w-0 flex-1 overflow-auto bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500" role="region" aria-label="Bill items" tabIndex={0}>
        <table className="w-full text-left text-sm">
          <thead ref={tableHeader} className="sticky top-0 z-10 bg-[var(--register-navy)] text-xs font-semibold text-white shadow-[0_1px_0_var(--register-divider)]">
            <tr>
              <th scope="col" className="hidden px-4 py-2.5 sm:table-cell">#</th>
              <th scope="col" className="hidden px-2 py-2.5 md:table-cell">Item code</th>
              <th scope="col" className="px-3 py-2.5">Description</th>
              <th scope="col" className="hidden px-2 py-2.5 text-right sm:table-cell">Unit price</th>
              <th scope="col" className="px-2 py-2.5 text-center">Qty</th>
              <th scope="col" className="px-3 py-2.5 text-right sm:pr-4">Amount</th>
            </tr>
          </thead>
          <tbody className="text-slate-800">
            {lines.map((line, index) => {
              const key = line.kind + ':' + line.key;
              const selected = key === selectedKey;
              const rowInteraction = canSelectItems && !busy ? (selected ? 'cursor-pointer' : 'cursor-pointer hover:bg-indigo-50') : '';
              return (
                <Fragment key={key}>
                  <tr ref={selected ? selectedRow : undefined}
                    className={`text-xs leading-4 ${selected ? 'bg-indigo-100 shadow-[inset_4px_0_0_#4f46e5]' : ''} ${rowInteraction}`}
                    onClick={canSelectItems ? event => selectRowOnClick(event, key) : undefined}>
                    <td className="hidden px-4 py-1 tabular-nums text-slate-500 sm:table-cell">{index + 1}</td>
                    <td className="hidden max-w-40 break-all px-2 py-1 font-mono text-slate-600 md:table-cell">{line.code || '—'}</td>
                    <td className="px-3 py-1">
                      {canSelectItems ? (
                        <button type="button" className={`text-left font-semibold underline-offset-4 hover:underline focus-visible:underline ${selected ? 'text-indigo-800' : 'text-slate-900'}`} aria-pressed={selected} onClick={() => onSelect(key)} disabled={busy}>
                          {line.name}
                        </button>
                      ) : <span className="font-semibold">{line.name}</span>}
                      {line.kind !== 'sale' && <span className={`mt-0.5 block w-fit rounded-full px-2 py-0.5 text-xs font-medium ${adjustmentColors[line.kind]}`}>{kindLabels[line.kind]}</span>}
                      <span className="block text-xs tabular-nums text-slate-500 sm:hidden">Rs {formatRegisterMoney(line.unitPrice)} each</span>
                    </td>
                    <td className="hidden whitespace-nowrap px-2 py-1 text-right tabular-nums sm:table-cell">{formatRegisterMoney(line.unitPrice)}</td>
                    <td className="px-2 py-1 text-center tabular-nums">
                      <div className="inline-flex items-center gap-2.5 sm:gap-3">
                        {onAdjust && <Button size="icon" type="button" variant="outline" className="h-9 w-9 rounded-lg border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-950" disabled={busy} aria-label={'Decrease ' + line.name} onClick={() => onAdjust(line, -1)}><Minus className="h-4 w-4" /></Button>}
                        {onEditQuantity && (line.kind === 'sale' || line.kind === 'damage') ? (
                          <Button type="button" variant="outline" className="h-9 min-w-14 px-2.5 text-xs font-semibold tabular-nums sm:min-w-16"
                            disabled={busy} aria-haspopup="dialog" aria-label={`Set quantity for ${line.name}, currently ${line.quantity}`}
                            title="Set quantity" onClick={() => onEditQuantity(line)}>{line.quantity}</Button>
                        ) : <span className="min-w-4 font-semibold">{line.quantity}</span>}
                        {onAdjust && <Button size="icon" type="button" variant="outline" className="h-9 w-9 rounded-lg border-teal-200 bg-teal-50 text-teal-800 hover:border-teal-400 hover:bg-teal-100 hover:text-teal-950" disabled={busy} aria-label={'Increase ' + line.name} onClick={() => onAdjust(line, 1)}><Plus className="h-4 w-4" /></Button>}
                      </div>
                    </td>
                    <td className={`whitespace-nowrap px-3 py-1 text-right font-bold tabular-nums sm:pr-4 ${lineAmount(line) < 0 ? 'text-amber-800' : 'text-slate-900'}`}>{formatRegisterMoney(lineAmount(line))}</td>
                  </tr>
                  {!!line.bottleUnitPrice && (
                    <tr className={`${selected ? 'bg-indigo-100' : ''} text-xs leading-4 text-slate-600 ${rowInteraction}`}
                      title={canSelectItems ? 'Select ' + line.name : undefined}
                      onClick={canSelectItems ? event => selectRowOnClick(event, key) : undefined}>
                      <td className="hidden sm:table-cell" />
                      <td className="hidden md:table-cell" />
                      <td className="py-1 pl-6 pr-3">
                        Bottle charge
                        <span className="block text-xs tabular-nums sm:hidden">Rs {formatRegisterMoney(line.bottleUnitPrice)} each</span>
                      </td>
                      <td className="hidden px-2 py-1 text-right tabular-nums sm:table-cell">{formatRegisterMoney(line.bottleUnitPrice)}</td>
                      <td className="px-2 py-1 text-center tabular-nums">{line.quantity}</td>
                      <td className="whitespace-nowrap px-3 py-1 text-right tabular-nums sm:pr-4">{formatRegisterMoney(line.bottleUnitPrice * line.quantity)}</td>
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
          {visibleDiscount && (
            <tfoot className="bg-indigo-50 font-semibold text-indigo-950">
              <tr ref={discountSelected ? selectedRow : undefined}
                className={`${discountSelected ? 'bg-indigo-200 shadow-[inset_4px_0_0_#4f46e5]' : 'hover:bg-indigo-100'} ${onVoidDiscount && !busy ? 'cursor-pointer' : ''}`}
                onClick={onVoidDiscount ? event => selectRowOnClick(event, discountKey) : undefined}>
                <td className="hidden sm:table-cell" />
                <td className="hidden md:table-cell" />
                <th scope="row" className="px-3 py-2.5">
                  {onVoidDiscount ? (
                    <button type="button" className="font-semibold underline-offset-4 hover:underline focus-visible:underline"
                      aria-pressed={discountSelected} disabled={busy} onClick={() => onSelect(discountKey)}>
                      {discountLabel}
                    </button>
                  ) : discountLabel}
                </th>
                <td className="hidden sm:table-cell" />
                <td />
                <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums sm:pr-4">{formatRegisterMoney(-visibleDiscount.amount)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {(onVoid || onVoidDiscount || actionBelowNavigation) && (
        <div className="flex w-16 shrink-0 flex-col justify-center gap-3 border-l border-[var(--register-divider)] bg-[var(--register-blue)] p-2 sm:w-24 sm:px-3"
          role="group" aria-label="Bill item controls">
          <Button type="button" variant="outline" aria-label="Select previous bill line" title="Select previous bill line"
            className="register-cyan h-11 w-full shrink-0 rounded-xl p-0 text-slate-950 shadow-sm hover:text-slate-950 focus-visible:ring-white sm:h-12"
            disabled={busy || !previousRow} onClick={() => onSelect(previousRow.key)}>
            <ChevronUp className="!h-6 !w-6" aria-hidden="true" />
          </Button>
          <Button type="button" variant="outline" title={activeRow ? 'Void ' + activeRow.name : 'Select a line to void'}
            className="register-cyan h-[3.25rem] w-full shrink-0 rounded-xl p-0.5 text-xs font-bold leading-none text-slate-950 shadow-sm hover:text-slate-950 focus-visible:ring-white"
            disabled={busy || !activeRow?.onRemove} onClick={activeRow?.onRemove}>
            Void
          </Button>
          <Button type="button" variant="outline" aria-label="Select next bill line" title="Select next bill line"
            className="register-cyan h-11 w-full shrink-0 rounded-xl p-0 text-slate-950 shadow-sm hover:text-slate-950 focus-visible:ring-white sm:h-12"
            disabled={busy || !nextRow} onClick={() => onSelect(nextRow.key)}>
            <ChevronDown className="!h-6 !w-6" aria-hidden="true" />
          </Button>
          {actionBelowNavigation}
        </div>
      )}
    </div>
  );
}

const receiptDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo', day: '2-digit', month: 'short', year: 'numeric',
});
const receiptTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo', hour: 'numeric', minute: '2-digit', hour12: true,
});
const receiptQuantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export function registerReceiptSettlement(bill: RegisterReceipt) {
  const credit = bill.payments.find(payment => payment.method === 'credit')?.amount ?? 0;
  return {
    paid: bill.cashTendered ?? Math.abs(bill.total - credit),
    balance: bill.cashTendered === null ? credit : bill.cashTendered - bill.total,
  };
}

export function RegisterPrintReceipt({ date, terminalId, clerk, billNumber, details, children, summary, footer, coinage = false }: {
  date: string;
  terminalId: string;
  clerk: string;
  billNumber?: string;
  details: ReactNode;
  children: ReactNode;
  summary?: ReactNode;
  footer?: ReactNode;
  coinage?: boolean;
}) {
  const printedDate = new Date(date);
  const dateLabel = receiptDate.format(printedDate).replace(/\s+/g, '-');
  const terminalLabel = terminalId.slice(0, 8);
  return createPortal(
    <section className={`register-receipt ${coinage ? 'register-coinage-receipt' : 'register-sale-receipt'}`}
      aria-label={coinage ? 'Coinage printout' : 'Receipt'}>
      <header>
        <h1>New Palace Liquor Shop</h1>
        <div>No.39, Trinco Road,</div>
        <div>Batticaloa.</div>
        <div>Tel: 065-2222642</div>
      </header>
      <div className="register-receipt-meta">
        {coinage ? (
          <>
            <div>{dateLabel}</div>
            <div className="register-receipt-clerk">
              <span>M#: {terminalLabel}</span>
              <span>Clerk: {clerk}</span>
            </div>
          </>
        ) : (
          <div className="register-receipt-invoice-meta">
            <span>Date: {dateLabel}</span>
            <span>Time: {receiptTime.format(printedDate).toUpperCase()}</span>
            <span>Bill #: {billNumber}</span>
            <span>Clerk: {clerk.toUpperCase()}</span>
            {terminalLabel && <span>Till: {terminalLabel}</span>}
          </div>
        )}
        {details}
      </div>
      <table>
        {!coinage && (
          <colgroup>
            <col className="register-receipt-no" />
            <col />
            <col className="register-receipt-qty" />
            <col className="register-receipt-price" />
            <col className="register-receipt-amount" />
          </colgroup>
        )}
        <thead>
          <tr><th scope="col">No</th><th scope="col">Description</th><th scope="col">Qty</th>
            {!coinage && <th scope="col">Price</th>}<th scope="col">Amount</th></tr>
        </thead>
        {children}
      </table>
      {summary}
      <footer>
        {footer}
        <div>----THANK YOU COME AGAIN----</div>
      </footer>
    </section>,
    document.body,
  );
}

export async function printRegisterReceipt(kind: 'sale' | 'coinage' = 'sale') {
  const pageName = `register-${kind}-receipt`;
  const receipt = document.querySelector<HTMLElement>(`body > .${pageName}`);
  if (!receipt) throw new Error('The receipt is not ready to print.');
  if (import.meta.env.VITE_RECEIPT_PRINT_MODE === 'emulator') {
    const { sendReceiptToEmulator } = await import('@/lib/directReceiptPrinting');
    await sendReceiptToEmulator(receipt);
    return;
  }

  window.print();
}

export function RegisterPrintTotal({ label, value, quantity }: { label: string; value: number; quantity?: number }) {
  return (
    <tr className={quantity !== undefined ? 'register-receipt-total' : undefined}>
      <td colSpan={3}>
        <div className="register-receipt-total-label">
          {quantity !== undefined && <span>Qty:{formatRegisterMoney(quantity)}</span>}
          <span>{label} : LKR</span>
        </div>
      </td>
      <td className="register-receipt-number">{formatRegisterMoney(value)}</td>
    </tr>
  );
}

export function RegisterReceiptPrint({ bill }: { bill: RegisterReceipt }) {
  const isPayout = bill.total < 0;
  const { paid, balance } = registerReceiptSettlement(bill);
  const quantity = bill.lines.reduce((sum, line) => sum + line.quantity, 0);
  const totals = [
    { label: isPayout ? 'Payout Amount' : 'Bill Amount', value: Math.abs(bill.total) },
    { label: isPayout ? 'Paid Out' : 'Paid Amount', value: paid },
    ...(!isPayout ? [{ label: 'Balance Amount', value: balance }] : []),
  ];

  return (
    <RegisterPrintReceipt
      date={bill.date}
      terminalId={bill.terminalId}
      clerk={bill.clerk}
      billNumber={bill.billReference ?? bill.id}
      details={
        <>
          {bill.customer && <div>Customer: {bill.customer}</div>}
          {!bill.synced && <div>Saved on register · awaiting sync</div>}
        </>
      }
      summary={
        <>
          <div className="register-receipt-payment">
            <div>Total Items: {receiptQuantity.format(quantity)}</div>
            {bill.payments.map(({ method, amount }) => (
              <div className="register-receipt-payment-line" key={method}>
                <span>{amount < 0 ? 'Paid out by' : 'Payment'}: {method === 'seylan' || method === 'dfcc'
                  ? posCardTerminalLabels[method] : method.replace(/_/g, ' ').toUpperCase()}</span>
                {bill.payments.length > 1 && <span>LKR {formatRegisterMoney(Math.abs(amount))}</span>}
              </div>
            ))}
          </div>
          <dl className="register-receipt-settlement">
            {totals.map(({ label, value }) => (
              <div key={label}>
                <dt>{label} :</dt>
                <dd>LKR {formatRegisterMoney(value)}</dd>
              </div>
            ))}
          </dl>
        </>
      }
      footer={bill.lines.some(line => line.kind === 'sale') && (
        <>
          <div>Goods once sold cannot be returned.</div>
          <div>Not for sale to persons under 21.</div>
        </>
      )}
    >
      {bill.lines.map((line, index) => (
        <tbody key={line.kind + ':' + line.key}>
          <tr>
            <td className="register-receipt-number">{index + 1}</td>
            <td className="register-receipt-item">
              {line.kind === 'return' ? 'Return: ' : ''}{line.name}
              {line.code && <div>{line.code}</div>}
            </td>
            <td className="register-receipt-number">{receiptQuantity.format(line.quantity)}</td>
            <td className="register-receipt-number">{formatRegisterMoney(line.unitPrice)}</td>
            <td className="register-receipt-number">{formatRegisterMoney(lineAmount(line))}</td>
          </tr>
          {!!line.bottleUnitPrice && (
            <tr>
              <td />
              <td>Empty Bottle Dep.</td>
              <td className="register-receipt-number">{receiptQuantity.format(line.quantity)}</td>
              <td className="register-receipt-number">{formatRegisterMoney(line.bottleUnitPrice)}</td>
              <td className="register-receipt-number">{formatRegisterMoney(line.bottleUnitPrice * line.quantity)}</td>
            </tr>
          )}
        </tbody>
      ))}
      {bill.discount > 0 && <tbody>
        <tr><td colSpan={4}>Discount</td><td className="register-receipt-number">{formatRegisterMoney(-bill.discount)}</td></tr>
      </tbody>}
    </RegisterPrintReceipt>
  );
}
