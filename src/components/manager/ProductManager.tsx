import { useState, useEffect, useMemo, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { NumberPadDialog } from '@/components/pos/NumberPadDialog';
import { useToast } from '@/hooks/use-toast';
import { Search, Pencil } from 'lucide-react';

interface Product {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  image_url: string | null;
  price: number;
  current_stock: number;
  category_id: string | null;
  categories?: { name: string } | null;
}

interface Category {
  id: string;
  name: string;
}

const PRODUCT_IMAGE_BUCKET = 'bar-products';

const formatMoney = (value: number) =>
  value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function ProductManager() {
  const { toast } = useToast();

  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [formData, setFormData] = useState({
    name: '',
    sku: '',
    barcode: '',
    price: '',
    category_id: 'none',
    image_url: '',
  });
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pricePadOpen, setPricePadOpen] = useState(false);

  useEffect(() => {
    fetchProducts();
    fetchCategories();
  }, []);

  const fetchProducts = async () => {
    try {
      const { data, error } = await supabase
        .from('products')
        .select('id, name, sku, barcode, image_url, price, current_stock, category_id, categories(name)')
        .order('name')
        .overrideTypes<Product[], { merge: false }>();
      if (error) throw error;
      setProducts(data || []);
    } catch (error) {
      console.error('Error fetching products:', error);
      toast({ title: 'Error', description: 'Failed to load products', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  };

  const fetchCategories = async () => {
    try {
      const { data, error } = await supabase.from('categories').select('id, name').order('name');
      if (error) throw error;
      setCategories(data || []);
    } catch (error) {
      console.error('Error fetching categories:', error);
    }
  };

  const filteredProducts = useMemo(() => {
    let result = products;
    if (selectedCategory !== 'all') {
      result = result.filter((p) => p.category_id === selectedCategory);
    }
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      result = result.filter(
        (p) =>
          p.name.toLowerCase().includes(term) ||
          p.sku.toLowerCase().includes(term) ||
          (p.barcode || '').toLowerCase().includes(term)
      );
    }
    return result;
  }, [products, selectedCategory, searchTerm]);

  const findByScan = (code: string) =>
    products.find((p) => p.barcode === code || p.sku === code);

  // A barcode scanner types the code then sends Enter. Open the matched
  // product straight into the edit dialog so a manager can scan-and-edit.
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const match = findByScan(searchTerm.trim());
    if (match) {
      // Stop this Enter from carrying through: without preventDefault the
      // scanner's trailing Enter keyup lands on the dialog's freshly focused
      // close button and dismisses it. Defer opening to the next tick so the
      // key event fully settles before the dialog mounts and traps focus.
      e.preventDefault();
      const product = match;
      setSearchTerm('');
      setTimeout(() => openEditDialog(product), 0);
    }
  };

  const openEditDialog = (product: Product) => {
    setEditingProduct(product);
    setFormData({
      name: product.name,
      sku: product.sku,
      barcode: product.barcode || '',
      price: product.price.toString(),
      category_id: product.category_id || 'none',
      image_url: product.image_url || '',
    });
    setImageFile(null);
    setImagePreview(product.image_url || null);
    setDialogOpen(true);
  };

  const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct) return;
    setSaving(true);
    try {
      let imageUrl = formData.image_url || null;

      if (imageFile) {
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
      }

      const { data: updated, error } = await supabase
        .from('products')
        .update({
          name: formData.name,
          sku: formData.sku,
          barcode: formData.barcode.trim() || null,
          image_url: imageUrl,
          price: parseFloat(formData.price),
          category_id: formData.category_id === 'none' ? null : formData.category_id || null,
        })
        .eq('id', editingProduct.id)
        .select('id, name, sku, barcode, image_url, price, current_stock, category_id, categories(name)')
        .maybeSingle()
        .overrideTypes<Product, { merge: false }>();
      if (error) throw error;
      // A missing row means the update matched nothing (e.g. RLS filtered it
      // out) — treat that as a failure instead of showing a false success and
      // leaving the old price on screen.
      if (!updated) throw new Error('Update was not applied. Check your permissions and try again.');

      // Reflect the saved values immediately so a reopen can't show the old
      // price if the background refetch is slow.
      setProducts((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      toast({ title: 'Product updated', description: `${formData.name} was saved.`, duration: 800 });
      setDialogOpen(false);
      setEditingProduct(null);
      fetchProducts();
    } catch (error: any) {
      toast({ title: 'Could not save', description: error.message, variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-full flex flex-col gap-3">
      {/* Search */}
      <div className="relative w-full max-w-md mx-auto shrink-0">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
        <Input
          ref={searchInputRef}
          autoFocus
          placeholder="Scan barcode or search by name / SKU..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          onKeyDown={handleSearchKeyDown}
          className="pl-9 h-11 bg-white text-base"
        />
      </div>

      {/* Category chips */}
      <div className="flex gap-2 shrink-0 overflow-x-auto pb-1">
        <Button
          variant={selectedCategory === 'all' ? 'default' : 'outline'}
          onClick={() => setSelectedCategory('all')}
          className="h-11 shrink-0 whitespace-nowrap rounded-full px-6"
        >
          All
        </Button>
        {categories.map((c) => (
          <Button
            key={c.id}
            variant={selectedCategory === c.id ? 'default' : 'outline'}
            onClick={() => setSelectedCategory(c.id)}
            className="h-11 shrink-0 whitespace-nowrap rounded-full px-6"
          >
            {c.name}
          </Button>
        ))}
      </div>

      {/* Product grid */}
      <ScrollArea className="flex-1 -mx-1 px-1">
        {loading ? (
          <div className="text-center text-slate-400 py-12">Loading products...</div>
        ) : filteredProducts.length === 0 ? (
          <div className="text-center text-slate-400 py-12">No products found</div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 pb-4">
            {filteredProducts.map((product) => {
              const outOfStock = product.current_stock <= 0;
              return (
                <button
                  key={product.id}
                  onClick={() => openEditDialog(product)}
                  className="group relative text-left rounded-xl border border-slate-200 p-3 bg-white shadow-sm transition-all hover:border-violet-400 hover:shadow-md active:scale-95"
                >
                  <span className="absolute right-2 top-2 z-10 flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-slate-500 opacity-0 transition-opacity group-hover:opacity-100">
                    <Pencil className="h-3.5 w-3.5" />
                  </span>
                  {product.image_url ? (
                    <img
                      src={product.image_url}
                      alt={product.name}
                      className="w-full aspect-square object-cover rounded-lg mb-2"
                    />
                  ) : (
                    <div className="w-full aspect-square rounded-lg mb-2 bg-slate-100" />
                  )}
                  <div className="text-sm font-semibold text-slate-900 line-clamp-2 min-h-[2.5rem]">
                    {product.name}
                  </div>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="text-base font-bold text-violet-700">Rs{formatMoney(product.price)}</span>
                    <Badge
                      variant="secondary"
                      className={outOfStock ? 'bg-red-100 text-red-700' : 'bg-slate-100 text-slate-600'}
                    >
                      {product.current_stock} in stock
                    </Badge>
                  </div>
                  {product.barcode && (
                    <div className="mt-1 truncate text-xs text-slate-400">Barcode: {product.barcode}</div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </ScrollArea>

      {/* Edit dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="text-xl">Edit Product</DialogTitle>
          </DialogHeader>
          <form data-confirm-action="Update product" onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="pm-name">Product Name</Label>
              <Input
                id="pm-name"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pm-sku">SKU</Label>
              <Input
                id="pm-sku"
                value={formData.sku}
                onChange={(e) => setFormData({ ...formData, sku: e.target.value })}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pm-barcode">Barcode</Label>
              <Input
                id="pm-barcode"
                autoComplete="off"
                placeholder="Scan or enter barcode"
                value={formData.barcode}
                onChange={(e) => setFormData({ ...formData, barcode: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pm-image">Product Image</Label>
              {imagePreview && (
                <img
                  src={imagePreview}
                  alt="Product preview"
                  className="h-24 w-24 object-cover rounded-lg border border-slate-200"
                />
              )}
              <Input id="pm-image" type="file" accept="image/*" onChange={handleImageChange} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pm-category">Category</Label>
              <Select
                value={formData.category_id}
                onValueChange={(value) => setFormData({ ...formData, category_id: value })}
              >
                <SelectTrigger id="pm-category">
                  <SelectValue placeholder="Select category (optional)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No Category</SelectItem>
                  {categories.map((category) => (
                    <SelectItem key={category.id} value={category.id}>
                      {category.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Price</Label>
              <button
                type="button"
                onClick={() => setPricePadOpen(true)}
                className="flex h-14 w-full items-center justify-end gap-1 rounded-md border border-input bg-background px-4 text-right transition-colors hover:bg-slate-50 active:bg-slate-100"
              >
                <span className="text-base font-medium text-slate-400">Rs</span>
                <span className={`text-3xl font-bold ${formData.price ? 'text-slate-900' : 'text-slate-400'}`}>
                  {formData.price || '0.00'}
                </span>
              </button>
            </div>
            {editingProduct && (
              <p className="text-xs text-slate-400">
                Current stock: {editingProduct.current_stock}. Stock is managed from the Stock Update screen.
              </p>
            )}
            <Button type="submit" className="w-full h-11 bg-violet-600 hover:bg-violet-700" disabled={saving}>
              {saving ? 'Saving...' : 'Save Changes'}
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      {/* Number pad for quick price entry — the field managers edit most. */}
      <NumberPadDialog
        open={pricePadOpen}
        onOpenChange={setPricePadOpen}
        initialValue={formData.price}
        onConfirm={(value) => setFormData((prev) => ({ ...prev, price: value }))}
        title={editingProduct ? `Price · ${editingProduct.name}` : 'Price'}
        confirmLabel="Set Price"
      />
    </div>
  );
}
