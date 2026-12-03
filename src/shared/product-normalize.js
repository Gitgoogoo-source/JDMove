// 把页面抓取到的原始数据归一化为统一商品模型（纯函数）
import { normalizeName, toHalfWidth } from './text.js';
import { parsePrice } from './pricing.js';
import { toOriginalImageUrl, jfsPathOf } from './url-utils.js';
import { productUpc } from './sku-attrs.js';
import { isToothpasteProduct, withPackListParams } from './pack-list.js';
import { vcSourceInfo } from './vc-source.js';

const NOISE_PARAMS = new Set(['商品编号', '店铺', '店铺名称'].map(normalizeName));
const SHELF_LIFE_LABELS = new Set(['保质期', '保质期限', '保鲜期']);
const BAD_IMAGE_RE = /blank\.gif|loading|misc\.360buyimg\.com|^data:|\/\/static\.360buyimg\.com/i;

const str = (v) => (v == null ? '' : String(v)).trim();

function cleanDocTitle(docTitle) {
  return str(docTitle)
    .replace(/【行情[^】]*】/g, '')
    .replace(/^【[^】]*】/, '')
    .replace(/[-–—]\s*京东.*$/, '')
    .trim();
}

function dedupeImages(urls) {
  const seen = new Set();
  const out = [];
  for (const raw of urls) {
    const url = toOriginalImageUrl(str(raw));
    if (!url || BAD_IMAGE_RE.test(url)) continue;
    const key = jfsPathOf(url) ?? url;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url);
  }
  return out;
}

function normalizeParams(pairs, { toothpaste } = {}) {
  const seen = new Set();
  const out = [];
  for (const pair of pairs ?? []) {
    const name = str(pair?.[0]).replace(/[：:]$/, '');
    let value = str(pair?.[1]).replace(/\s+/g, ' ');
    const key = normalizeName(name);
    if (toothpaste && COSMETIC_NUMBER_LABELS.has(key)) value = toothpasteFilingValue(value);
    if (!key || !value || NOISE_PARAMS.has(key) || seen.has(key)) continue;
    if (SHELF_LIFE_LABELS.has(key) && /^0+(?:\.0+)?\s*(?:天|日|个月|月|年)?$/.test(toHalfWidth(value))) continue;
    seen.add(key);
    out.push({ name, value });
  }
  return out;
}

// 商品主数据（wareInfoReadMap）里的结构化字段：有些商品的参数列表里没有保质期，但主数据里有 shelf_life（天）
function readMapParams(wareInfo) {
  const days = Number(str(wareInfo?.shelf_life));
  return Number.isInteger(days) && days > 0 ? [['保质期', `${days}天`]] : [];
}

const COSMETIC_TYPE = '是否特殊化妆品';
const CHILD_COSMETIC_TYPE = '是否儿童化妆品';
const REGISTERED_COSMETIC_NAME = normalizeName('产品（注册/备案）名称');
const COSMETIC_NUMBER_LABELS = new Set([
  '批准文号/备案编号', '批准文号', '备案编号', '化妆品备案编号', '化妆品注册证编号', '化妆品注册证号',
].map(normalizeName));
// 国家药监局的化妆品与牙膏备案/注册编号规则。生产许可证号和新原料编号不表示成品类别。
const PROVINCES = '京津冀晋蒙辽吉黑沪苏浙皖闽赣鲁豫鄂湘粤桂琼渝川贵云藏陕甘青宁新';
const TOOTHPASTE_FILING_PATTERN = `(?:[${PROVINCES}]国牙膏网?备字|国牙膏网?备[进制]字(?:\\s*\\([^()]+\\))?)\\s*\\d{10}(?!\\d)`;
const TOOTHPASTE_FILING_NUMBER = new RegExp(TOOTHPASTE_FILING_PATTERN, 'g');
const ORDINARY_COSMETIC_NUMBER = new RegExp(
  `[${PROVINCES}]G妆网备字\\d{10}(?!\\d)|国妆网?备[进制]字(?:\\([^()]+\\))?\\d{10}(?!\\d)|${TOOTHPASTE_FILING_PATTERN}`, 'i',
);
const SPECIAL_COSMETIC_NUMBER = /国妆特(?:进|制)?字[GHJ]?\d{8,10}(?!\d)/i;

function toothpasteFilingValue(value) {
  const numbers = toHalfWidth(value).match(TOOTHPASTE_FILING_NUMBER) ?? [];
  return [...new Set(numbers.map((number) => number.replace(/\s+/g, '')))].join(' ');
}

function childCosmeticParam(params, numbers) {
  if (params.some((p) => normalizeName(p?.name) === CHILD_COSMETIC_TYPE)) return null;
  const registeredName = params.find((p) => normalizeName(p?.name) === REGISTERED_COSMETIC_NAME)?.value;
  const age = params.find((p) => normalizeName(p?.name) === '适用年龄')?.value;
  const cosmetic = numbers.some((number) => !number.includes('牙膏') && (ORDINARY_COSMETIC_NUMBER.test(number) || SPECIAL_COSMETIC_NUMBER.test(number)));
  // 备案名称和适用年龄都要指向儿童，仅靠营销标题或类目不能确定。
  const childAge = /^(?:(?:[0-9]|1[0-2])\s*岁|婴幼儿|新生儿|儿童)/.test(String(age ?? ''));
  return cosmetic && /婴幼儿|婴儿|婴童|儿童/.test(String(registeredName ?? '')) && childAge
    ? { name: CHILD_COSMETIC_TYPE, value: '儿童化妆品' }
    : null;
}

export function withCollectedParams(product) {
  const enriched = withPackListParams(product);
  const params = enriched?.params;
  if (!Array.isArray(params)) return enriched;
  const sku = str(enriched.skuId);
  // 部分京东商品把 SKU 编号当作登记证号的占位值。
  const toothpaste = isToothpasteProduct(enriched);
  let next = params.flatMap((p) => {
    const name = normalizeName(p?.name);
    if (name === '农药登记证号' && sku && toHalfWidth(p.value).trim() === sku) return [];
    if (!toothpaste || !COSMETIC_NUMBER_LABELS.has(name)) return [p];
    const value = toothpasteFilingValue(p.value);
    return value ? [value === p.value ? p : { ...p, value }] : [];
  });
  if (next.length === params.length && next.every((p, i) => p === params[i])) next = params;
  const type = next.find((p) => normalizeName(p?.name) === COSMETIC_TYPE);
  const current = str(type?.value);
  const numbers = next.filter((p) => COSMETIC_NUMBER_LABELS.has(normalizeName(p?.name))).map((p) => toHalfWidth(p.value).replace(/\s+/g, ''));
  const ordinary = numbers.some((value) => ORDINARY_COSMETIC_NUMBER.test(value));
  const special = numbers.some((value) => SPECIAL_COSMETIC_NUMBER.test(value));
  // 京东商品页有时写“非妆字号”，京麦只接受“非特殊化妆品”。用普通化妆品备案号确认后再换成后者。
  if (ordinary !== special && (!current || (current === '非妆字号' && ordinary))) {
    const value = { name: COSMETIC_TYPE, value: special ? '特殊化妆品' : '非特殊化妆品' };
    next = type ? next.map((p) => p === type ? value : p) : [...next, value];
  }
  const child = childCosmeticParam(next, numbers);
  if (child) next = [...next, child];
  return next === params ? enriched : { ...enriched, params: next };
}

function fromColorSize(colorSize) {
  const list = Array.isArray(colorSize) ? colorSize.filter((x) => x && x.skuId != null) : [];
  if (list.length === 0) return null;
  const dimNames = [...new Set(list.flatMap((x) => Object.keys(x).filter((k) => k !== 'skuId')))];
  const saleDims = dimNames.map((name) => ({
    name,
    values: [...new Set(list.map((x) => str(x[name])).filter(Boolean))],
  }));
  const variants = list.map((x) => ({
    skuId: String(x.skuId),
    values: Object.fromEntries(dimNames.map((n) => [n, str(x[n])]).filter(([, v]) => v)),
  }));
  return { saleDims: saleDims.filter((d) => d.values.length > 0), variants };
}

function fromDomDims(domDims) {
  const dims = (domDims ?? []).filter((d) => d && str(d.name) && Array.isArray(d.values) && d.values.length);
  const saleDims = dims.map((d) => ({
    name: str(d.name),
    values: [...new Set(d.values.map((v) => str(v.text)).filter(Boolean))],
  }));
  // 只有单维度时 DOM 上的 skuId 才能一一对应
  const variants =
    dims.length === 1
      ? dims[0].values
          .filter((v) => v.skuId)
          .map((v) => ({ skuId: String(v.skuId), values: { [str(dims[0].name)]: str(v.text) } }))
      : [];
  return { saleDims, variants };
}

function withSelectedDims(dims, domDims, skuId) {
  if (!skuId) return dims;
  const selected = {};
  for (const dim of domDims ?? []) {
    const name = str(dim?.name);
    const hits = (dim?.values ?? []).filter((v) => v.selected && (!v.skuId || String(v.skuId) === skuId));
    if (name && hits.length === 1 && str(hits[0].text)) selected[name] = str(hits[0].text);
  }
  if (!Object.keys(selected).length) return dims;
  const current = dims.variants.find((v) => v.skuId === skuId);
  const values = { ...selected, ...current?.values };
  const allValues = new Map(dims.saleDims.map((d) => [d.name, new Set(d.values)]));
  for (const [name, value] of Object.entries(values)) {
    if (!allValues.has(name)) allValues.set(name, new Set());
    allValues.get(name).add(value);
  }
  const variant = { skuId, values };
  return {
    saleDims: Array.from(allValues, ([name, choices]) => ({ name, values: [...choices] })),
    variants: current ? dims.variants.map((v) => v === current ? variant : v) : [...dims.variants, variant],
  };
}

// 每个规格在京东上是独立 SKU、价格各不相同；默认只保留当前 SKU，避免用同一价格铺满所有规格
function onlyCurrent(dims, skuId) {
  const current = dims.variants.find((v) => v.skuId === skuId);
  if (!current) return { saleDims: [], variants: [] };
  return {
    saleDims: Object.entries(current.values).map(([name, value]) => ({ name, values: [value] })),
    variants: [current],
  };
}

// 像品牌的写法：中文名（外文名），或只有外文；叶子类目（牙刷、常规抽纸）不像
const BRAND_LIKE_RE = /^[^（(]+[（(][^）)]+[）)]$|^[A-Za-z0-9][A-Za-z0-9 .&'+-]*$/;

/**
 * 没有品牌参数时（页面没返回商品数据、退回 HTML 采集）认面包屑里的品牌：
 * 京东的面包屑最后一级是品牌，商品标题通常以品牌开头（维达（Vinda）超韧抽纸…）。
 * 末级要像品牌、标题要以它开头才认，对不上时不猜（标题以叶子类目开头很常见，如“牙刷套装…”）
 */
function crumbBrand(crumbs, title) {
  const last = crumbs.at(-1);
  if (crumbs.length < 2 || !last || !title || !BRAND_LIKE_RE.test(last)) return '';
  return normalizeName(title).startsWith(normalizeName(last)) ? last : '';
}

const BRAND_ALIAS_RE = /^(.*?)\(([^)]*)\)\s*$/;

/** 品牌的几种写法：全名、括号外、括号里（“洁柔（C&S）”→ 洁柔cs / 洁柔 / cs），都归一化 */
function brandForms(name) {
  const half = toHalfWidth(name).trim();
  const m = half.match(BRAND_ALIAS_RE);
  return new Set([half, ...(m ? [m[1], m[2]] : [])].map(normalizeName).filter(Boolean));
}

/** 两个品牌名是同一个品牌：有一种写法相同（页面写“洁柔”、面包屑写“洁柔（C&S）”也算） */
function sameBrand(a, b) {
  const forms = brandForms(a);
  return [...brandForms(b)].some((f) => forms.has(f));
}

/**
 * @param {object} raw 页面抓取结果（见 src/inject/jd-item-extract.js）
 * @param {{allVariants?: boolean}} [opts] allVariants=true 时保留全部规格
 */
export function normalizeProduct(raw = {}, opts = {}) {
  const pc = raw.pageConfig ?? null;
  const crumbs = (raw.crumbs ?? []).map(str).filter(Boolean);
  const vc = vcSourceInfo(raw.wareInfo);
  const toothpaste = isToothpasteProduct({ vc }) || crumbs.some((leafCategory) => isToothpasteProduct({ leafCategory }));
  // 页面参数在前：同名参数去重时保留页面上的写法
  const params = normalizeParams([
    ...(raw.params ?? []), ...readMapParams(raw.wareInfo), ['保质期', raw.detailShelfLife],
  ], { toothpaste });
  const brandParam = params.find((p) => normalizeName(p.name) === '品牌');
  const pcImages = Array.isArray(pc?.imageList) ? pc.imageList : [];
  const skuId = str(raw.skuId || pc?.skuid);
  const allDims = withSelectedDims(fromColorSize(pc?.colorSize) ?? fromDomDims(raw.saleDims), raw.saleDims, skuId);
  const dims = opts.allVariants || allDims.variants.length === 0 ? allDims : onlyCurrent(allDims, skuId);
  const title = str(raw.domTitle) || str(pc?.name) || cleanDocTitle(raw.docTitle);
  const brandName = str(raw.brandText) || brandParam?.value || crumbBrand(crumbs, title);
  // 面包屑最后一级通常是品牌，倒数第二级才是叶子类目
  const leafIdx = brandName && crumbs.length > 1 && sameBrand(crumbs.at(-1), brandName) ? -2 : -1;

  return withCollectedParams({
    skuId,
    url: str(raw.url),
    title,
    brand: { id: Number.isFinite(Number(pc?.brand)) && pc?.brand ? Number(pc.brand) : null, name: brandName },
    crumbs,
    leafCategory: crumbs.at(leafIdx) ?? '',
    price: parsePrice(raw.priceText),
    params: params.filter((p) => p !== brandParam),
    mainImages: dedupeImages(pcImages.length ? pcImages : raw.mainImages ?? []),
    detailImages: dedupeImages(raw.detailImages ?? []),
    saleDims: dims.saleDims,
    variants: dims.variants,
    isSelf: raw.isSelf ?? null,
    // 商品页上的下架提示（如“商品已下架”）；在售时为空
    offShelf: str(raw.offShelf),
    packList: str(raw.packList),
    // 当前 SKU 的条形码（wareInfoReadMap.upc_code），发布时填到 SKU属性的“最小可售单位UPC”；
    // 没有条形码的商品 upc_code 是 SKU 编号本身，不能当条形码用
    upc: productUpc({ upc: raw.wareInfo?.upc_code, skuId, variants: allDims.variants }),
    // VC 自营发布用：四级类目、品牌 ID、型号、包装长宽高、毛重、质保（商品主数据里的值）
    vc,
  });
}

// 采集时详情区的加载状态（jd-detail.js 的 classifyDetail）对应的提示：发布时缺少详情图会被拦下
const MISSING_DETAIL_MSG = {
  not_loaded: '缺少详情图：商品详情没有加载出来（若开启了“后台静默采集”，可在「设置 → 采集」中取消勾选后重新采集；前台模式请勿遮挡或最小化采集窗口）',
  empty: '缺少详情图：京东商品页没有商品介绍图片',
  parse_failed: '缺少详情图：商品详情已加载，但没解析出详情图（详情样式表下载失败或页面结构变化），请重新采集；仍失败请反馈这个 SKU',
};

/**
 * @param {object} p 归一化后的商品
 * @param {{detailState?: string}} [ctx] 采集时详情区的加载状态，用来说明缺少详情图的原因
 * @returns {string[]} 缺失项列表（为空表示可发布）
 */
export function validateProduct(p, { detailState } = {}) {
  const errs = [];
  if (!p?.title) errs.push('缺少标题');
  if (!p?.mainImages?.length) errs.push('缺少主图');
  if (!(p?.price > 0)) errs.push('缺少价格');
  if (!p?.detailImages?.length) errs.push(MISSING_DETAIL_MSG[detailState] ?? '缺少详情图（请重新采集）');
  return errs;
}

/**
 * 采集成功但发布前要注意的问题：没有类目ID/品牌ID（VC 发布页必须有）、源商品已下架
 * @param {object} p normalizeProduct 的结果
 * @returns {string[]}
 */
export function collectWarnings(p) {
  const hasCate = Boolean(p?.vc?.cateIds?.length);
  const hasBrand = Boolean(p?.vc?.brandId || p?.brand?.id);
  const missing = [hasCate ? '' : '类目ID', hasBrand ? '' : '品牌ID'].filter(Boolean);
  const fill = [hasCate ? '' : '类目ID路径', hasBrand ? '' : '品牌ID'].filter(Boolean).join('和');
  // 下架商品页本来就没有这些数据，重新采集也不会有
  const advice = p?.offShelf ? `已下架的商品页没有这些数据，发布前请在「编辑」中填写${fill}` : `发布前请重新采集，或在「编辑」中填写${fill}`;
  const missingFiling = isToothpasteProduct(p) && !p.params?.some(({ name, value }) =>
    COSMETIC_NUMBER_LABELS.has(normalizeName(name)) && toothpasteFilingValue(value));
  return [
    ...(missing.length ? [`没有读到源商品的${missing.join('和')}（商品页没有返回完整的商品数据），${advice}`] : []),
    ...(p?.offShelf ? [`源商品已下架（${p.offShelf}）：页面不显示价格和规格，请核对采集到的信息`] : []),
    ...(missingFiling ? ['未采集到有效的牙膏备案编号，请核对当前规格的包装或详情图'] : []),
  ];
}
