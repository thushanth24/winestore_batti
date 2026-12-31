import { isUntrackedPackaging } from './packaging.ts';

export interface StockProduct {
  id: string;
  sku: string;
  current_stock: number;
}

interface StockItem {
  product_id: string;
  quantity: number;
}

interface StockOperation {
  kind: 'sale' | 'return' | 'exchange' | 'damage' | 'bottle_purchase';
  items: StockItem[];
  returnItems?: StockItem[];
}

export function applyPOSStockMovement<T extends StockProduct>(products: T[], operation: StockOperation): T[] {
  if (operation.kind === 'bottle_purchase') return products;
  const quantities = new Map<string, number>();
  for (const item of operation.items) {
    quantities.set(item.product_id, (quantities.get(item.product_id) || 0)
      + (operation.kind === 'return' ? item.quantity : -item.quantity));
  }
  for (const item of operation.returnItems || []) {
    quantities.set(item.product_id, (quantities.get(item.product_id) || 0) + item.quantity);
  }
  return products.map(product => {
    const quantity = quantities.get(product.id);
    if (!quantity || isUntrackedPackaging(product)) return product;
    return { ...product, current_stock: Math.max(0, product.current_stock + quantity) };
  });
}
