import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { usePagination } from '@/hooks/usePagination';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, ChevronDown, Clock3, Monitor, RefreshCw, ShieldCheck, WifiOff } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { WINESTORE_RELEASE } from '@/lib/appRelease';
import { displayName } from '@/lib/displayName';

interface DeviceRow {
  user_id: string;
  terminal_name: string;
  account_name?: string;
  role: string;
  device_id: string | null;
  current_path: string | null;
  app_version: string | null;
  is_online: boolean | null;
  queue_count: number;
  last_seen: string | null;
  last_sync_at: string | null;
  last_error_at: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  user_agent: string | null;
  platform: string | null;
  current_official_device_id?: string | null;
}

interface ClientErrorRow {
  id: number;
  device_id: string;
  user_id: string;
  terminal_name: string;
  role: string;
  severity: 'warning' | 'error' | 'critical';
  source: string;
  error_code: string | null;
  message: string;
  details: string | null;
  hint: string | null;
  stack: string | null;
  path: string | null;
  app_version: string | null;
  queue_count: number;
  breadcrumbs: Array<{ at: string; category: string; action: string }>;
  is_manual: boolean;
  occurrence_count: number;
  created_at: string;
  last_occurred_at: string;
  resolved_at: string | null;
}

interface HeldOperationRow {
  operation_id: string;
  device_id: string;
  user_id: string;
  terminal_name: string;
  kind: 'sale' | 'return' | 'bottle_purchase' | 'exchange' | 'damage';
  pos_created_at: string;
  attempts: number;
  error_code: string | null;
  error_message: string;
  payload: {
    items?: Array<{ product_id: string; quantity: number; unit_price: number }>;
    return_items?: Array<{ product_id: string; quantity: number; unit_price: number }>;
    bottles?: Array<{ type: string; unit: string; quantity: number; unit_price: number }>;
    cash_received?: number | null;
  };
  status: 'held' | 'retry_requested' | 'retrying' | 'cancel_requested';
  held_at: string;
}

type HealthStatus = 'online' | 'warning' | 'offline';

function deviceStatus(device: DeviceRow, now = Date.now()): HealthStatus {
  if (!device.last_seen || now - new Date(device.last_seen).getTime() > 2 * 60_000 || !device.is_online) return 'offline';
  if (device.queue_count > 0 || (device.last_error_at && now - new Date(device.last_error_at).getTime() < 30 * 60_000)) return 'warning';
  return 'online';
}

function formatTime(value: string | null): string {
  if (!value) return 'Never';
  return new Date(value).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

function DeviceVersion({ version }: { version: string | null }) {
  if (!version) return <span className="text-slate-400">—</span>;
  const current = version === WINESTORE_RELEASE;
  return (
    <Badge
      variant="outline"
      className={current
        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
        : 'border-amber-200 bg-amber-50 text-amber-800'}
    >
      {current ? `-${version}` : `-${version} → -${WINESTORE_RELEASE}`}
    </Badge>
  );
}

function StatusBadge({ status }: { status: HealthStatus }) {
  if (status === 'online') return <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100"><CheckCircle2 className="mr-1 h-3.5 w-3.5" />Online</Badge>;
  if (status === 'warning') return <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100"><AlertTriangle className="mr-1 h-3.5 w-3.5" />Attention</Badge>;
  return <Badge variant="secondary" className="bg-slate-200 text-slate-700"><WifiOff className="mr-1 h-3.5 w-3.5" />Offline</Badge>;
}

export default function DeviceHealthPage() {
  const { toast } = useToast();
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [candidates, setCandidates] = useState<DeviceRow[]>([]);
  const [errors, setErrors] = useState<ClientErrorRow[]>([]);
  const [held, setHeld] = useState<HeldOperationRow[]>([]);
  const [productNames, setProductNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<ClientErrorRow | null>(null);
  const [selectedHeld, setSelectedHeld] = useState<HeldOperationRow | null>(null);
  const [cancelHeldOpen, setCancelHeldOpen] = useState(false);
  const [managingHeld, setManagingHeld] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [showCandidates, setShowCandidates] = useState(false);
  const [registrationTarget, setRegistrationTarget] = useState<DeviceRow | null>(null);
  const [terminalLabel, setTerminalLabel] = useState('');
  const [registering, setRegistering] = useState(false);

  const loadMonitoring = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const [{ data, error }, productsResult] = await Promise.all([
        supabase.rpc('admin_get_pos_monitoring', { p_error_limit: 100 }),
        supabase.from('products').select('id, name'),
      ]);
      if (error) throw error;
      const result = (data || {}) as { devices?: DeviceRow[]; candidates?: DeviceRow[]; errors?: ClientErrorRow[]; held?: HeldOperationRow[] };
      setDevices(result.devices || []);
      setCandidates(result.candidates || []);
      setErrors(result.errors || []);
      setHeld(result.held || []);
      setProductNames(Object.fromEntries((productsResult.data || []).map((product) => [product.id, product.name])));
      setClock(Date.now());
    } catch (error) {
      toast({
        title: 'Unable to load device health',
        description: (error as { message?: string })?.message || 'Please try again.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadMonitoring();
    let refreshTimer: number | undefined;
    const queueRefresh = () => {
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => void loadMonitoring(true), 350);
    };
    // React StrictMode mounts, cleans up, and mounts effects again in
    // development. removeChannel is asynchronous, so reusing a fixed topic can
    // briefly return the old, already-subscribed channel and Supabase then
    // rejects adding the callbacks below. A mount-specific topic avoids that
    // race and is equally valid for Postgres Changes subscriptions.
    const channel = supabase
      .channel(`admin-pos-device-health-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pos_device_health' }, queueRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pos_client_errors' }, queueRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pos_held_operations' }, queueRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pos_official_devices' }, queueRefresh)
      .subscribe();
    // Realtime refreshes this page immediately. Keep only a low-frequency
    // reconciliation so leaving the admin page open cannot generate a large
    // PostgREST bill.
    const fallback = window.setInterval(() => void loadMonitoring(true), 5 * 60_000);
    const clockTimer = window.setInterval(() => setClock(Date.now()), 15_000);
    return () => {
      window.clearTimeout(refreshTimer);
      window.clearInterval(fallback);
      window.clearInterval(clockTimer);
      void supabase.removeChannel(channel);
    };
  }, [loadMonitoring]);

  const counts = useMemo(() => devices.reduce((result, device) => {
    result[deviceStatus(device, clock)] += 1;
    return result;
  }, { online: 0, warning: 0, offline: 0 }), [devices, clock]);
  const unresolved = errors.filter((error) => !error.resolved_at);

  const resolveSelected = async () => {
    if (!selected) return;
    setResolving(true);
    try {
      const { error } = await supabase.rpc('admin_resolve_pos_error', { p_error_id: selected.id });
      if (error) throw error;
      setSelected(null);
      await loadMonitoring(true);
      toast({ title: 'Issue marked resolved' });
    } catch (error) {
      toast({ title: 'Could not resolve issue', description: (error as { message?: string })?.message, variant: 'destructive' });
    } finally {
      setResolving(false);
    }
  };

  const manageHeld = async (action: 'retry' | 'cancel') => {
    if (!selectedHeld) return;
    setManagingHeld(true);
    try {
      const { error } = await supabase.rpc('admin_manage_held_pos_operation', {
        p_operation_id: selectedHeld.operation_id,
        p_action: action,
      });
      if (error) throw error;
      setCancelHeldOpen(false);
      setSelectedHeld(null);
      await loadMonitoring(true);
      toast({
        title: action === 'retry' ? 'Retry requested' : 'Cancellation requested',
        description: 'The terminal will apply this command during its next synchronization check.',
      });
    } catch (error) {
      toast({ title: 'Could not update held transaction', description: (error as { message?: string })?.message, variant: 'destructive' });
    } finally {
      setManagingHeld(false);
    }
  };

  const openRegistration = (device: DeviceRow) => {
    const account = displayName(device.account_name, displayName(device.terminal_name, 'Staff'));
    const staffNumber = account.match(/staff\s*0?(\d+)/i)?.[1];
    setTerminalLabel(device.role === 'manager' ? 'Manager POS' : staffNumber ? `Staff POS ${staffNumber}` : `${account} POS`);
    setRegistrationTarget(device);
  };

  const registerOfficialDevice = async () => {
    if (!registrationTarget?.device_id || !terminalLabel.trim()) return;
    setRegistering(true);
    try {
      const { error } = await supabase.rpc('admin_register_official_pos_device', {
        p_user_id: registrationTarget.user_id,
        p_device_id: registrationTarget.device_id,
        p_terminal_label: terminalLabel.trim(),
      });
      if (error) throw error;
      const replaced = Boolean(registrationTarget.current_official_device_id);
      setRegistrationTarget(null);
      await loadMonitoring(true);
      toast({
        title: replaced ? 'Official terminal replaced' : 'Official terminal registered',
        description: `${terminalLabel.trim()} is now the only monitored browser for this account.`,
      });
    } catch (error) {
      toast({ title: 'Could not register terminal', description: (error as { message?: string })?.message, variant: 'destructive' });
    } finally {
      setRegistering(false);
    }
  };

  const { pageSize } = useDashboardPageSize(12, 300, 85);
  const devicesPage = usePagination({ data: devices, itemsPerPage: pageSize });
  const candidatesPage = usePagination({ data: candidates, itemsPerPage: pageSize });
  const browserNames = new Map(candidates.flatMap(device => device.device_id ? [device.device_id] : [])
    .sort().map((id, index) => [id, `Browser ${index + 1}`]));
  const heldPage = usePagination({ data: held, itemsPerPage: pageSize });
  const errorsPage = usePagination({ data: errors, itemsPerPage: pageSize });

  return (
    <Tabs defaultValue="terminals" className="w-full space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-950">Device Health</h1>
          <p className="mt-1 text-sm text-slate-500">Live status and diagnostics for staff POS and manager terminals. Latest release: -{WINESTORE_RELEASE}</p>
        </div>
        <Button variant="outline" onClick={() => void loadMonitoring()} disabled={loading}>
          <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />Refresh
        </Button>
      </div>

      <TabsList className="h-auto max-w-full flex-wrap justify-start">
        <TabsTrigger value="terminals">Terminals</TabsTrigger>
        <TabsTrigger value="browsers">Browsers</TabsTrigger>
        <TabsTrigger value="held">Held bills</TabsTrigger>
        <TabsTrigger value="errors">Errors</TabsTrigger>
        <TabsTrigger value="summary">Summary</TabsTrigger>
      </TabsList>
      <TabsContent value="summary">
      <div className="grid grid-cols-2 gap-2 xl:grid-cols-5">
        <Card><CardContent className="flex items-center justify-between p-4"><div><p className="text-sm text-slate-500">Online</p><p className="text-2xl font-semibold text-emerald-700">{counts.online}</p></div><Activity className="h-7 w-7 text-emerald-500" /></CardContent></Card>
        <Card><CardContent className="flex items-center justify-between p-4"><div><p className="text-sm text-slate-500">Need attention</p><p className="text-2xl font-semibold text-amber-700">{counts.warning}</p></div><AlertTriangle className="h-7 w-7 text-amber-500" /></CardContent></Card>
        <Card><CardContent className="flex items-center justify-between p-4"><div><p className="text-sm text-slate-500">Offline</p><p className="text-2xl font-semibold text-slate-700">{counts.offline}</p></div><WifiOff className="h-7 w-7 text-slate-400" /></CardContent></Card>
        <Card><CardContent className="flex items-center justify-between p-4"><div><p className="text-sm text-slate-500">Open errors</p><p className="text-2xl font-semibold text-red-700">{unresolved.length}</p></div><Clock3 className="h-7 w-7 text-red-400" /></CardContent></Card>
        <Card><CardContent className="flex items-center justify-between p-4"><div><p className="text-sm text-slate-500">Held bills</p><p className="text-2xl font-semibold text-violet-700">{held.length}</p></div><AlertTriangle className="h-7 w-7 text-violet-400" /></CardContent></Card>
      </div>

      </TabsContent>
      <TabsContent value="terminals">
      <Card>
        <CardHeader className="border-b bg-slate-50 py-4"><CardTitle className="flex items-center gap-2 text-base"><ShieldCheck className="h-4 w-4 text-emerald-600" />Official terminals</CardTitle></CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow><TableHead>Terminal</TableHead><TableHead>Status</TableHead><TableHead>Queued</TableHead><TableHead>Last seen</TableHead><TableHead>Last sync</TableHead><TableHead>Version</TableHead><TableHead>Current page</TableHead></TableRow></TableHeader>
              <TableBody>
                {devicesPage.currentData.map((device, index) => (
                  <TableRow key={device.device_id || `${device.user_id}-${index}`}>
                    <TableCell><div className="flex items-center gap-2"><Monitor className="h-4 w-4 text-slate-400" /><div><p className="font-medium text-slate-900">{displayName(device.terminal_name, 'Unnamed register')}</p><p className="text-xs capitalize text-slate-500">{displayName(device.account_name, device.role.replace('_', ' '))}</p></div></div></TableCell>
                    <TableCell><StatusBadge status={deviceStatus(device, clock)} /></TableCell>
                    <TableCell><span className={device.queue_count ? 'font-semibold text-amber-700' : 'text-slate-500'}>{device.queue_count}</span></TableCell>
                    <TableCell className="whitespace-nowrap text-sm">{formatTime(device.last_seen)}</TableCell>
                    <TableCell className="whitespace-nowrap text-sm">{formatTime(device.last_sync_at)}</TableCell>
                    <TableCell><DeviceVersion version={device.app_version} /></TableCell>
                    <TableCell className="max-w-48 truncate text-sm text-slate-500">{device.current_path || '—'}</TableCell>
                  </TableRow>
                ))}
                {!loading && devices.length === 0 && <TableRow><TableCell colSpan={7} className="h-28 text-center text-slate-500">No official terminals registered. Open browser sessions below to register the four shop terminals.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
        <DashboardPagination page={devicesPage} />

      </TabsContent>
      <TabsContent value="browsers">
      <Card>
        <button type="button" onClick={() => setShowCandidates((value) => !value)} className="flex w-full items-center justify-between border-b bg-slate-50 px-6 py-4 text-left">
          <div><CardTitle className="text-base">Browser sessions</CardTitle><p className="mt-1 text-sm text-slate-500">Register or replace an official shop terminal. Temporary laptop profiles remain unmonitored.</p></div>
          <div className="flex items-center gap-2"><Badge variant="secondary">{candidates.length}</Badge><ChevronDown className={`h-4 w-4 transition-transform ${showCandidates ? 'rotate-180' : ''}`} /></div>
        </button>
        {showCandidates && <CardContent className="p-0"><div className="overflow-x-auto"><Table>
          <TableHeader><TableRow><TableHead>Account</TableHead><TableHead>Last seen</TableHead><TableHead>Version</TableHead><TableHead>Browser device</TableHead><TableHead>Platform</TableHead><TableHead className="text-right">Action</TableHead></TableRow></TableHeader>
          <TableBody>
            {candidatesPage.currentData.map((device) => <TableRow key={device.device_id || device.user_id}>
              <TableCell><p className="font-medium">{displayName(device.account_name, 'Unknown user')}</p><p className="text-xs capitalize text-slate-500">{device.role.replace('_', ' ')}</p></TableCell>
              <TableCell className="whitespace-nowrap">{formatTime(device.last_seen)}</TableCell>
              <TableCell><DeviceVersion version={device.app_version} /></TableCell>
              <TableCell>{browserNames.get(device.device_id ?? '') ?? 'Unidentified browser'}</TableCell>
              <TableCell className="max-w-56 truncate text-sm text-slate-500" title={device.user_agent || ''}>{device.platform || 'Unknown'}</TableCell>
              <TableCell className="text-right"><Button size="sm" onClick={() => openRegistration(device)}>{device.current_official_device_id ? 'Replace official' : 'Register official'}</Button></TableCell>
            </TableRow>)}
            {!loading && candidates.length === 0 && <TableRow><TableCell colSpan={6} className="h-24 text-center text-slate-500">No unregistered browser sessions.</TableCell></TableRow>}
          </TableBody>
        </Table></div></CardContent>}
      </Card>
        <DashboardPagination page={candidatesPage} />

      </TabsContent>
      <TabsContent value="held">
      <Card>
        <CardHeader className="border-b bg-slate-50 py-4"><CardTitle className="text-base">Held transactions</CardTitle></CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow><TableHead>Terminal</TableHead><TableHead>Type</TableHead><TableHead>Bill time</TableHead><TableHead>Attempts</TableHead><TableHead>Reason</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Review</TableHead></TableRow></TableHeader>
              <TableBody>
                {heldPage.currentData.map((operation) => <TableRow key={operation.operation_id}>
                  <TableCell className="font-medium">{displayName(operation.terminal_name, 'Unnamed register')}</TableCell>
                  <TableCell className="capitalize">{operation.kind.replace(/_/g, ' ')}</TableCell>
                  <TableCell className="whitespace-nowrap">{formatTime(operation.pos_created_at)}</TableCell>
                  <TableCell>{operation.attempts}</TableCell>
                  <TableCell className="max-w-80 truncate text-red-700">{operation.error_code ? `${operation.error_code}: ` : ''}{operation.error_message}</TableCell>
                  <TableCell><Badge variant="outline" className="capitalize">{operation.status.replace(/_/g, ' ')}</Badge></TableCell>
                  <TableCell className="text-right"><Button size="sm" variant="outline" onClick={() => setSelectedHeld(operation)}>Review</Button></TableCell>
                </TableRow>)}
                {!loading && held.length === 0 && <TableRow><TableCell colSpan={7} className="h-24 text-center text-slate-500">No transactions are being held.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
        <DashboardPagination page={heldPage} />

      </TabsContent>
      <TabsContent value="errors">
      <Card>
        <CardHeader className="border-b bg-slate-50 py-4"><CardTitle className="text-base">Recent errors</CardTitle></CardHeader>
        <CardContent className="p-0">
          <div className="divide-y">
            {errorsPage.currentData.map((error) => (
              <button key={error.id} type="button" onClick={() => setSelected(error)} className="flex w-full items-start gap-3 p-4 text-left transition-colors hover:bg-slate-50">
                <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${error.resolved_at ? 'bg-slate-300' : error.severity === 'critical' ? 'bg-red-600' : error.severity === 'warning' ? 'bg-amber-500' : 'bg-red-400'}`} />
                <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><p className="font-medium text-slate-900">{displayName(error.terminal_name, 'Unnamed register')}</p>{error.is_manual && <Badge variant="outline">Problem report</Badge>}{error.resolved_at && <Badge variant="secondary">Resolved</Badge>}{error.occurrence_count > 1 && <Badge variant="outline">{error.occurrence_count} times</Badge>}</div><p className="mt-1 truncate text-sm text-slate-700">{error.message}</p><p className="mt-1 text-xs text-slate-500">{error.source} · {formatTime(error.last_occurred_at)} · {error.queue_count} queued</p></div>
              </button>
            ))}
            {!loading && errors.length === 0 && <div className="py-12 text-center text-sm text-slate-500">No client errors reported in the last 30 days.</div>}
          </div>
        </CardContent>
      </Card>
        <DashboardPagination page={errorsPage} />

      </TabsContent>
      <Dialog open={Boolean(selected)} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>{selected?.is_manual ? 'Terminal problem report' : 'Client error details'}</DialogTitle><DialogDescription>{displayName(selected?.terminal_name, 'Unnamed register')} · {formatTime(selected?.last_occurred_at || null)}</DialogDescription></DialogHeader>
          {selected && <div className="space-y-4 text-sm">
            <div className="rounded-lg border bg-slate-50 p-3"><p className="font-semibold text-slate-900">{selected.error_code ? `${selected.error_code}: ` : ''}{selected.message}</p>{selected.details && <p className="mt-2 whitespace-pre-wrap text-slate-600">{selected.details}</p>}{selected.hint && <p className="mt-2 text-slate-600">Hint: {selected.hint}</p>}</div>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4"><div><dt className="text-slate-500">Source</dt><dd className="font-medium">{selected.source}</dd></div><div><dt className="text-slate-500">Queue</dt><dd className="font-medium">{selected.queue_count}</dd></div><div><dt className="text-slate-500">Version</dt><dd className="font-medium">{selected.app_version || '—'}</dd></div><div><dt className="text-slate-500">Page</dt><dd className="truncate font-medium">{selected.path || '—'}</dd></div></dl>
            <div><h3 className="mb-2 font-semibold text-slate-900">Recent safe actions</h3><div className="max-h-52 divide-y overflow-y-auto rounded-lg border">{(selected.breadcrumbs || []).map((item, index) => <div key={`${item.at}-${index}`} className="flex gap-3 px-3 py-2"><span className="w-36 shrink-0 text-xs text-slate-500">{formatTime(item.at)}</span><span><span className="font-medium capitalize">{item.category}:</span> {item.action}</span></div>)}{!selected.breadcrumbs?.length && <p className="p-3 text-slate-500">No recent actions were available.</p>}</div></div>
            {selected.stack && <details><summary className="cursor-pointer font-semibold text-slate-700">Technical stack</summary><pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded bg-slate-950 p-3 text-xs text-slate-200">{selected.stack}</pre></details>}
          </div>}
          <DialogFooter>{selected && !selected.resolved_at && <Button onClick={() => void resolveSelected()} disabled={resolving}>{resolving ? 'Saving…' : 'Mark resolved'}</Button>}</DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(registrationTarget)} onOpenChange={(open) => !open && setRegistrationTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{registrationTarget?.current_official_device_id ? 'Replace official terminal' : 'Register official terminal'}</DialogTitle><DialogDescription>{displayName(registrationTarget?.account_name, 'Unknown user')} · {browserNames.get(registrationTarget?.device_id ?? '') ?? 'Unidentified browser'}. Only this browser will contribute health, errors, and held bills for the account.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="terminal-label">Terminal name</Label><Input id="terminal-label" value={terminalLabel} onChange={(event) => setTerminalLabel(event.target.value.slice(0, 80))} placeholder="Staff POS 1" /></div>
          {registrationTarget?.current_official_device_id && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">This account already has an official browser. Confirming will replace it; the previous browser becomes a temporary session.</div>}
          <DialogFooter><Button variant="outline" onClick={() => setRegistrationTarget(null)} disabled={registering}>Cancel</Button><Button onClick={() => void registerOfficialDevice()} disabled={registering || !terminalLabel.trim()}>{registering ? 'Registering…' : 'Confirm registration'}</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(selectedHeld)} onOpenChange={(open) => !open && setSelectedHeld(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>Held transaction</DialogTitle><DialogDescription>{displayName(selectedHeld?.terminal_name, 'Unnamed register')} · {formatTime(selectedHeld?.pos_created_at || null)}</DialogDescription></DialogHeader>
          {selectedHeld && <div className="space-y-4 text-sm">
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-900"><p className="font-semibold">{selectedHeld.error_code || 'Synchronization error'}</p><p className="mt-1">{selectedHeld.error_message}</p><p className="mt-2 text-xs">Failed {selectedHeld.attempts} time{selectedHeld.attempts === 1 ? '' : 's'} · Status: {selectedHeld.status.replace(/_/g, ' ')}</p></div>
            <div><h3 className="mb-2 font-semibold">Sale items</h3><div className="divide-y rounded-lg border">{(selectedHeld.payload.items || []).map((item, index) => <div key={`${item.product_id}-${index}`} className="flex justify-between p-3"><span>{productNames[item.product_id] || item.product_id}</span><span>{item.quantity} × Rs{Number(item.unit_price).toFixed(2)}</span></div>)}{!selectedHeld.payload.items?.length && <p className="p-3 text-slate-500">No sale items.</p>}</div></div>
            {Boolean(selectedHeld.payload.return_items?.length) && <div><h3 className="mb-2 font-semibold">Return items</h3><div className="divide-y rounded-lg border">{selectedHeld.payload.return_items!.map((item, index) => <div key={`${item.product_id}-${index}`} className="flex justify-between p-3"><span>{productNames[item.product_id] || item.product_id}</span><span>{item.quantity} × Rs{Number(item.unit_price).toFixed(2)}</span></div>)}</div></div>}
            {Boolean(selectedHeld.payload.bottles?.length) && <div><h3 className="mb-2 font-semibold">Empty bottles</h3><div className="divide-y rounded-lg border">{selectedHeld.payload.bottles!.map((bottle, index) => <div key={`${bottle.type}-${bottle.unit}-${index}`} className="flex justify-between p-3"><span>{bottle.type} · {bottle.unit}</span><span>{bottle.quantity} × Rs{Number(bottle.unit_price).toFixed(2)}</span></div>)}</div></div>}
          </div>}
          <DialogFooter className="gap-2 sm:justify-between">
            <Button variant="destructive" onClick={() => setCancelHeldOpen(true)} disabled={managingHeld || selectedHeld?.status === 'cancel_requested'}>Cancel transaction</Button>
            <Button onClick={() => void manageHeld('retry')} disabled={managingHeld || selectedHeld?.status === 'retry_requested'}>{managingHeld ? 'Saving…' : 'Retry transaction'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={cancelHeldOpen} onOpenChange={setCancelHeldOpen}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Cancel this held transaction?</AlertDialogTitle><AlertDialogDescription>This permanently removes the bill from the terminal queue. Its local stock reservation will also be released. Use this only after confirming the bill should not be recorded.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel disabled={managingHeld}>Keep transaction</AlertDialogCancel><AlertDialogAction className="bg-red-600 hover:bg-red-700" onClick={(event) => { event.preventDefault(); void manageHeld('cancel'); }} disabled={managingHeld}>{managingHeld ? 'Cancelling…' : 'Cancel permanently'}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Tabs>
  );
}
