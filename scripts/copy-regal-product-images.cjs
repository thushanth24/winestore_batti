const fs = require('node:fs');
const path = require('node:path');

const sourceProject = 'qrgtzbadppneiutjmotb';
const targetProject = 'sgvmpuefrbdcqgwecrug';
const sourceToken = process.env.REGAL_SOURCE_ACCESS_TOKEN;
const adminPin = process.env.WINESTORE_ADMIN_PIN;
const apply = process.argv.includes('--apply');

if (!sourceToken) throw new Error('REGAL_SOURCE_ACCESS_TOKEN is required');
if (apply && !adminPin) throw new Error('WINESTORE_ADMIN_PIN is required when applying');

const localEnv = Object.fromEntries(
  fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => { const position = line.indexOf('='); return [line.slice(0, position), line.slice(position + 1).trim()]; }),
);
const targetUrl = `https://${targetProject}.supabase.co`;
if (localEnv.VITE_SUPABASE_URL !== targetUrl || !localEnv.VITE_SUPABASE_ANON_KEY) {
  throw new Error('The local frontend must be configured for the expected WineStore project');
}

const normalize = (value) => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
const keyFor = (row) => `${normalize(row.category)}|${normalize(row.name)}`;

async function readSourceProducts() {
  const query = `select p.id, p.name, p.sku, p.price, p.image_url, c.name as category
    from public.products p left join public.categories c on c.id = p.category_id
    where nullif(p.image_url, '') is not null order by p.id`;
  const response = await fetch(`https://api.supabase.com/v1/projects/${sourceProject}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${sourceToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  if (!response.ok) throw new Error(`Source read failed (${response.status})`);
  return response.json();
}

async function loginToTarget() {
  const response = await fetch(`${targetUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: localEnv.VITE_SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@winestore.app', password: adminPin }),
  });
  if (!response.ok) throw new Error(`WineStore admin login failed (${response.status})`);
  return (await response.json()).access_token;
}

async function readTargetProducts(headers) {
  const rows = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const response = await fetch(`${targetUrl}/rest/v1/products?select=id,name,sku,price,image_url,categories(name)&order=id&offset=${offset}&limit=${pageSize}`, { headers });
    if (!response.ok) throw new Error(`Target product read failed (${response.status})`);
    const batch = await response.json();
    rows.push(...batch.map((row) => ({ ...row, category: row.categories?.name ?? null })));
    if (batch.length < pageSize) break;
  }
  return rows;
}

async function main() {
  const source = await readSourceProducts();
  const session = await loginToTarget();
  const headers = { apikey: localEnv.VITE_SUPABASE_ANON_KEY, Authorization: `Bearer ${session}` };
  const target = await readTargetProducts(headers);
  const byName = new Map();
  for (const product of target) {
    const key = keyFor(product);
    byName.set(key, [...(byName.get(key) || []), product]);
  }

  const matches = [];
  const unmatched = [];
  for (const product of source) {
    if (!product.image_url.startsWith(`https://${sourceProject}.supabase.co/storage/v1/object/public/bar-products/`)) continue;
    // The first ACME item was renamed after its photo was uploaded.
    const alias = product.sku === 'IMP-MRRERH2W-001' && normalize(product.category) === 'acme'
      ? 'acme|arrack 180ml'
      : null;
    const candidates = byName.get(alias || keyFor(product)) || [];
    if (alias && (candidates.length !== 1 || Number(candidates[0].price) !== Number(product.price))) {
      unmatched.push({ source: product.name, category: product.category, price: product.price, reason: 'alias price mismatch' });
      continue;
    }
    if (candidates.length !== 1) {
      unmatched.push({ source: product.name, category: product.category, price: product.price, reason: candidates.length ? 'ambiguous' : 'no exact match' });
      continue;
    }
    if (candidates[0].image_url) continue;
    matches.push({ source: product, target: candidates[0] });
  }
  console.log(JSON.stringify({ sourceImages: source.length, targetProducts: target.length, readyToCopy: matches.length, unmatched }, null, 2));
  if (!apply) return;

  let copied = 0;
  const failures = [];
  for (const { source: product, target: destination } of matches) {
    try {
      const image = new URL(product.image_url);
      const filename = image.pathname.split('/').pop();
      if (!filename || !/^[a-zA-Z0-9._-]+$/.test(filename)) throw new Error('Unexpected source image name');
      const objectPath = `regal-catalog/${filename}`;
      const publicUrl = `${targetUrl}/storage/v1/object/public/bar-products/${objectPath}`;
      const imageResponse = await fetch(image);
      if (!imageResponse.ok) throw new Error(`Image download failed (${imageResponse.status})`);
      const imageBytes = await imageResponse.arrayBuffer();
      const upload = await fetch(`${targetUrl}/storage/v1/object/bar-products/${objectPath}`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': imageResponse.headers.get('content-type') || 'image/jpeg' },
        body: imageBytes,
      });
      if (!upload.ok && upload.status !== 409) throw new Error(`Target upload failed (${upload.status})`);
      if (upload.status === 409) {
        const existing = await fetch(publicUrl);
        if (!existing.ok || Buffer.compare(Buffer.from(await existing.arrayBuffer()), Buffer.from(imageBytes)) !== 0) {
          throw new Error('Existing target object differs from source');
        }
      }
      const update = await fetch(`${targetUrl}/rest/v1/products?id=eq.${destination.id}&image_url=is.null`, {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify({ image_url: publicUrl }),
      });
      if (!update.ok) throw new Error(`Target product update failed (${update.status})`);
      if ((await update.json()).length !== 1) throw new Error('Target product was not updated');
      copied += 1;
    } catch (error) {
      failures.push({ source: product.name, category: product.category, error: error.message });
    }
  }
  console.log(JSON.stringify({ copied, failures }, null, 2));
  if (failures.length) process.exitCode = 1;
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
