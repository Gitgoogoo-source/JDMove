import { columnIndex, openWorkbook } from './xlsx-read.js';
import { columnName, escapeXml } from './xlsx-write.js';
import { replaceZipEntry, unzipEntry } from './zip.js';

const ROW = /<((?:[\w-]+:)?)row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1row>)/g;
const CELL = /<(?:[\w-]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w-]+:)?c>)/g;
const attr = (attrs, name) => attrs.match(new RegExp('(?:^|\\s)' + name + '\\s*=\\s*"([^"]*)"'))?.[1];

function replaceCells(inner, prefix, row, changes) {
  const replacements = [...changes].sort((a, b) => a.column - b.column);
  const cellXml = ({ column, value }, attrs = ' r="' + columnName(column) + row + '"') => {
    const tag = prefix + 'c';
    const start = '<' + tag + attrs.replace(/\s+t\s*=\s*"[^"]*"/, '');
    if (value === '') return start + '/>';
    if (typeof value === 'number') return start + '><' + prefix + 'v>' + value + '</' + prefix + 'v></' + tag + '>';
    const text = escapeXml(value.replace(/_x(?=[0-9a-f]{4}_)/gi, '_x005F_x'));
    return start + ' t="inlineStr"><' + prefix + 'is><' +
      prefix + 't xml:space="preserve">' + text + '</' + prefix + 't></' + prefix + 'is></' + tag + '>';
  };
  let nextCol = 0;
  const edit = inner.replace(CELL, (cell, attrs, content) => {
    const ref = attr(attrs, 'r');
    const column = ref ? columnIndex(ref) : nextCol;
    nextCol = column + 1;
    let before = '';
    while (replacements[0]?.column < column) before += cellXml(replacements.shift());
    if (replacements[0]?.column !== column) return before + cell;
    if (/<(?:[\w-]+:)?f\b/.test(content ?? '')) throw new Error(`${columnName(column)}${row} 含公式，请在 Excel 中校对`);
    const nextAttrs = ref ? attrs : `${attrs} r="${columnName(column)}${row}"`;
    return before + cellXml(replacements.shift(), nextAttrs);
  });
  if (!replacements.length) return edit;
  const tail = replacements.map((change) => cellXml(change)).join('');
  const extensions = edit.search(/<(?:[\w-]+:)?extLst\b/);
  return extensions < 0 ? edit + tail : edit.slice(0, extensions) + tail + edit.slice(extensions);
}

/** 原位替换指定单元格。其他行、样式和工作簿部件直接保留。 */
export async function patchXlsxCells(bytes, sheetName, changes) {
  if (!changes.length) return bytes;
  const { entries, sheets } = await openWorkbook(bytes);
  const sheet = sheets.find((item) => item.name === sheetName);
  if (!sheet) throw new Error('找不到要校对的工作表');
  const xml = new TextDecoder().decode(await unzipEntry(entries.get(sheet.path)));
  const byRow = new Map();
  for (const change of changes) {
    const row = byRow.get(change.row) ?? new Map();
    row.set(change.column, change);
    byRow.set(change.row, row);
  }
  let nextRow = 0;
  const updated = xml.replace(ROW, (original, prefix, attrs, inner) => {
    const parsed = Number(attr(attrs, 'r'));
    const row = Number.isInteger(parsed) && parsed > 0 ? parsed : nextRow + 1;
    nextRow = row;
    if (!byRow.has(row) || inner == null) return original;
    const edited = replaceCells(inner, prefix, row, byRow.get(row).values());
    byRow.delete(row);
    return '<' + prefix + 'row' + attrs + '>' + edited + '</' + prefix + 'row>';
  });
  if (byRow.size) throw new Error('找不到要校对的工作表行');
  return replaceZipEntry(entries, sheet.path, new TextEncoder().encode(updated));
}

export function patchXlsxTextCells(bytes, sheetName, changes) {
  return patchXlsxCells(bytes, sheetName, changes.map(({ row, column, name }) => ({ row, column, value: name })));
}
