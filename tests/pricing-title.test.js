import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrice } from '../src/shared/pricing.js';
import { weightedLength, truncateWeighted, cleanTitle, titleLengthError, DEFAULT_VC_TITLE_RULE } from '../src/shared/title.js';

test('parsePrice reads numbers from price text', () => {
  assert.equal(parsePrice('￥39.90'), 39.9);
  assert.equal(parsePrice('¥ 1,299.00'), 1299);
  assert.equal(parsePrice('暂无报价'), null);
  assert.equal(parsePrice(undefined), null);
});

test('weightedLength counts CJK as 2', () => {
  assert.equal(weightedLength('测试标题ABC'), 11);
  assert.equal(weightedLength('（）'), 4);
  assert.equal(weightedLength(''), 0);
});

test('truncateWeighted cuts at weighted boundary', () => {
  assert.equal(truncateWeighted('测试标题ABC', 9), '测试标题A');
  assert.equal(truncateWeighted('测试', 3), '测');
  assert.equal(truncateWeighted('abc', 10), 'abc');
});

test('京麦标题长度：特殊符号、59/60/61 边界及完整 Unicode 字符截断', () => {
  assert.equal(weightedLength('°×^é😀'), 12);
  assert.equal(weightedLength('°×^é😀', false), 6);
  for (const length of [59, 60, 61]) {
    const title = `${'x'.repeat(length - 2)}°`;
    assert.equal(weightedLength(title), length);
    assert.equal(Boolean(titleLengthError(title, DEFAULT_VC_TITLE_RULE)), length > 60);
  }
  assert.equal(truncateWeighted('A😀B', 4), 'A');
  assert.equal(truncateWeighted('A😀B', 5), 'A😀');
  assert.equal(truncateWeighted('A😀B', 2, false), 'A');
  assert.equal(truncateWeighted('A😀B', 3, false), 'A😀');
});

test('cleanTitle removes words, adds affixes and truncates main part', () => {
  const out = cleanTitle('京东自营 德芙（Dove）丝滑牛奶巧克力  252g', {
    removeWords: ['京东自营', '自营'],
    prefix: '',
    suffix: '',
    maxLength: 60,
  });
  assert.equal(out, '德芙（Dove）丝滑牛奶巧克力 252g');
});

test('cleanTitle keeps suffix when truncating', () => {
  const out = cleanTitle('一二三四五六七八九十', { suffix: 'X', maxLength: 9 });
  assert.equal(out, '一二三四X');
  assert.ok(weightedLength(out) <= 9);
});

test('cleanTitle 给前后缀预留京麦长度，前后缀占满时保留商品名', () => {
  assert.equal(cleanTitle('规格一二三', { prefix: '^', suffix: '°', maxLength: 8 }), '^规格°');
  assert.equal(cleanTitle('规格一二三', { prefix: '装'.repeat(10), maxLength: 8 }), '规格一二');
});

test('cleanTitle tolerates missing options', () => {
  assert.equal(cleanTitle('  标题  '), '标题');
});
