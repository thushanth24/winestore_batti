const XLSX = require('xlsx');

(async () => {

const projectRef = process.env.SUPABASE_PROJECT_REF;
const accessToken = process.env.SUPABASE_ACCESS_TOKEN;
if (!projectRef || !accessToken) throw new Error('SUPABASE_PROJECT_REF and SUPABASE_ACCESS_TOKEN are required');

const priceBook = XLSX.readFile('../apps/businesses/regal-wine/web/price list 17.xlsx');
const stockBook = XLSX.readFile('../apps/businesses/regal-wine/web/public/Regal_Wine_Stores_Stock_Status.xlsx');
const priceRows = XLSX.utils.sheet_to_json(priceBook.Sheets[priceBook.SheetNames[0]], { header: 1 }).slice(1);
const stockRows = XLSX.utils.sheet_to_json(stockBook.Sheets[stockBook.SheetNames[0]], { header: 1 }).slice(1);

const escapeSql = (value) => String(value ?? '').replaceAll("'", "''");
const stock = new Map(stockRows.map((row) => [`${row[0]}:${row[1]}`, Number(row[2]) || 0]));
const categories = [...new Set(priceRows.map((row) => String(row[1] ?? '').split(':')[0]).filter(Boolean))];
const statements = categories.map((category) => `
INSERT INTO public.categories (name)
SELECT '${escapeSql(category)}'
WHERE NOT EXISTS (SELECT 1 FROM public.categories WHERE lower(name) = lower('${escapeSql(category)}'));`);

let productNumber = 0;
for (const row of priceRows) {
  const itemKey = String(row[1] ?? '');
  const price = Number(row[3]) || 0;
  if (!itemKey.includes(':') || price <= 0) continue;
  const category = itemKey.split(':')[0];
  const name = String(row[2] ?? itemKey.split(':').slice(1).join(':'));
  const sku = `WS-${String(++productNumber).padStart(4, '0')}`;
  const quantity = Math.max(0, Math.trunc(stock.get(`${category}:${name}`) ?? 0));
  statements.push(`
INSERT INTO public.products (name, sku, price, current_stock, category_id)
SELECT '${escapeSql(name)}', '${sku}', ${price.toFixed(2)}, ${quantity}, c.id
FROM public.categories c
WHERE lower(c.name) = lower('${escapeSql(category)}')
  AND NOT EXISTS (SELECT 1 FROM public.products WHERE sku = '${sku}');`);
}

const response = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/query`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: statements.join('\n') }),
});
if (!response.ok) throw new Error(`Supabase query failed: ${response.status} ${await response.text()}`);

const verify = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/query`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: "select (select count(*) from public.categories) as categories, (select count(*) from public.products) as products" }),
});
console.log(JSON.stringify(await verify.json()));
})();
