import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { supabase } from '@/integrations/supabase/client';
import { purchaseAmount, purchaseDecimal, purchaseInvoiceAmounts, purchaseMoney, readAllPurchasingRows } from '@/lib/purchasing';

type Product = { id: string; name: string; sku: string; purchase_price: number | null };
type SavedLine = {
  product_id: string;
  products: Pick<Product, 'id' | 'name' | 'sku'> | null;
  quantity: number;
  free_quantity: number;
  unit_cost: number;
  discount_percent: number;
  vat_amount: number;
  gross_amount: number | null;
};
type Line = { productId: string; name: string; quantity: string; free: string; unitCost: string; discount: string; vat: string };

export type InvoiceItemsUpdate = {
  p_items: { product_id: string; quantity: number; free_quantity: number; unit_cost: string; discount_percent: string; vat_amount: string }[];
  p_invoice_discount: string;
  p_other_cost: string;
  p_prices_include_vat: boolean;
};

const fields = [
  ['quantity', 'Quantity', '1', '2147483647', true],
  ['free', 'Free quantity', '1', '2147483647', false],
  ['unitCost', 'Unit cost', '0.001', '9999999999.999', true],
  ['discount', 'Discount %', '0.01', '100', false],
  ['vat', 'VAT amount', '0.01', '999999999999.99', false],
] as const;
const fieldClass = 'grid min-w-0 content-start gap-1.5 text-sm';
const maxLines = 200;

export function SupplierInvoiceItemsEditor({ supplierId, orderId, savedLines, savedDiscount, savedOtherCost, savedPricesIncludeVat, busy, onSave, onCancel }: {
  supplierId?: string;
  orderId?: string;
  savedLines: SavedLine[];
  savedDiscount: number;
  savedOtherCost: number;
  savedPricesIncludeVat: boolean;
  busy: boolean;
  onSave: (update: InvoiceItemsUpdate) => void;
  onCancel: () => void;
}) {
  const [lines, setLines] = useState<Line[]>(() => {
    const drafts = savedLines.map(line => ({
      productId: line.product_id, name: line.products?.name ?? 'Product',
      quantity: String(line.quantity), free: String(line.free_quantity), unitCost: String(line.unit_cost),
      discount: String(line.discount_percent), vat: String(line.vat_amount),
      lineTotal: line.gross_amount == null ? undefined : String(line.gross_amount),
    }));
    const calculated = purchaseInvoiceAmounts(drafts,
      purchaseDecimal(String(savedDiscount), 2) ?? 0n, purchaseDecimal(String(savedOtherCost), 2) ?? 0n, savedPricesIncludeVat);
    return drafts.map((line, index) => ({
      ...line, vat: purchaseDecimal(line.vat, 2) === calculated.rows[index].defaultVat ? '' : line.vat,
    }));
  });
  const [discount, setDiscount] = useState(String(savedDiscount));
  const [otherCost, setOtherCost] = useState(String(savedOtherCost));
  const [pricesIncludeVat, setPricesIncludeVat] = useState(savedPricesIncludeVat);
  const [search, setSearch] = useState('');
  const [productId, setProductId] = useState('');
  const [error, setError] = useState('');
  const products = useQuery({
    queryKey: ['supplier-invoice-edit-products', supplierId, orderId],
    enabled: Boolean(supplierId || orderId),
    queryFn: async () => {
      if (orderId) {
        const rows = await readAllPurchasingRows<{ products: Product | null }>((from, to) => supabase.from('supplier_purchase_order_lines')
          .select('products(id,name,sku,purchase_price)').eq('order_id', orderId)
          .order('product_id').range(from, to).overrideTypes<{ products: Product | null }[], { merge: false }>());
        return rows.flatMap(row => row.products ? [row.products] : []).sort((a, b) => a.name.localeCompare(b.name));
      }
      return readAllPurchasingRows<Product>((from, to) => supabase.from('products').select('id,name,sku,purchase_price')
        .eq('supplier_id', supplierId ?? '').order('name').order('id').range(from, to));
    },
  });

  const covered = new Set(lines.map(line => line.productId));
  const term = search.trim().toLowerCase();
  const choices = (products.data ?? []).filter(product =>
    !covered.has(product.id) && [product.name, product.sku].some(text => text.toLowerCase().includes(term)),
  );
  const selected = choices.find(product => product.id === productId);
  const discountCents = purchaseDecimal(discount || '0', 2);
  const otherCostCents = purchaseDecimal(otherCost || '0', 2);
  const savedByProduct = new Map(savedLines.map(line => [line.product_id, line]));
  const linesWithTotals = lines.map(line => {
    const saved = savedByProduct.get(line.productId);
    const lineTotal = saved?.gross_amount != null
      && purchaseDecimal(line.quantity, 0) === purchaseDecimal(String(saved.quantity), 0)
      && purchaseDecimal(line.unitCost, 3) === purchaseDecimal(String(saved.unit_cost), 3)
      ? String(saved.gross_amount) : undefined;
    return { ...line, lineTotal };
  });
  const totals = purchaseInvoiceAmounts(linesWithTotals, discountCents ?? 0n, otherCostCents ?? 0n, pricesIncludeVat);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    if (!lines.length) {
      setError('Add at least one invoice item.');
      return;
    }
    if (discountCents === null || otherCostCents === null || discountCents > totals.lineSubtotal
      || (totals.lineSubtotal === 0n && otherCostCents > 0n) || totals.payable >= 100000000000000n) {
      setError('Check the invoice discount, other costs and total.');
      return;
    }
    const items: InvoiceItemsUpdate['p_items'] = [];
    for (const [index, line] of lines.entries()) {
      const quantity = purchaseDecimal(line.quantity, 0);
      const free = purchaseDecimal(line.free || '0', 0);
      if (quantity === null || free === null || quantity + free < 1n || quantity + free > 2147483647n
        || purchaseDecimal(line.unitCost, 3) === null || purchaseDecimal(line.discount || '0', 2) === null
        || purchaseDecimal(line.vat || '0', 2) === null) {
        setError(`Check the quantity, cost, discount and VAT for ${line.name}.`);
        return;
      }
      if (totals.rows[index].net < 0n) {
        setError(`VAT cannot exceed the line total for ${line.name}.`);
        return;
      }
      items.push({
        product_id: line.productId, quantity: Number(quantity), free_quantity: Number(free),
        unit_cost: line.unitCost.trim(), discount_percent: line.discount.trim() || '0',
        vat_amount: purchaseAmount(totals.rows[index].vat),
      });
    }
    onSave({
      p_items: items, p_invoice_discount: purchaseAmount(discountCents), p_other_cost: purchaseAmount(otherCostCents),
      p_prices_include_vat: pricesIncludeVat,
    });
  }

  return <form data-confirm-action="Save invoice items" data-confirm-description="The invoice total and any affected stock quantities will be updated." onSubmit={save}>
    <fieldset disabled={busy} className="min-w-0 space-y-4 rounded-xl border bg-card p-4">
      {!savedPricesIncludeVat && (
        <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
          <Label htmlFor="invoice-items-vat-inclusive">Unit prices include VAT</Label>
          <Switch id="invoice-items-vat-inclusive" checked={pricesIncludeVat} onCheckedChange={value => {
            setPricesIncludeVat(value);
            setError('');
          }} />
        </div>
      )}
      {(supplierId || orderId) && (
        <div className="grid items-end gap-2 sm:grid-cols-[1fr_1.5fr_auto]">
          <Label className={fieldClass}>Find products
            <Input type="search" value={search} placeholder="Product name or SKU" onChange={event => {
              setSearch(event.target.value);
              setProductId('');
            }} />
          </Label>
          <Label className={fieldClass}>Product to add
            <select className="h-10 min-w-0 rounded-md border border-input bg-background px-3 text-sm"
              value={productId} onChange={event => setProductId(event.target.value)}>
              <option value="">{products.isPending ? 'Loading products…' : choices.length ? 'Select a product' : 'No matching products'}</option>
              {choices.slice(0, 50).map(product => <option key={product.id} value={product.id}>{product.name} · {product.sku}</option>)}
            </select>
          </Label>
          <Button type="button" variant="outline" disabled={!selected || lines.length >= maxLines} onClick={() => {
            if (!selected) return;
            setLines(current => [...current, {
              productId: selected.id, name: selected.name, quantity: '1', free: '', unitCost: String(selected.purchase_price ?? ''),
              discount: '', vat: '',
            }]);
            setProductId('');
            setError('');
          }}>Add item</Button>
          {products.isError && <p role="alert" className="text-sm text-destructive sm:col-span-3">
            Products could not be loaded. <Button type="button" variant="link" onClick={() => void products.refetch()}>Retry</Button>
          </p>}
          {choices.length > 50 && <p className="text-xs text-muted-foreground sm:col-span-3">Search to narrow the product list.</p>}
        </div>
      )}
      <div className="divide-y">
        {lines.map((line, index) => (
          <div key={line.productId} className="grid grid-cols-2 gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0 sm:grid-cols-5">
            <div className="col-span-2 flex items-center justify-between gap-2 sm:col-span-5">
              <strong className="min-w-0 break-words text-sm">{line.name}</strong>
              <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0"
                aria-label={`Remove ${line.name}`} onClick={() => setLines(current => current.filter(row => row.productId !== line.productId))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
            {fields.map(([key, heading, step, max, required]) => {
              const label = key === 'unitCost' && pricesIncludeVat ? 'Unit price incl. VAT' : heading;
              return <Label key={key} className={fieldClass}>{label}
                <Input type="number" min="0" max={max} step={step} required={required} value={line[key]}
                  aria-label={`${label} for ${line.name}`} className="text-right tabular-nums"
                  inputMode={step === '1' ? 'numeric' : 'decimal'}
                  placeholder={key === 'vat' ? purchaseAmount(totals.rows[index].defaultVat) : undefined}
                  onChange={event => {
                    const value = event.target.value;
                    setLines(current => current.map(row => row.productId === line.productId ? { ...row, [key]: value } : row));
                    setError('');
                  }} />
              </Label>;
            })}
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Leave VAT blank to calculate it automatically.</p>
      <div className="grid gap-3 border-t pt-3 sm:grid-cols-2">
        <Label className={fieldClass}>Invoice discount
          <Input type="number" min="0" step="0.01" max="999999999999.99" value={discount} onChange={event => setDiscount(event.target.value)} />
        </Label>
        <Label className={fieldClass}>Other costs
          <Input type="number" min="0" step="0.01" max="999999999999.99" value={otherCost} onChange={event => setOtherCost(event.target.value)} />
        </Label>
      </div>
      <dl className="grid gap-2 rounded-lg bg-muted/40 px-3 py-2 text-sm tabular-nums sm:grid-cols-3">
        <div><dt className="text-muted-foreground">Pre-VAT</dt><dd className="font-medium">{purchaseMoney(totals.net)}</dd></div>
        <div><dt className="text-muted-foreground">VAT</dt><dd className="font-medium">{purchaseMoney(totals.vat)}</dd></div>
        <div><dt className="text-muted-foreground">Revised total</dt><dd className="font-semibold">{purchaseMoney(totals.payable)}</dd></div>
      </dl>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="submit">{busy ? 'Saving…' : 'Save items'}</Button>
      </div>
    </fieldset>
  </form>;
}
