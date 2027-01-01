import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/hooks/useAuth';
import { useSupplierOptions } from '@/hooks/useSupplierOptions';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Edit } from 'lucide-react';
import { usePagination } from '@/hooks/usePagination';
import { RowsPerPage } from '@/components/ui/PaginationControls';
import { ProductProfile } from '@/components/products/ProductProfile';
import { isUntrackedPackaging } from '@/lib/packaging';
import { purchaseDecimal } from '@/lib/purchasing';

interface Product {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  image_url: string | null;
  is_active: boolean;
  price: number;
  purchase_price?: number | null;
  current_stock: number;
  low_stock_alert?: number;
  created_at: string;
  updated_at: string;
  pos_bottle_unit_price?: number;
  category_id: string | null;
  supplier_id?: string | null;
  categories?: {
    name: string;
  };
}

interface Category {
  id: string;
  name: string;
  main_category_id: string | null;
}

const PRODUCT_IMAGE_BUCKET = 'bar-products';
const EMPTY_PRODUCT_FORM = {
  name: '', sku: '', barcode: '', price: '', purchasePrice: '', low_stock_alert: '0', category_id: 'none', image_url: '', is_active: true,
  bottleChargeEnabled: false, bottleChargePrice: '', supplierId: '',
};

export default function ProductsPage() {
  const [pageSize, setPageSize] = useState(5);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const paginationRef = useRef<HTMLDivElement>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [mainCategories, setMainCategories] = useState<{ id: string; name: string }[]>([]);
  const [categoriesReady, setCategoriesReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [barcodeFilter, setBarcodeFilter] = useState<'all' | 'with' | 'without'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [mainFilter, setMainFilter] = useState('all');
  const [formMain, setFormMain] = useState('none');
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [viewedProduct, setViewedProduct] = useState<Product | null>(null);
  const profileTrigger = useRef<HTMLButtonElement>(null);
  const productToEditAfterProfile = useRef<Product | null>(null);
  const [formData, setFormData] = useState(EMPTY_PRODUCT_FORM);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const suppliers = useSupplierOptions(dialogOpen && Boolean(editingProduct));
  const selectedSupplierAvailable = suppliers.data?.some(supplier => supplier.id === formData.supplierId);
  const categoryById = new Map(categories.map(category => [category.id, category]));
  const mainById = new Map(mainCategories.map(category => [category.id, category.name]));
  const mainIdFor = (categoryId: string | null) => categoryById.get(categoryId ?? '')?.main_category_id ?? 'none';
  const categoryLabel = (category: Category) => {
    const mainName = mainById.get(category.main_category_id ?? '');
    return mainName ? mainName + ' / ' + category.name : category.name;
  };
  const productCategoryLabel = (product: Product) => {
    const category = categoryById.get(product.category_id ?? '');
    return category ? categoryLabel(category) : product.categories?.name || 'Uncategorized';
  };

  // Filter products based on search term and barcode presence
  const filteredProducts = products.filter(product =>
    (
      product.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      product.sku.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (product.barcode || '').toLowerCase().includes(searchTerm.toLowerCase())
    ) &&
    (
      barcodeFilter === 'all' ||
      (barcodeFilter === 'with' ? !!product.barcode : !product.barcode)
    ) &&
    (mainFilter === 'all' || mainIdFor(product.category_id) === mainFilter) &&
    (categoryFilter === 'all' || product.category_id === categoryFilter)
  );

  const {
    currentData: paginatedProducts,
    currentPage,
    totalPages,
    goToPage,
    canGoNext,
    canGoPrevious,
    sizeControl,
  } = usePagination({ data: filteredProducts, itemsPerPage: pageSize });

  useLayoutEffect(() => {
    const table = tableRef.current;
    const toolbar = toolbarRef.current;
    const viewport = table?.closest('main');
    if (!table || !toolbar || !viewport) return;

    const measure = () => {
      const rowHeight = table.querySelector('[data-catalog-product]')?.getBoundingClientRect().height;
      if (!rowHeight) return;
      const tableOffset = table.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
      const bottomPadding = parseFloat(getComputedStyle(viewport).paddingBottom);
      const headingHeight = table.querySelector('thead')?.getBoundingClientRect().height ?? 0;
      const paginationHeight = paginationRef.current?.getBoundingClientRect().height ?? 0;
      const available = viewport.clientHeight - tableOffset - bottomPadding - headingHeight - paginationHeight;
      setPageSize(Math.max(1, Math.floor((available - 1) / rowHeight)));
    };

    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(toolbar);
    observer.observe(table);
    if (paginationRef.current) observer.observe(paginationRef.current);
    measure();
    return () => observer.disconnect();
  }, [loading]);

  useEffect(() => {
    fetchProducts();
    fetchCategories();
  }, []);

  const fetchProducts = async () => {
    try {
      const { data, error } = await supabase
        .from('products')
        .select('*, categories(name), pos_bottle_unit_price')
        .order('created_at', { ascending: false });

      if (error) throw error;
      setProducts(data || []);
    } catch (error) {
      console.error('Error fetching products:', error);
      toast({
        title: 'Error',
        description: 'Failed to fetch products',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const fetchCategories = async () => {
    try {
      const [sub, main] = await Promise.all([
        supabase.from('categories').select('id, name, main_category_id').order('name').order('main_category_id'),
        supabase.from('main_categories').select('id, name').order('name'),
      ]);
      if (sub.error) throw sub.error;
      if (main.error) throw main.error;
      setCategories(sub.data ?? []);
      setMainCategories(main.data ?? []);
      setCategoriesReady(true);
    } catch (error) {
      console.error('Error fetching categories:', error);
      toast({ title: 'Could not load product categories', variant: 'destructive' });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (formMain !== 'none' && formData.category_id === 'none') return;

    const lowStockAlert = Number(formData.low_stock_alert);
    if (!formData.low_stock_alert.trim() || !Number.isInteger(lowStockAlert) || lowStockAlert < 0 || lowStockAlert > 2147483647) {
      toast({ title: 'Invalid low stock alert', description: 'Enter a whole number from 0 to 2,147,483,647.', variant: 'destructive' });
      return;
    }

    const purchasePriceInput = formData.purchasePrice.trim();
    const purchasePriceMills = purchasePriceInput ? purchaseDecimal(purchasePriceInput, 3) : null;
    if (purchasePriceInput && (purchasePriceMills === null || purchasePriceMills > 9999999999999n)) {
      toast({ title: 'Invalid default unit cost', description: 'Enter a non-negative amount with up to three decimal places.', variant: 'destructive' });
      return;
    }
    const purchasePrice = purchasePriceMills === null ? null : Number(purchasePriceMills) / 1000;
    const purchasePriceChanged = purchasePrice !== (editingProduct?.purchase_price ?? null);
    const chargeEnabled = formData.bottleChargeEnabled && !isUntrackedPackaging(formData);
    const chargeCents = chargeEnabled ? purchaseDecimal(formData.bottleChargePrice, 2) : 0n;
    if (chargeCents === null || chargeCents > 9999999999n || (chargeEnabled && chargeCents === 0n)) {
      toast({ title: 'Invalid bottle charge', description: 'Enter a positive amount with up to two decimal places.', variant: 'destructive' });
      return;
    }
    const bottleCharge = Number(chargeCents) / 100;
    const savedCharge = Number(editingProduct?.pos_bottle_unit_price ?? 0);
    const barcode = formData.barcode.trim() || null;
    const itemRefChanged = editingProduct && (editingProduct.sku !== formData.sku || editingProduct.barcode !== barcode);
    const supplierChanged = editingProduct && (editingProduct.supplier_id ?? '') !== formData.supplierId;

    try {
      let imageUrl = formData.image_url || null;

      if (imageFile) {
        setUploadingImage(true);
        const ext = imageFile.name.split('.').pop();
        const path = `${crypto.randomUUID()}.${ext}`;
        const { error: uploadError } = await supabase.storage
          .from(PRODUCT_IMAGE_BUCKET)
          .upload(path, imageFile);

        if (uploadError) throw uploadError;

        const { data: publicUrlData } = supabase.storage
          .from(PRODUCT_IMAGE_BUCKET)
          .getPublicUrl(path);

        imageUrl = publicUrlData.publicUrl;
        setUploadingImage(false);
      }

      const productData = {
        name: formData.name,
        sku: formData.sku,
        barcode,
        image_url: imageUrl,
        is_active: formData.is_active,
        price: parseFloat(formData.price),
        ...(purchasePriceChanged && { purchase_price: purchasePrice }),
        low_stock_alert: lowStockAlert,
        category_id: formData.category_id === 'none' ? null : formData.category_id || null,
        created_by: user?.id,
        ...((bottleCharge !== savedCharge || (savedCharge > 0 && itemRefChanged)) && { bottle_charge_override: bottleCharge }),
      };

      if (editingProduct) {
        const { error } = await supabase
          .from('products')
          .update({ ...productData, ...(supplierChanged && { supplier_id: formData.supplierId || null }) })
          .eq('id', editingProduct.id)
          .select('id').single();

        if (error) throw error;

        toast({
          title: 'Success',
          description: 'Product updated successfully',
        });
      } else {
        const { error } = await supabase
          .from('products')
          .insert([productData]);

        if (error) throw error;

        toast({
          title: 'Success',
          description: 'Product created successfully',
        });
      }

      if (!editingProduct || purchasePriceChanged || supplierChanged) {
        void queryClient.invalidateQueries({ queryKey: ['grn-product-catalog'] });
        void queryClient.invalidateQueries({ queryKey: ['supplier-invoice-edit-products'] });
      }

      setFormData(EMPTY_PRODUCT_FORM);
      setImageFile(null);
      setImagePreview(null);
      setEditingProduct(null);
      setDialogOpen(false);
      fetchProducts();
    } catch (error: any) {
      toast({
        title: 'Error',
        description: error.message,
        variant: 'destructive',
      });
    } finally {
      setUploadingImage(false);
    }
  };

  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
  };

  const openEditDialog = (product: Product) => {
    const bottleCharge = Number(product.pos_bottle_unit_price ?? 0);
    setEditingProduct(product);
    setFormMain(mainIdFor(product.category_id));
    setFormData({
      name: product.name,
      sku: product.sku,
      barcode: product.barcode || '',
      price: product.price.toString(),
      purchasePrice: product.purchase_price == null ? '' : String(product.purchase_price),
      low_stock_alert: String(product.low_stock_alert ?? 0),
      category_id: product.category_id || 'none',
      image_url: product.image_url || '',
      is_active: product.is_active !== false,
      bottleChargeEnabled: bottleCharge > 0,
      bottleChargePrice: bottleCharge > 0 ? String(bottleCharge) : '',
      supplierId: product.supplier_id ?? '',
    });
    setImageFile(null);
    setImagePreview(product.image_url || null);
    setDialogOpen(true);
  };

  const openCreateDialog = () => {
    setEditingProduct(null);
    setFormMain('none');
    setFormData(EMPTY_PRODUCT_FORM);
    setImageFile(null);
    setImagePreview(null);
    setDialogOpen(true);
  };

  if (loading) {
    return (
      <div className="w-full px-6 py-8">
        <div className="animate-pulse space-y-6">
          {/* Header Skeleton */}
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 p-6 bg-gradient-to-r from-blue-600 to-purple-600 rounded-xl h-40">
            <div className="space-y-4 w-full">
              <div className="h-8 bg-blue-500/30 rounded w-1/3"></div>
              <div className="h-4 bg-blue-500/30 rounded w-full max-w-md"></div>
            </div>
            <div className="h-10 bg-blue-500/30 rounded-lg w-40"></div>
          </div>
          
          {/* Table Skeleton */}
          <div className="bg-white rounded-xl shadow-lg overflow-hidden">
            <div className="p-4 border-b border-gray-200">
              <div className="h-6 bg-gray-200 rounded w-1/4"></div>
            </div>
            {[...Array(5)].map((_, i) => (
              <div key={i} className="p-4 border-b border-gray-100 last:border-0">
                <div className="flex items-center justify-between">
                  <div className="space-y-2">
                    <div className="h-4 bg-gray-100 rounded w-48"></div>
                    <div className="h-3 bg-gray-100 rounded w-32"></div>
                  </div>
                  <div className="h-8 bg-gray-100 rounded w-24"></div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full space-y-3">
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <div ref={toolbarRef} className="space-y-2 rounded-xl bg-gradient-to-r from-blue-600 to-purple-600 p-3 text-white shadow-lg sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl">Products</h1>
            <DialogTrigger asChild>
              <Button size="sm" onClick={openCreateDialog} disabled={!categoriesReady}
                className="bg-gradient-to-r from-green-500 to-emerald-600 font-semibold text-white">
                <Plus className="mr-1.5 size-4" />
                Add product
              </Button>
            </DialogTrigger>
          </div>
          <div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <Input
              type="text"
              aria-label="Search products by name, SKU or barcode"
              placeholder="Search by name, SKU or barcode"
              value={searchTerm}
              onChange={(e) => { setSearchTerm(e.target.value); goToPage(1); }}
              className="h-9 w-full border-white/30 bg-white/20 text-white placeholder:text-gray-200 focus-visible:ring-white/70"
            />
            <div className="grid min-w-0 grid-cols-3 gap-2">
                <Select value={mainFilter} onValueChange={value => { setMainFilter(value); setCategoryFilter('all'); goToPage(1); }}>
                  <SelectTrigger aria-label="Filter by main category" className="h-9 min-w-0 border-white/30 bg-white/20 px-2 text-white focus:ring-white/70">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All main categories</SelectItem>
                    <SelectItem value="none">No main category</SelectItem>
                    {mainCategories.map(category => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Select value={categoryFilter} onValueChange={value => { setCategoryFilter(value); goToPage(1); }}>
                  <SelectTrigger aria-label="Filter by subcategory" className="h-9 min-w-0 border-white/30 bg-white/20 px-2 text-white focus:ring-white/70">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All subcategories</SelectItem>
                    {categories.filter(category => mainFilter === 'all' || mainIdFor(category.id) === mainFilter).map(category => (
                      <SelectItem key={category.id} value={category.id}>
                        {mainFilter === 'all' ? categoryLabel(category) : category.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={barcodeFilter} onValueChange={(value) => { setBarcodeFilter(value as 'all' | 'with' | 'without'); goToPage(1); }}>
                  <SelectTrigger aria-label="Filter by barcode" className="h-9 min-w-0 border-white/30 bg-white/20 px-2 text-white focus:ring-white/70">
                    <SelectValue placeholder="Filter by barcode" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Products</SelectItem>
                    <SelectItem value="with">With Barcode</SelectItem>
                    <SelectItem value="without">Without Barcode</SelectItem>
                  </SelectContent>
                </Select>
            </div>
          </div>
        </div>

          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[500px] rounded-xl border-0 shadow-2xl bg-gradient-to-b from-white to-gray-50">
            <DialogHeader>
              <DialogTitle className="text-2xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent">
                {editingProduct ? 'Edit Product' : 'Add New Product'}
              </DialogTitle>
            </DialogHeader>
            <form data-confirm-action={editingProduct ? 'Update product' : 'Create product'} onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="name">Product Name</Label>
                <Input
                  id="name"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="sku">SKU</Label>
                <Input
                  id="sku"
                  value={formData.sku}
                  onChange={(e) => setFormData({ ...formData, sku: e.target.value })}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="barcode">Barcode</Label>
                <Input
                  id="barcode"
                  autoComplete="off"
                  placeholder="Scan or enter barcode"
                  value={formData.barcode}
                  onChange={(e) => setFormData({ ...formData, barcode: e.target.value })}
                />
              </div>
              {editingProduct && <div className="space-y-2">
                <Label htmlFor="product-supplier">Supplier</Label>
                <select id="product-supplier" value={formData.supplierId} disabled={!suppliers.data}
                  onChange={event => setFormData(data => ({ ...data, supplierId: event.target.value }))}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
                  <option value="">{suppliers.isPending ? 'Loading suppliers…' : 'No supplier assigned'}</option>
                  {formData.supplierId && !selectedSupplierAvailable && <option value={formData.supplierId} disabled>
                    {suppliers.isPending ? 'Loading suppliers…' : 'Assigned supplier unavailable'}
                  </option>}
                  {suppliers.data?.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
                </select>
                {suppliers.isError && <p role="alert" className="text-sm text-destructive">
                  Suppliers could not be loaded. <Button type="button" variant="link" onClick={() => void suppliers.refetch()}>Retry</Button>
                </p>}
              </div>}
              <div className="space-y-2">
                <Label htmlFor="image">Product Image</Label>
                {imagePreview && (
                  <img
                    src={imagePreview}
                    alt="Product preview"
                    className="h-24 w-24 object-cover rounded-lg border border-gray-200"
                  />
                )}
                <Input id="image" type="file" accept="image/*" onChange={handleImageChange} />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="product-main-category">Main category</Label>
                  <Select value={formMain} onValueChange={value => {
                    setFormMain(value);
                    setFormData(data => ({ ...data, category_id: 'none' }));
                  }}>
                    <SelectTrigger id="product-main-category"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No main category</SelectItem>
                      {mainCategories.map(category => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="product-subcategory">Subcategory</Label>
                  <Select value={formData.category_id === 'none' && formMain !== 'none' ? '' : formData.category_id}
                    onValueChange={value => setFormData(data => ({ ...data, category_id: value }))}>
                    <SelectTrigger id="product-subcategory"><SelectValue placeholder="Select subcategory" /></SelectTrigger>
                    <SelectContent>
                      {formMain === 'none' && <SelectItem value="none">No subcategory</SelectItem>}
                      {categories.filter(category => mainIdFor(category.id) === formMain).map(category => (
                        <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="price">Retail price (Rs)</Label>
                  <Input id="price" type="number" step="0.01" value={formData.price}
                    onChange={event => setFormData(data => ({ ...data, price: event.target.value }))} required />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="product-purchase-price">Default unit cost (Rs)</Label>
                  <Input id="product-purchase-price" type="number" inputMode="decimal" min="0" max="9999999999.999" step="0.001"
                    value={formData.purchasePrice} aria-describedby="product-purchase-price-help"
                    onChange={event => setFormData(data => ({ ...data, purchasePrice: event.target.value }))} />
                </div>
                <p id="product-purchase-price-help" className="text-xs text-muted-foreground sm:col-span-2">
                  Optional. Add Purchase uses this as the starting cost per unit.
                </p>
              </div>
              {!isUntrackedPackaging(formData) && <div className="space-y-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="product-bottle-charge">Bottle charge</Label>
                  <Switch id="product-bottle-charge" checked={formData.bottleChargeEnabled}
                    onCheckedChange={bottleChargeEnabled => setFormData(data => ({ ...data, bottleChargeEnabled }))} />
                </div>
                {formData.bottleChargeEnabled && <Label className="grid gap-1.5">Charge per bottle (Rs)
                  <Input type="number" inputMode="decimal" min="0.01" max="99999999.99" step="0.01" required
                    value={formData.bottleChargePrice}
                    onChange={event => setFormData(data => ({ ...data, bottleChargePrice: event.target.value }))} />
                </Label>}
              </div>}
              <div className="space-y-2">
                <Label htmlFor="low-stock-alert">Low stock alert</Label>
                <Input id="low-stock-alert" type="number" min="0" max="2147483647" step="1" required
                  value={formData.low_stock_alert}
                  onChange={event => setFormData({ ...formData, low_stock_alert: event.target.value })} />
                <p className="text-sm text-muted-foreground">Alert threshold when stock reaches this quantity or falls below it.</p>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-md border p-3">
                <div>
                  <Label htmlFor="product-active">Available for sale</Label>
                  <p className="text-sm text-muted-foreground">Inactive products stay in the catalog and can still be returned.</p>
                </div>
                <Switch id="product-active" checked={formData.is_active} onCheckedChange={is_active => setFormData(data => ({ ...data, is_active }))} />
              </div>
              <Button type="submit" className="w-full" disabled={uploadingImage || (formMain !== 'none' && formData.category_id === 'none')}>
                {uploadingImage ? 'Uploading image...' : editingProduct ? 'Update Product' : 'Create Product'}
              </Button>
            </form>
          </DialogContent>
        </Dialog>

      <Card className="border-0 shadow-xl overflow-hidden">
        <CardContent className="p-0">
          <div ref={tableRef}>
            <Table className="w-full table-fixed">
              <TableHeader className="hidden bg-gray-50 md:table-header-group">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 w-[39%] px-3">Name</TableHead>
                  <TableHead className="h-9 w-[13%] px-2">Price</TableHead>
                  <TableHead className="h-9 w-[15%] px-2">Stock</TableHead>
                  <TableHead className="h-9 w-[23%] px-2">Category</TableHead>
                  <TableHead className="h-9 w-[10%] px-2 text-right"><span className="sr-only">Actions</span></TableHead>
                </TableRow>
              </TableHeader>
            <TableBody className="bg-white divide-y divide-gray-200">
              {paginatedProducts.map((product) => (
                <TableRow 
                  key={product.id}
                  data-catalog-product
                  className="relative block h-[4.75rem] hover:bg-blue-50 md:static md:table-row md:h-[3.75rem]"
                >
                  <TableCell className="block px-3 py-2 pr-14 md:table-cell md:pr-2">
                    <div className="flex min-w-0 items-center gap-2">
                      {product.image_url ? (
                        <img
                          src={product.image_url}
                          alt={product.name}
                          className="size-8 shrink-0 rounded-md border border-gray-200 object-cover md:size-9"
                        />
                      ) : (
                        <div className="size-8 shrink-0 rounded-md border border-gray-200 bg-gray-50 md:size-9" />
                      )}
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center text-sm font-medium text-gray-900">
                          <button type="button" title={product.name} aria-haspopup="dialog" className="min-w-0 truncate text-left font-semibold text-blue-700 underline-offset-4 hover:underline focus-visible:underline"
                            onClick={event => { profileTrigger.current = event.currentTarget; setViewedProduct(product); }}>{product.name}</button>
                          {product.is_active === false && <span className="ml-1 shrink-0 rounded bg-slate-100 px-1.5 text-xs text-slate-600">Inactive</span>}
                        </div>
                        <div className="truncate text-xs text-gray-500">
                          SKU: {product.sku}
                          {product.barcode && <> • Barcode: {product.barcode}</>}
                        </div>
                      </div>
                    </div>
                    <div className="mt-1 flex min-w-0 items-center gap-1.5 md:hidden">
                      <span className="shrink-0 text-xs font-semibold text-green-600">Rs {product.price.toFixed(2)}</span>
                      <span className={`shrink-0 rounded-full px-1.5 text-xs font-semibold leading-5 ${
                        product.current_stock > 10 ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'
                      }`}>
                        {product.current_stock} in stock
                      </span>
                      <span className="min-w-0 truncate rounded-full bg-purple-100 px-1.5 text-xs font-semibold leading-5 text-purple-800">
                        {productCategoryLabel(product)}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap px-2 py-2 text-sm font-semibold text-green-600 md:table-cell">
                    Rs {product.price.toFixed(2)}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap px-2 py-2 md:table-cell">
                    <span className={`inline-flex rounded-full px-1.5 text-xs font-semibold leading-5 ${
                      product.current_stock > 10 ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'
                    }`}>
                      {product.current_stock} in stock
                    </span>
                  </TableCell>
                  <TableCell className="hidden px-2 py-2 md:table-cell">
                    <span title={productCategoryLabel(product)} className="inline-block max-w-full truncate rounded-full bg-purple-100 px-2 text-xs font-semibold leading-5 text-purple-800">
                      {productCategoryLabel(product)}
                    </span>
                  </TableCell>
                  <TableCell className="absolute right-3 top-1/2 block -translate-y-1/2 whitespace-nowrap p-0 text-right md:static md:table-cell md:translate-y-0 md:px-2">
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Edit ${product.name}`}
                      onClick={() => openEditDialog(product)}
                      disabled={!categoriesReady}
                      className="h-8 justify-center border-blue-200 px-2 text-blue-600 transition-colors hover:border-blue-600 hover:bg-blue-600 hover:text-white"
                    >
                      <Edit className="size-4" />
                      <span className="ml-1 hidden xl:inline">Edit</span>
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {filteredProducts.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="px-6 py-8 text-center text-gray-500">
                    <div className="flex flex-col items-center justify-center space-y-2">
                      <svg className="h-12 w-12 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M20 7l-8-4.5L4 7m16 0l-8 4.5M4 7v9.5l8 4.5m0-14l8 4.5M4 16.5l8 4.5m8-4.5l-8-4.5m8 4.5V7" />
                      </svg>
                      <p className="text-lg font-medium">{products.length ? 'No products match these filters.' : 'No products yet.'}</p>
                    </div>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          </div>
          
          {filteredProducts.length > 0 && (
            <div ref={paginationRef} className="flex flex-wrap items-center justify-between gap-2 border-t bg-white px-3 py-2">
              <RowsPerPage {...sizeControl} />
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => goToPage(currentPage - 1)}
                  disabled={!canGoPrevious}
                  className="h-8 px-2"
                >
                  ← Prev
                </Button>
                <span className="whitespace-nowrap text-xs text-muted-foreground" aria-live="polite">
                  {currentPage} / {totalPages}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => goToPage(currentPage + 1)}
                  disabled={!canGoNext}
                  className="h-8 px-2"
                >
                  Next →
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      <Dialog open={!!viewedProduct} onOpenChange={open => { if (!open) setViewedProduct(null); }}>
        <DialogContent className="max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-4xl overflow-y-auto rounded-xl p-4 sm:p-6"
          onCloseAutoFocus={event => {
            event.preventDefault();
            const product = productToEditAfterProfile.current;
            productToEditAfterProfile.current = null;
            if (product) openEditDialog(product);
            else profileTrigger.current?.focus();
          }}>
          {viewedProduct && <ProductProfile product={viewedProduct} category={productCategoryLabel(viewedProduct)}
            onEdit={categoriesReady ? () => {
              productToEditAfterProfile.current = viewedProduct;
              setViewedProduct(null);
            } : undefined} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}
