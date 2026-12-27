import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { usePagination } from '@/hooks/usePagination';
import { useState, useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PurchaseGrn } from '@/components/manager/PurchaseGrn';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Loader2, Package, ShoppingCart, Edit2 } from 'lucide-react';

interface Product {
  id: string;
  name: string;
  sku: string;
  current_stock: number;
  selling_price?: number;
  category_id: string | null;
  categories?: {
    name: string;
  };
  category_name?: string;
}

interface Category {
  id: string;
  name: string;
}

interface Purchase {
  id: string;
  quantity: number;
  purchase_date: string;
  products: {
    name: string;
    sku: string;
  };
}

interface PurchaseEntry {
  product_id: string;
  quantity: number;
}

export default function PurchasesPage() {
  const [params] = useSearchParams();
  const [mode, setMode] = useState(params.get('mode') === 'quick' ? 'quick' : 'grn');
  const [openedQuick, setOpenedQuick] = useState(mode === 'quick');

  return <section className="mx-auto w-full max-w-[96rem] space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">Add Purchase</h1>
      <Button asChild variant="outline"><Link to="/dashboard/supplier-purchasing">Supplier Invoices</Link></Button>
    </header>
    <Tabs value={mode} onValueChange={value => { setMode(value); if (value === 'quick') setOpenedQuick(true); }}>
      <TabsList>
        <TabsTrigger value="grn">Purchase GRN</TabsTrigger>
        <TabsTrigger value="quick">Quick stock receipt</TabsTrigger>
      </TabsList>
      <TabsContent value="grn" forceMount className="data-[state=inactive]:hidden"><PurchaseGrn /></TabsContent>
      {openedQuick && <TabsContent value="quick" forceMount className="data-[state=inactive]:hidden"><QuickStockReceipt /></TabsContent>}
    </Tabs>
  </section>;
}

function QuickStockReceipt() {
  const { pageSize } = useDashboardPageSize(12, 480, 84, 175);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [filteredProducts, setFilteredProducts] = useState<Product[]>([]);
  const productPage = usePagination({ data: filteredProducts, itemsPerPage: pageSize });
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [purchaseEntries, setPurchaseEntries] = useState<{[key: string]: number}>({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [purchaseDate, setPurchaseDate] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage] = useState(10);
  const [totalItems, setTotalItems] = useState(0);
  const [isEditMode, setIsEditMode] = useState(false);
  const [editingReceipt, setEditingReceipt] = useState<{ id: string; revision: number } | null>(null);
  const pendingSave = useRef<{ draft: string; receiptId: string; requestId: string } | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    fetchData();
  }, []);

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
      
      // Initially show all products, will be filtered when categories are loaded
      setFilteredProducts(productsList);

      // Fetch categories
      const { data: categoriesData, error: categoriesError } = await supabase
        .from('categories')
        .select('id, name')
        .order('name');

      if (categoriesError) throw categoriesError;
      const categoriesList = categoriesData || [];
      setCategories(categoriesList);
      
          // Set the first category as default if available
      if (categoriesList.length > 0) {
        setSelectedCategory(categoriesList[0].id);
      }

      // Fetch recent purchases
      const { data: purchasesData, error: purchasesError } = await supabase
        .from('purchases')
        .select(`
          id,
          quantity,
          purchase_date,
          products!inner(name, sku), purchase_receipts!inner(managed_by_invoice)
        `)
        .eq('purchase_receipts.managed_by_invoice', false)
        .order('created_at', { ascending: false })
        .limit(10)
        .overrideTypes<Purchase[], { merge: false }>();

      if (purchasesError) throw purchasesError;
      setPurchases(purchasesData || []);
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

  const fetchPurchases = async () => {
    try {
      setLoading(true);
      
      // Get total count
      const { count, error: countError } = await supabase
        .from('purchases')
        .select('id, purchase_receipts!inner(managed_by_invoice)', { count: 'exact', head: true })
        .eq('purchase_receipts.managed_by_invoice', false);
      
      if (countError) throw countError;
      setTotalItems(count || 0);
      
      // Calculate range for pagination
      const from = (currentPage - 1) * itemsPerPage;
      const to = from + itemsPerPage - 1;
      
      // Fetch paginated data with product details
      const { data, error } = await supabase
        .from('purchases')
        .select(`
          *,
          products (name, sku), purchase_receipts!inner(managed_by_invoice)
        `)
        .eq('purchase_receipts.managed_by_invoice', false)
        .order('created_at', { ascending: false })
        .range(from, to);

      if (error) throw error;
      setPurchases(data || []);
    } catch (err) {
      console.error('Error fetching purchases:', err);
      toast({
        title: 'Error',
        description: 'Failed to load purchase history',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPurchases();
  }, [currentPage]);

  const handlePageChange = (page: number) => {
    setCurrentPage(page);
  };

  const totalPages = Math.ceil(totalItems / itemsPerPage);

  const getPageNumbers = () => {
    const pageNumbers = [];
    const maxPagesToShow = 5;
    let startPage = Math.max(1, currentPage - Math.floor(maxPagesToShow / 2));
    let endPage = startPage + maxPagesToShow - 1;
    
    if (endPage > totalPages) {
      endPage = totalPages;
      startPage = Math.max(1, endPage - maxPagesToShow + 1);
    }
    
    for (let i = startPage; i <= endPage; i++) {
      pageNumbers.push(i);
    }
    
    return pageNumbers;
  };

  const filterProductsByCategory = (categoryId: string) => {
    if (!categoryId) return;
    setSelectedCategory(categoryId);
    applyFilters(categoryId, searchTerm);
  };

  const applyFilters = (categoryId: string, search: string) => {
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
    applyFilters(selectedCategory, value);
  };
  
  // Update filtered products when categories, products, or search term changes
  useEffect(() => {
    if (products.length > 0) {
      applyFilters(selectedCategory, searchTerm);
    }
  }, [selectedCategory, products, searchTerm]);

  const updatePurchaseQuantity = (productId: string, quantity: number) => {
    setPurchaseEntries(prev => {
      const newEntries = {
        ...prev,
        [productId]: quantity
      };
      
      // Check if there are any non-zero quantities
      const hasChanges = Object.values(newEntries).some(qty => qty > 0);
      setHasUnsavedChanges(hasChanges);
      
      return newEntries;
    });
  };

  const loadLastPurchaseForEditing = async () => {
    setSubmitting(true);
    try {
      const { data: selected, error: selectionError } = await supabase
        .from('purchases').select('receipt_id, purchase_receipts!inner(managed_by_invoice)')
        .eq('purchase_receipts.managed_by_invoice', false).order('created_at', { ascending: false })
        .order('id', { ascending: false }).limit(1).single();
      if (selectionError) throw selectionError;
      const receiptId = selected.receipt_id;
      const receipt = await supabase.from('purchase_receipts')
        .select('purchase_date, revision, purchases(product_id, quantity)').eq('id', receiptId).single();
      if (receipt.error) throw receipt.error;
      pendingSave.current = null;
      setPurchaseDate(receipt.data.purchase_date);
      setPurchaseEntries(Object.fromEntries((receipt.data.purchases ?? []).map((line: PurchaseEntry) => [line.product_id, line.quantity])));
      setEditingReceipt({ id: receiptId, revision: receipt.data.revision });
      setIsEditMode(true);
    } catch (error) {
      toast({ title: 'Could not open the receipt', description: (error as { message?: string })?.message, variant: 'destructive' });
    } finally {
      setSubmitting(false);
    }
  };

  const resetForm = () => {
    setPurchaseDate('');
    setPurchaseEntries({});
    setIsEditMode(false);
    setEditingReceipt(null);
    pendingSave.current = null;
    setHasUnsavedChanges(false);
  };

  // Handle beforeunload event
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasUnsavedChanges) {
        e.preventDefault();
        e.returnValue = 'You have unsaved changes. Are you sure you want to leave?';
        return e.returnValue;
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [hasUnsavedChanges]);

  const handleSubmit = async () => {
    if (submitting) return;
    const validEntries = Object.entries(purchaseEntries)
      .filter(([_, quantity]) => quantity > 0)
      .map(([productId, quantity]) => ({
        product_id: productId,
        quantity: Number(quantity)
      }));

    if (validEntries.length === 0) {
      toast({
        title: 'Error',
        description: 'Please add quantities for at least one product',
        variant: 'destructive',
      });
      return;
    }

    if (!purchaseDate) {
      toast({
        title: 'Error',
        description: 'Please select a purchase date',
        variant: 'destructive',
      });
      return;
    }

    setSubmitting(true);
    
    try {
      const draft = JSON.stringify({ editingReceipt, purchaseDate, validEntries });
      if (pendingSave.current?.draft !== draft) {
        pendingSave.current = {
          draft,
          receiptId: editingReceipt?.id ?? crypto.randomUUID(),
          requestId: crypto.randomUUID(),
        };
      }
      const { receiptId, requestId } = pendingSave.current;
      const { error } = await supabase.rpc('save_purchase_receipt', {
        p_receipt_id: receiptId,
        p_request_id: requestId,
        p_expected_revision: editingReceipt?.revision ?? null,
        p_purchase_date: purchaseDate,
        p_items: validEntries,
      });
      if (error) throw error;
      toast({ title: editingReceipt ? 'Receipt updated' : 'Purchase received', description: 'Stock updated.' });

      // Reset form and refresh data
      resetForm();
      await fetchData();
      await fetchPurchases();
    } catch (error: any) {
      toast({
        title: 'Error',
        description: error.message,
        variant: 'destructive',
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="w-full px-4 py-8">
        <div className="animate-pulse space-y-6">
          {/* Header Skeleton */}
          <div className="flex flex-col md:flex-row justify-between items-start gap-4 p-6 bg-gradient-to-r from-blue-600 to-purple-600 rounded-xl h-28">
            <div className="space-y-3 w-full">
              <div className="h-8 bg-blue-500/30 rounded w-1/3"></div>
              <div className="h-4 bg-blue-500/30 rounded w-1/2 max-w-md"></div>
            </div>
          </div>
          
          {/* Form Skeleton */}
          <div className="bg-white p-6 rounded-xl shadow-sm border border-gray-200">
            <div className="space-y-6">
              {/* Date Picker Skeleton */}
              <div className="space-y-2">
                <div className="h-5 bg-gray-200 rounded w-32"></div>
                <div className="h-10 bg-gray-100 rounded-md w-64"></div>
              </div>
              
              {/* Search and Filter Skeleton */}
              <div className="space-y-3">
                <div className="h-5 bg-gray-200 rounded w-24"></div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="h-10 bg-gray-100 rounded-md"></div>
                  <div className="h-10 bg-gray-100 rounded-md"></div>
                </div>
              </div>
              
              {/* Table Skeleton */}
              <div className="space-y-4">
                <div className="h-5 bg-gray-200 rounded w-32"></div>
                <div className="space-y-3">
                  {[...Array(5)].map((_, i) => (
                    <div key={i} className="grid grid-cols-4 gap-4">
                      <div className="h-10 bg-gray-100 rounded-md"></div>
                      <div className="h-10 bg-gray-100 rounded-md"></div>
                      <div className="h-10 bg-gray-100 rounded-md"></div>
                      <div className="h-10 bg-gray-100 rounded-md"></div>
                    </div>
                  ))}
                </div>
              </div>
              
              {/* Pagination Skeleton */}
              <div className="flex justify-between items-center pt-4">
                <div className="h-8 bg-gray-100 rounded-md w-32"></div>
                <div className="flex space-x-2">
                  <div className="h-8 w-8 bg-gray-100 rounded-md"></div>
                  <div className="h-8 w-8 bg-gray-100 rounded-md"></div>
                  <div className="h-8 w-8 bg-gray-100 rounded-md"></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full space-y-3">
      <Card className="border shadow-sm overflow-hidden">

        <CardContent className="p-3">
          <div className="space-y-3">
            <div className="bg-white p-3 sm:p-4 rounded-lg border border-gray-200">
              <div className="space-y-2">
                <Label htmlFor="purchase_date" className="text-sm font-medium text-gray-700">Purchase Date</Label>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                  <div className="w-full sm:w-48">
                    <Input
                      id="purchase_date"
                      type="date"
                      value={purchaseDate}
                      onChange={(e) => setPurchaseDate(e.target.value)}
                      className="w-full border-gray-300 focus:border-blue-500 focus:ring-blue-500 rounded-md shadow-sm"
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex flex-col space-y-4">
                <div className="space-y-3">
                  <div className="flex flex-col gap-2">
                    <h3 className="text-sm sm:text-base font-semibold text-gray-900">Purchase Items</h3>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="w-full">
                        <div className="relative">
                          <Input
                            type="text"
                            placeholder="Search products..."
                            value={searchTerm}
                            onChange={handleSearchChange}
                            className="w-full bg-white border-gray-300 focus:border-blue-500 focus:ring-blue-500 text-sm sm:text-base"
                          />
                        </div>
                      </div>
                      <div className="w-full">
                        <Select value={selectedCategory} onValueChange={filterProductsByCategory}>
                          <SelectTrigger className="w-full border-gray-300 focus:ring-blue-500 focus:border-blue-500 text-sm sm:text-base">
                            <SelectValue placeholder="Filter by category" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all" className="focus:bg-blue-50 text-sm">All Categories</SelectItem>
                            {categories.map((category) => (
                              <SelectItem 
                                key={category.id} 
                                value={category.id}
                                className="focus:bg-blue-50 text-sm"
                              >
                                {category.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-gray-200 overflow-hidden">
                <div className="hidden md:block overflow-x-auto">
                  <Table>
                    <TableHeader className="bg-gray-50">
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="px-4 py-2.5 text-left text-xs font-medium text-gray-700 uppercase tracking-wider">Product</TableHead>
                        <TableHead className="px-4 py-2.5 text-left text-xs font-medium text-gray-700 uppercase tracking-wider">Current Stock</TableHead>
                        <TableHead className="px-4 py-2.5 text-right text-xs font-medium text-gray-700 uppercase tracking-wider">Quantity to Add</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className="bg-white divide-y divide-gray-200">
                      {filteredProducts.length > 0 ? (
                        productPage.currentData.map((product) => (
                          <TableRow 
                            key={product.id}
                            className="hover:bg-blue-50 transition-colors duration-150"
                          >
                            <TableCell className="px-4 py-2.5 whitespace-nowrap">
                              <div className="flex items-center">
                                <div>
                                  <div className="text-sm font-medium text-gray-900">{product.name}</div>
                                </div>
                              </div>
                            </TableCell>
                            <TableCell className="px-6 py-4 whitespace-nowrap">
                              <span className={`px-2.5 py-0.5 inline-flex text-xs font-medium rounded-full ${
                                product.current_stock > 10 ? 'bg-green-100 text-green-800' : 'bg-yellow-100 text-yellow-800'
                              }`}>
                                {product.current_stock} in stock
                              </span>
                            </TableCell>
                            <TableCell className="px-4 py-2.5 whitespace-nowrap text-right">
                              <div className="flex justify-end">
                                <Input
                                  type="number"
                                  min="0"
                                  value={purchaseEntries[product.id] || ''}
                                  onChange={(e) => updatePurchaseQuantity(
                                    product.id,
                                    parseInt(e.target.value) || 0
                                  )}
                                  className="w-28 h-9 text-right border-gray-300 focus:border-blue-500 focus:ring-blue-500"
                                  placeholder="0"
                                />
                              </div>
                            </TableCell>
                           
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={4} className="px-4 py-8 text-center">
                            <div className="flex flex-col items-center justify-center space-y-1.5">
                              <Package className="h-8 w-8 text-gray-400" />
                              <h3 className="text-sm font-medium text-gray-700">No products found</h3>
                              <p className="text-xs text-gray-500">
                                {selectedCategory === 'all' 
                                  ? 'No products available. Add products first.'
                                  : 'No products in this category. Try another filter.'}
                              </p>
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
                
                {/* Mobile View */}
                <div className="md:hidden space-y-3 mt-4">
                  {filteredProducts.length > 0 ? (
                    productPage.currentData.map((product) => (
                      <div key={product.id} className="bg-white p-3 rounded-lg border border-gray-200 shadow-sm">
                        <div className="flex justify-between items-start">
                          <div>
                            <h4 className="text-sm font-medium text-gray-900">{product.name}</h4>
                            <div className="mt-1">
                              <span className={`px-2 py-0.5 inline-flex text-xs font-medium rounded-full ${
                                product.current_stock > 10 ? 'bg-green-100 text-green-800' : 'bg-yellow-100 text-yellow-800'
                              }`}>
                                {product.current_stock} in stock
                              </span>
                            </div>
                          </div>
                         
                        </div>
                        <div className="mt-3 pt-3 border-t border-gray-100">
                          <div className="flex items-center justify-between">
                            <label htmlFor={`qty-${product.id}`} className="block text-sm font-medium text-gray-700">
                              Quantity
                            </label>
                            <Input
                              id={`qty-${product.id}`}
                              type="number"
                              min="0"
                              value={purchaseEntries[product.id] || ''}
                              onChange={(e) => updatePurchaseQuantity(
                                product.id,
                                parseInt(e.target.value) || 0
                              )}
                              className="w-24 h-9 text-center"
                              placeholder="0"
                            />
                          </div>
            
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="text-center p-6 bg-white rounded-lg border border-gray-200">
                      <Package className="h-8 w-8 text-gray-400 mx-auto" />
                      <h3 className="mt-2 text-sm font-medium text-gray-700">No products found</h3>
                      <p className="mt-1 text-xs text-gray-500">
                        {selectedCategory === 'all' 
                          ? 'No products available. Add products first.'
                          : 'No products in this category. Try another filter.'}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
            
            <DashboardPagination page={productPage} />
            <div className="mt-4">
              <div className="flex flex-col sm:flex-row gap-3">
                <Button
                  onClick={handleSubmit}
                  disabled={submitting || Object.values(purchaseEntries).every(qty => !qty)}
                  className="w-full sm:w-auto bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white font-medium shadow-sm disabled:opacity-50 disabled:cursor-not-allowed text-sm sm:text-base h-9 sm:h-10 px-4"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      <span className="whitespace-nowrap">Processing...</span>
                    </>
                  ) : isEditMode ? (
                    <>
                      <ShoppingCart className="mr-2 h-4 w-4 flex-shrink-0" />
                      <span className="whitespace-nowrap">Update Purchase</span>
                    </>
                  ) : (
                    <>
                      <ShoppingCart className="mr-2 h-4 w-4 flex-shrink-0" />
                      <span className="whitespace-nowrap">Complete Purchase</span>
                    </>
                  )}
                </Button>
                
                {isEditMode && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={resetForm}
                    disabled={submitting}
                    className="w-full sm:w-auto"
                  >
                    Cancel Edit
                  </Button>
                )}
                
                {!isEditMode && purchases.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void loadLastPurchaseForEditing()}
                    disabled={submitting}
                    className="w-full sm:w-auto bg-yellow-50 text-yellow-700 hover:bg-yellow-100 border-yellow-200"
                  >
                    <Edit2 className="mr-2 h-4 w-4" />
                    Edit Last Purchase
                  </Button>
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
