export const isUntrackedPackaging = (product: { sku: string }) =>
  ['BAG-50', 'BOX'].includes(product.sku.trim().toUpperCase());
