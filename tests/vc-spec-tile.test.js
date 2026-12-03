// VC 发布页 SKU 表的“规格”列有两种：抽屉（SaleDrawer，抽纸）和行内平铺（SaleTile，湿厕纸/卷纸）。
// 2026-11-20 实测湿厕纸：规格格子里直接是三个框——产品描述、“请设置”（点开是 单包数量[片/抽/节] × 包装规格[包/提/卷…] 弹层，必填）、备注；
// 字段没有 .shop-dynamic-component-title 标题。以前只找抽屉，找不到就跳过，发布时页面报“请填写规格”
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { el, input } from './helpers/mini-dom.js';

const SRC = readFileSync(new URL('../src/inject/backend-vc-drawer.js', import.meta.url), 'utf8');

/** 旧版单位下拉：点输入框展开选项，点选项写进输入框并收起 */
function unitSelect(options) {
  const box = input('单位', { readOnly: true });
  const list = el('ul.jd-select-dropdown__list', { shown: false });
  options.forEach((o) => list.append(el('li.jd-select-dropdown__item', { ownText: o, onClick: () => ((box.value = o), (list.shown = false)) })));
  box.onClick = () => (list.shown = !list.shown);
  return el('div.jd-select.select-box', {}, [box, list]);
}

const numberUnits = (placeholder, options) =>
  el('div.shop-dynamic-component', {}, [el('div.shop-form-item-tips', {}, [el('div.sale-number-units', {}, [input(placeholder), unitSelect(options)])])]);

const notes = (placeholder) => el('div.shop-dynamic-component', {}, [el('div.shop-form-item-tips', {}, [el('div.sale-custom-notes', {}, [input(placeholder)])])]);

const skuField = (title, control, required = true) => el('div.shop-dynamic-component', {}, [
  el(`div.shop-dynamic-component-title${required ? '.is-required-star' : ''}`, { ownText: title }), control,
]);

function skuDrawer(fields, preceding = []) {
  const drawer = el('div.jd-drawer', { shown: false }, [
    ...fields,
    el('button', { ownText: '确定', onClick: () => { drawer.shown = false; } }),
  ]);
  const drawerTrigger = el('button', { onClick: () => { drawer.shown = true; } });
  const tr = el('tr', {}, [el('td', {}, [drawerTrigger])]);
  return { body: el('body', {}, [...preceding, tr, drawer]), tr, drawerTrigger };
}

/** 京麦新版单选：实际选中的文字在 placeholder 节点里，搜索框只用来筛选选项。 */
function nativeSelect(options, selected = '', initial = options) {
  const popup = el('div.jd-select-v2__popper', { shown: false });
  const combo = el('input.jd-select-v2__combobox-input', {
    getAttribute: (key) => key === 'aria-expanded' ? String(popup.shown) : null,
    focus: () => {},
    onInput: (value) => {
      for (const option of popup.children) option.shown = value ? option.textContent.includes(value) : initial.includes(option.textContent);
    },
  });
  const display = el('span.jd-select-v2__placeholder');
  function choose(label) {
    display.ownText = label || '请选择';
    if (label) display.classList.add('is-has-model-value');
    popup.shown = false;
  }
  choose(selected);
  const wrapper = el('div.jd-select-v2__wrapper.is-filterable', { onClick: () => { popup.shown = !popup.shown; } }, [combo, display]);
  for (const label of options) {
    popup.append(el('li.jd-select-dropdown__option-item', { ownText: label, shown: initial.includes(label), onClick: () => choose(label) }));
  }
  return el('div.jd-select-v2.adv-select-native', {}, [wrapper, popup]);
}

function multiSelect(options, initial) {
  const popup = el('div.jd-select-v2__popper', { id: 'benefit-options', shown: false });
  const tags = el('div.jd-select-v2__tags');
  const combo = el('input.jd-select-v2__combobox-input', {
    getAttribute: () => String(popup.shown),
    focus: () => {},
    onInput: (value) => {
      for (const option of popup.children) option.shown = value ? option.textContent.includes(value) : initial.includes(option.textContent);
    },
  });
  const wrapper = el('div.jd-select-v2__wrapper.is-filterable', {
    getAttribute: () => popup.id,
    onClick: () => { popup.shown = !popup.shown; },
  }, [tags, combo]);
  for (const label of options) {
    const checkbox = el('input.jd-checkbox__original', { checked: false });
    const optionLabel = el('span.jd-checkbox__label', {
      ownText: label,
      onClick: () => { checkbox.checked = true; tags.append(el('span.jd-select-v2__tags-text', { ownText: label })); },
    });
    popup.append(el('li.jd-select-dropdown__option-item', { shown: initial.includes(label) }, [checkbox, optionLabel]));
  }
  return { control: el('div.jd-select-v2.select-option', {}, [wrapper]), popup, tags };
}

/** 湿厕纸的规格格子 + “请设置”的弹层；弹层两组都填好后“请设置”框显示组合值（页面：信息全部补充后才会应用） */
function wetWipePage() {
  const pop = el('div.jd-popper', { shown: false }, [
    el('div.group-popper', {}, [numberUnits('单包数量', ['片', '抽', '节']), el('div.shop-dynamic-component', { ownText: '*' }), numberUnits('包装规格', ['包', '提', '卷', '桶', '袋', '盒'])]),
  ]);
  const inner = pop.querySelectorAll('.sale-number-units input');
  const trigger = input('请设置', { readOnly: true, onClick: () => (pop.shown = true) });
  Object.defineProperty(trigger, 'value', {
    get: () => (inner.every((i) => i.value) ? `${inner[0].value}${inner[1].value}*${inner[2].value}${inner[3].value}` : ''),
    set: () => {},
  });
  const group = el('div.shop-dynamic-component', { onClick: () => (pop.shown = false) }, [el('div.shop-form-item-tips', {}, [el('div.sale-base-group', {}, [trigger])])]);
  const desc = notes('产品描述');
  const remark = notes('备注');
  const tile = el('div.sale-tile', {}, [desc, group, remark]);
  const tr = el('tr', {}, [el('td', {}, [el('div.sale-dimension-container', {}, [el('div.content', {}, [el('div.formal-spec', {}, [el('div.content-item', {}, [tile])])])])]), el('td', {}, [input('请输入商品条形码')])]);
  const body = el('body', {}, [el('table', {}, [tr]), pop]);
  return { body, tr, trigger, desc: desc.querySelector('input'), remark: remark.querySelector('input') };
}

function load(page) {
  const util = {
    sleep: async () => {},
    qsa: (sel, root = page.body) => root.querySelectorAll(sel),
    visible: (n) => !!(n && n.offsetParent),
    textOf: (n) => (n ? String(n.textContent).replace(/\s+/g, ' ').trim() : ''),
    norm: (s) => String(s ?? '').toLowerCase().replace(/[\s:：,，()（）\[\]【】*＊/、\-_.]/g, ''),
    waitFor: async (fn) => {
      for (let i = 0; i < 5; i += 1) {
        const v = fn();
        if (v) return v;
      }
      return null;
    },
    setNativeValue: (n, v) => { n.value = v; n.onInput?.(v); },
    click: (n) => n.click(),
    buttonByText: (label, root) => root.querySelectorAll('button').find((b) => b.textContent === label),
  };
  const backend = {
    __vc: true,
    getFApi: () => ({ getValue: (key) => key === 'sldays' ? page.logisticsDays : null }),
    util,
    mediaUtil: { commitInput: (n, v) => (n.value = v) },
    vcUtil: { vcSkuRows: () => [page.tr], cellOf: () => page.drawerTrigger ?? null },
  };
  class Ev {}
  vm.runInNewContext(SRC, { window: { __JDMOVE__: { backend } }, document: page.body, MouseEvent: Ev, KeyboardEvent: Ev });
  return backend;
}

function quantityPopover(initial, units, selected) {
  const number = input('请输入');
  const unit = unitSelect(units);
  unit.querySelector('input').value = selected;
  const trigger = input('请选择', { readOnly: true, value: initial, onClick: () => { pop.shown = true; } });
  trigger.value = initial;
  const pop = el('div.jd-popper', { shown: false }, [number, unit, el('button', {
    ownText: '确定', onClick: () => {
      trigger.value = number.value + unit.querySelector('input').value;
      pop.shown = false;
    },
  })]);
  return { trigger, pop };
}

const WET_WIPE_PLAN = { values: { 香型: '无香型', 包装形式: '箱装' }, units: { 片: '80', 包: '6' }, desc: '王牌爆款' };

test('vcFillSpec：行内规格（湿厕纸）按单位填好 单包数量 × 包装规格，产品描述写规格描述', async () => {
  const page = wetWipePage();
  const res = await load(page).vcFillSpec(WET_WIPE_PLAN);
  assert.equal(page.trigger.value, '80片*6包');
  assert.equal(page.desc.value, '王牌爆款');
  assert.equal(res.confirmed, true);
  assert.deepEqual([...res.missing], []);
  assert.deepEqual([...res.filled].sort(), ['产品描述', '规格'].sort());
});

test('vcFillSpec：行内规格的“备注”不拿规格描述去填', async () => {
  const page = wetWipePage();
  await load(page).vcFillSpec(WET_WIPE_PLAN);
  assert.equal(page.remark.value, '');
});

test('vcFillSpec：行内规格的必填组合填不上（规格里没有对应单位）时不算填好，列出缺的“规格”', async () => {
  const page = wetWipePage();
  const res = await load(page).vcFillSpec({ values: {}, units: { 卷: '12' }, desc: '' });
  assert.equal(page.trigger.value, '');
  assert.equal(res.confirmed, false);
  assert.deepEqual([...res.missing], ['规格']);
});

test('vcFillSpec：既没有抽屉也没有行内规格时报“找不到单元格”', async () => {
  const page = wetWipePage();
  page.tr.children[0].children = [];
  const res = await load(page).vcFillSpec(WET_WIPE_PLAN);
  assert.equal(res.opened, false);
  assert.deepEqual([...res.errors], ['找不到单元格']);
});

test('SKU抽屉的总净含量区间和精确数值分别填写，包装规格切换到实际容器', async () => {
  const field = (title, control) => el('div.shop-dynamic-component', {}, [
    el('div.shop-dynamic-component-title.is-required-star', { ownText: title }), control,
  ]);
  const volume = el('div.sale-number-units', {}, [input('输入数值'), unitSelect(['mL', 'L'])]);
  const ranges = unitSelect(['0-1L', '1.01-3L']);
  const pack = input('请设置', { readOnly: true });
  const count = input('输入数值');
  const containerUnit = unitSelect(['瓶', '桶']);
  containerUnit.querySelector('input').value = '瓶';
  const pop = el('div.jd-popper', { shown: false }, [count, containerUnit, el('button', {
    ownText: '确定', onClick: () => { pack.value = count.value + containerUnit.querySelector('input').value; pop.shown = false; },
  })]);
  pack.onClick = () => { pop.shown = !pop.shown; };
  const drawer = el('div.jd-drawer', { shown: false }, [
    field('总净含量', ranges), field('包装规格', pack), field('总净含量', volume),
    el('button', { ownText: '确定', onClick: () => { drawer.shown = false; } }),
  ]);
  const drawerTrigger = el('button', { onClick: () => { drawer.shown = true; } });
  const tr = el('tr', {}, [el('td', {}, [drawerTrigger])]);
  const body = el('body', {}, [tr, drawer, pop]);
  const values = { 总净含量: '900mL', 包装规格: '1桶' };
  const res = await load({ body, tr, drawerTrigger }).vcFillSkuAttrs({
    values, quantityFields: { select: { 总净含量: '0-1L' }, numbers: values },
  });
  assert.equal(res.confirmed, true);
  assert.equal(ranges.querySelector('input').value, '0-1L');
  assert.equal(pack.value, '1桶');
  assert.deepEqual(volume.querySelectorAll('input').map((i) => i.value), ['900', 'mL']);
});

test('香皂 SKU 使用各自的新版下拉填写已采集的必填项', async () => {
  const shape = nativeSelect(['固体', '液体', '果冻']);
  const license = nativeSelect(['消字号', '非消字号'], '消字号');
  const spec = nativeSelect(['单品', '套装', '小样']);
  // 页面上另一个还未收起的下拉有同名选项，不能点到它。
  const otherPopup = el('div.jd-select-v2__popper', {}, [el('li.jd-select-dropdown__option-item', { ownText: '固体' })]);
  const page = skuDrawer([skuField('形态', shape), skuField('是否消字号商品', license), skuField('规格类型', spec)], [otherPopup]);
  const res = await load(page).vcFillSkuAttrs({ values: { 形态: '固体', 是否消字号商品: '非消字号', 规格类型: '单品' } });
  assert.equal(res.confirmed, true);
  assert.deepEqual([...res.missing], []);
  assert.deepEqual([shape, license, spec].map((box) => box.querySelector('.is-has-model-value')?.textContent), ['固体', '非消字号', '单品']);
});

test('SKU 新版下拉通过组件的选中标记判断必填项，搜索框为空也可以提交', async () => {
  const filled = nativeSelect(['固体', '液体'], '固体');
  const page = skuDrawer([skuField('形态', filled)]);
  const res = await load(page).vcFillSkuAttrs({});
  assert.equal(res.confirmed, true);
  assert.deepEqual([...res.missing], []);

  const blank = skuDrawer([skuField('形态', nativeSelect(['固体', '液体']))]);
  const blankRes = await load(blank).vcFillSkuAttrs({});
  assert.equal(blankRes.confirmed, false);
  assert.deepEqual([...blankRes.missing], ['形态']);
});

test('京麦 SKU 下拉搜索未渲染的香型，并分开勾选功效复选项', async () => {
  const scent = nativeSelect(['花香型', '奶香型'], '', ['花香型']);
  const benefits = multiSelect(['去屑', '丰盈蓬松', '柔顺', '芳香'], ['去屑']);
  const page = skuDrawer([skuField('香型', scent), skuField('功效', benefits.control)], [benefits.popup]);
  const res = await load(page).vcFillSkuAttrs({ values: { 香型: '奶香型', 功效: '丰盈蓬松 柔顺 芳香' } });
  assert.equal(res.confirmed, true);
  assert.deepEqual([...res.missing], []);
  assert.equal(scent.querySelector('.is-has-model-value')?.textContent, '奶香型');
  assert.deepEqual(benefits.tags.children.map((tag) => tag.textContent), ['丰盈蓬松', '柔顺', '芳香']);
});

test('京麦化妆品类型只匹配完整选项，普通化妆品不会选成特殊化妆品', async () => {
  const page = skuDrawer([skuField('是否特殊化妆品', nativeSelect(['特殊化妆品', '跨境商品']))]);
  const res = await load(page).vcFillSkuAttrs({ values: { 是否特殊化妆品: '非特殊化妆品' } });
  assert.equal(res.confirmed, false);
  assert.deepEqual([...res.missing], ['是否特殊化妆品']);
});

test('洗发水填了 700g 时，留空同名的选填毫升区间仍能确认', async () => {
  const exact = el('div.sale-number-units', {}, [input('输入数值'), unitSelect(['g', 'ml'])]);
  const range = nativeSelect(['401-750mL']);
  const page = skuDrawer([skuField('总净含量', exact, false), skuField('总净含量', range, false)]);
  const res = await load(page).vcFillSkuAttrs({
    values: { 总净含量: '700g' },
    quantityFields: { numbers: { 总净含量: '700g' }, select: { 总净含量: '' } },
  });
  assert.equal(res.confirmed, true);
  assert.deepEqual([...res.missing], []);
  assert.equal(exact.querySelector('input')?.value, '700');
  assert.equal(range.querySelector('.is-has-model-value'), null);
});

test('洗洁精根据同一 SKU 标准产品的净含量和单位填写 1瓶，保质期按物流天数纠正', async () => {
  for (const [name, expected] of [['洗洁精 500mL/瓶', '1瓶'], ['洗洁精 900mL/袋', '']]) {
    const pack = quantityPopover('', ['瓶', '桶', '袋'], '瓶');
    const shelf = quantityPopover('1825年', ['天', '个月', '年'], '年');
    const page = skuDrawer([skuField('包装规格', pack.trigger, false), skuField('保质期', shelf.trigger)], [pack.pop, shelf.pop]);
    page.tr.append(el('td', {}, [el('div.shop-standard-product-attributes', {}, [el('span.adv-select-shadow-value', { ownText: name })])]));
    page.logisticsDays = '1825';
    const result = await load(page).vcFillSkuAttrs({
      values: { 包装规格: '1件' }, quantityFields: { numbers: { 包装规格: '', 单件净含量: '500mL' } }, useRecognizedPack: true,
    });
    assert.equal(shelf.trigger.value, '1825天');
    assert.equal(pack.trigger.value, expected);
    assert.equal(result.confirmed, !!expected);
    assert.equal(result.recognizedPack, expected || undefined);
  }
});

test('源商品标注 5年时用选项里的年修复图片识别留下的带空格单位', async () => {
  const shelf = quantityPopover('5年 ', ['天', '个月', '年'], '年 ');
  const page = skuDrawer([skuField('保质期', shelf.trigger)], [shelf.pop]);
  const result = await load(page).vcFillSkuAttrs({ values: { 保质期: '5年' }, quantityFields: { numbers: { 保质期: '5年' } } });
  assert.equal(result.confirmed, true);
  assert.equal(shelf.trigger.value, '5年');
});

test('纸品/湿巾 SKU 抽屉：单段单位弹层（单包片数/单包抽数/节数）、近义单位输入框（提→包、张→片）与区间下拉都能完整填写', async () => {
  const sheetPop = quantityPopover('', ['片', '抽'], '片');
  const sheetRange = nativeSelect(['10片及以下', '11-40片', '41-80片', '81片及以上']);
  const kitchenPop = quantityPopover('', ['抽', '节'], '抽');
  const layer = nativeSelect(['1层', '2层', '3层', '4层及以上']);
  const drawRange = nativeSelect(['≤50抽', '51-99抽', '≥100抽']);
  const packInput = el('div.jd-input-group', {}, [input('请输入'), el('span.jd-input-group__append', { ownText: '包' })]);
  const hankyInput = el('div.jd-input-group', {}, [input('请输入'), el('span.jd-input-group__append', { ownText: '片' })]);
  const page = skuDrawer([
    skuField('单包片数', sheetPop.trigger),
    skuField('单包片数', sheetRange, false),
    skuField('单包抽数/节数', kitchenPop.trigger),
    skuField('层数', layer),
    skuField('抽数', drawRange),
    skuField('包数', packInput),
    skuField('手帕单包片数', hankyInput),
  ], [sheetPop.pop, kitchenPop.pop]);
  const res = await load(page).vcFillSkuAttrs({
    values: {},
    units: { 提: '8', 张: '7' },
    quantityFields: {
      numbers: { 单包片数: '80片', '单包抽数/节数': '75节' },
      select: { 单包片数: '41-80片', 层数: '4层及以上', 抽数: '≤50抽' },
    },
  });
  assert.equal(res.confirmed, true);
  assert.deepEqual([...res.missing], []);
  assert.equal(sheetPop.trigger.value, '80片');
  assert.equal(sheetRange.querySelector('.is-has-model-value')?.textContent, '41-80片');
  assert.equal(kitchenPop.trigger.value, '75节');
  assert.equal(layer.querySelector('.is-has-model-value')?.textContent, '4层及以上');
  assert.equal(drawRange.querySelector('.is-has-model-value')?.textContent, '≤50抽');
  assert.equal(packInput.querySelector('input').value, '8');
  assert.equal(hankyInput.querySelector('input').value, '7');
});

test('vcFillSpec：牙膏非结构化“香型规格”精确写入所选规格（不误填香型），牙刷多值“刷毛分类”优先匹配首个词', async () => {
  const scentSpec = input('香型规格');
  const toothpastePage = skuDrawer([skuField('香型规格', scentSpec)]);
  const tpRes = await load(toothpastePage).vcFillSpec({
    values: { 香型: '茶香型', 包装规格: '1支' },
    specValues: { 香型规格: '【99%高纯小苏打】美白清新120g' },
    units: { g: '120', 支: '1' },
    desc: '99%高纯小苏打',
  });
  assert.equal(tpRes.confirmed, true);
  assert.equal(scentSpec.value, '【99%高纯小苏打】美白清新120g');

  // 牙刷：刷毛分类为“硬毛 软毛”，下拉按钮顺序中“软毛”在前时仍优先匹配第一个词“硬毛”
  const bristleInput = input('刷毛分类');
  const pop = el('div.jd-popper', { shown: false }, [
    ...['纳米', '超软毛', '软毛', '中毛', '硬毛', '炭丝'].map((label) =>
      el('button', { ownText: label, onClick: () => { bristleInput.value = label; pop.shown = false; } }),
    ),
  ]);
  bristleInput.onClick = () => { pop.shown = true; };
  const bristleControl = el('div.sale-structured-template', {}, [bristleInput]);
  const packQty = el('div.sale-number-units', {}, [input('包装数量'), unitSelect(['支'])]);
  const brushPage = skuDrawer([skuField('刷毛分类', bristleControl), skuField('包装数量', packQty)], [pop]);
  const brushRes = await load(brushPage).vcFillSpec({
    values: { 刷毛分类: '硬毛 软毛', 总支数: '4支' },
    specValues: { 规格: '【男士去渍】 4支 偏硬' },
    units: { 支: '4' },
    desc: '男士去渍',
  });
  assert.equal(brushRes.confirmed, true);
  assert.equal(bristleInput.value, '硬毛');
  assert.deepEqual(packQty.querySelectorAll('input').map((i) => i.value), ['4', '支']);
});

test('16806 牙膏真实发布页结构：行内香型规格、无标题总净含量区间（requiredtips）与窄视口抽屉第一列挂载', async () => {
  // 1. 牙膏行内 .sale-tile > .sale-vc-unstructured：原维度名不是“香型规格”时仍填规格文本而不误填“香型”，并遵守 attributelength
  const specInput = input('香型规格');
  const tips = el('div.shop-form-item-tips.field-8888', {
    getAttribute: (k) => (k === 'attributelength' ? '30' : null),
  }, [el('div.sale-vc-unstructured', {}, [specInput])]);
  const tile = el('div.sale-tile', {}, [el('div.shop-dynamic-component', {}, [tips])]);
  const tr = el('tr', {}, [
    el('td', {}, [el('div.sale-dimension-container', {}, [tile])]),
    el('td', {}, [input('多个商品条形码请以英文分号间隔')]),
  ]);
  const specRes = await load({ body: el('body', {}, [el('table', {}, [tr])]), tr }).vcFillSpec({
    values: { 香型: '茶香型' },
    specValues: { 规格: '【99%高纯小苏打】美白清新120g' },
    specText: '【99%高纯小苏打】美白清新120g',
    units: { g: '120', 支: '1' },
    desc: '99%高纯小苏打',
  });
  assert.equal(specRes.confirmed, true);
  assert.equal(specInput.value, '【99%高纯小苏打】美白清新120g');

  // 2. 牙膏 SKU属性抽屉：field-231034 的 .shop-dynamic-component-title 为空，靠 requiredtips="请输入总净含量" 识别并填区间下拉；
  //    窄视口（769px < 1082px）下抽屉向左溢出，fitDrawerToViewport 钳制 maxWidth=100vw 后挂载第一列并确认关闭，退出后还原样式
  const filingInput = input('请输入');
  const filingSlot = el('div.shop-dynamic-component', {
    getBoundingClientRect: () => ({ left: -281, top: 60, right: -26, bottom: 120, width: 255, height: 60 }),
  });
  const rangeSelect = nativeSelect(['40g及以下', '41-90g', '91-140g', '141-200g', '201g及以上']);
  const untitledRange = el('div.shop-dynamic-component', {}, [
    el('div.shop-dynamic-component-title'),
    el('div.shop-form-item-tips.field-231034', {
      getAttribute: (k) => ({ required: 'true', requiredtips: '请输入总净含量' }[k] ?? null),
    }, [rangeSelect]),
  ]);
  const netPop = quantityPopover('', ['g', 'ml'], 'g');
  const shelfPop = quantityPopover('', ['天', '个月', '年'], '年');
  const packInput = el('div.jd-input-group', {}, [input('请输入'), el('span.jd-input-group__append', { ownText: '支' })]);
  const drawerBody = el('div.jd-drawer__body', { style: { overflowX: '' } }, [
    filingSlot,
    skuField('总净含量', netPop.trigger),
    untitledRange,
    skuField('保质期', shelfPop.trigger),
    skuField('包装数量', packInput),
  ]);
  const drawer = el('div.jd-drawer', {
    shown: false,
    style: { maxWidth: '' },
    getBoundingClientRect: () => ({ left: -313, top: 0, right: 769, bottom: 812, width: 1082, height: 812 }),
  }, [
    drawerBody,
    el('button', {
      ownText: '确定',
      onClick: () => {
        if (filingInput.value && rangeSelect.querySelector('.is-has-model-value')?.textContent === '201g及以上') {
          drawer.shown = false;
        }
      },
    }),
  ]);
  // 模拟抽屉被钳制为 100vw 后，IntersectionObserver 将第一列挂载进 DOM
  let maxWidthVal = '';
  Object.defineProperty(drawer.style, 'maxWidth', {
    get: () => maxWidthVal,
    set: (v) => {
      maxWidthVal = v;
      if (v === '100vw' && !filingSlot.children.length) {
        filingSlot.append(
          el('div.shop-dynamic-component-title.is-required-star', { ownText: '批准文号/备案编号' }),
          filingInput,
        );
      }
    },
  });
  const drawerTrigger = el('button', { onClick: () => { drawer.shown = true; } });
  const skuTr = el('tr', {}, [el('td', {}, [drawerTrigger])]);
  const page = { body: el('body', {}, [skuTr, drawer, netPop.pop, shelfPop.pop]), tr: skuTr, drawerTrigger };
  const util = {
    sleep: async () => {},
    qsa: (sel, root = page.body) => root.querySelectorAll(sel),
    visible: (n) => !!(n && n.offsetParent),
    textOf: (n) => (n ? String(n.textContent).replace(/\s+/g, ' ').trim() : ''),
    norm: (s) => String(s ?? '').toLowerCase().replace(/[\s:：,，()（）\[\]【】*＊/、\-_.]/g, ''),
    waitFor: async (fn) => {
      for (let i = 0; i < 5; i += 1) {
        const v = fn();
        if (v) return v;
      }
      return null;
    },
    setNativeValue: (n, v) => { n.value = v; n.onInput?.(v); },
    click: (n) => n.click(),
    buttonByText: (label, root) => root.querySelectorAll('button').find((b) => b.textContent === label),
  };
  const backend = {
    __vc: true,
    getFApi: () => ({ getValue: () => null }),
    util,
    mediaUtil: { commitInput: (n, v) => (n.value = v) },
    vcUtil: { vcSkuRows: () => [page.tr], cellOf: () => page.drawerTrigger },
  };
  class Ev {}
  vm.runInNewContext(SRC, { window: { __JDMOVE__: { backend }, innerWidth: 769, innerHeight: 812 }, document: page.body, MouseEvent: Ev, KeyboardEvent: Ev });
  const res = await backend.vcFillSkuAttrs({
    values: {
      '批准文号/备案编号': '浙国牙膏网备字2023000289 浙国牙膏网备字2023000190',
      总净含量: '880g',
      保质期: '3年',
      包装数量: '6支',
    },
    quantityFields: {
      numbers: { 总净含量: '880g', 保质期: '3年' },
      select: { 总净含量: '201g及以上' },
    },
  });
  assert.equal(res.confirmed, true);
  assert.deepEqual([...res.missing], []);
  assert.equal(filingInput.value, '浙国牙膏网备字2023000289 浙国牙膏网备字2023000190');
  assert.equal(netPop.trigger.value, '880g');
  assert.equal(rangeSelect.querySelector('.is-has-model-value')?.textContent, '201g及以上');
  assert.equal(shelfPop.trigger.value, '3年');
  assert.equal(packInput.querySelector('input').value, '6');
  assert.equal(drawer.style.maxWidth, '', '关闭抽屉后还原内联宽度');
});

test('SKU 多选抽屉保留选项名里的斜杠（护色/增艳、去污/去渍），整词未命中时再按斜杠拆分', async () => {
  const slashOpts = ['去污/去渍', '护色/增艳', '除菌', '除螨'];
  const slashMulti = multiSelect(slashOpts, slashOpts.slice(0, 2));
  const page = skuDrawer([skuField('功效', slashMulti.control)], [slashMulti.popup]);
  const res = await load(page).vcFillSkuAttrs({ values: { 功效: '护色/增艳 去污/去渍' } });
  assert.equal(res.confirmed, true);
  assert.deepEqual([...res.missing], []);
  assert.deepEqual(slashMulti.tags.children.map((t) => t.textContent), ['护色/增艳', '去污/去渍']);

  const sepOpts = ['除菌', '除螨', '留香'];
  const sepMulti = multiSelect(sepOpts, sepOpts);
  const page2 = skuDrawer([skuField('功效', sepMulti.control)], [sepMulti.popup]);
  const res2 = await load(page2).vcFillSkuAttrs({ values: { 功效: '除菌/除螨' } });
  assert.equal(res2.confirmed, true);
  assert.deepEqual(sepMulti.tags.children.map((t) => t.textContent), ['除菌', '除螨']);
});

test('SKU 虚拟多选筛选后忽略复用复选框的旧 checked，逐项选择源功效', async () => {
  const labels = ['清新口气', '防蛀', '多效护理', '抗敏感'];
  const multi = multiSelect(labels, ['清新口气']);
  for (const option of multi.popup.children) {
    const checkbox = option.querySelector('input.jd-checkbox__original');
    checkbox.checked = true;
    let selected = false;
    option.getAttribute = (key) => key === 'aria-selected' ? String(selected) : null;
    option.onClick = () => {
      selected = true;
      multi.tags.append(el('span.jd-select-v2__tags-text', { ownText: option.textContent }));
    };
  }
  const page = skuDrawer([skuField('功效', multi.control)], [multi.popup]);
  const result = await load(page).vcFillSkuAttrs({ values: { 功效: '防蛀 多效护理 抗敏感' } });
  assert.equal(result.confirmed, true);
  assert.deepEqual(multi.tags.children.map((tag) => tag.textContent), labels.slice(1));
});

test('SKU 保质期兜底读取 features.sldays 字段，且 22280 漂白液可从标准产品升级 1瓶', async () => {
  const pack = quantityPopover('', ['瓶', '罐', '袋', '桶', '件'], '瓶');
  const shelf = quantityPopover('', ['天', '个月', '年'], '年');
  const page = skuDrawer([skuField('包装规格', pack.trigger), skuField('保质期', shelf.trigger)], [pack.pop, shelf.pop]);
  page.tr.append(el('td', {}, [el('div.shop-standard-product-attributes', { ownText: '除菌亮白漂白液 680g/瓶' })]));
  const util = {
    sleep: async () => {},
    qsa: (sel, root = page.body) => root.querySelectorAll(sel),
    visible: (n) => !!(n && n.offsetParent),
    textOf: (n) => (n ? String(n.textContent).replace(/\s+/g, ' ').trim() : ''),
    norm: (s) => String(s ?? '').toLowerCase().replace(/[\s:：,，()（）\[\]【】*＊/、\-_.]/g, ''),
    waitFor: async (fn) => {
      for (let i = 0; i < 5; i += 1) {
        const v = fn();
        if (v) return v;
      }
      return null;
    },
    setNativeValue: (n, v) => { n.value = v; n.onInput?.(v); },
    click: (n) => n.click(),
    buttonByText: (label, root) => root.querySelectorAll('button').find((b) => b.textContent === label),
  };
  const backend = {
    __vc: true,
    getFApi: () => ({ getValue: (f) => (f === 'features.sldays' ? '730' : null) }),
    util,
    mediaUtil: { commitInput: (n, v) => (n.value = v) },
    vcUtil: { vcSkuRows: () => [page.tr], cellOf: () => page.drawerTrigger },
  };
  class Ev {}
  vm.runInNewContext(SRC, { window: { __JDMOVE__: { backend } }, document: page.body, MouseEvent: Ev, KeyboardEvent: Ev });
  const res = await backend.vcFillSkuAttrs({
    values: { 包装规格: '1件' },
    quantityFields: { numbers: { 包装规格: '1件', 单件净含量: '680g' } },
    useRecognizedPack: true,
  });
  assert.equal(res.confirmed, true);
  assert.equal(pack.trigger.value, '1瓶');
  assert.equal(res.recognizedPack, '1瓶');
  assert.equal(shelf.trigger.value, '730天');
});

test('vcFillSpec：日安裤（44178）规格抽屉可一次填齐尺码、总片数（条）与适用体重（100-140斤）', async () => {
  const sizeInput = input('请选择尺码');
  const sizePop = el('div.jd-popper', { shown: false }, [
    ...['S', 'M', 'M-L', 'L', 'XL'].map((label) =>
      el('button', { ownText: label, onClick: () => { sizeInput.value = label; sizePop.shown = false; } }),
    ),
  ]);
  sizeInput.onClick = () => { sizePop.shown = true; };

  const weightInput = input('请输入或选择适用体重');
  const weightPop = el('div.jd-popper', { shown: false }, [
    ...['80-110斤', '100-140斤', '120-170斤'].map((label) =>
      el('button', { ownText: label, onClick: () => { weightInput.value = label; weightPop.shown = false; } }),
    ),
  ]);
  weightInput.onClick = () => { weightPop.shown = true; };

  const totalQty = el('div.sale-number-units', {}, [input('请输入'), unitSelect(['片', '条'])]);
  const page = skuDrawer([
    skuField('尺码', el('div.sale-structured-template', {}, [sizeInput])),
    skuField('总片数', totalQty),
    skuField('适用体重', el('div.sale-structured-template', {}, [weightInput])),
  ], [sizePop, weightPop]);

  const res = await load(page).vcFillSpec({
    values: { 尺码: 'L', 适用体重: '100-140斤' },
    units: { 条: '66', 斤: '140' },
    desc: '温养调经',
  });
  assert.equal(res.confirmed, true);
  assert.deepEqual([...res.missing], []);
  assert.equal(sizeInput.value, 'L');
  assert.deepEqual(totalQty.querySelectorAll('input').map((i) => i.value), ['66', '条']);
  assert.equal(weightInput.value, '100-140斤');
});

test('vcFillSpec：模板弹层不受其他含空节点的 jd-popper 干扰，且预填其他值时先清空再重选', async () => {
  // 模拟页面上已有可见的 tooltip/过渡态 jd-popper（含空 span，如箭头或未渲染节点）
  const stalePop = el('div.jd-popper', { shown: true }, [el('span.jd-popper__arrow'), el('div', { ownText: '提示信息' })]);

  const matInput = input('请输入或选择材质');
  matInput.value = '纯棉'; // 模拟识图预填了错误材质
  const clearBtn = el('span.jd-input__clear', { onClick: () => { matInput.value = ''; } });
  const matPop = el('div.jd-popper', { shown: false }, [
    el('div.sale-structured-content_header', {}, [el('div.left-content-title', { ownText: '材质' })]),
    ...['蚕丝', '纯棉', '棉柔'].map((label) =>
      el('label.jd-checkbox-button', {}, [
        el('span.jd-checkbox-button__inner', {}, [
          el('span.color-ball'),
          el('span.text', { ownText: label, onClick: () => { matInput.value = label; matPop.shown = false; } }),
        ]),
      ]),
    ),
  ]);
  // 仅当输入框已清空时才显示完整选项列表（与京麦 SaleStructuredTemplate 一致）
  matInput.onClick = () => {
    if (!matInput.value) matPop.shown = true;
  };
  const page = skuDrawer([
    skuField('材质', el('div.sale-structured-template', {}, [matInput, clearBtn])),
  ], [stalePop, matPop]);

  const res = await load(page).vcFillSpec({ values: { 材质: '棉柔' } });
  assert.equal(res.confirmed, true);
  assert.deepEqual([...res.missing], []);
  assert.equal(matInput.value, '棉柔');
});
