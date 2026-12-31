import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyPOSStockMovement } from '../src/lib/posStock.ts';

const product = (stock: number, sku = 'WINE') => ({ id: 'wine', sku, current_stock: stock });
const item = (quantity: number) => ({ product_id: 'wine', quantity });

test('sales consume stock and stop at zero without changing the sale quantity', () => {
  for (const stock of [0, 2, 5, 8]) {
    const products = [product(stock)];
    const sale = { kind: 'sale' as const, items: [item(5)] };
    assert.equal(applyPOSStockMovement(products, sale)[0].current_stock, Math.max(0, stock - 5));
    assert.equal(sale.items[0].quantity, 5);
    assert.equal(products[0].current_stock, stock);
  }
});

test('duplicate sale lines are aggregated before reducing stock', () => {
  assert.equal(applyPOSStockMovement([product(3)], {
    kind: 'sale', items: [item(2), item(2)],
  })[0].current_stock, 0);
});

test('exchange returns and sales are netted before clamping', () => {
  assert.equal(applyPOSStockMovement([product(0)], {
    kind: 'exchange', items: [item(5)], returnItems: [item(2)],
  })[0].current_stock, 0);
  assert.equal(applyPOSStockMovement([product(1)], {
    kind: 'exchange', items: [item(2)], returnItems: [item(5)],
  })[0].current_stock, 4);
});

test('offline replay clamps each bill so later returns restore stock', () => {
  const sold = applyPOSStockMovement([product(2)], { kind: 'sale', items: [item(5)] });
  const returned = applyPOSStockMovement(sold, { kind: 'return', items: [item(1)] });
  assert.equal(returned[0].current_stock, 1);
  const resold = applyPOSStockMovement(returned, { kind: 'sale', items: [item(2)] });
  assert.equal(resold[0].current_stock, 0);
});

test('packaging charges and empty bottle purchases do not consume product stock', () => {
  for (const sku of ['BAG-50', 'BOX']) {
    assert.equal(applyPOSStockMovement([product(2, sku)], {
      kind: 'sale', items: [item(5)],
    })[0].current_stock, 2);
  }
  assert.equal(applyPOSStockMovement([product(2)], {
    kind: 'bottle_purchase', items: [],
  })[0].current_stock, 2);
});

test('database migration locates the stock check and movement in supported checkout definitions', () => {
  const read = (name: string) => readFileSync(new URL(`../supabase/migrations/${name}.sql`, import.meta.url), 'utf8');
  const migration = read('20261231010000_allow_sales_without_available_stock');
  const checkPattern = migration.match(/stock_check := substring\(definition FROM\s*'((?:''|[^'])*)'\);/)![1]
    .replaceAll("''", "'").replaceAll('[[:space:]]', '\\s');
  const movementPattern = migration.match(/updated_definition := regexp_replace\(definition,\s*'([^']+)'/)![1]
    .replaceAll('[[:space:]]', '\\s');
  for (const name of [
    '20261204010000_repair_live_pos_rpcs',
    '20261221000000_allow_pos_bottle_price_overrides',
    '20261221030000_reconcile_pos_business_days',
  ]) {
    const source = read(name);
    for (const packaged of [false, true]) {
      // The packaging migration wraps the assignment in CASE and replaces
      // stock reads in the availability check. Exercise both installed forms.
      let definition = source;
      if (packaged) {
        definition = definition.replaceAll('p.current_stock + coalesce(returned.qty,0)',
          '(CASE WHEN public.pos_tracks_stock(p.sku) THEN p.current_stock::bigint ELSE 2147483647::bigint END) + coalesce(returned.qty,0)');
        definition = definition.replaceAll('current_stock=p.current_stock+m.delta,',
          'current_stock=CASE WHEN public.pos_tracks_stock(p.sku) THEN p.current_stock+m.delta ELSE p.current_stock END,');
      }
      assert.match(definition, new RegExp(checkPattern), name);
      const patched = definition.replace(new RegExp(checkPattern), '-- Sales may exceed available stock.')
        .replace(new RegExp(movementPattern, 'g'), 'greatest(0::bigint, p.current_stock::bigint + m.delta)::integer');
      assert.doesNotMatch(patched, /RAISE EXCEPTION 'Insufficient stock';/);
      assert.ok(patched.includes('greatest(0::bigint, p.current_stock::bigint + m.delta)::integer'));
      if (packaged) assert.ok(patched.includes('ELSE p.current_stock END,'));
    }
  }
});
