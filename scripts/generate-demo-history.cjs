const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

const root = path.resolve(__dirname, '..');
const priceBookPath = path.join(root, 'price list 17.xlsx');
const stockBookPath = path.join(root, 'public', 'Regal_Wine_Stores_Stock_Status.xlsx');
const outputPath = path.join(root, 'supabase', 'migrations', '20261108000000_seed_regal_demo_history.sql');

const normalize = (value) => String(value || '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

const escapeSql = (value) => String(value).replaceAll("'", "''");

const sampleQuantities = new Map(Object.entries({
  'Extra Special Arrack 180ml': 232,
  'Extra Special Arrack 375ml': 27,
  'Extra Special Arrack 750ml': 10,
  'Carsberg 330ml': 7,
  'Carsberg 500ml': 47,
  'Carsberg 625ml': 5,
  'Grand Blonde 625ml': 1,
  'Guiness 625ml': 1,
  'Lion 330ml': 20,
  'Lion 500ml': 33,
  'Lion 625ml': 5,
  'Lion ice Lean larger 330ML': 2,
  'Royal Sake 625ml': 20,
  'Ryder 500ml': 7,
  'Smooth Draught 500ml': 10,
  'Somersby Apple 500ml': 1,
  'Somersby Blackberry 500ml': 2,
  'Special Brew 500ml': 86,
  'Special Brew 625ml': 59,
  'Stout 330ml': 49,
  'Stout 500ml': 26,
  'Stout 625ml': 41,
  'Strong 330ml': 136,
  'Strong 500ml': 120,
  'Strong 625ml': 111,
  'Strong Bottle 500ml': 257,
  'Galerie Brandy 375ml': 2,
  'Galerie Brandy 750ml': 2,
  'Ritz Brandy 180ml': 4,
  'Ritz Brandy 375ml': 3,
  'Ritz Cherry Brandy 750ml': 1,
  'Black Opal 750ml': 1,
  'Dcsl Extra Spcial Arrack 375ml': 46,
  'Dcsl Extra Special Arrack 180ml': 91,
  'Dcsl Extra Special Arrack 750ml': 30,
  'Dcsl Mango 180ml': 1,
  'Dcsl Mango 375ml': 1,
  'Dcsl Old Arrack 180ml': 7,
  'Dcsl White Lable 180ml': 7,
  'Dcsl White Lable 750ml': 1,
  'DD Arrack 750ml': 1,
  'Double Barrel 180ml': 7,
  'Ascot Lemon Gin 180ml': 1,
  'Ascot Lemon Gin 375ml': 1,
  'Ascot Lemon Gin 750ml': 3,
  'Heinekan 625ml': 1,
  'Heiniken 500ml': 4,
  'Apple Arrack 180ml': 2,
  'Black Lable 180ml': 31,
  'Black Lable 375ml': 3,
  'Black Lable 750ml': 3,
  'Blue Shapire 180ml': 1,
  'Blue Shapire 375ml': 1,
  'Blue Shapire 750ml': 3,
  'Bullet Dark Arrack 180ml': 1,
  'Gold Lable 375ml': 1,
  'Green Apple 180ml': 3,
  'Green Apple 375ml': 1,
  'Green Lable 180ml': 1,
  'Lemon Arrack 180ml': 2,
  'Lemon Arrack 375ml': 1,
  'Red Lable 750ml': 1,
  'White Diamond 180ml': 7,
  'White Diamond 375ml': 1,
  'White Diamond 750ml': 1,
  'White Lable 180ml': 3,
  'White Lable 750ml': 1,
  'Gold Arrack 750ml': 4,
  'RDL 180ml': 57,
  'RDL 750ml': 10,
  'Crown Blended 180ml': 20,
  'Governor Choice 180ml': 1,
  'Governor Choice 375ml': 1,
  'Navy Seal 180ml': 8,
  'Navy Seal 375ml': 1,
  'VX Arrack 375ml': 1,
  'VX Arrack 750ml': 5,
  'Calypso Gold Red Rum 750ML': 1,
  'Navy Strong White Arrack 180ML': 1,
  'Shopping Bag': 4,
  'Shopping Bag Rs 20': 5,
  'UG VAT 6 375ML': 1,
  'GAL 180ML': 340,
  'GAL 375ML': 9,
  'GAL 750ML': 7,
  'VA Black 180ML': 5,
  'VA Black 375ML': 1,
  'White Apple 180ML': 73,
  'White Apple 375ML': 3,
  'White Apple 750ML': 6,
  'Jaffna Palmyrah 34% 180ML': 6,
  'Varani S/A 30% 180ML': 3,
  'Smirn off Vodka 750ML': 1,
  'Twist Rasberry Burst 375ML': 1,
  "Blender's Choice Whisky 375ML": 1,
}).map(([name, quantity]) => [normalize(name), quantity]));

const priceBook = XLSX.readFile(priceBookPath);
const priceRows = XLSX.utils.sheet_to_json(
  priceBook.Sheets[priceBook.SheetNames[0]],
  { header: 1, defval: null },
).slice(1);

const stockBook = XLSX.readFile(stockBookPath);
const stockRows = XLSX.utils.sheet_to_json(
  stockBook.Sheets[stockBook.SheetNames[0]],
  { header: 1, defval: null },
).slice(1);

const stockByKey = new Map(stockRows.map((row) => [
  `${normalize(row[0])}::${normalize(row[1])}`,
  Math.max(0, Math.trunc(Number(row[2]) || 0)),
]));

const catalog = priceRows
  .map((row) => {
    const itemKey = String(row[1] || '');
    const separator = itemKey.indexOf(':');
    if (separator < 1) return null;
    const category = itemKey.slice(0, separator).trim();
    const name = String(row[2] || itemKey.slice(separator + 1)).trim();
    const price = Number(row[3]) || 0;
    if (!category || !name || price <= 0) return null;
    const stock = stockByKey.get(`${normalize(category)}::${normalize(name)}`) || 0;
    return { category, name, price, stock, sampleQty: sampleQuantities.get(normalize(name)) || 0 };
  })
  .filter(Boolean);

const selected = [];
const selectedNames = new Set();
for (const row of catalog.filter((item) => item.sampleQty > 0)) {
  if (selectedNames.has(normalize(row.name))) continue;
  selected.push(row);
  selectedNames.add(normalize(row.name));
}

for (const row of [...catalog].sort((a, b) => b.stock - a.stock || b.price - a.price)) {
  if (selected.length >= 80) break;
  if (selectedNames.has(normalize(row.name))) continue;
  selected.push(row);
  selectedNames.add(normalize(row.name));
}

const initialRows = selected.map((row) => ({
  ...row,
  baseQty: row.sampleQty || Math.max(1, Math.min(10, Math.round(Math.sqrt(Math.max(row.stock, 1)) / 4))),
}));

const sourceGross = initialRows.reduce((sum, row) => sum + row.price * row.baseQty, 0);
const targetGross = 2017440;
const scale = Math.max(0.7, Math.min(1.5, targetGross / sourceGross));
const products = initialRows.map((row, index) => ({
  ...row,
  seq: index + 1,
  sku: `DEMO-${String(index + 1).padStart(4, '0')}`,
  baseQty: Math.max(1, Math.round(row.baseQty * scale)),
}));
let baselineGross = products.reduce((sum, row) => sum + row.price * row.baseQty, 0);
const grossDifferenceCents = Math.round((targetGross - baselineGross) * 100);
let bestAdjustment = null;
for (let first = 0; first < products.length; first += 1) {
  for (let second = first + 1; second < products.length; second += 1) {
    const firstPrice = Math.round(products[first].price * 100);
    const secondPrice = Math.round(products[second].price * 100);
    for (let firstDelta = -Math.min(products[first].baseQty - 1, 100); firstDelta <= 500; firstDelta += 1) {
      const remainder = grossDifferenceCents - firstDelta * firstPrice;
      if (remainder % secondPrice !== 0) continue;
      const secondDelta = remainder / secondPrice;
      if (secondDelta < -Math.min(products[second].baseQty - 1, 100) || secondDelta > 500) continue;
      const score = Math.abs(firstDelta) + Math.abs(secondDelta);
      if (!bestAdjustment || score < bestAdjustment.score) {
        bestAdjustment = { first, second, firstDelta, secondDelta, score };
      }
    }
  }
}
if (bestAdjustment) {
  products[bestAdjustment.first].baseQty += bestAdjustment.firstDelta;
  products[bestAdjustment.second].baseQty += bestAdjustment.secondDelta;
  baselineGross = products.reduce((sum, row) => sum + row.price * row.baseQty, 0);
}

const productValues = products.map((row) => `(
  ${row.seq}, '${escapeSql(row.category)}', '${escapeSql(row.name)}', '${row.sku}',
  ${row.price.toFixed(2)}, ${Math.max(row.stock, row.baseQty * 21)}, ${row.baseQty}
)`).join(',\n');

const sql = `-- Regal Wine Stores client-demo history.
-- Generated from the supplied day-closing report pattern and the project's
-- price/stock workbooks. Additive and deterministic: reruns do not duplicate
-- UUID-backed records. Business history covers 2026-08-10 through 2026-11-08;
-- the final 22 days carry the highest detail and closest sample-day volumes.
-- November 8 mirrors the supplied day-closing report's trading shape, but is
-- deliberately left open so the POS remains usable during the demo.
--
-- Deliberately excluded: auth users, role/security audit, PIN rate limits,
-- device errors and held-operation queues. Fabricating those would misrepresent
-- security or operational health rather than demonstrate business workflows.

BEGIN;

DO $$
DECLARE
  v_user_id UUID;
  v_profile_id UUID;
BEGIN
  SELECT id INTO v_user_id
  FROM auth.users
  ORDER BY CASE lower(email)
    WHEN 'admin@regal.com' THEN 0
    WHEN 'admin@winestore.app' THEN 1
    ELSE 2
  END, created_at
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Regal demo seed needs at least one existing auth user';
  END IF;

  SELECT id INTO v_profile_id FROM public.profiles WHERE id = v_user_id;
  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'Regal demo seed needs a profile for auth user %', v_user_id;
  END IF;

  CREATE TEMP TABLE _demo_context (user_id UUID, profile_id UUID) ON COMMIT DROP;
  INSERT INTO _demo_context VALUES (v_user_id, v_profile_id);
END $$;

CREATE OR REPLACE FUNCTION pg_temp.demo_uuid(p_key TEXT)
RETURNS UUID LANGUAGE SQL IMMUTABLE AS $$
  SELECT (
    substr(md5(p_key), 1, 8) || '-' || substr(md5(p_key), 9, 4) || '-' ||
    substr(md5(p_key), 13, 4) || '-' || substr(md5(p_key), 17, 4) || '-' ||
    substr(md5(p_key), 21, 12)
  )::uuid;
$$;

CREATE OR REPLACE FUNCTION pg_temp.demo_int(p_key TEXT, p_min INTEGER, p_max INTEGER)
RETURNS INTEGER LANGUAGE SQL IMMUTABLE AS $$
  SELECT p_min + (((('x' || substr(md5(p_key), 1, 8))::bit(32)::bigint) % (p_max - p_min + 1))::integer);
$$;

CREATE TEMP TABLE _demo_product_source (
  seq INTEGER PRIMARY KEY,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  sku TEXT NOT NULL,
  price NUMERIC(10,2) NOT NULL,
  opening_stock INTEGER NOT NULL,
  base_daily_qty INTEGER NOT NULL
) ON COMMIT DROP;

INSERT INTO _demo_product_source VALUES
${productValues};

INSERT INTO public.categories (name)
SELECT DISTINCT source.category
FROM _demo_product_source source
WHERE NOT EXISTS (
  SELECT 1 FROM public.categories existing
  WHERE lower(existing.name) = lower(source.category)
);

INSERT INTO public.products (
  id, name, sku, price, current_stock, category_id, created_by, created_at, updated_at
)
SELECT
  pg_temp.demo_uuid('regal-demo-product:' || lower(source.name)),
  source.name,
  source.sku,
  source.price,
  source.opening_stock,
  category.id,
  context.user_id,
  '2026-08-09 09:00:00+05:30'::timestamptz,
  '2026-08-09 09:00:00+05:30'::timestamptz
FROM _demo_product_source source
JOIN public.categories category ON lower(category.name) = lower(source.category)
CROSS JOIN _demo_context context
WHERE NOT EXISTS (
  SELECT 1 FROM public.products existing
  WHERE lower(existing.name) = lower(source.name)
)
ON CONFLICT (sku) DO NOTHING;

CREATE TEMP TABLE _demo_products ON COMMIT DROP AS
SELECT DISTINCT ON (source.seq)
  source.*, product.id AS product_id,
  greatest(source.opening_stock, product.current_stock, source.base_daily_qty * 21) AS starting_stock
FROM _demo_product_source source
JOIN public.products product ON lower(product.name) = lower(source.name)
ORDER BY source.seq, CASE WHEN product.sku = source.sku THEN 0 ELSE 1 END, product.created_at;

CREATE TEMP TABLE _demo_product_index ON COMMIT DROP AS
SELECT *, row_number() OVER (ORDER BY seq)::integer AS product_no,
       count(*) OVER ()::integer AS product_count
FROM _demo_products;

CREATE TEMP TABLE _demo_calendar ON COMMIT DROP AS
SELECT
  day::date AS business_date,
  CASE WHEN day::date >= DATE '2026-10-18' THEN 32 ELSE 18 END AS transaction_count,
  CASE
    WHEN day::date IN (DATE '2026-10-30', DATE '2026-11-08') THEN 1.000
    WHEN day::date >= DATE '2026-10-18' THEN
      (CASE extract(isodow FROM day)
        WHEN 5 THEN 1.09 WHEN 6 THEN 1.14 WHEN 7 THEN 0.96 ELSE 0.86
      END) + pg_temp.demo_int(day::text || ':recent', 0, 18) / 100.0
    ELSE
      (CASE extract(isodow FROM day)
        WHEN 5 THEN 0.72 WHEN 6 THEN 0.78 WHEN 7 THEN 0.63 ELSE 0.52
      END) + pg_temp.demo_int(day::text || ':history', 0, 14) / 100.0
  END::numeric AS intensity
FROM generate_series(DATE '2026-08-10', DATE '2026-11-08', INTERVAL '1 day') day;

CREATE TEMP TABLE _demo_daily_product_targets ON COMMIT DROP AS
SELECT
  calendar.business_date,
  calendar.transaction_count,
  product.seq,
  product.product_id,
  product.price,
  greatest(1, round(product.base_daily_qty * calendar.intensity)::integer) AS target_qty
FROM _demo_calendar calendar
CROSS JOIN _demo_products product;

CREATE TEMP TABLE _demo_sale_lines ON COMMIT DROP AS
WITH expanded AS (
  SELECT target.*,
    CASE WHEN target.business_date >= DATE '2026-10-18'
      THEN least(8, greatest(2, ceil(target.target_qty / 25.0)::integer))
      ELSE least(4, greatest(1, ceil(target.target_qty / 40.0)::integer))
    END AS occurrences
  FROM _demo_daily_product_targets target
)
SELECT
  expanded.business_date,
  1 + pg_temp.demo_int(
    expanded.business_date::text || ':txn:' || expanded.seq || ':' || occurrence,
    0, expanded.transaction_count - 1
  ) AS txn_no,
  expanded.product_id,
  expanded.price AS unit_price,
  (expanded.target_qty / expanded.occurrences)
    + CASE WHEN occurrence <= (expanded.target_qty % expanded.occurrences) THEN 1 ELSE 0 END AS quantity,
  occurrence AS occurrence_no
FROM expanded
CROSS JOIN LATERAL generate_series(1, expanded.occurrences) occurrence;

CREATE TEMP TABLE _demo_sale_agg ON COMMIT DROP AS
SELECT business_date, txn_no, sum(quantity * unit_price)::numeric(10,2) AS gross_total
FROM _demo_sale_lines
WHERE quantity > 0
GROUP BY business_date, txn_no;

CREATE TEMP TABLE _demo_bottle_types (
  seq INTEGER PRIMARY KEY, type TEXT, unit TEXT, unit_price NUMERIC(10,2), base_qty INTEGER
) ON COMMIT DROP;
INSERT INTO _demo_bottle_types VALUES
  (1, 'VA Royal', 'Bottle', 60, 14),
  (2, 'Lion', 'Bottle', 100, 506),
  (3, 'DCSL 750', 'Bottle', 60, 26),
  (4, 'DCSL 500', 'Bottle', 30, 6),
  (5, 'Heineken', 'Bottle', 100, 2);

CREATE TEMP TABLE _demo_sale_bottles ON COMMIT DROP AS
WITH ranked_transactions AS (
  SELECT sale.*, row_number() OVER (
    PARTITION BY sale.business_date ORDER BY sale.txn_no
  )::integer AS transaction_rank
  FROM _demo_sale_agg sale
)
SELECT
  transaction.business_date,
  transaction.txn_no,
  bottle.type,
  bottle.unit,
  bottle.unit_price,
  greatest(1, round(bottle.base_qty * calendar.intensity)::integer) AS quantity
FROM ranked_transactions transaction
JOIN _demo_bottle_types bottle ON bottle.seq = transaction.transaction_rank
JOIN _demo_calendar calendar ON calendar.business_date = transaction.business_date;

CREATE TEMP TABLE _demo_credit_customers (
  seq INTEGER PRIMARY KEY, id UUID, name TEXT, credit_limit NUMERIC(12,2)
) ON COMMIT DROP;
INSERT INTO _demo_credit_customers VALUES
  (1, pg_temp.demo_uuid('regal-demo-credit:harbour'), 'Harbour Restaurant', 2500000),
  (2, pg_temp.demo_uuid('regal-demo-credit:north-point'), 'North Point Hotel', 3000000),
  (3, pg_temp.demo_uuid('regal-demo-credit:city-caterers'), 'City Caterers', 2000000);

INSERT INTO public.credit_customers (
  id, name, phone, credit_limit, outstanding_balance, is_active, created_by, created_at, updated_at
)
SELECT customer.id, customer.name, NULL, customer.credit_limit, 0, true,
       context.profile_id, '2026-08-09 10:00:00+05:30', '2026-08-09 10:00:00+05:30'
FROM _demo_credit_customers customer
CROSS JOIN _demo_context context
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE _demo_sale_financials ON COMMIT DROP AS
WITH bottle_totals AS (
  SELECT business_date, txn_no, sum(unit_price * quantity)::numeric(10,2) AS bottle_credit
  FROM _demo_sale_bottles GROUP BY business_date, txn_no
), calculated AS (
  SELECT sale.*,
    coalesce(bottle.bottle_credit, 0)::numeric(10,2) AS bottle_credit,
    CASE WHEN pg_temp.demo_int(sale.business_date::text || ':' || sale.txn_no || ':discount', 1, 100) <= 12
      THEN round(sale.gross_total * pg_temp.demo_int(sale.business_date::text || ':' || sale.txn_no || ':discount-rate', 5, 18) / 1000.0, 2)
      ELSE 0
    END::numeric(10,2) AS discount_amount,
    pg_temp.demo_int(sale.business_date::text || ':' || sale.txn_no || ':method', 1, 100) AS method_roll
  FROM _demo_sale_agg sale
  LEFT JOIN bottle_totals bottle USING (business_date, txn_no)
)
SELECT calculated.*,
  (gross_total - bottle_credit - discount_amount)::numeric(10,2) AS total,
  CASE
    WHEN method_roll >= 97 THEN 'credit'
    WHEN method_roll <= 8 THEN 'split'
    WHEN method_roll <= 80 THEN 'cash'
    WHEN method_roll <= 91 THEN 'seylan'
    ELSE 'dfcc'
  END AS payment_method,
  CASE WHEN method_roll >= 97 THEN (
    SELECT customer.id FROM _demo_credit_customers customer
    WHERE customer.seq = 1 + pg_temp.demo_int(calculated.business_date::text || ':' || calculated.txn_no || ':customer', 0, 2)
  ) END AS credit_customer_id
FROM calculated
WHERE gross_total - bottle_credit - discount_amount > 0;

INSERT INTO public.sale_transactions (
  id, cashier_id, status, total, gross_total, return_total, bottle_credit,
  sale_date, created_at, confirmed_by, confirmed_at, cash_received,
  payment_method, credit_customer_id, kind, discount_amount, is_credit_sale
)
SELECT
  pg_temp.demo_uuid('regal-demo-sale:' || financial.business_date || ':' || financial.txn_no),
  context.profile_id, 'completed', financial.total, financial.gross_total, 0,
  financial.bottle_credit, financial.business_date,
  (financial.business_date::timestamp + time '09:00' + (financial.txn_no * interval '22 minutes')) AT TIME ZONE 'Asia/Colombo',
  context.profile_id,
  (financial.business_date::timestamp + time '09:04' + (financial.txn_no * interval '22 minutes')) AT TIME ZONE 'Asia/Colombo',
  CASE WHEN financial.payment_method = 'cash' THEN ceil(financial.total / 100) * 100 END,
  financial.payment_method, financial.credit_customer_id, 'sale', financial.discount_amount, false
FROM _demo_sale_financials financial
CROSS JOIN _demo_context context
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sale_transaction_items (
  id, transaction_id, product_id, quantity, unit_price, line_type
)
SELECT
  pg_temp.demo_uuid('regal-demo-sale-item:' || line.business_date || ':' || line.txn_no || ':' || line.product_id || ':' || line.occurrence_no),
  pg_temp.demo_uuid('regal-demo-sale:' || line.business_date || ':' || line.txn_no),
  line.product_id, line.quantity, line.unit_price, 'sale'
FROM _demo_sale_lines line
JOIN _demo_sale_financials financial USING (business_date, txn_no)
WHERE line.quantity > 0
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sale_transaction_bottles (
  id, transaction_id, type, unit, unit_price, quantity
)
SELECT
  pg_temp.demo_uuid('regal-demo-sale-bottle:' || bottle.business_date || ':' || bottle.txn_no || ':' || bottle.type),
  pg_temp.demo_uuid('regal-demo-sale:' || bottle.business_date || ':' || bottle.txn_no),
  bottle.type, bottle.unit, bottle.unit_price, bottle.quantity
FROM _demo_sale_bottles bottle
JOIN _demo_sale_financials financial USING (business_date, txn_no)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sale_transaction_payments (id, transaction_id, method, amount)
SELECT
  pg_temp.demo_uuid('regal-demo-payment:' || financial.business_date || ':' || financial.txn_no || ':' || payment.method),
  pg_temp.demo_uuid('regal-demo-sale:' || financial.business_date || ':' || financial.txn_no),
  payment.method,
  payment.amount
FROM _demo_sale_financials financial
CROSS JOIN LATERAL (
  SELECT financial.payment_method AS method, financial.total AS amount
  WHERE financial.payment_method <> 'split'
  UNION ALL
  SELECT 'cash', round(financial.total * 0.62, 2) WHERE financial.payment_method = 'split'
  UNION ALL
  SELECT CASE WHEN financial.method_roll % 2 = 0 THEN 'seylan' ELSE 'dfcc' END,
         financial.total - round(financial.total * 0.62, 2)
  WHERE financial.payment_method = 'split'
) payment
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE _demo_return_lines ON COMMIT DROP AS
WITH return_days AS (
  SELECT calendar.*,
    CASE WHEN calendar.business_date >= DATE '2026-10-18'
      THEN pg_temp.demo_int(calendar.business_date::text || ':return-count', 2, 4)
      ELSE pg_temp.demo_int(calendar.business_date::text || ':return-count', 1, 3)
    END AS item_count
  FROM _demo_calendar calendar
  WHERE pg_temp.demo_int(calendar.business_date::text || ':has-return', 1, 100)
    <= CASE WHEN calendar.business_date >= DATE '2026-10-18' THEN 86 ELSE 55 END
)
SELECT
  day.business_date,
  item_no,
  product.product_id,
  product.price AS unit_price,
  CASE WHEN pg_temp.demo_int(day.business_date::text || ':return-qty:' || item_no, 1, 100) <= 12 THEN 2 ELSE 1 END AS quantity
FROM return_days day
CROSS JOIN LATERAL generate_series(1, day.item_count) item_no
JOIN _demo_product_index product
  ON product.product_no = 1 + pg_temp.demo_int(day.business_date::text || ':return-product:' || item_no, 0, product.product_count - 1);

CREATE TEMP TABLE _demo_return_agg ON COMMIT DROP AS
SELECT business_date, sum(quantity * unit_price)::numeric(10,2) AS refund_total
FROM _demo_return_lines GROUP BY business_date;

INSERT INTO public.sale_transactions (
  id, cashier_id, status, total, gross_total, return_total, bottle_credit,
  sale_date, created_at, confirmed_by, confirmed_at, payment_method, kind, discount_amount, is_credit_sale
)
SELECT pg_temp.demo_uuid('regal-demo-return:' || returned.business_date),
  context.profile_id, 'completed', -returned.refund_total, 0, returned.refund_total, 0,
  returned.business_date,
  (returned.business_date::timestamp + time '18:15') AT TIME ZONE 'Asia/Colombo',
  context.profile_id,
  (returned.business_date::timestamp + time '18:19') AT TIME ZONE 'Asia/Colombo',
  'cash', 'return', 0, false
FROM _demo_return_agg returned CROSS JOIN _demo_context context
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sale_transaction_items (id, transaction_id, product_id, quantity, unit_price, line_type)
SELECT pg_temp.demo_uuid('regal-demo-return-item:' || line.business_date || ':' || line.item_no),
  pg_temp.demo_uuid('regal-demo-return:' || line.business_date),
  line.product_id, line.quantity, line.unit_price, 'return'
FROM _demo_return_lines line ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sale_transaction_payments (id, transaction_id, method, amount)
SELECT pg_temp.demo_uuid('regal-demo-return-payment:' || returned.business_date),
  pg_temp.demo_uuid('regal-demo-return:' || returned.business_date), 'cash', -returned.refund_total
FROM _demo_return_agg returned ON CONFLICT (id) DO NOTHING;

INSERT INTO public.returns (id, product_id, quantity, reason, return_date, created_by, created_at)
SELECT pg_temp.demo_uuid('regal-demo-legacy-return:' || line.business_date || ':' || line.item_no),
  line.product_id, line.quantity,
  CASE line.item_no % 3 WHEN 0 THEN 'Customer exchange' WHEN 1 THEN 'Unopened item returned' ELSE 'Incorrect item selected' END,
  line.business_date, context.user_id,
  (line.business_date::timestamp + time '18:15') AT TIME ZONE 'Asia/Colombo'
FROM _demo_return_lines line CROSS JOIN _demo_context context
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE _demo_counter_bottles ON COMMIT DROP AS
SELECT calendar.business_date, bottle.*,
  greatest(1, round(bottle.base_qty * calendar.intensity * 0.18)::integer) AS quantity
FROM _demo_calendar calendar
JOIN _demo_bottle_types bottle ON bottle.seq <= 3
WHERE pg_temp.demo_int(calendar.business_date::text || ':counter-bottles', 1, 100) <= 34;

INSERT INTO public.sale_transactions (
  id, cashier_id, status, total, gross_total, return_total, bottle_credit,
  sale_date, created_at, confirmed_by, confirmed_at, payment_method, kind, discount_amount, is_credit_sale
)
SELECT pg_temp.demo_uuid('regal-demo-bottle-purchase:' || bottle.business_date),
  context.profile_id, 'completed', -sum(bottle.unit_price * bottle.quantity), 0, 0,
  sum(bottle.unit_price * bottle.quantity), bottle.business_date,
  (bottle.business_date::timestamp + time '14:20') AT TIME ZONE 'Asia/Colombo',
  context.profile_id,
  (bottle.business_date::timestamp + time '14:24') AT TIME ZONE 'Asia/Colombo',
  'cash', 'bottle_purchase', 0, false
FROM _demo_counter_bottles bottle CROSS JOIN _demo_context context
GROUP BY bottle.business_date, context.profile_id
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sale_transaction_bottles (id, transaction_id, type, unit, unit_price, quantity)
SELECT pg_temp.demo_uuid('regal-demo-counter-bottle:' || bottle.business_date || ':' || bottle.type),
  pg_temp.demo_uuid('regal-demo-bottle-purchase:' || bottle.business_date),
  bottle.type, bottle.unit, bottle.unit_price, bottle.quantity
FROM _demo_counter_bottles bottle ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sale_transaction_payments (id, transaction_id, method, amount)
SELECT pg_temp.demo_uuid('regal-demo-counter-payment:' || bottle.business_date),
  pg_temp.demo_uuid('regal-demo-bottle-purchase:' || bottle.business_date),
  'cash', -sum(bottle.unit_price * bottle.quantity)
FROM _demo_counter_bottles bottle
GROUP BY bottle.business_date
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sales (id, product_id, quantity, revenue, sale_date, created_at)
SELECT pg_temp.demo_uuid('regal-demo-legacy-sale:' || item.id),
  item.product_id,
  CASE WHEN item.line_type = 'return' THEN -item.quantity ELSE item.quantity END,
  CASE WHEN item.line_type = 'return' THEN -(item.quantity * item.unit_price) ELSE item.quantity * item.unit_price END,
  transaction.sale_date,
  transaction.confirmed_at
FROM public.sale_transaction_items item
JOIN public.sale_transactions transaction ON transaction.id = item.transaction_id
WHERE transaction.id IN (
  SELECT pg_temp.demo_uuid('regal-demo-sale:' || financial.business_date || ':' || financial.txn_no) FROM _demo_sale_financials financial
  UNION ALL SELECT pg_temp.demo_uuid('regal-demo-return:' || returned.business_date) FROM _demo_return_agg returned
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.purchases (id, product_id, quantity, purchase_date, created_by, created_at)
SELECT pg_temp.demo_uuid('regal-demo-purchase:' || week_start::date || ':' || product.product_id),
  product.product_id,
  greatest(6, round(product.base_daily_qty * (6.5 + pg_temp.demo_int(week_start::text || ':' || product.seq, 0, 30) / 10.0))::integer),
  week_start::date,
  context.user_id,
  (week_start::date::timestamp + time '08:30') AT TIME ZONE 'Asia/Colombo'
FROM generate_series(DATE '2026-08-10', DATE '2026-11-02', INTERVAL '7 days') week_start
CROSS JOIN _demo_products product
CROSS JOIN _demo_context context
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE _demo_damage_rows ON COMMIT DROP AS
SELECT pg_temp.demo_uuid('regal-demo-damage:' || damage_day::date || ':' || product.product_id) AS id,
  product.product_id,
  pg_temp.demo_int(damage_day::text || ':' || product.seq || ':damage-qty', 1, 2) AS quantity,
  CASE product.seq % 3 WHEN 0 THEN 'Bottle damaged during handling' WHEN 1 THEN 'Seal damaged' ELSE 'Stock breakage' END AS reason,
  damage_day::date AS damage_date
FROM generate_series(DATE '2026-08-12', DATE '2026-11-04', INTERVAL '7 days') damage_day
JOIN _demo_products product ON product.seq IN (
  1 + pg_temp.demo_int(damage_day::text || ':damage-a', 0, (SELECT (count(*) - 1)::integer FROM _demo_products)),
  1 + pg_temp.demo_int(damage_day::text || ':damage-b', 0, (SELECT (count(*) - 1)::integer FROM _demo_products))
);

INSERT INTO public.damages (id, product_id, quantity, reason, damage_date, created_by, created_at)
SELECT damage.id, damage.product_id, damage.quantity, damage.reason, damage.damage_date,
  context.user_id,
  (damage.damage_date::timestamp + time '16:40') AT TIME ZONE 'Asia/Colombo'
FROM _demo_damage_rows damage CROSS JOIN _demo_context context
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.other_income_entries (income_date, label, amount, created_at, updated_at, user_id)
SELECT calendar.business_date,
  (ARRAY['Other', 'Delivery Fee', 'Promotional Rebate', 'Scrap Sale'])[
    1 + (entry_no - 1) % 4
  ],
  CASE WHEN calendar.business_date IN (DATE '2026-10-30', DATE '2026-11-08') AND entry_no = 1 THEN 40000
    ELSE (ARRAY[40000, 6500, 18500, 9000])[
      1 + (entry_no - 1) % 4
    ] * (0.85 + pg_temp.demo_int(calendar.business_date::text || ':income:' || entry_no, 0, 30) / 100.0)
  END,
  (calendar.business_date::timestamp + time '11:05' + entry_no * interval '2 hours') AT TIME ZONE 'Asia/Colombo',
  (calendar.business_date::timestamp + time '11:05' + entry_no * interval '2 hours') AT TIME ZONE 'Asia/Colombo',
  context.user_id
FROM _demo_calendar calendar
CROSS JOIN _demo_context context
CROSS JOIN LATERAL generate_series(1,
  CASE WHEN calendar.business_date IN (DATE '2026-10-30', DATE '2026-11-08') THEN 1
    WHEN pg_temp.demo_int(calendar.business_date::text || ':income-count', 1, 100) <= 62 THEN 1 ELSE 0 END
  + CASE WHEN calendar.business_date >= DATE '2026-10-18'
      AND pg_temp.demo_int(calendar.business_date::text || ':income-extra', 1, 100) <= 24 THEN 1 ELSE 0 END
) entry_no
WHERE NOT EXISTS (
  SELECT 1 FROM public.other_income_entries existing
  WHERE existing.created_at = (calendar.business_date::timestamp + time '11:05' + entry_no * interval '2 hours') AT TIME ZONE 'Asia/Colombo'
);

INSERT INTO public.other_expense_entries (expense_date, label, amount, created_at, updated_at, user_id)
SELECT calendar.business_date,
  (ARRAY['Other', 'Labour Charge', 'PEOPLES', 'DFCC', 'Other', 'Liquor', 'Tea', 'HNB'])[
    1 + (entry_no - 1) % 8
  ],
  round(((ARRAY[10000, 300, 150000, 30000, 400000, 17000, 300, 200000])[
    1 + (entry_no - 1) % 8
  ] * CASE WHEN calendar.business_date IN (DATE '2026-10-30', DATE '2026-11-08') THEN 1.0
      ELSE 0.72 + pg_temp.demo_int(calendar.business_date::text || ':expense:' || entry_no, 0, 55) / 100.0 END)::numeric, 2),
  (calendar.business_date::timestamp + time '10:03' + entry_no * interval '95 minutes') AT TIME ZONE 'Asia/Colombo',
  (calendar.business_date::timestamp + time '10:03' + entry_no * interval '95 minutes') AT TIME ZONE 'Asia/Colombo',
  context.user_id
FROM _demo_calendar calendar
CROSS JOIN _demo_context context
CROSS JOIN LATERAL generate_series(1,
  CASE WHEN calendar.business_date IN (DATE '2026-10-30', DATE '2026-11-08') THEN 8
    WHEN calendar.business_date >= DATE '2026-10-18'
    THEN pg_temp.demo_int(calendar.business_date::text || ':expense-count', 4, 8)
    ELSE pg_temp.demo_int(calendar.business_date::text || ':expense-count', 2, 5)
  END
) entry_no
WHERE NOT EXISTS (
  SELECT 1 FROM public.other_expense_entries existing
  WHERE existing.created_at = (calendar.business_date::timestamp + time '10:03' + entry_no * interval '95 minutes') AT TIME ZONE 'Asia/Colombo'
);

INSERT INTO public.bottles (type, unit, price, quantity, date, created_at, updated_at, user_id)
SELECT bottle.type, bottle.unit, bottle.unit_price, sum(bottle.quantity), bottle.business_date,
  (bottle.business_date::timestamp + time '22:30') AT TIME ZONE 'Asia/Colombo',
  (bottle.business_date::timestamp + time '22:30') AT TIME ZONE 'Asia/Colombo',
  context.user_id
FROM (
  SELECT business_date, type, unit, unit_price, quantity FROM _demo_sale_bottles
  UNION ALL
  SELECT business_date, type, unit, unit_price, quantity FROM _demo_counter_bottles
) bottle
CROSS JOIN _demo_context context
WHERE NOT EXISTS (
  SELECT 1 FROM public.bottles existing
  WHERE existing.created_at = (bottle.business_date::timestamp + time '22:30') AT TIME ZONE 'Asia/Colombo'
    AND lower(existing.type) = lower(bottle.type)
)
GROUP BY bottle.business_date, bottle.type, bottle.unit, bottle.unit_price, context.user_id;

INSERT INTO public.credit_ledger_entries (
  id, customer_id, entry_type, amount, balance_after, sale_transaction_id,
  payment_method, payment_breakdown, note, recorded_by, entry_date, created_at
)
SELECT pg_temp.demo_uuid('regal-demo-credit-ledger:' || financial.business_date || ':' || financial.txn_no),
  financial.credit_customer_id, 'sale', financial.total,
  sum(financial.total) OVER (
    PARTITION BY financial.credit_customer_id ORDER BY financial.business_date, financial.txn_no
  ),
  pg_temp.demo_uuid('regal-demo-sale:' || financial.business_date || ':' || financial.txn_no),
  NULL, NULL, 'Regular customer account sale', context.profile_id,
  financial.business_date,
  (financial.business_date::timestamp + time '19:00') AT TIME ZONE 'Asia/Colombo'
FROM _demo_sale_financials financial
CROSS JOIN _demo_context context
WHERE financial.payment_method = 'credit'
ON CONFLICT (id) DO NOTHING;

UPDATE public.credit_customers customer
SET outstanding_balance = ledger.balance,
    updated_at = '2026-11-08 21:00:00+05:30'
FROM (
  SELECT customer_id, sum(CASE WHEN entry_type = 'sale' THEN amount ELSE -amount END) AS balance
  FROM public.credit_ledger_entries
  WHERE customer_id IN (SELECT id FROM _demo_credit_customers)
  GROUP BY customer_id
) ledger
WHERE customer.id = ledger.customer_id;

CREATE TEMP TABLE _demo_stock_sessions ON COMMIT DROP AS
SELECT count_date::date AS update_date,
  pg_temp.demo_uuid('regal-demo-stock-session:' || count_date::date) AS id
FROM generate_series(DATE '2026-08-16', DATE '2026-11-01', INTERVAL '7 days') count_date
UNION ALL
SELECT DATE '2026-11-07', pg_temp.demo_uuid('regal-demo-stock-session:2026-11-07');

INSERT INTO public.stock_count_sessions (
  id, update_date, label, status, created_by, created_at, updated_by, updated_at, approved_by, approved_at
)
SELECT session.id, session.update_date, 'Evening Count', 'approved',
  context.user_id,
  (session.update_date::timestamp + time '21:30') AT TIME ZONE 'Asia/Colombo',
  context.user_id,
  (session.update_date::timestamp + time '21:50') AT TIME ZONE 'Asia/Colombo',
  context.user_id,
  (session.update_date::timestamp + time '22:00') AT TIME ZONE 'Asia/Colombo'
FROM _demo_stock_sessions session CROSS JOIN _demo_context context
ON CONFLICT (id) DO NOTHING;

CREATE TEMP TABLE _demo_stock_movements ON COMMIT DROP AS
SELECT movement.product_id, movement.movement_date,
  sum(movement.quantity_change)::integer AS quantity_change
FROM (
  SELECT purchase.product_id, purchase.purchase_date AS movement_date,
    purchase.quantity AS quantity_change
  FROM public.purchases purchase
  JOIN _demo_products product ON product.product_id = purchase.product_id
  WHERE purchase.id IN (
    SELECT pg_temp.demo_uuid('regal-demo-purchase:' || week_start::date || ':' || product.product_id)
    FROM generate_series(DATE '2026-08-10', DATE '2026-11-02', INTERVAL '7 days') week_start
    CROSS JOIN _demo_products product
  )
  UNION ALL
  SELECT line.product_id, line.business_date, -sum(line.quantity)::integer
  FROM _demo_sale_lines line GROUP BY line.product_id, line.business_date
  UNION ALL
  SELECT line.product_id, line.business_date, sum(line.quantity)::integer
  FROM _demo_return_lines line GROUP BY line.product_id, line.business_date
  UNION ALL
  SELECT damage.product_id, damage.damage_date, -sum(damage.quantity)::integer
  FROM _demo_damage_rows damage GROUP BY damage.product_id, damage.damage_date
) movement
GROUP BY movement.product_id, movement.movement_date;

CREATE INDEX _demo_stock_movements_product_date_idx
  ON _demo_stock_movements (product_id, movement_date);

CREATE TEMP TABLE _demo_stock_levels ON COMMIT DROP AS
SELECT session.id AS session_id, session.update_date, product.product_id,
  greatest(0,
    product.starting_stock
    + coalesce((SELECT sum(movement.quantity_change)
      FROM _demo_stock_movements movement
      WHERE movement.product_id = product.product_id
        AND movement.movement_date <= session.update_date), 0)
  )::integer AS actual_stock
FROM _demo_stock_sessions session CROSS JOIN _demo_products product;

INSERT INTO public.stock_updates (
  id, product_id, previous_stock, actual_stock, update_date, created_by, created_at,
  status, updated_by, updated_at, approved_by, approved_at, session_id
)
SELECT pg_temp.demo_uuid('regal-demo-stock-update:' || level.update_date || ':' || level.product_id),
  level.product_id,
  coalesce(lag(level.actual_stock) OVER (PARTITION BY level.product_id ORDER BY level.update_date), product.starting_stock),
  level.actual_stock, level.update_date, context.user_id,
  (level.update_date::timestamp + time '21:35') AT TIME ZONE 'Asia/Colombo',
  'approved', context.user_id,
  (level.update_date::timestamp + time '21:50') AT TIME ZONE 'Asia/Colombo',
  context.user_id,
  (level.update_date::timestamp + time '22:00') AT TIME ZONE 'Asia/Colombo',
  level.session_id
FROM _demo_stock_levels level
JOIN _demo_products product ON product.product_id = level.product_id
CROSS JOIN _demo_context context
ON CONFLICT (id) DO NOTHING;

UPDATE public.products product
SET current_stock = greatest(0, final_level.actual_stock + coalesce((
      SELECT sum(movement.quantity_change)
      FROM _demo_stock_movements movement
      WHERE movement.product_id = final_level.product_id
        AND movement.movement_date > final_level.update_date
    ), 0))::integer,
    updated_at = '2026-11-08 21:00:00+05:30'
FROM (
  SELECT DISTINCT ON (product_id) product_id, actual_stock, update_date
  FROM _demo_stock_levels ORDER BY product_id, update_date DESC
) final_level
WHERE product.id = final_level.product_id;

INSERT INTO public.business_day_closures (
  business_date, next_business_date, closed_at, closed_by,
  cash_total, seylan_total, dfcc_total, expense_total, other_income_total
)
SELECT calendar.business_date, calendar.business_date + 1,
  (calendar.business_date::timestamp + time '23:05') AT TIME ZONE 'Asia/Colombo',
  context.user_id,
  coalesce(payment.cash_total, 0) + coalesce(income.total, 0) - coalesce(expense.total, 0),
  coalesce(payment.seylan_total, 0), coalesce(payment.dfcc_total, 0),
  coalesce(expense.total, 0), coalesce(income.total, 0)
FROM _demo_calendar calendar CROSS JOIN _demo_context context
LEFT JOIN (
  SELECT transaction.sale_date,
    sum(payment.amount) FILTER (WHERE payment.method = 'cash') AS cash_total,
    sum(payment.amount) FILTER (WHERE payment.method = 'seylan') AS seylan_total,
    sum(payment.amount) FILTER (WHERE payment.method = 'dfcc') AS dfcc_total
  FROM public.sale_transaction_payments payment
  JOIN public.sale_transactions transaction ON transaction.id = payment.transaction_id
  WHERE transaction.created_at >= '2026-08-10 00:00:00+05:30'
    AND transaction.created_at < '2026-11-08 00:00:00+05:30'
  GROUP BY transaction.sale_date
) payment ON payment.sale_date = calendar.business_date
LEFT JOIN (
  SELECT income_date, sum(amount) AS total FROM public.other_income_entries
  WHERE income_date BETWEEN DATE '2026-08-10' AND DATE '2026-11-07' GROUP BY income_date
) income ON income.income_date = calendar.business_date
LEFT JOIN (
  SELECT expense_date, sum(amount) AS total FROM public.other_expense_entries
  WHERE expense_date BETWEEN DATE '2026-08-10' AND DATE '2026-11-07' GROUP BY expense_date
) expense ON expense.expense_date = calendar.business_date
WHERE calendar.business_date < DATE '2026-11-08'
ON CONFLICT (business_date) DO NOTHING;

DO $$
DECLARE
  v_transactions INTEGER;
  v_items INTEGER;
  v_payment_mismatches INTEGER;
  v_recent_average NUMERIC;
BEGIN
  SELECT count(*) INTO v_transactions FROM public.sale_transactions
  WHERE created_at >= '2026-08-10 00:00:00+05:30' AND created_at < '2026-11-09 00:00:00+05:30';
  SELECT count(*) INTO v_items FROM public.sale_transaction_items item
  JOIN public.sale_transactions transaction ON transaction.id = item.transaction_id
  WHERE transaction.created_at >= '2026-08-10 00:00:00+05:30' AND transaction.created_at < '2026-11-09 00:00:00+05:30';
  SELECT count(*) INTO v_payment_mismatches
  FROM public.sale_transactions transaction
  WHERE transaction.created_at >= '2026-08-10 00:00:00+05:30'
    AND transaction.created_at < '2026-11-09 00:00:00+05:30'
    AND transaction.kind IN ('sale', 'return', 'bottle_purchase')
    AND transaction.total <> coalesce((SELECT sum(payment.amount)
      FROM public.sale_transaction_payments payment WHERE payment.transaction_id = transaction.id), 0);
  SELECT avg(daily.gross) INTO v_recent_average FROM (
    SELECT transaction.sale_date, sum(item.quantity * item.unit_price) AS gross
    FROM public.sale_transactions transaction
    JOIN public.sale_transaction_items item ON item.transaction_id = transaction.id AND item.line_type = 'sale'
    WHERE transaction.status = 'completed' AND transaction.sale_date BETWEEN DATE '2026-10-18' AND DATE '2026-11-08'
    GROUP BY transaction.sale_date
  ) daily;

  IF v_payment_mismatches <> 0 THEN
    RAISE EXCEPTION 'Demo seed payment reconciliation failed for % transactions', v_payment_mismatches;
  END IF;
  IF v_transactions < 1500 OR v_items < 10000 THEN
    RAISE EXCEPTION 'Demo seed generated too little history: % transactions, % items', v_transactions, v_items;
  END IF;
  RAISE NOTICE 'Regal demo history ready: % transactions, % items, recent average gross Rs %',
    v_transactions, v_items, round(v_recent_average, 2);
END $$;

COMMIT;
`;

fs.writeFileSync(outputPath, sql, 'utf8');
console.log(JSON.stringify({
  outputPath,
  products: products.length,
  matchedSampleProducts: products.filter((row) => row.sampleQty > 0).length,
  sourceGross,
  scale,
  baselineGross,
}, null, 2));
