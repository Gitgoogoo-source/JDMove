import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeProduct } from '../src/shared/product-normalize.js';
import { withPackListParams } from '../src/shared/pack-list.js';
import { createItemRepository } from '../src/shared/store.js';
import { skuQuantityFields } from '../src/shared/sku-quantity.js';
import { vcTemplateSkuAttrs } from '../src/shared/vc-templates.js';
import { fiber, loadItemPage, plain } from './helpers/item-page.js';
import { reviewSkuAttrs } from '../src/shared/vc-review-attrs.js';

// 随尺寸和件数生成用例，验证采集只依赖页面数据。
test('不同容量、件数和容器都按当前页面的数值换算', () => {
  for (const unit of ['瓶', '袋', '桶']) {
    for (const size of [125, 375, 725]) {
      for (const count of [1, 2, 4, 12]) {
        const product = normalizeProduct({ packList: `商品 ${size}ml × ${count} 日常装`, params: [['包装形式', unit + '装']] });
        const values = Object.fromEntries(product.params.map((p) => [p.name, p.value]));
        assert.equal(values['总净含量'], size * count + 'mL');
        assert.equal(values['包装规格'], count + unit);
        assert.equal(withPackListParams(product), product);
      }
    }
  }
});

test('组合、赠品、冲突数量、毛重或相邻 SKU 规格均不用于补总量', () => {
  const base = { params: [], title: '食用油900mL', wareInfo: { weight: '0.94' } };
  for (const packList of ['', '面粉500g×2×3', '茶100g+赠品50g×1', '两瓶组合：茶100g、茶100g*2', '油400mL 900mL×1', '毛重650g×1', '空瓶900ml×0']) {
    assert.deepEqual(normalizeProduct({ ...base, packList }).params, [], packList);
  }
  const direct = [{ name: '包装规格', value: '2瓶' }];
  assert.deepEqual(withPackListParams({ packList: '油400ml*1', params: direct }).params, direct);
  const source = normalizeProduct({ packList: '面粉1斤×3袋', params: [['总净含量', '1.5kg']] });
  assert.deepEqual(source.params, [{ name: '总净含量', value: '1.5kg' }, { name: '包装规格', value: '3袋' }]);
});

test('婴童日化包装形式按当前款清单和规格填写', () => {
  const packForm = (leaf, packList, { title = '', spec = '', params = [] } = {}) => withPackListParams({
    skuId: '1', packList, title, params, vc: { cateIds: [leaf], saleAttrs: [{ name: '规格', value: spec }] },
  }).params.find((p) => p.name === '包装形式')?.value;
  assert.equal(packForm('17834', '洗衣液300mL×2', { spec: '300mL×2' }), '组合装');
  assert.equal(packForm('17834', '洗衣液300mL×2', { spec: '300mL×1' }), undefined);
  assert.equal(packForm('17834', '洗衣液300mL×2', { params: [{ name: '包装形式', value: '补充装' }] }), '补充装');
  assert.equal(packForm('29617', '洗沐泡泡550mL×1瓶'), '单瓶装');
  assert.equal(packForm('29617', '洗沐泡泡550mL'), undefined);
  assert.equal(packForm('22491', '手口湿巾10抽×30包', { title: '手口湿巾小包便携10抽×30包' }), '便携装');
  assert.equal(packForm('22491', '手口湿巾10抽×30包'), undefined);
});

test('蚊香液瓶数和加热器个数分别写入，含两者的清单识别为套装', () => {
  const mosquitoAttrs = (packList) => Object.fromEntries(withPackListParams({
    packList, params: [{ name: '类别', value: '蚊香液' }],
    vc: { cateIds: ['21333'], saleAttrs: [{ name: '规格', value: '无味7液+2器' }] },
  }).params.map(({ name, value }) => [name, value]));
  const kit = mosquitoAttrs('电热蚊香液45mlx7瓶+加热器2个');
  assert.equal(kit['蚊香液数量'], '7瓶');
  assert.equal(kit['加热器'], '2个');
  assert.equal(kit['类别'], '蚊香液加热器套装');
  assert.equal(kit['香型'], '无香型');
  const refill = mosquitoAttrs('电热蚊香液45ml×7瓶');
  assert.equal(refill['类别'], '蚊香液');
  assert.equal(refill['加热器'], undefined);
  assert.equal(mosquitoAttrs('蚊香加热器2个')['蚊香液数量'], undefined);
});

test('旧任务和旧商品文件导入后都能用已有包装清单补齐，保留手动编辑', async () => {
  const old = { id: '710001', skuId: '710001', product: { params: [{ name: '包装形式', value: '瓶装' }], packList: '测试商品375ml × 1' }, edits: { attrOverrides: { 包装规格: '1罐' } } };
  const data = { items: [old] };
  const repo = createItemRepository({ get: async (k) => data[k], set: async (k, v) => { data[k] = v; } });
  for (const item of [await repo.findById(old.id), (await repo.findAll())[0]]) {
    assert.equal(item.product.params.at(-1).value, '1瓶');
    assert.deepEqual(item.edits, old.edits);
  }
  await repo.importItems([{ ...old, skuId: '710002' }]);
  assert.equal((await repo.findById('710002')).product.params.find((p) => p.name === '总净含量').value, '375mL');
});

test('SKU 数值与区间分别匹配同名控件，单位保留，缺容器时提示核对', () => {
  const template = JSON.parse(readFileSync(new URL('../templates/vc/34887.json', import.meta.url)));
  const attrs = vcTemplateSkuAttrs(template).filter((a) => ['总净含量', '包装规格'].includes(a.title));
  const values = { 总净含量: '375mL', 包装规格: '1桶' };
  const fields = skuQuantityFields(attrs, values);
  assert.deepEqual(fields, { numbers: values, select: { 总净含量: '0-1L' } });
  assert.equal(skuQuantityFields(attrs, { 总净含量: '12L' }).select['总净含量'], '>10L');
  const rows = reviewSkuAttrs(attrs, { sources: { params: { ...values, 包装规格: '1件' }, defaults: {}, overrides: {} } });
  assert.deepEqual(rows.filter((r) => r.title === '总净含量').map((r) => r.value), ['375mL', '0-1L']);
  const unknownPack = rows.find((r) => r.title === '包装规格');
  assert.equal(unknownPack.state, 'error');
  assert.equal(unknownPack.value, '1件');
});

test('宝宝洗衣液分别填写 mL 数值和区间，并将 L 换算为 mL', () => {
  const template = JSON.parse(readFileSync(new URL('../templates/vc/1557.json', import.meta.url)));
  const attrs = vcTemplateSkuAttrs(template.leafTemplates['17834']).filter((a) => a.title === '总净含量');
  assert.equal(attrs.length, 2);
  assert.deepEqual(skuQuantityFields(attrs, { 总净含量: '0.6L' }), {
    numbers: { 总净含量: '600mL' }, select: { 总净含量: '500-999mL' },
  });
  assert.equal(skuQuantityFields(attrs, { 总净含量: '600g' }).numbers['总净含量'], '');
});

test('所选规格、清单与参数独立出现，或者互相印证时都能取值', () => {
  const paramsOf = (raw) => Object.fromEntries(normalizeProduct(raw, { allVariants: true }).params.map((p) => [p.name, p.value]));
  const selected = (value) => ({
    skuId: 'test-selected',
    pageConfig: { colorSize: [{ skuId: 'test-other', 规格: '99kg×9袋' }, { skuId: 'test-selected', 规格: value }] },
  });
  assert.deepEqual(paramsOf({ packList: '测试商品×5袋' }), { 包装规格: '5袋' });
  assert.deepEqual(paramsOf({ packList: '测试商品×5袋', params: [['单件净含量', '150g']] }),
    { 单件净含量: '150g', 总净含量: '750g', 包装规格: '5袋' });
  assert.deepEqual(paramsOf(selected('250g/袋×4袋')), { 总净含量: '1000g', 包装规格: '4袋' });
  assert.deepEqual(paramsOf({ ...selected('0.75斤×4'), packList: '小麦粉375g×4×1', params: [['包装规格', '4袋']] }),
    { 包装规格: '4袋', 总净含量: '1500g' });
  assert.deepEqual(paramsOf({ ...selected('优+麦香 320g×4'), packList: '挂面320g×4 早餐面' }), { 总净含量: '1280g', 包装规格: '4件' });
  assert.deepEqual(paramsOf({ ...selected('2.75L'), packList: '食用油2.75升' }), { 总净含量: '2750mL' });
  assert.deepEqual(paramsOf({ ...selected('2kg×2'), packList: '面粉1kg×3' }), {});
  assert.deepEqual(paramsOf({ ...selected('2kg×2'), packList: '毛重2kg×2' }), {});
  assert.deepEqual(paramsOf({ ...selected('2kg×2'), skuId: 'test-missing' }), {});
  assert.deepEqual(paramsOf({ params: [['单瓶净含量', '125mL'], ['包装规格', '4瓶']] }),
    { 单瓶净含量: '125mL', 包装规格: '4瓶', 总净含量: '500mL' });
  assert.deepEqual(paramsOf({ params: [['总净含量', '4kg'], ['包装规格', '2袋']], ...selected('10g×8') }),
    { 总净含量: '4kg', 包装规格: '2袋' });
});

test('口腔护理包装清单只计算内装商品，牙膏按所选规格补净含量', () => {
  const attrs = (category, packList, spec) => Object.fromEntries(withPackListParams({
    packList, vc: { cateIds: [category], saleAttrs: [{ name: '香型规格', value: spec }] },
  }).params?.map(({ name, value }) => [name, value]) ?? []);
  assert.deepEqual(attrs('16806', '牙膏*2，礼盒*1', '田嘉瑞明星同款【双柚+白茶】'), {
    包装数量: '2支', 包装规格: '2支',
  });
  assert.deepEqual(attrs('16806', '牙膏*1、包装盒*1', '【修护牙釉质】海角雪松香型100g'), {
    总净含量: '100g', 包装数量: '1支', 包装规格: '1支',
  });
  assert.deepEqual(attrs('16809', '外包装*1+牙刷*1', '【宽头刷毛】软毛牙刷 1支'), { 包装规格: '1支' });
  assert.deepEqual(attrs('16806', '牙膏*2，礼盒*1', '100g×1支'), {});
  assert.deepEqual(attrs('16806', '礼盒*1', '【双柚+白茶】'), {});
});

test('页面采集入口按标签读取高亮卡片和普通参数行，并保留直接标注的值', async () => {
  const row = (fields) => ({ querySelector: (sel) => {
    const key = sel.split(', ').find((s) => fields[s]);
    return key ? { textContent: fields[key] } : null;
  } });
  const card = row({ '.desc .text': '总净含量', '.title': '3.6kg' });
  const attr = row({ '.label': '包装规格', '.value': '6袋' });
  const list = row({ '.label': '包装清单', '.value': '谷物600g×6' });
  const dom = { querySelector: () => null, querySelectorAll: (sel) => {
    if (sel === '.highlight-attrs .item, .attrs .item') return [card, attr, list];
    if (sel.includes('.item.exclusive-row')) return [list];
    return [];
  } };
  const tree = fiber({ skuHeadVO: { skuTitle: '测试谷物' }, price: { p: '12.00' }, wareInfoReadMap: {} });
  const raw = plain(await loadItemPage({ tree, dom }).extractItem({ scrollDetail: false, detailWaitMs: 0 }));
  assert.equal(raw.packList, '谷物600g×6');
  assert.deepEqual(normalizeProduct(raw).params, [{ name: '总净含量', value: '3.6kg' }, { name: '包装规格', value: '6袋' }]);
});

test('磨砂膏包装清单保留各行，按单件容量和件数合计，包装单位取自所选规格', async () => {
  const packList = '磨砂膏甲 250g×2\n磨砂膏乙 250g×1';
  const row = { querySelector: (sel) => ({
    '.label': { textContent: '包装清单' },
    '.value .text[title]': { innerText: packList.replace('\n', ' '), getAttribute: () => packList },
  })[sel] };
  const dom = {
    querySelector: () => null,
    querySelectorAll: (sel) => sel.includes('.item.exclusive-row') ? [row] : [],
  };
  const tree = fiber({
    skuHeadVO: { skuTitle: '身体磨砂膏' },
    crumbInfoVO: { crumbs: [{ text: '个人护理' }, { text: '磨砂膏' }] },
    price: { p: '15.00', id: '100200187696' },
    wareInfoReadMap: { sale_attributes: '[{"saleName":"功效规格","saleValue":"【250g3罐】甲+乙"}]' },
  });
  const raw = plain(await loadItemPage({ tree, dom }).extractItem({ scrollDetail: false, detailWaitMs: 0 }));
  assert.equal(raw.packList, packList);
  const product = normalizeProduct(raw);
  const values = Object.fromEntries(product.params.map((p) => [p.name, p.value]));
  assert.deepEqual(values, { 总净含量: '750g', 单件净含量: '250g', 包装规格: '3罐' });
  const template = JSON.parse(readFileSync(new URL('../templates/vc/34485.json', import.meta.url)));
  const attrs = vcTemplateSkuAttrs(template).filter((a) => ['单件净含量', '包装规格'].includes(a.title));
  assert.deepEqual(skuQuantityFields(attrs, values).numbers, { 单件净含量: '250g', 包装规格: '3罐' });
  assert.deepEqual(normalizeProduct({ ...raw, packList: packList.replace('250g×1', '150g×1') }).params, []);
  assert.equal(normalizeProduct({ ...raw, wareInfo: null }).params.find((p) => p.name === '包装规格').value, '3件');
});

test('用同一商品另一处的明确单位补足旧记录的通用件数，保留冲突项供核对', () => {
  const product = { leafCategory: '磨砂膏', packList: '磨砂膏250g×2', params: [{ name: '包装规格', value: '2件' }] };
  assert.deepEqual(withPackListParams({ ...product, title: '磨砂膏 2支装' }).params, [
    { name: '总净含量', value: '500g' }, { name: '单件净含量', value: '250g' }, { name: '包装规格', value: '2支' },
  ]);
  assert.equal(withPackListParams({ ...product, title: '磨砂膏 2支装', packList: '磨砂膏250g×2盒' }).params[0].value, '2件');
});

test('洗洁精按清单确定单件净含量，同规格组合可以合计，容器未知时保留件数', () => {
  const values = (raw) => Object.fromEntries(normalizeProduct({ wareInfo: { category_id: '15930' }, ...raw }).params.map((p) => [p.name, p.value]));
  assert.deepEqual(values({ packList: '香橙洗洁精 500ml*1' }), { 总净含量: '500mL', 单件净含量: '500mL', 包装规格: '1件' });
  assert.deepEqual(values({ domTitle: '洗洁精500ml*2瓶 香橙+柠檬', packList: '香橙洗洁精500ml+柠檬洗洁精500ml', wareInfo: {
    category_id: '15930', sale_attributes: '[{"saleName":"香型规格","saleValue":"香橙+柠檬"}]',
  } }), { 总净含量: '1000mL', 单件净含量: '500mL', 包装规格: '2瓶' });
  assert.deepEqual(values({ packList: '洗洁精500ml+赠品洗洁精500ml' }), {});
});

test('明确瓶装且当前规格与清单容量一致时补足单瓶包装规格', () => {
  const raw = {
    skuId: '100007196929', params: [['包装形式', '瓶装']], packList: '污渍克星清洁剂 500ml 意大利进口衣领净',
    saleDims: [{ name: '规格', values: [{ text: '污渍克星500ml', selected: true }, { text: '喷雾500ml' }] }],
  };
  assert.equal(normalizeProduct(raw).params.find((p) => p.name === '包装规格')?.value, '1瓶');
  assert.equal(normalizeProduct({ ...raw, params: [] }).params.find((p) => p.name === '包装规格'), undefined);
});

test('洗衣皂的固定单位输入框填写块数和总克数，混装只计算皂块', () => {
  const template = JSON.parse(readFileSync(new URL('../templates/vc/15926.json', import.meta.url)));
  const attrs = vcTemplateSkuAttrs(template).filter((a) => ['销售规格', '总净含量'].includes(a.title));
  for (const [packList, spec, title, expected] of [
    ['植物洗衣皂 300g*1', '洗衣皂 | 植物皂300g', '植物洗衣皂300g', { 销售规格: '1块', 总净含量: '300g' }],
    ['马赛洗衣皂300g*4', '马赛皂*4', '马赛洗衣皂300g*4', { 销售规格: '4块', 总净含量: '1200g' }],
    ['', '马赛皂*6', '马赛洗衣皂300g*6', { 销售规格: '6块', 总净含量: '1800g' }],
    ['马赛洗衣皂300g*2+白苔洗衣液1.5L', '马赛皂*2+白苔洗衣液', '', { 销售规格: '2块', 总净含量: '600g' }],
    ['马赛洗衣皂300g*2+白苔洗衣液1.5L', '马赛皂*3+白苔洗衣液', '', { 销售规格: '', 总净含量: '' }],
  ]) {
    const product = withPackListParams({ packList, title, leafCategory: '普通洗衣皂', vc: { saleAttrs: [{ name: '规格', value: spec }] } });
    const params = Object.fromEntries((product.params ?? []).map((p) => [p.name, p.value]));
    assert.deepEqual(skuQuantityFields(attrs, params).numbers, expected);
    const rows = reviewSkuAttrs(attrs, { sources: { params, defaults: {}, overrides: {} }, units: { g: '300' } });
    assert.deepEqual(rows.map(({ title, value }) => [title, value]), Object.entries(expected));
    assert.equal(rows[1].state, expected.总净含量 ? 'ok' : 'missing');
  }
  assert.deepEqual(skuQuantityFields(attrs, { 规格: '300g', 总净含量: '1.2kg' }).numbers, { 销售规格: '', 总净含量: '1200g' });
  assert.deepEqual(skuQuantityFields(attrs, { 销售规格: '300g', 总净含量: '600g+1500mL' }).numbers, { 销售规格: '', 总净含量: '' });
});

test('普通洗衣液的不同容量组合按清单合计，不合计赠品或缺少净含量的组件', () => {
  const net = (packList) => normalizeProduct({ packList, wareInfo: { category_id: '15924' } })
    .params.find((p) => p.name === '总净含量')?.value;
  assert.equal(net('洗衣液1500ml+柔顺剂1.14L'), '2640mL');
  assert.equal(net('洗衣液1500ml×2+柔顺剂600ml'), '3600mL');
  assert.equal(net('洗衣液1500ml+赠品柔顺剂1.14L'), undefined);
  assert.equal(net('洗衣液1500ml+柔顺剂'), undefined);
});

test('调味油模板按 SKU 保质期的原单位填入抽屉和检查表', () => {
  const template = JSON.parse(readFileSync(new URL('../templates/vc/34945.json', import.meta.url)));
  const attrs = vcTemplateSkuAttrs(template).filter((a) => a.title === '保质期');
  const values = { 保质期: '18个月' };
  assert.equal(skuQuantityFields(attrs, values).numbers['保质期'], '18个月');
  const [review] = reviewSkuAttrs(attrs, { sources: { params: values, defaults: {}, overrides: {} } });
  assert.equal(review.value, '18个月');
  assert.equal(skuQuantityFields(attrs, { 保质期: '2周' }).numbers['保质期'], '');
});

test('沐浴露模板的 mL(g) 区间同时接受容量和重量', () => {
  const template = JSON.parse(readFileSync(new URL('../templates/vc/16779.json', import.meta.url)));
  const attrs = vcTemplateSkuAttrs(template).filter((a) => a.title === '总净含量');
  for (const value of ['1460g', '1460mL']) {
    assert.equal(skuQuantityFields(attrs, { 总净含量: value }).select['总净含量'], '1000mL(g）以上');
  }
});

test('牙膏按清单与所选规格补齐总净含量与包装数量（单支、多支共重、赠牙刷套装、香型加号）', () => {
  const toothpaste = (raw) => normalizeProduct({
    skuId: '1001',
    crumbs: ['个人护理', '口腔护理', '牙膏', '纳美（Namei）'],
    wareInfo: { category_id: '16806' },
    ...raw,
  });
  const mapOf = (p) => Object.fromEntries(p.params.map((x) => [x.name, x.value]));

  for (const [label, raw, wantNet, wantQty] of [
    ['单支规格无支字', { domTitle: '纳美小苏打牙膏120g*1支', packList: '牙膏120g*1', pageConfig: { skuid: '1001', colorSize: [{ skuId: '1001', 香型规格: '【99%高纯小苏打】美白清新120g' }] } }, '120g', '1支'],
    ['单支无乘数互相印证', { domTitle: '纳美色修美白牙膏120g', packList: '牙膏120g', pageConfig: { skuid: '1001', colorSize: [{ skuId: '1001', 香型规格: '【持证丨色修美白】以紫修黄120g' }] } }, '120g', '1支'],
    ['2支装', { domTitle: '纳美色修美白牙膏120g*2支', packList: '牙膏*2', pageConfig: { skuid: '1001', colorSize: [{ skuId: '1001', 香型规格: '【色修美白】以紫修黄120g*2支' }] } }, '240g', '2支'],
    ['香型带加号CP组合', { domTitle: '纳美色修+去烟渍牙膏120g*2支', packList: '牙膏*2', pageConfig: { skuid: '1001', colorSize: [{ skuId: '1001', 香型规格: '【CP组合】色修+去烟渍120g*2支' }] } }, '240g', '2支'],
    ['6支共880g显式总重', { domTitle: '纳美小苏打牙膏家庭6支装880g', packList: '牙膏*6', pageConfig: { skuid: '1001', colorSize: [{ skuId: '1001', 香型规格: '【囤货全家福】小苏打6支共880g' }] } }, '880g', '6支'],
    ['竹盐+海盐6支980g组合总重', { domTitle: '纳美小苏打牙膏家庭护龈6支980g', packList: '牙膏*6', pageConfig: { skuid: '1001', colorSize: [{ skuId: '1001', 香型规格: '【爆款囤货】竹盐+海盐6支980g' }] } }, '980g', '6支'],
    ['4支520g组合总重', { domTitle: '纳美小苏打牙膏4支520g', packList: '牙膏*4', pageConfig: { skuid: '1001', colorSize: [{ skuId: '1001', 香型规格: '【减菌亮白】小苏打升级4支520g' }] } }, '520g', '4支'],
    ['牙膏+赠牙刷套装', { domTitle: '纳美小苏打牙膏赠牙刷海盐套装480g', packList: '牙膏160gx3、牙刷x3', pageConfig: { skuid: '1001', colorSize: [{ skuId: '1001', 香型规格: '【爆款套装】海盐160g*3支赠牙刷' }] } }, '480g', '3支'],
    ['牙膏+去渍刷组合', { domTitle: '纳美去烟渍牙膏120g*2+去渍刷2支', packList: '牙膏120g*2、去渍刷2支', pageConfig: { skuid: '1001', colorSize: [{ skuId: '1001', 香型规格: '【去烟渍】牙膏120g*2+去渍刷2支' }] } }, '240g', '2支'],
    ['清单多克重牙膏相加', { domTitle: '纳美家庭装6支880g', packList: '海盐牙膏160g*4+白桃牙膏120g*2', pageConfig: { skuid: '1001', colorSize: [{ skuId: '1001', 香型规格: '【囤货全家福】小苏打6支共880g' }] } }, '880g', '6支'],
  ]) {
    const p = toothpaste(raw);
    const m = mapOf(p);
    assert.equal(m['总净含量'], wantNet, `${label}: 总净含量`);
    assert.equal(m['包装数量'], wantQty, `${label}: 包装数量`);
    assert.equal(withPackListParams(p), p, `${label}: 重复调用保持幂等`);
  }

  // 安全边界：数量/总量冲突、含克重赠品、歧义低克重（2支120g）不猜
  assert.equal(mapOf(toothpaste({ packList: '牙膏160g*3', pageConfig: { skuid: '1001', colorSize: [{ skuId: '1001', 香型规格: '3支共400g' }] } }))['总净含量'], undefined);
  assert.equal(mapOf(toothpaste({ packList: '牙膏120g*2+赠品牙膏50g' }))['总净含量'], undefined);
  assert.equal(mapOf(toothpaste({ packList: '牙膏*2', pageConfig: { skuid: '1001', colorSize: [{ skuId: '1001', 香型规格: '2支120g' }] } }))['总净含量'], undefined);
});

test('洗衣粉清单描述后接尾部乘数、漂白剂单件净含量、洗衣凝珠总颗数与单颗规格均可准确解析', () => {
  const mapOf = (raw) => Object.fromEntries(normalizeProduct(raw).params.map((x) => [x.name, x.value]));

  // 4486432 洗衣粉：2.8KG 与 ×1 之间有纯文字描述“含天然酵素”
  assert.deepEqual(mapOf({
    skuId: '4486432',
    packList: '奥妙深层洁净洗衣粉2.8KG 含天然酵素×1',
    wareInfo: { category_id: '15925', sale_attributes: '[{"saleName":"香型规格","saleValue":"【深层洁净】2.8kg"}]' },
  }), { 总净含量: '2800g', 包装规格: '1件' });
  // 安全边界：中间含数字或斜杠时不误匹配尾部乘数
  assert.deepEqual(mapOf({ packList: '洗衣粉2.8KG 2袋×1' }), {});

  // 100010303399 漂白/彩漂（22280）：按单件补齐单件净含量
  const bleach = mapOf({
    skuId: '100010303399',
    crumbs: ['家庭清洁/纸品', '衣物清洁/护理', '爆炸盐/校服净/漂白/彩漂', '奥妙（OMO）'],
    packList: '奥妙白漂液 680GX1',
    wareInfo: { category_id: '22280', sale_attributes: '[{"saleName":"规格","saleValue":"【白漂液】"}]' },
  });
  assert.deepEqual(bleach, { 总净含量: '680g', 单件净含量: '680g', 包装规格: '1件' });

  // 100005094434 洗衣凝珠（21488）：18颗*3 算总颗数 54颗（不是 18颗），shortTitle 的 54颗*12g 解析单颗规格 12g
  const pods = normalizeProduct({
    skuId: '100005094434',
    domTitle: '奥妙洗衣凝珠54颗(18*3盒)去渍除菌留香三合一 多色洗衣球 除螨浓缩洗衣液 樱花香',
    crumbs: ['家庭清洁/纸品', '衣物清洁/护理', '洗衣凝珠', '奥妙（OMO）'],
    packList: '奥妙洗衣凝珠54颗(18*3盒)去渍除菌留香三合一 多色洗衣球 除螨浓缩洗衣液 樱花香',
    wareInfo: {
      category_id: '21488',
      features2: 'shortTitle:奥妙 三合一 洗衣凝珠 54颗*12g',
      sale_attributes: '[{"saleName":"香型规格","saleValue":"【3效合1】樱花3腔18颗*3"}]',
    },
  });
  const podsMap = Object.fromEntries(pods.params.map((x) => [x.name, x.value]));
  assert.deepEqual(podsMap, { 颗数: '54颗', 单颗规格: '12g', 包装规格: '3盒' });
  assert.equal(withPackListParams(pods), pods, '重复调用保持幂等');

  // 单盒凝珠与单颗 ml 写法，以及含赠品/超范围单颗克重安全边界
  const singlePod = mapOf({
    skuId: '1000999',
    domTitle: '洗衣凝珠20颗装 10ml/颗',
    wareInfo: { category_id: '21488', sale_attributes: '[{"saleName":"香型规格","saleValue":"【樱花】20颗"}]' },
  });
  assert.equal(singlePod['颗数'], '20颗');
  assert.equal(singlePod['单颗规格'], '10ml');
  const unsafePod = mapOf({
    skuId: '1000998',
    domTitle: '洗衣凝珠18颗+赠6颗 100g/颗',
    wareInfo: { category_id: '21488' },
  });
  assert.equal(unsafePod['颗数'], undefined);
  assert.equal(unsafePod['单颗规格'], undefined);
});

test('卫生巾无星号清单（卫生巾1箱）与日安裤/安睡裤规格（适用体重、尺码）可准确解析', () => {
  const mapOf = (raw) => Object.fromEntries(normalizeProduct(raw).params.map((x) => [x.name, x.value]));

  // 100244864225 日用卫生巾：包装清单“卫生巾1箱”无星号也能解析出包装规格 1箱
  const pad = normalizeProduct({
    skuId: '100244864225',
    domTitle: '七度空间优雅棉柔日用卫生巾245mm5片10包【新国标认证】',
    crumbs: ['个人护理', '女性护理', '卫生巾', '日用卫生巾', '七度空间（SPACE 7）'],
    packList: '卫生巾1箱',
    wareInfo: { category_id: '16800', category_id4: '27488', sale_attributes: '[{"saleName":"规格","saleValue":"棉柔 245mm 50片 【透气干爽】"}]' },
  });
  assert.equal(Object.fromEntries(pad.params.map((x) => [x.name, x.value]))['包装规格'], '1箱');
  assert.equal(withPackListParams(pad), pad, '重复调用保持幂等');

  // 安全边界：促销/通用词“第2件”“买2箱”或多项容器冲突不误解析
  assert.equal(mapOf({ packList: '第2件' })['包装规格'], undefined);
  assert.equal(mapOf({ packList: '买2箱' })['包装规格'], undefined);
  assert.equal(mapOf({ packList: '电动牙刷1把 刷头2支' })['包装规格'], undefined);

  // 100265996917 日安裤（21489 > 44178）：从规格提取适用体重；缺少尺码参数时也能从规格补尺码
  const pants = normalizeProduct({
    skuId: '100265996917',
    domTitle: '七度空间小暖心东方棉日安裤L码66片装【新国标认证】',
    crumbs: ['个人护理', '女性护理', '日安裤/安睡裤', '日安裤', '七度空间（SPACE 7）'],
    packList: '日安裤',
    params: [['尺码', 'L'], ['材质', '棉柔'], ['产地', '中国大陆'], ['卫生安全等级', '标准级']],
    wareInfo: { category_id: '21489', category_id4: '44178', sale_attributes: '[{"saleName":"规格","saleValue":"L 66条 100-140斤 【温养调经】"}]' },
  });
  assert.equal(Object.fromEntries(pants.params.map((x) => [x.name, x.value]))['适用体重'], '100-140斤');
  assert.equal(withPackListParams(pants), pants, '日安裤重复调用保持幂等');

  // 缺尺码、kg 写法及带包装清单（1包）的日安裤：kg 换算为斤，且体重区间不阻塞包装规格解析
  const pantsKg = mapOf({
    skuId: '100265996999',
    crumbs: ['个人护理', '女性护理', '日安裤/安睡裤', '安睡裤', '七度空间（SPACE 7）'],
    packList: '安睡裤1包',
    wareInfo: { category_id: '21489', category_id4: '44177', sale_attributes: '[{"saleName":"规格","saleValue":"M-L 20条 40-55kg"}]' },
  });
  assert.equal(pantsKg['适用体重'], '80-110斤');
  assert.equal(pantsKg['尺码'], 'M-L');
  assert.equal(pantsKg['包装规格'], '1包');

  // 非日安裤类目（如纸尿裤）不做斤换算
  assert.equal(mapOf({
    skuId: '100265996998',
    crumbs: ['母婴', '尿裤湿巾', '拉拉裤', '帮宝适'],
    wareInfo: { category_id: '7057', sale_attributes: '[{"saleName":"规格","saleValue":"L 9-14kg"}]' },
  })['适用体重'], undefined);
});

test('身体护理：无规格单品标题互证、多行分号清单与异规格套装总净含量均可解析且守住安全边界', () => {
  const mapOf = (raw) => Object.fromEntries(normalizeProduct(raw).params.map((x) => [x.name, x.value]));

  // 100221108551：单 SKU 无 colorSizeVO/saleDims，清单与标题同为 30g 且无多件词
  const cream = normalizeProduct({
    skuId: '100221108551',
    domTitle: '凡士林特润修护雪融霜30g 保湿润肤不含烟酰胺留香身体乳两款随机发',
    packList: '凡士林特润修护雪融霜30g',
    wareInfo: { category_id: '27505' },
  });
  assert.equal(Object.fromEntries(cream.params.map((x) => [x.name, x.value]))['总净含量'], '30g');
  assert.equal(withPackListParams(cream), cream, '单品互证保持幂等');

  // 单品安全边界：标题与清单容量不同、含多件或赠品词时不误判
  assert.equal(mapOf({ domTitle: '雪融霜30g*3', packList: '雪融霜30g' })['总净含量'], undefined);
  assert.equal(mapOf({ domTitle: '雪融霜60g', packList: '雪融霜30g' })['总净含量'], undefined);
  assert.equal(mapOf({ domTitle: '雪融霜套装30g', packList: '雪融霜30g' })['总净含量'], undefined);
  assert.equal(mapOf({ domTitle: '雪融霜买一送一30g', packList: '雪融霜30g' })['总净含量'], undefined);

  // 100275865810：多行分号结尾的无乘数清单 + 含香型加号的规格
  const handCream = normalizeProduct({
    skuId: '100275865810',
    domTitle: '凡士林【热卖百万】微醺护手霜草莓香+葡萄香50ml*2保湿补水嫩滑留香',
    packList: '凡士林保湿莹亮手甲精华霜莓语果香50ml；\n凡士林滋润柔嫩手甲精华霜葡醉清香50ml',
    wareInfo: { category_id: '16783', sale_attributes: '[{"saleName":"规格","saleValue":"【微醺】葡萄+草莓香50ml*2"}]' },
  });
  assert.deepEqual(Object.fromEntries(handCream.params.map((x) => [x.name, x.value])), { 总净含量: '100mL', 包装规格: '2件' });
  assert.equal(withPackListParams(handCream), handCream, '多行同规格清单保持幂等');

  // 100215145690：多行异容量套装（400+100+30=530ml）+ 无数字营销标签“【大容量加赠】”
  const lotionSet = normalizeProduct({
    skuId: '100215145690',
    domTitle: '凡士林密集修护滋润身体乳套装补水保湿持久留香530ml',
    packList: '凡士林(Vaseline)特润修护清香润肤露400ml；\n凡士林(Vaseline)特润修护清香润肤露100ml；\n凡士林身体乳30ml（香型款式随机）',
    wareInfo: { category_id: '27505', sale_attributes: '[{"saleName":"规格","saleValue":"【大容量加赠】密集滋润530ml"}]' },
  });
  assert.deepEqual(Object.fromEntries(lotionSet.params.map((x) => [x.name, x.value])), { 总净含量: '530mL', 包装规格: '3件' });
  assert.equal(withPackListParams(lotionSet), lotionSet, '多行异容量套装保持幂等');

  // 异容量多行清单安全边界：总量冲突、带数字的赠品括号、标签行或含赠品行均拒绝
  assert.equal(mapOf({
    packList: '身体乳400ml；\n身体乳100ml',
    wareInfo: { sale_attributes: '[{"saleName":"规格","saleValue":"【大容量加赠】密集滋润530ml"}]' },
  })['总净含量'], undefined);
  assert.equal(mapOf({
    packList: '身体乳400ml；\n身体乳100ml',
    wareInfo: { sale_attributes: '[{"saleName":"规格","saleValue":"【加赠30ml】密集滋润500ml"}]' },
  })['总净含量'], undefined);
  assert.equal(mapOf({ packList: '身体乳50ml\n净含量：50ml' })['总净含量'], undefined);
  assert.equal(mapOf({ packList: '身体乳400ml；\n赠品身体乳30ml' })['总净含量'], undefined);

  // 16783 护手霜模板总净含量（ShopAttrInput, suffix=mL/g）单位换算与校验
  const handTpl = JSON.parse(readFileSync(new URL('../templates/vc/16783.json', import.meta.url)));
  const handNet = vcTemplateSkuAttrs(handTpl).filter((a) => a.title === '总净含量');
  assert.equal(skuQuantityFields(handNet, { 总净含量: '100mL' }).numbers['总净含量'], '100mL');
  assert.equal(skuQuantityFields(handNet, { 总净含量: '0.5L' }).numbers['总净含量'], '500mL');
  assert.equal(skuQuantityFields(handNet, { 总净含量: '0.2kg' }).numbers['总净含量'], '200g');
  assert.equal(skuQuantityFields(handNet, { 总净含量: '100' }).numbers['总净含量'], '100mL/g');
  assert.equal(skuQuantityFields(handNet, { 总净含量: '100mL/g' }).numbers['总净含量'], '100mL/g');
  assert.equal(skuQuantityFields(handNet, { 总净含量: '3包' }).numbers['总净含量'], '');
});
