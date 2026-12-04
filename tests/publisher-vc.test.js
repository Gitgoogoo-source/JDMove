// VC 自营发布流程（publisher-vc.js）：用假的 chrome.* 和假的页面桥接走完整流程
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeChrome } from './helpers/fake-chrome.js';
import { publishVcItem as publishItem } from '../src/lib/publisher-vc.js';
import { createQueueRunner } from '../src/lib/queue.js';
import { mergeSettings } from '../src/shared/settings.js';
import { CATEGORY_PAGE } from '../src/lib/category-search.js';
import { CHOUZHI_CHILDREN, ROLL_CHILDREN } from './fixtures/vc-categories.js';

const PRICES = { marketPrice: 89.9, jdPrice: 69.9, costPrice: 50 };

const vcItem = (edits = { vc: { ...PRICES, erpCode: 'xudezhi.6' } }) => ({
  id: '100114866451',
  skuId: '100114866451',
  url: 'https://item.jd.com/100114866451.html',
  status: 'collected',
  message: '',
  log: [],
  target: null,
  createdAt: 1,
  updatedAt: 1,
  edits,
  product: {
    skuId: '100114866451',
    title: '维达（Vinda）抽纸 棉韧3层100抽*36包',
    brand: { id: 17519, name: '维达（Vinda）' },
    crumbs: ['家庭清洁/纸品', '清洁纸品', '抽纸', '常规抽纸'],
    leafCategory: '常规抽纸',
    price: 44.9,
    params: [{ name: '包装形式', value: '箱装' }, { name: '层数', value: '3层' }],
    mainImages: ['https://img14.360buyimg.com/sku/jfs/t1/a.jpg'],
    detailImages: ['https://img30.360buyimg.com/sku/jfs/t1/d1.jpg'],
    saleDims: [{ name: '规格', values: ['【王牌囤货装】 3层 100抽*36包'] }],
    variants: [{ skuId: '100114866451', values: { 规格: '【王牌囤货装】 3层 100抽*36包' } }],
    upc: '6901236326411',
    vc: { cateIds: ['15901', '15902', '15908', '31403'], brandId: 17519, model: 'V2833-D', weightKg: 4.33, lengthMm: 408, widthMm: 310, heightMm: 280, warranty: '无质保' },
  },
});

const makers = {
  main: async (url, name) => ({ name, mime: 'image/jpeg', b64: 'AA==' }),
  detail: async () => [],
  localTransparent: async (url, name) => ({ name, mime: 'image/png', b64: 'AA==' }),
};
const localFiles = async (item) => ({
  main: [new File(['square'], '01.jpg', { type: 'image/jpeg' })],
  transparent: new File(['cutout'], '06.png', { type: 'image/png' }),
  dir: `品牌/${item.skuId}/主图`,
});
const publishVcItem = (item, settings, log, deps) => publishItem(item, settings, log, { readLocalImages: localFiles, ...deps });

/** VC 发布页桥接的假实现：每个方法默认成功，可按方法名覆盖 */
function vcPage(overrides = {}) {
  const calls = [];
  const replies = {
    vcStatus: { page: 'vc_publish', ready: true },
    getFormSchema: { ok: true, attrs: [], fields: [] },
    vcSetFields: { ok: true, failed: [], skipped: [] },
    vcSetErp: { ok: true, people: ['采购员 徐德志(xudezhi.6)', '销售员 徐德志(xudezhi.6)'], errors: [] },
    setProps: { ok: true, failed: [] },
    vcPutImages: (args) => ({ ok: true, count: (args[0].images ?? []).length + (args[0].names ?? []).length, urls: [], errors: [] }),
    vcRecognize: { ok: true, textFilled: true, errors: [] },
    vcClearSkuStandard: { ok: true, cleared: '' },
    setDescriptionHtml: { ok: true, length: 100 },
    vcFillSpec: { opened: true, confirmed: true, filled: ['产品描述', '层数', '规格'], missing: [], errors: [] },
    vcSetSkuRow: { ok: true, errors: [], upcNotice: '检测到条形码重复，可正常发品但入仓需贴码，重码商品有' },
    vcFillSkuAttrs: { opened: true, confirmed: true, filled: ['是否印花', '层数'], missing: [], errors: [] },
    vcSkuRowState: { ok: true, skuName: '抽纸 棉韧3层100抽*36包 王牌囤货装' },
    vcValidate: { ok: true, errors: [] },
    vcPayloadCheck: { ok: true, problems: [], floats: [] },
    runAction: { ok: true, messages: ['提交成功'], errors: [] },
    ...overrides,
  };
  const backend = (method, args) => {
    calls.push({ method, args });
    const reply = replies[method];
    const result = (typeof reply === 'function' ? reply(args) : reply) ?? { ok: true };
    if (method !== 'vcPayloadCheck') return result;
    return {
      brandTitle: '维达',
      title: calls.findLast((c) => c.method === 'vcSetFields')?.args[0].title,
      skuNames: [calls.findLast((c) => c.method === 'vcSetSkuRow')?.args[0].name],
      ...result,
    };
  };
  return { calls, methods: () => calls.map((c) => c.method), backend };
}

/**
 * 商品审核列表 / 落地页的假页面：按注入的函数分别返回。
 * records：组件数据（null = 读不到组件，退回读文字）；texts：每行文字；mark：sessionStorage 里发布页存下的结果
 */
function listPage({ records = null, texts = [], mark = null, detailSku = '' } = {}) {
  const at = (v) => (typeof v === 'function' ? v() : v);
  return ({ func, args }) => {
    if (func.name === 'readApplyRecordsInPage') return at(records);
    if (func.name === 'readApplyRowsInPage') return at(texts);
    if (func.name === 'readPublishMarkInPage') return mark && mark.nonce === undefined ? { ...mark, nonce: args[0] } : mark;
    if (func.name === 'readSkuInApplyDetailsPage') return at(detailSku);
    return undefined;
  };
}

const settings = (publish = {}) => mergeSettings({ publish: { reuploadDetailImages: false, action: 'none', ...publish } });

test('publishVcItem: 3 个价格没填时不打开发布页，标为需处理', async () => {
  const page = vcPage();
  const fake = installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem({}), settings(), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /市场价、京东价、采购价/);
  assert.ok(!fake.ops().includes('tabs.create'));
});

test('publishVcItem: 已保存的标题超长时直接拦下单条发布', async () => {
  const page = vcPage();
  const fake = installFakeChrome({ backend: page.backend });
  const title = `${'a'.repeat(59)}°`;
  const item = vcItem({ title, vc: PRICES });
  const res = await publishVcItem(item, settings(), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /商品标题超过 60 个字符（实际 61，超出 1）/);
  assert.equal(item.edits.title, title);
  assert.ok(!fake.ops().includes('tabs.create'));
});

test('publishVcItem: 京麦实时标题规则更严格时，在填表和上传前拦下', async () => {
  const titleRules = { title: { maxLength: 40, distZhChar: false }, skuName: { maxLength: 60, distZhChar: false } };
  const page = vcPage({ getFormSchema: { ok: true, attrs: [], titleRules } });
  installFakeChrome({ backend: page.backend });
  const title = '薄'.repeat(12) + 'Q'.repeat(29);
  const res = await publishVcItem(vcItem({ title, vc: PRICES }), settings(), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /商品标题超过 40 个字符（实际 41，超出 1）/);
  assert.ok(page.methods().includes('getFormSchema'));
  assert.ok(!page.methods().some((m) => ['vcSetFields', 'vcPutImages', 'runAction'].includes(m)));
});

test('publishVcItem: 直接打开带品牌和末级类目的 VC 发布页，按顺序填完；“只填写”时停在页面', async () => {
  const page = vcPage();
  const fake = installFakeChrome({ backend: page.backend });
  const lines = [];
  const res = await publishVcItem(vcItem(), settings(), (l) => lines.push(l), { imageMakers: makers });
  assert.equal(res.status, 'filled', `${res.message}\n${lines.join('\n')}`);
  assert.ok(res.tabId, '保留发布页供检查');
  const opened = fake.calls.find((c) => c.op === 'tabs.create').url;
  assert.equal(opened, 'https://wares-jdm.jd.com/vcProductPublish/?bId=17519&publishPageType=1&locType=0&categoryId=31403');
  const order = [...new Set(page.methods())];
  assert.deepEqual(order, [
    'vcStatus', 'vcCheckBrandAuth', 'getFormSchema', 'vcSetFields', 'vcSetErp', 'setProps', 'vcPutImages', 'vcRecognize', 'setDescriptionHtml',
    'vcClearSkuStandard', 'vcFillSpec', 'vcSetSkuRow', 'vcFillSkuAttrs', 'vcSkuRowState', 'vcValidate', 'vcPayloadCheck',
  ]);
  assert.ok(!page.methods().includes('runAction'), '只填写不保存');
  const images = page.calls.filter((c) => c.method === 'vcPutImages').map((c) => c.args[0].field);
  assert.deepEqual(images, ['imageList', 'transparentImageList', 'aiRecImages']);
  const rec = page.calls.find((c) => c.method === 'vcPutImages' && c.args[0].field === 'aiRecImages').args[0];
  const main = page.calls.find((c) => c.method === 'vcPutImages' && c.args[0].field === 'imageList').args[0];
  assert.deepEqual(rec.names, [main.images[0].name], '图片信息识别勾选刚传的第一张主图');
  assert.match(main.images[0].name, /^jdmove_vc_100114866451_\d+_m0\.jpg$/);
  const recognize = page.calls.find((c) => c.method === 'vcRecognize').args[0];
  assert.ok(recognize.text && !/维达/.test(recognize.text), '识别文案用发布标题（不带品牌）');
  assert.ok(page.methods().indexOf('vcRecognize') > page.methods().lastIndexOf('vcPutImages'), '图片都放好之后再识别');
  const erp = page.calls.find((c) => c.method === 'vcSetErp');
  assert.deepEqual(erp.args, [{ buyer: 'xudezhi.6', saler: 'xudezhi.6' }]);
  assert.ok(lines.some((l) => /入仓需贴码/.test(l)), '重码提示写进日志');
});

test('publishVcItem: 清除识图自动关联的标准商品，按采集短标题和条码填写', async () => {
  const page = vcPage({ vcClearSkuStandard: { ok: true, cleared: '润本 10片装婴童手口湿巾 80g/袋' } });
  installFakeChrome({ backend: page.backend });
  const item = vcItem();
  item.product.vc.shortTitle = '维达抽纸36包';
  const logs = [];
  const result = await publishVcItem(item, settings(), (line) => logs.push(line), { imageMakers: makers });
  assert.equal(result.status, 'filled');
  assert.ok(page.calls.some((c) => c.method === 'vcClearSkuStandard'));
  assert.equal(page.calls.find((c) => c.method === 'vcSetSkuRow').args[0].shortTitle, '维达抽纸36包');
  assert.ok(logs.some((line) => line.includes('已清除图片识别自动关联的标准商品：润本 10片装婴童手口湿巾 80g/袋')));
});

test('publishVcItem: 识图延迟关联标准商品时，在填写完抽屉后二次清除并恢复采集条形码', async () => {
  let clearCount = 0;
  const page = vcPage({
    vcClearSkuStandard: () => ({ ok: true, cleared: ++clearCount === 2 ? '延迟关联标品' : '' }),
    vcSkuRowState: { ok: true, skuName: '抽纸 棉韧3层100抽*36包 王牌囤货装', hasStandardLink: true },
  });
  installFakeChrome({ backend: page.backend });
  const logs = [];
  const result = await publishVcItem(vcItem(), settings(), (line) => logs.push(line), { imageMakers: makers });
  assert.equal(result.status, 'filled');
  assert.equal(clearCount, 2);
  assert.equal(page.calls.filter((c) => c.method === 'vcSetSkuRow').length, 2);
  assert.ok(logs.some((line) => line.includes('已清除延迟关联的标准商品：延迟关联标品')));
});

test('publishVcItem: 提交数据关联到其他条码的标准商品时保留表单，停止发布', async () => {
  const page = vcPage({ vcPayloadCheck: { ok: true, standardMismatch: true } });
  installFakeChrome({ backend: page.backend });
  const result = await publishVcItem(vcItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers });
  assert.equal(result.status, 'need_action');
  assert.match(result.message, /标准商品条形码与当前 SKU 不一致/);
  assert.ok(!page.methods().includes('runAction'));
});

test('publishVcItem: 按本地主图顺序上传，单独上传已有透图，识别用本地首图', async () => {
  const page = vcPage();
  installFakeChrome({ backend: page.backend });
  const dir = '大公鸡管家/100114866451/主图';
  const sendLocal = (mime) => async (url, name) => {
    assert.match(url, /^blob:/);
    const file = await (await fetch(url)).blob();
    return { name, mime, b64: Buffer.from(await file.arrayBuffer()).toString('base64') };
  };
  const lines = [];
  const res = await publishVcItem(vcItem(), settings(), (line) => lines.push(line), {
    readLocalImages: async () => ({
      main: ['front', 'back'].map((text) => new Blob([text], { type: 'image/jpeg' })),
      transparent: new File(['cutout'], '06.png', { type: 'image/png' }),
      dir,
    }),
    imageMakers: {
      main: sendLocal('image/jpeg'),
      localTransparent: sendLocal('image/png'),
    },
  });
  assert.equal(res.status, 'filled', res.message);
  const [mains, png, recognition] = page.calls.filter((c) => c.method === 'vcPutImages').map((c) => c.args[0]);
  assert.deepEqual(mains.images.map((image) => Buffer.from(image.b64, 'base64').toString()), ['front', 'back']);
  assert.equal(Buffer.from(png.images[0].b64, 'base64').toString(), 'cutout');
  assert.deepEqual(recognition.names, [mains.images[0].name]);
  assert.ok(lines.some((line) => line.includes(dir)));
});

test('publishVcItem: 本地主图目录为空时拦下，采集图不会补位', async () => {
  const fake = installFakeChrome({ backend: vcPage().backend });
  const res = await publishVcItem(vcItem(), settings(), () => {}, {
    readLocalImages: async () => ({ main: [], transparent: null, dir: '品牌/100114866451/主图' }),
    imageMakers: makers,
  });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /本地主图目录没有可用/);
  assert.ok(!fake.ops().includes('tabs.create'));
});

test('publishVcItem: 主图目录缺 PNG 透图时不打开发布页也不处理图像', async () => {
  const page = vcPage();
  const fake = installFakeChrome({ backend: page.backend });
  const dir = '品牌/100114866451/主图';
  const res = await publishVcItem(vcItem(), settings({ action: 'publish' }), () => {}, {
    readLocalImages: async (item) => ({ ...await localFiles(item), transparent: null }),
    imageMakers: {
      main: () => assert.fail('缺透图时不处理主图'),
      localTransparent: () => assert.fail('缺透图时不处理透图'),
    },
  });
  assert.equal(res.status, 'need_action');
  assert.ok(res.message.includes(dir));
  assert.match(res.message, /透明底 PNG.*06\.png/);
  assert.ok(!fake.ops().includes('tabs.create'));
  assert.deepEqual(page.methods(), []);
});

test('publishVcItem: 没有存储位置时采集图不能满足透图检查', async () => {
  const fake = installFakeChrome({ backend: vcPage().backend });
  const res = await publishItem(vcItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /主图.*透明底 PNG.*存储位置/);
  assert.ok(!fake.ops().includes('tabs.create'));
});

test('publishVcItem: 详情图转存到图片空间后按顺序写进商品详情（每次最多传 6 张）', async () => {
  let n = 0;
  const page = vcPage({ uploadDetailImages: (args) => ({ ok: true, urls: args[0].map(() => `jfs/t1/d${(n += 1)}.jpg`), errors: [] }) });
  installFakeChrome({ backend: page.backend });
  const slices = Array.from({ length: 8 }, (_, i) => ({ name: `d${i}.jpg`, mime: 'image/jpeg', b64: 'AA==' }));
  const lines = [];
  const res = await publishVcItem(vcItem(), settings({ reuploadDetailImages: true }), (l) => lines.push(l), {
    imageMakers: { ...makers, detail: async () => slices },
  });
  assert.equal(res.status, 'filled', res.message);
  const batches = page.calls.filter((c) => c.method === 'uploadDetailImages').map((c) => c.args[0].length);
  assert.deepEqual(batches, [6, 2]);
  const html = page.calls.find((c) => c.method === 'setDescriptionHtml').args[0];
  assert.ok(html.indexOf('imgzone/jfs/t1/d1.jpg') < html.indexOf('imgzone/jfs/t1/d8.jpg'), html);
  assert.ok(lines.some((l) => /详情图已转存 8 张/.test(l)));
});

test('publishVcItem: 详情图转存失败时标为失败并保留页面', async () => {
  const page = vcPage({ uploadDetailImages: { ok: false, error: '图片空间未打开', urls: [], errors: [] } });
  installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem(), settings({ reuploadDetailImages: true }), () => {}, {
    imageMakers: { ...makers, detail: async () => [{ name: 'd0.jpg', mime: 'image/jpeg', b64: 'AA==' }] },
  });
  assert.equal(res.status, 'failed');
  assert.match(res.message, /图片空间未打开/);
  assert.ok(res.tabId);
  assert.ok(!page.methods().includes('setDescriptionHtml'));
});

test('publishVcItem: 没填 ERP 时不改采购员/销售员，沿用页面默认值并提醒', async () => {
  const page = vcPage();
  installFakeChrome({ backend: page.backend });
  const lines = [];
  const res = await publishVcItem(vcItem({ vc: PRICES }), settings(), (l) => lines.push(l), { imageMakers: makers });
  assert.equal(res.status, 'filled');
  assert.ok(!page.methods().includes('vcSetErp'));
  assert.ok(lines.some((l) => /ERP 没有填写/.test(l)));
});

test('publishVcItem: 旧设置里的“提交并上架”也点“发布商品”，成功后带回填进页面的标题、品牌名、价格、条形码（写上架总表用）', async () => {
  const page = vcPage({ vcPayloadCheck: { ok: true, problems: [], floats: [], brandTitle: '维达' }, runAction: { ok: true, messages: ['商品已发布'], errors: [], skuIds: ['100200300401'] } });
  installFakeChrome({ backend: page.backend });
  const lines = [];
  const item = vcItem({ title: '棉韧抽纸 3层100抽*36包', vc: { ...PRICES, erpCode: 'xudezhi.6' } });
  const res = await publishVcItem(item, settings({ action: 'submit_on' }), (l) => lines.push(l), { imageMakers: makers });
  assert.equal(res.status, 'published', res.message);
  assert.deepEqual(res.listing, {
    title: '棉韧抽纸 3层100抽*36包', brandTitle: '维达', prices: PRICES, upc: '6901236326411',
    submittedName: '棉韧抽纸 3层100抽*36包',
  });
  const [action, opts] = page.calls.find((c) => c.method === 'runAction').args;
  assert.equal(action, 'vc_publish');
  assert.match(opts.nonce, /\S/, '带上这次发布的 nonce');
  assert.ok(lines.some((l) => /已发布/.test(l)));
});

test('publishVcItem: 字段一律按字符串写入（毛重 4.33 写 "4.33"，数字会被保存接口拒收 [456]）', async () => {
  const page = vcPage();
  installFakeChrome({ backend: page.backend });
  await publishVcItem(vcItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers });
  const { entries } = page.calls.find((c) => c.method === 'vcSetFields').args[0];
  assert.ok(entries.every((e) => typeof e.value === 'string'), JSON.stringify(entries));
  const value = (field) => entries.find((e) => e.field === field)?.value;
  assert.equal(value('weight'), '4.33');
  assert.equal(value('length'), '408');
  assert.equal(value('marketPrice'), '89.9');
  assert.equal(value('features.model'), 'V2833-D');
  const checked = page.calls.find((c) => c.method === 'vcPayloadCheck').args[0].fields.map((f) => f.field);
  assert.ok(checked.includes('weight') && checked.includes('marketPrice'), '保存前检查写过的字段');
});

test('publishVcItem: 提交数据里字段不是文本时不保存，保留页面并说明', async () => {
  const page = vcPage({ vcPayloadCheck: { ok: false, problems: ['毛重=4.33（数字）'], floats: ['weight=4.33'] } });
  installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'failed');
  assert.match(res.message, /毛重=4\.33（数字）/);
  assert.ok(res.tabId);
  assert.ok(!page.methods().includes('runAction'));
});

test('publishVcItem: 发布接口返回 [456] 时标为失败并带出页面原文', async () => {
  const page = vcPage({ runAction: { ok: false, messages: ['发布商品失败：无效的字符串，请核对后再试 [456]'], errors: [] } });
  installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'failed');
  assert.match(res.message, /\[456\]/);
});

test('publishVcItem: 发布成功时带回京东 SKU 和提交的 SKU 行名称，发布页不查询目录', async () => {
  const page = vcPage({
    vcPayloadCheck: { skuNames: ['抽纸  36包 便携装'] },
    runAction: { ok: true, messages: ['商品已发布（SKU 100200300401）'], errors: [], skuIds: ['100200300401'], productId: '10023456789', applyId: '5566778' },
  });
  const fake = installFakeChrome({ backend: page.backend });
  const lines = [];
  const res = await publishVcItem(vcItem(), settings({ action: 'publish' }), (l) => lines.push(l), { imageMakers: makers });
  assert.equal(res.status, 'published');
  assert.deepEqual(res.skuIds, ['100200300401']);
  assert.equal(res.productId, '10023456789');
  assert.equal(res.applyId, '5566778');
  assert.equal(res.listing.submittedName, '抽纸  36包 便携装');
  assert.ok(!fake.calls.some((c) => c.url?.includes('/ware/wareList') || c.name === 'readCatalogNamesInPage'));
  assert.ok(lines.some((l) => /京东分配的 SKU：100200300401/.test(l)));
});

test('publishVcItem: 提交数据缺少名称时，从发布页 SKU 行读取，保留品牌、空格和规格原文', async () => {
  const name = '维达  棉韧 3层 × 36包';
  const page = vcPage({
    vcPayloadCheck: { skuNames: [], error: '页面没有 convertData' },
    vcSkuRowState: { ok: true, skuName: name },
    runAction: { ok: true, skuIds: ['100200300401'] },
  });
  const fake = installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'published');
  assert.equal(res.listing.submittedName, name);
  assert.equal(fake.calls.filter((call) => call.op === 'tabs.create').length, 1);
});

test('publishVcItem: 京麦转换提交数据时改写名称，记录仍取输入框原文', async () => {
  const formSkuName = '湿巾  10抽*10包';
  const page = vcPage({
    vcPayloadCheck: { formSkuName, skuNames: ['维达湿巾 10抽×10包'] },
    runAction: { ok: true, skuIds: ['100200300401'] },
  });
  installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'published');
  assert.equal(res.listing.submittedName, formSkuName);
});

test('publishVcItem: 页面无法再次回读时，记录刚刚写入并核实的 SKU 商品名称', async () => {
  const page = vcPage({
    vcPayloadCheck: { skuNames: [] }, vcSkuRowState: { ok: false },
    runAction: { ok: true, skuIds: ['100200300401'] },
  });
  installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers });
  const field = page.calls.find((c) => c.method === 'vcSetSkuRow').args[0].name;
  assert.ok(field);
  assert.equal(res.status, 'published');
  assert.equal(res.listing.submittedName, field);
});

test('publishVcItem: 手填名称保留空格和后缀，提交数据被重写时在发布前拦下', async () => {
  const name = '抽纸  36包【手填】';
  const page = vcPage({ vcPayloadCheck: { skuNames: [name + ' 多余规格'] } });
  installFakeChrome({ backend: page.backend });
  const item = vcItem({ title: '维达' + name, vc: PRICES });
  const res = await publishVcItem(item, settings({ action: 'publish' }), () => {}, { imageMakers: makers });
  assert.equal(page.calls.find((c) => c.method === 'vcSetFields').args[0].title, name);
  assert.equal(page.calls.find((c) => c.method === 'vcSetSkuRow').args[0].name, name);
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /提交名称与手填名称不一致/);
  assert.ok(!page.methods().includes('runAction'));
});

test('publishVcItem: 发布 → 点“发布商品”；接口没返回 SKU、商品审核列表里也找不到时仍算发布成功并提醒', async () => {
  const page = vcPage();
  const fake = installFakeChrome({ backend: page.backend, page: listPage({ records: [] }) });
  const lines = [];
  const res = await publishVcItem(vcItem(), settings({ action: 'publish' }), (l) => lines.push(l), { imageMakers: makers, applyRetryMs: 1 });
  assert.equal(page.calls.find((c) => c.method === 'runAction').args[0], 'vc_publish');
  assert.equal(res.status, 'published');
  assert.deepEqual(res.skuIds, []);
  assert.ok(lines.some((l) => /发布接口不返回 SKU，没拿到申请单号/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /商品审核列表里没找到/.test(l)), lines.join('\n'));
  assert.ok(fake.calls.some((c) => c.op === 'tabs.update' && /activeTab=ApplyWare/.test(c.url)), '打开了商品审核列表');
  assert.equal(lines.filter((l) => /秒后刷新再找/.test(l)).length, 2, '没找到时刷新列表重找');
  assert.equal(fake.calls.filter((c) => c.op === 'tabs.update' && /activeTab=ApplyWare/.test(c.url)).length, 3);
});

test('publishVcItem: 接口没返回 SKU 时到商品审核列表按名称和提交时间找回（名称=品牌名+标题）', async () => {
  const page = vcPage({ vcPayloadCheck: { ok: true, problems: [], floats: [], brandTitle: '维达' } });
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const rows = [
    `维达棉韧抽纸 3层100抽*36包\n商品编码: 100448634314\n提交: ${stamp}\n审核中`,
    '维达棉韧抽纸 3层100抽*36包\n商品编码: 100400000001\n提交: 2026-11-09 17:21:58\n审核通过',
    `别的商品\n商品编码: 100400000002\n提交: ${stamp}`,
  ];
  installFakeChrome({ backend: page.backend, page: listPage({ texts: rows }) });
  const lines = [];
  const item = vcItem({ title: '棉韧抽纸 3层100抽*36包', vc: { ...PRICES, erpCode: 'xudezhi.6' } });
  const res = await publishVcItem(item, settings({ action: 'publish' }), (l) => lines.push(l), { imageMakers: makers });
  assert.equal(res.status, 'published');
  assert.deepEqual(res.skuIds, ['100448634314']);
  assert.ok(lines.some((l) => /在商品审核列表里找到了 SKU 100448634314/.test(l)));
});

test('publishVcItem: 同名商品连发时，商品审核列表里已经记进上架总表的 SKU 不再拿，刷新到新提交的那条', async () => {
  const page = vcPage({ vcPayloadCheck: { ok: true, problems: [], floats: [], brandTitle: '维达' } });
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const earlier = `维达棉韧抽纸 3层100抽*36包\n商品编码: 100448634314\n提交: ${stamp}\n审核中`;
  const fresh = `维达棉韧抽纸 3层100抽*36包\n商品编码: 100448634999\n提交: ${stamp}\n审核中`;
  let reads = 0;
  // 第一次读列表：新提交的还没出来，只有上一次发布的；刷新后才有新的
  installFakeChrome({ backend: page.backend, page: listPage({ texts: () => (++reads === 1 ? [earlier] : [fresh, earlier]) }) });
  await chrome.storage.local.set({ masterRecords: [{ id: '100448634314-1', sku: '100448634314', name: '维达棉韧抽纸 3层100抽*36包' }] });
  const lines = [];
  const item = vcItem({ title: '棉韧抽纸 3层100抽*36包', vc: { ...PRICES, erpCode: 'xudezhi.6' } });
  const res = await publishVcItem(item, settings({ action: 'publish' }), (l) => lines.push(l), { imageMakers: makers, applyRetryMs: 1 });
  assert.equal(res.status, 'published');
  assert.deepEqual(res.skuIds, ['100448634999']);
  assert.ok(lines.some((l) => /秒后刷新再找/.test(l)), lines.join('\n'));
});

test('publishVcItem: 页面本地校验没通过时不提交，保留页面并写出原因', async () => {
  const page = vcPage({ vcValidate: { ok: false, errors: ['图片信息识别：请先上传图片'] } });
  installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem(), settings({ action: 'submit_on' }), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'failed');
  assert.match(res.message, /图片信息识别：请先上传图片/);
  assert.ok(res.tabId);
  assert.ok(!page.methods().includes('runAction'));
});

test('publishVcItem: SKU备案号写入后缺少商品资质，保留已填页面供补资料', async () => {
  const page = vcPage({
    vcValidate: { ok: false, errors: ['商品资质：请填写非特化妆品备案'], qualification: '请填写非特化妆品备案' },
  });
  installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /商品资质：请填写非特化妆品备案.*上传所需资质文件.*到期日期/);
  assert.ok(res.tabId);
  const validation = page.calls.findIndex((c) => c.method === 'vcValidate');
  assert.ok(page.methods().indexOf('vcFillSkuAttrs') < validation);
  assert.deepEqual(page.calls[validation].args, [{ openQualification: true }]);
  assert.ok(!page.methods().includes('runAction'));
});

test('publishVcItem: 图片信息识别没完成时标为需处理，不再往下填，保留页面', async () => {
  const page = vcPage({ vcRecognize: { ok: false, errors: ['识别没有成功', '系统繁忙'] } });
  installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem(), settings({ action: 'submit_on' }), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /图片信息识别没有完成（识别没有成功；系统繁忙）/);
  assert.match(res.message, /开始识别/);
  assert.ok(res.tabId);
  assert.ok(!page.methods().includes('setDescriptionHtml'));
  assert.ok(!page.methods().includes('runAction'));
});

test('publishVcItem: 页面已经识别过时不写日志、继续往下填', async () => {
  const page = vcPage({ vcRecognize: { ok: true, already: true, errors: [] } });
  installFakeChrome({ backend: page.backend });
  const lines = [];
  const res = await publishVcItem(vcItem(), settings(), (l) => lines.push(l), { imageMakers: makers });
  assert.equal(res.status, 'filled', res.message);
  assert.ok(!lines.some((l) => /图片信息识别：已识别/.test(l)));
});

test('publishVcItem: 价格没写进去时停止，不再往下填', async () => {
  const page = vcPage({ vcSetFields: { ok: false, failed: ['京东价'], skipped: [] } });
  installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem(), settings(), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'failed');
  assert.match(res.message, /京东价/);
  assert.ok(!page.methods().includes('vcPutImages'));
});

test('publishVcItem: 采购员和销售员 ERP 不同时分别传给页面', async () => {
  const page = vcPage();
  installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem({ vc: { ...PRICES, buyerErp: 'caigou.1', salerErp: 'xiaoshou.2' } }), settings(), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'filled');
  assert.deepEqual(page.calls.find((c) => c.method === 'vcSetErp').args, [{ buyer: 'caigou.1', saler: 'xiaoshou.2' }]);
});

test('publishVcItem: ERP 找不到时标为需处理并保留页面', async () => {
  const page = vcPage({ vcSetErp: { ok: false, people: [], errors: ['采购员：没有找到 ERP“nobody”'] } });
  installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem({ vc: { ...PRICES, erpCode: 'nobody' } }), settings(), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /nobody/);
  assert.ok(res.tabId);
});

test('publishVcItem: 规格抽屉没填好只记日志继续；SKU属性没填好标为需处理', async () => {
  const page = vcPage({
    vcFillSpec: { opened: true, confirmed: false, filled: [], missing: ['层数'], errors: [] },
    vcFillSkuAttrs: { opened: true, confirmed: false, filled: ['层数'], missing: ['纸张尺寸'], errors: [] },
  });
  installFakeChrome({ backend: page.backend });
  const lines = [];
  const res = await publishVcItem(vcItem(), settings(), (l) => lines.push(l), { imageMakers: makers });
  assert.ok(lines.some((l) => /规格没有填好.*层数/.test(l)), lines.join('\n'));
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /纸张尺寸/);
  assert.ok(!page.methods().includes('vcValidate'));
});

test('publishVcItem: 本地透图处理失败时提示更换文件，并在打开京麦前停止', async () => {
  const page = vcPage();
  const fake = installFakeChrome({ backend: page.backend });
  const broken = { ...makers, localTransparent: async () => { throw new Error('压缩后仍超过 3MB'); } };
  const res = await publishVcItem(vcItem(), settings(), () => {}, { imageMakers: broken });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /主图\/06\.png.*压缩后仍超过 3MB.*更换透明底 PNG/);
  assert.ok(!fake.ops().includes('tabs.create'));
});

test('publishVcItem: 品牌未授权等原因被跳回京麦首页时，说明原因并关闭页面', async () => {
  const page = vcPage();
  const fake = installFakeChrome({ backend: page.backend, resolveUrl: () => 'https://shop.jd.com/jdm/home' });
  const res = await publishVcItem(vcItem(), settings(), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'failed');
  assert.match(res.message, /VC 发布页没有打开/);
  assert.ok(fake.ops().includes('tabs.remove'));
});

test('发布队列：旧设置里选的是 POP 店铺也走 VC 发布流程', async () => {
  const page = vcPage();
  const fake = installFakeChrome({ backend: page.backend });
  Object.assign(fake.localStore, { items: [vcItem({ vc: PRICES })], settings: { publish: { platform: 'pop', action: 'none', reuploadDetailImages: false } } });
  const runner = createQueueRunner({ onChange: () => {}, onLog: () => {}, readLocalImages: localFiles }, {
    publish: (item, settings, log, deps) => publishItem(item, settings, log, { ...deps, imageMakers: makers }),
  });
  await runner.publish(['100114866451']);
  assert.ok(page.methods().includes('vcStatus'), page.methods().join(','));
});

// ---------- 源类目不是末级类目（SKU 10077221167161：主数据里只有三级 15901 > 15902 > 15908） ----------
const vcUrl = (categoryId) => `https://wares-jdm.jd.com/vcProductPublish/?bId=17519&publishPageType=1&locType=0&categoryId=${categoryId}`;
const NOT_LEAF = { page: 'vc_publish', ready: false, notLeaf: true, pageError: '您选择的类目不是末级类目' };

/** 老商品：类目还挂在三级“抽纸”上，标题末尾堆了“擦手纸” */
function threeLevelItem(skuId = '10077221167161') {
  const item = vcItem();
  return {
    ...item,
    id: skuId,
    skuId,
    product: {
      ...item.product,
      skuId,
      title: '维达（Vinda）抽纸 硬盒盒装抽纸 精品面巾纸卫生纸巾加厚3层100抽餐巾纸擦手纸 自然无香8盒2提装',
      crumbs: ['家庭清洁/纸品', '清洁纸品', '抽纸', '维达（Vinda）'],
      leafCategory: '抽纸',
      vc: { ...item.product.vc, cateIds: ['15901', '15902', '15908'] },
    },
  };
}

/** 按标签页当前地址回答 vcStatus：categoryId=15908 是“不是末级类目”的错误页 */
function leafAwarePage(overrides = {}, fakeOpts = {}) {
  let fake;
  const currentUrl = () => [...fake.tabs.values()].at(-1)?.url ?? '';
  const page = vcPage({
    vcStatus: () => (/categoryId=15908(?:&|$)/.test(currentUrl()) ? NOT_LEAF : { page: 'vc_publish', ready: true }),
    vcChildCategories: { ok: true, leaf: false, children: CHOUZHI_CHILDREN },
    ...overrides,
  });
  fake = installFakeChrome({ backend: page.backend, ...fakeOpts });
  const navUrls = () => fake.calls.filter((c) => c.op === 'tabs.create' || c.op === 'tabs.update').map((c) => c.url);
  return { page, fake, navUrls };
}

test('publishVcItem: 源类目不是末级类目时到类目页选子类目，改用末级类目重新打开发布页并填完', async () => {
  const { page, navUrls } = leafAwarePage();
  const lines = [];
  const res = await publishVcItem(threeLevelItem(), settings(), (l) => lines.push(l), { imageMakers: makers, leafCache: new Map() });
  assert.equal(res.status, 'filled', `${res.message}\n${lines.join('\n')}`);
  assert.equal(res.target.categoryId, '31403');
  assert.deepEqual(res.target.cateList, ['15901', '15902', '15908', '31403']);
  assert.match(res.message, /类目已自动改为「抽纸 > 常规抽纸」\[31403\]/, '结果里也写明换了类目');
  assert.deepEqual(navUrls(), [vcUrl(15908), CATEGORY_PAGE, vcUrl(31403)]);
  assert.deepEqual(page.calls.find((c) => c.method === 'vcChildCategories').args, [{ path: ['15901', '15902', '15908'] }]);
  assert.ok(lines.some((l) => /抽纸.*15908.*不是末级类目.*常规抽纸.*31403/.test(l)), lines.join('\n'));
  assert.ok(page.methods().includes('vcValidate'), '换成末级类目后照常填写');
});

test('publishVcItem: 同一个非末级类目第二次直接用记下的子类目，不再打开错误的发布页和类目页', async () => {
  const { page, fake, navUrls } = leafAwarePage();
  const leafCache = new Map();
  await publishVcItem(threeLevelItem('10077221167161'), settings(), () => {}, { imageMakers: makers, leafCache });
  const before = navUrls().length;
  const lines = [];
  const res = await publishVcItem(threeLevelItem('10077221167162'), settings(), (l) => lines.push(l), { imageMakers: makers, leafCache });
  assert.equal(res.status, 'filled', res.message);
  assert.deepEqual(navUrls().slice(before), [vcUrl(31403)]);
  assert.equal(page.methods().filter((m) => m === 'vcChildCategories').length, 1);
  assert.equal(lines.filter((l) => /已改用子类目/.test(l)).length, 1, '用缓存时也写明选了哪个子类目，只写一次');
  assert.match(res.message, /31403/);
  assert.ok(fake.ops().includes('tabs.create'));
});

test('publishVcItem: 子类目判断不出来时标为需处理，列出候选类目ID，关闭页面', async () => {
  const { page, fake } = leafAwarePage({ vcChildCategories: { ok: true, leaf: false, children: ROLL_CHILDREN } });
  const res = await publishVcItem(threeLevelItem(), settings(), () => {}, { imageMakers: makers, leafCache: new Map() });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /不是末级类目/);
  assert.match(res.message, /大盘纸\[44477\]、有芯卷纸\[40883\]、无芯卷纸\[40884\]/);
  assert.match(res.message, /15901,15902,15908,44477/, '给出可以直接填的类目ID路径示例');
  assert.ok(!page.methods().includes('getFormSchema'));
  assert.ok(fake.ops().includes('tabs.remove'));
});

test('publishVcItem: 类目页读不到子类目时标为需处理并带出原因', async () => {
  const { page } = leafAwarePage({ vcChildCategories: { ok: false, error: '类目选择页第 1 级里没有类目 15901', children: [] } });
  const res = await publishVcItem(threeLevelItem(), settings(), () => {}, { imageMakers: makers, leafCache: new Map() });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /第 1 级里没有类目 15901/);
  assert.match(res.message, /编辑/);
  assert.ok(!page.methods().includes('getFormSchema'));
});

test('publishVcItem: 发布页显示其他错误时马上带出页面原文，不等 40 秒', async () => {
  const page = vcPage({ vcStatus: { page: 'vc_publish', ready: false, pageError: '该品牌未授权' } });
  installFakeChrome({ backend: page.backend });
  const started = Date.now();
  const res = await publishVcItem(vcItem(), settings(), () => {}, { imageMakers: makers, leafCache: new Map() });
  assert.equal(res.status, 'failed');
  assert.match(res.message, /该品牌未授权/);
  assert.ok(Date.now() - started < 10000);
  assert.equal(page.methods().filter((m) => m === 'vcStatus').length, 1);
});

test('publishVcItem: 自动选的子类目仍被发布页拒绝时标为失败、写明是哪个，并清掉记下的子类目', async () => {
  const { page } = leafAwarePage({ vcStatus: NOT_LEAF });
  const leafCache = new Map();
  const res = await publishVcItem(threeLevelItem(), settings(), () => {}, { imageMakers: makers, leafCache });
  assert.equal(res.status, 'failed');
  assert.match(res.message, /常规抽纸」\[31403\] 在 VC 发布页上仍提示不是末级类目/);
  assert.equal(res.notLeaf, undefined);
  assert.ok(!leafCache.has('15908'), '下次重新读子类目');
  assert.ok(!page.methods().includes('getFormSchema'));
});

test('publishVcItem: 类目页要求登录时标为需处理', async () => {
  const toLogin = (u) => (/categorySelect/.test(u) ? 'https://passport.jd.com/new/login.aspx' : u);
  const { page, fake } = leafAwarePage({}, { resolveUrl: toLogin });
  const res = await publishVcItem(threeLevelItem(), settings(), () => {}, { imageMakers: makers, leafCache: new Map() });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /重新登录/);
  assert.ok(fake.ops().includes('tabs.remove'));
  assert.ok(!page.methods().includes('vcChildCategories'));
});

test('publishVcItem: 按类目路径读上架模板写进日志；超出模板里该类目的上限时不打开发布页', async () => {
  const page = vcPage();
  const fake = installFakeChrome({ backend: page.backend });
  const lines = [];
  const asked = [];
  const template = {
    categoryName: '抽纸',
    path: [{ name: '家庭清洁/纸品' }, { name: '清洁纸品' }, { name: '抽纸' }],
    capturedAt: '2026-11-09T00:00:00.000Z',
    baseFields: [{ field: 'length', min: 1, max: 400 }],
    productProps: [],
  };
  const loadTemplate = async (cateList) => (asked.push(cateList), template);
  const res = await publishVcItem(vcItem(), settings(), (l) => lines.push(l), { imageMakers: makers, loadTemplate });
  assert.deepEqual(asked, [['15901', '15902', '15908', '31403']]);
  assert.ok(lines.includes('上架模板：家庭清洁/纸品 > 清洁纸品 > 抽纸（2026-11-09 录制）'));
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /长“408”超出页面允许的范围（1~400mm/);
  assert.ok(!fake.ops().includes('tabs.create'));
});

test('publishVcItem: 发布后页面整页跳走、脚本没来得及返回时，按落地地址判断（申请中列表 / publish-success?wareId=）', async () => {
  for (const [landing, productId] of [
    ['https://wares-jdm.jd.com/ware/wareList?businessModel=1&activeTab=ApplyWare', ''],
    ['https://wares-jdm.jd.com/ware/publish-success?wareId=10023456789&applyId=5566778&categoryId=31403', '10023456789'],
  ]) {
    let fake;
    const page = vcPage({
      runAction: () => {
        for (const [id, tab] of fake.tabs) fake.tabs.set(id, { ...tab, url: landing });
        return {}; // 页面跳走，脚本被打断，没有结果
      },
    });
    fake = installFakeChrome({ backend: page.backend });
    const lines = [];
    const res = await publishVcItem(vcItem(), settings({ action: 'publish' }), (l) => lines.push(l), { imageMakers: makers, landTimeoutMs: 500, applyRetryMs: 1 });
    assert.equal(res.status, 'published', res.message);
    assert.equal(res.productId, productId);
    assert.deepEqual(res.skuIds, []);
    assert.match(res.message, productId ? /申请单 5566778，SKU 待从商品审核列表取回/ : /没拿到申请单号/);
  }
});

// ---- 按申请单号找 SKU（2026-11-20 实测：发布接口只返回 applyId，SKU 要到商品审核列表按 applyId 对） ----
const SAME_NAME = '维达棉韧抽纸 3层100抽*36包';
const applyRecord = (applyId, productId, created = Date.now()) => ({ applyId, productId, productName: SAME_NAME, created });
const namedItem = () => vcItem({ title: '棉韧抽纸 3层100抽*36包', vc: { ...PRICES, erpCode: 'xudezhi.6' } });
const namedPage = (runAction) => vcPage({ vcPayloadCheck: { ok: true, problems: [], floats: [], brandTitle: '维达' }, runAction });
const APPLY_OK = { ok: true, messages: ['商品已发布（申请单 new-apply，SKU 待从商品审核列表取回）'], errors: [], skuIds: [], applyId: 'new-apply', serverTime: Date.now() };

test('publishVcItem: 同名商品连发、新提交的还没进列表时，不拿上一次的 SKU；刷新后按申请单号对上新的', async () => {
  const page = namedPage(APPLY_OK);
  const earlier = applyRecord('old-apply', 100448634314, Date.now() - 30e3);
  let reads = 0;
  installFakeChrome({ backend: page.backend, page: listPage({ records: () => (++reads === 1 ? [earlier] : [applyRecord('new-apply', 100448634999), earlier]) }) });
  const lines = [];
  const res = await publishVcItem(namedItem(), settings({ action: 'publish' }), (l) => lines.push(l), { imageMakers: makers, applyRetryMs: 1 });
  assert.equal(res.status, 'published');
  assert.deepEqual(res.skuIds, ['100448634999']);
  assert.equal(res.applyId, 'new-apply');
  assert.ok(lines.some((l) => /找到了 SKU 100448634999（按申请单 new-apply）/.test(l)), lines.join('\n'));
  assert.equal(res.message, '商品已发布（申请单 new-apply，SKU 100448634999）');
  assert.ok(lines.some((l) => /秒后刷新再找/.test(l)));
});

test('publishVcItem: 有申请单号但列表里一直没有它时留空，不按同名商品去猜', async () => {
  const page = namedPage(APPLY_OK);
  installFakeChrome({ backend: page.backend, page: listPage({ records: [applyRecord('old-apply', 100448634314)] }) });
  const lines = [];
  const res = await publishVcItem(namedItem(), settings({ action: 'publish' }), (l) => lines.push(l), { imageMakers: makers, applyRetryMs: 1 });
  assert.equal(res.status, 'published');
  assert.deepEqual(res.skuIds, []);
  assert.ok(lines.some((l) => /申请单 new-apply 不在列表里/.test(l)), lines.join('\n'));
});

test('publishVcItem: 审核列表里没找到申请单时，按申请单号到申请详情页兜底找回 SKU', async () => {
  const page = namedPage(APPLY_OK);
  installFakeChrome({
    backend: page.backend,
    page: listPage({ records: [applyRecord('old-apply', 100448634314)], detailSku: '100448634888' }),
  });
  const lines = [];
  const res = await publishVcItem(namedItem(), settings({ action: 'publish' }), (l) => lines.push(l), { imageMakers: makers, applyRetryMs: 1 });
  assert.equal(res.status, 'published');
  assert.deepEqual(res.skuIds, ['100448634888']);
  assert.equal(res.listing.submittedName, namedItem().edits.title);
  assert.ok(lines.some((l) => /在申请详情页里找到了 SKU 100448634888（按申请单 new-apply）/.test(l)), lines.join('\n'));
});

test('publishVcItem: runAction 返回 ok 但未带出编号时，读回 sessionStorage 里的申请单号并找回 SKU', async () => {
  const page = namedPage({ ok: true, messages: [], errors: [] });
  const records = [applyRecord('mark-apply', 100448634777)];
  installFakeChrome({ backend: page.backend, page: listPage({ records, mark: { applyId: 'mark-apply', skuIds: [], failure: null } }) });
  const res = await publishVcItem(namedItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers, applyRetryMs: 1 });
  assert.equal(res.status, 'published');
  assert.equal(res.applyId, 'mark-apply');
  assert.deepEqual(res.skuIds, ['100448634777']);
});

test('publishVcItem: 页面跳走、脚本没返回时，到落地页读回发布页存下的申请单号，再按它找 SKU', async () => {
  let fake;
  const landing = 'https://wares-jdm.jd.com/ware/wareList?businessModel=1&activeTab=ApplyWare';
  const page = namedPage(() => {
    for (const [id, tab] of fake.tabs) fake.tabs.set(id, { ...tab, url: landing });
    return {};
  });
  const records = [applyRecord('new-apply', 100448634999), applyRecord('old-apply', 100448634314)];
  fake = installFakeChrome({ backend: page.backend, page: listPage({ records, mark: { applyId: 'new-apply', serverTime: Date.now(), skuIds: [], text: '{"code":200}' } }) });
  const res = await publishVcItem(namedItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers, landTimeoutMs: 500, applyRetryMs: 1 });
  assert.equal(res.status, 'published', res.message);
  assert.equal(res.applyId, 'new-apply');
  assert.deepEqual(res.skuIds, ['100448634999']);
  assert.match(res.message, /申请单 new-apply/);
  const markCall = fake.calls.find((c) => c.name === 'readPublishMarkInPage');
  const runCall = page.calls.find((c) => c.method === 'runAction');
  assert.equal(markCall.args[0], runCall.args[1].nonce, '按这次发布的 nonce 读');
});

test('publishVcItem: 读不到列表组件数据时退回读文字，按服务器时间 15 秒内的同名商品对；上一次的同名商品不算', async () => {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  const serverTime = Date.now();
  const page = namedPage({ ...APPLY_OK, serverTime });
  const texts = [`${SAME_NAME}\n商品编码: 100448634999\n提交: ${stamp(serverTime)}`, `${SAME_NAME}\n商品编码: 100448634314\n提交: ${stamp(serverTime - 75e3)}`];
  installFakeChrome({ backend: page.backend, page: listPage({ records: null, texts }) });
  const res = await publishVcItem(namedItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers, applyRetryMs: 1 });
  assert.deepEqual(res.skuIds, ['100448634999']);
});

test('方图上传期间主页面丢失：恢复表单并只提交一次', async () => {
  let first = true;
  const page = vcPage({
    vcPutImages: ([input]) => {
      if (first) {
        first = false;
        throw new Error('Frame with ID 0 was removed.');
      }
      return { ok: true, count: (input.images || input.names).length };
    },
    runAction: { ok: true, skuIds: ['100200300400'] },
  });
  installFakeChrome({ backend: page.backend });
  const result = await publishVcItem(vcItem(), settings({ action: 'submit_on' }), () => {}, { imageMakers: makers });
  assert.equal(result.status, 'published', result.message);
  assert.equal(page.methods().filter((m) => m === 'vcSetFields').length, 2);
  assert.equal(page.methods().filter((m) => m === 'runAction').length, 1);
});

test('发布页在初次加载时消失：重新打开后只提交一次', async () => {
  const page = vcPage({ runAction: { ok: true, skuIds: ['100200300400'] } });
  const fake = installFakeChrome({ backend: page.backend });
  const create = chrome.tabs.create;
  let opens = 0;
  chrome.tabs.create = async (options) => {
    const tab = await create(options);
    if (++opens === 1) await chrome.tabs.remove(tab.id);
    return tab;
  };
  const result = await publishVcItem(vcItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers });
  assert.equal(result.status, 'published', result.message);
  assert.equal(opens, 2);
  assert.equal(page.methods().filter((m) => m === 'runAction').length, 1);
  assert.equal(fake.tabs.size, 0);
});

test('连续两次打不开发布页：返回该商品的具体原因', async () => {
  const page = vcPage();
  installFakeChrome({ backend: page.backend });
  let opens = 0;
  chrome.tabs.create = async () => { opens += 1; throw new Error('目标窗口已关闭'); };
  const result = await publishVcItem(vcItem(), settings({ action: 'publish' }), () => {}, { imageMakers: makers });
  assert.equal(result.status, 'failed');
  assert.match(result.message, /打开京麦发布页失败.*目标窗口已关闭/);
  assert.equal(opens, 2);
  assert.ok(!page.methods().includes('runAction'));
});

test('上传时标签页消失：新开一页，第二次再中断时停止', async () => {
  const page = vcPage({
    vcPutImages: () => {
      fake.tabs.clear();
      throw new Error('Frame with ID 0 was removed.');
    },
  });
  const fake = installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem(), settings({ action: 'submit_on' }), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'failed');
  assert.match(res.message, /提交前/);
  assert.equal(fake.ops().filter((op) => op === 'tabs.create').length, 2);
  assert.ok(!page.methods().includes('runAction'));
});

test('已点发布后丢失主页面且没有成功凭据：保留待核对状态且不重发', async () => {
  for (const error of ['Frame with ID 0 was removed.', 'No tab with id: 100.']) {
    const page = vcPage({ runAction: () => { throw new Error(error); } });
    installFakeChrome({ backend: page.backend });
    const result = await publishVcItem(vcItem(), settings({ action: 'submit_on' }), () => {}, { imageMakers: makers, landTimeoutMs: 0 });
    assert.equal(result.status, 'need_action', error);
    assert.equal(page.methods().filter((m) => m === 'runAction').length, 1);
  }
});

test('业务繁忙失败表保留业务码和跟踪号', async () => {
  const page = vcPage({ runAction: { ok: false, messages: ['发布商品失败：业务繁忙'], saveResponses: [JSON.stringify({ code: 201, bCode: '10001', 'dsm-trace-id': 'example' })] } });
  installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(vcItem(), settings({ action: 'submit_on' }), () => {}, { imageMakers: makers });
  assert.equal(res.status, 'failed');
  assert.match(res.message, /业务繁忙.*code 201.*bCode 10001.*trace-id example/);
});

// ---------- 产品线未授权（如 31401 婴童乳霜纸未授权维达 17519）→ 自动切换到已授权同类目 ----------

const BABY_CREAM_CATALOG = {
  entries: [
    { categoryId: '31401', categoryName: '婴童乳霜纸', path: '母婴 > 婴童洗护 > 婴童乳霜纸', leafIds: ['31401'], file: '31401.json' },
    { categoryId: '52259', categoryName: '乳霜纸', path: '家庭清洁/纸品 > 清洁纸品 > 乳霜纸', leafIds: ['52259'], file: '52259.json' },
    { categoryId: '15908', categoryName: '抽纸', path: '家庭清洁/纸品 > 清洁纸品 > 抽纸', leafIds: ['31403', '31404'], file: '15908.json' },
  ],
  byId: new Map([
    ['31401', { categoryId: '31401', categoryName: '婴童乳霜纸', isLeaf: true, path: [{ id: '1319', name: '母婴' }, { id: '1527', name: '婴童洗护' }, { id: '31401', name: '婴童乳霜纸' }], capturedAt: '2026-11-09T00:00:00Z' }],
    ['52259', { categoryId: '52259', categoryName: '乳霜纸', isLeaf: true, path: [{ id: '15901', name: '家庭清洁/纸品' }, { id: '15902', name: '清洁纸品' }, { id: '52259', name: '乳霜纸' }], capturedAt: '2026-11-09T00:00:00Z' }],
    ['15908', { categoryId: '15908', categoryName: '抽纸', isLeaf: false, publishCategoryId: '31403', path: [{ id: '15901', name: '家庭清洁/纸品' }, { id: '15902', name: '清洁纸品' }, { id: '15908', name: '抽纸' }], leafChildren: [{ id: '31403', name: '常规抽纸' }, { id: '31404', name: '乳霜纸' }], capturedAt: '2026-11-09T00:00:00Z' }],
  ]),
};

function babyCreamItem(edits = { vc: { ...PRICES, erpCode: 'zhanghaosen.9' } }) {
  const base = vcItem(edits);
  return {
    ...base,
    id: '100262527191',
    skuId: '100262527191',
    url: 'https://item.jd.com/100262527191.html',
    product: {
      ...base.product,
      skuId: '100262527191',
      title: '维达（Vinda）抽纸 兔兔柔保湿纸4层30抽*30包M码 线条小狗 婴儿乳霜纸云柔巾',
      crumbs: ['母婴', '婴童洗护', '婴童乳霜纸'],
      leafCategory: '婴童乳霜纸',
      vc: { ...base.product.vc, cateIds: ['1319', '1527', '31401'], brandId: 17519 },
    },
  };
}

test('publishVcItem: 31401 未授权维达[17519] → 预检秒拦并自动切到抽纸>乳霜纸[31404]发布成功，同批第二个商品直接复用缓存', async () => {
  let fake;
  const currentUrl = () => [...fake.tabs.values()][0]?.url ?? '';
  const page = vcPage({
    vcStatus: () => ({
      page: 'vc_publish',
      ready: true,
      categoryText: /categoryId=31401/.test(currentUrl())
        ? '母婴[1319] > 婴童洗护[1527] > 婴童乳霜纸[31401]'
        : '家庭清洁/纸品[15901] > 清洁纸品[15902] > 抽纸[15908] > 乳霜纸[31404]',
    }),
    vcCheckBrandAuth: () =>
      /categoryId=31401/.test(currentUrl())
        ? { ok: true, authorized: false, complete: true, brands: [{ id: '14917', name: '润本（RUNBEN）' }] }
        : { ok: true, authorized: true, complete: true, brands: [{ id: '17519', name: '维达（Vinda）' }] },
    runAction: { ok: true, skuIds: ['100999888777'] },
  });
  fake = installFakeChrome({ backend: page.backend });
  const cache = new Map();
  const deps = {
    imageMakers: makers,
    brandCategoryCache: cache,
    loadCatalog: async () => ({ catalog: BABY_CREAM_CATALOG, errors: [] }),
    loadTemplate: async () => null,
  };

  const res1 = await publishVcItem(babyCreamItem(), settings({ action: 'publish' }), () => {}, deps);
  assert.equal(res1.status, 'published', res1.message);
  assert.equal(res1.target.categoryId, '31404');
  assert.deepEqual(res1.target.cateList, ['15901', '15902', '15908', '31404']);
  assert.match(res1.message, /原类目「婴童乳霜纸」\[31401\] 未授权品牌 17519，已自动改用同类目/);
  assert.equal(page.methods().filter((m) => m === 'vcPutImages').length, 3, '31401 未授权前不上传图片，只在 31404 上传一轮');

  // 第二个同源类目商品：直接从缓存打开 31404，不再先开 31401
  const createdBefore = fake.calls.filter((c) => c.op === 'tabs.create').length;
  const res2 = await publishVcItem(babyCreamItem(), settings({ action: 'publish' }), () => {}, deps);
  assert.equal(res2.status, 'published', res2.message);
  assert.equal(res2.target.categoryId, '31404');
  const secondOpened = fake.calls.filter((c) => c.op === 'tabs.create')[createdBefore].url;
  assert.match(secondOpened, /categoryId=31404/);
});

test('publishVcItem: 预检无法判断时，提交返回 bCode 4010156 仍能自动切到授权同类目重发成功', async () => {
  let fake;
  const currentUrl = () => [...fake.tabs.values()][0]?.url ?? '';
  const err4010156 = JSON.stringify({
    code: 201,
    bCode: '4010156',
    msg: '匹配产品线异常！请核对此账号下是否授权类目婴童乳霜纸（31401）维达（Vinda）（17519）产品线授权。',
    'dsm-trace-id': '9246681.41661.17959360193330240',
  });
  const page = vcPage({
    vcCheckBrandAuth: () =>
      /categoryId=31401/.test(currentUrl())
        ? { ok: true, authorized: null, complete: false, brands: [] }
        : /categoryId=52259/.test(currentUrl())
          ? { ok: true, authorized: true, complete: true, brands: [{ id: '17519', name: '维达（Vinda）' }] }
          : { ok: true, authorized: false, complete: true, brands: [] },
    runAction: () =>
      /categoryId=31401/.test(currentUrl())
        ? { ok: false, messages: ['发布商品失败：匹配产品线异常'], saveResponses: [err4010156] }
        : { ok: true, skuIds: ['100999888778'] },
  });
  fake = installFakeChrome({ backend: page.backend });
  const res = await publishVcItem(babyCreamItem(), settings({ action: 'publish' }), () => {}, {
    imageMakers: makers,
    brandCategoryCache: new Map(),
    loadCatalog: async () => ({ catalog: BABY_CREAM_CATALOG, errors: [] }),
    loadTemplate: async () => null,
  });
  assert.equal(res.status, 'published', res.message);
  assert.equal(res.target.categoryId, '52259', '31404 未授权时顺延命中 52259');
});

test('publishVcItem: 手动指定的类目未授权品牌时不悄悄改类目，立刻标为需处理并提示授权品牌和建议同类目', async () => {
  const page = vcPage({
    vcCheckBrandAuth: { ok: true, authorized: false, complete: true, brands: [{ id: '14917', name: '润本（RUNBEN）' }] },
  });
  installFakeChrome({ backend: page.backend });
  const item = babyCreamItem({ vc: { ...PRICES, erpCode: 'zhanghaosen.9' }, cateList: [1319, 1527, 31401], cateName: '母婴 > 婴童洗护 > 婴童乳霜纸' });
  const res = await publishVcItem(item, settings({ action: 'publish' }), () => {}, {
    imageMakers: makers,
    brandCategoryCache: new Map(),
    loadCatalog: async () => ({ catalog: BABY_CREAM_CATALOG, errors: [] }),
    loadTemplate: async () => null,
  });
  assert.equal(res.status, 'need_action');
  assert.match(res.message, /手动指定的类目「婴童乳霜纸」\[31401\] 未授权品牌 17519/);
  assert.match(res.message, /润本（RUNBEN）\[14917\]/);
  assert.match(res.message, /31404/);
  assert.ok(!page.methods().includes('vcPutImages'), '未授权时提前拦下，不白传图片');
});
