// VC 自营发布的填写计划（纯函数）。字段和规则来自 2026-11 在 wares-jdm.jd.com/vcProductPublish 上的走查：
// 品牌在类目页选定、标题不含品牌（前缀由页面加）、市场价/京东价/采购价/采购员/销售员手动填写、
// 包装长宽高和毛重必填、SKU 表只有商品名称/规格/SKU属性/条形码（没有价格库存列）
import { cleanTitle, compactTitleSpaces, DEFAULT_VC_TITLE_RULE, titleLengthError, truncateWeighted, weightedLength } from './title.js';
import { buildPropPlan, convertInputValue, findSourceValue } from './attr-mapping.js';
import { matchCategoryMap } from './category-pick.js';
import { parseAttrDefaults } from './settings.js';
import { publishImagePlan } from './publish-plan.js';
import { DEFAULT_TRANSPARENT_PNG } from './local-layout.js';
import { normalizeUpc, productUpc, skuAttrValueMap } from './sku-attrs.js';
import { mergeFallbackUnits, parseSpecText, quantitiesByUnit } from './vc-spec.js';
import { vcFormEntries, vcWeightKg } from './vc-form-values.js';
import { ERP_LABELS, vcErpCodes } from './vc-erp.js';
import { vcSourceFields } from './vc-source.js';
import { skuQuantityFields } from './sku-quantity.js';
import { vcTemplateAttrs, vcTemplateLimits, vcTemplateSkuAttrs, vcTitleRules } from './vc-templates.js';
import { listingBrandTitle } from './master-sheet.js';

export { vcWeightKg };

// 5 个采集不到、需要手动填写的字段里的 3 个价格（采购员/销售员共用 ERP，单独处理）
export const VC_PRICE_LABELS = { marketPrice: '市场价', jdPrice: '京东价', costPrice: '采购价' };
const DIM_LABELS = { lengthMm: '长', widthMm: '宽', heightMm: '高', weightKg: '毛重' };
// 源商品没有（或是占位值）且编辑里也没填时的包装长宽高（mm）和毛重（kg）
export const DEFAULT_DIMS = Object.freeze({ lengthMm: 100, widthMm: 100, heightMm: 100, weightKg: 0.5 });
const DIM_UNITS = { lengthMm: 'mm', widthMm: 'mm', heightMm: 'mm', weightKg: 'kg' };
const PROMO_RE = /【[^】]*】/g;
// 销售单位：包装形式或规格里出现的容器词
const UNIT_WORDS = ['箱', '提', '包', '袋', '盒', '瓶', '罐', '桶', '支', '卷', '条', '片', '块', '套', '组', '件'];
const DEFAULT_SALE_UNIT = '件';
const PACK_PARAM_NAMES = ['包装形式', '包装', '包装方式'];
// 内置属性默认值：源商品没有该属性时才用；设置里的「属性默认值」和编辑里的属性覆盖优先
export const BUILTIN_ATTR_DEFAULTS = Object.freeze({ 适用场景: '通用', 是否印花: '无印花' });

// 标题明确写了“印花”（且非“无印花”）时，内置默认值优先判“印花”；采集参数/用户设置/属性覆盖仍优先于它
const PRINTED_TITLE_RE = /(?<!无)印花/;
const PACK_SPEC_CONTAINER_RE = /^[1-9]\d*\s*([瓶桶罐袋盒箱])$/;
const PACK_SPEC_SALE_UNIT_RE = /^[1-9]\d*\s*([箱提包袋盒瓶罐桶支卷条块套组])$/;
const SPECIAL_PACK_TITLE_RE = /礼盒|礼包|组合|混合/;
const WHITE_BLEACH_RE = /白漂/;
const NON_WHITE_BLEACH_RE = /彩漂|彩衣|彩色|通用/;

export function builtinAttrDefaultsFor(product) {
  const title = String(product?.title ?? '');
  const out = {
    ...BUILTIN_ATTR_DEFAULTS,
    ...(PRINTED_TITLE_RE.test(title) ? { 是否印花: '印花' } : {}),
  };
  const packSpec = (product?.params ?? []).find((p) => p?.name === '包装规格')?.value;
  const packContainer = !SPECIAL_PACK_TITLE_RE.test(title) ? String(packSpec ?? '').trim().match(PACK_SPEC_CONTAINER_RE)?.[1] : '';
  if (packContainer) out['包装形式'] = `${packContainer}装`;
  const isBleach = product?.leafCategory === '爆炸盐/校服净/漂白/彩漂' || product?.vc?.cateIds?.at(-1) === '22280';
  if (isBleach && WHITE_BLEACH_RE.test(title) && !NON_WHITE_BLEACH_RE.test(title)) {
    out['适用衣物颜色'] = '白色';
  }
  return out;
}

const positive = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const isId = (v) => /^\d+$/.test(String(v ?? '')) && Number(v) > 0;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 品牌名的各种写法：维达（Vinda）→ 维达（Vinda）、维达(Vinda)、Vinda、维达 */
function brandVariants(brandName) {
  const full = String(brandName ?? '').trim();
  if (!full) return [];
  const m = full.match(/^(.*?)[（(](.*?)[）)]$/);
  const parts = m ? [`${m[1]}（${m[2]}）`, `${m[1]}(${m[2]})`, m[1], m[2]] : [full];
  return [...new Set(parts.map((p) => p.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
}

const MIN_BRAND_CHARS = 2;
const LATIN_START_RE = /^[A-Za-z]/;

/**
 * 去掉标题里的品牌：带括号的完整写法（维达（Vinda））在任何位置都删；
 * 简称（维达、Vinda）只删开头的，英文简称后面还不能紧跟字母（品牌 Pro 不动 Professional），避免误删标题中间同字的词
 */
function stripBrand(text, brandName) {
  const variants = brandVariants(brandName).filter((v) => [...v].length >= MIN_BRAND_CHARS);
  let out = variants.filter((v) => /[（(]/.test(v)).reduce((t, b) => t.replace(new RegExp(escapeRe(b), 'gi'), ' '), text);
  const leading = variants.map((v) => new RegExp(`^${escapeRe(v)}${LATIN_START_RE.test(v) ? '(?![A-Za-z])' : ''}`, 'i'));
  for (let hit = true; hit; ) {
    out = out.trimStart();
    const re = leading.find((r) => r.test(out));
    hit = Boolean(re);
    if (re) out = out.replace(re, ' ');
  }
  return out;
}

/** 去掉【】宣传语和品牌后的标题（不清洗、不截断）：用来判断商品是什么，比如自动选末级类目 */
export const titleWithoutBrand = (raw, brandName) => stripBrand(String(raw ?? '').replace(PROMO_RE, ' '), brandName).trim();

/**
 * VC 标题：去掉【】里的宣传语和品牌，按插件设置与京麦该字段的上限清洗、截断。
 * @param {string} raw
 * @param {string} brandName
 * @param {{removeWords?: string[], prefix?: string, suffix?: string, maxLength?: number}} titleOpts
 * @param {{maxLength: number, distZhChar: boolean}} rule
 */
export function vcTitle(raw, brandName, titleOpts = {}, rule = DEFAULT_VC_TITLE_RULE) {
  const maxLength = Math.min(titleOpts.maxLength ?? rule.maxLength, rule.maxLength);
  return cleanTitle(titleWithoutBrand(raw, brandName), { ...titleOpts, maxLength, distZhChar: rule.distZhChar });
}

export const autoVcTitle = (product, titleOpts, rule) =>
  vcTitle(product?.vc?.titleNoBrand || product?.title, product?.brand?.name, titleOpts, rule);

/** 发布页会补上这个品牌前缀。换品牌且只知道 ID 时，以实际发布页为准。 */
export function vcBrandTitle(product, edits = {}, schema = null) {
  if (typeof schema?.brandTitle === 'string') return schema.brandTitle;
  const source = edits.vc?.brandId && Number(edits.vc.brandId) !== Number(product?.vc?.brandId || product?.brand?.id) ? '' : product?.brand?.name;
  return listingBrandTitle('', edits.brandName || source);
}

/** 手填名称保留原有内容，只去掉京麦将补回的那一份品牌。 */
export function vcManualTitle(text, brandTitle) {
  const name = String(text ?? '').trim();
  if (!brandTitle || !name.startsWith(brandTitle)) return name;
  const rest = name.slice(brandTitle.length);
  return /[A-Za-z]$/.test(brandTitle) && LATIN_START_RE.test(rest) ? name : rest;
}

/**
 * VC 发布页要的末级类目和品牌：类目按 手动指定 > 类目映射 > 源商品主数据；品牌按 编辑里的品牌ID > 源商品
 * @returns {{target: {categoryId: string, cateList: string[], brandId: number, name: string, from: string}} | {error: string}}
 */
export function vcTarget({ product, edits = {}, settings }) {
  const category = vcCategory(product, edits, settings);
  if (!category) return { error: noCategoryError(product) };
  const brandId = [edits.vc?.brandId, product?.vc?.brandId, product?.brand?.id].map(positive).find(Boolean);
  if (!brandId) return { error: noBrandError(product) };
  return { target: { ...category, brandId } };
}

const CATE_EXAMPLE = '如 15901,15902,15908，或用「搜索店铺类目」点选末级类目';

/** 没有类目时的原因：旧数据没采主数据 / 采集时商品页没返回类目（已下架的商品常见） */
function noCategoryError(product) {
  const fill = `在「编辑 → 目标类目 → 类目ID路径」中填写类目ID（${CATE_EXAMPLE}），点「保存」后再发布`;
  if (!product?.vc) return `源商品没有类目ID（之前采集的商品，请重新采集），也可以${fill}`;
  if (product.offShelf) return `源商品已下架（${product.offShelf}），采集时没有读到类目ID，请${fill}`;
  return `采集时没有读到源商品的类目ID，请重新采集，或${fill}`;
}

function noBrandError(product) {
  const name = String(product?.brand?.name ?? '').trim();
  const which = name ? `（源商品品牌：${name}）` : '';
  return `缺少品牌ID${which}：VC 发布页需要先选定已授权品牌，请重新采集，或在「编辑 → VC 自营 → 品牌ID」中填写`;
}

/**
 * 发布用的末级类目：手动指定（edits.cateList）> 类目映射 > 源商品主数据；都没有时为 null
 * @returns {{categoryId: string, cateList: string[], name: string, from: 'manual'|'map'|'source'} | null}
 */
export function vcCategory(product, edits = {}, settings = {}) {
  const pick = (ids, name, from) => {
    const cateList = (ids ?? []).map(String).filter(isId);
    return cateList.length ? { categoryId: cateList.at(-1), cateList, name, from } : null;
  };
  if (edits.cateList?.length) return pick(edits.cateList, edits.cateName || '手动指定', 'manual');
  const mapped = matchCategoryMap(settings?.categoryMap, product?.crumbs);
  if (mapped) return pick(mapped.cateList, mapped.name || mapped.source, 'map');
  return pick(product?.vc?.cateIds, product?.leafCategory || '源商品类目', 'source');
}

/** 编辑里的值优先，没有时用源商品里可信的值（型号可以退到货号；0 和占位值不算，见 vcSourceFields） */
const vcField = (product, edits, key) => {
  const own = edits.vc?.[key];
  if (key === 'model') return String(own ?? '').trim() || vcSourceFields(product).model;
  return positive(own) ?? vcSourceFields(product)[key] ?? DEFAULT_DIMS[key];
};

/** 用了默认值的长宽高/毛重（编辑里和源商品都没有） */
const defaultedDims = (product, edits) =>
  Object.keys(DIM_LABELS).filter((k) => !positive(edits.vc?.[k]) && !vcSourceFields(product)[k]);

const EDIT_HINT = '请在「编辑 → VC 自营」中填写';
const RECOLLECT_HINT = '之前采集的商品请重新采集，或在「编辑」中填写';

/** 源商品为什么没有这些值：旧数据没采主数据 / 主数据里是占位值 / 主数据里就没有（POP 商品常见，重新采集也不会有） */
function missingHint(product) {
  if (!product?.vc) return RECOLLECT_HINT;
  const { placeholders } = vcSourceFields(product);
  if (placeholders.length) return `源商品主数据里是占位值：${placeholders.join('，')}；${EDIT_HINT}`;
  return `源商品主数据里没有（POP 店铺的商品常见），${EDIT_HINT}`;
}

const modelHint = (product) => (product?.vc ? `源商品没有型号和货号，${EDIT_HINT}` : RECOLLECT_HINT);

function priceBlockers(prices) {
  const missing = Object.entries(VC_PRICE_LABELS).filter(([k]) => !prices[k]).map(([, label]) => label);
  if (missing.length) return [`缺少 VC 价格：${missing.join('、')}（这几项采集不到，请在「编辑」中填写）`];
  if (prices.jdPrice > prices.marketPrice) return [`京东价不能高于市场价（京东价 ¥${prices.jdPrice}，市场价 ¥${prices.marketPrice}）`];
  return [];
}

const vcPrices = (edits) => Object.fromEntries(Object.keys(VC_PRICE_LABELS).map((k) => [k, positive(edits.vc?.[k])]));

/** 价格、长宽高、毛重的格式和范围（缺项上面单独报，这里只报写进去页面也会拦的值）；limits：按类目的上下限（上架模板） */
function formatBlockers(product, edits, limits) {
  const logistics = {
    length: vcField(product, edits, 'lengthMm'),
    wide: vcField(product, edits, 'widthMm'),
    height: vcField(product, edits, 'heightMm'),
    weight: vcWeightKg(vcField(product, edits, 'weightKg')),
  };
  return vcFormEntries({ prices: vcPrices(edits), logistics }, limits).errors.filter((e) => !e.startsWith('缺少'));
}

const PROP_BLOCKER_PREFIX = '必填属性未匹配';

/** 属性取值来源：编辑里的属性覆盖 > 源商品参数；默认值：内置 < 设置里的属性默认值 < 属性覆盖 */
function propSource(product, edits, settings) {
  const attrDefaults = { ...builtinAttrDefaultsFor(product), ...parseAttrDefaults(settings.attrDefaultsText) };
  const overrides = edits.attrOverrides ?? {};
  const overrideParams = Object.entries(overrides).map(([name, value]) => ({ name, value }));
  return {
    attrDefaults,
    overrides,
    source: { ...product, params: [...overrideParams, ...(product?.params ?? [])] },
    defaults: { ...attrDefaults, ...overrides },
  };
}

const propBlocker = (missing, where = '') =>
  `${PROP_BLOCKER_PREFIX}${where}：${missing.join('、')}（采集结果没有可匹配的值，请核对商品资料后在「编辑 → 属性覆盖」或设置的「属性默认值」中填写）`;

/** 按上架模板检查必填商品属性（和发布页上的匹配逻辑相同），打开页面之前就拦下 */
function templatePropBlockers(product, edits, settings, template) {
  if (!template) return [];
  const { source, defaults } = propSource(product, edits, settings);
  const { missingRequired } = buildPropPlan(vcTemplateAttrs(template), source, { defaults });
  return missingRequired.length ? [propBlocker(missingRequired, `（上架模板「${template.categoryName}」）`)] : [];
}

/**
 * 打开发布页之前就能判断的缺项，缺了就不打开页面。有上架模板（templates/vc/）时，长宽高/毛重按模板里该类目的上下限检查，
 * 并按模板检查必填商品属性
 * @param {{product: object, edits?: object, settings: object, template?: object|null, schema?: object|null, localImages?: object|null}} input
 */
export function vcPreflight({ product, edits = {}, settings, template = null, schema = null, localImages = null }) {
  const titleRules = vcTitleRules(template, schema?.titleRules);
  const brandTitle = vcBrandTitle(product, edits, schema);
  const requestedName = edits.title?.trim() || '';
  const title = requestedName ? vcManualTitle(requestedName, brandTitle) : autoVcTitle(product, settings.title, titleRules.title);
  const titleError = titleLengthError(title, titleRules.title);
  const specValues = specValuesOf(product);
  const spec = parseSpecText(Object.values(specValues).join(' '));
  const name = requestedName ? title : skuName(title, spec, titleRules.skuName);
  const nameError = titleLengthError(name, titleRules.skuName);
  const { mainImageUrls } = publishImagePlan({ product, edits, settings, localImages });
  const folder = localImages?.dir ? `「${localImages.dir}」` : '该 SKU 的「主图」文件夹';
  const setup = localImages ? '' : '请先设置「存储位置」。';
  const transparentProblem = localImages?.transparentUrl ? '' : localImages?.error
    ? `无法检查该 SKU 的「主图」文件夹。${localImages.error}`
    : `${folder}中没有可用的透明底 PNG。${setup}请添加透图（默认文件名 ${DEFAULT_TRANSPARENT_PNG}）后再发布。`;
  const blockers = [
    ...(edits.titleProblem ? [edits.titleProblem] : []),
    ...(!title ? ['缺少标题'] : titleError ? [`商品标题${titleError}`] : []),
    ...(nameError ? [`SKU 商品名称${nameError}`] : []),
    ...priceBlockers(vcPrices(edits)),
    ...(vcField(product, edits, 'model') ? [] : [`缺少型号（${modelHint(product)}）`]),
    ...(mainImageUrls.length ? [] : [localImages?.mainImageUrls ? '本地主图目录没有可用的白底图' : '缺少主图']),
    ...(transparentProblem ? [transparentProblem] : []),
    ...(product?.detailImages?.length ? [] : ['缺少详情图（采集时没有拿到详情图，请重新采集后再发布）']),
    ...formatBlockers(product, edits, vcTemplateLimits(template)),
    ...templatePropBlockers(product, edits, settings, template),
  ];
  return { blockers, transparentProblem, title, titleRules, brandTitle, requestedName, sku: { name, nameError, spec, specValues } };
}

/** 单规格商品的销售规格键值（如 香型规格: 【99%高纯小苏打】美白清新120g），用于非结构化规格框精确填写 */
function specValuesOf(product) {
  const variants = product?.variants ?? [];
  const current = product?.skuId ? variants.find((v) => String(v?.skuId) === String(product.skuId)) : variants[0];
  const own = current?.values ?? (variants.length === 1 && !variants[0]?.skuId ? variants[0]?.values : null);
  if (own && Object.keys(own).length) return { ...own };
  return Object.fromEntries((product?.vc?.saleAttrs ?? []).filter((a) => a?.name && a?.value).map((a) => [a.name, a.value]));
}

/** 所选规格明确写出一个可选口味时，用该选项补空值。 */
export function skuFlavorFromSpec(product, attrs) {
  const labels = attrs.find((attr) => attr.title === '口味' && attr.kind === 'select')?.options?.map((o) => o.label);
  if (!labels?.length) return '';
  const texts = Object.values(specValuesOf(product)).map(String);
  const hits = new Set(labels.filter((label) => label?.endsWith('味') && label.length > 1 && texts.some((text) => text.includes(label))));
  return hits.size === 1 ? [...hits][0] : '';
}

const squash = (s) => String(s).replace(/\s+/g, '');

/** SKU 商品名称会略过标题里已有的规格，缩短标题后再补上被裁掉的规格。 */
function skuName(title, spec, rule) {
  const specParts = spec.text.replace(PROMO_RE, ' ').replace(/[[\]]/g, ' ').split(/\s+/);
  const tokens = [...new Set([spec.desc, ...specParts].filter(Boolean))];
  const { maxLength, distZhChar } = rule;
  let base = title.replace(/\s+/g, ' ').trim();
  for (;;) {
    const normalized = squash(base);
    const extra = tokens.filter((token) => !normalized.includes(squash(token))).join(' ');
    const name = compactTitleSpaces([base, extra].filter(Boolean).join(' '), rule);
    if (weightedLength(name, distZhChar) <= maxLength) return name;

    const reserved = extra ? weightedLength(extra, distZhChar) + 1 : 0;
    const shorter = truncateWeighted(base, maxLength - reserved, distZhChar).trimEnd();
    // 规格占满上限时交给预检提示，避免裁断数量、尺码或组合规格。
    if (!shorter) return name;
    base = shorter;
  }
}

/** 包装形式：编辑里改过的（发布前检查表 / 编辑弹窗的属性）优先，没改时用源商品参数 */
function packText(product, edits) {
  const own = PACK_PARAM_NAMES.map((n) => String(edits?.attrOverrides?.[n] ?? '').trim()).find(Boolean);
  return own || (PACK_PARAM_NAMES.map((n) => (product?.params ?? []).find((p) => p.name === n)?.value).find(Boolean) ?? '');
}

function inferSaleUnit(product, edits, spec) {
  const pack = packText(product, edits);
  // 取文字里最先出现的容器词：“盒装（含6瓶，整箱发货）”是盒
  const fromPack = UNIT_WORDS.map((u) => [u, pack.indexOf(u)])
    .filter(([, at]) => at >= 0)
    .sort((a, b) => a[1] - b[1])[0]?.[0];
  if (fromPack) return { unit: fromPack, from: `包装形式 ${pack}` };
  const packSpec = String(edits?.attrOverrides?.['包装规格'] ?? (product?.params ?? []).find((p) => p?.name === '包装规格')?.value ?? '').trim();
  const fromPackSpec = packSpec.match(PACK_SPEC_SALE_UNIT_RE)?.[1];
  if (fromPackSpec) return { unit: fromPackSpec, from: `包装规格 ${packSpec}` };
  const fromSpec = spec.quantities.map((q) => q.unit).filter((u) => UNIT_WORDS.includes(u)).at(-1);
  if (fromSpec) return { unit: fromSpec, from: `规格 ${spec.text}` };
  return { unit: DEFAULT_SALE_UNIT, from: '默认' };
}

function shelfLifeDays(source) {
  const found = findSourceValue('保质期', source);
  return found ? positive(convertInputValue(found.value, '天')) : null;
}

/** 品牌的中文名：“维达（Vinda）”→“维达”；只有外文名时原样保留 */
const brandShortName = (name) => String(name ?? '').replace(/[（(][^）)]*[）)]/g, '').trim() || String(name ?? '').trim();

/** 源商品没有包装清单时的默认值：品牌 类目 x1，如“维达 常规抽纸 x1” */
export function defaultPackListing(product) {
  return [brandShortName(product?.brand?.name), product?.leafCategory || '商品', 'x1'].filter(Boolean).join(' ');
}

function logisticsOf(product, edits, settings, source, saleUnit) {
  return {
    length: vcField(product, edits, 'lengthMm'),
    wide: vcField(product, edits, 'widthMm'),
    height: vcField(product, edits, 'heightMm'),
    weight: vcWeightKg(vcField(product, edits, 'weightKg')),
    unit: saleUnit,
    packSpecification: settings.vc.packSpecification,
    packType: settings.vc.packType,
    warranty: product?.vc?.warranty || settings.vc.warranty,
    // 采集到的包装清单优先于设置：设置里的是所有商品共用的一句话
    packListing: String(edits.vc?.packListing ?? '').trim() || product?.packList || settings.packList || defaultPackListing(product),
    sldays: shelfLifeDays(source),
  };
}

function saleUnitWarning(unit) {
  if (unit.fromSettings) return [];
  if (unit.from === '默认') return [`销售单位推断不出来，先填“${unit.unit}”：请在设置的「VC 自营 → 销售单位」中指定`];
  return [`销售单位按推断填写：${unit.unit}（依据：${unit.from}），请核对`];
}

/** 没填的 ERP：两个都没填 / 只缺一个时分别提醒 */
function erpWarning(erp) {
  if (!erp.buyer && !erp.saler) return ['采购员/销售员 ERP 没有填写，沿用页面上的默认值，请核对'];
  const missing = Object.entries(ERP_LABELS).filter(([k]) => !erp[k]).map(([, label]) => label);
  return missing.length ? [`${missing.join('、')} 没有填写，沿用页面上的默认值，请核对`] : [];
}

/** 型号不是从编辑或主数据型号来的（用了货号/参数）时提醒核对 */
function modelWarning(product, edits) {
  if (String(edits.vc?.model ?? '').trim()) return [];
  const { model, modelFrom } = vcSourceFields(product);
  return model && modelFrom !== '型号' ? [`型号用的是源商品的${modelFrom}「${model}」，请核对`] : [];
}

function dimsWarning(product, edits) {
  const keys = defaultedDims(product, edits);
  if (!keys.length) return [];
  const list = keys.map((k) => `${DIM_LABELS[k]} ${DEFAULT_DIMS[k]}${DIM_UNITS[k]}`).join('、');
  return [`包装长宽高/毛重按默认值填写：${list}（${missingHint(product)}），请核对`];
}

function planWarnings({ props, erp, prices, unit, upc, dangerGoods }) {
  const guessed = props.report
    .filter((r) => r.status === 'guessed')
    .map((r) => `属性按推断填写，请核对：${r.title}=${r.label ?? r.raw}（依据：${r.source}）`);
  return [
    ...guessed,
    ...erpWarning(erp),
    ...(prices.costPrice && prices.jdPrice && prices.costPrice >= prices.jdPrice
      ? [`采购价 ¥${prices.costPrice} 不低于京东价 ¥${prices.jdPrice}，毛利为负，请核对`]
      : []),
    ...saleUnitWarning(unit),
    ...(dangerGoods ? ['源商品是危险品：请在发布页核对“危险品”相关选项'] : []),
    ...(upc ? [] : ['没有商品条形码：自营商品入仓需要条形码，请在「编辑 → UPC」中填写']),
  ];
}

/**
 * @param {{product: object, edits?: object, settings: object, schema: {attrs?: object[], skuAttrs?: object[], titleRules?: object}, template?: object|null, localImages?: object|null}} input
 *   schema：发布页上读到的表单结构（属性以它为准）；template：上架模板（长宽高/毛重的上下限）
 */
export function buildVcPublishPlan({ product, edits = {}, settings, schema, template = null, localImages = null }) {
  const pre = vcPreflight({ product, edits, settings, schema, template, localImages });
  const { attrDefaults, overrides, source, defaults } = propSource(product, edits, settings);
  const skuAttrs = schema?.skuAttrs ?? vcTemplateSkuAttrs(template);
  const shelfInSku = skuAttrs.find((attr) => attr.title === '保质期' && attr.kind === 'numbers');
  // 实时模板有时仍在商品属性里声明已下沉的保质期。实际抽屉和页面校验会在识图后检查此项。
  const pageAttrs = (schema?.attrs ?? []).map((attr) => shelfInSku?.field === attr.field && settings.publish.fillSkuAttrs
    ? { ...attr, required: false } : attr);
  const props = buildPropPlan(pageAttrs, source, { defaults });
  const addresses = pageAttrs.filter((attr) => attr.type === 'ShopAttrAddress').flatMap(({ field, title }) => {
    const picked = findSourceValue(title, source);
    return picked?.value ? [{ field, title, value: String(picked.value) }] : [];
  });
  // 属性以发布页上实际读到的为准：模板里的属性检查结果换成页面的
  const blockers = [
    ...pre.blockers.filter((b) => !b.startsWith(PROP_BLOCKER_PREFIX)),
    ...(props.missingRequired.length ? [propBlocker(props.missingRequired)] : []),
  ];
  const { title, titleRules, brandTitle, requestedName, sku } = pre;
  const { spec } = sku;
  const totalBranches = (product?.params ?? []).find((p) => p?.name === '总支数')?.value;
  const skuAttrUnits = mergeFallbackUnits(quantitiesByUnit(spec.quantities), [product?.title, product?.packList, totalBranches]);
  const unit = settings.vc.saleUnit ? { unit: settings.vc.saleUnit, fromSettings: true } : inferSaleUnit(product, edits, spec);
  // 采购员 / 销售员 ERP：编辑里单独填的 > 编辑里共用的 > 设置里的默认 ERP
  const erp = vcErpCodes(edits.vc, settings.vc.erpCode);
  const prices = vcPrices(edits);
  // VC 不用默认 UPC：同一个条码填到所有商品上会被判重码，入仓还要贴码
  const upc = normalizeUpc(edits.upc) || productUpc(product);
  const shortTitle = String(product.vc?.shortTitle ?? '').trim();
  const standardName = vcManualTitle(shortTitle, brandTitle);
  const { mainImageUrls, detailImageUrls } = publishImagePlan({ product, edits, settings, localImages });
  const flavor = skuFlavorFromSpec(product, skuAttrs);
  const skuAttrValues = skuAttrValueMap({
    params: product.params ?? [], defaults: flavor ? { 口味: flavor, ...attrDefaults } : attrDefaults, overrides,
  });
  // 京麦可把商品属性下沉到 SKU 行。旧模板仍可能把保质期记在商品属性里。
  const shelfLife = [...pageAttrs, ...vcTemplateAttrs(template)]
    .find((attr) => attr.title === '保质期' && attr.kind === 'numbers');
  const quantityAttrs = shelfLife && !skuAttrs.some((attr) => attr.title === shelfLife.title)
    ? [...skuAttrs, shelfLife] : skuAttrs;
  const model = vcField(product, edits, 'model');
  const logistics = logisticsOf(product, edits, settings, source, unit.unit);
  const form = vcFormEntries({ model, prices, logistics }, vcTemplateLimits(template));
  // 缺项和价格/长宽高的格式 vcPreflight 已经报过
  const formBlockers = form.errors.filter((e) => !e.startsWith('缺少') && !blockers.includes(e));

  return {
    title,
    titleRules,
    brandTitle,
    requestedName,
    model,
    erp,
    prices,
    logistics,
    // 按页面格式转好的字符串，页面脚本原样写入（不写数字：数字会被保存接口拒收）
    form: form.entries,
    props,
    addresses,
    images: {
      mainImageUrls, detailImageUrls,
      transparentUrl: localImages?.transparentUrl ?? null,
      transparentProblem: pre.transparentProblem,
      aiRecUrl: mainImageUrls[0] ?? null,
      local: Boolean(localImages?.mainImageUrls),
    },
    sku: { ...sku, upc, shortTitle, standardName },
    skuAttrValues,
    skuQuantityFields: skuQuantityFields(quantityAttrs, skuAttrValues, skuAttrUnits),
    // 清单已确定单件，包装单位未知时，用京麦当前行的标准产品匹配结果来补充。
    useRecognizedPack: product.params?.some(({ name, value }) => name === '包装规格' && value === '1件')
      && !Object.hasOwn(overrides, '包装规格')
      && skuAttrs.some((attr) => attr.title === '单件净含量'),
    skuAttrUnits,
    // 源商品的危险品标记（true/false/null）：页面选项结构没走查过，只提醒不填写
    dangerGoods: product.vc?.dangerGoods ?? null,
    warnings: [
      ...modelWarning(product, edits),
      ...dimsWarning(product, edits),
      ...planWarnings({ props, erp, prices, unit, upc, dangerGoods: product.vc?.dangerGoods }),
      ...form.warnings,
    ],
    blockers: [...blockers, ...formBlockers],
  };
}

/**
 * 设置里的“填写完成后”对应 VC 页面上的按钮：一律点“发布商品”（发布后京东才给商品分配 SKU，插件记下它）；
 * 只有“只填写，不发布”时不点按钮
 * @returns {'vc_publish'|null} null = 只填写不发布
 */
export function vcActionLabel(action) {
  if (action === 'none') return null;
  return 'vc_publish';
}
