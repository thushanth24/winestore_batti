import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import '@/types/supabase_rpc';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { usePagination } from '@/hooks/usePagination';
import { PaginationControls } from '@/components/ui/PaginationControls';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DashboardTabPanel } from '@/components/layout/DashboardTabPanel';
import { drawerBusinessDate } from '@/lib/cashierDrawerDate';
import { displayName } from '@/lib/displayName';

interface SessionRow { id:string; cashier_id:string; terminal_id:string; status:string; business_date?:string|null; daily_drawer_date?:string|null; opening_cash:number; opened_at:string; closed_at:string|null; expected_cash:number|null; actual_cash:number|null; cash_difference:number|null; reconciliation_note:string|null }
interface TerminalRow { id:string; label:string|null; last_seen_at:string; last_user_id:string|null }

export default function CashierSessionsPage({ readOnly = false }: { readOnly?: boolean }) {
  const [sessions,setSessions]=useState<SessionRow[]>([]); const [names,setNames]=useState<Record<string,string>>({});
  const [terminals,setTerminals]=useState<TerminalRow[]>([]);
  const [target,setTarget]=useState<SessionRow|null>(null); const [actual,setActual]=useState(''); const [note,setNote]=useState('');
  const { toast }=useToast();
  const [reconciling, setReconciling] = useState(false);
  const { compact, pageSize } = useDashboardPageSize(12, 330, 85);
  const sessionPage = usePagination({ data: sessions, itemsPerPage: pageSize });
  const terminalPage = usePagination({ data: terminals, itemsPerPage: Math.min(6, pageSize) });
  const terminalNames = new Map(terminals.map(terminal => [terminal.id, terminal.label]));
  const load=async()=>{
    const [open, closed, terminalResult] = await Promise.all([
      supabase.from('cashier_sessions').select('*').neq('status', 'closed').order('opened_at'),
      supabase.from('cashier_sessions').select('*').eq('status', 'closed').order('opened_at', { ascending: false }).limit(200),
      supabase.from('pos_terminals').select('id,label,last_seen_at,last_user_id').order('last_seen_at',{ascending:false}),
    ]);
    const error = open.error ?? closed.error;
    if(error){toast({title:'Could not load sessions',description:error.message,variant:'destructive'});return;}
    const rows = [...(open.data || []), ...(closed.data || [])] as SessionRow[];
    setSessions(rows);
    const loadedTerminals = (terminalResult.data || []) as TerminalRow[];
    if (!terminalResult.error) setTerminals(loadedTerminals);
    const ids = [...new Set([...rows.map(row => row.cashier_id), ...loadedTerminals.flatMap(terminal => terminal.last_user_id ? [terminal.last_user_id] : [])])];
    if(ids.length){const result=await supabase.from('profiles').select('id,full_name').in('id',ids);setNames(Object.fromEntries((result.data||[]).map(p=>[p.id,p.full_name])));}
  };
  useEffect(()=>{void load();},[]);
  const reconcile = async () => {
    if (readOnly || !target || reconciling) return;
    setReconciling(true);
    try {
      const { error } = await supabase.rpc('reconcile_cashier_session', {
        p_session_id: target.id, p_actual_cash: Number(actual), p_note: note,
      });
      if (error) {
        toast({ title: 'Reconciliation failed', description: error.message, variant: 'destructive' });
        return;
      }
      toast({ title: 'Session reconciled' });
      setTarget(null);
      await load();
    } finally {
      setReconciling(false);
    }
  };
  return <Tabs defaultValue="sessions" className={compact ? "space-y-3" : "space-y-6"}><div><h1 className="text-3xl font-bold">Cashier Sessions</h1><p className="text-muted-foreground">Drawer reconciliation and multi-terminal activity</p></div>
    {compact && (
      <TabsList>
        <TabsTrigger value="sessions">Recent sessions</TabsTrigger>
        <TabsTrigger value="terminals">Terminal activity</TabsTrigger>
      </TabsList>
    )}
    <DashboardTabPanel compact={compact} value="terminals">
    <Card><CardHeader><CardTitle>Terminal activity</CardTitle></CardHeader><CardContent><div className="grid gap-3 md:grid-cols-3">{(compact ? terminalPage.currentData : terminals).map(terminal=><div key={terminal.id} className="rounded-lg border p-3"><p className="font-medium">{displayName(terminal.label, 'Unnamed register')}</p><p className="text-sm text-muted-foreground">Last seen {new Date(terminal.last_seen_at).toLocaleString()}</p><p className="text-xs text-muted-foreground">{terminal.last_user_id ? displayName(names[terminal.last_user_id], 'Unknown cashier') : 'No cashier'}</p></div>)}</div></CardContent></Card>
      {compact && (
        <PaginationControls compact currentPage={terminalPage.currentPage} totalPages={terminalPage.totalPages} onPageChange={terminalPage.goToPage} canGoNext={terminalPage.canGoNext} canGoPrevious={terminalPage.canGoPrevious} />
      )}
    </DashboardTabPanel>
    <DashboardTabPanel compact={compact} value="sessions">
      <Card>
        <CardHeader><CardTitle>Recent sessions</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              {['Cashier', 'Terminal', 'Business date', 'Opened', 'Status', 'Expected', 'Actual', 'Difference'].map(label => (
                <TableHead key={label} scope="col">{label}</TableHead>
              ))}
              {!readOnly && <TableHead scope="col"><span className="sr-only">Actions</span></TableHead>}
            </TableRow></TableHeader>
            <TableBody>{(compact ? sessionPage.currentData : sessions).map(row => <TableRow key={row.id}>
              <TableCell>{displayName(names[row.cashier_id], 'Unknown cashier')}</TableCell>
              <TableCell>{displayName(terminalNames.get(row.terminal_id), 'Unnamed register')}</TableCell>
              <TableCell>{drawerBusinessDate(row)}</TableCell>
              <TableCell>{new Date(row.opened_at).toLocaleString()}</TableCell>
              <TableCell>{row.status.replace('_', ' ')}</TableCell>
              <TableCell>{row.expected_cash == null ? '—' : `Rs ${Number(row.expected_cash).toFixed(2)}`}</TableCell>
              <TableCell>{row.actual_cash == null ? '—' : `Rs ${Number(row.actual_cash).toFixed(2)}`}</TableCell>
              <TableCell>{row.cash_difference == null ? '—' : `Rs ${Number(row.cash_difference).toFixed(2)}`}</TableCell>
              {!readOnly && <TableCell>{row.status !== 'closed' && <Button size="sm" onClick={() => {
                setActual(''); setNote(''); setTarget(row);
              }}>Reconcile</Button>}</TableCell>}
            </TableRow>)}</TableBody>
          </Table>
        </CardContent>
      </Card>
      {compact && (
        <PaginationControls compact currentPage={sessionPage.currentPage} totalPages={sessionPage.totalPages} onPageChange={sessionPage.goToPage} canGoNext={sessionPage.canGoNext} canGoPrevious={sessionPage.canGoPrevious} />
      )}
    </DashboardTabPanel>
    {!readOnly && <Dialog open={Boolean(target)} onOpenChange={open=>{if(!open && !reconciling)setTarget(null);}}><DialogContent><DialogHeader><DialogTitle>Reconcile drawer</DialogTitle></DialogHeader><p className="text-sm">Expected: <strong>{target?.expected_cash == null ? 'Unrecorded' : `Rs ${Number(target.expected_cash).toFixed(2)}`}</strong></p>{target?.status==='active'&&<p className="text-sm">This closes the active drawer. Check for unsynced bills on the register and count the physical cash before confirming.</p>}<div className="space-y-2"><Label>Actual counted cash</Label><Input type="number" min="0" step="0.01" value={actual} onChange={e=>setActual(e.target.value)} /></div><div className="space-y-2"><Label>Reconciliation note</Label><Input value={note} onChange={e=>setNote(e.target.value)} /></div><Button disabled={reconciling||!actual||Number(actual)<0||!note.trim()} onClick={()=>void reconcile()}>Complete reconciliation</Button></DialogContent></Dialog>}
  </Tabs>;
}

