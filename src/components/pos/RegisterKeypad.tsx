import { Barcode, Delete, Hash } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface RegisterNumberField {
  label: string;
  value: string;
  onChange: (value: string) => void;
  integerOnly?: boolean;
}

export function isNumberDraft(value: string, integerOnly = false) {
  return integerOnly ? /^\d{0,7}$/.test(value) : /^\d{0,10}(?:\.\d{0,2})?$/.test(value);
}

export function editNumberDraft(value: string, key: string, integerOnly = false) {
  if (key === 'backspace') return value.slice(0, -1);
  const next = key === '.' && !value ? '0.' : value === '0' && key !== '.' ? key : value + key;
  return isNumberDraft(next, integerOnly) ? next : value;
}

export function RegisterKeypad({
  label, onKey, onClear, onConfirm, confirmLabel, digitsDisabled, confirmDisabled, integerOnly, compact,
}: {
  label?: string;
  onKey: (key: string) => void;
  onClear?: () => void;
  onConfirm?: () => void;
  confirmLabel?: string;
  digitsDisabled?: boolean;
  confirmDisabled?: boolean;
  integerOnly?: boolean;
  compact?: boolean;
}) {
  return (
    <section aria-label="Register keypad" className={cn(
      'rounded-2xl border border-slate-700 bg-slate-900 text-white shadow-sm',
      compact ? 'space-y-1.5 p-2 lg:flex lg:shrink-0 lg:grow-[5] lg:flex-col lg:gap-1.5 lg:space-y-0' : 'space-y-2.5 p-3 sm:p-3.5',
    )}>
      {(label || onClear) && (
        <div className="flex items-center justify-between gap-2.5">
          {label && (
            <>
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-slate-700 text-amber-200">
                <Hash className="h-4 w-4" />
              </span>
              <h2 className="min-w-0 flex-1 text-sm font-bold text-white" aria-live="polite">{label}</h2>
            </>
          )}
          {onClear && <Button type="button" size="sm" variant="ghost" className="text-slate-200 hover:bg-slate-700 hover:text-white" disabled={digitsDisabled} onClick={onClear}>Clear</Button>}
        </div>
      )}
      <div className={cn('grid grid-cols-3', compact ? 'gap-1.5 lg:auto-rows-fr lg:grow-[4]' : 'gap-2')}>
        {['7', '8', '9', '4', '5', '6', '1', '2', '3', '.', '0', 'backspace'].map(key => (
          <Button type="button" key={key} variant="outline" aria-label={key === 'backspace' ? 'Backspace' : key}
            className={cn(
              'rounded-xl border-b-2 px-0 text-xl font-bold tabular-nums active:translate-y-px focus-visible:ring-white disabled:border-slate-500 disabled:bg-slate-700 disabled:text-slate-300 disabled:opacity-100',
              compact ? 'h-11 lg:h-auto lg:min-h-11' : 'h-12 lg:h-14',
              key === 'backspace'
                ? 'border-rose-500 bg-rose-300 text-rose-950 hover:bg-rose-200 hover:text-rose-950'
                : 'border-amber-500 bg-amber-300 text-slate-950 hover:bg-amber-200 hover:text-slate-950',
            )}
            disabled={digitsDisabled || (integerOnly && key === '.')} onClick={() => onKey(key)}>
            {key === 'backspace' ? <Delete className="h-5 w-5" /> : key}
          </Button>
        ))}
      </div>
      {onConfirm && (
        <Button type="button" className={cn(
          'w-full gap-2 rounded-xl bg-teal-300 text-base font-bold text-teal-950 hover:bg-teal-200 focus-visible:ring-white disabled:bg-slate-700 disabled:text-slate-300 disabled:opacity-100',
          compact ? 'h-11 lg:h-auto lg:min-h-11 lg:grow' : 'h-12',
        )}
          disabled={confirmDisabled} onClick={onConfirm}>
          <Barcode /> {confirmLabel}
        </Button>
      )}
    </section>
  );
}
