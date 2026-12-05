// 发布前检查：模板匹配、选模板、字段/属性/图片的检查结果，以及和打开发布页前的检查（vcPreflight）一致
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildPropPlan } from '../src/shared/attr-mapping.js';
import {
  applyReviewValue,
  applyTemplateChoice,
  autoTemplate,
  buildReview as reviewItem,
  currentChoice,
  issueLabels,
  issueText,
  NO_CATEGORY,
  rebaseEdits,
  reviewOwnValue,
  reviewTemplate,
  reviewValueError,
  templateChoices,
} from '../src/shared/vc-review.js';
import { pickOption, plannedKey, reviewPropAttrs, reviewSkuAttrs } from '../src/shared/vc-review-attrs.js';
import { findCatalogTemplate, vcTemplateCategory, vcTemplateAttrs, vcTemplateLeaves, vcTemplateSkuAttrs } from '../src/shared/vc-templates.js';
import { vcPreflight } from '../src/shared/vc-plan.js';
import { normalizeProduct } from '../src/shared/product-normalize.js';
import { mergeSettings } from '../src/shared/settings.js';

const read = (f) => JSON.parse(fs.readFileSync(new URL(`../templates/vc/${f}`, import.meta.url), 'utf8'));
const index = read('index.json');
const catalog = { entries: index.templates, byId: new Map(index.templates.map((e) => [e.categoryId, read(e.file)])) };
const settings = mergeSettings({});
const IMG = 'https://img14.360buyimg.com/a.jpg';
const localImages = { transparentUrl: 'blob:local-transparent', transparentName: '06.png' };
const buildReview = (input) => reviewItem({ localImages, ...input });

/** 维达常规抽纸：源商品类目是四级类目 31403，参数里有层数、印花、包装形式，规格里有抽数和包数 */
const tissue = (vc = {}, params = []) => ({
  skuId: '100012345678',
  title: '维达 抽纸 3层100抽*36包',
  brand: { id: 17519, name: '维达（Vinda）' },
  params: [{ name: '层数', value: '3层' }, { name: '是否印花', value: '无印花' }, { name: '包装形式', value: '箱装' }, ...params],
  mainImages: [IMG],
  detailImages: [IMG],
  variants: [{ skuId: '100012345678', values: { 规格: '3层100抽*36包' } }],
  vc: { cateIds: ['15901', '15902', '15908', '31403'], brandId: 17519, model: 'V1', weightKg: 5, lengthMm: 500, widthMm: 300, heightMm: 200, ...vc },
});
const PRICES = { vc: { marketPrice: 99, jdPrice: 89, costPrice: 50 } };
const field = (review, key) => review.fields.find((f) => f.key === key);
const sku = (review, title) => review.skuAttrs.find((a) => a.title === title);

test('reviewTemplate：按源商品类目（三级、四级都行）自动找模板；没有类目ID或类目没录制模板时为 null', () => {
  const auto = reviewTemplate({ product: tissue(), settings, catalog });
  assert.equal(auto.template.categoryName, '抽纸');
  assert.equal(auto.from, 'source');
  assert.equal(currentChoice(auto), '', '自动匹配的不算手动选择');
  const none = reviewTemplate({ product: tissue({ cateIds: [] }), settings, catalog });
  assert.equal(none.template, null);
  assert.equal(none.category, null);
  const other = reviewTemplate({ product: tissue({ cateIds: ['1320', '1583', '1590'] }), settings, catalog });
  assert.equal(other.template, null);
  assert.equal(other.category.categoryId, '1590');
});

test('选模板：存成编辑里的类目ID路径，不是末级的三级类目带上选的四级类目；选“自动”清掉手动类目', () => {
  const choices = templateChoices(catalog).flatMap((g) => g.options);
  assert.equal(choices.length, 670, '216 个末级三级类目和 454 个四级类目');
  assert.ok(choices.some((o) => o.value === '15908:44478' && o.label === '抽纸 > 悬挂式抽纸'));
  assert.ok(choices.some((o) => o.value === '16785:16785' && o.label === '足膜'));
  const before = { title: 'x' };
  const picked = applyTemplateChoice(before, catalog, '15908:44478');
  assert.deepEqual(picked.cateList, ['15901', '15902', '15908', '44478']);
  assert.equal(picked.cateName, '家庭清洁/纸品 > 清洁纸品 > 抽纸 > 悬挂式抽纸');
  assert.deepEqual(before, { title: 'x' }, '不改原对象');
  const product = tissue({ cateIds: [] });
  const match = reviewTemplate({ product, edits: picked, settings, catalog });
  assert.equal(match.from, 'manual');
  assert.equal(currentChoice(match), '15908:44478');
  assert.deepEqual(applyTemplateChoice(picked, catalog, ''), { title: 'x' });
  assert.equal(applyTemplateChoice(picked, catalog, '99999:1'), picked, '不认识的模板不改');
  assert.equal(autoTemplate({ product, edits: picked, settings, catalog }).template, null, '不选模板时这个商品没有模板');
  const wipes = applyTemplateChoice({}, catalog, '15911:15911');
  assert.deepEqual(wipes.cateList, ['15901', '15902', '15911']);
});

test('手动指定的类目不在模板里时，下拉框显示“手动指定”（currentChoice 为 null）', () => {
  const edits = { cateList: ['1320', '1583', '1590'], cateName: '食品 > 饼干' };
  const match = reviewTemplate({ product: tissue(), edits, settings, catalog });
  assert.equal(match.template, null);
  assert.equal(currentChoice(match), null);
});

test('模板目录：按类目ID路径找模板；末级类目列表和选模板后的类目', () => {
  assert.equal(findCatalogTemplate(catalog, ['15901', '15902', '15909', '40884']).categoryName, '卷纸');
  assert.equal(findCatalogTemplate(null, '15909'), null);
  assert.deepEqual(vcTemplateLeaves(read('15911.json')), [{ id: '15911', name: '湿巾' }]);
  assert.equal(vcTemplateLeaves(read('15909.json')).length, 3);
  assert.equal(vcTemplateCategory(read('15909.json')).cateList.at(-1), '40883', '默认用录制模板的四级类目');
  assert.equal(vcTemplateSkuAttrs(read('15908.json')).find((a) => a.title === '纸张尺寸').kind, 'numbers');
});

test('applyReviewValue：返回新对象；ERP 分开存；属性写进属性覆盖，清空时删掉；数字字段只存正数', () => {
  const edits = { vc: { erpCode: 'a.b', marketPrice: 9 }, attrOverrides: { 香型: '有香型' } };
  const next = applyReviewValue(edits, 'saler', 'c.d');
  assert.deepEqual(next.vc, { marketPrice: 9, buyerErp: 'a.b', salerErp: 'c.d' });
  assert.deepEqual(edits.vc, { erpCode: 'a.b', marketPrice: 9 }, '不改原对象');
  assert.deepEqual(applyReviewValue(edits, 'attr:香型', ' ').attrOverrides, undefined);
  assert.deepEqual(applyReviewValue(edits, 'attr:层数', '3层').attrOverrides, { 香型: '有香型', 层数: '3层' });
  assert.deepEqual(applyReviewValue({}, 'lengthMm', '320').vc, { lengthMm: 320 });
  assert.deepEqual(applyReviewValue({ vc: { lengthMm: 1 } }, 'lengthMm', ''), {});
  assert.equal(applyReviewValue({}, 'upc', '6901234567892').upc, '6901234567892');
  assert.equal(applyReviewValue({}, 'upc', '123').upc, undefined, '无效条形码不存');
  assert.equal(applyReviewValue({}, 'title', '  新标题 ').title, '新标题');
  assert.equal(applyReviewValue(edits, 'nope', '1'), edits);
  assert.equal(reviewOwnValue(next, 'buyer'), 'a.b');
  assert.equal(reviewOwnValue(next, 'attr:香型'), '有香型');
});

test('reviewValueError：价格小数位、按模板的长宽高范围、品牌ID、ERP、条形码、标题长度', () => {
  const wipes = read('15911.json');
  assert.equal(reviewValueError('jdPrice', '89.999'), '最多 2 位小数');
  assert.equal(reviewValueError('costPrice', '50.1234'), '');
  assert.equal(reviewValueError('jdPrice', 'abc'), '京东价(元)要填正数');
  assert.match(reviewValueError('lengthMm', '3000', wipes), /1~2900 mm/);
  assert.equal(reviewValueError('lengthMm', '3000'), '', '没有模板时按默认上限 4000');
  assert.equal(reviewValueError('lengthMm', '320.4', wipes), '', '长宽高四舍五入成整数');
  assert.equal(reviewValueError('weightKg', '4.3333', wipes), '最多 3 位小数');
  assert.equal(reviewValueError('weightKg', '4.3333', wipes, { typed: false }), '', '采集到的值发布时会四舍五入');
  assert.equal(reviewValueError('brandId', '17519'), '');
  assert.equal(reviewValueError('brandId', '维达'), '品牌ID是数字');
  assert.match(reviewValueError('buyer', '张三'), /不能填姓名/);
  assert.match(reviewValueError('upc', '6901234567890'), /条形码/);
  assert.match(reviewValueError('title', '超'.repeat(31)), /超过 60/);
  assert.equal(reviewValueError('title', '超'.repeat(50), read('34485.json')), '', '使用磨砂膏模板的 100 字符上限');
  assert.equal(reviewValueError('model', 'x'.repeat(101), wipes), '最多 100 个字');
  assert.equal(reviewValueError('lengthMm', ''), '');
});

test('规格导致 SKU 商品名称超长时，在发布前检查里显示原因并拦下', () => {
  const product = tissue();
  const spec = `${'尺寸'.repeat(14)}100ml×6盒`;
  product.variants[0].values.规格 = spec;
  const review = buildReview({ product, edits: PRICES, settings, localImages });
  assert.match(review.issues.find((i) => i.name === 'SKU 商品名称')?.note ?? '', /超过 60 个字符（实际 \d+，超出 \d+）/);
  assert.match(review.blockers.join('\n'), /SKU 商品名称超过 60/);
  assert.equal(review.ready, false);
});

test('buildReview：齐全的商品打开发布页前的检查也通过；缺采购价和必填 SKU属性时列出来', () => {
  const product = tissue();
  const { template } = reviewTemplate({ product, settings, catalog });
  const missing = buildReview({ product, edits: { vc: { marketPrice: 99, jdPrice: 89 } }, settings, template });
  assert.equal(missing.ready, false);
  assert.deepEqual(missing.problems, ['采购价(元)', '纸张尺寸']);
  assert.equal(field(missing, 'costPrice').state, 'missing');
  assert.equal(sku(missing, '纸张尺寸').state, 'missing');
  assert.equal(sku(missing, '层数').value, '3层');
  assert.equal(sku(missing, '包数').value, '36包', '只带单位的输入框用规格里的数量');
  assert.equal(sku(missing, '包数').from, '规格');
  const edits = applyReviewValue(PRICES, 'attr:纸张尺寸', '195*133mm');
  const ready = buildReview({ product, edits, settings, template });
  assert.equal(ready.ready, true);
  assert.equal(sku(ready, '纸张尺寸').value, '195 × 133');
  assert.equal(sku(ready, '纸张尺寸').from, '手动填写');
  assert.deepEqual(vcPreflight({ product, edits, settings, template, localImages }).blockers, []);
  assert.equal(field(ready, 'title').from, '按源标题生成');
  assert.equal(field(ready, 'title').value, '抽纸 3层100抽*36包');
});

test('buildReview：缺本地 PNG 透图时明示目录，补图后恢复齐全', () => {
  const product = tissue();
  const images = { dir: '维达（Vinda）/100012345678/主图', mainImageUrls: ['blob:local-main'] };
  const review = buildReview({ product, edits: PRICES, settings, localImages: images });
  assert.equal(review.ready, false);
  assert.deepEqual(review.problems, ['PNG 透图']);
  assert.match(issueText(review.issues), /100012345678\/主图.*透明底 PNG.*06\.png/);
  const fixed = buildReview({ product, edits: PRICES, settings, localImages: { ...images, ...localImages } });
  assert.equal(fixed.ready, true);
  assert.equal(fixed.images.transparentName, '06.png');
});

test('buildReview：源商品的长宽高超出本类目范围时标红并要求填写；占位值按默认值填写并提醒核对', () => {
  const wipes = read('15911.json');
  const big = buildReview({ product: tissue({ cateIds: ['15901', '15902', '15911'], lengthMm: 3500 }), edits: PRICES, settings, template: wipes });
  const length = field(big, 'lengthMm');
  assert.equal(length.state, 'error');
  assert.match(length.note, /采集的值“3500”超出本类目允许的范围（1~2900 mm）/);
  assert.equal(length.limits, '范围 1~2900 mm');
  assert.ok(big.problems.includes('包装长(mm)'));
  const fake = buildReview({ product: tissue({ lengthMm: 1, widthMm: 1, heightMm: 1, weightKg: 0.01 }), edits: PRICES, settings, template: null });
  assert.equal(field(fake, 'lengthMm').state, 'default');
  assert.equal(field(fake, 'lengthMm').value, '100');
  assert.match(field(fake, 'weightKg').note, /占位值/);
  assert.ok(fake.checks >= 4);
});

test('buildReview：京东价高于市场价标红，采购价不低于京东价提醒；货号当型号、没有条形码提醒核对', () => {
  const r = buildReview({ product: tissue({ model: '', itemNum: 'H-1' }), edits: { vc: { marketPrice: 50, jdPrice: 60, costPrice: 70 } }, settings, template: null });
  assert.equal(field(r, 'jdPrice').state, 'error');
  assert.equal(field(r, 'jdPrice').note, '京东价不能高于市场价');
  assert.equal(field(r, 'costPrice').state, 'warn');
  assert.equal(field(r, 'model').state, 'warn');
  assert.equal(field(r, 'model').from, '采集（货号）');
  assert.equal(field(r, 'upc').state, 'warn');
  assert.equal(field(r, 'buyer').state, 'ok', 'ERP 不填沿用页面默认');
  assert.ok(!r.ready);
});

test('buildReview：没有类目时缺项里有“上架模板（类目）”，没有模板时不检查属性；没有图片时列出', () => {
  const product = { ...tissue({ cateIds: [] }), mainImages: [], detailImages: [] };
  const r = buildReview({ product, edits: PRICES, settings, template: null });
  assert.ok(r.problems.includes(NO_CATEGORY));
  assert.deepEqual(r.props, []);
  assert.deepEqual(r.skuAttrs, []);
  assert.deepEqual(r.images.problems, ['主图', '详情图']);
  assert.ok(r.blockers.some((b) => b.includes('类目ID')));
});

test('buildReview：商品属性用发布流程的匹配结果，选项对不上的标出来；设置关闭 SKU属性填写时不算缺项', () => {
  const wipes = read('15911.json');
  const product = tissue({ cateIds: ['15901', '15902', '15911'] }, [{ name: '是否消字号商品', value: '否' }]);
  const r = buildReview({ product, edits: PRICES, settings, template: wipes });
  const xiao = r.props.find((a) => a.title === '是否消字号商品');
  assert.equal(xiao.state, 'error');
  assert.match(xiao.note, /“否”不在可选项里/);
  assert.ok(r.problems.includes('是否消字号商品'));
  const fixed = buildReview({ product, edits: applyReviewValue(PRICES, 'attr:是否消字号商品', '非消字号'), settings, template: wipes });
  assert.equal(fixed.props.find((a) => a.title === '是否消字号商品').from, '手动填写');
  const off = buildReview({ product, edits: PRICES, settings: mergeSettings({ publish: { fillSkuAttrs: false } }), template: wipes });
  assert.equal(off.skuAttrsOn, false);
  assert.ok(!off.problems.includes('香型'));
  assert.ok(r.problems.includes('香型'), 'SKU属性必填：香型');
});

test('SKU属性和发布页抽屉的取值规则一致：完全相同优先、互相包含；下拉要对上选项；长×宽要两个数', () => {
  assert.equal(plannedKey('单包片数', { 片数: '80片' }), '片数');
  assert.equal(plannedKey('香型', { 香型: '无香', 香: 'x' }), '香型');
  assert.equal(plannedKey('层数', { 包数: '3' }), null);
  assert.equal(pickOption(['有香型', '无香型'], '无香'), '无香型');
  assert.equal(pickOption(['消字号', '非消字号'], '是'), null);
  const attrs = vcTemplateSkuAttrs(read('15908.json'));
  const sources = { overrides: { 纸张尺寸: '195mm' }, params: { 香型: '桂花香' }, defaults: {} };
  const rows = reviewSkuAttrs(attrs, { sources, units: { 抽: '100' } });
  const size = rows.find((a) => a.title === '纸张尺寸');
  assert.equal(size.state, 'error');
  assert.match(size.note, /要有 2 个数字/);
  assert.equal(rows.find((a) => a.title === '香型').state, 'warn', '选填的对不上选项只提醒（发布时跳过）');
  const own = reviewSkuAttrs(attrs, { sources: { ...sources, overrides: { 香型: '桂花香' } }, units: {} });
  assert.equal(own.find((a) => a.title === '香型').state, 'error', '自己填的对不上选项算错');
  assert.equal(rows.find((a) => a.title === '单包抽数' && a.required).value, '100抽');
  assert.equal(rows.find((a) => a.title === '包数').state, 'missing');
});

test('洗发水检查表保留全部功效，有精确 700g 时不把选填毫升区间列为缺项', () => {
  const attrs = vcTemplateSkuAttrs(read('16756.json'));
  const rows = reviewSkuAttrs(attrs, { sources: {
    params: { 功效: '丰盈蓬松 柔顺 芳香' },
    overrides: { 总净含量: '700g' },
    defaults: {},
  } });
  assert.equal(rows.find((a) => a.title === '功效').value, '丰盈蓬松、柔顺、芳香');
  assert.deepEqual(rows.filter((a) => a.title === '总净含量').map(({ value, state }) => [value, state]), [['700g', 'ok'], ['', 'empty']]);
});

test('rebaseEdits：保存时只覆盖弹窗里改过的项，弹窗打开期间在别处的修改保留；ERP 三个键当成一项', () => {
  const base = { title: 'A', vc: { marketPrice: 9, erpCode: 'a.b' }, attrOverrides: { 香型: '有香型' } };
  const draft = { title: 'A', vc: { marketPrice: 9, jdPrice: 8, buyerErp: 'a.b', salerErp: 'c.d' }, attrOverrides: { 香型: '有香型', 层数: '3层' }, cateList: ['1', '2'], cateName: 'x' };
  const current = { title: 'B', upc: '6901234567892', vc: { marketPrice: 10, erpCode: 'a.b', model: 'M2' }, attrOverrides: { 香型: '无香型' } };
  const merged = rebaseEdits(base, draft, current);
  assert.deepEqual(merged, {
    title: 'B',
    upc: '6901234567892',
    cateList: ['1', '2'],
    cateName: 'x',
    vc: { marketPrice: 10, model: 'M2', jdPrice: 8, buyerErp: 'a.b', salerErp: 'c.d' },
    attrOverrides: { 香型: '无香型', 层数: '3层' },
  });
  assert.deepEqual(current.vc, { marketPrice: 10, erpCode: 'a.b', model: 'M2' }, '不改原对象');
  assert.deepEqual(rebaseEdits(base, base, current), current, '弹窗没改的全部保留存储里的');
  const cleared = rebaseEdits({ cateList: ['1'], cateName: 'x', vc: { lengthMm: 5 } }, {}, { cateList: ['1'], cateName: 'x', vc: { lengthMm: 5 } });
  assert.deepEqual(cleared, {}, '弹窗里清掉的项保存后也清掉');
});

test('reviewPropAttrs：湿厕纸纸张尺寸显示成“200mm × 140mm”；数字不够时标出来', () => {
  const attrs = vcTemplateAttrs(read('15913.json')).filter((a) => a.title === '纸张尺寸');
  const okPlan = buildPropPlan(attrs, { params: [{ name: '纸张尺寸', value: '200*140mm' }] });
  const [ok] = reviewPropAttrs(attrs, okPlan.report);
  assert.equal(ok.state, 'ok');
  assert.equal(ok.value, '200mm × 140mm');
  const badPlan = buildPropPlan(attrs, { params: [{ name: '纸张尺寸', value: '200mm' }] });
  const [bad] = reviewPropAttrs(attrs, badPlan.report);
  assert.equal(bad.state, 'error');
  assert.match(bad.note, /长×宽/);
  const [none] = reviewPropAttrs(attrs, buildPropPlan(attrs, { params: [] }).report);
  assert.equal(none.state, 'missing');
});

test('buildReview：填了但不对的项（京东价高于市场价）在 issues 里带原因，issueText 分开写“缺”和“不对”', () => {
  const r = buildReview({ product: tissue(), edits: { vc: { marketPrice: 50, jdPrice: 60 } }, settings, template: null });
  assert.ok(r.problems.includes('京东价(元)'), 'problems 仍是名字');
  assert.deepEqual(r.issues.find((i) => i.name === '京东价(元)'), { name: '京东价(元)', note: '京东价不能高于市场价' });
  assert.deepEqual(r.issues.find((i) => i.name === '采购价(元)'), { name: '采购价(元)', note: '' });
  const text = issueText(r.issues);
  assert.match(text, /^缺 [^；]*采购价\(元\)/);
  assert.match(text, /京东价\(元\)：京东价不能高于市场价/);
  assert.doesNotMatch(text, /缺 [^；]*京东价/);
  assert.deepEqual(issueLabels([{ name: 'A', note: '' }, { name: 'B', note: '太大' }]), ['A', 'B（太大）']);
  assert.equal(issueText([]), '');
});

test('纸品/湿巾：单段 MultiInputUnit、近义单位（张→片、片→抽、提→包）与数量区间下拉都能自动补齐', () => {
  const byTitle = (list, title, kind) => list.find((a) => a.title === title && (!kind || a.kind === kind));

  // 1. 婴童乳霜纸（单品无规格，参数只有单包净重与包装形式）：从标题补包数、单包抽数、层数（4层及以上）、抽数（≤50抽）
  const babyTpl = read('31401.json');
  const babyProd = {
    skuId: '100262527191',
    title: '维达（Vinda）抽纸 兔兔柔保湿纸4层30抽*30包M码 线条小狗 婴儿乳霜纸云柔巾',
    brand: { id: 17519, name: '维达（Vinda）' },
    params: [{ name: '单包净重', value: '55g' }, { name: '包装形式', value: '提装' }],
    variants: [],
    mainImages: [IMG],
    detailImages: [IMG],
    upc: '6901236337233',
    vc: { cateIds: ['1319', '1527', '31401'], brandId: 17519, model: 'V2341', lengthMm: 154, widthMm: 150, heightMm: 96, weightKg: 1.74 },
  };
  const babyRev = buildReview({ product: babyProd, edits: PRICES, settings, template: babyTpl });
  assert.equal(byTitle(babyRev.skuAttrs, '包数').value, '30包');
  assert.equal(byTitle(babyRev.skuAttrs, '单包抽数').value, '30抽');
  assert.equal(byTitle(babyRev.skuAttrs, '层数').value, '4层及以上');
  assert.equal(byTitle(babyRev.skuAttrs, '抽数').value, '≤50抽');
  assert.deepEqual(babyRev.problems, ['纸张尺寸'], '仅剩京东原页面确实缺失的纸张尺寸');
  assert.equal(babyRev.checks, 0, '选填适用场景不因内置默认值“通用”不在选项里而误报橙色');

  // 2. 湿巾：单包片数（必填数字+单位 & 可选区间）和包数从规格补齐，且冰感毛巾 3条装走 条→片
  const wipesTpl = read('15911.json');
  const wipesProd = {
    skuId: '100251219037',
    title: '维达（Vinda）杀菌湿巾 80片*8包加厚升级大包湿巾湿纸巾杀菌率99.9% 新旧随机',
    brand: { id: 17519, name: '维达（Vinda）' },
    params: [
      { name: '是否消字号商品', value: '消字号' },
      { name: '原料成分', value: '水刺无纺布' },
      { name: '香型', value: '无香型' },
      { name: '功能', value: '消毒杀菌' },
      { name: '包装形式', value: '袋装' },
      { name: '纸张尺寸', value: '长200mm 宽180mm' },
      { name: '克重g/㎡', value: '60g/㎡' },
    ],
    variants: [{ skuId: '100251219037', values: { 商品规格: '80片*8包 【温和杀菌】家庭囤货' } }],
    mainImages: [IMG],
    detailImages: [IMG],
    upc: '6901236300732',
    vc: { cateIds: ['15901', '15902', '15911'], brandId: 17519, model: 'VW1007', lengthMm: 240, widthMm: 110, heightMm: 65, weightKg: 5.12 },
  };
  const wipesRev = buildReview({ product: wipesProd, edits: PRICES, settings, template: wipesTpl });
  assert.equal(byTitle(wipesRev.skuAttrs, '单包片数', 'numbers').value, '80片');
  assert.equal(byTitle(wipesRev.skuAttrs, '单包片数', 'select').value, '41-80片');
  assert.equal(byTitle(wipesRev.skuAttrs, '包数', 'numbers').value, '8包');
  assert.equal(wipesRev.ready, true);
  assert.equal(wipesRev.checks, 0);

  const towelProd = {
    ...wipesProd,
    skuId: '100350863850',
    title: '维达（Vinda）冰感毛巾3条装超大超厚降温清凉湿巾',
    variants: [],
  };
  const towelRev = buildReview({ product: towelProd, edits: PRICES, settings, template: wipesTpl });
  assert.equal(byTitle(towelRev.skuAttrs, '单包片数', 'numbers').value, '3片');
  assert.equal(byTitle(towelRev.skuAttrs, '单包片数', 'select').value, '10片及以下');
  assert.equal(byTitle(towelRev.skuAttrs, '包数', 'numbers').value, '');

  // 3. 厨房纸巾：厨房湿巾（80片→80抽）、厨房抽纸（80抽）、厨房卷纸（75节）都能补齐单包抽数/节数
  const kitchenTpl = read('15912.json');
  const kitchenBase = {
    skuId: '100322511832',
    title: '维达（Vinda）厨房湿巾 80片*3包 半臂长 超大加厚厨房湿巾',
    brand: { id: 17519, name: '维达（Vinda）' },
    params: [
      { name: '类型', value: '抽取式' },
      { name: '类别', value: '湿巾' },
      { name: '功能', value: '去污' },
      { name: '原料成分', value: '水刺无纺布' },
      { name: '层数', value: '1层' },
      { name: '纸张尺寸', value: '长240mm 宽200mm' },
      { name: '产品数量', value: '3包' },
    ],
    variants: [{ skuId: '100322511832', values: { 规格: '1层 80片*3包 【超值囤货款】' } }],
    mainImages: [IMG],
    detailImages: [IMG],
    upc: '6901236312391',
    vc: { cateIds: ['15901', '15902', '15912'], brandId: 17519, model: 'VW4018', lengthMm: 250, widthMm: 105, heightMm: 85, weightKg: 3.3 },
  };
  const kitchenWipeRev = buildReview({ product: kitchenBase, edits: PRICES, settings, template: kitchenTpl });
  assert.equal(byTitle(kitchenWipeRev.skuAttrs, '单包抽数/节数').value, '80抽');
  assert.equal(byTitle(kitchenWipeRev.skuAttrs, '产品数量').value, '3包');
  assert.equal(kitchenWipeRev.ready, true);

  const kitchenRollRev = buildReview({
    product: { ...kitchenBase, title: '维达 可水洗卷纸75节*8卷', variants: [{ skuId: '100322511832', values: { 规格: '2层 75节*8卷' } }] },
    edits: PRICES,
    settings,
    template: kitchenTpl,
  });
  assert.equal(byTitle(kitchenRollRev.skuAttrs, '单包抽数/节数').value, '75节');
  assert.equal(kitchenRollRev.ready, true);

  // 4. 手帕纸：7张*12包 走 张→片 补单包片数
  const hankyTpl = read('15910.json');
  const hankyProd = {
    skuId: '100134570442',
    title: '维达（Vinda）超韧手帕纸4层7张*12包 无香 线条小狗印花款 加厚小包',
    brand: { id: 17519, name: '维达（Vinda）' },
    params: [
      { name: '层数', value: '4层' },
      { name: '是否压花', value: '压花' },
      { name: '是否印花', value: '印花' },
      { name: '香型', value: '无香型' },
      { name: '纸张尺寸', value: '长210mm 宽210mm' },
    ],
    variants: [{ skuId: '100134570442', values: { 规格: '4层 7张*12包' } }],
    mainImages: [IMG],
    detailImages: [IMG],
    upc: '6901236333648',
    vc: { cateIds: ['15901', '15902', '15910'], brandId: 17519, model: 'V0148', lengthMm: 160, widthMm: 50, heightMm: 147, weightKg: 0.234 },
  };
  const hankyRev = buildReview({ product: hankyProd, edits: PRICES, settings, template: hankyTpl });
  assert.equal(byTitle(hankyRev.skuAttrs, '单包片数').value, '7片');
  assert.equal(byTitle(hankyRev.skuAttrs, '包数').value, '12包');
  assert.equal(hankyRev.ready, true);

  // 5. 抽纸：挂抽 280抽*8提 走 提→包；70抽/120抽/30抽 正确落入单包抽数区间，不误报橙色也不误匹配
  const tissueTpl = read('15908.json');
  const hangingProd = {
    ...tissue(),
    upc: '6901236326565',
    title: '维达（Vinda）抽纸 超韧Plus挂抽3层280抽*8提M码 悬挂式纸巾整箱',
    params: [
      { name: '适用场景', value: '通用' },
      { name: '是否印花', value: '无印花' },
      { name: '纸张尺寸', value: '长175mm 宽153mm' },
      { name: '层数', value: '3层' },
      { name: '包装形式', value: '提装' },
      { name: '单包抽数', value: '280抽' },
    ],
    variants: [{ skuId: '100116899831', values: { 规格: '【小狗囤货装】3层280抽*8提' } }],
  };
  const hangingRev = buildReview({ product: hangingProd, edits: PRICES, settings, template: tissueTpl });
  assert.equal(byTitle(hangingRev.skuAttrs, '包数').value, '8包');
  assert.equal(byTitle(hangingRev.skuAttrs, '单包抽数', 'select').value, '201抽及以上');
  assert.equal(hangingRev.ready, true);
  assert.equal(hangingRev.checks, 0);

  const tissue70 = buildReview({
    product: { ...hangingProd, params: [...hangingProd.params.filter((p) => p.name !== '单包抽数'), { name: '单包抽数', value: '70抽' }] },
    edits: PRICES,
    settings,
    template: tissueTpl,
  });
  assert.equal(byTitle(tissue70.skuAttrs, '单包抽数', 'select').value, '100抽及以下');
  assert.equal(tissue70.checks, 0);

  const tissue30 = buildReview({
    product: { ...hangingProd, params: [...hangingProd.params.filter((p) => p.name !== '单包抽数'), { name: '单包抽数', value: '30抽' }] },
    edits: PRICES,
    settings,
    template: tissueTpl,
  });
  assert.equal(byTitle(tissue30.skuAttrs, '单包抽数', 'select').value, '100抽及以下', '30抽不应因包含子串错选 101抽-130抽');
});

test('口腔护理（牙膏 16806 / 牙刷 16809）：单支、家庭多支总重、赠牙刷套装与牙刷均完整通过发布前检查', () => {
  const byTitle = (list, title, kind) => list.find((a) => a.title === title && (!kind || a.kind === kind));
  const toothpasteTpl = read('16806.json');
  const brushTpl = read('16809.json');

  const tpBase = {
    brand: { id: 100000, name: '纳美（Namei）' },
    crumbs: ['个人护理', '口腔护理', '牙膏', '纳美（Namei）'],
    leafCategory: '牙膏',
    mainImages: [IMG],
    detailImages: [IMG],
    upc: '6914973039001',
    vc: { cateIds: ['16750', '16755', '16806'], brandId: 100000, model: 'NM-1', lengthMm: 180, widthMm: 60, heightMm: 40, weightKg: 0.3 },
  };
  for (const [label, extra, wantNet, wantQty] of [
    [
      '100433048582 单支',
      {
        skuId: '100433048582', title: '纳美小苏打牙膏正品120g*1支', packList: '牙膏120g*1',
        params: [
          { name: '功效', value: '清新口气 亮白 去牙渍' }, { name: '是否含氟', value: '含氟' },
          { name: '香型', value: '茶香型' }, { name: '保质期', value: '1095天' },
          { name: '是否特殊化妆品', value: '非特殊化妆品' }, { name: '批准文号/备案编号', value: '浙国牙膏备字2023000262' },
          { name: '总净含量', value: '120g' }, { name: '包装数量', value: '1支' },
        ],
        variants: [{ skuId: '100433048582', values: { 香型规格: '【99%高纯小苏打】美白清新120g' } }],
      },
      '120g', '1支',
    ],
    [
      '100198929194 家庭6支880g',
      {
        skuId: '100198929194', title: '纳美小苏打牙膏家庭6支装880g', packList: '牙膏*6',
        params: [
          { name: '功效', value: '亮白 牙龈护理 去牙渍' }, { name: '是否含氟', value: '含氟' },
          { name: '香型', value: '果香型' }, { name: '保质期', value: '3年' },
          { name: '是否特殊化妆品', value: '非特殊化妆品' },
          { name: '批准文号/备案编号', value: '浙国牙膏网备字2023000289 浙国牙膏网备字2023000190' },
          { name: '总净含量', value: '880g' }, { name: '包装数量', value: '6支' },
        ],
        variants: [{ skuId: '100198929194', values: { 香型规格: '【囤货全家福】小苏打6支共880g' } }],
      },
      '880g', '6支',
    ],
    [
      '100004918208 海盐套装480g赠牙刷',
      {
        skuId: '100004918208', title: '纳美小苏打牙膏赠牙刷海盐套装480g', packList: '牙膏160gx3、牙刷x3',
        params: [
          { name: '功效', value: '清新口气 牙龈护理' }, { name: '是否含氟', value: '含氟' },
          { name: '香型', value: '留兰薄荷味' }, { name: '保质期', value: '3年' },
          { name: '是否特殊化妆品', value: '非特殊化妆品' }, { name: '批准文号/备案编号', value: '浙国牙膏网备字2023000289' },
          { name: '总净含量', value: '480g' }, { name: '包装数量', value: '3支' },
        ],
        variants: [{ skuId: '100004918208', values: { 香型规格: '【爆款套装】海盐160g*3支赠牙刷' } }],
      },
      '480g', '3支',
    ],
  ]) {
    const rev = buildReview({ product: { ...tpBase, ...extra }, edits: PRICES, settings, template: toothpasteTpl });
    assert.equal(rev.ready, true, `${label}: ${JSON.stringify(rev.issues)}`);
    const net = byTitle(rev.skuAttrs, '总净含量', 'numbers');
    assert.equal(net.value, wantNet, label);
    assert.equal(net.required, false);
    assert.equal(byTitle(rev.skuAttrs, '总净含量', 'select'), undefined);
    assert.equal(byTitle(rev.skuAttrs, '包装数量').value, wantQty, label);
  }

  const brushRev = buildReview({
    product: {
      ...tpBase,
      skuId: '100437340716',
      title: '纳美去渍牙刷高端中软毛偏硬成人宽头牙刷',
      crumbs: ['个人护理', '口腔护理', '牙刷', '纳美（Namei）'],
      leafCategory: '牙刷',
      packList: '牙刷*4支',
      params: [
        { name: '刷毛分类', value: '硬毛 软毛' },
        { name: '刷头分类', value: '宽刷头' },
        { name: '总支数', value: '4支' },
        { name: '类别', value: '常规牙刷' },
      ],
      variants: [{ skuId: '100437340716', values: { 规格: '【男士去渍】 4支 偏硬' } }],
      vc: { cateIds: ['16750', '16755', '16809'], brandId: 100000, model: 'D1941*4', lengthMm: 220, widthMm: 80, heightMm: 30, weightKg: 0.1 },
    },
    edits: PRICES,
    settings,
    template: brushTpl,
  });
  assert.equal(brushRev.ready, true);
  assert.equal(byTitle(brushRev.props, '类别').value, '常规牙刷');
  assert.equal(byTitle(brushRev.skuAttrs, '刷头分类').value, '宽刷头');
  assert.equal(byTitle(brushRev.skuAttrs, '刷毛分类').value, '硬毛、软毛');
  assert.equal(byTitle(brushRev.skuAttrs, '总支数').value, '4支');
});

test('衣物清洁（奥妙 4486432/100013394723/100010303399/100005094434）：含斜杠多选、空格多选、白漂颜色与洗衣凝珠参数完整匹配', () => {
  const byTitle = (list, title, kind) => list.find((a) => a.title === title && (!kind || a.kind === kind));
  const base = {
    brand: { id: 3709, name: '奥妙（OMO）' },
    mainImages: [IMG],
    detailImages: [IMG],
    upc: '6902088714296',
  };

  // 4486432 洗衣粉（15925）：多选含斜杠“护色/增艳 去污/去渍”与空格多选“汗渍 油渍”
  const powder = {
    ...base,
    skuId: '4486432',
    title: '奥妙 深层洁净 洗衣粉5.6斤 源自天然酵素京东自营',
    leafCategory: '洗衣粉',
    packList: '奥妙深层洁净洗衣粉2.8KG 含天然酵素×1',
    params: [
      { name: '功效', value: '护色/增艳 去污/去渍' },
      { name: '保质期', value: '3年' },
      { name: '去污范围', value: '汗渍 油渍' },
      { name: '适用衣物', value: '普通衣物' },
      { name: '香型', value: '清香型' },
      { name: '适用场景', value: '家用' },
      { name: '总净含量', value: '2800g' },
    ],
    variants: [{ skuId: '4486432', values: { 香型规格: '【深层洁净】2.8kg' } }],
    vc: { cateIds: ['15901', '15904', '15925'], brandId: 3709, model: '洗衣粉', lengthMm: 427, widthMm: 296, heightMm: 67, weightKg: 2.88 },
  };
  const powderRev = buildReview({ product: powder, edits: PRICES, settings, template: read('15925.json') });
  assert.equal(powderRev.ready, true, JSON.stringify(powderRev.issues));
  assert.equal(byTitle(powderRev.props, '去污范围').value, '汗渍、油渍');
  assert.equal(byTitle(powderRev.skuAttrs, '功效').value, '护色/增艳、去污/去渍');
  assert.equal(byTitle(powderRev.skuAttrs, '总净含量').value, '2800g');

  // 100010303399 白漂液（22280）：适用衣物颜色已下沉到 SKU 并按白漂兜底为白色，单件净含量区间+精确值均填上
  const bleach = {
    ...base,
    skuId: '100010303399',
    title: '奥妙白漂液改善白衣发黄 漂渍液漂白剂 含氯除菌680G',
    leafCategory: '爆炸盐/校服净/漂白/彩漂',
    packList: '奥妙白漂液 680GX1',
    params: [
      { name: '适用材质', value: '棉麻' },
      { name: '香型', value: '无香型' },
      { name: '功效', value: '亮白/去黄' },
      { name: '保质期', value: '2年' },
      { name: '总净含量', value: '680g' },
      { name: '单件净含量', value: '680g' },
      { name: '包装规格', value: '1件' },
    ],
    variants: [{ skuId: '100010303399', values: { 规格: '【白漂液】' } }],
    vc: { cateIds: ['15901', '15904', '22280'], brandId: 3709, model: '漂白液', lengthMm: 253, widthMm: 90, heightMm: 54, weightKg: 0.75 },
  };
  const bleachRev = buildReview({ product: bleach, edits: PRICES, settings, template: read('22280.json') });
  assert.deepEqual(bleachRev.blockers, []);
  assert.equal(byTitle(bleachRev.skuAttrs, '适用衣物颜色').value, '白色');
  assert.equal(byTitle(bleachRev.skuAttrs, '单件净含量', 'select').value, '501g-1kg');
  assert.equal(byTitle(bleachRev.skuAttrs, '单件净含量', 'numbers').value, '680g');

  // 100005094434 洗衣凝珠（21488）：54颗、12g、盒装、全部3项功效、销售单位=盒
  const pods = {
    ...base,
    skuId: '100005094434',
    title: '奥妙洗衣凝珠54颗(18*3盒)去渍除菌留香三合一 除螨浓缩洗衣液 樱花香',
    leafCategory: '洗衣凝珠',
    packList: '奥妙洗衣凝珠54颗(18*3盒)',
    params: [
      { name: '功效', value: '去污/去渍 除菌 除螨' },
      { name: '香型', value: '花香型' },
      { name: '颗数', value: '54颗' },
      { name: '单颗规格', value: '12g' },
      { name: '包装规格', value: '3盒' },
    ],
    variants: [{ skuId: '100005094434', values: { 香型规格: '【3效合1】樱花3腔18颗*3' } }],
    vc: { cateIds: ['15901', '15904', '21488'], brandId: 3709, model: '洗衣凝珠', lengthMm: 240, widthMm: 196, heightMm: 130, weightKg: 1.12 },
  };
  const podsRev = buildReview({ product: pods, edits: { ...PRICES, attrOverrides: { 保质期: '3年' } }, settings, template: read('21488.json') });
  assert.equal(podsRev.ready, true, JSON.stringify(podsRev.issues));
  assert.equal(byTitle(podsRev.skuAttrs, '颗数').value, '54颗');
  assert.equal(byTitle(podsRev.skuAttrs, '单颗规格').value, '12g');
  assert.equal(byTitle(podsRev.skuAttrs, '包装形式').value, '盒装');
  assert.equal(byTitle(podsRev.skuAttrs, '功效').value, '去污/去渍、除菌、除螨');
  assert.ok(podsRev.warnings.some((w) => /销售单位按推断填写：盒/.test(w)));
});

test('女性护理（七度空间 16800 卫生巾 / 21489 日安裤）：包数、销售单位、M-L 尺码与适用体重完整匹配', () => {
  const byTitle = (list, title) => list.find((a) => a.title === title);
  const dayPadTpl = findCatalogTemplate(catalog, ['16750', '16754', '16800', '27488']);
  const setPadTpl = findCatalogTemplate(catalog, ['16750', '16754', '16800', '31215']);
  const pantsTpl = findCatalogTemplate(catalog, ['16750', '16754', '21489', '44178']);
  const base = {
    brand: { id: 14108, name: '七度空间（SPACE 7）' },
    mainImages: [IMG],
    detailImages: [IMG],
    upc: '6903244378970',
  };

  // 100299863763：包装清单 1包 -> 销售单位按包装规格推断为“包”（不落回“片”），全属性齐全
  const singlePack = buildReview({
    product: {
      ...base,
      skuId: '100299863763',
      title: '七度空间天山绒棉系列极薄纯棉夜用卫生巾290mm*5片',
      leafCategory: '日用卫生巾',
      packList: '卫生巾*1包',
      params: [
        { name: '卫生安全等级', value: '标准级' }, { name: '香型', value: '无香型' },
        { name: '材质', value: '棉' }, { name: '厚度', value: '极薄' },
        { name: '保质期', value: '1095天' }, { name: '包装规格', value: '1包' },
      ],
      variants: [{ skuId: '100299863763', values: { 规格: '纯棉 290mm 5片 【敏肌适用】' } }],
      vc: { cateIds: ['16750', '16754', '16800', '27488'], brandId: 14108, model: 'QRD6205', lengthMm: 126, widthMm: 96, heightMm: 26, weightKg: 0.06 },
    },
    edits: PRICES,
    settings,
    template: dayPadTpl,
  });
  assert.equal(singlePack.ready, true, JSON.stringify(singlePack.issues));
  assert.equal(byTitle(singlePack.skuAttrs, '包数').value, '1包');
  assert.equal(byTitle(singlePack.skuAttrs, '尺寸').value, '290mm');
  assert.ok(singlePack.warnings.some((w) => /销售单位按推断填写：包/.test(w)));

  // 100244864225：包装清单“卫生巾1箱”补出包装规格 1箱 -> 销售单位为“箱”，包数取标题 10包
  const boxPack = buildReview({
    product: {
      ...base,
      skuId: '100244864225',
      title: '七度空间优雅棉柔日用卫生巾245mm5片10包【新国标认证】',
      leafCategory: '日用卫生巾',
      packList: '卫生巾1箱',
      params: [
        { name: '厚度', value: '超薄' }, { name: '材质', value: '棉柔' },
        { name: '卫生安全等级', value: '标准级' }, { name: '保质期', value: '1095天' },
        { name: '包装规格', value: '1箱' },
      ],
      variants: [{ skuId: '100244864225', values: { 规格: '棉柔 245mm 50片 【透气干爽】' } }],
      vc: { cateIds: ['16750', '16754', '16800', '27488'], brandId: 14108, model: '10QUC8105', lengthMm: 216, widthMm: 188, heightMm: 114, weightKg: 0.54 },
    },
    edits: PRICES,
    settings,
    template: dayPadTpl,
  });
  assert.equal(boxPack.ready, true, JSON.stringify(boxPack.issues));
  assert.equal(byTitle(boxPack.skuAttrs, '包数').value, '10包');
  assert.equal(byTitle(boxPack.skuAttrs, '总片数').value, '50片');
  assert.ok(boxPack.warnings.some((w) => /销售单位按推断填写：箱/.test(w)));

  // 100016285230：卫生巾套装源页未标明包数，不拿 1箱 错当 1包，检查表明确标缺“包数”
  const padSet = buildReview({
    product: {
      ...base,
      skuId: '100016285230',
      title: '七度空间少女超薄100%纯棉透气卫生巾日夜用姨妈巾组合48片【新国标认证】',
      leafCategory: '卫生巾套装',
      packList: '卫生巾*1箱',
      params: [
        { name: '材质', value: '棉' }, { name: '类别', value: '日夜组合' },
        { name: '香型', value: '无香型' }, { name: '卫生安全等级', value: '标准级' },
        { name: '保质期', value: '1095天' }, { name: '包装规格', value: '1箱' },
      ],
      variants: [{ skuId: '100016285230', values: { 规格: '【100%纯棉】少女日夜用组套48片' } }],
      vc: { cateIds: ['16750', '16754', '16800', '31215'], brandId: 14108, model: '卫生巾', lengthMm: 286, widthMm: 208, heightMm: 110, weightKg: 0.59 },
    },
    edits: PRICES,
    settings,
    template: setPadTpl,
  });
  assert.deepEqual(padSet.problems, ['包数']);

  // 100265996917 日安裤：支持 L / M-L 尺码与 66条->66片
  const pants = buildReview({
    product: {
      ...base,
      upc: '',
      skuId: '100265996917',
      title: '七度空间小暖心东方棉日安裤L码66片装【新国标认证】',
      leafCategory: '日安裤',
      packList: '日安裤',
      params: [
        { name: '尺码', value: 'M-L' }, { name: '材质', value: '棉柔' },
        { name: '产地', value: '中国大陆' }, { name: '卫生安全等级', value: '标准级' },
        { name: '适用体重', value: '100-140斤' },
      ],
      variants: [{ skuId: '100265996917', values: { 规格: 'L 66条 100-140斤 【温养调经】' } }],
      vc: { cateIds: ['16750', '16754', '21489', '44178'], brandId: 14108, model: '33QKND8902(L)', lengthMm: 180, widthMm: 162, heightMm: 40, weightKg: 1 },
    },
    edits: PRICES,
    settings,
    template: pantsTpl,
  });
  assert.equal(pants.ready, true, JSON.stringify(pants.issues));
  assert.equal(byTitle(pants.skuAttrs, '尺码').value, 'M-L');
  assert.equal(byTitle(pants.skuAttrs, '总片数').value, '66片');
});

test('身体护理（凡士林 27505 身体乳 / 16783 护手霜）：单品、双支组合与异容量套装完整通过发布前检查', () => {
  const byTitle = (list, title) => list.find((a) => a.title === title);
  const lotionTpl = findCatalogTemplate(catalog, ['16750', '16753', '27505']);
  const handTpl = findCatalogTemplate(catalog, ['16750', '16753', '16783']);
  const common = {
    brandText: '凡士林（Vaseline）',
    mainImages: [IMG],
    detailImages: [IMG],
    priceText: '29.9',
  };

  // 100221108551：单 SKU 身体乳 30g
  const single = buildReview({
    product: normalizeProduct({
      ...common,
      skuId: '100221108551',
      domTitle: '凡士林特润修护雪融霜30g 保湿润肤不含烟酰胺留香身体乳两款随机发',
      crumbs: ['个人护理', '身体护理', '身体乳/霜/油/喷雾/素颜霜', '凡士林（Vaseline）'],
      packList: '凡士林特润修护雪融霜30g',
      params: [
        ['香型', '木质香'], ['功效', '舒缓 保湿'], ['保质期', '3年'],
        ['批准文号/备案编号', '皖G装网备字2024000333'], ['是否特殊化妆品', '非特殊化妆品'],
        ['产品（注册/备案）名称', '凡士林特润修护精华霜'],
      ],
      wareInfo: { category_id1: '16750', category_id2: '16753', category_id: '27505', brand_id: '155472', model: '身体乳', length: '50', width: '50', height: '35', weight: '0.06' },
    }),
    edits: PRICES,
    settings,
    template: lotionTpl,
  });
  assert.equal(single.ready, true, JSON.stringify(single.issues));
  assert.equal(byTitle(single.skuAttrs, '总净含量').value, '30g');

  // 100275865810：护手霜 50ml*2
  const hand = buildReview({
    product: normalizeProduct({
      ...common,
      skuId: '100275865810',
      domTitle: '凡士林【热卖百万】微醺护手霜草莓香+葡萄香50ml*2保湿补水嫩滑留香',
      crumbs: ['个人护理', '身体护理', '护手霜/手膜/手部精华', '凡士林（Vaseline）'],
      packList: '凡士林保湿莹亮手甲精华霜莓语果香50ml；\n凡士林滋润柔嫩手甲精华霜葡醉清香50ml',
      params: [['功效', '保湿修护 保湿滋润 芳香保湿'], ['保质期', '1095天'], ['是否消字号商品', '非消字号']],
      wareInfo: {
        category_id1: '16750', category_id2: '16753', category_id: '16783', brand_id: '155472',
        model: '护手霜/手膜/手部精华', length: '116', width: '60', height: '30', weight: '0.1',
        sale_attributes: '[{"saleName":"规格","saleValue":"【微醺】葡萄+草莓香50ml*2"}]',
      },
    }),
    edits: PRICES,
    settings,
    template: handTpl,
  });
  assert.equal(hand.ready, true, JSON.stringify(hand.issues));
  assert.equal(byTitle(hand.skuAttrs, '总净含量').value, '100mL');

  // 100215145690：身体乳套装 400+100+30=530ml
  const lotionSet = buildReview({
    product: normalizeProduct({
      ...common,
      skuId: '100215145690',
      domTitle: '凡士林密集修护滋润身体乳套装补水保湿持久留香530ml',
      crumbs: ['个人护理', '身体护理', '身体乳/霜/油/喷雾/素颜霜', '凡士林（Vaseline）'],
      packList: '凡士林(Vaseline)特润修护清香润肤露400ml；\n凡士林(Vaseline)特润修护清香润肤露100ml；\n凡士林身体乳30ml（香型款式随机）',
      params: [
        ['香型', '清香型'], ['功效', '修护 滋润 保湿'], ['保质期', '3年'],
        ['批准文号/备案编号', '皖G妆网备字2021500974'], ['是否特殊化妆品', '非特殊化妆品'],
        ['产品（注册/备案）名称', '凡士林®倍护特润修护身体乳清香型'],
      ],
      wareInfo: {
        category_id1: '16750', category_id2: '16753', category_id: '27505', brand_id: '155472',
        model: '身体乳./霜', length: '210', width: '78', height: '45', weight: '0.53',
        sale_attributes: '[{"saleName":"规格","saleValue":"【大容量加赠】密集滋润530ml"}]',
      },
    }),
    edits: PRICES,
    settings,
    template: lotionTpl,
  });
  assert.equal(lotionSet.ready, true, JSON.stringify(lotionSet.issues));
  assert.equal(byTitle(lotionSet.skuAttrs, '总净含量').value, '530mL');
});
