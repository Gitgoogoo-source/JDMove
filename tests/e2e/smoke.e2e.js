// 真实浏览器冒烟测试：插件加载、后台消息、弹窗和任务面板能正常打开
// 运行：npm run test:e2e（没有调试浏览器时自动以无头模式启动；E2E_ONLINE=1 时额外访问京东商品页）
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as b from '../../scripts/e2e/browser.mjs';
import { extUrl } from '../../scripts/e2e/config.mjs';
import { readXlsxRows } from '../../src/shared/xlsx-read.js';

const ONLINE = process.env.E2E_ONLINE === '1';
const ONLINE_ITEM_URL = process.env.E2E_ITEM_URL ?? 'https://item.jd.com/100035179134.html';
const SETTLE_MS = 1500;

let browser;
let context;
let launchedHere = false;
const opened = [];

before(async () => {
  launchedHere = !(await b.isRunning());
  await b.launch({ headless: launchedHere ? true : undefined });
  ({ browser, context } = await b.connect());
  await b.extensionErrors(context, { clear: true });
});

after(async () => {
  await Promise.all(opened.map((p) => p.close().catch(() => {})));
  await browser?.close();
  if (launchedHere) await b.closeBrowser();
});

// 打开页面并收集它的报错（未捕获异常 + console.error）
async function openWatched(url) {
  const page = await context.newPage();
  opened.push(page);
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`console.error: ${m.text()}`));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(SETTLE_MS);
  return { page, problems };
}

test('插件已启用，开发者模式已打开', async () => {
  const info = await b.prepareProfile(context);
  assert.equal(info.state, 'ENABLED', `禁用原因：${info.disableReasons.join(',')}`);
});

test('后台 service worker 在运行且能执行代码', async () => {
  const url = await b.evalInServiceWorker(context, 'return location.pathname;');
  assert.equal(url, '/src/background/service-worker.js');
});

test('插件页 → 后台消息往返（sleep 处理器）', async () => {
  const res = await b.evalInExtension(context, "return chrome.runtime.sendMessage({ type: 'sleep', ms: 10 });");
  assert.deepEqual(res, { ok: true });
});

test('插件模块可以在插件页里直接 import 调用', async () => {
  const res = await b.evalInExtension(
    context,
    `const { settingsRepo } = await import('/src/lib/chrome-env.js');
     const s = await settingsRepo.get();
     return { action: s.publish?.action, hasVc: typeof s.vc === 'object' };`,
  );
  assert.deepEqual(res, { action: 'publish', hasVc: true });
});

test('弹窗页面正常渲染', async () => {
  const { page, problems } = await openWatched(extUrl('src/popup/popup.html'));
  assert.match(await page.locator('#stats').textContent(), /^任务 \d+ · 已采 \d+ · 已发 \d+$/);
  assert.deepEqual(problems, []);
});

test('任务面板正常渲染', async () => {
  const { page, problems } = await openWatched(extUrl('src/dashboard/dashboard.html'));
  assert.equal(await page.locator('#btnUpload').isVisible(), true);
  assert.equal(await page.getByRole('button', { name: '表格导入价格/ERP', exact: true, includeHidden: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '导出采集数据', exact: true }).count(), 0);
  assert.equal(await page.locator('#btnExportXlsx').isVisible(), true);
  assert.equal(await page.getByRole('button', { name: '校对总表名称', includeHidden: true }).count(), 0);
  assert.deepEqual(problems, []);
});

test('发布结果展示完整的表单名称，商品编码延迟返回时也能看到名称', async () => {
  const { page, problems } = await openWatched(extUrl('src/dashboard/dashboard.html'));
  const name = '婴儿手口湿巾宝宝儿童湿纸巾  小包便携家庭囤货桃子精华湿巾 10抽*10包【便携装】';
  const dialog = page.locator('dialog[open]');
  await page.evaluate(async (name) => {
    const { createPublishResult } = await import('/src/dashboard/publish-result.js');
    const result = createPublishResult({ onLog() {} });
    void result.onRunEnd({
      mode: 'publish', ids: ['100342249135'],
      results: [{ id: '100342249135', title: '采集标题', status: 'published', skus: [], name, pendingSkuId: 'smoke-pending-sku' }],
    }, null);
  }, name);
  const line = dialog.locator('li.published-item');
  assert.equal(await line.innerText(), `SKU 100342249135 → 京东商品编码 （待按申请单回填）  ${name}`);
  await dialog.getByRole('button', { name: '知道了' }).click();
  assert.deepEqual(problems, []);
});

test('发布前检查按 PNG 实际透明度判断，只允许有本地透图的 SKU 勾选发布', async () => {
  const { page, problems } = await openWatched(extUrl('src/dashboard/dashboard.html'));
  const fixtureDir = `publish-png-${Date.now()}`;
  const dialog = page.locator('dialog.review[open]');
  try {
    const imageChecks = await page.evaluate(async (fixtureDir) => {
      const { openPublishReview } = await import('/src/dashboard/publish-review-dialog.js');
      const { readLocalPublishImages } = await import('/src/lib/local-store.js');
      const { isTransparentPng, makeLocalTransparentImage } = await import('/src/lib/images.js');
      const { mergeSettings } = await import('/src/shared/settings.js');
      const fs = await navigator.storage.getDirectory();
      const root = await fs.getDirectoryHandle(fixtureDir, { create: true });
      const brand = await root.getDirectoryHandle('测试品牌', { create: true });
      const canvas = new OffscreenCanvas(512, 512);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, 512, 512);
      const white = await canvas.convertToBlob({ type: 'image/png' });
      const jpeg = await canvas.convertToBlob({ type: 'image/jpeg' });
      ctx.clearRect(0, 0, 512, 512);
      const empty = await canvas.convertToBlob({ type: 'image/png' });
      ctx.fillStyle = '#e63271';
      ctx.fillRect(100, 100, 300, 300);
      const cutout = await canvas.convertToBlob({ type: 'image/png' });
      const corrupt = new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], { type: 'image/png' });
      const checks = await Promise.all([jpeg, white, empty, corrupt, cutout].map(isTransparentPng));
      const put = async (dir, name, data) => {
        const file = await dir.getFileHandle(name, { create: true });
        const writer = await file.createWritable();
        await writer.write(data);
        await writer.close();
      };
      const items = [];
      for (const [id, png] of [['100000000001', white], ['100000000002', cutout]]) {
        const sku = await brand.getDirectoryHandle(id, { create: true });
        const main = await sku.getDirectoryHandle('主图', { create: true });
        await put(main, '01.jpg', jpeg);
        await put(main, '06.png', png);
        items.push({
          id, skuId: id,
          edits: { vc: { marketPrice: 30, jdPrice: 20, costPrice: 10 } },
          product: {
            title: `商品 ${id}`,
            brand: { name: brand.name, id: 1 },
            detailImages: ['https://example.test/detail.jpg'],
            vc: { cateIds: ['1', '2', '3'], brandId: 1, model: 'X1', lengthMm: 100, widthMm: 100, heightMm: 100, weightKg: 1 },
          },
        });
      }
      const url = URL.createObjectURL(cutout);
      try {
        const prepared = await makeLocalTransparentImage(url, 'upload.png');
        const original = new Uint8Array(await cutout.arrayBuffer());
        const unchanged = atob(prepared.b64) === String.fromCharCode(...original);
        void openPublishReview({ items, settings: mergeSettings({}), onLog: () => {}, readLocalImages: (item) => readLocalPublishImages(root, item) });
        return { checks, unchanged, mime: prepared.mime };
      } finally {
        URL.revokeObjectURL(url);
      }
    }, fixtureDir);
    assert.deepEqual(imageChecks, { checks: [false, false, false, false, true], unchanged: true, mime: 'image/png' });
    await dialog.waitFor();
    const [missing, ready] = await dialog.locator('.rv-card').all();
    assert.equal(await missing.getByRole('checkbox').isDisabled(), true);
    assert.match(await missing.locator('.rv-image-notice').textContent(), /测试品牌\/100000000001\/主图.*06\.png/);
    assert.equal(await ready.getByRole('checkbox').isChecked(), true);
    assert.equal(await dialog.getByRole('button', { name: '保存并发布勾选的 1 个' }).isEnabled(), true);
    assert.deepEqual(problems, []);
  } finally {
    if (await dialog.isVisible()) await dialog.getByRole('button', { name: '取消' }).click();
    await page.evaluate(async (fixtureDir) => (await navigator.storage.getDirectory()).removeEntry(fixtureDir, { recursive: true }), fixtureDir);
  }
});

test('添加链接后自动勾选本次提交的商品', async () => {
  const { page, problems } = await openWatched(extUrl('src/dashboard/dashboard.html'));
  const skuPrefix = Date.now();
  const ids = Array.from({ length: 5 }, (_, i) => `${skuPrefix}${i}`);
  const [selected, unrelated, existing, added, b2b] = ids;
  const row = (id) => page.locator(`#rows tr[data-id="${id}"]`);
  try {
    await page.evaluate(async ({ selected, unrelated, existing }) => {
      const { itemRepo } = await import('/src/lib/chrome-env.js');
      await itemRepo.addTasks([selected, unrelated, existing]);
      await itemRepo.update(existing, { status: 'failed' });
    }, { selected, unrelated, existing });
    const filter = page.locator('#filter');
    await filter.selectOption('pending');
    await row(selected).locator('input').check();
    await page.locator('#btnAdd').click();
    const dialog = page.locator('dialog[open]');
    await dialog.locator('textarea').fill([
      `https://item.jd.com/${added}.html`,
      `https://b2b.jd.com/goods/goods-detail/${b2b}?buId=1`,
      `https://item.jd.com/${existing}.html`,
      `https://item.jd.com/${added}.html?from=test`,
    ].join('\n'));
    await dialog.getByRole('button', { name: '添加', exact: true }).click();

    for (const id of [selected, existing, added, b2b]) {
      await row(id).locator('input:checked').waitFor();
      assert.equal(await row(id).count(), 1);
    }
    assert.equal(await row(unrelated).locator('input').isChecked(), false);
    assert.equal(await filter.inputValue(), 'all');
    assert.deepEqual(problems, []);
  } finally {
    await page.evaluate(async (ids) => {
      const { itemRepo } = await import('/src/lib/chrome-env.js');
      await itemRepo.remove(ids);
    }, ids);
  }
});

test('按链接批量勾选已有商品并替换原先的勾选', async () => {
  const { page, problems } = await openWatched(extUrl('src/dashboard/dashboard.html'));
  const prefix = Date.now();
  const ids = Array.from({ length: 5 }, (_, i) => `${prefix}${i}`);
  const [first, second, previous, unrelated, missing] = ids;
  const brand = `测试品牌${prefix}`;
  const row = (id) => page.locator(`#itemsTable tr[data-id="${id}"]`);
  const check = (id) => row(id).getByRole('checkbox');
  const filter = page.locator('#filter');
  const open = page.getByRole('button', { name: '按链接勾选', exact: true });
  const dialog = page.getByRole('dialog', { name: '按链接勾选商品' });
  const area = dialog.getByRole('textbox');
  const preview = dialog.getByRole('status');
  const apply = dialog.getByRole('button', { name: '勾选商品', exact: true });

  try {
    await page.evaluate(async ({ existing, second, brand }) => {
      const { itemRepo } = await import('/src/lib/chrome-env.js');
      await itemRepo.addTasks(existing);
      await itemRepo.update(second, { status: 'collected', product: { title: '已采集商品', brand: { name: brand } } });
    }, { existing: [first, second, previous, unrelated], second, brand });
    await filter.selectOption('pending');
    await check(previous).check();
    await open.click();
    await area.fill(`${unrelated}\nhttps://otherjd.com/${unrelated}.html`);
    assert.equal(await preview.textContent(), '未识别到京东商品链接。');
    await apply.click();
    assert.equal(await dialog.isVisible(), true);
    await area.fill(`https://item.jd.com/${missing}.html`);
    assert.equal(await preview.textContent(), '匹配 0 件商品，任务列表里未找到 1 件');
    await apply.click();
    assert.equal(await dialog.isVisible(), true);
    await dialog.getByRole('button', { name: '取消' }).click();
    assert.equal(await check(previous).isChecked(), true);

    await open.click();
    const firstLink = `https://item.jd.com/${first}.html`;
    await area.fill([
      `${firstLink} https://item.m.jd.com/product/${second}.html?pvid=${unrelated}`,
      `${firstLink}?from=test`,
      `https://b2b.jd.com/goods/goods-detail/${missing}?buId=1`,
    ].join('\n'));
    assert.equal(await preview.textContent(), '匹配 2 件商品，任务列表里未找到 1 件');
    await apply.click();
    await dialog.waitFor({ state: 'hidden' });

    assert.equal(await filter.inputValue(), 'all');
    assert.equal(await page.locator('#selectedCount').textContent(), '已勾选 2 件');
    assert.equal(await check(first).isChecked(), true);
    assert.equal(await check(previous).isChecked(), false);
    assert.equal(await check(unrelated).isChecked(), false);
    assert.equal(await row(missing).count(), 0);
    const group = page.getByRole('button', { name: new RegExp(`^${brand}`) });
    assert.equal(await group.getAttribute('aria-expanded'), 'false');
    assert.match(await group.textContent(), /已选 1 件$/);
    await group.click();
    assert.equal(await check(second).isChecked(), true);
    assert.deepEqual(problems, []);
  } finally {
    await page.evaluate(async (ids) => {
      const { itemRepo } = await import('/src/lib/chrome-env.js');
      await itemRepo.remove(ids);
    }, ids);
  }
});

test('品牌组可折叠、整组选中并随商品勾选和状态筛选更新', async () => {
  const { page, problems } = await openWatched(extUrl('src/dashboard/dashboard.html'));
  const prefix = Date.now();
  const brand = `测试品牌${prefix}`;
  const ids = Array.from({ length: 5 }, (_, i) => `${prefix}${i}`);
  const [first, second, other, unknown, pending] = ids;
  const firstBrand = `${brand}（JD）`;
  const otherBrand = `${brand}乙`;
  const packList = '洗洁精500mL×1瓶\n补充装300mL×2袋';
  const groupCheck = page.getByRole('checkbox', { name: `全选品牌组 ${firstBrand}`, exact: true });
  const otherCheck = page.getByRole('checkbox', { name: `全选品牌组 ${otherBrand}`, exact: true });
  const toggle = page.getByRole('button', { name: new RegExp(`^${firstBrand}`) });
  const row = (id) => page.locator(`#itemsTable tr[data-id="${id}"]`);
  const productCheck = (id) => row(id).getByRole('checkbox');
  const checkAll = page.locator('#checkAll');

  try {
    await page.evaluate(async ({ ids, firstBrand, secondBrand, otherBrand, packList }) => {
      const { itemRepo } = await import('/src/lib/chrome-env.js');
      await itemRepo.addTasks(ids);
      for (const [index, name] of [firstBrand, secondBrand, otherBrand, 123].entries()) {
        await itemRepo.update(ids[index], {
          status: index === 1 ? 'need_action' : 'collected',
          product: { title: `商品 ${ids[index]}`, brand: { name }, packList: index === 0 ? packList : '' },
        });
      }
    }, { ids, firstBrand, secondBrand: `${brand}(jd)`, otherBrand, packList });
    await toggle.filter({ hasText: '2 件' }).waitFor();
    await page.getByRole('checkbox', { name: '全选品牌组 未识别品牌', exact: true }).waitFor();
    assert.equal(await row(pending).isVisible(), true);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await row(first).isVisible(), false);
    assert.equal(await row(second).isVisible(), false);

    await groupCheck.check();
    assert.match(await toggle.textContent(), /2 件 · 已选 2 件$/);
    assert.equal(await checkAll.evaluate((node) => node.indeterminate), true);
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#btnExportXlsx').click()]);
    assert.match(download.suggestedFilename(), /^采集数据-\d+\.xlsx$/);
    const [header, ...exportedRows] = await readXlsxRows(await readFile(await download.path()));
    assert.equal(header[6], '包装清单');
    assert.deepEqual(exportedRows.map((row) => row[3]), [first, second]);
    assert.deepEqual(exportedRows.map((row) => row[6] ?? ''), [packList, '']);

    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await productCheck(first).isChecked(), true);
    assert.equal(await productCheck(second).isChecked(), true);
    assert.equal(await otherCheck.isChecked(), false);
    await productCheck(first).uncheck();
    assert.equal(await groupCheck.evaluate((node) => node.indeterminate), true);

    await toggle.click();
    assert.match(await toggle.textContent(), /2 件 · 已选 1 件$/);
    await toggle.click();
    assert.equal(await productCheck(first).isChecked(), false);
    assert.equal(await productCheck(second).isChecked(), true);
    await groupCheck.check();
    await groupCheck.uncheck();
    assert.equal(await productCheck(first).isChecked(), false);
    assert.equal(await productCheck(second).isChecked(), false);

    await page.locator('#collapseAllBrands').click();
    assert.equal(await row(second).isVisible(), false);
    await checkAll.check();
    assert.equal(await groupCheck.isChecked(), true);
    assert.equal(await otherCheck.isChecked(), true);
    assert.equal(await productCheck(pending).isChecked(), true);
    await checkAll.uncheck();
    await page.locator('#expandAllBrands').click();
    assert.equal(await row(other).isVisible(), true);
    assert.equal(await row(unknown).isVisible(), true);
    assert.equal(await productCheck(second).isChecked(), false);

    await page.locator('#filter').selectOption('collected');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await row(second).isVisible(), false);
    await groupCheck.check();
    assert.match(await toggle.textContent(), /1 件 · 已选 1 件$/);
    await page.locator('#filter').selectOption('all');
    assert.equal(await productCheck(first).isChecked(), true);
    assert.equal(await productCheck(second).isChecked(), false);
    assert.equal(await groupCheck.evaluate((node) => node.indeterminate), true);
    assert.deepEqual(problems, []);
  } finally {
    await page.evaluate(async (ids) => {
      const { itemRepo } = await import('/src/lib/chrome-env.js');
      await itemRepo.remove(ids);
    }, ids);
  }
});

test('chrome://extensions 里没有插件运行错误', async () => {
  assert.deepEqual(await b.extensionErrors(context), []);
});

test('京东商品页注入“搬运此商品”按钮', { skip: !ONLINE && '设置 E2E_ONLINE=1 才访问京东' }, async () => {
  const { page } = await openWatched(ONLINE_ITEM_URL);
  const landed = new URL(page.url()).hostname;
  assert.equal(
    landed,
    new URL(ONLINE_ITEM_URL).hostname,
    `被京东跳转到 ${page.url()}：请先 npm run e2e -- launch（有界面）并在调试浏览器里登录消费者账号`,
  );
  await page.locator('#jdmove-fab .jdmove-btn').waitFor({ state: 'attached', timeout: 15000 });
  assert.equal(await page.locator('#jdmove-fab .jdmove-btn').textContent(), '搬运此商品');
});
