export const stockClasses = [
  'Malt Liquors', 'Sparkling Wines', 'Other Wine', 'Whisky', 'Brandy', 'Rum',
  'Gin', 'Tequila', 'Rectified Spirits', 'Royal Sake', 'Vodka', 'Arrack',
] as const;
export type StockClass = typeof stockClasses[number];

export const licenceClasses: [string, readonly StockClass[]][] = [
  ['Malt', ['Malt Liquors']], ['Sake', ['Royal Sake']], ['Wine', ['Sparkling Wines', 'Other Wine']],
  ['Spirits', ['Whisky', 'Brandy', 'Rum', 'Gin', 'Tequila', 'Rectified Spirits', 'Vodka']],
  ['Arrack', ['Arrack']],
];

const categoryClasses: Record<string, StockClass> = {
  BEER: 'Malt Liquors', HEINEKEN: 'Malt Liquors', WINE: 'Other Wine',
  WHISKY: 'Whisky', WHISKEY: 'Whisky', WISHKEY: 'Whisky', BRANDY: 'Brandy',
  RUM: 'Rum', GIN: 'Gin', TEQUILA: 'Tequila', VODKA: 'Vodka', SAKE: 'Royal Sake',
  ARRACK: 'Arrack', DCSL: 'Arrack', IDL: 'Arrack', MENDIS: 'Arrack',
  HINGURANA: 'Arrack', RANTHINIGALA: 'Arrack', 'ROCK LAND': 'Arrack',
  UVAGLEN: 'Arrack', 'VA DISTILLERIES': 'Arrack',
};

const namedClasses: [RegExp, StockClass][] = [
  [/\bSAKE\b/i, 'Royal Sake'], [/\bRECTIFIED SPIRITS?\b/i, 'Rectified Spirits'],
  [/\b(CHAMPAGNE|PROSECCO|SPARKLING)\b/i, 'Sparkling Wines'], [/\b(WHISK[EY]+|BOURBON)\b/i, 'Whisky'],
  [/\bBRANDY\b/i, 'Brandy'], [/\bVODKA\b/i, 'Vodka'], [/\bTEQUILA\b/i, 'Tequila'],
  [/\bGIN\b/i, 'Gin'], [/\bRUM\b/i, 'Rum'], [/\bBEER\b/i, 'Malt Liquors'],
  [/\bWINE\b/i, 'Other Wine'], [/\bARRACK\b/i, 'Arrack'],
];

export type StockItem = {
  item_ref: string; description: string; item_group: string;
  opening: number; received: number; issue: number; transfer: number; adjustment: number; closing: number;
};
type Volume = {
  opening: number; received: number; total: number; sold: number; transfer: number; adjustment: number; closing: number;
};
type Row = Volume & { name: string; ml: number; category: StockClass };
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
  const malt = new Map<string, Row>();
  const arrack: Row[] = [];
  const byClass = new Map(stockClasses.map(category => [category, empty()]));
  const skipped: StockItem[] = [];

  for (const item of items) {
    if (item.item_group.trim().toUpperCase() === 'EMPTY') continue;
    const category = namedClasses.find(([pattern]) => pattern.test(item.description))?.[1]
      ?? categoryClasses[item.item_group.trim().toUpperCase()];
    const sizes = [...item.description.matchAll(/\b(\d+(?:\.\d+)?)\s*(ml|cl|l)\b/gi)]
      .map(match => Number(match[1]) * (match[2].toLowerCase() === 'ml' ? 1 : match[2].toLowerCase() === 'cl' ? 10 : 1000));
    const ml = sizes[0];
    if (!category || !ml || sizes.some(size => size !== ml)) {
      if (item.opening || item.received || item.issue || item.transfer || item.adjustment || item.closing) skipped.push(item);
      continue;
    }

    // Accumulate millilitres to keep totals exact before displaying litres.
    const row = {
      name: category === 'Arrack' ? item.description.replace(/\s*\(?(?:\d+(?:\.\d+)?)\s*(?:ml|cl|l)\)?\s*$/i, '').trim() : category,
      ml, category, opening: item.opening * ml, received: item.received * ml,
      total: (item.opening + item.received) * ml, sold: -item.issue * ml,
      transfer: item.transfer * ml, adjustment: item.adjustment * ml, closing: item.closing * ml,
    };
    const classTotal = byClass.get(category);
    if (classTotal) add(classTotal, row);
    if (category === 'Arrack') arrack.push(row);
    else {
      const key = `${category}/${ml}`;
      const group = malt.get(key);
      if (group) add(group, row);
      else malt.set(key, row);
    }
  }

  const detail = (rows: Row[], heading: string, sizeHeading: string) => {
    const totals = empty();
    for (const row of rows) add(totals, row);
    const adjustments = rows.some(row => row.adjustment !== 0);
    const quantities = (row: Volume) => [
      row.opening / 1000, row.received / 1000, row.total / 1000,
      row.sold / 1000, row.closing / 1000, ...(adjustments ? [row.adjustment / 1000] : []),
    ];
    return [
      [heading, sizeHeading, 'In Hand', 'Received', 'Total', 'Sold', 'Balance', ...(adjustments ? ['Adjustment'] : [])],
      ...rows.map(row => [row.name, `${row.ml}ML`, ...quantities(row)]),
      ['Grand Total', '', ...quantities(totals)],
    ];
  };
  const classRow = (label: string, field: keyof Volume) => [label, ...stockClasses.map(category => (byClass.get(category)?.[field] ?? 0) / 1000)];
  const sheets = {
    MALT: detail([...malt.values()].sort((a, b) => stockClasses.indexOf(a.category) - stockClasses.indexOf(b.category) || b.ml - a.ml), 'Name of Item', 'Quantity'),
    ARRACK: detail(arrack.sort((a, b) => a.name.localeCompare(b.name) || b.ml - a.ml), 'Kind of Arrack', 'ml'),
    SUM: [
      ['Particulars', ...stockClasses],
      classRow('In hand at the beginning of the period', 'opening'),
      classRow('Received during the period', 'received'),
      classRow('Transfer to branches', 'transfer'),
      ['Sold to licensed dealers', ...stockClasses.map(() => '—')],
      classRow('Sold to general public', 'sold'),
      ...(Array.from(byClass.values()).some(row => row.adjustment) ? [classRow('Stock adjustments', 'adjustment')] : []),
      classRow('Balance', 'closing'),
      classRow('Sold Grand Total', 'sold'),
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
      ['Name', ''], ['Signature', ''], ['Date', ''],
    ],
  };
  return { sheets, skipped };
}
