import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { RowsPerPage } from '@/components/ui/PaginationControls';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { useState, useEffect } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { Trash2, AlertTriangle, Plus, Loader2 } from 'lucide-react';
import { usePagination } from '@/hooks/usePagination';

interface Category {
  id: string;
  name: string;
}

interface Product {
  id: string;
  name: string;
  sku: string;
  current_stock: number;
  category_id: string | null;
  categories?: {
    name: string;
  };
}

interface Damage {
  id: string;
  quantity: number;
  reason: string;
  damage_date: string;
  products: {
    name: string;
    sku: string;
  };
}

interface DamageEntry {
  product_id: string;
  quantity: number;
  reason: string;
}

interface DamageRpcResult {
  success?: boolean;
  message?: string;
  results?: Array<{
    damage_id?: string;
    product_id?: string;
    error?: string;
  }>;
}

export default function DamagesPage() {
  const { pageSize } = useDashboardPageSize(10, 265, 64, 150);
  const { pageSize: draftPageSize } = useDashboardPageSize(6, 420, 75, 260);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [filteredProducts, setFilteredProducts] = useState<Product[]>([]);
  const [damages, setDamages] = useState<Damage[]>([]);
  const [damageEntries, setDamageEntries] = useState<DamageEntry[]>([]);
  const draftPage = usePagination({ data: damageEntries, itemsPerPage: draftPageSize });
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [damageDate, setDamageDate] = useState(new Date().toISOString().split('T')[0]);
  const { user } = useAuth();
  const { toast } = useToast();

  const {
    currentData: paginatedDamages,
    currentPage,
    totalPages,
    goToPage,
    canGoNext,
    canGoPrevious,
    sizeControl,
  } = usePagination({ data: damages, itemsPerPage: pageSize });

  useEffect(() => {
    fetchData();
  }, []);

  const fetchRecentDamages = async () => {
    const { data: damagesData, error: damagesError } = await supabase
      .from('damages')
      .select(`
        id,
        quantity,
        reason,
        damage_date,
        products!inner(name, sku)
      `)
      .order('created_at', { ascending: false })
      .limit(10)
      .overrideTypes<Damage[], { merge: false }>();

    if (damagesError) throw damagesError;
    setDamages(damagesData || []);
  };

  const fetchData = async () => {
    try {
      // Fetch products with categories
      const { data: productsData, error: productsError } = await supabase
        .from('products')
        .select('id, name, sku, current_stock, category_id, categories(name)')
        .order('name')
        .overrideTypes<Product[], { merge: false }>();

      if (productsError) throw productsError;
      const productsList = productsData || [];
      setProducts(productsList);
      setFilteredProducts(productsList);
      
      // Fetch categories
      const { data: categoriesData, error: categoriesError } = await supabase
        .from('categories')
        .select('id, name')
        .order('name');
        
      if (categoriesError) throw categoriesError;
      setCategories(categoriesData || []);

      await fetchRecentDamages();
    } catch (error) {
      console.error('Error fetching data:', error);
      toast({
        title: 'Error',
        description: 'Failed to fetch data',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const filterProducts = (search: string, categoryId: string) => {
    let result = [...products];
    
    // Apply category filter
    if (categoryId && categoryId !== 'all') {
      result = result.filter(product => product.category_id === categoryId);
    }
    
    // Apply search filter
    if (search) {
      const searchLower = search.toLowerCase();
      result = result.filter(product => 
        product.name.toLowerCase().includes(searchLower) ||
        product.sku.toLowerCase().includes(searchLower)
      );
    }
    
    setFilteredProducts(result);
  };

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setSearchTerm(value);
    filterProducts(value, selectedCategory);
  };
  
  const handleCategoryChange = (categoryId: string) => {
    setSelectedCategory(categoryId);
    filterProducts(searchTerm, categoryId);
  };

  const addDamageEntry = () => {
    setDamageEntries([...damageEntries, { product_id: '', quantity: 0, reason: '' }]);
  };

  const removeDamageEntry = (index: number) => {
    setDamageEntries(damageEntries.filter((_, i) => i !== index));
  };

  const updateDamageEntry = (index: number, field: keyof DamageEntry, value: string | number) => {
    const updated = [...damageEntries];
    updated[index] = { ...updated[index], [field]: value };
    setDamageEntries(updated);
  };

  const handleSubmit = async () => {
    if (damageEntries.length === 0) {
      toast({
        title: 'Error',
        description: 'Please add at least one damage entry',
        variant: 'destructive',
      });
      return;
    }

    const validEntries = damageEntries.filter(entry => 
      entry.product_id && entry.quantity > 0 && entry.reason.trim()
    );

    if (validEntries.length === 0) {
      toast({
        title: 'Error',
        description: 'Please fill in all fields for at least one entry',
        variant: 'destructive',
      });
      return;
    }

    setSubmitting(true);
    console.log('Starting damage report submission...');
    
    try {
      // First, verify stock levels
      const productIds = damageEntries.map(entry => entry.product_id);
      const { data: products, error: productsError } = await supabase
        .from('products')
        .select('id, current_stock, name')
        .in('id', productIds);

      if (productsError) throw productsError;

      // Create a map of product ID to current stock
      const productStockMap = new Map(products.map(p => [p.id, p]));

      console.log('Valid entries to process:', validEntries);
      
      // Check stock levels
      for (const entry of validEntries) {
        const product = productStockMap.get(entry.product_id);
        console.log('Checking stock for product:', { 
          productId: entry.product_id, 
          requestedQuantity: entry.quantity,
          currentStock: product?.current_stock,
          productName: product?.name
        });
        
        if (!product) {
          const errorMsg = `Product not found: ${entry.product_id}`;
          console.error(errorMsg);
          throw new Error(errorMsg);
        }
        if (product.current_stock < entry.quantity) {
          const errorMsg = `Insufficient stock for product: ${product.name}. Available: ${product.current_stock}`;
          console.error(errorMsg);
          throw new Error(errorMsg);
        }
      }

      // Prepare the damage data
      const damageData = validEntries.map(entry => ({
        product_id: entry.product_id,
        quantity: entry.quantity,
        reason: entry.reason,
        damage_date: damageDate,
        created_by: user?.id
      }));
      
      console.log('Sending damage data to server:', JSON.stringify(damageData, null, 2));
      
      // Start a transaction
      const { data, error: transactionError } = await supabase.rpc('handle_damage_report', {
        damage_data: damageData
      });
      
      console.log('Server response:', { data, error: transactionError });

      if (transactionError) {
        console.error('Transaction error:', transactionError);
        throw transactionError;
      }

      const rpcResult = data as DamageRpcResult | null;
      const rowResults = Array.isArray(rpcResult?.results) ? rpcResult.results : [];
      const failedRows = rowResults.filter(result => result.error);
      const savedRows = rowResults.filter(result => result.damage_id);

      // The database function reports per-row failures inside a successful RPC
      // response, so they must be checked before showing a success message.
      if (rpcResult?.success === false || (rowResults.length > 0 && savedRows.length === 0)) {
        throw new Error(
          failedRows.map(result => result.error).filter(Boolean).join('; ') ||
          rpcResult?.message ||
          'The damage report was not saved',
        );
      }

      console.log('Successfully processed damage report. Response:', data);

      // Clear the form
      setDamageEntries([]);
      
      // Refresh only the recent list. Product/category loading should never
      // prevent the newly saved report from appearing below.
      console.log('Refreshing damage data...');
      await fetchRecentDamages();
      console.log('Data refresh complete');

      toast({
        title: failedRows.length > 0 ? 'Partially saved' : 'Success',
        description: failedRows.length > 0
          ? `${savedRows.length} saved; ${failedRows.length} failed`
          : `${savedRows.length || validEntries.length} damage report(s) submitted successfully`,
        variant: failedRows.length > 0 ? 'destructive' : 'default',
      });
    } catch (error: unknown) {
      console.error('Error in handleSubmit:', error);
      const submissionError = error as { message?: string; details?: unknown; hint?: unknown };
      
      // Log more details if available
      if (submissionError.details) console.error('Error details:', submissionError.details);
      if (submissionError.hint) console.error('Error hint:', submissionError.hint);
      
      toast({
        title: 'Error',
        description: submissionError.message || 'An error occurred while processing your request',
        variant: 'destructive',
      });
    } finally {
      console.log('Submission completed');
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[240px] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-slate-500" />
      </div>
    );
  }

  return (
    <Tabs defaultValue="entry" className="w-full space-y-3">
      <TabsList className="h-auto max-w-full flex-wrap justify-start">
        <TabsTrigger value="entry">Report damage</TabsTrigger>
        <TabsTrigger value="history">Recent reports</TabsTrigger>
      </TabsList>
      <TabsContent value="entry" forceMount className="data-[state=inactive]:hidden">
      <Card className="overflow-hidden border-slate-200 shadow-sm">
        <CardHeader className="border-b bg-slate-50/80 p-4">
          <CardTitle className="text-lg font-semibold text-slate-900">Report Damage</CardTitle>
          <p className="text-sm text-slate-500">Record damaged stock and the reason.</p>
        </CardHeader>
        <CardContent className="p-4">
          <div className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h3 className="text-sm font-medium text-slate-700">Damage details</h3>
                <p className="text-xs text-slate-500">{damageEntries.length} items to report</p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="space-y-1">
                  <Label htmlFor="damage_date" className="text-xs text-slate-600">Damage date</Label>
                  <Input
                    id="damage_date"
                    type="date"
                    value={damageDate}
                    onChange={(e) => setDamageDate(e.target.value)}
                    className="h-9 w-full bg-white sm:w-44"
                  />
                </div>
                <Button 
                  type="button" 
                  onClick={addDamageEntry} 
                  className="h-9 gap-2 bg-slate-900 hover:bg-slate-800"
                >
                  <Plus className="h-4 w-4" />
                  Add product
                </Button>
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                type="search"
                placeholder="Search products by name or SKU"
                value={searchTerm}
                onChange={handleSearchChange}
                className="h-9"
              />
              <select
                value={selectedCategory}
                onChange={(e) => handleCategoryChange(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="all">All categories</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>{category.name}</option>
                ))}
              </select>
            </div>

            <div className="space-y-4">

              {damageEntries.length > 0 && (
                <div className="overflow-hidden rounded-lg border border-slate-200">
                  <Table>
                    <TableHeader className="hidden bg-slate-50 sm:table-header-group">
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="h-9 px-3 text-xs">Product</TableHead>
                        <TableHead className="h-9 px-3 text-right text-xs">In stock</TableHead>
                        <TableHead className="h-9 px-3 text-right text-xs">Damaged</TableHead>
                        <TableHead className="h-9 px-3 text-xs">Reason</TableHead>
                        <TableHead className="h-9 w-10 px-2"></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="bg-white divide-y divide-gray-200">
                      {draftPage.currentData.map((entry, pageIndex) => {
                        const index = (draftPage.currentPage - 1) * draftPage.itemsPerPage + pageIndex;
                        const selectedProduct = products.find(p => p.id === entry.product_id);
                        return (
                          <TableRow key={index} className="flex flex-col gap-2 p-3 hover:bg-slate-50 sm:table-row sm:p-0">
                            <TableCell className="p-0 sm:px-3 sm:py-2.5">
                              <div>
                                <div>
                                  <Label htmlFor={`product-${index}`} className="mb-1 block text-xs text-slate-500 sm:hidden">Product</Label>
                                  <select
                                    id={`product-${index}`}
                                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                                    value={entry.product_id}
                                    onChange={(e) => updateDamageEntry(index, 'product_id', e.target.value)}
                                  >
                                    <option value="">Select a product</option>
                                    {filteredProducts.map((product) => (
                                      <option key={product.id} value={product.id}>
                                        {product.name} ({product.sku})
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </div>
                            </TableCell>
                            <TableCell className="p-0 text-right sm:px-3 sm:py-2.5">
                              <div className="flex justify-between sm:justify-end items-center">
                                <span className="text-xs font-medium text-gray-500 sm:hidden">Current</span>
                                <span className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${
                                  (selectedProduct?.current_stock || 0) > 10 ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'
                                }`}>
                                  {selectedProduct?.current_stock || 0} in stock
                                </span>
                              </div>
                            </TableCell>
                            <TableCell className="p-0 sm:px-3 sm:py-2.5">
                              <div className="flex justify-between items-center sm:justify-end">
                                <span className="text-xs font-medium text-gray-500 sm:hidden">Quantity</span>
                                <Input
                                  type="number"
                                  min="1"
                                  value={entry.quantity || ''}
                                  onChange={(e) => updateDamageEntry(index, 'quantity', parseInt(e.target.value) || 0)}
                                  className="h-9 w-24 text-right"
                                />
                              </div>
                            </TableCell>
                            <TableCell className="p-0 sm:px-3 sm:py-2.5">
                              <Textarea
                                value={entry.reason}
                                onChange={(e) => updateDamageEntry(index, 'reason', e.target.value)}
                                placeholder="Breakage, leakage, expired…"
                                className="min-h-9 resize-none py-2 text-sm"
                                rows={1}
                              />
                            </TableCell>
                            <TableCell className="p-0 text-right sm:px-2 sm:py-2.5">
                              <div className="flex justify-end">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => removeDamageEntry(index)}
                                  className="h-9 w-9 text-slate-400 hover:bg-red-50 hover:text-red-600"
                                  aria-label={`Remove damage row ${index + 1}`}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                  <DashboardPagination page={draftPage} />
                </div>
              )}

              {damageEntries.length === 0 && (
                <button
                  type="button"
                  onClick={addDamageEntry}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 py-7 text-sm font-medium text-slate-600 transition-colors hover:border-slate-400 hover:bg-slate-50"
                >
                  <Plus className="h-4 w-4" />
                  Add the first damaged product
                </button>
              )}

              {damageEntries.length > 0 && (
                <div className="flex flex-col gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-slate-500">
                    {damageEntries.length} {damageEntries.length === 1 ? 'product' : 'products'} in this report
                  </p>
                  <Button 
                    data-confirm-action="Record damage"
                    data-confirm-description="This will save the damage entries and adjust stock."
                    onClick={handleSubmit}
                    disabled={submitting}
                    className="h-9 gap-2 bg-red-600 hover:bg-red-700"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Saving…
                      </>
                    ) : (
                      'Save damage report'
                    )}
                  </Button>
                </div>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      </TabsContent>
      <TabsContent value="history">
      <Card className="overflow-hidden border-slate-200 shadow-sm">
        <CardHeader className="border-b bg-slate-50/80 p-4">
          <CardTitle className="text-base font-semibold text-slate-900">Recent Damage Reports</CardTitle>
          <p className="text-sm text-slate-500">The latest submitted items</p>
        </CardHeader>
        <CardContent className="p-0">
          <div className="sm:hidden divide-y">
            {paginatedDamages.map((damage) => (
              <div key={damage.id} className="space-y-2 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium text-slate-900">{damage.products.name}</div>
                    <div className="text-xs text-slate-500">{damage.products.sku}</div>
                  </div>
                  <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">Qty {damage.quantity}</span>
                </div>
                <div className="text-sm text-slate-600" title={damage.reason}>{damage.reason}</div>
                <div className="text-xs text-slate-400">{new Date(damage.damage_date).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}</div>
              </div>
            ))}
            {damages.length === 0 && (
              <div className="p-6 text-center text-sm text-slate-500">No damage reports yet.</div>
            )}
          </div>

          <div className="hidden sm:block overflow-x-auto">
            <Table>
              <TableHeader className="bg-white">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 px-4 text-xs">Product</TableHead>
                  <TableHead className="h-9 px-4 text-right text-xs">Quantity</TableHead>
                  <TableHead className="h-9 px-4 text-xs">Reason</TableHead>
                  <TableHead className="h-9 px-4 text-right text-xs">Date</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paginatedDamages.map((damage) => (
                  <TableRow key={damage.id}>
                    <TableCell className="whitespace-nowrap px-4 py-2.5">
                      <div className="text-sm font-medium text-slate-900">{damage.products.name}</div>
                      <div className="text-xs text-slate-500">
                        {damage.products.sku}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap px-4 py-2.5 text-right">
                      <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">
                        {damage.quantity}
                      </span>
                    </TableCell>
                    <TableCell className="max-w-md px-4 py-2.5">
                      <div className="truncate text-sm text-slate-600" title={damage.reason}>
                        {damage.reason}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap px-4 py-2.5 text-right text-sm text-slate-500">
                      {new Date(damage.damage_date).toLocaleDateString('en-US', {
                        year: 'numeric',
                        month: 'short',
                        day: 'numeric'
                      })}
                    </TableCell>
                  </TableRow>
                ))}
                {damages.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={4} className="h-20 text-center text-sm text-slate-500">No damage reports yet.</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          
          {damages.length > 0 && (
            <div className="flex flex-col gap-3 border-t bg-slate-50/50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <RowsPerPage {...sizeControl} />
              <div className="text-xs text-slate-500">
                Page {currentPage} of {totalPages} · {damages.length} recent reports
              </div>
              <div className="flex space-x-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => goToPage(currentPage - 1)}
                  disabled={!canGoPrevious}
                  className="h-8"
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => goToPage(currentPage + 1)}
                  disabled={!canGoNext}
                  className="h-8"
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      </TabsContent>
    </Tabs>
  );
}
