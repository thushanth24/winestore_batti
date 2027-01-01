import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, UserPlus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '@/hooks/useAuth';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { PIN_LENGTH, PIN_PATTERN, isValidPin } from '@/lib/pinPolicy';
import '@/types/supabase_rpc';

interface StaffAccount {
  id: string;
  full_name: string;
  is_active: boolean;
  pin_enabled: boolean;
}

type AccountDialog = { action: 'create' } | { action: 'edit' | 'pin' | 'status'; account: StaffAccount };

const pinErrors: Record<string, string> = {
  invalid_format: `Enter a ${PIN_LENGTH}-digit PIN.`,
  incorrect_current_pin: 'The current PIN is incorrect.',
  unavailable_pin: 'Choose a different PIN.',
  rate_limited: 'Too many failed attempts. Try again in five minutes.',
  unsupported_policy: 'PIN changes are unavailable under this database’s sign-in policy.',
};

export default function StaffManagementPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const staff = useQuery({
    queryKey: ['manager-staff-accounts', user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase.rpc<StaffAccount>('manager_list_staff_accounts', {});
      if (error) throw error;
      return data ?? [];
    },
  });
  const [dialog, setDialog] = useState<AccountDialog | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [pin, setPin] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const openDialog = (next: AccountDialog | null) => {
    setName(next?.action === 'edit' ? next.account.full_name : '');
    setEmail('');
    setPin('');
    setCurrentPin('');
    setErrorMessage('');
    setDialog(next);
  };

  const account = dialog && dialog.action !== 'create' ? dialog.account : null;
  const ownAccount = account?.id === user?.id;
  const needsCurrentPin = ownAccount && account?.pin_enabled;

  const save = async (event?: FormEvent, clearPin = false) => {
    event?.preventDefault();
    if (!dialog || busy) return;
    setBusy(true);
    setErrorMessage('');
    try {
      if (dialog.action === 'create') {
        const { data, error } = await supabase.functions.invoke<{ id: string }>('admin-create-user', {
          body: { email: email.trim(), full_name: name.trim(), role: 'staff' },
        });
        if (error || !data?.id) {
          const context = error && 'context' in error ? error.context : null;
          const response = context instanceof Response ? await context.json().catch(() => null) : null;
          throw new Error(response?.error || 'Could not create the staff account.');
        }
        toast({ title: 'Staff account created' });
        openDialog({ action: 'pin', account: { id: data.id, full_name: name.trim(), is_active: true, pin_enabled: false } });
      } else if (dialog.action === 'pin') {
        if (!clearPin && (!isValidPin(pin) || (needsCurrentPin && !isValidPin(currentPin)))) {
          throw new Error(`Enter each required ${PIN_LENGTH}-digit PIN.`);
        }
        const { data, error } = await supabase.rpc('manager_manage_staff_pin', {
          p_target_id: dialog.account.id, p_pin: clearPin ? null : pin,
          ...(needsCurrentPin && !clearPin ? { p_current_pin: currentPin } : {}),
        });
        if (error) throw error;
        if (data !== 'saved') throw new Error(pinErrors[data ?? ''] ?? 'Could not save the PIN.');
        toast({ title: clearPin ? 'PIN disabled' : 'PIN saved' });
        openDialog(null);
      } else {
        const action = dialog.action === 'edit' ? 'update' : dialog.account.is_active ? 'deactivate' : 'activate';
        const { error } = await supabase.rpc('manager_manage_staff_account', {
          p_target_id: dialog.account.id, p_action: action,
          ...(action === 'update' ? { p_full_name: name.trim() } : {}),
        });
        if (error) throw error;
        toast({ title: action === 'update' ? 'Name updated' : action === 'activate' ? 'Staff account activated' : 'Staff account deactivated' });
        openDialog(null);
      }
      void staff.refetch();
    } catch (error) {
      const message = (error as { message?: string } | null)?.message;
      setErrorMessage(message || 'Could not save the account. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold text-slate-900 sm:text-3xl">Staff Management</h1>
        <Button type="button" onClick={() => openDialog({ action: 'create' })}><UserPlus className="h-4 w-4" /> Add staff</Button>
      </header>
      <div className="rounded-xl border bg-card">
        {staff.isPending ? <p className="p-4 text-sm text-muted-foreground" role="status">Loading staff accounts…</p>
          : staff.isError ? <div className="flex flex-wrap items-center gap-3 p-4">
            <p role="alert" className="text-sm">Staff accounts could not be loaded.</p>
            <Button size="sm" variant="outline" onClick={() => void staff.refetch()}>Retry</Button>
          </div> : <Table>
            <TableHeader><TableRow>
              <TableHead>Account</TableHead><TableHead>Status</TableHead><TableHead>Sign-in PIN</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow></TableHeader>
            <TableBody>{staff.data.map(row => {
              const self = row.id === user?.id;
              return <TableRow key={row.id}>
                <TableCell><span className="font-medium">{row.full_name}</span>
                  {self && <Badge variant="outline" className="ml-2">You</Badge>}
                </TableCell>
                <TableCell><Badge variant={row.is_active ? 'outline' : 'secondary'}>{row.is_active ? 'Active' : 'Inactive'}</Badge></TableCell>
                <TableCell className="whitespace-nowrap">{row.pin_enabled ? 'PIN set' : 'PIN not set'}</TableCell>
                <TableCell><div className="flex flex-wrap justify-end gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => openDialog({ action: 'edit', account: row })}>Edit</Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => openDialog({ action: 'pin', account: row })}>
                    <KeyRound className="h-4 w-4" /> {row.pin_enabled ? 'Change PIN' : 'Set PIN'}
                  </Button>
                  {!self && <Button type="button" variant="outline" size="sm" onClick={() => openDialog({ action: 'status', account: row })}>
                    {row.is_active ? 'Deactivate' : 'Activate'}
                  </Button>}
                </div></TableCell>
              </TableRow>;
            })}</TableBody>
          </Table>}
      </div>

      <Dialog open={!!dialog} onOpenChange={open => { if (!open && !busy) openDialog(null); }}>
        {dialog && <DialogContent>
          <DialogHeader>
            <DialogTitle>{dialog.action === 'create' ? 'Add staff' : dialog.action === 'edit' ? 'Edit account name'
              : dialog.action === 'pin' ? `${account?.pin_enabled ? 'Change' : 'Set'} sign-in PIN`
              : `${account?.is_active ? 'Deactivate' : 'Activate'} staff account`}</DialogTitle>
            <DialogDescription>{dialog.action === 'create' ? 'Create a staff account, then set its sign-in PIN.'
              : account?.full_name}</DialogDescription>
          </DialogHeader>
          <form className="space-y-4" data-confirm-action={dialog.action === 'create' ? 'Add staff account' : dialog.action === 'edit' ? 'Update staff account' : dialog.action === 'pin' ? 'Save staff PIN' : undefined} onSubmit={save}>
            {(dialog.action === 'create' || dialog.action === 'edit') && <div className="space-y-2">
              <Label htmlFor="staff-name">Full name</Label>
              <Input id="staff-name" value={name} onChange={event => setName(event.target.value)} required />
            </div>}
            {dialog.action === 'create' && <div className="space-y-2">
              <Label htmlFor="staff-email">Email</Label>
              <Input id="staff-email" type="email" value={email} onChange={event => setEmail(event.target.value)} required />
            </div>}
            {dialog.action === 'pin' && <>
              {needsCurrentPin && <div className="space-y-2">
                <Label htmlFor="staff-current-pin">Current PIN</Label>
                <Input id="staff-current-pin" type="password" inputMode="numeric" autoComplete="current-password" pattern={PIN_PATTERN}
                  value={currentPin} maxLength={PIN_LENGTH} onChange={event => setCurrentPin(event.target.value.replace(/\D/g, ''))} required />
              </div>}
              <div className="space-y-2">
                <Label htmlFor="staff-new-pin">New PIN ({PIN_LENGTH} digits)</Label>
                <Input id="staff-new-pin" type="password" inputMode="numeric" autoComplete="new-password" pattern={PIN_PATTERN}
                  value={pin} maxLength={PIN_LENGTH} onChange={event => setPin(event.target.value.replace(/\D/g, ''))} required />
              </div>
            </>}
            {dialog.action === 'status' && account?.is_active && <p className="text-sm text-muted-foreground">
              Deactivation stops sign-in and keeps the account’s transaction history.
            </p>}
            {errorMessage && <p className="text-sm text-destructive" role="alert">{errorMessage}</p>}
            <DialogFooter>
              {dialog.action === 'pin' && account?.pin_enabled && !ownAccount && <Button type="button" variant="destructive"
                disabled={busy} data-confirm-action="Disable staff PIN" data-confirm-variant="destructive" data-confirm-description="The staff member will need a new PIN before they can sign in to POS with a PIN." onClick={() => void save(undefined, true)}>Disable PIN</Button>}
              <Button type="button" variant="outline" disabled={busy} onClick={() => openDialog(null)}>Cancel</Button>
              <Button type="submit" disabled={busy}>{busy ? 'Saving…' : dialog.action === 'status'
                ? account?.is_active ? 'Deactivate' : 'Activate' : 'Save'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>}
      </Dialog>
    </section>
  );
}
