import type * as Excel from 'xlsx';
import {
  licenceClasses, monthlySheetNames, stockClasses, type MonthlyStockReport,
} from './monthlyStockSummary';
import { arrackLayout, maltLayout } from './monthlyStockLayout';
import { styleReportWorkbook, type ReportSheetStyle } from './reportWorkbookStyle';

type SheetName = typeof monthlySheetNames[number];
type Cell = { value: string | number; formula?: string };
type Updates = Map<number, { source: number; cells: Record<string, Cell> }>;

export const monthLabel = (month: string) => new Intl.DateTimeFormat('en', {
  month: 'long', timeZone: 'UTC',
}).format(new Date(`${month}-01T00:00:00Z`)).toUpperCase();

const dateLabel = (date: string) => date.split('-').reverse().join('/');
const xmlEscape = (text: string) => text.replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[char]!));

function update(updates: Updates, row: number, column: string, value: Cell['value'], formula?: string, source = row) {
  const entry = updates.get(row) ?? { source, cells: {} };
  entry.cells[column] = { value, formula };
  updates.set(row, entry);
}

// Fill the original worksheet rows in place so cell styles, merged headers, row
// heights and print settings survive the export. Extra detail rows reuse a template row.
function fillSheet(xml: string, updates: Updates, endColumn: string, endRow: number) {
  const original = new Map<number, { attrs: string; contents: string }>();
  for (const match of xml.matchAll(/<row\b([^>]*?\br="(\d+)"[^>]*?)(?:\s*\/>|>([\s\S]*?)<\/row>)/g)) {
    original.set(Number(match[2]), { attrs: match[1], contents: match[3] ?? '' });
  }
  const rowNumbers = [...new Set([...original.keys(), ...updates.keys()])].sort((a, b) => a - b);
  const rows = rowNumbers.map(row => {
    const change = updates.get(row);
    const styleRow = original.get(change?.source ?? row);
    const formatted = new Map<string, { style: string; value: string }>();
    for (const cell of (styleRow?.contents ?? '').matchAll(/<c\b([^>]*?\br="([A-Z]+)\d+"[^>]*?)(?:\s*\/>|>([\s\S]*?)<\/c>)/g)) {
      formatted.set(cell[2], {
        style: cell[1].match(/\bs="(\d+)"/)?.[1] ?? '',
        value: `<c${cell[1].replace(/\br="[A-Z]+\d+"/, `r="${cell[2]}${row}"`)}>${cell[3] ?? ''}</c>`,
      });
    }
    for (const [column, { value, formula }] of Object.entries(change?.cells ?? {})) {
      const style = formatted.get(column)?.style ?? formatted.get('G')?.style;
      const attrs = `r="${column}${row}"${style ? ` s="${style}"` : ''}`;
      const valueXml = typeof value === 'number'
        ? `<c ${attrs}>${formula ? `<f>${xmlEscape(formula)}</f>` : ''}<v>${value}</v></c>`
        : `<c ${attrs} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
      formatted.set(column, { style: style ?? '', value: valueXml });
    }
    const attrs = styleRow?.attrs.replace(/\br="\d+"/, `r="${row}"`) ?? ` r="${row}"`;
    const cells = [...formatted.keys()].sort((a, b) => a.length - b.length || a.localeCompare(b));
    return `<row${attrs}>${cells.map(key => formatted.get(key)?.value).join('')}</row>`;
  });
  return xml.replace(/<sheetData>[\s\S]*?<\/sheetData>/, () => `<sheetData>${rows.join('')}</sheetData>`)
    .replace(/(<dimension ref="[A-Z]+1:)[A-Z]+\d+/, `$1${endColumn}${endRow}`)
    .replace(/(<mergeCell ref=")([A-Z]+)(\d+):([A-Z]+)\3"/g, (merge, start, first, originalRow, last) => {
      const source = Number(originalRow);
      const replacement = [...updates].find(([row, change]) => row !== source && change.source === source);
      return replacement ? `${start}${first}${replacement[0]}:${last}${replacement[0]}"` : merge;
    });
}

export async function buildMonthlyStockWorkbook(template: ArrayBuffer, month: string, report: MonthlyStockReport) {
  const excel = await import('xlsx');
  return writeWorkbook(excel, template, month, report);
}

function writeWorkbook(excel: typeof Excel, template: ArrayBuffer, month: string, report: MonthlyStockReport) {
  const { CFB, utils } = (excel as typeof Excel & { default?: typeof Excel }).default ?? excel;
  const archive = CFB.read(new Uint8Array(template), { type: 'array' });
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  function transform(path: string, render: (xml: string) => string) {
    const file = CFB.find(archive, path);
    if (!file) throw new Error(`Missing workbook entry ${path}`);
    file.content = encoder.encode(render(decoder.decode(file.content)));
    file.size = file.content.length;
  }

  const printRanges: Record<string, string> = {};
  const layouts: ReportSheetStyle[] = [];
  function writeSheet(name: SheetName, updates: Updates, firstColumn: string, endColumn: string, endRow: number) {
    const index = monthlySheetNames.indexOf(name) + 1;
    printRanges[name] = `'${name}'!$${firstColumn}$1:$${endColumn}$${endRow}`;
    transform(`/xl/worksheets/sheet${index}.xml`, xml => fillSheet(xml, updates, endColumn, endRow));
  }

  const monthName = monthLabel(month);
  const period = `${dateLabel(report.from)} - ${dateLabel(report.to)}`;
  const notes = [
    ...(report.partial ? [`Partial month · ${period}`] : []),
    ...(report.skipped.length ? [`Incomplete totals · ${report.skipped.length} items excluded (see SUMMARY)`] : []),
  ];
  const ranges = new Map<string, { sheet: SheetName; row: number; columns: number; transfer?: string; adjustment?: string }[]>();
  for (const name of ['MALT', 'ARRACK'] as const) {
    const updates: Updates = new Map();
    const offset = name === 'MALT' ? 0 : 1;
    const baseCount = name === 'MALT' ? maltLayout.length : arrackLayout.length;
    const rows = name === 'MALT' ? report.malt : report.arrack;
    const [header, ...values] = report.sheets[name];
    const col = (index: number) => utils.encode_col(index + offset);
    const sourceTotal = baseCount + 6;
    const total = rows.length + 6;
    const transfer = header.includes('Transfer') ? col(header.indexOf('Transfer')) : undefined;
    const adjustment = header.includes('Adjustment') ? col(header.indexOf('Adjustment')) : undefined;
    if (name === 'MALT') update(updates, 3, 'A', `MONTH OF SUMMARY : ${monthName}                                     DATE: ${period}`);
    else {
      update(updates, 3, 'B', `YEAR ${month.slice(0, 4)}`);
      update(updates, 4, 'G', `  Month:- ${monthName}`);
    }
    header.slice(7).forEach((label, i) => update(updates, 5, col(i + 7), label));
    for (const [i, row] of rows.entries()) {
      const n = i + 6;
      const source = i < baseCount ? n : 6;
      const formula = {
        4: `${col(2)}${n}+${col(3)}${n}`,
        5: `${col(4)}${n}-${col(6)}${n}${transfer ? `-${transfer}${n}` : ''}${adjustment ? `+${adjustment}${n}` : ''}`,
      } as Record<number, string>;
      values[i].forEach((value, j) => update(updates, n, col(j), value, formula[j], source));
      if (name === 'MALT') {
        const group = ranges.get(row.category) ?? [];
        group.push({ sheet: name, row: n, columns: offset, transfer, adjustment });
        ranges.set(row.category, group);
      }
    }
    if (name === 'ARRACK') ranges.set('Arrack', [{ sheet: name, row: total, columns: offset, transfer, adjustment }]);
    values.at(-1)?.forEach((value, colIndex) => {
      const column = col(colIndex);
      update(updates, total, column, value, colIndex > 1 ? `SUM(${column}6:${column}${total - 1})` : undefined, sourceTotal);
    });
    notes.forEach((note, i) => update(updates, total + i + 2, col(0), note));
    layouts[monthlySheetNames.indexOf(name)] = { headerRow: 5, gutter: offset, rows: {
      2: 'title', 3: 'note', 4: 'note', [total]: 'total',
      ...Object.fromEntries(notes.map((_, i) => [total + i + 2, 'note'])),
    } };
    writeSheet(name, updates, col(0), col(header.length - 1), total + (notes.length ? notes.length + 1 : 0));
  }

  const sum: Updates = new Map();
  update(sum, 3, 'C', `YEAR ${month.slice(0, 4)}`);
  update(sum, 5, 'L', `Month:- ${monthName}`);
  const hasAdjustments = report.sheets.SUM.length > 8;
  report.sheets.SUM.slice(1).forEach(([label, ...values], i) => {
    const row = i + 9;
    // Use the original labels and style for its seven rows, including merged headers.
    if (row === 16) update(sum, row, 'C', label, undefined, 14);
    values.forEach((value, j) => {
      const column = utils.encode_col(j + 3);
      const parts = (ranges.get(stockClasses[j]) ?? []).flatMap(entry => {
        const detailColumn = row === 9 ? utils.encode_col(entry.columns + 2)
          : row === 10 ? utils.encode_col(entry.columns + 3)
          : row === 13 ? utils.encode_col(entry.columns + 5)
          : row === 11 ? entry.transfer : entry.adjustment;
        return detailColumn ? [`'${entry.sheet}'!${detailColumn}${entry.row}`] : [];
      });
      let formula: string | undefined;
      if (row === 14) formula = `${column}9+${column}10-${column}11-${column}12-${column}13${hasAdjustments ? `+${column}16` : ''}`;
      else if (row === 15) formula = `SUM(${column}12:${column}13)`;
      else if (row !== 12 && parts.length) {
        // SUM accepts at most 255 positional arguments. Collapse consecutive
        // detail ranges so the formula remains small as the catalog grows.
        const spans: string[] = [];
        for (const part of parts) {
          const [, prefix, rowNumber] = part.match(/^(.*?)(\d+)$/)!;
          const prev = spans.at(-1)?.match(/^(.*?)(\d+)(?::[A-Z]+(\d+))?$/);
          if (prev && prev[1] === prefix && Number(prev[3] ?? prev[2]) + 1 === Number(rowNumber)) {
            spans[spans.length - 1] = `${prefix}${prev[2]}:${prefix.split('!')[1]}${rowNumber}`;
          } else spans.push(part);
        }
        formula = spans.length < 256 ? `SUM(${spans.join(',')})` : spans.map(span => `SUM(${span})`).join('+');
      }
      update(sum, row, column, value, formula, row === 16 ? 14 : row);
    });
  });
  const sumEnd = hasAdjustments ? 16 : 15;
  notes.forEach((note, i) => update(sum, sumEnd + i + 2, 'C', note));
  layouts[monthlySheetNames.indexOf('SUM')] = { headerRow: 8, freeze: false, gutter: 2,
    rows: { 2: 'title', 3: 'note', 5: 'note', 14: 'total', 15: 'total', ...Object.fromEntries(notes.map((_, i) => [sumEnd + i + 2, 'note'])) } };
  writeSheet('SUM', sum, 'C', 'O', sumEnd + (notes.length ? notes.length + 1 : 0));

  const summary: Updates = new Map();
  update(summary, 3, 'B', `YEAR ${month.slice(0, 4)}`);
  update(summary, 5, 'K', `     Month:- ${monthName}`);
  licenceClasses.forEach(([, categories], i) => {
    for (const [j, sourceRow] of [10, 15].entries()) {
      const references = categories.map(category => `'SUM'!${utils.encode_col(stockClasses.indexOf(category) + 3)}${sourceRow}`);
      const index = i * 2 + j;
      update(summary, 9, utils.encode_col(index + 2), report.sheets.SUMMARY[2][index + 1], `SUM(${references.join(',')})`);
    }
  });
  notes.forEach((note, i) => update(summary, 11 + i, 'B', note));
  if (report.skipped.length) {
    for (const [i, label] of ['Items excluded', 'Item description', 'Catalogue category'].entries()) {
      update(summary, 20, ['B', 'D', 'J'][i], label);
    }
    report.skipped.forEach((item, index) => {
      update(summary, 21 + index, 'B', item.item_ref);
      update(summary, 21 + index, 'D', item.description);
      update(summary, 21 + index, 'J', item.item_group);
    });
  }
  layouts[monthlySheetNames.indexOf('SUMMARY')] = { headerRow: 8, freeze: false, gutter: 1,
    rows: { 2: 'title', 3: 'note', 5: 'note', 9: 'total', 20: 'header', ...Object.fromEntries(notes.map((_, i) => [11 + i, 'note'])) } };
  writeSheet('SUMMARY', summary, 'B', 'L', report.skipped.length ? 20 + report.skipped.length : 18);
  transform('/xl/workbook.xml', xml => xml.replace(
    /<definedName\b([^>]*\bname="_xlnm.Print_Area"[^>]*)>'([^']+)'![^<]+<\/definedName>/g,
    (_, attrs: string, sheet: string) => `<definedName${attrs}>${printRanges[sheet]}</definedName>`,
  ));
  const bytes = new Uint8Array(CFB.write(archive, { fileType: 'zip', type: 'array', compression: true }));
  return styleReportWorkbook(excel, bytes, layouts);
}

export async function downloadMonthlyStockWorkbook(month: string, report: MonthlyStockReport) {
  const response = await fetch(new URL('./monthlyStockTemplate.xlsx', import.meta.url));
  if (!response.ok) throw new Error('The monthly stock workbook layout could not be loaded.');
  const bytes = await buildMonthlyStockWorkbook(await response.arrayBuffer(), month, report);
  const file = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = `monthly-stock-summary-${month}.xlsx`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
