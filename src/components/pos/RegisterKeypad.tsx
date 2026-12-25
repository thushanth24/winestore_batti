import { Barcode, Delete, Hash } from 'lucide-react';
import { Button } from '@/components/ui/button';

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
  label, onKey, onClear, onConfirm, confirmLabel, digitsDisabled, confirmDisabled, integerOnly,
}: {
  label: string;
  onKey: (key: string) => void;
  onClear: () => void;
  onConfirm?: () => void;
  confirmLabel?: string;
  digitsDisabled?: boolean;
  confirmDisabled?: boolean;
  integerOnly?: boolean;
}) {
  return (
    <section aria-label="Register keypad" className="space-y-2.5 rounded-2xl border border-indigo-100 bg-gradient-to-br from-white to-violet-50 p-3 text-slate-900 shadow-[0_16px_34px_-24px_rgba(49,46,129,0.42)] sm:p-3.5">
      <div className="flex items-center gap-2.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-indigo-100 text-indigo-700">
          <Hash className="h-4 w-4" />
        </span>
        <h2 className="min-w-0 flex-1 text-sm font-bold text-indigo-950" aria-live="polite">{label}</h2>
        <Button type="button" size="sm" variant="ghost" disabled={digitsDisabled} onClick={onClear}>Clear</Button>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {['7', '8', '9', '4', '5', '6', '1', '2', '3', '.', '0', 'backspace'].map(key => (
          <Button type="button" key={key} variant="outline" aria-label={key === 'backspace' ? 'Backspace' : key}
            className={`h-12 rounded-xl border-b-2 px-0 text-xl font-bold tabular-nums active:translate-y-px lg:h-14 ${key === 'backspace'
              ? 'border-rose-200 bg-rose-50 text-rose-800 hover:border-rose-400 hover:bg-rose-100 hover:text-rose-950'
              : 'border-indigo-200 bg-white text-indigo-950 hover:border-indigo-400 hover:bg-indigo-50 hover:text-indigo-950'}`}
            disabled={digitsDisabled || (integerOnly && key === '.')} onClick={() => onKey(key)}>
            {key === 'backspace' ? <Delete className="h-5 w-5" /> : key}
          </Button>
        ))}
      </div>
      {onConfirm && (
        <Button type="button" className="h-12 w-full gap-2 rounded-xl bg-gradient-to-r from-indigo-700 to-violet-700 text-base font-bold text-white hover:from-indigo-800 hover:to-violet-800"
          disabled={confirmDisabled} onClick={onConfirm}>
          <Barcode /> {confirmLabel}
        </Button>
      )}
    </section>
  );
}
