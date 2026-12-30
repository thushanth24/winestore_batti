import { useState, type ReactElement } from 'react';
import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cashDenominations, formatCash, parseCashCount } from '@/lib/dailyCashWorksheet';
import { isNumberDraft } from './RegisterKeypad';
import { formatRegisterMoney, printRegisterReceipt, RegisterPrintReceipt, RegisterPrintTotal } from './RegisterBill';

export function CoinageDialog({ trigger, clerk, terminalId, onCloseAutoFocus }: {
  trigger: ReactElement;
  clerk: string;
  terminalId: string;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState('');
  const counted = parseCashCount(counts);
  const rows = cashDenominations.map(value => {
    const count = counted?.counts[value] ?? 0;
    const amount = Math.round(Number(value) * 100) * count / 100;
    return { value, count, amount };
  });
  const printRows = rows.filter(row => row.count > 0);
  const total = counted?.total ?? 0;

  const changeOpen = (next: boolean) => {
    if (!next) {
      setCounts({});
      setPrintError('');
    }
    setOpen(next);
  };

  const printCoinage = async () => {
    if (printing || !printRows.length) return;
    setPrinting(true);
    setPrintError('');
    try {
      await printRegisterReceipt('coinage');
    } catch (error) {
      setPrintError(error instanceof Error ? error.message : 'The coinage receipt could not be printed.');
    } finally {
      setPrinting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl flex-col gap-0 overflow-hidden p-0"
        onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader className="border-b px-5 py-4 pr-10">
          <DialogTitle>Coinage</DialogTitle>
          <DialogDescription>Enter how many notes and coins you received.</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto">
          <table className="w-full text-left text-sm tabular-nums">
            <thead className="sticky top-0 z-10 bg-slate-100 text-slate-800">
              <tr>
                <th scope="col" className="px-5 py-2.5 font-semibold">Denomination</th>
                <th scope="col" className="px-2 py-2.5 font-semibold">Quantity</th>
                <th scope="col" className="px-5 py-2.5 text-right font-semibold">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(({ value, amount }) => (
                <tr key={value}>
                  <th scope="row" className="whitespace-nowrap px-5 py-1.5 font-medium">Rs {value}</th>
                  <td className="px-2 py-1.5">
                    <Input aria-label={'Quantity of Rs ' + value} inputMode="numeric" autoComplete="off"
                      className="h-9 w-full max-w-28 tabular-nums" placeholder="0" value={counts[value] ?? ''}
                      onChange={event => {
                        const count = event.target.value;
                        if (isNumberDraft(count, true)) setCounts(previous => ({ ...previous, [value]: count }));
                      }} />
                  </td>
                  <td className="whitespace-nowrap px-5 py-1.5 text-right">{formatRegisterMoney(amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {printError && <p className="px-5 py-2 text-sm text-destructive" role="alert">{printError}</p>}
        <DialogFooter className="gap-2 border-t bg-slate-50 px-5 py-4 sm:items-center sm:justify-between sm:space-x-0">
          <p className="text-base font-bold tabular-nums" aria-live="polite">Total {formatCash(total)}</p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={!Object.values(counts).some(Boolean)}
              onClick={() => setCounts({})}>Clear</Button>
            <Button type="button" disabled={!printRows.length || printing} onClick={() => void printCoinage()}>
              <Printer aria-hidden="true" /> {printing ? 'Printing…' : 'Print'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
      {open && printRows.length > 0 && (
        <RegisterPrintReceipt coinage date={new Date().toISOString()} clerk={clerk} terminalId={terminalId}
          details={<div>Coinage count</div>}>
          <tbody>
            {printRows.map(({ value, count, amount }, index) => (
              <tr key={value}>
                <td className="register-receipt-number">{index + 1}</td>
                <td className="register-receipt-item">Rs {value}</td>
                <td className="register-receipt-number">{formatRegisterMoney(count)}</td>
                <td className="register-receipt-number">{formatRegisterMoney(amount)}</td>
              </tr>
            ))}
          </tbody>
          <tbody>
            <RegisterPrintTotal label="Counted Amount" value={total}
              quantity={printRows.reduce((quantity, row) => quantity + row.count, 0)} />
          </tbody>
        </RegisterPrintReceipt>
      )}
    </Dialog>
  );
}
