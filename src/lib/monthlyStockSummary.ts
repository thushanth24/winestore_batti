import { movementProductNameKey, movementTemplate } from './itemMovementTemplate';
import { arrackLayout, maltLayout } from './monthlyStockLayout';

export const stockClasses = [
  'Malt Liquors', 'Sparkling Wines', 'Other Wine', 'Whisky', 'Brandy', 'Rum',
  'Gin', 'Tequila', 'Rectified Spirits', 'Royal Sake', 'Vodka', 'Arrack',
] as const;
export type StockClass = typeof stockClasses[number];

export const monthlySheetNames = ['MALT', 'ARRACK', 'SUM', 'SUMMARY'] as const;

export const licenceClasses: [string, readonly StockClass[]][] = [
  ['MALT', ['Malt Liquors']], ['SAKE', ['Royal Sake']], ['WINE', ['Sparkling Wines', 'Other Wine']],
  ['SPIRITS', ['Whisky', 'Brandy', 'Rum', 'Gin', 'Tequila', 'Rectified Spirits', 'Vodka']],
  ['ARRACK', ['Arrack']],
];

const categoryClasses: Readonly<Partial<Record<string, StockClass>>> = {
  BEER: 'Malt Liquors', LION: 'Malt Liquors', HEINEKEN: 'Malt Liquors', 'MALT LIQUORS': 'Malt Liquors',
  WINE: 'Other Wine', 'OTHER WINE': 'Other Wine', 'SPARKLING WINE': 'Sparkling Wines', 'SPARKLING WINES': 'Sparkling Wines',
  'RECTIFIED SPIRITS': 'Rectified Spirits', 'ROYAL SAKE': 'Royal Sake',
  WHISKY: 'Whisky', WHISKEY: 'Whisky', WISHKEY: 'Whisky', BRANDY: 'Brandy',
  RUM: 'Rum', GIN: 'Gin', TEQUILA: 'Tequila', VODKA: 'Vodka', SAKE: 'Royal Sake',
  ARRACK: 'Arrack', DCSL: 'Arrack', IDL: 'Arrack', MENDIS: 'Arrack',
  HINGURANA: 'Arrack', RANTHINIGALA: 'Arrack', 'ROCK LAND': 'Arrack',
  UVAGLEN: 'Arrack', PERICEYL: 'Arrack', ROCKLAND: 'Arrack', 'VA DIST': 'Arrack', 'VA DISTILLERIES': 'Arrack',
};

const namedClasses: [RegExp, StockClass][] = [
  [/\bSAKE\b/i, 'Royal Sake'], [/\bRECTIFIED SPIRITS?\b/i, 'Rectified Spirits'],
  [/\b(CHAMPAGNE|PROSECCO|SPARKLING)\b/i, 'Sparkling Wines'], [/\b(WHISK[EY]+|BOURBON|SCOTCH)\b/i, 'Whisky'],
  [/\b(BRANDY|COGNAC)\b/i, 'Brandy'], [/\bVODKA\b/i, 'Vodka'], [/\bTEQUILA\b/i, 'Tequila'],
  [/\bGIN\b/i, 'Gin'], [/\bRUM\b/i, 'Rum'], [/\bBEER\b/i, 'Malt Liquors'],
  [/\bWINE\b/i, 'Other Wine'], [/\bARRACK(?=\b|\d)/i, 'Arrack'],
];

export type StockItem = {
  item_ref: string; description: string; item_group: string;
  main_category?: string | null; volume_ml?: number | null;
  opening: number; received: number; issue: number; transfer: number; adjustment: number; closing: number;
};
// Subcategory names such as QUARTS are reused across beverage types.
const workbookProducts = new Map<string, { group: string; ref: string } | null>();
let workbookGroup = '';
for (const [kind, ref, name] of movementTemplate) {
  if (kind === 'subtotal') continue;
  if (kind === 'group') workbookGroup = name;
  if (kind === 'product') {
    const key = movementProductNameKey(name);
    const previous = workbookProducts.get(key);
    if (previous === undefined) workbookProducts.set(key, { group: workbookGroup, ref });
    else if (previous?.group !== workbookGroup || previous.ref !== ref) workbookProducts.set(key, null);
  }
}

const volumePattern = /(?:^|[^\d.])(\d+(?:\.\d+)?)\s*(ml|cl|l)\b/gi;
const bareBottleVolume = /\b(180|330|375|500|625|700|750|1000)\)?[.\s]*$/;

function bottleVolume(item: StockItem, workbookMatch: boolean, passionPop: boolean) {
  if (typeof item.volume_ml === 'number' && Number.isFinite(item.volume_ml) && item.volume_ml > 0) return item.volume_ml;
  const sizes = new Set([...item.description.matchAll(volumePattern)].map(([, amount, unit]) =>
    Number(amount) * ({ ml: 1, cl: 10, l: 1000 }[unit.toLowerCase()] ?? 0)));
  if (sizes.size) return sizes.size === 1 ? sizes.values().next().value : undefined;
  if (passionPop) return 750;
  if (workbookMatch) return Number(item.description.match(bareBottleVolume)?.[1]) || undefined;
}

type Volume = {
  opening: number; received: number; total: number; sold: number; transfer: number; adjustment: number; closing: number;
};
type Row = Volume & { name: string; ml: number; category: StockClass };
const detailRow = (name: string, ml: number, category: StockClass): Row => ({ name, ml, category, ...empty() });
const empty = (): Volume => ({ opening: 0, received: 0, total: 0, sold: 0, transfer: 0, adjustment: 0, closing: 0 });

function add(target: Volume, source: Volume) {
  target.opening += source.opening;
  target.received += source.received;
  target.total += source.total;
  target.sold += source.sold;
  target.transfer += source.transfer;
  target.adjustment += source.adjustment;
  target.closing += source.closing;
}

export function summarizeMonthlyStock(items: StockItem[]) {
  const malt = maltLayout.map(([name, ml, category]) => detailRow(name, ml, category));
  const arrack = arrackLayout.map(([name, ml]) => detailRow(name, ml, 'Arrack'));
  const additionalMalt = new Map<string, Row>();
  const additionalArrack: Row[] = [];
  const byClass = new Map(stockClasses.map(category => [category, empty()]));
  const skipped: StockItem[] = [];

  for (const item of items) {
    const main = item.main_category?.trim().toUpperCase() ?? '';
    const subcategory = item.item_group.trim().toUpperCase();
    const productKey = movementProductNameKey(item.description);
    const workbookProduct = workbookProducts.get(productKey);
    const workbookCategory = workbookProduct?.group;
    if (main === 'EMPTY' || subcategory === 'EMPTY' || (!categoryClasses[main] && workbookCategory === 'EMPTY')) continue;

    const named = namedClasses.find(([pattern]) => pattern.test(item.description))?.[1];
    // The supplier identifies Passion Pop Original as a 750 ml sparkling wine.
    const passionPop = item.item_ref === 'WS-9311471457325' && productKey === 'passionpop';
    const catalogClass = categoryClasses[main] ?? (workbookCategory ? categoryClasses[workbookCategory] : undefined);
    const sparklingWine = passionPop || (named === 'Sparkling Wines' && catalogClass === 'Other Wine');
    const category = sparklingWine ? 'Sparkling Wines'
      : named === 'Royal Sake' && catalogClass === 'Malt Liquors' ? 'Royal Sake'
      : catalogClass ?? named ?? categoryClasses[subcategory];
    const ml = bottleVolume(item, Boolean(workbookCategory), passionPop);
    const hasStockOrMovement = [item.opening, item.received, item.issue, item.transfer, item.adjustment, item.closing].some(Boolean);
    if (!category || !ml) {
      if (hasStockOrMovement) skipped.push(item);
      continue;
    }
    if (!hasStockOrMovement) continue;

    // Accumulate millilitres to keep totals exact before displaying litres.
    const row = {
      name: category === 'Arrack' ? item.description.replace(/\s*\(?(?:\d+(?:\.\d+)?)\s*(?:ml|cl|l)\)?[.\s]*$/i, '').trim() : category,
      ml, category, opening: item.opening * ml, received: item.received * ml,
      total: (item.opening + item.received) * ml, sold: -item.issue * ml,
      transfer: item.transfer * ml, adjustment: item.adjustment * ml, closing: item.closing * ml,
    };
    const classTotal = byClass.get(category);
    if (classTotal) add(classTotal, row);
    if (category === 'Arrack') {
      const byReference = workbookProduct && arrackLayout.findIndex(([, size, ref]) => size === ml && ref === workbookProduct.ref);
      const byName = arrackLayout.flatMap(([name, size], index) =>
        size === ml && movementProductNameKey(name) === movementProductNameKey(row.name) ? [index] : []);
      const index = typeof byReference === 'number' && byReference >= 0 ? byReference : byName.length === 1 ? byName[0] : -1;
      if (index >= 0) add(arrack[index], row);
      else additionalArrack.push(row);
    } else {
      const existing = malt.find(entry => entry.category === category && entry.ml === ml);
      if (existing) add(existing, row);
      else {
        const key = `${category}/${ml}`;
        const extra = additionalMalt.get(key) ?? detailRow(category.toUpperCase(), ml, category);
        add(extra, row);
        additionalMalt.set(key, extra);
      }
    }
  }
  malt.push(...[...additionalMalt.values()].sort((a, b) =>
    stockClasses.indexOf(a.category) - stockClasses.indexOf(b.category) || b.ml - a.ml));
  arrack.push(...additionalArrack.sort((a, b) => a.name.localeCompare(b.name) || b.ml - a.ml));

  function detail(rows: Row[], heading: string, sizeHeading: string, totalLabel: string) {
    const totals = empty();
    for (const row of rows) add(totals, row);
    const hasTransfer = rows.some(row => row.transfer !== 0);
    const hasAdjustment = rows.some(row => row.adjustment !== 0);
    const extraHeadings = [...(hasTransfer ? ['Transfer'] : []), ...(hasAdjustment ? ['Adjustment'] : [])];
    const quantities = (row: Volume) => [
      row.opening / 1000, row.received / 1000, row.total / 1000, row.sold / 1000, row.closing / 1000,
      ...(hasTransfer ? [(row.transfer ? -row.transfer : 0) / 1000] : []), ...(hasAdjustment ? [row.adjustment / 1000] : []),
    ];
    return [
      [heading, sizeHeading, 'In Hand', 'Received', 'Total', 'Sold', 'Balance', ...extraHeadings],
      ...rows.map(row => [row.name, `${row.ml}ML`, ...quantities(row)]),
      [totalLabel, '', ...quantities(totals)],
    ];
  }
  const classRow = (label: string, field: keyof Volume) => [label, ...stockClasses.map(category => {
    const ml = byClass.get(category)?.[field] ?? 0;
    return field === 'transfer' && ml ? -ml / 1000 : ml / 1000;
  })];
  const sheets = {
    MALT: detail(malt, 'NAME OF ITEM', 'QUANTITY', 'TOTAL'),
    ARRACK: detail(arrack, 'Kind of Arrack', 'ml', 'Grand Total'),
    SUM: [
      ['Particulars', ...stockClasses],
      classRow('In hand at the beginning of the month', 'opening'),
      classRow('Received during the month', 'received'),
      classRow('Transfer to branches', 'transfer'),
      ['Sold to license Dealers', ...stockClasses.map(() => 0)],
      classRow('Sold to General Public', 'sold'),
      classRow('Balance', 'closing'),
      classRow('Sold Grand Total', 'sold'),
      ...(malt.concat(arrack).some(row => row.adjustment) ? [classRow('Stock adjustments', 'adjustment')] : []),
    ],
    SUMMARY: [
      ['Types of License', ...licenceClasses.flatMap(([label]) => [label, ''])],
      ['', ...licenceClasses.flatMap(() => ['Received', 'Sold'])],
      ['F.L 4 & A.F.L 3', ...licenceClasses.flatMap(([, categories]) => {
        const sum = empty();
        for (const category of categories) {
          const value = byClass.get(category);
          if (value) add(sum, value);
        }
        return [sum.received / 1000, sum.sold / 1000];
      })],
      ['Name', '.......................................................'],
      ['Signature', '.......................................................'],
      ['Date', '.......................................................'],
    ],
  };
  return { sheets, skipped, malt, arrack };
}

export type MonthlyStockReport = ReturnType<typeof summarizeMonthlyStock> & {
  from: string; to: string; partial: boolean;
};
