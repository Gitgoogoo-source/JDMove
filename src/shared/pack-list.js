// 京东的商品参数、包装清单和当前 SKU 的销售规格是三种独立来源。
import { toHalfWidth } from './text.js';
import { UNIT_GROUPS } from './attr-numbers.js';

const MEASURE = /(\d+(?:\.\d+)?)\s*(毫升|升|ml|l|毫克|千克|公斤|斤|克|mg|kg|g)(?=$|[^a-z]|x\s*\d)/gi;
const PACK_UNITS = '瓶桶罐袋盒包箱把支块板套挂个件';
const CONCRETE_PACK_UNITS = '瓶桶罐袋盒包箱把支块板套挂';
const PACK_COUNT = new RegExp(`^([1-9]\\d*)\\s*([${PACK_UNITS}])?装?$`);
const LIST_COUNT = new RegExp(`(?:[*×]|(?<![a-z])x)\\s*([1-9]\\d*)\\s*([${PACK_UNITS}])?装?$`, 'i');
const TRAILING_PACK_COUNT = new RegExp(`(?<![\\d.第买拍满限送赠])([1-9]\\d*)\\s*([${CONCRETE_PACK_UNITS}])装?$`);
const COPIES = new RegExp(`^\\s*(?:/\\s*([${PACK_UNITS}]))?\\s*[*×x]\\s*([1-9]\\d*)\\s*([${PACK_UNITS}])?(?:\\s*[*×x]\\s*1(?![\\d.]))?`, 'i');
const ADJACENT_COUNT = new RegExp(`^\\s*([1-9]\\d*)\\s*([${PACK_UNITS}])`);
const PACK_FORM = new RegExp(`^([${PACK_UNITS}])装?$`);
const COUNTED_CONTAINER = new RegExp(`(?<![\\d.])([1-9]\\d*)\\s*([${PACK_UNITS}])`, 'g');
const UNSAFE = /毛重|含包装重|[+赠送;、,\n]|\d\s*[-~～至到]\s*\d/;
const MORE_COUNTS = new RegExp(`[*×]|x\\s*\\d|\\d\\s*[${PACK_UNITS}]`, 'i');
const concreteUnit = (unit) => unit && unit !== '件';
const SOAP_NAME = /洗衣皂|肥皂|马赛皂|植物皂/;
const BLOCKS = /(?<![\d.])([1-9]\d*)\s*块(?:装)?$/;
const MULTI_PACK = /组合|套装|混合装|多件装|[双两三四五六七八九十][瓶桶罐袋盒包箱支]/;
const PACK_FORM_NAMES = ['包装形式', '包装类型', '包装方式', '包装'];
const EXPLICIT_TOTAL_PREFIX = new RegExp(`([1-9]\\d*)\\s*([${PACK_UNITS}])装?\\s*(?:共|合计|总计|总重)\\s*$`);
const TOOTHPASTE_BUNDLE_PREFIX = /([2-9]|[1-9]\d+)\s*(支)装?\s*$/;
const TOOTHPASTE_TRAILING_COUNT = /(?<![\d.])([1-9]\d*)\s*(支)装?$/;
const TOOTHPASTE_ACCESSORY_WORD = /牙刷|去渍刷|软毛刷|刷头|漱口杯|牙刷杯|牙杯|牙线|刮舌器/;
const TOOTHPASTE_TRAILING_ACCESSORY = /(?:\s*[+＋]\s*|\s*(?:另|再)?[赠送]\s*)(?:(?:\d+\s*[支把个盒套]?)?[\u4e00-\u9fffA-Za-z]*?(?:牙刷|去渍刷|软毛刷|刷头|漱口杯|牙刷杯|牙杯|牙线|刮舌器)(?:\s*[*×x]?\s*\d+\s*[支把个盒套]?)?)\s*$/i;
const PACKAGING_ONLY = /^(?:外包装|包装盒|包装袋|礼盒)\s*[*×x]\s*[1-9]\d*\s*[个件盒袋]?$/i;
const PACK_LABEL_LINE = /^(?:规格|净含量|总净含量|容量|重量|包装|型号|保质期)\s*[：:]/;
const ORAL_CARE_COUNT = /^(?:牙膏|牙刷)\s*[*×x]\s*([1-9]\d*)\s*支?$/i;
const POD_UNSAFE = /[+＋赠送]|\d\s*[-~～至到]\s*\d/;
const POD_MULT_RE = /(?<![\d.])([1-9]\d*)\s*颗\s*[*×x]\s*([1-9]\d*)(?!\s*(?:mg|毫克|kg|千克|公斤|斤|g|克|ml|毫升|l|升|[\d.]))/gi;
const POD_COUNT_RE = /(?<![\d.])([1-9]\d*)\s*颗/g;
const POD_UNIT_PATTERNS = [
  /(?<![\d.])(\d+(?:\.\d+)?)\s*(g|克|ml|毫升)\s*[/／]\s*颗/gi,
  /单颗\s*(?:约)?\s*(\d+(?:\.\d+)?)\s*(g|克|ml|毫升)(?![a-z])/gi,
  /(?<![\d.])(\d+(?:\.\d+)?)\s*(g|克|ml|毫升)\s*[*×x]\s*[1-9]\d*\s*颗/gi,
  /(?<![\d.])[1-9]\d*\s*颗\s*[*×x]\s*(\d+(?:\.\d+)?)\s*(g|克|ml|毫升)(?![a-z])/gi,
];
const PERIOD_WEIGHT_RE = /(?<![\d.])(\d+(?:\.\d+)?)\s*[-~～至到]\s*(\d+(?:\.\d+)?)\s*(斤|kg|公斤)(?![a-z])/gi;
const PERIOD_SIZE_RE = /(?:^|[\s,，/【\[(])(XXS|XS|S-M|M-L|L-XL|XL-XXL|XXL|2XL|XL|S|M|L|均码)(?:码)?(?=$|[\s,，/】\])])/gi;
const hasMeasure = (text) => [...String(text ?? '').matchAll(MEASURE)].length > 0;

export const isToothpasteProduct = (product) => ['牙膏', '婴童牙膏'].includes(product?.leafCategory)
  || ['16806', '29624'].includes(String(product?.vc?.cateIds?.at(-1) ?? ''));

function readSuitableWeight(value) {
  const text = toHalfWidth(value).trim();
  if (!text) return undefined;
  const found = new Set();
  for (const m of text.matchAll(PERIOD_WEIGHT_RE)) {
    const unit = m[3].toLowerCase();
    const scale = unit === '斤' ? 1 : 2;
    const low = Number((Number(m[1]) * scale).toFixed(3));
    const high = Number((Number(m[2]) * scale).toFixed(3));
    if (Number.isFinite(low) && Number.isFinite(high) && low > 0 && low < high && low >= 50 && high <= 300) {
      found.add(`${low}-${high}斤`);
    }
  }
  if (!found.size) return undefined;
  return found.size === 1 ? [...found][0] : null;
}

function readPeriodPantSize(value) {
  const text = toHalfWidth(value).trim();
  if (!text) return undefined;
  const found = new Set();
  for (const m of text.matchAll(PERIOD_SIZE_RE)) {
    const token = m[1] === '均码' ? '均码' : m[1].toUpperCase();
    found.add(token === '2XL' ? 'XXL' : token);
  }
  if (!found.size) return undefined;
  return found.size === 1 ? [...found][0] : null;
}

function readPodCount(value) {
  const text = toHalfWidth(value).trim();
  if (!text) return undefined;
  if (POD_UNSAFE.test(text)) return null;
  const mults = [...text.matchAll(POD_MULT_RE)].map((m) => Number(m[1]) * Number(m[2]));
  if (mults.length) {
    const unique = new Set(mults);
    return unique.size === 1 ? [...unique][0] : null;
  }
  const counts = [...text.matchAll(POD_COUNT_RE)].map((m) => Number(m[1]));
  if (!counts.length) return undefined;
  const unique = new Set(counts);
  return unique.size === 1 ? [...unique][0] : null;
}

function readPodUnitSize(value) {
  const text = toHalfWidth(value).trim();
  if (!text || /毛重|含包装重/.test(text)) return undefined;
  const found = new Set();
  for (const re of POD_UNIT_PATTERNS) {
    for (const m of text.matchAll(re)) {
      const n = Number(m[1]);
      const rawUnit = m[2].toLowerCase();
      const unit = rawUnit === '克' || rawUnit === 'g' ? 'g' : 'ml';
      if (Number.isFinite(n) && n >= 1 && n <= 50) found.add(`${n}${unit}`);
    }
  }
  if (!found.size) return undefined;
  return found.size === 1 ? [...found][0] : null;
}

function stripToothpasteAccessory(value) {
  let out = toHalfWidth(value).trim();
  for (;;) {
    const m = out.match(TOOTHPASTE_TRAILING_ACCESSORY);
    if (!m || /牙膏/.test(m[0]) || hasMeasure(m[0])) break;
    const head = out.slice(0, m.index).trim();
    if (!head) break;
    out = head;
  }
  return out;
}

function measure(match) {
  const unit = match[2].toLowerCase();
  const group = UNIT_GROUPS.find((g) => unit in g);
  return { n: Number((Number(match[1]) * group[unit]).toFixed(6)), unit: 'ml' in group ? 'mL' : 'g' };
}

/** undefined 表示没有计量信息，null 表示存在歧义。含量和件数可以各自独立出现。 */
function readSize(value, corroboratingList, { toothpaste = false, allowTrailingContainer = false } = {}) {
  const text = toothpaste ? stripToothpasteAccessory(value) : toHalfWidth(value).trim();
  const matches = [...text.matchAll(MEASURE)];
  const last = matches.at(-1);
  if (matches.length === 1 && last) {
    const prefix = text.slice(0, last.index);
    const suffix = text.slice(last.index + last[0].length);
    const explicit = prefix.match(EXPLICIT_TOTAL_PREFIX);
    const bundle = !explicit && toothpaste ? prefix.match(TOOTHPASTE_BUNDLE_PREFIX) : null;
    const hit = explicit || bundle;
    if (hit) {
      const before = prefix.slice(0, hit.index);
      const size = measure(last);
      const count = Number(hit[1]);
      const bundleOk = explicit || (size.unit === 'g' && size.n > 250 && size.n / count >= 30 && size.n / count <= 260);
      if (
        size.n && Number.isFinite(size.n) && bundleOk
        && !/[\d赠送]/.test(before) && !UNSAFE.test(before.replaceAll('+', '')) && !UNSAFE.test(suffix)
        && !MORE_COUNTS.test(before) && !MORE_COUNTS.test(suffix) && !/^\s*[.\d/*×x]/i.test(suffix)
      ) {
        return { ...size, count, container: hit[2] || '', isTotal: true };
      }
    }
  }
  // 系列/香型名称本身有时带加号（优+麦香、色修+去烟渍）。无数字且无赠字的前缀在含量×件数明确或清单印证时允许。
  const head = last ? text.slice(0, matches[0].index) : '';
  const tail = last ? text.slice(last.index + last[0].length) : '';
  const allowHeadPlus = Boolean(
    last && head.includes('+') && (
      corroboratingList?.n
      || (matches.length === 1 && !/[\d赠送]/.test(head) && (corroboratingList?.count || COPIES.test(tail)))
    ),
  );
  let checked = allowHeadPlus ? head.replaceAll('+', '') + text.slice(matches[0].index) : text;
  if (corroboratingList?.isTotal) {
    // 清单已逐项合计出总量，规格里的无数字营销括号（如“【大容量加赠】”）只是标签，不代表清单外的赠品。
    checked = checked.replace(/【[^】\d]*】|\[[^\]\d]*\]/g, '');
  }
  if (corroboratingList?.count && text.includes('+')) {
    // 清单已列明数量。“【280g×2】石榴+椰香”里加号后的名称不是另一项计量。
    if (matches.length === 1 && /[】\]]/.test(tail)) checked = checked.replaceAll('+', '');
    if (corroboratingList.multiLine && !last && !UNSAFE.test(text.replaceAll('+', '')) && ![...text.matchAll(COUNTED_CONTAINER)].length) return undefined;
    // 清单已有件数，无数字的括号内容只是香型名称，如“【双柚+白茶】”。
    if (toothpaste && !last) checked = checked.replace(/【[^】\d]*】|\[[^\]\d]*\]/g, (label) => label.replaceAll('+', ''));
  }
  if (UNSAFE.test(checked)) return null;
  if (!last) {
    const oralCare = text.match(ORAL_CARE_COUNT);
    if (oralCare) return { count: Number(oralCare[1]), container: '支' };
    const bare = text.match(PACK_COUNT);
    const count = bare?.[2]
      ? bare
      : text.match(LIST_COUNT)
        || (toothpaste ? text.match(TOOTHPASTE_TRAILING_COUNT) : null)
        || (allowTrailingContainer ? text.match(TRAILING_PACK_COUNT) : null);
    if (count && MORE_COUNTS.test(text.slice(0, count.index))) return null;
    return count ? { count: Number(count[1]), container: count[2] || '' } : undefined;
  }
  const size = measure(last);
  if (!size.n || !Number.isFinite(size.n) || matches.some((m) => !sameSize(measure(m), size))) return null;

  // 名称里可以重复标注含量。件数紧跟最后一个含量，或隔着纯文字描述后写在末尾（如“2.8KG 含天然酵素×1”）。
  const prefix = text.slice(0, last.index);
  let suffix = text.slice(last.index + last[0].length).replace(/^\s*\([^\d()*×+]*\)/, '');
  const copies = suffix.match(COPIES);
  const adjacent = copies ? null : suffix.match(ADJACENT_COUNT);
  const trailing = !copies && !adjacent ? suffix.match(LIST_COUNT) : null;
  const trailingOk = Boolean(trailing && !/[\d./*×x]/i.test(suffix.slice(0, trailing.index)));
  if (copies || adjacent) suffix = suffix.slice((copies || adjacent)[0].length);
  else if (trailingOk) suffix = suffix.slice(0, trailing.index);
  if (MORE_COUNTS.test(prefix) || MORE_COUNTS.test(suffix) || /^\s*[.\d/]/.test(suffix)) return null;
  const count = copies?.[2] ?? adjacent?.[1] ?? (trailingOk ? trailing[1] : null);
  const isTotal = Boolean(corroboratingList?.isTotal && count == null && sameSize(size, corroboratingList));
  return {
    ...size,
    count: count == null ? null : Number(count),
    container: copies?.[3] || copies?.[1] || adjacent?.[2] || (trailingOk ? trailing[2] || '' : ''),
    ...(isTotal ? { isTotal: true } : {}),
  };
}

const sameSize = (a, b) => a.n === b.n && a.unit === b.unit;

// 同规格组合可以逐行列出，也可以用加号连接。加号分隔的每项没有乘数时各为一件。
function readPackList(value, { toothpaste = false } = {}) {
  const source = toHalfWidth(value).trim();
  const rawParts = source.split(/[+、,;\r\n]+/).map((p) => p.trim()).filter(Boolean);
  const itemParts = rawParts.filter((p) => !PACKAGING_ONLY.test(p));
  if (!itemParts.length) return undefined;
  // 清单把商品和外包装分别计数时，规格只计算商品。
  const text = itemParts.length === 1 && rawParts.length > 1 ? itemParts[0] : source;
  if (toothpaste) {
    if (itemParts.length > 1) {
      const isAccessory = (p) => TOOTHPASTE_ACCESSORY_WORD.test(p) && !/牙膏/.test(p) && !hasMeasure(p);
      const mainParts = itemParts.filter((p) => !isAccessory(p));
      if (!mainParts.length) return null;
      if (mainParts.length === 1) return readSize(mainParts[0], null, { toothpaste: true });
      const sizes = mainParts.map((p) => readSize(p, null, { toothpaste: true }));
      const first = sizes[0];
      if (sizes.some((s) => !s?.n || s.unit !== first.unit)) return null;
      const units = new Set(sizes.map((s) => s.container).filter(concreteUnit));
      if (units.size > 1) return null;
      const count = sizes.reduce((sum, s) => sum + (s.count ?? 1), 0);
      const container = [...units][0] || '';
      if (sizes.every((s) => !s.isTotal && sameSize(s, first))) {
        return { ...first, count, container, multiLine: true };
      }
      const total = Number(sizes.reduce((sum, s) => sum + (s.isTotal ? s.n : s.n * (s.count ?? 1)), 0).toFixed(6));
      return { n: total, unit: first.unit, count, container, isTotal: true, multiLine: true };
    }
  }
  const joined = !/[\r\n]/.test(text) && text.includes('+');
  const lines = text.trim()
    .split(joined ? /\s*\+\s*/ : /[\r\n]+/)
    .map((line) => line.trim().replace(/[;、,。]+$/, '').trim())
    .filter(Boolean);
  if (!lines.length) return undefined;
  if (lines.length > 1 && lines.some((line) => !/[\u4e00-\u9fff]/.test(line) || PACK_LABEL_LINE.test(line))) return null;
  if (lines.length <= 1) return readSize(lines[0], null, { toothpaste, allowTrailingContainer: true });
  const sizes = lines.map((line) => readSize(line, null, { toothpaste, allowTrailingContainer: true }));
  const first = sizes[0];
  const units = new Set(sizes.map((size) => size?.container).filter(concreteUnit));
  if (units.size > 1 || sizes.some((size) => !size?.n || size.isTotal || size.unit !== first.unit)) return null;
  const count = sizes.reduce((total, size) => total + (size.count ?? 1), 0);
  const container = [...units][0] || '';
  if (sizes.every((size) => sameSize(size, first))) {
    return { ...first, count, container, multiLine: true };
  }
  const total = Number(sizes.reduce((sum, size) => sum + size.n * (size.count ?? 1), 0).toFixed(6));
  return { n: total, unit: first.unit, count, container, isTotal: true, multiLine: true };
}

function currentAttributes(product) {
  const variant = Array.isArray(product.variants) && product.variants.find((v) => v?.skuId && String(v.skuId) === String(product.skuId));
  const attrs = Object.entries(variant?.values ?? {}).map(([name, value]) => ({ name, value }));
  return [...attrs, ...(Array.isArray(product.vc?.saleAttrs) ? product.vc.saleAttrs : [])];
}

function babyPackForm(leaf, title, packList, specTexts, statedCount) {
  if (!['22491', '17834', '29617'].includes(leaf)) return '';
  const texts = [packList, ...specTexts, title].map(toHalfWidth);
  if (leaf === '22491') {
    return texts.some((text) => /便携装|便携小包|小包便携/.test(text)) ? '便携装' : '';
  }
  const list = readPackList(packList);
  const count = list?.count;
  if (!count || (statedCount && count !== statedCount)) return '';
  if (specTexts.some((text) => {
    const spec = readSize(text, list);
    return spec === null || (spec?.count && spec.count !== count);
  })) return '';
  if (leaf === '17834') return count > 1 ? '组合装' : '';
  if (list.container !== '瓶' || texts.some((text) => /补充装|替换装|袋装/.test(text))) return '';
  return count === 1 ? '单瓶装' : count === 2 ? '双瓶装' : '组合装';
}

function mosquitoPackAttrs(packList) {
  const parts = toHalfWidth(packList).split(/[+、,，;；\r\n]+/).map((text) => text.trim());
  const liquids = parts.filter((text) => /蚊香液/.test(text));
  const liquid = liquids.length === 1 ? readSize(liquids[0], null, { allowTrailingContainer: true }) : null;
  if (liquid?.container !== '瓶' || !liquid.count) return {};
  const heaters = parts.filter((text) => /^(?:加热器\s*[*×x]?\s*[1-9]\d*\s*个?|[1-9]\d*\s*个?\s*加热器)$/i.test(text));
  return {
    蚊香液数量: liquid.count + '瓶',
    ...(heaters.length === 1 ? { 加热器: heaters[0].match(/\d+/)[0] + '个', 类别: '蚊香液加热器套装' } : {}),
  };
}

// 普通洗衣皂的块数和克数都只计算皂块。容量用 mL 标注的混装商品单独留在包装清单里。
function soapSize(text) {
  const parts = toHalfWidth(text).split(/[+\r\n]/).filter((part) => SOAP_NAME.test(part));
  if (parts.length !== 1) return null;
  const part = parts[0].trim();
  const piece = readSize(part);
  if (piece === undefined && !UNSAFE.test(part)) {
    const count = Number(part.match(BLOCKS)?.[1]);
    return count ? { count } : null;
  }
  return piece?.count && (!piece.unit || piece.unit === 'g') && (!concreteUnit(piece.container) || piece.container === '块')
    ? piece : null;
}

function mixedNetContent(packList, specTexts, { soap, detergent }) {
  const parts = toHalfWidth(packList).split(/\s*\+\s*/);
  if (parts.length < 2 || parts.some((part) => !/[\u4e00-\u9fff]/.test(part))) return '';
  const sizes = parts.map((part) => readSize(part));
  if (sizes.some((size) => !size?.n)) return '';
  if (soap) {
    const bars = soapSize(packList);
    const countAgrees = specTexts.every((spec) => {
      const size = soapSize(spec);
      return !size || (size.count === bars?.count && (!size.n || size.n === bars.n));
    });
    const onlySoapByWeight = sizes.filter((size) => size.unit === 'g').length === 1;
    return bars?.unit === 'g' && countAgrees && onlySoapByWeight ? `${bars.n * bars.count}g` : '';
  }
  return detergent && sizes.every((size) => size.unit === 'mL')
    ? `${Number(sizes.reduce((total, size) => total + size.n * (size.count ?? 1), 0).toFixed(6))}mL`
    : '';
}

/** 页面的明确属性优先。只用属于本 SKU 的清单和规格补缺项，永远不从同款的其他选项取值。 */
export function withPackListParams(product) {
  if (!product || (product.params != null && !Array.isArray(product.params))) return product;
  const params = product.params ?? [];
  const param = (name) => params.find((p) => p?.name === name)?.value;
  const leafId = String(product.vc?.cateIds?.at(-1) ?? '');
  const needsPerItem = ['磨砂膏', '洗洁精', '爆炸盐/校服净/漂白/彩漂'].includes(product.leafCategory) || ['34485', '15930', '22280'].includes(leafId);
  const soap = product.leafCategory === '普通洗衣皂' || leafId === '15926';
  const detergent = product.leafCategory === '普通洗衣液' || leafId === '15924';
  const toothpaste = isToothpasteProduct(product);
  const pods = product.leafCategory === '洗衣凝珠' || leafId === '21488';
  const periodPants = ['日安裤/安睡裤', '日安裤', '安睡裤'].includes(product.leafCategory)
    || ['21489', '44177', '44178'].includes(leafId)
    || Boolean(product.vc?.cateIds?.includes('21489'));

  const current = currentAttributes(product);
  const extra = [];
  for (const name of [
    '总净含量', '包装规格', '单件净含量',
    ...(toothpaste ? ['包装数量'] : []),
    ...(pods ? ['颗数', '单颗规格'] : []),
    ...(periodPants ? ['适用体重', '尺码'] : []),
  ]) {
    const values = new Set(current.filter((p) => p?.name === name && p.value).map((p) => p.value));
    if (!param(name) && values.size === 1) extra.push({ name, value: [...values][0] });
  }
  const attribute = (name) => param(name) || extra.find((p) => p.name === name)?.value;
  const net = attribute('总净含量');
  const pack = attribute('包装规格');
  const single = attribute('单件净含量');
  const packQty = attribute('包装数量');
  const stated = pack && toHalfWidth(pack).trim().match(PACK_COUNT);
  const packList = product.packList || param('包装清单');
  const specTexts = [...params, ...current].filter((p) => /规格$/.test(p?.name) && p.name !== '包装规格' && p.name !== '单颗规格'
    && !(soap && p.name === '销售规格' && /^[1-9]\d*块$/.test(p.value))).map((p) => p.value);
  if (!PACK_FORM_NAMES.some(param)) {
    const form = babyPackForm(leafId, product.title, packList, specTexts, Number(stated?.[1]));
    if (form) extra.push({ name: '包装形式', value: form });
  }
  if (leafId === '21333') {
    for (const [name, value] of Object.entries(mosquitoPackAttrs(packList))) {
      // 源页面可能把包含药液和加热器的套装简写成“蚊香液”。
      if (!param(name) || (name === '类别' && param(name) === '蚊香液')) extra.push({ name, value });
    }
    const scent = [product.title, ...specTexts].some((text) => /无香型|无味/.test(String(text ?? '')));
    if (!param('香型') && scent) extra.push({ name: '香型', value: '无香型' });
  }
  if (soap && !param('销售规格')) {
    const counts = new Set([packList, ...specTexts, product.title].map((text) => soapSize(text)?.count).filter(Boolean));
    if (counts.size === 1) extra.push({ name: '销售规格', value: `${[...counts][0]}块` });
  }
  if (pods) {
    if (!attribute('颗数')) {
      const specCounts = [...new Set(specTexts.map(readPodCount).filter((v) => v !== undefined))];
      if (specCounts.length === 1 && specCounts[0] != null) {
        extra.push({ name: '颗数', value: `${specCounts[0]}颗` });
      } else if (!specCounts.length) {
        const fallbackCounts = [...new Set([packList, product.vc?.shortTitle, product.title].map(readPodCount).filter((v) => v !== undefined))];
        if (fallbackCounts.length === 1 && fallbackCounts[0] != null) {
          extra.push({ name: '颗数', value: `${fallbackCounts[0]}颗` });
        }
      }
    }
    if (!attribute('单颗规格')) {
      const specSizes = [...new Set(specTexts.map(readPodUnitSize).filter((v) => v !== undefined))];
      if (specSizes.length === 1 && specSizes[0] != null) {
        extra.push({ name: '单颗规格', value: specSizes[0] });
      } else if (!specSizes.length) {
        const fallbackSizes = [...new Set([packList, product.vc?.shortTitle, product.title].map(readPodUnitSize).filter((v) => v !== undefined))];
        if (fallbackSizes.length === 1 && fallbackSizes[0] != null) {
          extra.push({ name: '单颗规格', value: fallbackSizes[0] });
        }
      }
    }
  }
  if (periodPants) {
    if (!attribute('适用体重')) {
      const specWeights = [...new Set(specTexts.map(readSuitableWeight).filter((v) => v !== undefined))];
      if (specWeights.length === 1 && specWeights[0] != null) {
        extra.push({ name: '适用体重', value: specWeights[0] });
      } else if (!specWeights.length) {
        const fallbackWeights = [...new Set([product.vc?.shortTitle, product.title].map(readSuitableWeight).filter((v) => v !== undefined))];
        if (fallbackWeights.length === 1 && fallbackWeights[0] != null) {
          extra.push({ name: '适用体重', value: fallbackWeights[0] });
        }
      }
    }
    if (!attribute('尺码')) {
      const specSizes = [...new Set(specTexts.map(readPeriodPantSize).filter((v) => v !== undefined))];
      if (specSizes.length === 1 && specSizes[0] != null) {
        extra.push({ name: '尺码', value: specSizes[0] });
      }
    }
  }
  const result = () => extra.length
    ? { ...product, params: [...params.filter((p) => !extra.some(({ name }) => p?.name === name)), ...extra] }
    : product;
  if (net && pack && (!stated || concreteUnit(stated[2])) && (!needsPerItem || single) && (!toothpaste || packQty)) return result();

  const fromTitle = soap && !packList ? readSize(product.title) : null;
  const list = fromTitle?.n && fromTitle.count && specTexts.some((value) => soapSize(value)?.count === fromTitle.count)
    ? fromTitle : readPackList(packList, { toothpaste });
  if (list === null && !net && (soap || detergent)) {
    const value = mixedNetContent(packList, specTexts, { soap, detergent });
    if (value) extra.push({ name: '总净含量', value });
  }
  const specs = [...new Set(specTexts)].map((value) => {
    const input = periodPants ? toHalfWidth(value).replace(PERIOD_WEIGHT_RE, ' ') : value;
    const size = readSize(input, list, { toothpaste });
    return size === null && list?.multiLine && toHalfWidth(input).includes('+') ? readPackList(input, { toothpaste }) : size;
  });
  const perItem = readSize(single || param('单包净含量') || param('单瓶净含量') || param('单罐净含量') || param('单支净含量'));
  const candidates = [list, ...specs, perItem];
  if (candidates.includes(null)) return result();
  const evidence = candidates.filter(Boolean);
  const sizes = evidence.filter((s) => s.n != null);
  const totalSizes = sizes.filter((s) => s.isTotal);
  const perItemSizes = sizes.filter((s) => !s.isTotal);
  const size = perItemSizes.find((s) => s.count != null) ?? (perItem?.n ? perItem : perItemSizes[0]);
  const counts = new Set(evidence.map((s) => s.count).filter((n) => n != null));
  if (pack && !stated) return result();
  const copies = [...counts][0];
  if (counts.size > 1 || (copies != null && stated && copies !== Number(stated[1]))) return result();

  // 仅出现容量且无乘数时，清单与所选规格要相互印证，或包装规格明确写着单件。
  // 有多件但未注明是每件还是合计时，不能乘，也不能当总量；显式标注“共/合计”的直接作为总量。
  const count = copies ?? (stated ? Number(stated[1]) : null);
  const measuredPerItem = perItem?.n || perItemSizes.some((s) => s.count != null);
  const total = size
    ? { n: Number((size.n * (count ?? 1)).toFixed(6)), unit: size.unit }
    : totalSizes.length
      ? { n: totalSizes[0].n, unit: totalSizes[0].unit }
      : null;
  if (size && perItemSizes.some((s) => !sameSize(s, size) && (s === perItem || s.count != null || !sameSize(s, total)))) return result();
  if (total && totalSizes.some((s) => !sameSize(s, total))) return result();
  const title = toHalfWidth(product.title);
  // 无规格的单品（没有 colorSizeVO/saleDims）：清单与标题给出同一份单一含量且不含多件词时相互印证。
  const titleSize = !specTexts.length && count == null && list?.n && !list.isTotal
    && ![packList, title].some((value) => MULTI_PACK.test(toHalfWidth(value)))
    ? readSize(title)
    : null;
  const titleCorroborated = Boolean(titleSize?.n && !titleSize.isTotal && titleSize.count == null && sameSize(titleSize, list));
  const corroborated = count == null && list?.n && !list.isTotal && (specs.some((s) => s?.n && !s.isTotal) || titleCorroborated);
  if (!net && total && (totalSizes.length > 0 || count === 1 || (count && measuredPerItem) || corroborated)) {
    extra.push({ name: '总净含量', value: total.n + total.unit });
  }
  if (needsPerItem && !single && size && (count === 1 || measuredPerItem)) {
    extra.push({ name: '单件净含量', value: size.n + size.unit });
  }
  const forms = PACK_FORM_NAMES.map((name) => toHalfWidth(param(name)).trim().match(PACK_FORM)?.[1]).filter(concreteUnit);
  // 清单与所选规格都标一份相同含量，且参数明确了包装形式（牙膏无包装形式参数，非多件装时即单支）。
  const singlePack = corroborated && forms.length && ![packList, ...specTexts].some((value) => MULTI_PACK.test(value));
  const singleToothpaste = toothpaste && corroborated
    && ![packList, ...specTexts, title].some((value) => MULTI_PACK.test(toHalfWidth(value)))
    && ![...title.matchAll(COUNTED_CONTAINER)].some((m) => Number(m[1]) > 1);
  const packCount = count ?? (singlePack || singleToothpaste ? 1 : null);
  if (toothpaste && !packQty && packCount) {
    extra.push({ name: '包装数量', value: `${packCount}支` });
  }
  if ((!pack || !concreteUnit(stated?.[2])) && packCount) {
    const containers = new Set(evidence.map((s) => s.container).filter(concreteUnit));
    for (const form of forms) containers.add(form);
    // 标题中的容器仅在与清单件数一致时采用。
    const titleCheck = list?.multiLine ? title.replaceAll('+', '') : title;
    if (count && !UNSAFE.test(titleCheck)) {
      const labelled = [...title.matchAll(COUNTED_CONTAINER)];
      if (labelled.length === 1 && Number(labelled[0][1]) === count && concreteUnit(labelled[0][2])) containers.add(labelled[0][2]);
    }
    const container = containers.size === 1 ? [...containers][0] : '';
    if (container || (!pack && containers.size === 0)) {
      const next = { name: '包装规格', value: packCount + (container || '件') };
      const at = extra.findIndex((p) => p.name === next.name);
      if (at < 0) extra.push(next);
      else extra[at] = next;
    }
  }
  return result();
}
