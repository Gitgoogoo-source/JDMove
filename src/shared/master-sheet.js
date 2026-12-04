// 上架总表（纯函数）：发布成功的商品记成总表的行，追加到用户指定文件夹（项目根目录）里的 上架总表.xlsx。
// 每个京东分配的 SKU 一行；文件里原有的行原样保留（用户手动改过的也不动），按“商品编码sku”去重；
// 用户自己加的列保留，缺了的标准列补在最后
import { itemBrand } from './brand-folders.js';
import { columnName } from './xlsx-write.js';

export const MASTER_FILE_NAME = '上架总表.xlsx';
export const MASTER_SHEET_NAME = '上架总表';
export const MASTER_NAME_PENDING = '名称待核对';

/**
 * 总表的列：key 记录里的字段；number 写成数字；text 设成文本格式（长数字不变成科学计数法）
 * @type {ReadonlyArray<{key: keyof MasterRecord, header: string, width: number, number?: boolean, text?: boolean}>}
 */
export const MASTER_COLUMNS = Object.freeze([
  { key: 'brand', header: '品牌', width: 14 },
  { key: 'name', header: '商品上架名称', width: 46 },
  { key: 'marketPrice', header: '市场价', width: 10, number: true },
  { key: 'jdPrice', header: '京东价', width: 10, number: true },
  { key: 'costPrice', header: '采购价', width: 10, number: true },
  { key: 'agreementPrice', header: '协议价', width: 10, number: true },
  { key: 'sku', header: '商品编码sku', width: 16, text: true },
  { key: 'refUrl', header: '上架参考链接', width: 42, text: true },
  { key: 'upc', header: '69码', width: 16, text: true },
  { key: 'publishedAt', header: '上架时间', width: 18 },
]);

/**
 * @typedef {{id: string, sku: string, brand: string, name: string, marketPrice: number|null, jdPrice: number|null,
 *   costPrice: number|null, agreementPrice: number|null, refUrl: string, upc: string, publishedAt: number,
 *   sourceSku: string, writtenAt?: number, applyId?: string, categoryId?: string, submittedName?: string}} MasterRecord
 *   sku：京东给店铺商品分配的 SKU（发布接口没返回时为空）；sourceSku：参考链接的 SKU；writtenAt：写进总表文件的时间
 * @typedef {{title?: string, brandTitle?: string, submittedName?: string,
 *   prices?: {marketPrice?: number, jdPrice?: number, costPrice?: number}, upc?: string}} PublishListing
 *   发布时实际填进页面的内容（publisher-vc 的 submitOutcome 带回）：brandTitle 是页面标题前面的品牌名
 */

const positive = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const clean = (s) => String(s ?? '').trim();
// 品牌名去掉括号里的英文名：“维达（Vinda）”在发布页标题前显示为“维达”
const brandShortName = (name) => clean(name).replace(/[（(][^）)]*[）)]/g, '').trim() || clean(name);

/** 商品审核列表的标题带品牌名，标题本身已经以品牌开头时不重复。 */
export function listingName(brandTitle, title) {
  const brand = clean(brandTitle);
  const text = clean(title);
  return !brand || text.startsWith(brand) ? text : `${brand}${text}`;
}

/** 发布页标题前面的品牌名：页面读到的优先，否则用品牌名去掉括号里的英文名 */
export const listingBrandTitle = (brandTitle, brandName) => clean(brandTitle) || brandShortName(brandName);

/**
 * 发布成功的商品 → 总表记录（每个京东分配的 SKU 一条；没拿到 SKU 时记一条，商品编码sku 留空）
 * @param {{item: object, res: {skuIds?: string[], applyId?: string,
 *   target?: {categoryId?: string}, listing?: PublishListing}, now?: number}} input
 * @returns {MasterRecord[]}
 */
export function masterRecords({ item, res, now = Date.now() }) {
  const listing = res?.listing ?? {};
  const brand = itemBrand(item);
  const title = clean(listing.title || item?.edits?.title || item?.product?.title);
  const submitted = listing.submittedName;
  const prices = listing.prices ?? item?.edits?.vc ?? {};
  const base = {
    brand,
    // 旧发布结果只有标题。当前发布流程总会传入 SKU 表填写的原文。
    name: typeof submitted === 'string' && submitted.trim() ? submitted : listingName(listingBrandTitle(listing.brandTitle, brand), title),
    marketPrice: positive(prices.marketPrice),
    jdPrice: positive(prices.jdPrice),
    costPrice: positive(prices.costPrice),
    agreementPrice: positive(item?.edits?.vc?.agreementPrice),
    refUrl: clean(item?.url),
    upc: clean(listing.upc),
    publishedAt: now,
    sourceSku: clean(item?.skuId ?? item?.id),
  };
  const skus = [...new Set((res?.skuIds ?? []).map(clean).filter(Boolean))];
  return (skus.length ? skus : ['']).map((sku) => ({
    ...base, sku, id: `${sku || `nosku-${base.sourceSku}`}-${now}`,
    ...(!sku && res?.applyId && res.target?.categoryId && { applyId: res.applyId, categoryId: res.target.categoryId }),
  }));
}

const pad2 = (n) => String(n).padStart(2, '0');

/** 上架时间：本地时间 2026-11-20 14:05 */
export function formatMasterTime(ms) {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

const headerKey = (s) => clean(s).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
const NUMBER_TEXT_RE = /^-?\d+(?:\.\d+)?$/;
const columnsByHeader = new Map(MASTER_COLUMNS.map((col) => [headerKey(col.header), col]));
const identifyingFields = new Set(['name', 'sku', 'refUrl', 'upc', 'publishedAt']);

function existingCell(field, raw) {
  if (field?.key === 'name') return String(raw ?? '');
  const text = clean(raw);
  if (field?.number && NUMBER_TEXT_RE.test(text) && Number.isFinite(Number(text))) return Number(text);
  return text;
}

/** 旧总表可能有一个标准表头被商品值覆盖，旧版随后又把缺的列补到了末尾。 */
function reconcileMasterColumns(rows) {
  const header = rows[0] ?? [];
  const fields = header.map((label) => columnsByHeader.get(headerKey(label)));
  const positions = new Map();
  fields.forEach((field, i) => {
    if (!field) return;
    if (positions.has(field)) {
      throw new Error(`上架总表「${field.header}」表头重复（${columnName(positions.get(field))}1、${columnName(i)}1），请核对这两列`);
    }
    positions.set(field, i);
  });

  const changes = [];
  const missing = MASTER_COLUMNS.filter((field) => !positions.has(field));
  // 若旧版已在末尾补齐字段，只检查模板原有的列。表外的自定义标题由用户保留。
  const originalHeader = missing.length ? header : header.slice(0, MASTER_COLUMNS.length);
  const copied = originalHeader.flatMap((label, i) => {
    const text = clean(label);
    if (fields[i] || !text) return [];
    // 品牌和价格很容易与用户自定义的标题重合，只用已标明的商品名称、编码、链接或时间作佐证。
    const inProduct = rows.some((row, r) => r > 0 && row?.some((value, c) => identifyingFields.has(fields[c]?.key) && clean(value) === text));
    return inProduct ? [i] : [];
  });
  if (!copied.length) return { rows, changes };
  const candidates = missing.length ? missing : MASTER_COLUMNS.filter((field) => positions.get(field) >= originalHeader.length);
  if (copied.length !== 1 || candidates.length !== 1) {
    throw new Error(`上架总表的 ${copied.map((i) => columnName(i) + '1').join('、')} 表头与商品数据相同，请核对这些列的字段名`);
  }

  const [original] = copied;
  const [field] = candidates;
  const extra = positions.get(field);
  // 字段只在已命名的列有数据时，尊重用户设置的列序。
  if (extra !== undefined && !rows.some((row, r) => r > 0 && clean(row?.[original]))) return { rows, changes };
  const corrected = rows.slice();
  const set = (r, c, value) => {
    if (corrected[r] === rows[r]) corrected[r] = rows[r].slice();
    corrected[r][c] = value;
    changes.push({ row: r + 1, column: c, value });
  };
  set(0, original, field.header);
  if (extra !== undefined) {
    set(0, extra, '');
    rows.forEach((row, r) => {
      if (r === 0 || !clean(row?.[extra])) return;
      const value = existingCell(field, row[extra]);
      if (clean(row[original]) && existingCell(field, row[original]) !== value) {
        throw new Error(`上架总表「${field.header}」在 ${columnName(original)}${r + 1}、${columnName(extra)}${r + 1} 的值冲突，请核对后重试`);
      }
      if (!clean(row[original])) set(r, original, value);
      set(r, extra, '');
    });
  }
  return { rows: corrected, changes };
}

/** 校对既有记录时必须唯一匹配 SKU 和名称列，位置与原 Excel 行号一致。 */
export function masterNameCell(rows, sku) {
  const header = (rows[0] ?? []).map(headerKey);
  const skuCol = header.indexOf('商品编码sku');
  const column = header.indexOf('商品上架名称');
  if (skuCol < 0 || column < 0 || header.lastIndexOf('商品编码sku') !== skuCol || header.lastIndexOf('商品上架名称') !== column) {
    throw new Error('上架总表需要唯一的「商品编码sku」和「商品上架名称」列');
  }
  const hits = rows.flatMap((cells, index) => index > 0 && clean(cells?.[skuCol]) === sku ? [index] : []);
  if (hits.length !== 1) throw new Error(hits.length ? `总表有多行 SKU ${sku}` : `总表里找不到 SKU ${sku}`);
  const index = hits[0];
  return { row: index + 1, column, name: String(rows[index]?.[column] ?? '') };
}

/** 记录的一个格子：价格是数字，上架时间写成文字，没有的留空 */
const cellOf = (col, record) => (col.key === 'publishedAt' ? formatMasterTime(record.publishedAt) : record[col.key] ?? '');

/**
 * 把新记录合并进总表文件原有的行
 * @param {string[][]} existing 文件里原有的行（第一行是表头）；没有文件时为 []
 * @param {MasterRecord[]} records 待写入的记录
 * @returns {{header: string[], body: (string|number)[][], added: string[], duplicate: string[], updated: MasterRecord[], changes: {row: number, column: number, value: string|number}[]}}
 *   added：写进去的记录 id；duplicate：文件里已有同一个商品编码sku、没有重复写的记录 id
 */
export function mergeMasterRows(existing, records) {
  const { rows, changes } = reconcileMasterColumns(existing ?? []);
  const trimmed = rows.filter((row, i) => i === 0 || (row ?? []).some((c) => clean(c)));
  const rowWidth = (row) => {
    let n = (row ?? []).length;
    while (n > 0 && !clean(row[n - 1])) n -= 1;
    return n;
  };
  const fileHeader = (trimmed[0] ?? []).slice(0, rowWidth(trimmed[0])).map(clean);
  // 原有数据行可能包含无表头的用户备注列：保留全部列宽，缺失的标准列补在最后避免覆盖或截断
  const baseWidth = Math.max(fileHeader.length, ...trimmed.slice(1).map(rowWidth));
  const header = Array.from({ length: baseWidth }, (_, i) => fileHeader[i] ?? '');
  const fields = header.map((label) => columnsByHeader.get(headerKey(label)));
  const index = new Map();
  fields.forEach((field, i) => { if (field) index.set(field.key, i); });
  for (const field of MASTER_COLUMNS) {
    if (index.has(field.key)) continue;
    index.set(field.key, header.length);
    header.push(field.header);
    fields.push(field);
  }
  // 原有的行：价格列里的数字文字转回数字（读文件时格子都是文字），其余原样
  const nameCol = index.get('name');
  const body = trimmed.slice(1).map((row) => fields.map((field, i) => existingCell(field, row?.[i])));
  const skuCol = index.get('sku');
  const rowsBySku = new Map();
  for (const row of body) {
    const sku = clean(row[skuCol]);
    if (sku) rowsBySku.set(sku, rowsBySku.has(sku) ? null : row);
  }
  const added = [];
  const duplicate = [];
  const updated = [];
  for (const record of records ?? []) {
    if (record.sku && rowsBySku.has(record.sku)) {
      const row = rowsBySku.get(record.sku);
      const previous = row?.[nameCol];
      // 老版本写过的占位符，只能用本地保存的表单名称补齐。
      if (row && previous === MASTER_NAME_PENDING && record.submittedName && record.name === record.submittedName && record.name !== previous) {
        row[nameCol] = record.name;
        updated.push(record);
      } else duplicate.push(record.id);
      continue;
    }
    const row = header.map(() => '');
    for (const col of MASTER_COLUMNS) row[index.get(col.key)] = cellOf(col, record);
    body.push(row);
    if (record.sku) rowsBySku.set(record.sku, row);
    added.push(record.id);
  }
  if (!added.length) {
    for (const record of updated) {
      const { row, column } = masterNameCell(rows, record.sku);
      changes.push({ row, column, value: record.name });
    }
  }
  return { header, body, added, duplicate, updated, changes };
}

/**
 * 总表工作表（给 buildXlsx）：标准列按列定义设宽度和文本格式，用户自己加的列给默认宽度
 * @param {string[]} header
 * @param {(string|number)[][]} body
 * @returns {import('./xlsx-write.js').SheetSpec}
 */
export function masterSheetSpec(header, body) {
  const colOf = (h) => columnsByHeader.get(headerKey(h));
  return {
    name: MASTER_SHEET_NAME,
    rows: [header, ...body],
    widths: header.map((h) => colOf(h)?.width ?? 14),
    textColumns: header.map((h, i) => (colOf(h)?.text ? i : -1)).filter((i) => i >= 0),
  };
}

/**
 * 文件里的哪张表是总表：叫“上架总表”的，没有就第一张
 * @param {{name: string, rows: string[][], hidden?: boolean}[]} sheets
 */
export function pickMasterSheet(sheets) {
  const list = sheets ?? [];
  return list.find((s) => s.name === MASTER_SHEET_NAME) ?? list[0] ?? null;
}
