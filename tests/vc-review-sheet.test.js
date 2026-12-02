// 发布前检查表的读回：按商品的模板校验、整行不导入的规则、模板名的写法（表格生成见 review-workbook.test.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildReview, reviewTemplate } from '../src/shared/vc-review.js';
import { parseReviewSheet, planReviewImport, resolveTemplateCell, REVIEW_HEADER_MISSING } from '../src/shared/vc-review-sheet.js';
import { reviewWorkbook } from '../src/shared/review-workbook.js';
import { parseReviewBook } from '../src/shared/review-workbook-import.js';
import { buildXlsx } from '../src/shared/xlsx-write.js';
import { readXlsxSheets } from '../src/shared/xlsx-read.js';
import { mergeSettings } from '../src/shared/settings.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(`../templates/vc/${f}`, import.meta.url), 'utf8'));
const index = read('index.json');
const catalog = { entries: index.templates, byId: new Map(index.templates.map((e) => [e.categoryId, read(e.file)])) };
const settings = mergeSettings({});
const IMG = 'https://img14.360buyimg.com/a.jpg';
const link = (id) => `https://item.jd.com/${id}.html`;

const item = (id, cateIds, edits = {}) => ({
  id,
  skuId: id,
  url: link(id),
  edits,
  product: {
    skuId: id,
    title: `商品${id}`,
    brand: { id: 1, name: '品牌' },
    params: [],
    mainImages: [IMG],
    detailImages: [IMG],
    vc: { cateIds, brandId: 1, model: 'M', lengthMm: 300, widthMm: 200, heightMm: 100, weightKg: 1 },
  },
});
const TISSUE = item('100000000001', ['15901', '15902', '15908', '31403'], { vc: { marketPrice: 99 }, attrOverrides: { 层数: '3层' } });
const BARE = item('100000000002', []);
const WIPES = item('100000000003', ['15901', '15902', '15911']);
const ITEMS = [TISSUE, BARE, WIPES];

const rowsOf = (items) =>
  items.map((it) => {
    const match = reviewTemplate({ product: it.product, edits: it.edits, settings, catalog });
    return { item: it, edits: it.edits, match, review: buildReview({ product: it.product, edits: it.edits, settings, template: match.template }) };
  });
const ctx = (drafts = new Map()) => ({ items: ITEMS, drafts, catalog, settings });

test('导出 → Excel → 读回 → 导入：没改的不算修改，填了的按商品的模板写进编辑内容', async () => {
  const sheets = await readXlsxSheets(buildXlsx(reviewWorkbook({ rows: rowsOf(ITEMS), catalog })));
  const set = (name, header, v) => {
    const sheet = sheets.find((s) => s.name === name);
    sheet.rows[1][sheet.rows[0].indexOf(header)] = v;
  };
  set('附表1-抽纸-常规抽纸', '*采购价(元)', '50.5');
  set('附表1-抽纸-常规抽纸', '*SKU属性:纸张尺寸', '195*133');
  set('未匹配模板', '*上架模板', '湿巾');
  set('未匹配模板', '*京东价(元)', '¥1,299');
  set('附表2-湿巾', '*商品属性:是否消字号商品', '非消字号');
  const book = parseReviewBook(sheets);
  assert.equal(book.error, undefined);
  const plan = planReviewImport(book.entries, ctx());
  assert.deepEqual(plan.problems, []);
  assert.equal(plan.unchanged, 0);
  const [tissue, wipes, bare] = plan.updates;
  assert.deepEqual(tissue.changes, ['采购价(元)', '纸张尺寸']);
  assert.equal(tissue.edits.cateList, undefined, '导出时写的模板名原样导回，不变成手动指定类目');
  assert.deepEqual(tissue.edits.attrOverrides, { 层数: '3层', 纸张尺寸: '195*133' });
  assert.deepEqual(wipes.changes, ['是否消字号商品']);
  assert.deepEqual(bare.changes, ['上架模板', '京东价(元)']);
  assert.deepEqual(bare.edits.cateList, ['15901', '15902', '15911']);
  assert.equal(bare.edits.vc.jdPrice, 1299);
});

test('导入：属性的下拉值存成选项原文；旧表的“属性:xx”列也认', () => {
  const rows = [
    ['商品链接', '属性:香型'],
    [link('100000000003'), '无香'],
  ];
  const plan = planReviewImport(parseReviewSheet(rows).entries, ctx());
  assert.equal(plan.updates[0].edits.attrOverrides.香型, '无香型');
});

test('导入发布标题：° 按京麦规则计 2，60 保留原文，61 的行提示超长', () => {
  const atLimit = `${'a'.repeat(58)}°`;
  const tooLong = `a${atLimit}`;
  const rows = [['商品链接', '发布标题'], [TISSUE.url, atLimit], [WIPES.url, tooLong]];
  const plan = planReviewImport(parseReviewSheet(rows).entries, ctx());
  assert.deepEqual(plan.updates.map((u) => [u.id, u.edits.title]), [[TISSUE.id, atLimit]]);
  assert.equal(plan.problems.length, 1);
  assert.match(plan.problems[0].text, /商品标题.*超过 60 个字符（实际 61，超出 1）/);
});

test('planReviewImport：一行里有一个值不对整行不导入；模板里没有的属性忽略并提醒；不在弹窗里的商品、重复行报错', () => {
  const rows = [
    ['商品链接', '上架模板', '京东价', '包装长(mm)', '属性:是否消字号商品', '属性:层数'],
    [link('100000000003'), '', '19.9', '3000', '', ''],
    [link('100000000003'), '', '', '', '是', ''],
    [link('100000000002'), '湿巾', '', '', '非消字号', '3层'],
    [link('100000000002'), '', '9', '', '', ''],
    [link('999999999999'), '', '9', '', '', ''],
    [link('100000000001'), '不存在的模板', '9', '', '', ''],
  ];
  const plan = planReviewImport(parseReviewSheet(rows).entries, ctx());
  const texts = plan.problems.map((p) => `${p.row}:${p.level}:${p.text}`);
  assert.match(texts[0], /^2:error:包装长\(mm\)“3000”超出本类目允许的范围（1~2900 mm），这一行没有导入/);
  assert.match(texts[1], /^3:error:和第 2 行是同一个商品/);
  assert.match(texts[2], /^4:warn:模板「湿巾」没有这些属性，已忽略：层数/);
  assert.match(texts[3], /^5:error:和第 4 行是同一个商品/);
  assert.match(texts[4], /^6:error:这个商品不在这次发布的商品里/);
  assert.match(texts[5], /^7:error:上架模板“不存在的模板”找不到/);
  assert.deepEqual(plan.updates.map((u) => u.id), ['100000000002']);
  assert.deepEqual(plan.updates[0].edits.attrOverrides, { 是否消字号商品: '非消字号' });
});

test('planReviewImport：以弹窗里正在改的内容为准；“自动”改回自动匹配；下拉值对不上整行不导入', () => {
  const drafts = new Map([[TISSUE.id, { ...TISSUE.edits, cateList: ['15901', '15902', '15908', '44478'] }]]);
  const rows = [
    ['商品链接', '上架模板', '属性:是否消字号商品'],
    [link('100000000001'), '自动', ''],
    [link('100000000003'), '', '是'],
  ];
  const plan = planReviewImport(parseReviewSheet(rows).entries, ctx(drafts));
  assert.deepEqual(plan.updates[0].changes, ['上架模板']);
  assert.equal(plan.updates[0].edits.cateList, undefined);
  assert.match(plan.problems[0].text, /是否消字号商品“是”不是可选值/);
});

test('parseReviewSheet 兼容旧版价格/ERP 表，源标题仅供核对', () => {
  assert.equal(parseReviewSheet([['京东价'], ['9']]).error, REVIEW_HEADER_MISSING);
  const rows = [
    ['商品链接', 'SKU', '商品标题（仅供核对，导入时不读）', '市场价（元）', '京东价（元）', '采购价（元）', '采购员ERP', '销售员ERP'],
    [link('100000000003'), '100000000003', '源标题', '29.9', '19.9', '12', 'a.b', 'a.b'],
  ];
  const sheet = parseReviewSheet(rows);
  assert.deepEqual(sheet.entries[0].values, { marketPrice: '29.9', jdPrice: '19.9', costPrice: '12', buyer: 'a.b', saler: 'a.b' });
  const plan = planReviewImport(sheet.entries, ctx());
  assert.deepEqual(plan.updates[0].edits.vc, { marketPrice: 29.9, jdPrice: 19.9, costPrice: 12, erpCode: 'a.b' });
  const mismatch = parseReviewSheet([['商品链接', 'SKU', '京东价'], [link('100000000003'), '100000000001', '9']]);
  assert.match(mismatch.errors[0].message, /不一致/);
});

test('parseReviewSheet：SKU 可用数字或完整的科学计数法，截短时报告错误', () => {
  const sheet = parseReviewSheet([
    ['SKU(核对用)', ' *京东价（元） ', '采购员 ERP'],
    [' 100114866451 ', '9', 'a.b'],
    ['100114866452.0', '9'],
    ['1.00114866453E+11', '9'],
    ['1.00115E+11', '9'],
    ['abc', '9'],
  ]);
  assert.deepEqual(sheet.entries.map((row) => row.skuId), ['100114866451', '100114866452', '100114866453']);
  assert.deepEqual(sheet.entries[0].values, { jdPrice: '9', buyer: 'a.b' });
  assert.match(sheet.errors[0].message, /科学计数法/);
  assert.match(sheet.errors[1].message, /不是商品编号/);
});

test('resolveTemplateCell：模板名、四级类目名、“三级 > 四级”、类目ID都认；乳霜纸优先是独立的三级类目', () => {
  assert.equal(resolveTemplateCell(catalog, '抽纸'), '15908:31403', '不是末级的三级类目用录制模板的四级类目');
  assert.equal(resolveTemplateCell(catalog, '常规抽纸'), '15908:31403');
  assert.equal(resolveTemplateCell(catalog, '抽纸 > 悬挂式抽纸'), '15908:44478');
  assert.equal(resolveTemplateCell(catalog, '44477'), '15909:44477');
  assert.equal(resolveTemplateCell(catalog, '乳霜纸'), '52259:52259');
  assert.equal(resolveTemplateCell(catalog, '抽纸>乳霜纸'), '15908:31404');
  assert.equal(resolveTemplateCell(catalog, '家庭清洁/纸品 > 清洁纸品 > 湿巾'), '15911:15911');
  assert.equal(resolveTemplateCell(catalog, '自动'), '');
  assert.equal(resolveTemplateCell(catalog, '面巾纸'), null);
});

test('resolveTemplateCell：和模板目录的顺序无关；只写四级类目名时重名不猜', () => {
  const reversed = { entries: [...index.templates].reverse(), byId: catalog.byId };
  assert.equal(resolveTemplateCell(reversed, '乳霜纸'), '52259:52259');
  assert.equal(resolveTemplateCell(reversed, '常规抽纸'), '15908:31403');
  const twin = read('15908.json');
  const clash = { ...twin, categoryId: '90000', path: [{ id: '1', name: 'A' }, { id: '90000', name: '别的抽纸' }], categoryName: '别的抽纸' };
  const withClash = { entries: [...index.templates, { categoryId: '90000', leafIds: [] }], byId: new Map([...catalog.byId, ['90000', clash]]) };
  assert.equal(resolveTemplateCell(withClash, '悬挂式抽纸'), null, '两个模板都有这个四级类目');
  assert.equal(resolveTemplateCell(withClash, '抽纸 > 悬挂式抽纸'), '15908:44478');
});

test('总净含量同时有精确数值和区间时，导出和改填使用带单位的精确值', async () => {
  const oil = item('710003', ['34884', '34885', '34890']);
  oil.product.params = [{ name: '总净含量', value: '900mL' }, { name: '包装规格', value: '1桶' }];
  const sheets = await readXlsxSheets(buildXlsx(reviewWorkbook({ rows: rowsOf([oil]), catalog })));
  const sheet = sheets.find((s) => s.name.startsWith('附表1'));
  const col = sheet.rows[0].indexOf('*SKU属性:总净含量');
  assert.equal(sheet.rows[1][col], '900mL');
  assert.equal(sheet.rows[1][sheet.rows[0].indexOf('*SKU属性:包装规格')], '1桶');
  sheet.rows[1][col] = '1.5L';
  const book = parseReviewBook(sheets);
  const plan = planReviewImport(book.entries, { items: [oil], drafts: new Map(), catalog, settings, base: book.base });
  assert.equal(plan.updates[0].edits.attrOverrides['总净含量'], '1.5L');
});

test('湿巾单包片数同时有必填数值和可选区间时，导出自动值与手动改填都按精确片数处理', async () => {
  const wipes = item('710004', ['15901', '15902', '15911']);
  wipes.product.title = '维达（Vinda）杀菌湿巾 80片*8包';
  const sheets = await readXlsxSheets(buildXlsx(reviewWorkbook({ rows: rowsOf([wipes]), catalog })));
  const sheet = sheets.find((s) => s.name.startsWith('附表1'));
  const col = sheet.rows[0].indexOf('*SKU属性:单包片数');
  assert.equal(sheet.rows[1][col], '80片');
  sheet.rows[1][col] = '60';
  const book = parseReviewBook(sheets);
  const plan = planReviewImport(book.entries, { items: [wipes], drafts: new Map(), catalog, settings, base: book.base });
  assert.deepEqual(plan.problems, []);
  assert.equal(plan.updates[0].edits.attrOverrides['单包片数'], '60片');
});
