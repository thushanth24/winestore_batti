import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cashDenominations } from '@/lib/dailyCashWorksheet';

export function CashDenominationFields({ counts, onChange, cashierCounts, disabled, selectedValue, onSelect }: {
  counts: Record<string, string>;
  onChange: (value: string, count: string) => void;
  cashierCounts?: Record<string, number> | null;
  disabled?: boolean;
  selectedValue?: string;
  onSelect?: (value: string) => void;
}) {
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
      {cashDenominations.map(value => (
        <div key={value} className="space-y-1">
          <Label className="grid gap-1">
            Rs {value}
            <Input type="number" min="0" max="9999999" step="1" inputMode="numeric"
              className={selectedValue === value ? 'border-indigo-500 bg-indigo-50' : undefined}
              onFocus={onSelect ? () => onSelect(value) : undefined}
              onClick={onSelect ? () => onSelect(value) : undefined}
              disabled={disabled} value={counts[value] ?? ''}
              onChange={event => onChange(value, event.target.value)} />
          </Label>
          {cashierCounts && <span className="text-xs text-muted-foreground">Cashier counted {cashierCounts[value] ?? 0}</span>}
        </div>
      ))}
    </div>
  );
}
