import { useCallback, useEffect, useMemo, useState } from 'react';
import { Banknote, CircleDollarSign, Coffee, Ellipsis, Landmark, Loader2, ShoppingBag, UserRound, Wine } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { NumberPadDialog } from '@/components/pos/NumberPadDialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';

interface ExpenseEntry {
  id: number;
  expense_date: string;
  label: string;
  amount: number;
  created_at: string;
}

interface IncomeEntry {
  id: number;
  income_date: string;
  label: string;
  amount: number;
  created_at: string;
}

const EXPENSE_OPTIONS = [
  { label: 'NDB', Icon: Landmark, className: 'border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100' },
  { label: 'HNB', Icon: Landmark, className: 'border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100' },
  { label: 'DFCC', Icon: Landmark, className: 'border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100' },
  { label: 'PEOPLES', Icon: Landmark, className: 'border-cyan-200 bg-cyan-50 text-cyan-800 hover:bg-cyan-100' },
  { label: 'SEYLAN', Icon: Landmark, className: 'border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100' },
  { label: 'Bag', Icon: ShoppingBag, className: 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100' },
  { label: 'Tea', Icon: Coffee, className: 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100' },
  { label: 'Liquor', Icon: Wine, className: 'border-fuchsia-200 bg-fuchsia-50 text-fuchsia-800 hover:bg-fuchsia-100' },
  { label: 'Labour Charge', Icon: UserRound, className: 'border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100' },
  { label: 'Other', Icon: Ellipsis, className: 'border-violet-200 bg-violet-50 text-violet-800 hover:bg-violet-100' },
] as const;

const INCOME_OPTIONS = ['Credit', 'Liquor', 'Other'] as const;

function getColomboDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Colombo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

const formatMoney = (value: number) =>
  value.toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'An unexpected error occurred.';

export function OtherExpenseManager({
  businessDate = getColomboDate(),
  closedDates = [],
}: {
  businessDate?: string;
  closedDates?: string[];
}) {
  const { profile } = useAuth();
  const { toast } = useToast();
  const [expenseDate, setExpenseDate] = useState(businessDate);
  const [selectedExpense, setSelectedExpense] = useState<string | null>(null);
  const [entries, setEntries] = useState<ExpenseEntry[]>([]);
  const [incomeEntries, setIncomeEntries] = useState<IncomeEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [incomeOpen, setIncomeOpen] = useState(false);
  const [selectedIncome, setSelectedIncome] = useState<(typeof INCOME_OPTIONS)[number]>('Credit');
  const [savingIncome, setSavingIncome] = useState(false);
  const selectedDateClosed = closedDates.includes(expenseDate);

  useEffect(() => {
    setExpenseDate(businessDate);
  }, [businessDate]);

  const fetchEntries = useCallback(async () => {
    setLoading(true);
    try {
      const [expensesResult, incomeResult] = await Promise.all([
        supabase
          .from('other_expense_entries')
          .select('id, expense_date, label, amount, created_at')
          .eq('expense_date', expenseDate)
          .neq('label', 'Credit')
          .order('created_at', { ascending: false })
          .overrideTypes<ExpenseEntry[], { merge: false }>(),
        supabase
          .from('other_income_entries')
          .select('id, income_date, label, amount, created_at')
          .eq('income_date', expenseDate)
          .order('created_at', { ascending: false })
          .overrideTypes<IncomeEntry[], { merge: false }>(),
      ]);

      if (expensesResult.error) throw expensesResult.error;
      if (incomeResult.error) throw incomeResult.error;
      setEntries(expensesResult.data || []);
      setIncomeEntries(incomeResult.data || []);
    } catch (error: unknown) {
      toast({
        title: 'Could not load expenses',
        description: getErrorMessage(error),
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [expenseDate, toast]);

  useEffect(() => {
    void fetchEntries();
  }, [fetchEntries]);

  const total = useMemo(
    () => entries.reduce((sum, entry) => sum + Number(entry.amount), 0),
    [entries],
  );

  const incomeTotal = useMemo(
    () => incomeEntries.reduce((sum, entry) => sum + Number(entry.amount), 0),
    [incomeEntries],
  );

  const expenseBreakdown = useMemo(() => {
    const totals = new Map<string, number>();
    entries.forEach((entry) => {
      totals.set(entry.label, (totals.get(entry.label) || 0) + Number(entry.amount));
    });
    return Array.from(totals.entries())
      .map(([label, amount]) => ({ label, amount }))
      .sort((a, b) => b.amount - a.amount);
  }, [entries]);

  const submitExpense = async (value: string) => {
    if (!selectedExpense || saving) return;

    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast({
        title: 'Enter a valid amount',
        description: 'The expense amount must be greater than zero.',
        variant: 'destructive',
      });
      return;
    }

    if (!profile?.id) {
      toast({ title: 'Not authenticated', description: 'Please sign in again.', variant: 'destructive' });
      return;
    }

    try {
      setSaving(true);
      const { error } = await supabase.from('other_expense_entries').insert({
        expense_date: expenseDate,
        label: selectedExpense,
        amount,
        user_id: profile.id,
      });

      if (error) throw error;
      toast({
        title: 'Expense recorded',
        description: `${selectedExpense}: Rs${formatMoney(amount)} on ${expenseDate}`,
      });
      setSelectedExpense(null);
      await fetchEntries();
    } catch (error: unknown) {
      toast({ title: 'Could not save expense', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const submitOtherIncome = async (value: string) => {
    if (savingIncome) return;

    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast({
        title: 'Enter a valid amount',
        description: 'The income amount must be greater than zero.',
        variant: 'destructive',
      });
      return;
    }

    if (!profile?.id) {
      toast({ title: 'Not authenticated', description: 'Please sign in again.', variant: 'destructive' });
      return;
    }

    try {
      setSavingIncome(true);
      const { error } = await supabase.from('other_income_entries').insert({
        income_date: expenseDate,
        label: selectedIncome,
        amount,
        user_id: profile.id,
      });

      if (error) throw error;
      setIncomeOpen(false);
      await fetchEntries();
      toast({
        title: `${selectedIncome} income recorded`,
        description: `Rs${formatMoney(amount)} recorded for ${expenseDate}`,
      });
    } catch (error: unknown) {
      toast({ title: 'Could not save income', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setSavingIncome(false);
    }
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(300px,0.65fr)] lg:grid-rows-[minmax(0,1fr)_auto]">
      <Card className="min-h-0">
        <CardHeader className="px-5 py-4">
          <CardTitle className="flex items-center gap-2 text-xl">
            <Banknote className="h-5 w-5 text-violet-600" />
            Other Expenses
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 px-5 pb-5">
          <div className="space-y-2">
            <Label htmlFor="manager-expense-date">Expense date</Label>
            <Input
              id="manager-expense-date"
              type="date"
              value={expenseDate}
              max={businessDate}
              onChange={(event) => setExpenseDate(event.target.value || businessDate)}
              className="h-10 max-w-xs text-base"
            />
            <p className="text-xs text-slate-500">The active business date is selected by default.</p>
            {selectedDateClosed && (
              <p className="text-xs font-semibold text-rose-700">This business day is closed and cannot accept new entries.</p>
            )}
          </div>

          <div className="space-y-2">
            <Label className="text-sm font-bold text-slate-900">Select an expense type</Label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {EXPENSE_OPTIONS.map(({ label, Icon, className }) => (
                <Button
                  key={label}
                  type="button"
                  variant="outline"
                  disabled={saving || selectedDateClosed}
                  onClick={() => setSelectedExpense(label)}
                  className={`h-20 flex-col gap-1.5 px-2 text-base font-bold ${className}`}
                >
                  <Icon className="h-6 w-6" />
                  <span className="font-bold leading-tight">{label}</span>
                </Button>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="flex min-h-0 flex-col">
        <CardHeader className="shrink-0 pb-3">
          <CardTitle className="text-base">Summary for {expenseDate}</CardTitle>
        </CardHeader>
        <CardContent className="min-h-0 flex-1 px-5 pb-5">
          <ScrollArea className="h-full pr-3">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading...
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
                  <div className="rounded-lg border border-rose-200 bg-rose-50 p-3">
                    <div className="text-xs font-medium text-rose-700">Expenses</div>
                    <div className="mt-1 text-lg font-bold text-rose-800">Rs{formatMoney(total)}</div>
                  </div>
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                    <div className="text-xs font-medium text-emerald-700">Other Income</div>
                    <div className="mt-1 text-lg font-bold text-emerald-800">Rs{formatMoney(incomeTotal)}</div>
                  </div>
                  <div className={`rounded-lg border p-3 ${incomeTotal - total >= 0 ? 'border-blue-200 bg-blue-50' : 'border-amber-200 bg-amber-50'}`}>
                    <div className={`text-xs font-medium ${incomeTotal - total >= 0 ? 'text-blue-700' : 'text-amber-700'}`}>Net</div>
                    <div className={`mt-1 text-lg font-bold ${incomeTotal - total >= 0 ? 'text-blue-800' : 'text-amber-800'}`}>
                      {incomeTotal - total < 0 ? '− ' : ''}Rs{formatMoney(Math.abs(incomeTotal - total))}
                    </div>
                  </div>
                </div>

                <div>
                  <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Expense breakdown</div>
                  {expenseBreakdown.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-200 py-6 text-center text-sm text-slate-400">
                      No expenses recorded for this date.
                    </div>
                  ) : (
                    <div className="divide-y rounded-lg border border-slate-200">
                      {expenseBreakdown.map((item) => (
                        <div key={item.label} className="flex items-center justify-between px-3 py-2.5 text-sm">
                          <span className="font-medium text-slate-700">{item.label}</span>
                          <span className="font-bold text-rose-700">Rs{formatMoney(item.amount)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </ScrollArea>
        </CardContent>
      </Card>

      <Button
        type="button"
        onClick={() => {
          setSelectedIncome('Credit');
          setIncomeOpen(true);
        }}
        disabled={savingIncome || selectedDateClosed}
        className="h-16 gap-3 bg-emerald-600 text-lg font-bold shadow-sm hover:bg-emerald-700 lg:col-span-2"
      >
        <CircleDollarSign className="h-6 w-6" />
        Record Other Income
      </Button>

      <NumberPadDialog
        open={selectedExpense !== null}
        onOpenChange={(open) => {
          if (!open && !saving) setSelectedExpense(null);
        }}
        initialValue=""
        title={`${selectedExpense || 'Other'} expense`}
        confirmLabel={saving ? 'Saving...' : 'Submit Expense'}
        confirmAction="Record expense"
        onConfirm={() => undefined}
        onSubmit={(value) => void submitExpense(value)}
        formatMoney={formatMoney}
      />

      <NumberPadDialog
        open={incomeOpen}
        onOpenChange={(open) => {
          if (!savingIncome) setIncomeOpen(open);
        }}
        initialValue=""
        title={`Record income for ${expenseDate}`}
        confirmLabel={savingIncome ? 'Saving...' : 'Record Income'}
        confirmAction="Record income"
        onConfirm={() => undefined}
        onSubmit={(value) => void submitOtherIncome(value)}
        formatMoney={formatMoney}
        choices={INCOME_OPTIONS}
        selectedChoice={selectedIncome}
        onChoiceChange={(choice) => setSelectedIncome(choice as (typeof INCOME_OPTIONS)[number])}
        choiceTitle="Income type"
      />
    </div>
  );
}
