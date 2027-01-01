import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { usePagination } from '@/hooks/usePagination';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { Shield, Calendar, User } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { displayName } from '@/lib/displayName';
import '@/types/supabase_rpc';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

interface AuditLog {
  id: string;
  user_id: string;
  old_role: string;
  new_role: string;
  changed_by: string;
  changed_at: string;
  reason: string | null;
}

interface UserProfile {
  id: string;
  full_name: string;
  email: string;
}

interface AuditLogWithProfiles extends AuditLog {
  user_profile: UserProfile;
  changed_by_profile: UserProfile;
}

interface AccountAudit {
  id: string;
  actor_id: string;
  target_id: string;
  action: string;
  old_role: string | null;
  new_role: string | null;
  occurred_at: string;
}
interface OperationalAudit { id:string; event_type:string; actor_id:string|null; subject_type:string; subject_id:string|null; details:Record<string,unknown>; occurred_at:string }

const accountSubjectTypes = new Set(['profile', 'user', 'account']);

export default function AuditLogsPage() {
  const [auditLogs, setAuditLogs] = useState<AuditLogWithProfiles[]>([]);
  const [accountLogs, setAccountLogs] = useState<AccountAudit[]>([]);
  const [accountNames, setAccountNames] = useState<Record<string, string>>({});
  const [operationalLogs,setOperationalLogs]=useState<OperationalAudit[]>([]);
  const [retention,setRetention]=useState('permanent');
  const [retentionDraft, setRetentionDraft] = useState<string | null>(null);
  const [savingRetention, setSavingRetention] = useState(false);
  const [loading, setLoading] = useState(true);
  const [dateRange, setDateRange] = useState({
    from: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
    to: new Date().toISOString().split('T')[0],
  });
  const { toast } = useToast();
  const { profile }=useAuth();

  useEffect(() => {
    fetchAuditLogs();
  }, []);

  const fetchAuditLogs = async () => {
    try {
      const operational=await supabase.from('operational_audit').select('*')
        .gte('occurred_at',`${dateRange.from}T00:00:00`).lte('occurred_at',`${dateRange.to}T23:59:59`)
        .order('occurred_at',{ascending:false}).limit(500);
      if(operational.error) throw operational.error;
      setOperationalLogs((operational.data||[]) as OperationalAudit[]);
      const retentionResult=await supabase.from('audit_retention_settings').select('retention').single();
      if(!retentionResult.error&&retentionResult.data)setRetention(retentionResult.data.retention);
      const { data: accounts, error: accountsError } = await supabase
        .from('user_account_audit')
        .select('id, actor_id, target_id, action, old_role, new_role, occurred_at')
        .gte('occurred_at', `${dateRange.from}T00:00:00`)
        .lte('occurred_at', `${dateRange.to}T23:59:59`)
        .order('occurred_at', { ascending: false });
      if (accountsError) throw accountsError;
      setAccountLogs(accounts || []);
      const accountIds = [...new Set([
        ...(accounts || []).flatMap(log => [log.actor_id, log.target_id]),
        ...(operational.data || []).flatMap(log => accountSubjectTypes.has(log.subject_type) && log.subject_id ? [log.subject_id] : []),
      ])];
      if (accountIds.length) {
        const { data: names, error: namesError } = await supabase.from('profiles')
          .select('id, full_name').in('id', accountIds);
        if (namesError) throw namesError;
        setAccountNames(Object.fromEntries((names || []).map(p => [p.id, p.full_name])));
      } else {
        setAccountNames({});
      }
      // First fetch audit logs
      const { data: logsData, error: logsError } = await supabase
        .from('role_change_audit')
        .select('*')
        .gte('changed_at', `${dateRange.from}T00:00:00`)
        .lte('changed_at', `${dateRange.to}T23:59:59`)
        .order('changed_at', { ascending: false });

      if (logsError) throw logsError;

      if (!logsData || logsData.length === 0) {
        setAuditLogs([]);
        return;
      }

      // Get unique user IDs
      const userIds = [...new Set([
        ...logsData.map(log => log.user_id),
        ...logsData.map(log => log.changed_by)
      ].filter(Boolean))];

      // Fetch user profiles
      const { data: profilesData, error: profilesError } = await supabase
        .from('profiles')
        .select('id, full_name, email')
        .in('id', userIds);

      if (profilesError) throw profilesError;

      // Create profiles map
      const profilesMap = (profilesData || []).reduce((acc, profile) => {
        acc[profile.id] = profile;
        return acc;
      }, {} as Record<string, UserProfile>);

      // Combine data
      const enrichedLogs = logsData.map(log => ({
        ...log,
        user_profile: profilesMap[log.user_id] || { 
          id: log.user_id, 
          full_name: 'Unknown User', 
          email: 'unknown@example.com' 
        },
        changed_by_profile: profilesMap[log.changed_by] || { 
          id: log.changed_by, 
          full_name: 'Unknown User', 
          email: 'unknown@example.com' 
        }
      }));

      setAuditLogs(enrichedLogs);
    } catch (error) {
      console.error('Error fetching audit logs:', error);
      toast({
        title: 'Error',
        description: 'Failed to fetch audit logs',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleDateRangeChange = () => {
    setLoading(true);
    fetchAuditLogs();
  };

  const getRoleBadgeVariant = (role: string) => {
    switch (role) {
      case 'super_admin': return 'destructive';
      case 'admin': return 'secondary';
      case 'staff': return 'default';
      default: return 'outline';
    }
  };

  const formatRole = (role: string) => {
    return role.replace('_', ' ').toUpperCase();
  };

  const saveRetention = async () => {
    if (!retentionDraft || retentionDraft === retention || savingRetention) return;
    setSavingRetention(true);
    try {
      const { error } = await supabase.rpc('configure_audit_retention', { p_retention: retentionDraft });
      if (error) throw error;
      setRetention(retentionDraft);
      setRetentionDraft(null);
      toast({ title: 'Audit retention updated' });
    } catch (error) {
      toast({ title: 'Could not update retention', description: (error as { message?: string }).message, variant: 'destructive' });
    } finally {
      setSavingRetention(false);
    }
  };

  const { pageSize } = useDashboardPageSize(12, 300, 85);
  const operationalLogsPage = usePagination({ data: operationalLogs, itemsPerPage: pageSize });
  const accountLogsPage = usePagination({ data: accountLogs, itemsPerPage: pageSize });
  const auditLogsPage = usePagination({ data: auditLogs, itemsPerPage: pageSize });

  if (loading) {
    return <div>Loading audit logs...</div>;
  }

  return (
    <Tabs defaultValue="operational" className="w-full space-y-3">
      <div>
        <h1 className="text-3xl font-bold">Audit Logs</h1>
        <p className="text-muted-foreground">Track role changes and security events</p>
      </div>

      <TabsList className="h-auto max-w-full flex-wrap justify-start">
        <TabsTrigger value="operational">Operational</TabsTrigger>
        <TabsTrigger value="accounts">Accounts</TabsTrigger>
        <TabsTrigger value="roles">Role changes</TabsTrigger>
        <TabsTrigger value="filters">Date filter</TabsTrigger>
        <TabsTrigger value="summary">Summary</TabsTrigger>
        {profile?.role === 'super_admin' && <TabsTrigger value="retention">Retention</TabsTrigger>}
      </TabsList>
      <TabsContent value="operational">
      <Card><CardHeader><CardTitle>Operational Activity</CardTitle></CardHeader><CardContent><Table><TableHeader><TableRow><TableHead>When</TableHead><TableHead>Event</TableHead><TableHead>Subject</TableHead><TableHead>Details</TableHead></TableRow></TableHeader><TableBody>{operationalLogsPage.currentData.map(log=><TableRow key={log.id}><TableCell>{new Date(log.occurred_at).toLocaleString()}</TableCell><TableCell>{log.event_type.replace(/_/g,' ')}</TableCell><TableCell>{accountSubjectTypes.has(log.subject_type) ? displayName(log.subject_id ? accountNames[log.subject_id] : null, 'Unknown user') : [log.subject_type, log.subject_id?.slice(0, 8)].filter(Boolean).join(' ')}</TableCell><TableCell className="max-w-md truncate font-mono text-xs">{JSON.stringify(log.details)}</TableCell></TableRow>)}{operationalLogs.length===0&&<TableRow><TableCell colSpan={4}>No operational activity in this period</TableCell></TableRow>}</TableBody></Table><DashboardPagination page={operationalLogsPage} /></CardContent></Card>

      </TabsContent>
      <TabsContent value="accounts">
      <Card>
        <CardHeader><CardTitle>Account Activity</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>When</TableHead><TableHead>Action</TableHead>
              <TableHead>Account</TableHead><TableHead>Performed By</TableHead>
              <TableHead>Role Change</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {accountLogsPage.currentData.map(log => <TableRow key={log.id}>
                <TableCell>{new Date(log.occurred_at).toLocaleString()}</TableCell>
                <TableCell>{log.action.replace('_', ' ')}</TableCell>
                <TableCell>{displayName(accountNames[log.target_id], 'Unknown user')}</TableCell>
                <TableCell>{displayName(accountNames[log.actor_id], 'Unknown user')}</TableCell>
                <TableCell>{log.old_role !== log.new_role ? `${log.old_role} → ${log.new_role}` : '—'}</TableCell>
              </TableRow>)}
              {accountLogs.length === 0 && <TableRow><TableCell colSpan={5}>No account activity in this period</TableCell></TableRow>}
            </TableBody>
          </Table><DashboardPagination page={accountLogsPage} />
        </CardContent>
      </Card>

      </TabsContent>
      <TabsContent value="retention">
        {profile?.role === 'super_admin' && (
          <Card>
            <CardHeader><CardTitle>Audit retention</CardTitle></CardHeader>
            <CardContent>
              <form className="flex flex-wrap items-center gap-3" data-confirm-action="Save audit retention"
                data-confirm-description="Audit records older than the selected retention period are eligible for removal."
                onSubmit={event => { event.preventDefault(); void saveRetention(); }}>
                <Select value={retentionDraft ?? retention} onValueChange={setRetentionDraft} disabled={savingRetention}>
                  <SelectTrigger aria-label="Audit retention period" className="max-w-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1_year">1 year</SelectItem><SelectItem value="3_years">3 years</SelectItem>
                    <SelectItem value="5_years">5 years</SelectItem><SelectItem value="permanent">Permanent</SelectItem>
                  </SelectContent>
                </Select>
                <Button type="submit" disabled={savingRetention || !retentionDraft || retentionDraft === retention}>
                  {savingRetention ? 'Saving…' : 'Save retention'}
                </Button>
              </form>
            </CardContent>
          </Card>
        )}

      </TabsContent>
      <TabsContent value="filters">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Calendar className="h-5 w-5" />
            Date Range Filter
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-2">
              <Label htmlFor="from-date">From Date</Label>
              <Input
                id="from-date"
                type="date"
                value={dateRange.from}
                onChange={(e) => setDateRange({ ...dateRange, from: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="to-date">To Date</Label>
              <Input
                id="to-date"
                type="date"
                value={dateRange.to}
                onChange={(e) => setDateRange({ ...dateRange, to: e.target.value })}
              />
            </div>
            <Button onClick={handleDateRangeChange}>
              Apply Filter
            </Button>
          </div>
        </CardContent>
      </Card>

      </TabsContent>
      <TabsContent value="summary">
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total Changes</CardTitle>
            <Shield className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{auditLogs.length}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Privilege Escalations</CardTitle>
            <User className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-orange-600">
              {auditLogs.filter(log => {
                const roleHierarchy = { 'staff': 1, 'admin': 2, 'super_admin': 3 };
                return roleHierarchy[log.new_role as keyof typeof roleHierarchy] > 
                       roleHierarchy[log.old_role as keyof typeof roleHierarchy];
              }).length}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Recent Activity</CardTitle>
            <Calendar className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {auditLogs.filter(log => {
                const logDate = new Date(log.changed_at);
                const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
                return logDate >= weekAgo;
              }).length}
            </div>
          </CardContent>
        </Card>
      </div>

      </TabsContent>
      <TabsContent value="roles">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5" />
            Role Change History
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date & Time</TableHead>
                <TableHead>User</TableHead>
                <TableHead>Previous Role</TableHead>
                <TableHead>New Role</TableHead>
                <TableHead>Changed By</TableHead>
                <TableHead>Reason</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {auditLogsPage.currentData.map((log) => (
                <TableRow key={log.id}>
                  <TableCell>
                    <div>
                      <div className="font-medium">
                        {new Date(log.changed_at).toLocaleDateString()}
                      </div>
                      <div className="text-sm text-muted-foreground">
                        {new Date(log.changed_at).toLocaleTimeString()}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div>
                      <div className="font-medium">{log.user_profile.full_name}</div>
                      <div className="text-sm text-muted-foreground">
                        {log.user_profile.email}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={getRoleBadgeVariant(log.old_role)}>
                      {formatRole(log.old_role)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant={getRoleBadgeVariant(log.new_role)}>
                      {formatRole(log.new_role)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <div>
                      <div className="font-medium">{log.changed_by_profile.full_name}</div>
                      <div className="text-sm text-muted-foreground">
                        {log.changed_by_profile.email}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="max-w-[200px]">
                    {log.reason || (
                      <span className="text-muted-foreground italic">No reason provided</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {auditLogs.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground">
                    No audit logs found for the selected date range
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table><DashboardPagination page={auditLogsPage} />
        </CardContent>
      </Card>
      </TabsContent>
    </Tabs>
  );
}
