import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Delete } from 'lucide-react';

export interface PadCartItem {
  id: string;
  name: string;
  quantity: number;
  lineTotal: number;
  image_url?: string | null;
}

interface NumberPadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Current value (as a string) to seed the pad with when it opens. */
  initialValue: string;
  /** Called when the user presses Enter. Return false to keep the pad open. */
  onConfirm?: (value: string) => void | false;
  /**
   * When provided, the confirm button submits the sale directly (saving a click):
   * the pad calls onConfirm then onSubmit with the entered value and closes.
   */
  onSubmit?: (value: string) => void;
  /** Label for the confirm button (defaults to "Enter"). */
  confirmLabel?: string;
  /** Dashboard actions may show a confirmation before submitting the amount. */
  confirmAction?: string;
  title?: string;
  /** Optional order total — when provided, a live change / balance preview is shown. */
  total?: number;
  /** Optional quick-amount presets (e.g. cash notes). */
  quickAmounts?: number[];
  formatMoney?: (value: number) => string;
  /** Optional cart lines — when provided, an order summary is shown beside the pad. */
  items?: PadCartItem[];
  /**
   * Claim the focus restore Radix performs on close. The POS uses this to send
   * focus to the barcode field instead of the button that opened the pad.
   */
  onCloseAutoFocus?: (event: Event) => void;
  /** Quantity mode removes currency/decimal formatting. */
  integerOnly?: boolean;
  valuePrefix?: string;
  /** Optional choices displayed in a panel to the left of the number pad. */
  choices?: readonly string[];
  selectedChoice?: string;
  onChoiceChange?: (choice: string) => void;
  choiceTitle?: string;
}

const defaultFormatMoney = (value: number) =>
  value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function NumberPadDialog({
  open,
  onOpenChange,
  initialValue,
  onConfirm,
  onSubmit,
  confirmLabel = 'Enter',
  confirmAction,
  title = 'Cash Received',
  total,
  quickAmounts = [],
  formatMoney = defaultFormatMoney,
  items = [],
  onCloseAutoFocus,
  integerOnly = false,
  valuePrefix = 'Rs',
  choices = [],
  selectedChoice,
  onChoiceChange,
  choiceTitle = 'Select type',
}: NumberPadDialogProps) {
  const [draft, setDraft] = useState(initialValue);

  // Reseed the draft whenever the pad is (re)opened.
  useEffect(() => {
    if (open) setDraft(initialValue);
  }, [open, initialValue]);

  const appendDigit = (digit: string) => {
    setDraft((prev) => {
      if (integerOnly && digit === '.') return prev;
      // Only allow a single decimal point.
      if (digit === '.' && prev.includes('.')) return prev;
      // Avoid leading zeros like "00" but allow "0."
      if (prev === '0' && digit !== '.') return digit;
      const next = prev + digit;
      // Guard against more than two decimal places.
      if (/\.\d{3,}$/.test(next)) return prev;
      return next;
    });
  };

  const backspace = () => setDraft((prev) => prev.slice(0, -1));
  const clear = () => setDraft('');

  const confirm = () => {
    if (onConfirm?.(draft) === false) return;
    onSubmit?.(draft);
    onOpenChange(false);
  };

  const amount = integerOnly ? parseInt(draft, 10) || 0 : parseFloat(draft) || 0;
  const changeDue = total !== undefined ? amount - total : undefined;
  // When the button submits the sale, block it on insufficient cash.
  const canConfirm = !onSubmit || total === undefined || amount >= total;

  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

  const hasItems = items.length > 0;
  const hasChoices = choices.length > 0;
  const hasSidePanel = hasItems || hasChoices;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        className={
          hasSidePanel
            ? 'max-w-[min(760px,95vw)] max-h-[95dvh] overflow-y-auto p-4 sm:p-6 gap-4'
            : 'max-w-[min(440px,95vw)] max-h-[95dvh] overflow-y-auto p-4 sm:p-6 gap-4'
        }
      >
        <DialogHeader>
          <DialogTitle className="text-center text-xl text-slate-700">{title}</DialogTitle>
          <DialogDescription className="sr-only">Enter {title.toLowerCase()} using the number pad, then select {confirmLabel}.</DialogDescription>
        </DialogHeader>

        <div className={hasSidePanel ? 'grid items-start gap-5 md:grid-cols-[minmax(0,240px)_minmax(0,1fr)]' : 'grid gap-4'}>
          {hasItems && (
            <div className="flex w-full min-w-0 flex-col rounded-lg border border-slate-200 bg-slate-50 max-h-[75dvh]">
              <div className="px-4 py-2.5 border-b border-slate-200 text-sm font-semibold text-slate-600">
                Order Summary
              </div>
              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {items.map((item) => (
                  <div key={item.id} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-2">
                    {item.image_url ? (
                      <img
                        src={item.image_url}
                        alt={item.name}
                        className="h-9 w-9 rounded-md object-cover border border-slate-200 shrink-0"
                      />
                    ) : (
                      <div className="h-9 w-9 rounded-md bg-slate-100 border border-slate-200 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-slate-900 truncate">{item.name}</div>
                      <div className="text-xs font-bold text-emerald-700">
                        {item.quantity} × {formatMoney(item.lineTotal / item.quantity)}
                      </div>
                    </div>
                    <div className="text-sm font-semibold text-slate-700 shrink-0">
                      {formatMoney(item.lineTotal)}
                    </div>
                  </div>
                ))}
              </div>
              {total !== undefined && (
                <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3">
                  <span className="text-sm font-semibold text-slate-600">Total</span>
                  <span className="text-lg font-bold text-emerald-700">Rs{formatMoney(total)}</span>
                </div>
              )}
            </div>
          )}

          {hasChoices && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="mb-3 px-1 text-sm font-bold text-slate-700">{choiceTitle}</div>
              <div className="grid grid-cols-3 gap-2 md:grid-cols-1">
                {choices.map((choice) => {
                  const selected = choice === selectedChoice;
                  return (
                    <button
                      key={choice}
                      type="button"
                      onClick={() => onChoiceChange?.(choice)}
                      className={`min-h-16 rounded-xl border-2 px-3 py-3 text-base font-bold transition-all active:scale-[0.98] ${
                        selected
                          ? 'border-emerald-500 bg-emerald-600 text-white shadow-sm'
                          : 'border-slate-200 bg-white text-slate-800 hover:border-emerald-300 hover:bg-emerald-50'
                      }`}
                    >
                      {choice}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className={hasSidePanel ? 'min-w-0 space-y-3' : 'grid gap-3'}>
        <div className="rounded-lg bg-slate-100 px-5 py-[clamp(0.5rem,2.5vh,1.25rem)] text-right">
          {valuePrefix && <span className="text-lg font-medium text-slate-400 mr-1">{valuePrefix}</span>}
          <span className="text-[clamp(2rem,6vh,3rem)] font-bold text-slate-900">{draft || '0'}</span>
        </div>

        {changeDue !== undefined && draft !== '' && (
          changeDue >= 0 ? (
            <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-center">
              <span className="text-sm font-medium text-slate-600">Change </span>
              <span className="text-lg font-bold text-emerald-700">Rs{formatMoney(changeDue)}</span>
            </div>
          ) : (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-center">
              <span className="text-sm font-medium text-slate-600">Still needed </span>
              <span className="text-lg font-bold text-red-600">Rs{formatMoney(Math.abs(changeDue))}</span>
            </div>
          )
        )}

        {(total !== undefined || quickAmounts.length > 0) && (
          <div className="grid grid-cols-5 gap-2">
            {total !== undefined && (
              <Button
                variant="secondary"
                className="h-11 text-sm font-semibold px-1"
                onClick={() => setDraft(total.toFixed(2))}
              >
                Exact
              </Button>
            )}
            {quickAmounts.map((note) => (
              <Button
                key={note}
                variant="outline"
                className="h-11 text-sm font-semibold px-1"
                onClick={() => setDraft(String(note))}
              >
                {note}
              </Button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-3 gap-2">
          {keys.map((k) => (
            <button
              key={k}
              onClick={() => appendDigit(k)}
              className="h-[clamp(48px,8.5vh,84px)] rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 active:scale-95 text-slate-900 text-[clamp(1.5rem,4vh,2.25rem)] font-semibold transition-all"
            >
              {k}
            </button>
          ))}
          <button
            onClick={() => appendDigit(integerOnly ? '00' : '.')}
            className="h-[clamp(48px,8.5vh,84px)] rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 active:scale-95 text-slate-900 text-[clamp(1.5rem,4vh,2.25rem)] font-semibold transition-all"
          >
            {integerOnly ? '00' : '.'}
          </button>
          <button
            onClick={() => appendDigit('0')}
            className="h-[clamp(48px,8.5vh,84px)] rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 active:scale-95 text-slate-900 text-[clamp(1.5rem,4vh,2.25rem)] font-semibold transition-all"
          >
            0
          </button>
          <button
            onClick={backspace}
            className="h-[clamp(48px,8.5vh,84px)] rounded-xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 active:scale-95 text-slate-600 flex items-center justify-center transition-all"
            aria-label="Backspace"
          >
            <Delete className="h-8 w-8" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <Button
            variant="outline"
            className="h-[clamp(48px,7vh,64px)] text-xl font-semibold"
            onClick={clear}
          >
            Clear
          </Button>
          <Button
            className="col-span-2 h-[clamp(48px,7vh,64px)] text-xl font-semibold bg-emerald-600 hover:bg-emerald-700"
            data-confirm-action={confirmAction}
            data-confirm-description={confirmAction ? `This will record ${valuePrefix} ${formatMoney(amount)}.` : undefined}
            onClick={confirm}
            disabled={!canConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
