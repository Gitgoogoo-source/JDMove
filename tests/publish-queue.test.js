// 批量发布队列：保存接口限流时整批暂停并记下冷却时间（发布单个商品的流程用假的，只测队列）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeChrome } from './helpers/fake-chrome.js';
import { createQueueRunner } from '../src/lib/queue.js';
import { publishReport } from '../src/shared/publish-report.js';

const THROTTLE_MSG = '京麦提交接口限流：操作过于频繁，请稍后再试（bCode 10003，trace-id 5513108.41661.17926860967607905）';

const task = (id) => ({
  id,
  skuId: id,
  url: `https://item.jd.com/${id}.html`,
  status: 'collected',
  message: '',
  log: [],
  target: null,
  createdAt: 1,
  updatedAt: 1,
  edits: {},
  product: { title: '维达抽纸', mainImages: ['https://img/1.jpg'], detailImages: ['https://d/1.jpg'], params: [], crumbs: [] },
});

/** 每次发布都返回 result，并记下发布了哪些商品 */
function setup(result, seed = {}) {
  const fake = installFakeChrome();
  Object.assign(fake.localStore, { items: [task('1'), task('2')], settings: {}, ...seed });
  const published = [];
  const logs = [];
  const publish = async (item) => {
    published.push(item.id);
    return result;
  };
  const runner = createQueueRunner({ onChange: () => {}, onLog: (l) => logs.push(l) }, { publish });
  return { fake, logs, runner, published };
}

const throttled = { status: 'throttle', message: THROTTLE_MSG };

test('发布队列：保存接口限流时整批暂停，后面的商品不再发布', async () => {
  const { logs, runner, published } = setup(throttled);
  await runner.publish(['1', '2']);
  assert.deepEqual(published, ['1'], '只发布了第一个');
  const st = runner.getState();
  assert.equal(st.pausedMode, 'publish');
  assert.match(st.pauseReason, /限流/);
  assert.ok(logs.some((l) => l.startsWith('已暂停')), logs.join('\n'));
});

test('发布队列：限流的商品回到“已采集”留在任务列表，并记下冷却结束时间', async () => {
  const { fake, runner } = setup(throttled, { settings: { publish: { throttleCooldownMin: 30 } } });
  const before = Date.now();
  await runner.publish(['1', '2']);
  const [first, second] = fake.localStore.items;
  assert.equal(first.status, 'collected');
  assert.match(first.message, /bCode 10003/);
  assert.equal(second.status, 'collected');
  const rec = fake.localStore.publishThrottle;
  assert.ok(rec.at >= before);
  assert.equal(rec.until - rec.at, 30 * 60e3);
  assert.match(rec.message, /限流/);
});

test('发布队列：之后保存成功时清除冷却记录', async () => {
  const { fake, runner } = setup({ status: 'published', message: '商品已发布', skuIds: ['100200300401'] }, { publishThrottle: { at: 1, until: 2, message: '京麦提交接口限流' } });
  await runner.publish(['1']);
  assert.equal(fake.localStore.publishThrottle, null);
});

test('发布队列：发布成功的商品记进上架总表（每个 SKU 一条，带协议价和参考链接），移出任务列表并记进已发布记录', async () => {
  const listing = { title: '维达抽纸 3层', brandTitle: '维达', prices: { marketPrice: 89.9, jdPrice: 69.9, costPrice: 50 }, upc: '6901236326411' };
  const { fake, runner, logs } = setup({ status: 'published', message: '商品已发布', skuIds: ['100200300401', '100200300402'], listing });
  fake.localStore.items = [{ ...task('1'), edits: { vc: { agreementPrice: 55.5 } } }, task('2')];
  await runner.publish(['1']);
  assert.deepEqual(fake.localStore.items.map((i) => i.id), ['2'], '发布成功的移出任务列表');
  assert.ok('1' in fake.localStore.publishedSkus);
  const records = fake.localStore.masterRecords;
  assert.deepEqual(records.map((r) => r.sku), ['100200300401', '100200300402']);
  assert.equal(records[0].name, '维达抽纸 3层');
  assert.equal(records[0].agreementPrice, 55.5);
  assert.equal(records[0].jdPrice, 69.9);
  assert.equal(records[0].upc, '6901236326411');
  assert.equal(records[0].refUrl, 'https://item.jd.com/1.html');
  assert.ok(records.every((r) => !r.writtenAt), '任务结束后才写文件');
  assert.ok(logs.some((l) => /已记入上架总表/.test(l)), logs.join('\n'));
});

test('发布队列：拿到的 SKU 在上架总表里已经记给过别的商品时，日志里提醒可能串号（记录照样保留）', async () => {
  const listing = { title: '维达抽纸 3层', brandTitle: '维达', prices: { marketPrice: 89.9, jdPrice: 69.9, costPrice: 50 }, upc: '' };
  const earlier = { id: '100200300401-1', sku: '100200300401', name: '维达抽纸 3层（常规价）', sourceSku: '1', publishedAt: 1795144726000 };
  const { fake, runner, logs } = setup({ status: 'published', message: '商品已发布', skuIds: ['100200300401'], listing }, { masterRecords: [earlier] });
  await runner.publish(['1']);
  assert.ok(logs.some((l) => /商品编码sku 100200300401 已经记给过 维达抽纸 3层（常规价）.*可能串号/.test(l)), logs.join('\n'));
  assert.ok(!logs.some((l) => /Invalid Date/.test(l)));
  assert.equal(fake.localStore.masterRecords.length, 2);
});

test('发布队列：没发布成功的商品留在任务列表，不记进上架总表', async () => {
  const { fake, runner } = setup({ status: 'failed', message: '提交未成功' });
  await runner.publish(['1']);
  assert.equal(fake.localStore.items[0].status, 'failed');
  assert.equal(fake.localStore.masterRecords, undefined);
});

test('发布队列：每轮结束后调用 onRunEnd，带上模式、商品和结果统计', async () => {
  const fake = installFakeChrome();
  Object.assign(fake.localStore, { items: [task('1'), task('2')], settings: {} });
  const ends = [];
  const runner = createQueueRunner(
    { onChange: () => {}, onLog: () => {}, onRunEnd: (info) => ends.push(info) },
    { publish: async () => ({ status: 'published', message: '草稿已保存' }) },
  );
  await runner.publish(['1']);
  assert.equal(ends.length, 1);
  assert.equal(ends[0].mode, 'publish');
  assert.deepEqual(ends[0].ids, ['1']);
  assert.equal(ends[0].tally.ok, 1);
  assert.equal(ends[0].paused, false);
  assert.equal(runner.getState().running, false, '回调时任务已经结束，可以接着开始新任务');
});

test('发布队列：onRunEnd 带上每个商品的发布结果（成功的带京东 SKU 和上架名称，失败的带原因）', async () => {
  const fake = installFakeChrome();
  Object.assign(fake.localStore, { items: [task('1'), task('2')], settings: {} });
  const ends = [];
  const answers = {
    1: { status: 'published', message: '商品已发布', skuIds: ['100200300401'], listing: { title: '维达抽纸 3层', brandTitle: '维达', submittedName: '棉韧  3层*36包' } },
    2: { status: 'failed', message: '页面校验没通过：缺少型号' },
  };
  const runner = createQueueRunner({ onChange: () => {}, onLog: () => {}, onRunEnd: (info) => ends.push(info) }, { publish: async (item) => answers[item.id] });
  await runner.publish(['1', '2']);
  const [first, second] = ends[0].results;
  assert.equal(first.id, '1');
  assert.equal(first.status, 'published');
  assert.deepEqual(first.skus, ['100200300401']);
  assert.equal(first.name, '棉韧  3层*36包');
  assert.equal(first.name, fake.localStore.masterRecords[0].name);
  assert.equal(first.refUrl, 'https://item.jd.com/1.html');
  assert.equal(second.id, '2');
  assert.equal(second.status, 'failed');
  assert.equal(second.message, '页面校验没通过：缺少型号');
  assert.equal(second.title, '维达抽纸');
  assert.equal(ends[0].pauseReason, '');
});

test('发布队列：没有商品时 results 为空', async () => {
  const fake = installFakeChrome();
  Object.assign(fake.localStore, { items: [], settings: {} });
  const ends = [];
  const runner = createQueueRunner({ onChange: () => {}, onLog: () => {}, onRunEnd: (info) => ends.push(info) }, { publish: async () => ({}) });
  await runner.publish([]);
  assert.deepEqual(ends[0].results, []);
});

test('单个发布流程抛错：记录原因，下一件照常发布', async () => {
  const fake = installFakeChrome();
  const ids = ['100342249135', '2193353'];
  Object.assign(fake.localStore, { items: ids.map(task), settings: { publish: { delaySec: 0 } } });
  let end;
  const runner = createQueueRunner({ onChange() {}, onLog() {}, onRunEnd(info) { end = info; } }, {
    publish: async (item) => {
      if (item.id === ids[0]) throw new Error('标签页已关闭');
      return { status: 'published', skuIds: ['100200300400'] };
    },
  });
  await runner.publish(ids);
  const report = publishReport({ ...end, items: fake.localStore.items });
  assert.equal(end.aborted, false);
  assert.deepEqual(report.succeeded.map((r) => r.id), [ids[1]]);
  assert.equal(report.failed[0].status, 'need_action');
  assert.match(report.failed[0].reason, /标签页已关闭/);
  assert.equal(fake.localStore.items[0].message, report.failed[0].reason);
  assert.equal(fake.localStore.items[0].status, 'need_action');
});

test('京麦已确认发布后本地写入失败：保留成功 SKU，只将后续商品标为没有执行', async () => {
  const fake = installFakeChrome();
  fake.localStore.items = [task('1'), task('2')];
  const set = chrome.storage.local.set;
  chrome.storage.local.set = (values) => {
    if (values.masterRecords) throw new Error('本地存储不可用');
    return set(values);
  };
  let end;
  const runner = createQueueRunner({ onChange() {}, onLog() {}, onRunEnd(info) { end = info; } }, {
    publish: async () => ({ status: 'published', skuIds: ['100200300400'] }),
  });
  await runner.publish(['1', '2']);
  const report = publishReport({ ...end, items: fake.localStore.items });
  assert.equal(end.aborted, true);
  assert.deepEqual(report.succeeded[0].skus, ['100200300400']);
  assert.equal(report.failed[0].status, 'skipped');
  assert.match(report.failed[0].reason, /SKU 1 已发布.*本地存储不可用/);
});
