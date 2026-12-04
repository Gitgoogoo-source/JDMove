// 两种同名 SKU 控件可同时出现：精确数量（带单位），以及按数量划分的区间下拉。
import { normSkuLabel, plannedKey } from './sku-attrs.js';
import { rangeOption } from './attr-mapping.js';
import { UNIT_GROUPS } from './attr-numbers.js';
import { toHalfWidth } from './text.js';

// 同一模板的数值和区间共用一列时，表里保留能反推出区间的精确数量。
export const isExactTotal = (attr) => attr.title === '总净含量' && attr.kind === 'numbers';
export const isExactQuantity = (attr) => attr?.kind === 'numbers' || (attr?.kind === 'input' && Boolean(attr?.suffix));

const DUAL_NET_SUFFIX_RE = /^(?:mL\/g|g\/mL)$/i;
const fixedQuantity = (attr) => attr.kind === 'input' && (
  (attr.title === '销售规格' && attr.suffix === '块')
  || (attr.title === '总净含量' && (/^(?:g|mL)$/i.test(attr.suffix) || DUAL_NET_SUFFIX_RE.test(attr.suffix)))
);
const singleSegmentNumbers = (attr) => attr.kind === 'numbers' && attr.segments?.length === 1 && Boolean(attr.segments[0]?.units?.length);
const PACK_LABEL = '包装规格';
// 这 4 项有专门的清单/净含量严格校验，不从规格零散单位直接兜底
const STRICT_PARAM_TITLES = new Set(['总净含量', '单件净含量', '包装规格', '保质期']);
// 目标控件可选单位找不到精确匹配时的纸品/包装数量近义单位映射
export const COUNT_UNIT_FALLBACKS = Object.freeze({
  片: ['张', '条'],
  抽: ['片', '张'],
  包: ['提', '袋'],
});
// 下拉选项全部使用同一计数单位时（层数、抽数、单包抽数、单包片数），缺参数可从规格取对应单位
const SPEC_SELECT_UNITS = ['层', '抽', '片'];
const SELECT_UNIT_RE = new RegExp(`(${SPEC_SELECT_UNITS.join('|')})(?:及?(?:以上|以下))?$`);
const NUMBER_WITH_UNIT_RE = /^(\d+(?:\.\d+)?|\.\d+)\s*([a-z\u4e00-\u9fff]*(?:\/[a-z\u4e00-\u9fff]+)?)$/i;
const BOUND_LABEL_RE = /^(?:[<>≤≥]=?\s*(\d+(?:\.\d+)?)\s*([a-z\u4e00-\u9fff]*)|(\d+(?:\.\d+)?)\s*([a-z\u4e00-\u9fff]+?)及?(?:以上|以下))$/i;

/**
 * 从规格拆出的单位表里按优先级找允许的单位（先精确匹配，再走纸品近义单位兜底）
 * @param {Record<string, string>|undefined} units
 * @param {string[]|undefined} allowedUnits
 * @returns {{amount: string, unit: string}|null}
 */
export function unitFromSpec(units, allowedUnits) {
  if (!units || !allowedUnits?.length) return null;
  for (const unit of allowedUnits) {
    if (units[unit] != null) return { amount: units[unit], unit };
  }
  for (const unit of allowedUnits) {
    for (const alt of COUNT_UNIT_FALLBACKS[unit] ?? []) {
      if (units[alt] != null) return { amount: units[alt], unit };
    }
  }
  return null;
}

function selectCountUnit(options) {
  const labels = (options ?? []).map((o) => toHalfWidth(o?.label ?? '').trim()).filter(Boolean);
  if (!labels.length) return '';
  const units = new Set(labels.map((l) => SELECT_UNIT_RE.exec(l)?.[1] ?? ''));
  return units.size === 1 ? [...units][0] : '';
}

export function skuQuantityKey(attr, values) {
  return fixedQuantity(attr) || (attr.kind === 'numbers' && attr.title === PACK_LABEL)
    ? Object.keys(values ?? {}).find((key) => normSkuLabel(key) === normSkuLabel(attr.title))
    : plannedKey(attr.title, values);
}

function selectQuantityValue(attr, raw, units) {
  const options = attr.options ?? [];
  const selectUnit = selectCountUnit(options);
  if (raw == null) {
    if (!selectUnit || STRICT_PARAM_TITLES.has(attr.title) || attr.title.startsWith('总')) return undefined;
    const hit = unitFromSpec(units, [selectUnit]);
    if (!hit) return undefined;
    const candidate = `${hit.amount}${hit.unit}`;
    const exact = options.find((o) => toHalfWidth(o.label).trim() === candidate);
    if (exact) return exact.label;
    const range = rangeOption(options, candidate);
    return range ? range.label : undefined;
  }
  const text = toHalfWidth(raw).trim();
  const exact = options.find((o) => o.label === text);
  if (exact) return exact.label;
  if (attr.title === '总净含量') {
    const m = NUMBER_WITH_UNIT_RE.exec(text);
    if (!m?.[2]) return '';
    const range = rangeOption(options, `${Number(m[1])}${m[2]}`);
    return range === undefined ? undefined : range?.label ?? '';
  }
  if (selectUnit) {
    const m = NUMBER_WITH_UNIT_RE.exec(text);
    const num = Number(m?.[1]);
    if (Number.isFinite(num) && num > 0) {
      const srcUnit = m[2];
      const targetUnit = !srcUnit || srcUnit === selectUnit || (COUNT_UNIT_FALLBACKS[selectUnit] ?? []).includes(srcUnit) ? selectUnit : srcUnit;
      const normalized = `${num}${targetUnit}`;
      const normExact = options.find((o) => toHalfWidth(o.label).trim() === normalized);
      if (normExact) return normExact.label;
      const range = rangeOption(options, normalized);
      if (range !== undefined) return range?.label ?? '';
    }
    // 跨类目改派时，原类目填过的区间值（如 31401 的“4层及以上”）切到精确选项类目（31404 的 1层..12层）按规格或下界还原
    const bound = BOUND_LABEL_RE.exec(text);
    if (bound) {
      const fromSpec = unitFromSpec(units, [selectUnit]);
      const specCandidate = fromSpec ? `${fromSpec.amount}${fromSpec.unit}` : '';
      const specExact = specCandidate && options.find((o) => toHalfWidth(o.label).trim() === specCandidate);
      if (specExact) return specExact.label;
      const boundNum = Number(bound[1] ?? bound[3]);
      const boundUnit = bound[2] ?? bound[4] ?? '';
      if (Number.isFinite(boundNum) && boundNum > 0 && (!boundUnit || boundUnit === selectUnit || (COUNT_UNIT_FALLBACKS[selectUnit] ?? []).includes(boundUnit))) {
        const boundExact = options.find((o) => toHalfWidth(o.label).trim() === `${boundNum}${selectUnit}`);
        if (boundExact) return boundExact.label;
      }
    }
  }
  const range = rangeOption(options, text);
  return range === undefined ? undefined : range?.label ?? '';
}

/** undefined 沿用普通控件规则，空串表示有此控件但该值不能填写。 */
export function skuQuantityValue(attr, raw, units = {}) {
  if (attr.kind === 'select') return selectQuantityValue(attr, raw, units);
  const fixed = fixedQuantity(attr);
  const single = singleSegmentNumbers(attr);
  if (!fixed && !single) return undefined;
  const strict = fixed || STRICT_PARAM_TITLES.has(attr.title);
  const dualNet = fixed && DUAL_NET_SUFFIX_RE.test(attr.suffix);
  const allowed = fixed ? (dualNet ? ['mL', 'g'] : [attr.suffix]) : attr.segments[0].units;
  if (raw == null) {
    if (fixed) return '';
    if (strict) return undefined;
    const hit = unitFromSpec(units, allowed);
    return hit ? `${hit.amount}${hit.unit}` : undefined;
  }
  const text = toHalfWidth(raw).trim();
  const m = NUMBER_WITH_UNIT_RE.exec(text);
  const amount = Number(m?.[1]);
  if (!Number.isFinite(amount) || amount <= 0) return '';
  if (attr.title === PACK_LABEL && !Number.isSafeInteger(amount)) return '';
  if (fixed && attr.title === '销售规格') {
    return Number.isSafeInteger(amount) && (!m[2] || m[2] === attr.suffix) ? amount + attr.suffix : '';
  }
  // 手动填写纯数字时沿用模板的首选单位（非严格项可结合规格里同数值的单位）；带单位的值必须相符、可换算或属近义计数单位。
  const from = m[2].toLowerCase();
  if (!from) {
    const inferred = !strict ? allowed.find((u) => units?.[u] != null && Number(units[u]) === amount) : null;
    return `${amount}${inferred || (dualNet ? attr.suffix : allowed[0])}`;
  }
  if (dualNet && from === attr.suffix.toLowerCase()) return `${amount}${attr.suffix}`;
  const exact = allowed.find((u) => u.toLowerCase() === from);
  if (exact) return `${amount}${exact}`;
  const group = UNIT_GROUPS.find((g) => from in g);
  const to = group && allowed.find((u) => u.toLowerCase() in group);
  if (to) return Number(((amount * group[from]) / group[to.toLowerCase()]).toFixed(6)) + to;
  if (!strict) {
    const alias = allowed.find((u) => (COUNT_UNIT_FALLBACKS[u] ?? []).includes(m[2]));
    if (alias) return `${amount}${alias}`;
  }
  return '';
}

/** 按控件类型分开，同一标题的区间下拉不会覆盖精确数值。 */
export function skuQuantityFields(attrs, values, units = {}) {
  const fields = { select: {}, numbers: {} };
  for (const attr of attrs) {
    const key = skuQuantityKey(attr, values);
    const value = skuQuantityValue(attr, key == null ? null : values[key], units);
    if (value !== undefined) fields[attr.kind === 'select' ? 'select' : 'numbers'][attr.title] = value;
  }
  return fields;
}
