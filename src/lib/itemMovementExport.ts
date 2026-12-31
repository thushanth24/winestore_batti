import { downloadReportTablePdf } from './reportTablePdf';
import { reportHeaderBand, saveReportWorkbook, type ReportRowStyle } from './reportWorkbookStyle';
import { movementProductNameKey, movementTemplate } from './itemMovementTemplate';
import { productVolumeMl } from './productVolume';

export const quantityColumns = [
  ['last_received', 'Last Rec'],
  ['opening', 'Op Balance'],
  ['received', 'Received'],
  ['issue', 'Issue'],
  ['transfer', 'Transfer'],
  ['adjustment', 'Adjustment'],
  ['closing', 'Closing'],
] as const;

type Quantity = typeof quantityColumns[number][0];
export type ItemMovement = Record<Quantity, number> & {
  id: string;
  item_ref: string;
  description: string;
  packing: string;
  item_group: string;
  volume_ml?: number | null;
};

export const itemMovementHeaders = ['Item Ref', 'Description', 'Packing', ...quantityColumns.flatMap(([, label]) => [label, `${label} (L)`])];
const title = 'Item Movement Report By Group';
const shop = 'New Palace Liquor Shop';
const quantityHeaders = ['', '', '', ...quantityColumns.flatMap(() => ['Quantity', 'Volume (L)'])];

function movementValues(item: ItemMovement, workbookMatch: boolean) {
  const passionPop = item.item_ref === 'WS-9311471457325' && movementProductNameKey(item.description) === 'passionpop';
  const ml = ['BAG-50', 'BOX'].includes(item.item_ref) ? 0 : productVolumeMl(item, workbookMatch, passionPop ? 750 : undefined);
  return quantityColumns.flatMap(([key]) => {
    const quantity = item[key];
    const volume = ml === undefined ? null : quantity * ml;
    return [quantity, quantity === 0 ? 0 : volume];
  });
}

function addMovementValues(balance: (number | null)[], values: (number | null)[]) {
  values.forEach((value, index) => {
    balance[index] = balance[index] === null || value === null ? null : balance[index] + value;
  });
}

// Known catalog spellings for workbook references that do not share the same name.
const catalogAliases: Readonly<Record<string, readonly string[]>> = {
  '001': ['DCSL Extra Special Arrack 750ml'],
  '002': ['DCSL Extra Special Arrack 375ml', 'Dcsl Extra Spcial Arrack 375ml'],
  '003': ['DCSL Extra Special Arrack 180ml'],
  '010': ['DD Arrack 750ml'],
  '011': ['DD Arrack 375ml'],
  '0111': ['DD Arrack 180ml'],
  '015': ['DCSL White Lable 750ml'],
  '016': ['DCSL White Lable 375ml'],
  '017': ['DCSL White Lable 180ml'],
  '021': ['Black Opal 750ml'],
  '022': ['Black Opal 375ml'],
  '023': ['Black Opal 180ml'],
  '036': ['Blue Shapire 750ml'],
  '037': ['Blue Shapire 375ml'],
  '038': ['Blue Shapire 180ml'],
  '05392': ['Power Arrack 750ml'],
  '05393': ['Power Arrack 375ml'],
  '05394': ['Power Arrack 180ml'],
  '0704': ['Governor Choice 750ml'],
  '0705': ['Governor Choice 375ml'],
  '07051': ['Governor Choice 180ml'],
  '0773': ['Guiness 625ml'],
  '0844': ['Guiness 500ml'],
  '0921': ['DCSL Larger Can 500ml'],
  '0922': ['DCSL Strong Can 500ml'],
  '09221': ['Aliya Larger Can 500ml'],
  '09222': ['Aliya Strong Can 500ml'],
  '09632': ['Bison Breeze Can 500ml'],
  '09633': ['Heiniken 500ml'],
  '09642': ['Heinekan 625ml'],
  '09992': ['Aliya Larger Can 330ml'],
  '01000': ['VA Whiskey 750ml'],
  '01001': ['Tillsider Whiskey 750ml'],
  '01010': ['VA Whiskey 375ml'],
  '01033': ['Galerie Premium Brandy 750ml'],
  '01075': ['Ascot Regal Elder Flower 750ml'],
  '01131': ['Smirnoff Vodka 750ml', 'Smirn off Vodka 750ml'],
};

type ExportRow = {
  kind: 'group' | 'subgroup' | 'product' | 'subtotal' | 'total';
  cells: (string | number | null)[];
};

export function buildItemMovementExport(items: ItemMovement[]) {
  const templateProducts = movementTemplate.filter(row => row[0] === 'product');
  const templateKeys = templateProducts.map(([, ref, name]) => ({ ref, name: movementProductNameKey(name) }));
  const catalog = items.map(item => ({
    item,
    ref: item.item_ref.trim().toLowerCase(),
    name: movementProductNameKey(item.description),
  }));
  const matched = new Map<number, ItemMovement>();
  const used = new Set<string>();

  // Resolve exact reference/name pairs first. Then accept only unique references,
  // unique names, or known aliases. Each live item can populate one workbook row.
  function match(find: (key: typeof templateKeys[number]) => typeof catalog) {
    const candidates = new Map<number, ItemMovement>();
    const counts = new Map<string, number>();
    for (const [index, key] of templateKeys.entries()) {
      if (matched.has(index)) continue;
      const [candidate, ambiguous] = find(key);
      if (!candidate || ambiguous || used.has(candidate.item.id)) continue;
      candidates.set(index, candidate.item);
      counts.set(candidate.item.id, (counts.get(candidate.item.id) ?? 0) + 1);
    }
    for (const [index, item] of candidates) {
      if (counts.get(item.id) !== 1) continue;
      matched.set(index, item);
      used.add(item.id);
    }
  }

  match(key => catalog.filter(row => row.ref === key.ref && row.name === key.name));
  match(key => templateKeys.filter(row => row.name === key.name).length === 1
    ? catalog.filter(row => row.name === key.name) : []);
  match(key => templateKeys.filter(row => row.ref === key.ref).length === 1
    ? catalog.filter(row => row.ref === key.ref) : []);
  match(key => {
    const aliases = catalogAliases[key.ref]?.map(movementProductNameKey);
    if (!aliases || templateKeys.filter(row => row.ref === key.ref).length !== 1) return [];
    return catalog.filter(row => aliases.includes(row.name));
  });

  const totals: (number | null)[] = quantityColumns.flatMap(() => [0, 0]);
  const subtotals: { start: number; quantities: (number | null)[] }[] = [];
  const rows: ExportRow[] = [];
  let productIndex = 0;
  for (const row of movementTemplate) {
    const [kind, ref, name] = row;
    if (kind === 'subtotal') {
      const subtotal = subtotals.pop()!;
      if (rows.length === subtotal.start + 1) rows.pop();
      else rows.push({ kind, cells: ['Subtotal', rows[subtotal.start].cells[1], '', ...subtotal.quantities] });
      continue;
    }
    if (kind === 'group' || kind === 'subgroup') {
      subtotals.push({ start: rows.length, quantities: quantityColumns.flatMap(() => [0, 0]) });
      rows.push({ kind, cells: [ref, name] });
      continue;
    }

    const item = matched.get(productIndex++);
    if (!item) continue;
    const values = movementValues(item, true);
    for (const balance of [totals, ...subtotals.map(subtotal => subtotal.quantities)]) {
      addMovementValues(balance, values);
    }
    rows.push({ kind, cells: [ref, name, 'PCS', ...values] });
  }
  const remaining = items.filter(item => !used.has(item.id)).sort((a, b) =>
    a.item_group.localeCompare(b.item_group) || a.description.localeCompare(b.description)
      || a.item_ref.localeCompare(b.item_ref) || a.id.localeCompare(b.id));
  const remainingGroups = new Map<string, ItemMovement[]>();
  for (const item of remaining) {
    const group = item.item_group || 'Uncategorized';
    const groupItems = remainingGroups.get(group) ?? [];
    groupItems.push(item);
    remainingGroups.set(group, groupItems);
  }
  for (const [group, groupItems] of remainingGroups) {
    rows.push({ kind: 'group', cells: ['', group] });
    const subtotal: (number | null)[] = quantityColumns.flatMap(() => [0, 0]);
    for (const item of groupItems) {
      const values = movementValues(item, false);
      addMovementValues(totals, values);
      addMovementValues(subtotal, values);
      rows.push({ kind: 'product', cells: [item.item_ref, item.description, item.packing, ...values] });
    }
    rows.push({ kind: 'subtotal', cells: ['Subtotal', group, '', ...subtotal] });
  }
  rows.push({ kind: 'total', cells: ['Total', '', '', ...totals] });
  const missingVolumes = rows.filter(row => row.kind === 'product' && row.cells.includes(null)).length;
  // Accumulate millilitres before converting product rows and totals to litres.
  for (const row of rows) {
    for (let column = 4; column < row.cells.length; column += 2) {
      const value = row.cells[column];
      if (typeof value === 'number') row.cells[column] = Number((value / 1000).toFixed(6));
    }
  }
  const notes = missingVolumes ? [`Product sizes are missing for ${missingVolumes} products. Their volumes and affected volume totals are unavailable.`] : [];
  return { rows, notes };
}

export async function downloadItemMovementReport(
  format: 'xlsx' | 'pdf', from: string, to: string, items: ItemMovement[],
) {
  const { rows, notes } = buildItemMovementExport(items);
  const filename = `item-movement-${from}-to-${to}`;
  const groups = [{ label: 'Product', span: 3 }, ...quantityColumns.map(([, label]) => ({ label, span: 2 }))];
  const headers = ['Item Ref', 'Description', 'Packing', ...quantityHeaders.slice(3)];
  if (format === 'xlsx') {
    const xlsx = await import('xlsx');
    const band = reportHeaderBand(groups, 6);
    const sheet = xlsx.utils.aoa_to_sheet([
      [shop], [title], [], ['Location', 'All'], ['Date', from, 'To', to], [],
      band.cells, headers, ...rows.map(row => row.cells), [], ...notes.map(note => [note]),
    ]);
    sheet['!cols'] = [{ wch: 14 }, { wch: 58 }, { wch: 12 }, ...quantityColumns.flatMap(() => [{ wch: 14 }, { wch: 16 }])];
    const merge = (r: number, c: number, endColumn: number) => ({ s: { r, c }, e: { r, c: endColumn } });
    sheet['!merges'] = [
      merge(0, 0, itemMovementHeaders.length - 1), merge(1, 0, itemMovementHeaders.length - 1),
      ...band.merges,
      ...rows.flatMap(({ kind }, i) => kind === 'group' || kind === 'subgroup' ? [merge(i + 8, 1, itemMovementHeaders.length - 1)] : []),
      ...notes.map((_, i) => merge(rows.length + 9 + i, 0, itemMovementHeaders.length - 1)),
    ];
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, sheet, 'Item Movement');
    const styles: Record<number, ReportRowStyle> = { 1: 'note', 2: 'title', 4: 'note', 5: 'note', 7: 'band' };
    sheet['!rows'] = [{ hpt: 19 }, { hpt: 28 }, { hpt: 7 }, { hpt: 18 }, { hpt: 18 }, { hpt: 7 }, { hpt: 26 }, { hpt: 19 }];
    rows.forEach((row, i) => {
      if (row.kind !== 'product') styles[i + 9] = row.kind === 'total' ? 'total' : 'section';
      for (const [column, value] of row.cells.entries()) {
        if (typeof value === 'number') sheet[xlsx.utils.encode_cell({ r: i + 8, c: column })].z = column % 2 === 1 ? '#,##0' : '#,##0.######';
      }
    });
    notes.forEach((_, i) => { styles[rows.length + 10 + i] = 'note'; });
    saveReportWorkbook(xlsx, workbook, filename + '.xlsx', [{ printHeaderFrom: 7, headerRow: 8, freezeColumns: 3, paperSize: 8, rows: styles }]);
    return;
  }

  const numberFormat = new Intl.NumberFormat('en-LK', { maximumFractionDigits: 6 });
  await downloadReportTablePdf({
    title, shop, from, to, filename, paper: 'a3', textColumns: 3, fontSize: 8, units: 'Pieces and litres',
    headers, columnGroups: groups,
    widths: [22, 67, 18, ...quantityColumns.flatMap(([key]) => [key === 'opening' || key === 'adjustment' ? 22 : 19, 21])],
    notes: ['All locations', ...notes],
    rows: rows.map(row => ({
      style: row.kind === 'product' ? 'detail' : row.kind,
      cells: row.cells.map(value => typeof value === 'number' ? numberFormat.format(value) : value ?? '-'),
    })),
  });
}
