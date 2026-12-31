import type * as XLSX from 'xlsx';
import type { ReportColumnGroup } from './reportTablePdf';

export type ReportRowStyle = 'title' | 'note' | 'band' | 'header' | 'section' | 'total';
export type ReportSheetStyle = {
  headerRow: number;
  rows?: Record<number, ReportRowStyle>;
  freeze?: boolean;
  freezeColumns?: number;
  printHeaderFrom?: number;
  landscape?: boolean;
  paperSize?: 8 | 9;
  gutter?: number;
};

const font = (size: number, color: string, emphasis = '') =>
  `<font>${emphasis}<sz val="${size}"/><color rgb="FF${color}"/><name val="Calibri"/><family val="2"/></font>`;
const fill = (color: string) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`;
const border = '<border><left/><right/><top/><bottom style="thin"><color rgb="FFDBE4E2"/></bottom><diagonal/></border>';

export function reportHeaderBand(groups: ReportColumnGroup[], row: number) {
  let column = 0;
  const merges: XLSX.Range[] = [];
  const cells = groups.flatMap(({ label, span }) => {
    const start = column;
    column += span;
    if (span > 1) merges.push({ s: { r: row, c: start }, e: { r: row, c: column - 1 } });
    return [label, ...Array<string>(span - 1).fill('')];
  });
  return { cells, merges };
}

function appendStyles(xml: string, tag: string, items: string[]) {
  return xml.replace(new RegExp(`<${tag}\\b([^>]*?)count="(\\d+)"([^>]*)>([\\s\\S]*?)</${tag}>`),
    (_, before, count, after, content) => `<${tag}${before}count="${Number(count) + items.length}"${after}>${content}${items.join('')}</${tag}>`);
}

function collectionSize(xml: string, tag: string) {
  return Number(xml.match(new RegExp(`<${tag}\\b[^>]*\\bcount="(\\d+)"`))?.[1] ?? 0);
}

// SheetJS Community writes number formats but discards cell presentation. Augment
// the package styles, retaining the original number formats and worksheet contents.
export function styleReportWorkbook(excel: typeof XLSX, bytes: Uint8Array, sheets: ReportSheetStyle[]) {
  const archive = excel.CFB.read(bytes, { type: 'array' });
  const decode = new TextDecoder();
  const encode = new TextEncoder();
  const part = (path: string) => {
    const entry = excel.CFB.find(archive, path);
    if (!entry) throw new Error(`Missing workbook part ${path}`);
    return entry;
  };
  const put = (path: string, xml: string) => {
    const entry = part(path);
    entry.content = encode.encode(xml);
    entry.size = entry.content.length;
  };
  const path = '/xl/styles.xml';
  let styles = decode.decode(part(path).content);
  const fontStart = collectionSize(styles, 'fonts');
  const fillStart = collectionSize(styles, 'fills');
  const borderStart = collectionSize(styles, 'borders');
  const xfStart = collectionSize(styles, 'cellXfs');
  const factors = styles.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? '';
  const formats = [...factors.matchAll(/<xf\b[^>]*\bnumFmtId="(\d+)"/g)].map(match => Number(match[1]));
  styles = appendStyles(styles, 'fonts', [font(11, '172E35'), font(11, '172E35', '<b/>'), font(11, 'FFFFFF', '<b/>'), font(18, '172E35', '<b/>'), font(10, '52666B', '<i/>')]);
  styles = appendStyles(styles, 'fills', ['FFFFFF', 'F5F8F7', '193B43', 'EAF2EF', 'DCEAE4'].map(fill));
  styles = appendStyles(styles, 'borders', [border]);
  const newStyles: string[] = [];
  const identifiers = new Map<string, number>();

  function styleFor(role: ReportRowStyle | 'plain' | 'stripe', format: number, numeric: boolean) {
    const key = `${role}:${format}:${numeric}`;
    const existing = identifiers.get(key);
    if (existing !== undefined) return existing;
    const type = role === 'title' ? 3 : role === 'note' ? 4 : role === 'band' ? 2 : role === 'header' || role === 'total' || role === 'section' ? 1 : 0;
    const shade = role === 'band' ? 2 : role === 'total' ? 4 : role === 'section' || role === 'header' ? 3 : role === 'stripe' ? 1 : 0;
    const align = role === 'header' || role === 'band' ? 'center' : numeric ? 'right' : 'left';
    const edge = ['band', 'header', 'title', 'section', 'total'].includes(role) ? borderStart : 0;
    const id = xfStart + newStyles.length;
    identifiers.set(key, id);
    newStyles.push(`<xf numFmtId="${format}" fontId="${fontStart + type}" fillId="${fillStart + shade}" borderId="${edge}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${align}" vertical="center" wrapText="${numeric ? 0 : 1}"/></xf>`);
    return id;
  }

  sheets.forEach(({ headerRow, rows = {}, freeze = true, freezeColumns = 0, landscape = true, paperSize = 9, gutter = 0 }, index) => {
    const sheetPath = `/xl/worksheets/sheet${index + 1}.xml`;
    let xml = decode.decode(part(sheetPath).content);
    xml = xml.replace(/<c\b[^>]*\br="([A-Z]+)(\d+)"[^>]*>/g, (tag, col: string, rowText: string) => {
      if (excel.utils.decode_col(col) < gutter) return tag;
      const row = Number(rowText);
      const previous = Number(tag.match(/\bs="(\d+)"/)?.[1] ?? 0);
      const numeric = !/\bt="(?!n")/.test(tag);
      const role = rows[row] ?? (row === headerRow ? 'header' : row > headerRow && row % 2 === 0 ? 'stripe' : 'plain');
      const style = styleFor(role, formats[previous] ?? 0, numeric);
      if (/\bs="\d+"/.test(tag)) return tag.replace(/\bs="\d+"/, `s="${style}"`);
      return tag.replace(/\s*\/?\>$/, end => ` s="${style}"${end}`);
    });
    xml = xml.replace(/<sheetView\b([^>]*?)(?:\/>|>([\s\S]*?)<\/sheetView>)/, (_, attrs: string, content = '') => {
      const start = attrs.replace(/\s+(?:showGridLines|topLeftCell)="[^"]*"/g, '');
      const paneName = freezeColumns ? 'bottomRight' : 'bottomLeft';
      const focus = `${excel.utils.encode_col(freezeColumns)}${headerRow + 1}`;
      const pane = freeze && headerRow > 0 && !/<pane\b/.test(content)
        ? `<pane${freezeColumns ? ` xSplit="${freezeColumns}"` : ''} ySplit="${headerRow}" topLeftCell="${focus}" activePane="${paneName}" state="frozen"/>` : '';
      const viewContent = pane ? content.replace(/<selection\b[^>]*\/>/g, '') : content;
      return `<sheetView${start} showGridLines="0">${pane}${pane ? `<selection pane="${paneName}" activeCell="${focus}" sqref="${focus}"/>` : ''}${viewContent}</sheetView>`;
    });
    if (!/<pageSetup\b/.test(xml)) {
      if (!/<sheetPr\b/.test(xml)) xml = xml.replace('<dimension ', '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ');
      const settings = `<pageMargins left="0.35" right="0.35" top="0.45" bottom="0.45" header="0.2" footer="0.2"/><pageSetup paperSize="${paperSize}" orientation="${landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/><headerFooter><oddFooter>&amp;LNew Palace Liquor Shop&amp;RPage &amp;P of &amp;N</oddFooter></headerFooter>`;
      xml = /<pageMargins\b[^>]*\/>/.test(xml) ? xml.replace(/<pageMargins\b[^>]*\/>/, settings) : xml.replace('</worksheet>', `${settings}</worksheet>`);
    }
    put(sheetPath, xml);
  });
  const workbookPath = '/xl/workbook.xml';
  let workbook = decode.decode(part(workbookPath).content);
  const names = [...workbook.matchAll(/<sheet\s[^>]*\bname="([^"]+)"/g)].map(match => match[1]);
  const printTitles = sheets.flatMap(({ headerRow, printHeaderFrom = headerRow }, index) => {
    if (!names[index] || headerRow < 1 || new RegExp(`<definedName\\b(?=[^>]*name="_xlnm\\.Print_Titles")(?=[^>]*localSheetId="${index}")`).test(workbook)) return [];
    const name = names[index].replace(/&apos;|&#39;|'/g, "''");
    return [`<definedName name="_xlnm.Print_Titles" localSheetId="${index}">'${name}'!$${printHeaderFrom}:$${headerRow}</definedName>`];
  }).join('');
  if (printTitles) {
    if (workbook.includes('</definedNames>')) workbook = workbook.replace('</definedNames>', `${printTitles}</definedNames>`);
    else if (/<definedNames\s*\/>/.test(workbook)) workbook = workbook.replace(/<definedNames\s*\/>/, `<definedNames>${printTitles}</definedNames>`);
    else workbook = workbook.replace('</sheets>', `</sheets><definedNames>${printTitles}</definedNames>`);
    put(workbookPath, workbook);
  }
  put(path, appendStyles(styles, 'cellXfs', newStyles));
  return new Uint8Array(excel.CFB.write(archive, { fileType: 'zip', type: 'array', compression: true }));
}

export function saveReportWorkbook(excel: typeof XLSX, workbook: XLSX.WorkBook, filename: string, sheets: ReportSheetStyle[]) {
  workbook.SheetNames.forEach(name => {
    const sheet = workbook.Sheets[name];
    const heights = sheet['!rows'] ?? (sheet['!rows'] = []);
    const mergedWidths = new Map((sheet['!merges'] ?? []).map(range => [excel.utils.encode_cell(range.s),
      (sheet['!cols'] ?? []).slice(range.s.c, range.e.c + 1).reduce((sum, column) => sum + (column?.wch ?? 12), 0)]));
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith('!') || typeof cell.v !== 'string' || !cell.v) continue;
      const { r, c } = excel.utils.decode_cell(address);
      const width = Math.max(2, (mergedWidths.get(address) || sheet['!cols']?.[c]?.wch || 12) - 2);
      const lines = cell.v.split('\n').reduce((count: number, text: string) => count + Math.max(1, Math.ceil(text.length / width)), 0);
      const hpt = Math.min(400, Math.max(heights[r]?.hpt ?? 0, 15 * lines + 4));
      heights[r] = { ...heights[r], hpt };
    }
  });
  const bytes = styleReportWorkbook(excel, new Uint8Array(excel.write(workbook, { type: 'array', bookType: 'xlsx' })), sheets);
  const file = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadReportWorkbook(options: {
  title: string; filename: string; sheetName: string; context: string; headers: string[];
  records: (string | number | null)[][]; widths: number[]; numericFormats: Record<number, string>;
  freezeColumns?: number; paperSize?: 8 | 9;
}) {
  const excel = await import('xlsx');
  const { title, filename, sheetName, context, headers, records, widths, numericFormats } = options;
  const sheet = excel.utils.aoa_to_sheet([[title], [context], [], headers, ...records]);
  sheet['!cols'] = widths.map(wch => ({ wch }));
  sheet['!rows'] = [{ hpt: 28 }, { hpt: 20 }, { hpt: 7 }, { hpt: 34 }];
  sheet['!merges'] = [0, 1].map(r => ({ s: { r, c: 0 }, e: { r, c: headers.length - 1 } }));
  sheet['!autofilter'] = { ref: `A4:${excel.utils.encode_cell({ r: 3 + records.length, c: headers.length - 1 })}` };
  records.forEach((row, index) => row.forEach((value, col) => {
    if (typeof value === 'number' && numericFormats[col]) {
      sheet[excel.utils.encode_cell({ r: index + 4, c: col })].z = numericFormats[col];
    }
  }));
  const workbook = excel.utils.book_new();
  excel.utils.book_append_sheet(workbook, sheet, sheetName);
  saveReportWorkbook(excel, workbook, `${filename}.xlsx`, [{ headerRow: 4, freezeColumns: options.freezeColumns,
    paperSize: options.paperSize, rows: { 1: 'title', 2: 'note' } }]);
}
