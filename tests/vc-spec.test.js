// 规格文本拆分：给 VC 结构化规格、SKU属性里的“包数/层数/单包抽数”这类字段取数
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSpecText, quantitiesByUnit, mergeFallbackUnits, numbersIn } from '../src/shared/vc-spec.js';

test('parseSpecText: 拆出括号里的描述和每个“数字+单位”', () => {
  assert.deepEqual(parseSpecText('【王牌囤货装】 3层 100抽*36包'), {
    text: '【王牌囤货装】 3层 100抽*36包',
    desc: '王牌囤货装',
    quantities: [
      { value: 3, unit: '层' },
      { value: 100, unit: '抽' },
      { value: 36, unit: '包' },
    ],
  });
});

test('parseSpecText: 小数、英文单位、没有描述', () => {
  const r = parseSpecText('黑巧 1.5L*2瓶 480g');
  assert.equal(r.desc, '');
  assert.deepEqual(r.quantities, [
    { value: 1.5, unit: 'L' },
    { value: 2, unit: '瓶' },
    { value: 480, unit: 'g' },
  ]);
});

test('parseSpecText: 空值和没有数字的规格', () => {
  assert.deepEqual(parseSpecText(undefined), { text: '', desc: '', quantities: [] });
  assert.deepEqual(parseSpecText('原味').quantities, []);
  assert.equal(parseSpecText('[家庭装] 6袋').desc, '家庭装');
});

test('quantitiesByUnit: 同一单位只取第一个，数字转成字符串', () => {
  const { quantities } = parseSpecText('3层 100抽*36包 另赠2包');
  assert.deepEqual(quantitiesByUnit(quantities), { 层: '3', 抽: '100', 包: '36' });
  assert.deepEqual(quantitiesByUnit([]), {});
});

test('numbersIn: 纸张尺寸这类“长×宽”写法按顺序取数字', () => {
  assert.deepEqual(numbersIn('长195mm 宽133mm'), [195, 133]);
  assert.deepEqual(numbersIn('195*133mm'), [195, 133]);
  assert.deepEqual(numbersIn('19.5cm×13.3cm'), [19.5, 13.3]);
  assert.deepEqual(numbersIn(''), []);
});

test('parseSpecText & mergeFallbackUnits: 识别单包/单提、跳过加号增送与组合，并用标题/清单安全兜底', () => {
  assert.deepEqual(quantitiesByUnit(parseSpecText('杀菌湿巾80片*单包').quantities), { 片: '80', 包: '1' });
  assert.deepEqual(quantitiesByUnit(parseSpecText('悬挂式抽纸180抽*单提').quantities), { 抽: '180', 提: '1' });
  assert.deepEqual(quantitiesByUnit(parseSpecText('单包抽数 40抽').quantities), { 抽: '40' });
  assert.deepEqual(quantitiesByUnit(parseSpecText('超韧130+20抽*24包').quantities), { 包: '24' });

  // 单品无规格：从标题兜底提取层数、单包抽数、包数
  assert.deepEqual(
    mergeFallbackUnits({}, ['维达（Vinda）抽纸 兔兔柔保湿纸4层30抽*30包M码 线条小狗 婴儿乳霜纸云柔巾']),
    { 层: '4', 抽: '30', 包: '30' },
  );
  // 规格已有片/盒时，不被包装清单里的总条数（21条装）污染
  assert.deepEqual(
    mergeFallbackUnits({ 片: '7', 盒: '3' }, ['冰感毛巾7条装*3盒', '冰感毛巾21条装']),
    { 片: '7', 盒: '3' },
  );
  // 规格已有抽/包时，不被包装清单里的总张数（1800张）污染
  assert.deepEqual(
    mergeFallbackUnits({ 层: '3', 抽: '100', 包: '6' }, ['细韧3层100抽*6包S码', '细韧S码1800张（3层100抽6包）']),
    { 层: '3', 抽: '100', 包: '6' },
  );
  // 含 + 的组合/赠品标题不兜底
  assert.deepEqual(
    mergeFallbackUnits({}, ['抽纸 3层 90抽*24包 +饼干棒41g*3盒']),
    {},
  );
  // 牙膏/牙刷的“支”可从无赠品标题/清单兜底，含“赠/送”的文本不提取“支”避免误取赠品数量
  assert.deepEqual(
    mergeFallbackUnits({ g: '120' }, ['纳美小苏打牙膏正品120g*1支', '牙膏120g*1']),
    { g: '120', 支: '1' },
  );
  assert.deepEqual(
    mergeFallbackUnits({}, ['纳美宽头软毛牙刷 牙龈敏感4支', '牙刷4支']),
    { 支: '4' },
  );
  assert.deepEqual(
    mergeFallbackUnits({ g: '120' }, ['纳美小苏打牙膏120g赠牙刷1支']),
    { g: '120' },
  );
});
