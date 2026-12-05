// 源商品参数 -> 目标类目属性 的映射（纯函数）
import { normalizeName, similarity, splitValues, toHalfWidth } from './text.js';
import { UNIT_GROUPS, numberSegments, parseNumberParts } from './attr-numbers.js';

// 同义词组：组内任意名称互相视为同一属性
const SYNONYM_GROUPS = [
  ['产地', '原产地', '生产地', '产地国家', '国家地区', '原产国'],
  ['净含量', '净重', '重量', '商品净重', '容量', '净含量g'],
  ['保质期', '保鲜期', '保质期限'],
  ['包装', '包装形式', '包装方式', '包装类型'],
  ['规格', '包装规格', '产品规格', '商品规格'],
  ['口味', '风味'],
  ['毛重', '商品毛重'],
  ['颜色', '主体颜色', '颜色分类'],
  ['材质', '面料', '主材质', '材料'],
  ['成份', '成分', '配料', '配料表', '主要成分'],
  ['型号', '产品型号', '货号'],
  ['生产许可证号', '生产许可证编号', '食品生产许可证编号', 'sc编号'],
  ['产品执行标准', '产品标准号', '执行标准'],
  ['储存条件', '贮存条件', '储藏方法', '存储方式'],
  ['适用人群', '适用对象'],
  ['国产进口', '国产/进口', '进口/国产', '产地类型'],
  ['纸张尺寸', '尺寸', '产品尺寸', '单片尺寸', '纸巾尺寸', '湿巾尺寸'],
].map((g) => g.map(normalizeName));

const groupOf = (key) => SYNONYM_GROUPS.find((g) => g.includes(key)) ?? null;

const toNumberString = (n) => String(Math.round(n * 1000) / 1000);

/**
 * 把“12个月”“0.252kg”等转换为目标后缀单位下的数值字符串
 * @param {string} raw
 * @param {string} suffix
 */
export function convertInputValue(raw, suffix) {
  const value = toHalfWidth(raw ?? '').trim();
  const unit = String(suffix ?? '').trim().toLowerCase();
  if (!unit) return value;
  const group = UNIT_GROUPS.find((g) => unit in g);
  const m = value.match(/(\d+(?:\.\d+)?)\s*(个月|[a-zA-Z]+|[一-龥]{1,2})?/);
  if (!m) return '';
  const num = Number(m[1]);
  const srcUnit = (m[2] ?? '').toLowerCase();
  if (group && srcUnit in group) return toNumberString((num * group[srcUnit]) / group[unit]);
  return toNumberString(num);
}

/**
 * 在选项中寻找与 value 最匹配的一项
 * @param {{label: string, value: string}[]} options
 * @param {string} value
 */
export function matchOption(options, value) {
  const list = (options ?? []).filter((o) => o && o.label);
  const v = normalizeName(value);
  if (!list.length || !v) return null;
  const exact = list.find((o) => normalizeName(o.label) === v);
  if (exact) return exact;
  // 值里包含选项（“产地：比利时”）取最长的选项；选项包含值（“新日期” -> “新日期：…”）优先以值开头的选项
  const rank = (l) => (v.includes(l) ? 0 : l.startsWith(v) ? 1 : 2);
  const contained = list
    .filter((o) => {
      const l = normalizeName(o.label);
      return l && (v.includes(l) || (v.length >= 2 && l.includes(v)));
    })
    .sort((a, b) => {
      const la = normalizeName(a.label);
      const lb = normalizeName(b.label);
      return rank(la) - rank(lb) || (rank(la) === 0 ? lb.length - la.length : la.length - lb.length);
    });
  if (contained.length) return contained[0];
  for (const piece of splitValues(value)) {
    const hit = list.find((o) => normalizeName(o.label) === normalizeName(piece));
    if (hit) return hit;
  }
  let best = null;
  let bestScore = 0.5;
  for (const o of list) {
    const s = similarity(o.label, value);
    if (s >= bestScore) {
      best = o;
      bestScore = s;
    }
  }
  return best;
}

const NUM_PATTERN = '(\\d+(?:\\.\\d+)?)';
const COUNT_UNITS = ['层', '抽', '片', '张', '节', '包', '卷', '条'];
const RANGE_UNIT_GROUPS = [...UNIT_GROUPS, ...COUNT_UNITS.map((u) => ({ [u]: 1 }))];
const AMOUNT_UNIT_PATTERN = `(mg|毫克|kg|千克|公斤|g|克|斤|ml|毫升|l|升|${COUNT_UNITS.join('|')})`;
const BETWEEN_RE = new RegExp(`^${NUM_PATTERN}${AMOUNT_UNIT_PATTERN}?[-~～至到]${NUM_PATTERN}${AMOUNT_UNIT_PATTERN}$`);
const BOUND_RE = new RegExp(`^(<=|>=|[<>≤≥])${NUM_PATTERN}${AMOUNT_UNIT_PATTERN}$`);
const OPEN_ENDED_RE = new RegExp(`^${NUM_PATTERN}${AMOUNT_UNIT_PATTERN}及?(以上|以下)$`);
const EXACT_POINT_RE = new RegExp(`^${NUM_PATTERN}${AMOUNT_UNIT_PATTERN}$`);
const AMOUNT_RE = new RegExp(`${NUM_PATTERN}\\s*${AMOUNT_UNIT_PATTERN}(?![a-z])`);
// 少于这么多个区间选项时不当成区间属性，按普通选项匹配
const MIN_RANGE_OPTIONS = 2;

function amountOf(num, unit) {
  const group = RANGE_UNIT_GROUPS.find((g) => unit in g);
  return { group, amount: Number(num) * group[unit] };
}

/** 选项文字表示的数量区间（0-200g、1kg以上、≤50抽、4层及以上）；不是区间时返回 null */
function optionRange(label, sourceGroup) {
  // 京麦日化类目的 mL(g) 同时接受容量和重量，按源数据的计量维度匹配。
  const text = toHalfWidth(label).toLowerCase().replace(/\s+/g, '').replace(/ml\(g\)/g, sourceGroup && 'g' in sourceGroup ? 'g' : 'ml');
  const between = text.match(BETWEEN_RE);
  if (between) {
    const [, low, lowUnit, high, highUnit] = between;
    const top = amountOf(high, highUnit);
    return { group: top.group, min: amountOf(low, lowUnit ?? highUnit).amount, max: top.amount };
  }
  const bound = text.match(BOUND_RE);
  if (bound) {
    const { group, amount } = amountOf(bound[2], bound[3]);
    if (bound[1] === '>') return { group, min: amount, max: Infinity, exclusiveMin: true };
    if (bound[1] === '>=' || bound[1] === '≥') return { group, min: amount, max: Infinity };
    if (bound[1] === '<') return { group, min: 0, max: amount, exclusiveMax: true };
    return { group, min: 0, max: amount };
  }
  const open = text.match(OPEN_ENDED_RE);
  if (!open) return null;
  const { group, amount } = amountOf(open[1], open[2]);
  return open[3] === '以上' ? { group, min: amount, max: Infinity } : { group, min: 0, max: amount };
}

/**
 * 选项是数量区间时，按数值找 raw 所在的区间。不用相似度匹配：700g 和 201-500g 文字相近，但数量不对
 * @returns {{label: string, value: string}|null|undefined} 选项不是区间时为 undefined；是区间但落不进任何一个时为 null
 */
export function rangeOption(options, raw) {
  const m = toHalfWidth(raw ?? '').toLowerCase().match(AMOUNT_RE);
  const { group, amount } = m ? amountOf(m[1], m[2]) : {};
  const ranged = options.map((option) => ({ option, range: optionRange(option.label, group) })).filter((x) => x.range);
  const exacts = options.map((option) => {
    const hit = toHalfWidth(option.label).toLowerCase().replace(/\s+/g, '').match(EXACT_POINT_RE);
    if (!hit) return null;
    const a = amountOf(hit[1], hit[2]);
    return { option, range: { group: a.group, min: a.amount, max: a.amount } };
  }).filter(Boolean);
  const hasMixedRange = ranged.length >= 1 && ranged.some((r) => exacts.some((e) => e.range.group === r.range.group));
  if (ranged.length < MIN_RANGE_OPTIONS && !hasMixedRange) return undefined;
  if (!m) return null;
  const hit = [...exacts, ...ranged].find(({ range }) => range.group === group
    && (range.exclusiveMin ? amount > range.min : amount >= range.min)
    && (range.exclusiveMax ? amount < range.max : amount <= range.max));
  return hit ? hit.option : null;
}

function sourcePairs(product) {
  const pairs = (product?.params ?? []).map((p) => ({ name: p.name, value: p.value }));
  if (product?.brand?.name) pairs.push({ name: '品牌', value: product.brand.name });
  return pairs;
}

/**
 * 为目标属性名寻找源参数值
 * @returns {{value: string, from: string} | null}
 */
export function findSourceValue(title, product) {
  const key = normalizeName(title);
  const group = groupOf(key);
  let best = null;
  let bestScore = 0;
  for (const p of sourcePairs(product)) {
    const name = normalizeName(p.name);
    let score = 0;
    if (name === key) score = 3;
    else if (group && group.includes(name)) score = 2;
    else if (key.length >= 2 && name.length >= 2 && (name.includes(key) || key.includes(name))) score = 1;
    if (score > bestScore) {
      best = { value: p.value, from: p.name };
      bestScore = score;
    }
  }
  return best;
}

const QUANTITY_RE = /(\d+(?:\.\d+)?)\s*(kg|千克|公斤|mg|毫克|g|克|ml|毫升|l|升)(?![a-z])/i;
const QUANTITY_KEYS = new Set(['净含量', '规格', '重量', '净重', '容量'].map(normalizeName));

// 从规格值或标题里找“480g / 1.5L”这样的量词
function deriveQuantity(product) {
  const texts = [...(product?.saleDims ?? []).flatMap((d) => d.values ?? []), product?.title ?? ''];
  for (const t of texts) {
    const m = String(t).match(QUANTITY_RE);
    if (m) return { value: `${m[1]}${m[2]}`, from: `规格/标题(${t})` };
  }
  return null;
}

function deriveValue(title, product) {
  if (QUANTITY_KEYS.has(normalizeName(title))) return deriveQuantity(product);
  if (normalizeName(title) !== '国产进口') return null;
  const origin = findSourceValue('产地', product);
  if (!origin) return null;
  const domestic = /中国|大陆|内地|[省市县]/.test(origin.value) && !/香港|澳门|台湾/.test(origin.value);
  return { value: domestic ? '国产' : '进口', from: `产地(${origin.value})` };
}

// 包装/销售单位：源值或标题里的容器词（桶装、6袋装、礼盒、组合装…）按相近程度依次尝试目标选项
const CONTAINER_PREFS = {
  礼盒: ['礼盒', '盒'],
  礼包: ['礼包', '袋', '包', '礼盒', '盒'],
  组合: ['组合', '组', '套'],
  混合: ['组合', '混合', '组', '套'],
  桶: ['桶', '罐', '瓶'],
  罐: ['罐', '桶', '瓶'],
  听: ['听', '罐', '瓶'],
  碗: ['碗', '罐', '盒'],
  瓶: ['瓶', '罐'],
  盒: ['盒', '礼盒'],
  袋: ['袋', '包'],
  包: ['包', '袋'],
  箱: ['箱', '件'],
  条: ['条'],
  块: ['块'],
  板: ['板'],
  支: ['支'],
  组: ['组'],
};
// 长词在前，“礼盒装”认作礼盒而不是盒，“组合装”认作组合而不是组
const CONTAINER_WORDS = Object.keys(CONTAINER_PREFS).sort((a, b) => b.length - a.length).join('|');
const PACKED_RE = new RegExp(`(${CONTAINER_WORDS})装`, 'g');
const COUNTED_RE = new RegExp(`\\d+\\s*(${CONTAINER_WORDS})`, 'g');
const ANY_CONTAINER_RE = new RegExp(`(${CONTAINER_WORDS})`, 'g');
// “礼盒/礼包”本身就是包装形式，标题里不带“装”字也算（“童趣礼盒330g”“零食大礼包”）
const GIFT_RE = /(礼盒|礼包)/g;
const CONTAINER_ATTRS = new Set(['包装', '包装形式', '包装方式', '包装类型', '销售单位'].map(normalizeName));
const OTHER_LABELS = new Set(['其它', '其他']);
const IMPORT_HINT_RE = /进口|原装/;

/** 找出文本里的全部容器词，“X装” > 礼盒/礼包 > “数字+X”；标题只认这几种写法，包装字段本身可以宽松匹配 */
function containersIn(text, loose = false) {
  const s = String(text ?? '');
  const patterns = [PACKED_RE, GIFT_RE, COUNTED_RE, ...(loose ? [ANY_CONTAINER_RE] : [])];
  return [...new Set(patterns.flatMap((re) => [...s.matchAll(re)].map((m) => m[1])))];
}

const containerIn = (text, loose = false) => containersIn(text, loose)[0] ?? null;

function containerOption(options, container) {
  for (const c of CONTAINER_PREFS[container] ?? []) {
    const hit = options.find((o) => [c, `${c}装`].includes(normalizeName(o.label)));
    if (hit) return hit;
  }
  return null;
}

const otherOption = (options) => options.find((o) => OTHER_LABELS.has(normalizeName(o.label))) ?? null;

// 包装、销售单位共用：先看源参数里的包装形式，再看标题、规格值，最后看类目名（“饼干礼盒/礼包”）。
// 返回全部候选，第一个在目标选项里找不到对应项时（类目没有“组合装”）再试下一个
function guessContainers(product) {
  const pkg = findSourceValue('包装', product);
  const texts = [
    pkg && { text: pkg.value, loose: true, from: `${pkg.from}(${pkg.value})` },
    { text: product?.title, loose: false, from: '标题' },
    ...(product?.saleDims ?? []).flatMap((d) => d.values ?? []).map((v) => ({ text: v, loose: false, from: `规格(${v})` })),
    product?.leafCategory && { text: product.leafCategory, loose: false, from: `类目(${product.leafCategory})` },
  ].filter(Boolean);
  return texts
    .flatMap(({ text, loose, from }) => containersIn(text, loose).map((value) => ({ value, from })))
    .filter((c, i, all) => all.findIndex((x) => x.value === c.value) === i);
}

/** 源页面没有产地时，优先用标题或参数里明确出现的国家。只有必填产地才沿用国产兜底。 */
function guessOrigin(attr, product) {
  if (!product?.title) return null;
  const text = [product.title, product.brand?.name, ...(product.params ?? []).map((p) => p.value)].join(' ');
  const country = (attr.options ?? []).find((o) => o.label.length >= 2 && !OTHER_LABELS.has(o.label) && text.includes(o.label));
  if (country) return { value: country.label, from: `标题/参数(${country.label})` };
  if (!attr.required || IMPORT_HINT_RE.test(text)) return null;
  return { value: '中国大陆', from: '源页面无产地，按国产处理' };
}

// 兜底推断：只在源数据和用户默认值都没有时使用；按可信度排好的候选列表
function guessValues(attr, product) {
  const key = normalizeName(attr.title);
  if (CONTAINER_ATTRS.has(key)) return guessContainers(product);
  if (groupOf(key)?.includes(normalizeName('产地'))) return [guessOrigin(attr, product)].filter(Boolean);
  return [];
}

export const exactClassification = (title) => /^是否(?:特殊化妆品|儿童化妆品|消字号商品)$/.test(title);

function convertSelect(attr, raw, lenient) {
  const options = attr.options ?? [];
  if (exactClassification(attr.title)) {
    return options.find((o) => normalizeName(o.label) === normalizeName(raw))?.value ?? null;
  }
  const range = rangeOption(options, raw);
  if (range !== undefined) {
    const exact = options.find((o) => normalizeName(o.label) === normalizeName(raw));
    const picked = exact ?? range ?? (lenient ? otherOption(options) : null);
    return picked ? picked.value : null;
  }
  const hit =
    matchOption(options, raw) ??
    (CONTAINER_ATTRS.has(normalizeName(attr.title)) ? containerOption(options, containerIn(raw, true)) : null) ??
    (lenient ? otherOption(options) : null);
  return hit ? hit.value : null;
}

const MULTI_COARSE_SEP = /[,，、;；|]+/;

function matchMulti(options, raw, maxLength = 0) {
  const list = (options ?? []).filter((o) => o && o.label);
  const text = String(raw ?? '').trim();
  if (!list.length || !text) return null;
  const exact = (s) => list.find((o) => normalizeName(o.label) === normalizeName(s)) ?? null;
  const whole = exact(text);
  if (whole) return [whole.value];
  const values = [];
  for (const chunk of text.split(MULTI_COARSE_SEP).map((s) => s.trim()).filter(Boolean)) {
    const chunkExact = exact(chunk);
    if (chunkExact) {
      values.push(chunkExact.value);
      continue;
    }
    for (const token of chunk.split(/\s+/).filter(Boolean)) {
      const hit = exact(token) ?? (!token.includes('/') ? matchOption(list, token) : null);
      if (hit) {
        values.push(hit.value);
        continue;
      }
      if (token.includes('/')) {
        const subHits = token.split('/').map((p) => p.trim()).filter(Boolean).map((p) => matchOption(list, p)).filter(Boolean);
        if (subHits.length) {
          values.push(...subHits.map((o) => o.value));
          continue;
        }
      }
      const fallback = matchOption(list, token);
      if (fallback) values.push(fallback.value);
    }
  }
  const unique = [...new Set(values)];
  if (!unique.length) return null;
  return maxLength > 0 ? unique.slice(0, maxLength) : unique;
}

/**
 * @param {{lenient?: boolean}} [opts] lenient：源数据里确有该属性但选项对不上时，退到“其它”
 */
function convertForAttr(attr, raw, { lenient = false } = {}) {
  // 产地级联选择器保存地区路径，页面上无法识别直接写入的国家名。
  if (attr.type === 'ShopAttrAddress') return null;
  if (attr.kind === 'select') return convertSelect(attr, raw, lenient);
  if (attr.kind === 'numbers') return parseNumberParts(raw, numberSegments(attr));
  if (attr.kind === 'multi') return matchMulti(attr.options, raw, attr.maxLength);
  const text = convertInputValue(raw, attr.suffix);
  if (!text) return null;
  return attr.maxLength > 0 ? text.slice(0, attr.maxLength) : text;
}

function optionLabel(attr, value) {
  if (attr.kind !== 'select') return null;
  return (attr.options ?? []).find((o) => o.value === value)?.label ?? null;
}

// 取值顺序：源参数 > 可靠推断（净含量、国产/进口）> 用户默认值 > 兜底推断（包装、销售单位、产地）
function planAttr(attr, product, fallback) {
  const found = findSourceValue(attr.title, product);
  const derived = found ? null : deriveValue(attr.title, product);
  const guessed = found ? [] : guessValues(attr, product);
  const steps = [
    found && { ...found, status: 'matched', lenient: true },
    derived && { ...derived, status: 'derived' },
    fallback != null && fallback !== '' && { value: fallback, from: '属性默认值', status: 'default' },
    ...guessed.map((g) => ({ ...g, status: 'guessed' })),
  ].filter(Boolean);
  for (const step of steps) {
    const value = convertForAttr(attr, step.value, step);
    if (value != null) return { status: step.status, source: step.from, raw: step.value, value, label: optionLabel(attr, value) };
  }
  const source = found ?? derived;
  return { status: source ? 'unmatched' : 'missing', source: source?.from ?? null, raw: source?.value ?? null, value: null };
}

/**
 * 生成商品属性填写计划
 * @param {Array<{field: string, title: string, kind: 'select'|'multi'|'numbers'|'input', required?: boolean, suffix?: string, maxLength?: number, options: Array<{label: string, value: string}>, segments?: Array<{name: string, units: string[]}>}>} attrs
 *   kind numbers：多段数字（纸张尺寸 长×宽），值为 [{name, unit, value}]
 * @param {object} product 归一化后的商品
 * @param {{defaults?: Record<string, string>}} opts
 */
export function buildPropPlan(attrs, product, opts = {}) {
  const defaults = Object.fromEntries(
    Object.entries(opts.defaults ?? {}).map(([k, v]) => [normalizeName(k), v]),
  );
  const values = {};
  const report = [];
  for (const attr of attrs ?? []) {
    const entry = planAttr(attr, product, defaults[normalizeName(attr.title)]);
    if (entry.value != null) values[attr.field] = entry.value;
    report.push({ field: attr.field, title: attr.title, ...entry });
  }
  const missingRequired = report
    .filter((r, i) => attrs[i].required && r.value == null)
    .map((r) => r.title);
  return { values, report, missingRequired };
}
