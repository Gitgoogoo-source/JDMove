// 发布前检查里的属性（纯函数）：上架模板的商品属性、SKU属性，每一项发布时会填什么、从哪来、缺不缺。
// 商品属性用发布流程同一套匹配（buildPropPlan 的结果）；SKU属性在发布页的抽屉里按标签名取值，
// 这里照抄抽屉脚本（src/inject/backend-vc-drawer.js 的 plannedValue / pickText / 各控件取数）的规则，结果和发布时一致
import { normSkuLabel as norm, plannedKey } from './sku-attrs.js';
import { isExactQuantity, skuQuantityKey, skuQuantityValue, unitFromSpec } from './sku-quantity.js';
import { builtinAttrDefaultsFor, skuFlavorFromSpec } from './vc-plan.js';
import { parseAttrDefaults } from './settings.js';
import { formatNumberParts, numberSegments } from './attr-numbers.js';
import { exactClassification } from './attr-mapping.js';

export { plannedKey };

/** 属性在编辑里的存法：attrOverrides[属性名]；弹窗里的键是 attr:属性名 */
export const ATTR_KEY_PREFIX = 'attr:';
export const attrKey = (title) => `${ATTR_KEY_PREFIX}${title}`;

const NUMBER_RE = /\d+(?:\.\d+)?/g;
const numbersOf = (v) => String(v ?? '').match(NUMBER_RE) ?? [];

/** 下拉选项：文字相同优先，否则互相包含 */
export function pickOption(labels, value) {
  const want = norm(value);
  if (!want) return null;
  return labels.find((l) => norm(l) === want) ?? labels.find((l) => norm(l) && (norm(l).includes(want) || want.includes(norm(l)))) ?? null;
}

const optionLabels = (attr) => (attr.options ?? []).map((o) => String(o.label ?? '')).filter(Boolean);
const exactOption = (labels, value) => labels.find((l) => norm(l) === norm(value));

/** 多段数字（纸张尺寸 长×宽）需要几个数 */
const partsOf = (attr) => Math.max(1, (attr.options ?? []).filter((o) => o.label).length);
const isMultiNumber = (attr) => /MultiInputUnit/i.test(String(attr.type ?? ''));

const ok = (value, from) => ({ value, from, state: 'ok' });
// 有值但填不上：必填的、或者是自己填的算错；选填的采集值对不上选项时发布会跳过，只提醒
const badState = (attr, own) => (attr.required || own ? 'error' : 'warn');
const missing = (attr, note = '') => ({ value: '', from: '', state: attr.required ? 'missing' : 'empty', note });

/** SKU属性：抽屉里每种控件怎么取值（下拉要能对上选项、带单位的输入框只填数字、长×宽要有两个数） */
function skuValue(attr, raw, units) {
  const quantity = skuQuantityValue(attr, raw, units);
  if (quantity !== undefined) {
    if (quantity) return { value: quantity, fromSpec: raw == null };
    if (raw == null) return null;
    // 件数已知但容器未知时，检查表保留该件数并标红，供核对后补单位。
    if (attr.title === '包装规格' && /^\d+件$/.test(raw)) {
      return { value: raw, bad: `清单只标明 ${raw}，请核对包装单位（${attr.segments?.[0]?.units?.join('、') || '见类目选项'}）` };
    }
    return { bad: `“${raw}”与可选单位或区间不匹配` };
  }
  if (isMultiNumber(attr)) {
    const nums = numbersOf(raw);
    if (nums.length >= partsOf(attr)) return { value: nums.slice(0, partsOf(attr)).join(' × ') + (attr.suffix || '') };
    if (raw == null && attr.suffix && units[attr.suffix] != null) return { value: `${units[attr.suffix]}${attr.suffix}`, fromSpec: true };
    return raw == null ? null : { bad: `“${raw}”里要有 ${partsOf(attr)} 个数字` };
  }
  if (attr.kind === 'select' || attr.kind === 'multi') {
    if (raw == null) return null;
    const labels = optionLabels(attr);
    if (attr.kind === 'multi') {
      const exact = exactOption(labels, raw);
      const choices = exact
        ? [exact]
        : String(raw).split(/[\s,，、;；|]+/).filter(Boolean).flatMap((token) => {
            const hit = exactOption(labels, token);
            if (hit) return [hit];
            return token.includes('/') ? token.split('/').map((s) => exactOption(labels, s)).filter(Boolean) : [];
          });
      const hits = [...new Set(choices)].slice(0, attr.maxLength || choices.length);
      return hits.length ? { value: hits.join('、') } : { bad: `“${raw}”不在可选项里` };
    }
    const hit = exactClassification(attr.title) ? exactOption(labels, raw) : pickOption(labels, raw);
    return hit ? { value: hit } : { bad: `“${raw}”不在可选项里` };
  }
  if (attr.suffix) {
    const from = raw ?? unitFromSpec(units, [attr.suffix])?.amount;
    const num = numbersOf(from)[0];
    if (num) return { value: `${num}${attr.suffix}`, fromSpec: raw == null };
    return from == null ? null : { bad: `“${from}”里没有数字` };
  }
  return raw == null || raw === '' ? null : { value: String(raw) };
}

/**
 * SKU属性取值来源，优先级同 skuAttrValueMap：属性覆盖 > 采集参数 > 属性默认值
 * @param {{params?: {name: string, value: string}[]}} product
 * @param {object} edits
 * @param {object} settings
 */
export function skuValueSources(product, edits, settings, attrs = []) {
  const flavor = skuFlavorFromSpec(product, attrs);
  return {
    overrides: edits?.attrOverrides ?? {},
    params: Object.fromEntries((product?.params ?? []).map((p) => [p.name, p.value])),
    defaults: { ...builtinAttrDefaultsFor(product), ...parseAttrDefaults(settings?.attrDefaultsText) },
    fromSpec: flavor ? { 口味: flavor } : {},
  };
}

function sourceLabel(key, sources) {
  if (key in sources.overrides) return '手动填写';
  if (key in sources.params) return `采集参数“${key}”`;
  return !(key in sources.defaults) && Object.hasOwn(sources.fromSpec ?? {}, key) ? '规格' : '属性默认值';
}

/**
 * @typedef {{key: string, id: string, title: string, required: boolean, kind: string, options: string[], suffix: string,
 *   own: string, value: string, from: string, state: 'ok'|'guess'|'missing'|'empty'|'error', note: string}} ReviewAttr
 *   key：applyReviewValue 用的键（attr:属性名）；id：同一模板里唯一（标题可能重名）；value：发布时会填的值；
 *   state：ok 能填上 / guess 按推断填（请核对）/ missing 必填但没有值 / empty 选填没有值 /
 *   error 必填（或自己填的）有值但填不上 / warn 选填的采集值填不上（发布时跳过）
 */

/**
 * SKU属性：发布页 SKU属性抽屉会填什么
 * @param {object[]} attrs vcTemplateSkuAttrs(template)
 * @param {{sources: ReturnType<typeof skuValueSources>, units: Record<string, string>, upcValues?: Record<string, string>}} ctx
 *   units：规格里按单位拆出的数量（plan.skuAttrUnits）；upcValues：UPC 相关标签的值
 * @returns {ReviewAttr[]}
 */
export function reviewSkuAttrs(attrs, { sources, units = {}, upcValues = {} }) {
  const merged = { ...sources.fromSpec, ...sources.defaults, ...sources.params, ...sources.overrides, ...upcValues };
  return attrs.map((attr) => {
    const key = skuQuantityKey(attr, merged);
    const raw = key == null ? null : merged[key];
    const got = skuValue(attr, raw, units);
    const base = { key: attrKey(attr.title), id: `sku:${attr.field}`, title: attr.title, required: attr.required, kind: attr.kind, options: optionLabels(attr), suffix: attr.suffix, own: String(sources.overrides[attr.title] ?? '') };
    if (!got) return { ...base, ...missing(attr, attr.required ? '源商品没有这个参数' : '') };
    const exactSame = attrs.find((a) => a !== attr && a.title === attr.title && isExactQuantity(a));
    if (got.bad && exactSame && attr.kind === 'select' && !attr.required && skuValue(exactSame, raw, units)?.value) {
      return { ...base, ...missing(attr, `已填写精确${attr.title}`) };
    }
    if (got.bad && !attr.required && !base.own && key && !(key in sources.params)) {
      return { ...base, ...missing(attr) };
    }
    if (got.bad) return { ...base, value: got.value ?? '', from: key ? sourceLabel(key, sources) : '', state: badState(attr, base.own), note: `${got.bad}，发布时填不上` };
    return { ...base, ...ok(got.value, got.fromSpec ? '规格' : sourceLabel(key, sources)), note: '' };
  });
}

const STATUS_FROM = {
  matched: (r) => `采集参数“${r.source}”`,
  derived: (r) => `推断（${r.source}）`,
  default: () => '属性默认值',
  guessed: (r) => `推断（${r.source}）`,
};

function propDisplay(attr, value) {
  if (attr.kind === 'numbers') return formatNumberParts(value);
  const labels = new Map((attr.options ?? []).map((o) => [String(o.value), o.label]));
  const list = Array.isArray(value) ? value : [value];
  return list.map((v) => labels.get(String(v)) ?? String(v)).join('、');
}

/**
 * 商品属性：发布页“商品属性”会填什么（buildPropPlan 的结果，和打开页面前的检查是同一份）
 * @param {object[]} attrs vcTemplateAttrs(template)
 * @param {object[]} report buildPropPlan(attrs, ...).report，和 attrs 一一对应
 * @param {Record<string, string>} overrides 编辑里的属性覆盖
 * @returns {ReviewAttr[]}
 */
export function reviewPropAttrs(attrs, report, overrides = {}) {
  return attrs.map((attr, i) => {
    const r = report[i] ?? {};
    const own = String(overrides[attr.title] ?? '');
    const base = { key: attrKey(attr.title), id: `prop:${attr.field}`, title: attr.title, required: attr.required, kind: attr.kind, options: optionLabels(attr), suffix: attr.suffix, own };
    if (r.value != null) {
      const from = own ? '手动填写' : STATUS_FROM[r.status]?.(r) ?? '';
      return { ...base, value: propDisplay(attr, r.value), from, state: r.status === 'guessed' && !own ? 'guess' : 'ok', note: '' };
    }
    if (attr.type === 'ShopAttrAddress') {
      return { ...base, ...missing(attr, '需在京麦页面选择地区，选填时可留空') };
    }
    if (attr.kind === 'numbers' && r.status === 'unmatched') {
      const need = numberSegments(attr).map((x) => x.name).filter(Boolean).join('×');
      return { ...base, value: '', from: own ? '手动填写' : r.source ? `采集参数“${r.source}”` : '', state: badState(attr, own), note: `“${r.raw}”里要有 ${need || '对应'} 的数字，如 195×133` };
    }
    if (r.status === 'unmatched') return { ...base, value: '', from: r.source ? `采集参数“${r.source}”` : '', state: badState(attr, own), note: `“${r.raw}”不在可选项里，请选择` };
    return { ...base, ...missing(attr, attr.required ? '源商品没有这个参数' : '') };
  });
}

/** 属性要不要算进“缺项”：必填填不上，或者自己填的对不上选项 */
export const attrProblem = (a) => a.state === 'missing' || a.state === 'error';
