import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { UserRole, useAuth } from '@/hooks/useAuth';
import { Users, UserPlus, Edit, KeyRound } from 'lucide-react';
import { usePagination } from '@/hooks/usePagination';
import { PaginationControls } from '@/components/ui/PaginationControls';
import { PIN_LENGTH, PIN_PATTERN, isValidPin } from '@/lib/pinPolicy';

interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  pin_enabled: boolean;
  created_at: string;
  updated_at: string;
}

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export default function UserManagementPage() {
  const { pageSize } = useDashboardPageSize(10, 245, 76, 112);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserProfile | null>(null);
  const [formData, setFormData] = useState({
    email: '',
    full_name: '',
    role: 'staff' as UserRole,
    password: '',
  });
  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const [pinTargetUser, setPinTargetUser] = useState<UserProfile | null>(null);
  const [pinValue, setPinValue] = useState('');
  const [pinSubmitting, setPinSubmitting] = useState(false);
  const { toast } = useToast();
  const { profile } = useAuth();

  const {
    currentData: paginatedUsers,
    currentPage,
    totalPages,
    goToPage,
    canGoNext,
    canGoPrevious,
    sizeControl,
  } = usePagination({ data: users, itemsPerPage: pageSize });

  useEffect(() => {
    fetchUsers();
  }, []);

  const fetchUsers = async () => {
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) throw error;
      setUsers(data || []);
    } catch (error) {
      console.error('Error fetching users:', error);
      toast({
        title: 'Error',
        description: 'Failed to fetch users',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    
    try {
      const { error } = await supabase.functions.invoke('admin-create-user', {
        body: { email: formData.email, password: formData.password,
          full_name: formData.full_name, role: formData.role },
      });
      if (error) throw error;

      toast({
        title: 'Success',
        description: 'User created successfully',
      });

      setFormData({ email: '', full_name: '', role: 'staff', password: '' });
      setDialogOpen(false);
      fetchUsers();
    } catch (error: unknown) {
      toast({
        title: 'Error',
        description: errorMessage(error),
        variant: 'destructive',
      });
    }
  };

  const handleUpdateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!editingUser || !profile) return;

    try {
      const { error } = await supabase.rpc('manage_user_account', {
        p_target_id: editingUser.id, p_action: 'update',
        p_full_name: formData.full_name, p_role: formData.role,
      });

      if (error) throw error;

      toast({
        title: 'Success',
        description: 'User updated successfully',
      });

      setFormData({ email: '', full_name: '', role: 'staff', password: '' });
      setEditingUser(null);
      setDialogOpen(false);
      fetchUsers();
    } catch (error: unknown) {
      toast({
        title: 'Error',
        description: errorMessage(error),
        variant: 'destructive',
      });
    }
  };

  const toggleUserStatus = async (userId: string, isActive: boolean) => {
    try {
      const { error } = await supabase.rpc('manage_user_account', {
        p_target_id: userId, p_action: isActive ? 'deactivate' : 'activate',
      });

      if (error) throw error;

      toast({
        title: 'Success',
        description: `User ${!isActive ? 'activated' : 'deactivated'} successfully`,
      });

      fetchUsers();
    } catch (error: unknown) {
      toast({
        title: 'Error',
        description: errorMessage(error),
        variant: 'destructive',
      });
    }
  };

  const openPinDialog = (user: UserProfile) => {
    if (profile?.role !== 'super_admin') return;
    setPinTargetUser(user);
    setPinValue('');
    setPinDialogOpen(true);
  };

  const handleSetPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinTargetUser || profile?.role !== 'super_admin') return;

    if (!isValidPin(pinValue)) {
      toast({ title: 'Invalid PIN', description: `Enter a ${PIN_LENGTH}-digit PIN`, variant: 'destructive' });
      return;
    }

    setPinSubmitting(true);
    try {
      const { error } = await supabase.rpc('admin_set_staff_pin', {
        p_user_id: pinTargetUser.id,
        p_pin: pinValue,
      });
      if (error) throw error;

      toast({ title: 'Success', description: `PIN set for ${pinTargetUser.full_name}` });
      setPinDialogOpen(false);
      setPinTargetUser(null);
      setPinValue('');
      fetchUsers();
    } catch (error: unknown) {
      toast({ title: 'Error', description: errorMessage(error), variant: 'destructive' });
    } finally {
      setPinSubmitting(false);
    }
  };

  const handleClearPin = async () => {
    if (!pinTargetUser || profile?.role !== 'super_admin') return;
    setPinSubmitting(true);
    try {
      const { error } = await supabase.rpc('admin_clear_staff_pin', { p_user_id: pinTargetUser.id });
      if (error) throw error;

      toast({ title: 'Success', description: `PIN login disabled for ${pinTargetUser.full_name}` });
      setPinDialogOpen(false);
      setPinTargetUser(null);
      setPinValue('');
      fetchUsers();
    } catch (error: unknown) {
      toast({ title: 'Error', description: errorMessage(error), variant: 'destructive' });
    } finally {
      setPinSubmitting(false);
    }
  };

  const openCreateDialog = () => {
    setEditingUser(null);
    setFormData({ email: '', full_name: '', role: 'staff', password: '' });
    setDialogOpen(true);
  };

  const openEditDialog = (user: UserProfile) => {
    setEditingUser(user);
    setFormData({
      email: user.email,
      full_name: user.full_name,
      role: user.role,
      password: '',
    });
    setDialogOpen(true);
  };

  const getRoleColor = (role: UserRole) => {
    switch (role) {
      case 'super_admin': return 'destructive';
      case 'admin': return 'secondary';
      case 'manager': return 'outline';
      case 'staff': return 'default';
      default: return 'default';
    }
  };
  const canManage = (user: UserProfile) => profile?.role === 'super_admin' ||
    (profile?.role === 'admin' && ['manager', 'staff'].includes(user.role));
  const roleLabel = (role: UserRole) => role === 'staff' ? 'Salesman / Cashier' :
    role.split('_').map(word => word[0].toUpperCase() + word.slice(1)).join(' ');

  if (loading) {
    return <div>Loading users...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-3xl font-bold">User Management</h1>
          <p className="text-muted-foreground">Manage user accounts and permissions</p>
        </div>
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogTrigger asChild>
            <Button onClick={openCreateDialog}>
              <UserPlus className="mr-2 h-4 w-4" />
              Add User
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {editingUser ? 'Edit User' : 'Create New User'}
              </DialogTitle>
            </DialogHeader>
            <form data-confirm-action={editingUser ? 'Update user account' : 'Create user account'} onSubmit={editingUser ? handleUpdateUser : handleCreateUser} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  disabled={!!editingUser}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="full_name">Full Name</Label>
                <Input
                  id="full_name"
                  value={formData.full_name}
                  onChange={(e) => setFormData({ ...formData, full_name: e.target.value })}
                  required
                />
              </div>
                  <div className="space-y-2">
                    <Label htmlFor="role">Role</Label>
                    <Select value={formData.role} onValueChange={(value: UserRole) => setFormData({ ...formData, role: value })}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="staff">Salesman / Cashier</SelectItem>
                        {profile?.role && ['manager', 'admin', 'super_admin'].includes(profile.role) && (
                          <SelectItem value="manager">Manager</SelectItem>
                        )}
                        {profile?.role === 'super_admin' && (
                          <SelectItem value="admin">Admin</SelectItem>
                        )}
                        {profile?.role === 'super_admin' && editingUser && (
                          <SelectItem value="super_admin">Super Admin</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  </div>
              {!editingUser && formData.role !== 'staff' && (
                <div className="space-y-2">
                  <Label htmlFor="password">Management password</Label>
                  <Input
                    id="password"
                    type="password"
                    value={formData.password}
                    onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                    required
                  />
                </div>
              )}
              {!editingUser && <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">A super admin can set a sign-in PIN after account creation.</p>}
              <Button type="submit" className="w-full">
                {editingUser ? 'Update User' : 'Create User'}
              </Button>
            </form>
          </DialogContent>
        </Dialog>

        <Dialog open={pinDialogOpen} onOpenChange={setPinDialogOpen}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle>
                {pinTargetUser?.pin_enabled ? 'Update' : 'Set'} PIN for {pinTargetUser?.full_name}
              </DialogTitle>
            </DialogHeader>
            <form data-confirm-action="Save cashier PIN" onSubmit={handleSetPin} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="pin">Sign-in PIN ({PIN_LENGTH} digits)</Label>
                <Input
                  id="pin"
                  type="password"
                  inputMode="numeric"
                  pattern={PIN_PATTERN}
                  maxLength={PIN_LENGTH}
                  value={pinValue}
                  onChange={(e) => setPinValue(e.target.value.replace(/\D/g, '').slice(0, PIN_LENGTH))}
                  placeholder={'•'.repeat(PIN_LENGTH)}
                  className="text-center text-2xl tracking-[0.5em]"
                  required
                />
                <p className="text-xs text-gray-500">
                  Used to sign in with the keypad. Setting a new PIN also replaces this account's email sign-in password.
                </p>
              </div>
              <div className="flex gap-2">
                {pinTargetUser?.pin_enabled && (
                  <Button
                    type="button"
                    variant="outline"
                    className="flex-1"
                    data-confirm-action="Clear cashier PIN" data-confirm-variant="destructive" data-confirm-description="This user will need a new PIN before they can sign in to POS with a PIN." onClick={handleClearPin}
                    disabled={pinSubmitting}
                  >
                    Disable PIN
                  </Button>
                )}
                <Button type="submit" className="flex-1" disabled={pinSubmitting || !isValidPin(pinValue)}>
                  {pinSubmitting ? 'Saving...' : 'Save PIN'}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="h-5 w-5" />
            All Users
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paginatedUsers.map((user) => (
                <TableRow key={user.id}>
                  <TableCell className="font-medium">{user.full_name}</TableCell>
                  <TableCell>{user.email}</TableCell>
                  <TableCell>
                    <Badge variant={getRoleColor(user.role)}>
                      {roleLabel(user.role)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center space-x-2">
                      <Switch
                        checked={user.is_active}
                        data-confirm-action={user.is_active ? 'Deactivate account' : 'Activate account'} data-confirm-variant={user.is_active ? 'destructive' : undefined} data-confirm-description={user.is_active ? 'This user will lose access to WineStore.' : 'This user will regain access according to their role.'}
                        onCheckedChange={() => toggleUserStatus(user.id, user.is_active)}
                        disabled={!canManage(user) || user.id === profile?.id}
                      />
                      <span className="text-sm">
                        {user.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>
                    {new Date(user.created_at).toLocaleDateString()}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openEditDialog(user)}
                        disabled={!canManage(user)}
                      >
                        <Edit className="h-4 w-4" />
                      </Button>
                      {profile?.role === 'super_admin' && <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openPinDialog(user)}
                        className={user.pin_enabled ? 'border-emerald-500 text-emerald-700' : ''}
                      >
                        <KeyRound className="h-4 w-4 mr-1" />
                        {user.pin_enabled ? 'PIN set' : 'Set PIN'}
                      </Button>}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {users.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground">
                    No users found
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          
          {users.length > 0 && (
            <div className="mt-4">
              <PaginationControls
                currentPage={currentPage}
                totalPages={totalPages}
                onPageChange={goToPage}
                canGoNext={canGoNext}
                canGoPrevious={canGoPrevious}
                sizeControl={sizeControl}
              />
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
