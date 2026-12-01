// 产品线（品牌 + 类目）授权校验与同类目自动匹配单元测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  brandMismatchMessage,
  categoryCoreTerms,
  findAlternativeCategories,
  formatAuthBrands,
  isProductLineMismatch,
  searchKeywordsForCategory,
} from '../src/shared/vc-brand-category.js';
import { buildVcPublishPlan } from '../src/shared/vc-plan.js';
import { buildReview } from '../src/shared/vc-review.js';
import { DEFAULT_SETTINGS } from '../src/shared/settings.js';
import { vcLeafTemplate, vcTemplateAttrs } from '../src/shared/vc-templates.js';

const VC_SRC = readFileSync(new URL('../src/inject/backend-vc.js', import.meta.url), 'utf8');
const DRAWER_SRC = readFileSync(new URL('../src/inject/backend-vc-drawer.js', import.meta.url), 'utf8');
const INDEX = JSON.parse(readFileSync(new URL('../templates/vc/index.json', import.meta.url), 'utf8'));

function loadCatalog(ids) {
  const entries = INDEX.templates.filter((t) => !ids || ids.includes(t.categoryId));
  const byId = new Map(entries.map((e) => [e.categoryId, JSON.parse(readFileSync(new URL(`../templates/vc/${e.file}`, import.meta.url), 'utf8'))]));
  return { entries, byId };
}

test('isProductLineMismatch: 识别 bCode 4010156 与产品线授权报错文案', () => {
  const resp = JSON.stringify({
    code: 201,
    bCode: '4010156',
    msg: '匹配产品线异常！请核对此账号下是否授权类目婴童乳霜纸（31401）维达（Vinda）（17519）产品线授权。',
    'dsm-trace-id': '9246681.41661.17959360193330240',
  });
  assert.equal(isProductLineMismatch({ responses: [resp] }), true);
  assert.equal(isProductLineMismatch({ messages: ['发布商品失败：匹配产品线异常！'] }), true);
  assert.equal(isProductLineMismatch({ responses: [JSON.stringify({ code: 201, bCode: '10001', msg: '业务繁忙' })] }), false);
});

test('categoryCoreTerms & searchKeywordsForCategory: 去掉人群/部门前缀，过滤泛称', () => {
  assert.deepEqual(categoryCoreTerms('母婴 > 婴童洗护 > 婴童乳霜纸'), ['乳霜纸']);
  assert.deepEqual(categoryCoreTerms('婴童乳霜纸[31401]'), ['乳霜纸']);
  assert.deepEqual(categoryCoreTerms('宝宝洗衣液'), ['洗衣液']);
  assert.deepEqual(categoryCoreTerms('棉柔巾/绵柔巾'), ['棉柔巾', '绵柔巾']);
  assert.deepEqual(categoryCoreTerms('素食礼包/礼盒'), ['素食礼包']);
  assert.deepEqual(searchKeywordsForCategory('母婴[1319] > 婴童洗护[1527] > 婴童乳霜纸[31401]'), ['乳霜纸']);
});

test('findAlternativeCategories: 婴童乳霜纸[31401] 匹配到 抽纸>乳霜纸[31404] 和 清洁纸品>乳霜纸[52259]', () => {
  const catalog = loadCatalog(['31401', '52259', '15908', '15909']);
  const vindaDraw = { title: '维达（Vinda）抽纸 兔兔柔保湿纸4层30抽*30包M码 婴儿乳霜纸云柔巾', leafCategory: '婴童乳霜纸' };
  const cands = findAlternativeCategories({
    target: { categoryId: '31401', cateList: ['1319', '1527', '31401'], name: '婴童乳霜纸', brandId: 17519 },
    catalog,
    product: vindaDraw,
  });
  assert.deepEqual(
    cands.map((c) => c.categoryId),
    ['31404', '52259'],
    '标题以“抽纸”开头时优先“抽纸 > 乳霜纸 [31404]”，其次“清洁纸品 > 乳霜纸 [52259]”',
  );
  assert.deepEqual(cands[0].cateList, ['15901', '15902', '15908', '31404']);
  assert.deepEqual(cands[1].cateList, ['15901', '15902', '52259']);

  const nonDraw = { title: '维达（Vinda）保湿柔纸巾 云柔巾 便携装', leafCategory: '婴童乳霜纸' };
  const cands2 = findAlternativeCategories({
    target: { categoryId: '31401', cateList: ['1319', '1527', '31401'], name: '婴童乳霜纸', brandId: 17519 },
    catalog,
    product: nonDraw,
  });
  assert.deepEqual(
    cands2.map((c) => c.categoryId),
    ['52259', '31404'],
    '标题未提“抽纸”时优先层级更短的“乳霜纸 [52259]”',
  );
});

test('findAlternativeCategories: 跨部门棉柔巾/洗衣液能匹配，礼盒这类泛称不误匹配无关类目', () => {
  const catalog = loadCatalog();
  const cotton = findAlternativeCategories({
    target: { categoryId: '21420', cateList: ['1319', '1527', '21420'], name: '棉柔巾/绵柔巾', brandId: 17519 },
    catalog,
  });
  assert.deepEqual(cotton.map((c) => c.categoryId), ['22378']);

  const laundry = findAlternativeCategories({
    target: { categoryId: '17834', cateList: ['1319', '1527', '17835', '17834'], name: '宝宝洗衣液', brandId: 3709 },
    catalog,
  });
  assert.deepEqual(laundry.map((c) => c.categoryId), ['15924']);

  const giftBox = findAlternativeCategories({
    target: { categoryId: '37131', cateList: ['1320', '37131'], name: '素食礼包/礼盒', brandId: 1 },
    catalog,
  });
  assert.deepEqual(giftBox, [], '不能只靠“礼盒”泛称把素食礼包误配到肉类/海味/蜜饯礼盒');
});

test('findAlternativeCategories: 结合实时类目搜索结果，去重并排除已试类目', () => {
  const cands = findAlternativeCategories({
    target: { categoryId: '31401', name: '源商品类目', brandId: 17519 },
    categoryText: '母婴[1319] > 婴童洗护[1527] > 婴童乳霜纸[31401]',
    searchResults: [
      '母婴[1319] > 婴童洗护[1527] > 婴童乳霜纸[31401]',
      '家庭清洁/纸品[15901] > 清洁纸品[15902] > 乳霜纸[52259]',
      '家庭清洁/纸品[15901] > 清洁纸品[15902] > 抽纸[15908] > 乳霜纸[31404]',
    ],
    excludeIds: ['52259'],
  });
  assert.deepEqual(cands.map((c) => c.categoryId), ['31404']);
});

test('brandMismatchMessage & formatAuthBrands: 输出清晰的授权品牌与建议同类目', () => {
  assert.equal(formatAuthBrands([{ id: '14917', name: '润本（RUNBEN）' }]), '润本（RUNBEN）[14917]');
  const msg = brandMismatchMessage({
    target: { categoryId: '31401', name: '婴童乳霜纸', brandId: 17519 },
    authBrands: [{ id: '14917', name: '润本（RUNBEN）' }],
    alternatives: [{ categoryId: '31404', name: '家庭清洁/纸品 > 清洁纸品 > 抽纸 > 乳霜纸' }],
    manual: true,
  });
  assert.match(msg, /手动指定的类目「婴童乳霜纸」\[31401\] 未授权品牌 17519/);
  assert.match(msg, /润本（RUNBEN）\[14917\]/);
  assert.match(msg, /31404/);
});

// ---------- backend-vc.js 的 vcCheckBrandAuth（页面内拦截 queryBrandList / 读品牌下拉） ----------

function loadVcPage({ apiBody = null, domItems = [], onInputClick } = {}) {
  let expanded = false;
  const itemClicks = [];
  const listItems = domItems.map((text) => ({
    innerText: text,
    textContent: text,
    isConnected: true,
    click() {
      itemClicks.push(text);
      expanded = false;
    },
    dispatchEvent: () => true,
  }));
  const input = {
    disabled: false,
    scrollIntoView: () => {},
    blur: () => {
      expanded = false;
    },
    getAttribute: (k) => (k === 'aria-controls' ? 'brand-listbox' : k === 'aria-expanded' ? String(expanded) : null),
    dispatchEvent: () => true,
    click() {
      expanded = !expanded;
      if (expanded && onInputClick) onInputClick();
    },
  };
  const root = { querySelector: () => input };
  const fApi = {
    fields: () => ['brandId', 'imageList', 'productTitle'],
    el: (field) => (field === 'brandId' ? { $el: root } : null),
    getValue: () => '17519',
  };
  const util = {
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
    qsa: (sel, scope) => (sel === 'li.jd-select-dropdown__item' && (expanded || scope) ? listItems : []),
    visible: () => expanded,
    textOf: (e) => (e ? String(e.innerText || '').trim() : ''),
    norm: (s) => String(s || '').toLowerCase(),
    waitFor: async (fn, { timeout = 200, interval = 10 } = {}) => {
      const end = Date.now() + Math.min(timeout, 300);
      while (Date.now() < end) {
        const v = fn();
        if (v) return v;
        await new Promise((r) => setTimeout(r, Math.min(interval, 10)));
      }
      return fn();
    },
    setNativeValue: () => {},
    click: (el) => el.click(),
  };
  class FakeXhr {
    constructor() {
      this.listeners = [];
      this.responseText = apiBody ? JSON.stringify(apiBody) : '';
      this.responseURL = 'https://sff.jd.com/api?v=1.0&appId=LOJSQ9GFSRQDTF6ZE9KU&api=dsm.wareshopv2.ware.WareBrandService.queryBrandList';
    }
    addEventListener(type, fn) {
      if (type === 'load') this.listeners.push(fn);
    }
    send() {
      this.listeners.forEach((fn) => fn());
    }
  }
  const backend = {
    __core: true,
    __media: true,
    util,
    mediaUtil: { componentChain: () => [], commitInput: () => {} },
    getFApi: () => fApi,
    pinia: () => null,
  };
  const window = { __JDMOVE__: { backend } };
  const document = { getElementById: (id) => (id === 'brand-listbox' ? { id } : null), body: { innerText: '' } };
  vm.runInNewContext(VC_SRC, {
    window,
    document,
    location: { pathname: '/vcProductPublish/', href: 'https://wares-jdm.jd.com/vcProductPublish/?bId=17519&categoryId=31401' },
    XMLHttpRequest: FakeXhr,
    KeyboardEvent: class KeyboardEvent {},
    MouseEvent: class MouseEvent {},
    Event: class Event {},
    setTimeout,
  });
  return { B: backend, FakeXhr, itemClicks, isExpanded: () => expanded };
}

test('vcCheckBrandAuth: 31401 下 queryBrandList 只返回润本[14917] → 判定维达[17519]未授权并收起下拉框', async () => {
  const apiBody = {
    code: 200,
    data: { data: [{ brandId: 14917, brandName: '润本（RUNBEN）' }], totalCount: 1, pageSize: 50 },
  };
  const page = loadVcPage({
    apiBody,
    onInputClick: () => new page.FakeXhr().send(),
  });
  const res = await page.B.vcCheckBrandAuth({ brandId: 17519, timeoutMs: 200 });
  assert.equal(res.ok, true);
  assert.equal(res.authorized, false);
  assert.equal(res.complete, true);
  assert.deepEqual(JSON.parse(JSON.stringify(res.brands)), [{ id: '14917', name: '润本（RUNBEN）' }]);
  assert.equal(page.isExpanded(), false);
});

test('vcCheckBrandAuth: 31404 下 queryBrandList 包含维达[17519] → 判定已授权并点击确认选中', async () => {
  const apiBody = {
    code: 200,
    data: {
      data: [
        { brandId: 17519, brandName: '维达（Vinda）' },
        { brandId: 18477, brandName: '心相印（Mind Act Upon Mind）' },
      ],
      totalCount: 2,
      pageSize: 50,
    },
  };
  const page = loadVcPage({
    apiBody,
    domItems: ['维达（Vinda）[17519]-维达纸业（中国）有限公司', '心相印（Mind Act Upon Mind）[18477]-恒安（中国）纸业有限公司'],
    onInputClick: () => new page.FakeXhr().send(),
  });
  const res = await page.B.vcCheckBrandAuth({ brandId: 17519, timeoutMs: 200 });
  assert.equal(res.ok, true);
  assert.equal(res.authorized, true);
  assert.deepEqual(page.itemClicks, ['维达（Vinda）[17519]-维达纸业（中国）有限公司']);
});

test('vcCheckBrandAuth: 授权品牌超过单页上限且首页未命中 → 返回 authorized:null 不误拦', async () => {
  const apiBody = {
    code: 200,
    data: { data: [{ brandId: 14917, brandName: '润本（RUNBEN）' }], totalCount: 120, pageSize: 50 },
  };
  const page = loadVcPage({
    apiBody,
    onInputClick: () => new page.FakeXhr().send(),
  });
  const res = await page.B.vcCheckBrandAuth({ brandId: 17519, timeoutMs: 200 });
  assert.equal(res.ok, true);
  assert.equal(res.authorized, null);
  assert.equal(res.complete, false);
});

// ---------- 100262527191 跨类目切到 31404 / 52259 后属性填写回归 ----------

test('100262527191 切到 31404 和 52259：自动补齐 是否印花、将 31401 的“4层及以上”还原为“4层”', () => {
  const t15908 = JSON.parse(readFileSync(new URL('../templates/vc/15908.json', import.meta.url), 'utf8'));
  const t31404 = vcLeafTemplate(t15908, '31404');
  const t52259 = JSON.parse(readFileSync(new URL('../templates/vc/52259.json', import.meta.url), 'utf8'));
  const prod = {
    skuId: '100262527191',
    title: '维达（Vinda）抽纸 兔兔柔保湿纸4层30抽*30包M码 线条小狗 婴儿乳霜纸云柔巾',
    brand: { id: 17519, name: '维达（Vinda）' },
    params: [{ name: '单包净重', value: '55g' }, { name: '包装形式', value: '提装' }],
    variants: [],
    mainImages: ['https://img14.360buyimg.com/sku/jfs/t1/a.jpg'],
    detailImages: ['https://img14.360buyimg.com/sku/jfs/t1/d.jpg'],
    upc: '6901236337233',
    vc: { cateIds: ['1319', '1527', '31401'], brandId: 17519, model: 'V2341', lengthMm: 154, widthMm: 150, heightMm: 96, weightKg: 1.74 },
  };
  // 模拟用户在 31401 审核表中已经保存了“层数=4层及以上”和“纸张尺寸=130×190”
  const edits = {
    vc: { marketPrice: 59.9, jdPrice: 49.9, costPrice: 35 },
    attrOverrides: { 纸张尺寸: '130mm×190mm', 层数: '4层及以上' },
  };
  const localImages = { transparentUrl: 'blob:local-transparent' };
  for (const tpl of [t31404, t52259]) {
    const plan = buildVcPublishPlan({
      product: prod,
      edits,
      settings: DEFAULT_SETTINGS,
      schema: { attrs: vcTemplateAttrs(tpl) },
      template: tpl,
      localImages,
    });
    assert.deepEqual(plan.blockers, []);
    assert.equal(plan.skuAttrValues['是否印花'], '无印花');
    assert.equal(plan.skuQuantityFields.select['层数'], '4层');
    assert.equal(plan.skuQuantityFields.select['包装形式'], '提装');
    const rev = buildReview({ product: prod, edits, settings: DEFAULT_SETTINGS, template: tpl, localImages });
    assert.deepEqual(rev.problems, [], `${tpl.publishCategoryId} 下必填项应全部齐备`);
    assert.equal(rev.ready, true);
  }

  // 标题明确写“印花”（且非“无印花”）时默认判“印花”，属性覆盖优先
  const printed = { ...prod, title: '维达（Vinda）抽纸 立体印花4层30抽*30包 乳霜纸' };
  const printedPlan = buildVcPublishPlan({ product: printed, edits, settings: DEFAULT_SETTINGS, schema: { attrs: vcTemplateAttrs(t31404) }, template: t31404 });
  assert.equal(printedPlan.skuAttrValues['是否印花'], '印花');
  const overridePlan = buildVcPublishPlan({
    product: printed,
    edits: { ...edits, attrOverrides: { ...edits.attrOverrides, 是否印花: '无印花' } },
    settings: DEFAULT_SETTINGS,
    schema: { attrs: vcTemplateAttrs(t31404) },
    template: t31404,
  });
  assert.equal(overridePlan.skuAttrValues['是否印花'], '无印花');
});

test('backend-vc-drawer: 横向裁切懒卸载的第一列字段（如 31404 的是否印花），滚入视口挂载后能正常识别并填写', async () => {
  let mounted = false;
  let filledVal = '';
  const input = {
    readOnly: false,
    disabled: false,
    get value() {
      return filledVal;
    },
    set value(v) {
      filledVal = v;
    },
    closest: () => null,
    dispatchEvent: () => true,
  };
  const titleEl = {
    innerText: '*是否印花',
    classList: { contains: (c) => c === 'is-required-star' },
  };
  const comp = {
    parentElement: null,
    scrollIntoViewCalls: 0,
    getBoundingClientRect: () => ({ left: mounted ? 20 : -120, top: 20 }),
    scrollIntoView() {
      this.scrollIntoViewCalls += 1;
      mounted = true;
    },
    querySelector(sel) {
      if (!mounted) return null;
      if (sel.includes('.shop-dynamic-component-title')) return titleEl;
      if (sel === '.jd-input-group__append') return null;
      if (sel.includes('input')) return input;
      return null;
    },
    querySelectorAll(sel) {
      if (!mounted) return [];
      if (sel.includes('input')) return [input];
      return [];
    },
  };
  let drawerOpen = false;
  const okBtn = { innerText: '确定', isConnected: true, click: () => (drawerOpen = false), dispatchEvent: () => true };
  const drawer = {
    scrollLeft: 200,
    isConnected: true,
    querySelectorAll(sel) {
      if (sel === '.shop-dynamic-component') return [comp];
      if (sel === 'button') return [okBtn];
      return [];
    },
  };
  const trigger = {
    scrollIntoView: () => {},
    closest: () => null,
    click: () => (drawerOpen = true),
    dispatchEvent: () => true,
  };
  const util = {
    sleep: () => new Promise((r) => setTimeout(r, 1)),
    qsa: (sel, root) => {
      if (root && typeof root.querySelectorAll === 'function') return root.querySelectorAll(sel);
      if (sel === '.jd-drawer') return drawerOpen ? [drawer] : [];
      if (sel === 'button') return [okBtn];
      return [];
    },
    visible: (el) => !!el && (el === drawer ? drawerOpen : true),
    textOf: (el) => (el ? String(el.innerText || '').trim() : ''),
    norm: (s) => String(s || '').toLowerCase(),
    waitFor: async (fn, { timeout = 100, interval = 5 } = {}) => {
      const end = Date.now() + Math.min(timeout, 100);
      while (Date.now() < end) {
        const v = fn();
        if (v) return v;
        await new Promise((r) => setTimeout(r, Math.min(interval, 5)));
      }
      return fn();
    },
    setNativeValue: (el, v) => (el.value = v),
    click: (el) => el.click(),
    buttonByText: (label, root) => (root === drawer && label === '确定' ? okBtn : null),
  };
  const backend = {
    __core: true,
    __media: true,
    __vc: true,
    util,
    mediaUtil: { commitInput: (el, v) => (el.value = v) },
    vcUtil: { vcSkuRows: () => [{}], cellOf: () => trigger },
    getFApi: () => null,
  };
  const window = { __JDMOVE__: { backend } };
  vm.runInNewContext(DRAWER_SRC, { window, document: { querySelectorAll: () => [] }, MouseEvent: class MouseEvent {}, KeyboardEvent: class KeyboardEvent {}, Event: class Event {}, setTimeout });

  const res = await backend.vcFillSkuAttrs({ values: { 是否印花: '无印花' }, units: {} });
  assert.equal(drawer.scrollLeft, 0, '打开抽屉后重置横向滚动');
  assert.ok(comp.scrollIntoViewCalls >= 1, '懒卸载组件被滚入视口触发挂载');
  assert.equal(res.confirmed, true);
  assert.deepEqual(JSON.parse(JSON.stringify(res.filled)), ['是否印花']);
  assert.equal(filledVal, '无印花');
});
