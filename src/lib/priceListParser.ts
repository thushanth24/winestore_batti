import * as XLSX from 'xlsx';

// Parser for supplier price list Excel files. Two layouts are supported, and can
// even be mixed in one sheet:
//
//  1. Colon format:  Item = "CATEGORY:Product Name"  (category embedded per row)
//  2. Plain format:  Item = "Product Name"; a row with no Description and no
//     price is a category section header for the rows below it.
//
// A header row naming the "Item" / "Description" / "Price" columns is used when
// present; otherwise columns are inferred from the data.

export interface ParsedPriceRow {
  category: string;
  name: string;
  price: number;
}

export interface ParsedPriceList {
  rows: ParsedPriceRow[];
  skipped: string[];
}

const isNumericCell = (v: unknown) =>
  (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v));

// Parses one sheet; returns null when the sheet doesn't look like a price list.
function parseSheet(raw: any[][]): ParsedPriceList | null {
  // Locate the header row and the column positions from it, when one exists.
  let headerIdx = -1;
  let itemCol = -1;
  let descCol = -1;
  let priceCol = -1;
  for (let i = 0; i < Math.min(raw.length, 20); i++) {
    const cells = (raw[i] || []).map((c) => (typeof c === 'string' ? c.trim().toLowerCase() : ''));
    const it = cells.indexOf('item');
    const pr = cells.indexOf('price');
    if (it !== -1 && pr !== -1) {
      headerIdx = i;
      itemCol = it;
      priceCol = pr;
      descCol = cells.indexOf('description');
      break;
    }
  }

  // No header row: infer the columns from the data. The item column is the text
  // column with the most non-empty cells (preferring one with "CATEGORY:Name"
  // values), the description column is the next text-heavy column, and the price
  // column is the most numeric one.
  if (headerIdx === -1) {
    const sample = raw.slice(0, 60);
    const width = Math.max(0, ...sample.map((r) => (r ? r.length : 0)));
    if (width === 0) return null;
    const stringCounts = new Array(width).fill(0);
    const colonCounts = new Array(width).fill(0);
    const numberCounts = new Array(width).fill(0);
    for (const row of sample) {
      if (!row) continue;
      for (let c = 0; c < width; c++) {
        const v = row[c];
        if (typeof v === 'string' && v.trim() !== '' && !isNumericCell(v)) {
          stringCounts[c]++;
          if (v.includes(':')) colonCounts[c]++;
        }
        if (isNumericCell(v)) numberCounts[c]++;
      }
    }
    itemCol = colonCounts.indexOf(Math.max(...colonCounts));
    if (itemCol === -1 || colonCounts[itemCol] === 0) {
      // No colon-style column; fall back to the most text-heavy column.
      itemCol = stringCounts.indexOf(Math.max(...stringCounts));
      if (itemCol === -1 || stringCounts[itemCol] === 0) return null;
    }
    numberCounts[itemCol] = -1;
    priceCol = numberCounts.indexOf(Math.max(...numberCounts));
    if (priceCol === -1 || numberCounts[priceCol] <= 0) return null;
    stringCounts[itemCol] = -1;
    stringCounts[priceCol] = -1;
    descCol = stringCounts.indexOf(Math.max(...stringCounts));
    if (descCol !== -1 && stringCounts[descCol] === 0) descCol = -1;
  }

  const rows: ParsedPriceRow[] = [];
  const skipped: string[] = [];
  let currentCategory = 'Uncategorized';
  for (let i = headerIdx + 1; i < raw.length; i++) {
    const row = raw[i] || [];
    const item = row[itemCol];
    if (typeof item !== 'string' || !item.trim()) continue;

    const rawPrice = row[priceCol];
    const hasPrice = isNumericCell(rawPrice);
    const isBlankPrice = rawPrice == null || (typeof rawPrice === 'string' && rawPrice.trim() === '');
    const desc = descCol !== -1 ? row[descCol] : undefined;
    const hasDesc = typeof desc === 'string' && desc.trim() !== '';

    let category: string;
    let name: string;
    if (item.includes(':')) {
      // Colon format: category embedded in the item cell.
      const idx = item.indexOf(':');
      category = item.slice(0, idx).trim() || currentCategory;
      name = item.slice(idx + 1).trim();
      if (!name) {
        currentCategory = category;
        continue;
      }
    } else if (!hasDesc && isBlankPrice) {
      // Plain format: a row with no description and no price is a category header.
      currentCategory = item.trim();
      continue;
    } else {
      category = currentCategory;
      name = item.trim();
    }

    const price = Number(rawPrice);
    if (!hasPrice || price <= 0 || price >= 10_000_000_000 || Number(price.toFixed(2)) !== price) {
      skipped.push(`Row ${i + 1}: "${name}" has no valid price`);
      continue;
    }
    rows.push({ category, name, price });
  }
  return rows.length > 0 ? { rows, skipped } : null;
}

export function parsePriceList(data: ArrayBuffer): ParsedPriceList {
  // A 0-byte read usually means the file is locked by Excel on Windows.
  if (data.byteLength === 0) {
    throw new Error('The file could not be read. If it is open in Excel, close it and upload again.');
  }
  // XLSX's "array" type expects a byte array, not a bare ArrayBuffer.
  const wb = XLSX.read(new Uint8Array(data), { type: 'array' });

  // Try every sheet and use the one that yields the most products, so extra
  // summary/cover sheets in the workbook don't break the import.
  let best: ParsedPriceList | null = null;
  const sheetInfo: string[] = [];
  for (const name of wb.SheetNames) {
    const raw = XLSX.utils.sheet_to_json<any[]>(wb.Sheets[name], { header: 1 });
    sheetInfo.push(`"${name}" (${raw.length} rows)`);
    const parsed = parseSheet(raw);
    if (parsed && (!best || parsed.rows.length > best.rows.length)) best = parsed;
  }
  if (!best) {
    throw new Error(
      `No sheet matched the price list format (product rows with a price column). Sheets found: ${sheetInfo.join(', ')}.`
    );
  }
  return best;
}
