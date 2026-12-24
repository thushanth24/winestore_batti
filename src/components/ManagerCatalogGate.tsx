import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function ManagerCatalogGate({ children }: { children: ReactNode }) {
  const { profile } = useAuth();
  if (profile?.role !== 'manager') return <>{children}</>;
  return <CatalogUnlock key={profile.id}>{children}</CatalogUnlock>;
}

function CatalogUnlock({ children }: { children: ReactNode }) {
  const [access, setAccess] = useState<'checking' | 'locked' | 'unlocked' | 'error'>('checking');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const submitting = useRef(false);

  const checkAccess = useCallback(async () => {
    if (submitting.current) return;
    const version = ++request.current;
    const { data, error } = await supabase.rpc('manager_catalog_unlocked');
    if (version !== request.current) return;
    setAccess(error ? 'error' : data === true ? 'unlocked' : 'locked');
  }, []);

  useEffect(() => {
    void checkAccess();
    const check = () => void checkAccess();
    const timer = window.setInterval(check, 60_000);
    window.addEventListener('focus', check);
    return () => {
      request.current++;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [checkAccess]);

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    request.current++;
    setBusy(true);
    setError('');
    try {
      const { data, error } = await supabase.rpc('unlock_manager_catalog', { p_pin: pin });
      if (error) throw error;
      if (data === 'unlocked') setAccess('unlocked');
      else setError(data === 'rate_limited' ? 'Too many attempts. Try again in a few minutes.' : 'Incorrect Manager Lock PIN.');
    } catch (failure) {
      setError((failure as { message?: string }).message ?? 'Could not unlock Catalog.');
    } finally {
      setPin('');
      setBusy(false);
      submitting.current = false;
    }
  }

  if (access === 'unlocked') return <>{children}</>;
  return (
    <Card className="mx-auto max-w-md">
      <CardHeader><CardTitle>Unlock Catalog</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {access === 'checking' && <p role="status">Checking access…</p>}
        {access === 'error' && <>
          <p role="alert">Could not check Catalog access.</p>
          <Button type="button" onClick={() => { setAccess('checking'); void checkAccess(); }}>Retry</Button>
        </>}
        {access === 'locked' && (
          <form className="space-y-3" onSubmit={unlock}>
            <div className="space-y-1.5">
              <Label htmlFor="catalog-pin">Manager Lock PIN</Label>
              <Input id="catalog-pin" type="password" inputMode="numeric" autoComplete="off"
                minLength={4} maxLength={8} pattern="[0-9]{4,8}" required
                disabled={busy} value={pin} onChange={event => setPin(event.target.value.replace(/\D/g, ''))} />
            </div>
            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
            <Button type="submit" disabled={busy || pin.length < 4}>{busy ? 'Unlocking…' : 'Unlock'}</Button>
          </form>
        )}
        <Button asChild variant="outline"><Link to="/dashboard/stock-overview">Back to Shelf Stock</Link></Button>
      </CardContent>
    </Card>
  );
}
