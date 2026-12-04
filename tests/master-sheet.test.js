// 上架总表：发布成功的商品 → 总表记录 → 追加进 上架总表.xlsx（原有的行和用户自己的列保留，按商品编码sku 去重）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MASTER_COLUMNS,
  MASTER_FILE_NAME,
  MASTER_NAME_PENDING,
  formatMasterTime,
  listingName,
  masterRecords,
  masterSheetSpec,
  mergeMasterRows,
  pickMasterSheet,
} from '../src/shared/master-sheet.js';
import { createMasterRepository, MASTER_KEY } from '../src/shared/master-store.js';
import { appendMasterFile, readMasterName, updateMasterName } from '../src/lib/master-file.js';
import { reconcileMasterNames } from '../src/lib/vc-catalog-names.js';
import { itemBrand, UNKNOWN_BRAND } from '../src/shared/brand-folders.js';
import { buildXlsx } from '../src/shared/xlsx-write.js';
import { readXlsxSheets } from '../src/shared/xlsx-read.js';
import { patchXlsxTextCells } from '../src/shared/xlsx-edit.js';
import { readZipEntries, replaceZipEntry, unzipEntry } from '../src/shared/zip.js';
import { fakeDir } from './helpers/fake-fs.js';

const HEADER = MASTER_COLUMNS.map((c) => c.header);
const AT = new Date(2026, 10, 20, 14, 5).getTime();

const item = (extra = {}) => ({
  id: '100114866451',
  skuId: '100114866451',
  url: 'https://item.jd.com/100114866451.html',
  edits: { vc: { marketPrice: 89.9, jdPrice: 69.9, costPrice: 50, agreementPrice: 55.5 } },
  product: { title: '维达（Vinda）抽纸 棉韧3层', brand: { name: '维达（Vinda）' } },
  ...extra,
});
const listing = { title: '棉韧抽纸 3层100抽*36包', brandTitle: '维达', prices: { marketPrice: 89.9, jdPrice: 69.9, costPrice: 50 }, upc: '6901236326411' };

test('延迟核对：按申请单补齐 SKU，按后台名称更新同一行，旧的写入快照不会覆盖新状态', async () => {
  const local = new Map();
  const repo = createMasterRepository({ get: async (key) => local.get(key), set: async (key, value) => local.set(key, value) });
  const dir = fakeDir();
  const applyId = '91e6f8cb89364c9b9a1b0d1db7baa075';
  const sku = '100461107374';
  const name = '七度空间萌睡安心裤超薄超长安睡裤夜用裤型 M-L 4条 80-120斤 360°防漏';
  const [initial] = masterRecords({ item: item(), res: { skuNames: {}, applyId, target: { categoryId: '44177' }, listing }, now: AT });
  await repo.add([initial]);
  assert.deepEqual(await repo.pending(), [], '未确认 SKU 前保存在插件里');
  assert.equal((await repo.namesPending()).length, 1);
  const lookupSku = async (record) => {
    assert.equal(record.applyId, applyId);
    assert.equal(record.categoryId, '44177');
    return sku;
  };
  await reconcileMasterNames(repo, { lookupSku, lookupNames: async () => ({}) });
  const placeholder = await repo.pending();
  await appendMasterFile(dir, placeholder);
  assert.equal(await readMasterName(dir, sku), MASTER_NAME_PENDING);
  await repo.markWritten([initial.id], AT, placeholder);
  await reconcileMasterNames(repo, { lookupNames: async (skus) => {
    assert.deepEqual(skus, [sku]);
    return { [sku]: name };
  } });
  await repo.markWritten([initial.id], AT, placeholder);
  const verified = await repo.pending();
  assert.equal(verified[0].id, initial.id);
  assert.equal(verified[0].name, name);
  const written = await appendMasterFile(dir, verified);
  assert.deepEqual(written.updated, [initial.id]);
  assert.equal(written.rows, 1);
  assert.equal(await readMasterName(dir, sku), name);
  assert.deepEqual(await repo.namesPending(), []);
});

test('历史名称校对：按 SKU 更新一个单元格，保留其他 Excel 部件和用户编辑', async () => {
  const sku = '100349530881';
  const oldName = '七度空间天山绒棉卫生巾极薄纯棉夜用透气姨妈巾290mm15片';
  const name = '七度空间天山绒棉卫生巾极薄纯棉夜用透气姨妈巾290mm15 敏肌适用 天山棉';
  const dir = fakeDir();
  const file = await dir.getFileHandle(MASTER_FILE_NAME, { create: true });
  file.data = buildXlsx([
    { name: '上架总表', rows: [['商品编码sku', '商品上架名称', '备注'], [sku, oldName, '保留笔记']] },
    { name: '对照', rows: [['用户的表']], hidden: true },
  ]);
  const before = readZipEntries(file.data);
  assert.equal(await readMasterName(dir, sku), oldName);
  await assert.rejects(updateMasterName(dir, { sku, previousName: '过期的值', name }), /名称已变化/);
  assert.equal(await updateMasterName(dir, { sku, previousName: oldName, name }), true);
  const after = readZipEntries(file.data);
  const changed = [];
  for (const [path, entry] of before) {
    if (!Buffer.from(await unzipEntry(entry)).equals(Buffer.from(await unzipEntry(after.get(path))))) changed.push(path);
  }
  assert.deepEqual(changed, ['xl/worksheets/sheet1.xml']);
  const xml = new TextDecoder();
  const first = xml.decode(await unzipEntry(before.get(changed[0])));
  const second = xml.decode(await unzipEntry(after.get(changed[0])));
  assert.equal(second.replace(/<c r="B2"[^>]*>.*?<\/c>/, ''), first.replace(/<c r="B2"[^>]*>.*?<\/c>/, ''));
  assert.equal(await readMasterName(dir, sku), name);
  assert.equal(await updateMasterName(dir, { sku, previousName: oldName, name }), false);
});

test('总表的列：品牌、商品上架名称、市场价、京东价、采购价、协议价、商品编码sku、上架参考链接、69码、上架时间', () => {
  assert.deepEqual(HEADER, ['品牌', '商品上架名称', '市场价', '京东价', '采购价', '协议价', '商品编码sku', '上架参考链接', '69码', '上架时间']);
  assert.equal(MASTER_FILE_NAME, '上架总表.xlsx');
});

test('masterRecords：每个京东分配的 SKU 一条；名称=页面品牌名+标题；价格按填进页面的；协议价、参考链接、69码带上', () => {
  const records = masterRecords({ item: item(), res: { skuIds: ['100448634314', '100448634315', '100448634314'], listing }, now: AT });
  assert.deepEqual(records.map((r) => r.sku), ['100448634314', '100448634315']);
  assert.deepEqual(
    { ...records[0], id: undefined },
    {
      id: undefined,
      sku: '100448634314',
      brand: '维达（Vinda）',
      name: '维达棉韧抽纸 3层100抽*36包',
      marketPrice: 89.9,
      jdPrice: 69.9,
      costPrice: 50,
      agreementPrice: 55.5,
      refUrl: 'https://item.jd.com/100114866451.html',
      upc: '6901236326411',
      publishedAt: AT,
      sourceSku: '100114866451',
    },
  );
  assert.notEqual(records[0].id, records[1].id);
});

test('masterRecords：没拿到 SKU 时记一条、商品编码sku 留空；没有条形码、协议价时留空；页面没读到品牌名时用品牌去掉括号', () => {
  const plain = item({ edits: { vc: { marketPrice: 10, jdPrice: 9, costPrice: 5 } } });
  const [r] = masterRecords({ item: plain, res: { skuIds: [], listing: { ...listing, brandTitle: '', upc: '' } }, now: AT });
  assert.equal(r.sku, '');
  assert.equal(r.upc, '');
  assert.equal(r.agreementPrice, null);
  assert.equal(r.name, '维达棉韧抽纸 3层100抽*36包');
  assert.equal(r.marketPrice, 89.9, '价格以填进页面的为准');
});

test('listingName：标题已经以品牌开头时不重复', () => {
  assert.equal(listingName('维达', '维达抽纸'), '维达抽纸');
  assert.equal(listingName('', '抽纸'), '抽纸');
  assert.equal(listingName('维达', '抽纸'), '维达抽纸');
});

test('itemBrand：编辑里改过的品牌优先，没有品牌时为未识别品牌', () => {
  assert.equal(itemBrand({ product: { brand: { name: '华为（HUAWEI）' } } }), '华为（HUAWEI）');
  assert.equal(itemBrand({ edits: { brandName: ' 荣耀 ' }, product: { brand: { name: '华为' } } }), '荣耀');
  assert.equal(itemBrand({ edits: { brandName: 123 }, product: { brand: { name: '华为' } } }), '华为');
  assert.equal(itemBrand({ product: { brand: { name: 123 } } }), UNKNOWN_BRAND);
  assert.equal(itemBrand({ product: null }), UNKNOWN_BRAND);
});

test('formatMasterTime：本地时间到分钟', () => {
  assert.equal(formatMasterTime(AT), '2026-11-20 14:05');
  assert.equal(formatMasterTime(NaN), '');
});

test('mergeMasterRows：没有文件时建表头；新记录追加在后面，价格是数字', () => {
  const records = masterRecords({ item: item(), res: { skuIds: ['100448634314'], listing }, now: AT });
  const res = mergeMasterRows([], records);
  assert.deepEqual(res.header, HEADER);
  assert.deepEqual(res.body, [['维达（Vinda）', '维达棉韧抽纸 3层100抽*36包', 89.9, 69.9, 50, 55.5, '100448634314', 'https://item.jd.com/100114866451.html', '6901236326411', '2026-11-20 14:05']]);
  assert.deepEqual(res.added, [records[0].id]);
});

test('mergeMasterRows：原有的行原样保留（手动改过的也不动），同一个商品编码sku 不重复写；用户加的列保留，缺的标准列补在最后', () => {
  const existing = [
    ['品牌', '商品上架名称', '我的备注', '市场价', '京东价', '采购价', '协议价', '商品编码sku', '上架参考链接', '69码'],
    ['维达', '手动改过的名字', '好卖', '100', '90', '60.5', '', '100448634314', 'https://item.jd.com/1.html', ''],
    ['', '', '', '', '', '', '', '', '', ''],
  ];
  const records = [
    ...masterRecords({ item: item(), res: { skuIds: ['100448634314'], listing }, now: AT }),
    ...masterRecords({ item: item(), res: { skuIds: ['100448634999'], listing }, now: AT + 1 }),
    ...masterRecords({ item: item(), res: { skuIds: [], listing }, now: AT + 2 }),
  ];
  const res = mergeMasterRows(existing, records);
  assert.deepEqual(res.header, [...existing[0], '上架时间']);
  assert.deepEqual(res.body[0], ['维达', '手动改过的名字', '好卖', 100, 90, 60.5, '', '100448634314', 'https://item.jd.com/1.html', '', '']);
  assert.equal(res.body.length, 3, '空行去掉，已有的 SKU 没再写，新 SKU 和没 SKU 的各一行');
  assert.equal(res.body[1][2], '', '用户自己的列在新行里留空');
  assert.equal(res.body[1][7], '100448634999');
  assert.equal(res.body[1][10], '2026-11-20 14:05');
  assert.equal(res.body[2][7], '');
  assert.deepEqual(res.duplicate, [records[0].id]);
  assert.deepEqual(res.added, [records[1].id, records[2].id]);
});

test('masterSheetSpec：商品编码sku、参考链接、69码设成文本格式；pickMasterSheet 找“上架总表”，没有就第一张', () => {
  const spec = masterSheetSpec(HEADER, []);
  assert.equal(spec.name, '上架总表');
  assert.deepEqual(spec.textColumns, [6, 7, 8]);
  assert.equal(spec.widths.length, HEADER.length);
  assert.equal(pickMasterSheet([{ name: 'a' }, { name: '上架总表' }]).name, '上架总表');
  assert.equal(pickMasterSheet([{ name: 'a' }]).name, 'a');
  assert.equal(pickMasterSheet([]), null);
});

function memory() {
  const data = {};
  return { get: async (k) => structuredClone(data[k]), set: async (k, v) => (data[k] = structuredClone(v)), data };
}

test('createMasterRepository：新记录待写入；写进文件后标记，同一条不重复添加', async () => {
  const storage = memory();
  const repo = createMasterRepository(storage);
  const records = masterRecords({ item: item(), res: { skuIds: ['1004486343141', '1004486343142'], listing }, now: AT });
  await repo.add(records);
  await repo.add(records);
  assert.equal((await repo.list()).length, 2);
  await repo.markWritten([records[0].id], 99);
  assert.deepEqual((await repo.pending()).map((r) => r.id), [records[1].id]);
  assert.equal(storage.data[MASTER_KEY][0].writtenAt, 99);
});

test('appendMasterFile：没有文件时新建；再写一次时保留原有的行和用户加的工作表，按商品编码sku 去重', async () => {
  const dir = fakeDir('JDMove');
  const first = masterRecords({ item: item(), res: { skuIds: ['100448634314'], listing }, now: AT });
  const res1 = await appendMasterFile(dir, first);
  assert.equal(res1.file, 'JDMove/上架总表.xlsx');
  assert.deepEqual(res1.added, [first[0].id]);

  // 用户在 Excel 里改了名字、加了一张自己的表
  const [sheet] = await readXlsxSheets(dir.read(MASTER_FILE_NAME));
  const edited = sheet.rows.map((row, i) => (i === 1 ? row.map((c, j) => (j === 1 ? '我改的名字' : c)) : row));
  await (await dir.getFileHandle(MASTER_FILE_NAME)).createWritable().then((w) => w.write(buildXlsx([{ name: '上架总表', rows: edited }, { name: '笔记', rows: [['随便写']] }])));

  const second = [...first, ...masterRecords({ item: item(), res: { skuIds: ['100448634999'], listing }, now: AT + 60e3 })];
  const res2 = await appendMasterFile(dir, second);
  assert.deepEqual(res2.duplicate, [first[0].id]);
  assert.equal(res2.rows, 2);
  const sheets = await readXlsxSheets(dir.read(MASTER_FILE_NAME));
  assert.deepEqual(sheets.map((s) => s.name), ['上架总表', '笔记']);
  assert.deepEqual(sheets[0].rows.map((r) => r[1]), ['商品上架名称', '我改的名字', '维达棉韧抽纸 3层100抽*36包']);
  assert.deepEqual(sheets[0].rows.map((r) => r[6]), ['商品编码sku', '100448634314', '100448634999']);
  assert.deepEqual(sheets[1].rows, [['随便写']]);
});

test('appendMasterFile：文件读不出来时不覆盖', async () => {
  const dir = fakeDir('JDMove');
  await (await dir.getFileHandle(MASTER_FILE_NAME, { create: true })).createWritable().then((w) => w.write(new Uint8Array([1, 2, 3])));
  await assert.rejects(appendMasterFile(dir, masterRecords({ item: item(), res: { skuIds: ['1'], listing }, now: AT })), /读不出来/);
  assert.deepEqual([...dir.read(MASTER_FILE_NAME)], [1, 2, 3]);
});

test('mergeMasterRows：保留超过表头长度的无表头备注列，且缺失的标准列补在所有列之后不覆盖原数据', () => {
  const existing = [
    ['被误改的A1', '商品上架名称', '市场价', '京东价', '采购价', '协议价', '商品编码sku', '上架参考链接', '69码', '上架时间'],
    ['润本', '皴裂膏', '33.9', '28.7', '25.46', '26.8', '100460902678', 'https://item.jd.com/100151222765.html', '', '2026-12-02 23:14', '图片重新做', '这个位置已填写在线表格'],
  ];
  const records = masterRecords({ item: item(), res: { skuIds: ['100448634999'], listing }, now: AT });
  const res = mergeMasterRows(existing, records);
  assert.equal(res.header.length, 13);
  assert.equal(res.header[10], '');
  assert.equal(res.header[11], '');
  assert.equal(res.header[12], '品牌');
  assert.equal(res.body[0][10], '图片重新做');
  assert.equal(res.body[0][11], '这个位置已填写在线表格');
  assert.equal(res.body[1][0], '');
  assert.equal(res.body[1][12], '维达（Vinda）');

  // 表头齐全时也保留无表头备注列
  const intact = [[...HEADER], existing[1]];
  const res2 = mergeMasterRows(intact, records);
  assert.equal(res2.header.length, 12);
  assert.equal(res2.body[0][10], '图片重新做');
  assert.equal(res2.body[0][11], '这个位置已填写在线表格');
  assert.equal(res2.body[1][0], '维达（Vinda）');
});

test('masterRecords + createMasterRepository：没拿到 SKU 且没有申请单号时，不卡死在待核对，直接写入总表留空 SKU', async () => {
  const storage = memory();
  const repo = createMasterRepository(storage);
  const [r] = masterRecords({ item: item(), res: { skuIds: [], skuNames: {}, applyId: '', listing }, now: AT });
  assert.equal(r.sku, '');
  assert.equal(r.name, '维达棉韧抽纸 3层100抽*36包');
  assert.equal(r.nameStatus, undefined);
  await repo.add([r]);
  assert.equal((await repo.pending()).length, 1);
  assert.equal((await repo.namesPending()).length, 0);
});

test('patchXlsxTextCells：工作表里省略 r 属性的 <row> 和 <c> 也能按顺位精准更新名称', async () => {
  const sku = '100350489833';
  const base = buildXlsx([{ name: '上架总表', rows: [['商品编码sku', '商品上架名称'], [sku, MASTER_NAME_PENDING]] }]);
  const entries = readZipEntries(base);
  const xml = new TextDecoder().decode(await unzipEntry(entries.get('xl/worksheets/sheet1.xml')));
  const noRef = xml.replace(/<row r="\d+">/g, '<row>').replace(/<c r="[A-Z]+\d+"/g, '<c');
  const bytes = replaceZipEntry(entries, 'xl/worksheets/sheet1.xml', new TextEncoder().encode(noRef));
  const patched = await patchXlsxTextCells(bytes, '上架总表', [{ row: 2, column: 1, name: '白猫测试商品' }]);
  const [sheet] = await readXlsxSheets(patched);
  assert.deepEqual(sheet.rows, [['商品编码sku', '商品上架名称'], [sku, '白猫测试商品']]);
});
