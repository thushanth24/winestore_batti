import { useEffect, useState, type FormEvent } from 'react';
import { Edit, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PaginationControls } from '@/components/ui/PaginationControls';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/use-toast';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { usePagination } from '@/hooks/usePagination';
import { supabase } from '@/integrations/supabase/client';

type Level = 'main' | 'sub';

interface Category {
  id: string;
  name: string;
  description: string | null;
  main_category_id?: string | null;
  products?: { count: number }[];
}

export default function CategoriesPage() {
  const { compact, pageSize } = useDashboardPageSize(10, 275, 72, 165);
  const { toast } = useToast();
  const [level, setLevel] = useState<Level>('sub');
  const [mainCategories, setMainCategories] = useState<Category[]>([]);
  const [subcategories, setSubcategories] = useState<Category[]>([]);
  const [mainFilter, setMainFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', description: '', mainId: '' });

  const mainNames = new Map(mainCategories.map(category => [category.id, category.name]));
  const rows = level === 'main' ? mainCategories : subcategories.filter(category =>
    mainFilter === 'all' || (category.main_category_id ?? 'none') === mainFilter);
  const pagination = usePagination({ data: rows, itemsPerPage: pageSize });
  const label = level === 'main' ? 'Main category' : 'Subcategory';
  const editingUnassigned = level === 'sub' && subcategories.some(category =>
    category.id === editingId && !category.main_category_id);
  const mainRequired = level === 'sub' && !editingUnassigned;

  const loadCategories = async () => {
    try {
      const [main, sub] = await Promise.all([
        supabase.from('main_categories').select('id, name, description').order('name'),
        supabase.from('categories').select('id, name, description, main_category_id, products(count)').order('name').order('main_category_id'),
      ]);
      if (main.error) throw main.error;
      if (sub.error) throw sub.error;
      setMainCategories(main.data ?? []);
      setSubcategories(sub.data ?? []);
    } catch {
      toast({ title: 'Could not load categories', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void loadCategories(); }, []);

  const openEditor = (category?: Category) => {
    setEditingId(category?.id ?? null);
    setForm({
      name: category?.name ?? '',
      description: category?.description ?? '',
      mainId: category ? category.main_category_id ?? 'none' : mainNames.has(mainFilter) ? mainFilter : '',
    });
    setDialogOpen(true);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const name = form.name.trim();
    if (!name || (mainRequired && !form.mainId)) return;
    setSaving(true);
    try {
      const category = { name, description: form.description.trim() || null };
      const table = supabase.from(level === 'main' ? 'main_categories' : 'categories');
      const data = level === 'main' ? category : { ...category, main_category_id: form.mainId === 'none' ? null : form.mainId };
      const result = await (editingId ? table.update(data).eq('id', editingId) : table.insert(data)).select('id').single();
      if (result.error) throw result.error;
      setDialogOpen(false);
      toast({ title: label + (editingId ? ' updated' : ' created') });
      await loadCategories();
    } catch (error) {
      const duplicate = typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
      toast({
        title: 'Could not save category',
        description: duplicate ? 'This name is already in use at this level.' : 'Check your permissions and try again.',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={compact ? 'w-full space-y-3' : 'w-full space-y-4 px-6 py-8'}>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-gradient-to-r from-blue-600 to-purple-600 p-4 text-white sm:p-6">
        <h1 className="text-2xl font-bold sm:text-3xl">Categories</h1>
        <Button onClick={() => openEditor()} disabled={loading || (level === 'sub' && mainCategories.length === 0)}>
          <Plus className="mr-2 h-4 w-4" /> {level === 'main' ? 'Add main category' : 'Add subcategory'}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Tabs value={level} onValueChange={value => { setLevel(value as Level); pagination.goToPage(1); }}>
          <TabsList>
            <TabsTrigger value="main">Main categories</TabsTrigger>
            <TabsTrigger value="sub">Subcategories</TabsTrigger>
          </TabsList>
        </Tabs>
        {level === 'sub' && (
          <Select value={mainFilter} onValueChange={value => { setMainFilter(value); pagination.goToPage(1); }}>
            <SelectTrigger aria-label="Filter by main category" className="w-full sm:w-56"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All main categories</SelectItem>
              <SelectItem value="none">No main category</SelectItem>
              {mainCategories.map(category => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{label}</TableHead>
                {level === 'sub' && <TableHead>Main category</TableHead>}
                <TableHead className="text-right">{level === 'main' ? 'Subcategories' : 'Products'}</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pagination.currentData.map(category => (
                <TableRow key={category.id}>
                  <TableCell>
                    <div className="font-medium">{category.name}</div>
                    {category.description && <div className="text-sm text-muted-foreground">{category.description}</div>}
                  </TableCell>
                  {level === 'sub' && <TableCell>{mainNames.get(category.main_category_id ?? '') ?? 'No main category'}</TableCell>}
                  <TableCell className="text-right">
                    {level === 'main'
                      ? subcategories.filter(sub => sub.main_category_id === category.id).length
                      : category.products?.[0]?.count ?? 0}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button variant="outline" size="sm" onClick={() => openEditor(category)}>
                      <Edit className="mr-1 h-4 w-4" /> Edit
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={level === 'main' ? 3 : 4} className="p-6 text-center text-muted-foreground">
                    {loading ? 'Loading categories…' : level === 'sub' && mainCategories.length === 0
                      ? 'Create a main category before adding subcategories.'
                      : 'No categories found.'}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          {rows.length > 0 && (
            <PaginationControls
              currentPage={pagination.currentPage}
              totalPages={pagination.totalPages}
              onPageChange={pagination.goToPage}
              canGoNext={pagination.canGoNext}
              canGoPrevious={pagination.canGoPrevious}
              sizeControl={pagination.sizeControl}
              compact={compact}
            />
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={open => { if (!saving) setDialogOpen(open); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? 'Edit ' : 'Add '}{label.toLowerCase()}</DialogTitle>
            {level === 'sub' && <DialogDescription>Choose the main category this subcategory belongs to.</DialogDescription>}
          </DialogHeader>
          <form data-confirm-action={editingId ? 'Update category' : 'Add category'} onSubmit={save} className="space-y-4">
            {level === 'sub' && (
              <div className="space-y-1">
                <Label htmlFor="category-main">Main category</Label>
                <Select value={form.mainId} onValueChange={mainId => setForm({ ...form, mainId })}>
                  <SelectTrigger id="category-main"><SelectValue placeholder="Select a main category" /></SelectTrigger>
                  <SelectContent>
                    {editingUnassigned && <SelectItem value="none">No main category</SelectItem>}
                    {mainCategories.map(category => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="category-name">Name</Label>
              <Input id="category-name" value={form.name} required onChange={event => setForm({ ...form, name: event.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="category-description">Description (optional)</Label>
              <Textarea id="category-description" value={form.description} onChange={event => setForm({ ...form, description: event.target.value })} />
            </div>
            <Button type="submit" className="w-full" disabled={saving || !form.name.trim() || (mainRequired && !form.mainId)}>
              {saving ? 'Saving…' : 'Save category'}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
