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
import { appendMasterFile } from '../src/lib/master-file.js';
import { reconcileMasterSkus } from '../src/lib/vc-application-sku.js';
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

test('延迟分配 SKU：发布成功时保存表单名称，重开面板可按申请单补编号，过期快照和重复回调不会覆盖记录', async () => {
  const storage = memory();
  const repo = createMasterRepository(storage);
  const dir = fakeDir();
  const applyId = '91e6f8cb89364c9b9a1b0d1db7baa075';
  const sku = '100461107374';
  const name = '萌睡安心裤超薄超长  M-L 4条 360°防漏';
  const [initial] = masterRecords({ item: item(), res: { applyId, target: { categoryId: '44177' }, listing: { ...listing, submittedName: name } }, now: AT });
  await repo.add([initial]);
  assert.equal((await repo.list())[0].name, name);
  assert.deepEqual(await repo.pending(), [], '已记下名称，等 SKU 补齐再写一行');
  const reopened = createMasterRepository(storage);
  let checks = 0;
  const lookupSku = async (record) => {
    assert.equal(record.applyId, applyId);
    assert.equal(record.categoryId, '44177');
    return ++checks === 1 ? '' : sku;
  };
  await reconcileMasterSkus(reopened, { lookupSku, now: AT + 1000 });
  assert.equal(checks, 0);
  await reconcileMasterSkus(reopened, { lookupSku, now: AT + 60_000 });
  assert.deepEqual((await reopened.skusPending()).map((r) => r.name), [name]);
  await reconcileMasterSkus(reopened, { lookupSku, now: AT + 120_000 });
  await reopened.markWritten([initial.id], AT + 130_000, [initial]);
  await reopened.resolveSkus([{ id: initial.id, sku: '100461107375', name: '其他商品' }]);
  const [record] = await reopened.pending();
  assert.deepEqual([record.id, record.sku, record.name], [initial.id, sku, name]);
  const result = await appendMasterFile(dir, [record]);
  assert.deepEqual(result.added, [record.id]);
  await reopened.markWritten(result.added, AT + 140_000, [record]);
  await reconcileMasterSkus(reopened, { lookupSku });
  assert.equal(checks, 2, '拿到 SKU 就结束回填');
  assert.deepEqual(await reopened.skusPending(), []);
  assert.deepEqual(await reopened.pending(), []);
  const [sheet] = await readXlsxSheets(dir.read(MASTER_FILE_NAME));
  assert.deepEqual([sheet.rows[1][1], sheet.rows[1][6]], [name, sku]);
});

test('已取得 SKU：即使目录名称不同或未同步，也立即把表单原文写进总表，重开面板不会再发起查询', async () => {
  const storage = memory();
  const repo = createMasterRepository(storage);
  const dir = fakeDir();
  const sku = '100350828087';
  const name = '手口湿巾  10抽*10包';
  const records = masterRecords({ item: item(), res: {
    skuIds: [sku], skuNames: { [sku]: '目录中的旧名称' }, applyId: 'old-apply', target: { categoryId: '22491' },
    listing: { ...listing, submittedName: name },
  }, now: AT });
  await repo.add(records);
  const pending = await repo.pending();
  assert.equal(pending[0].name, name);
  assert.equal(pending[0].nameStatus, undefined);
  const { added } = await appendMasterFile(dir, pending);
  await repo.markWritten(added, AT, pending);
  const reopened = createMasterRepository(storage);
  let calls = 0;
  const lookupSku = async () => { calls++; return ''; };
  await reconcileMasterSkus(reopened, { now: AT + 120_000, lookupSku });
  assert.equal(calls, 0);
  assert.deepEqual(await reopened.skusPending(), []);
  const [sheet] = await readXlsxSheets(dir.read(MASTER_FILE_NAME));
  assert.deepEqual([sheet.rows[1][1], sheet.rows[1][6]], [name, sku]);
});

test('单规格表单返回多个编号时，每行保存本次填写的同一个商品名称', () => {
  const records = masterRecords({
    item: item(), res: { skuIds: ['100350828087', '100350828241'], listing: { ...listing, submittedName: '湿巾 20抽*4包' } },
  });
  assert.deepEqual(records.map((r) => [r.sku, r.name]), [['100350828087', '湿巾 20抽*4包'], ['100350828241', '湿巾 20抽*4包']]);
});

test('升级时分别处理还没写入的旧记录和已经写入的历史记录', async () => {
  const storage = memory();
  const old = {
    id: 'waiting', sku: '100350828087', brand: '润本（RUNBEN）', name: '目录名称', nameStatus: 'verified',
    requestedName: '润本手口湿巾  10抽', expectedName: '润本手口湿巾  10抽',
  };
  storage.data[MASTER_KEY] = [old, { ...old, id: 'written', sku: '100350828241', writtenAt: AT }];
  const repo = createMasterRepository(storage);
  assert.deepEqual((await repo.list()).map((r) => r.name), ['手口湿巾  10抽', '目录名称']);
  assert.deepEqual((await repo.pending()).map((r) => r.id), ['waiting']);
  assert.deepEqual(await repo.skusPending(), []);
});

test('升级后旧占位符可用保存的表单值补齐，保留手工名称和其他工作表，只更新目标单元格', async () => {
  const storage = memory();
  const sku = '100349530881';
  const otherSku = '100349530882';
  const name = '萌睡安心裤  M-L 4条';
  const old = { id: 'old', sku, brand: '七度空间', name: MASTER_NAME_PENDING, nameStatus: 'pending', requestedName: name, expectedName: '七度空间' + name, writtenAt: AT };
  storage.data[MASTER_KEY] = [old, { ...old, id: 'other', sku: otherSku, submittedName: name, requestedName: null }];
  const dir = fakeDir();
  const file = await dir.getFileHandle(MASTER_FILE_NAME, { create: true });
  file.data = buildXlsx([
    { name: '上架总表', rows: [['商品编码sku', '商品上架名称', '备注'], [sku, MASTER_NAME_PENDING, '保留笔记'], [otherSku, '手工名称']] },
    { name: '对照', rows: [['用户的表']], hidden: true },
  ]);
  const before = readZipEntries(file.data);
  const repo = createMasterRepository(storage);
  assert.deepEqual(await repo.skusPending(), []);
  const pending = await repo.pending();
  assert.equal(pending.length, 2);
  const result = await appendMasterFile(dir, pending);
  assert.deepEqual(result.updated, ['old']);
  assert.deepEqual(result.duplicate, ['other']);
  await repo.markWritten([...result.updated, ...result.duplicate], AT + 1, pending);
  assert.deepEqual(await repo.pending(), []);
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
  const [sheet] = await readXlsxSheets(file.data);
  assert.deepEqual(sheet.rows.slice(1).map((r) => r[1]), [name, '手工名称']);
});

test('总表的列：品牌、商品上架名称、市场价、京东价、采购价、协议价、商品编码sku、上架参考链接、69码、上架时间', () => {
  assert.deepEqual(HEADER, ['品牌', '商品上架名称', '市场价', '京东价', '采购价', '协议价', '商品编码sku', '上架参考链接', '69码', '上架时间']);
  assert.equal(MASTER_FILE_NAME, '上架总表.xlsx');
});

test('masterRecords：兼容只有品牌和标题的旧发布结果，每个京东分配的 SKU 一条；价格按填进页面的；协议价、参考链接、69码带上', () => {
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

test('appendMasterFile：商品值盖住表头、旧版又在末尾补列时，新旧记录都归回原列', async () => {
  const dir = fakeDir();
  const file = await dir.getFileHandle(MASTER_FILE_NAME, { create: true });
  const records = masterRecords({ item: item(), res: { skuIds: ['100448634314'], listing }, now: AT });
  const data = ['旧品牌', '已上架商品', 41, 32, 23, 14, '100448634310', 'https://item.jd.com/123456.html', '0691234567890', '2026-11-19 16:00'];
  for (const [column, label] of HEADER.entries()) {
    const header = [...HEADER, '备注', label];
    header[column] = data[1];
    const old = [...data, '人工备注'];
    const split = [...data, '后续批次', data[column]];
    split[6] = '100448634311';
    if (column === 6) split[11] = split[6];
    split[column] = '';
    file.data = buildXlsx([{ name: '上架总表', rows: [header, old, split] }]);
    const result = await appendMasterFile(dir, records);
    assert.deepEqual(result.added, [records[0].id], label);
    const [sheet] = await readXlsxSheets(file.data);
    assert.deepEqual(sheet.rows[0], [...HEADER, '备注'], label);
    assert.deepEqual(sheet.rows[1], old.map(String), label);
    assert.deepEqual(sheet.rows[2], [...data.slice(0, 6), '100448634311', ...data.slice(7), '后续批次'].map(String), label);
    assert.deepEqual(sheet.rows[3], ['维达（Vinda）', '维达棉韧抽纸 3层100抽*36包', '89.9', '69.9', '50', '55.5', '100448634314', item().url, listing.upc, '2026-11-20 14:05'], label);
    assert.deepEqual((await appendMasterFile(dir, records)).duplicate, [records[0].id], label);
  }
});

test('appendMasterFile：列换序、插入备注和空列后按真实表头写齐，缺失值留在各自的列', async () => {
  const dir = fakeDir();
  const file = await dir.getFileHandle(MASTER_FILE_NAME, { create: true });
  const header = ['上架时间', '６９码', '备注', '协议价', '', '采购价', '上架参考链接', '商品编码 ＳＫＵ', '京东价', '市场价', '商品上架名称', '品牌'];
  file.data = buildXlsx([{ name: '上架总表', rows: [header, ['', '', '保留这条备注', '', '无表头备注']] }]);
  const records = masterRecords({ item: item(), res: { skuIds: ['100448634314'], listing }, now: AT });
  const partial = { ...records[0], id: 'partial', sku: '', upc: '', agreementPrice: null };
  await appendMasterFile(dir, [...records, partial]);
  const [sheet] = await readXlsxSheets(file.data);
  const expected = ['2026-11-20 14:05', listing.upc, '', '55.5', '', '50', item().url, records[0].sku, '69.9', '89.9', records[0].name, records[0].brand];
  assert.deepEqual(sheet.rows, [header, ['', '', '保留这条备注', '', '无表头备注'], expected, expected.map((v, i) => [1, 3, 7].includes(i) ? '' : v)]);
});

test('mergeMasterRows：重排过的表里恢复被正文覆盖的表头，保留独立的自定义列', () => {
  const [record] = masterRecords({ item: item(), res: { skuIds: ['100448634314'], listing }, now: AT });
  const header = ['备注', ...HEADER.toReversed()];
  const name = header.indexOf('商品上架名称');
  const code = header.indexOf('69码');
  header[code] = '先前发布的商品';
  const row = Array(header.length).fill('');
  row[0] = '备注';
  row[name] = header[code];
  row[code] = '0123456789012';
  const merged = mergeMasterRows([header, row], [record]);
  assert.deepEqual(merged.header, ['备注', ...HEADER.toReversed()]);
  assert.equal(merged.body[0][0], '备注');
  assert.equal(merged.body[0][code], '0123456789012');
  assert.equal(merged.body[1][code], listing.upc);

  const moved = ['标记', ...HEADER.slice(1), '品牌'];
  const manual = ['标记', '手工商品', '', '', '', '', '', '', '', '', '手工品牌'];
  const result = mergeMasterRows([moved, manual], [record]);
  assert.deepEqual(result.header, moved);
  assert.deepEqual(result.body[0], manual);
  assert.equal(result.body[1].at(-1), record.brand);
  const customBrand = [['手工品牌', ...moved.slice(1)], manual];
  assert.deepEqual(mergeMasterRows(customBrand, [record]).header, customBrand[0]);
});

test('appendMasterFile：仅回填已有 SKU 时原位修复拆列，保留行号、价格类型和其他工作表', async () => {
  const dir = fakeDir();
  const file = await dir.getFileHandle(MASTER_FILE_NAME, { create: true });
  const [record] = masterRecords({ item: item(), res: { skuIds: ['100448634314'], listing }, now: AT });
  const header = [...HEADER, '采购价'];
  header[4] = '已核实名称';
  const first = ['旧品牌', '已核实名称', 20, 18, 12, 14, '100448634310'];
  const split = ['旧品牌', MASTER_NAME_PENDING, 30, 27, '', 25, record.sku, '', '', '', 19.5];
  file.data = buildXlsx([{ name: '上架总表', rows: [header, first, [], split] }, { name: '笔记', rows: [['我的备注']] }]);
  const original = readZipEntries(file.data);
  const res = await appendMasterFile(dir, [{ ...record, submittedName: record.name }]);
  assert.deepEqual(res.added, []);
  assert.deepEqual(res.updated, [record.id]);
  const [sheet] = await readXlsxSheets(file.data);
  assert.equal(sheet.rows[0][4], '采购价');
  assert.equal(sheet.rows[0][10], '');
  assert.deepEqual(sheet.rows[2], []);
  assert.equal(sheet.rows[3][1], record.name);
  assert.equal(sheet.rows[3][4], '19.5');
  assert.equal(sheet.rows[3][10], '');
  const after = readZipEntries(file.data);
  const path = 'xl/worksheets/sheet1.xml';
  assert.match(new TextDecoder().decode(await unzipEntry(after.get(path))), /<c r="E4"><v>19\.5<\/v><\/c>/);
  for (const [entry, data] of original) {
    if (entry !== path) assert.deepEqual(await unzipEntry(after.get(entry)), await unzipEntry(data), entry);
  }
  const once = file.data;
  assert.deepEqual((await appendMasterFile(dir, [record])).duplicate, [record.id]);
  assert.equal(file.data, once);
});

test('appendMasterFile：同名标准列或拆开的两列在同一行有冲突时，报出位置并保留原文件', async () => {
  const dir = fakeDir();
  const file = await dir.getFileHandle(MASTER_FILE_NAME, { create: true });
  const records = masterRecords({ item: item(), res: { skuIds: ['100448634314'], listing }, now: AT });
  for (const [header, row, error] of [
    [[...HEADER, '商品编码 SKU'], [], /商品编码sku.*G.*K/i],
    [['已上架商品', ...HEADER.slice(1), '品牌'], ['原品牌', '已上架商品', '', '', '', '', '', '', '', '', '另一个品牌'], /品牌.*A2.*K2/],
    [['已上架商品', '商品上架名称', '已上架商品', ...HEADER.slice(3)], ['原品牌', '已上架商品', '12'], /A1、C1.*核对/],
  ]) {
    const original = buildXlsx([{ name: '上架总表', rows: [header, row] }]);
    file.data = original;
    await assert.rejects(appendMasterFile(dir, records), error);
    assert.deepEqual(file.data, original);
  }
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
  const [r] = masterRecords({ item: item(), res: { skuIds: [], applyId: '', listing: { ...listing, submittedName: '抽纸 36包' } }, now: AT });
  assert.equal(r.sku, '');
  assert.equal(r.name, '抽纸 36包');
  assert.equal(r.nameStatus, undefined);
  await repo.add([r]);
  assert.equal((await repo.pending()).length, 1);
  assert.equal((await repo.skusPending()).length, 0);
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
