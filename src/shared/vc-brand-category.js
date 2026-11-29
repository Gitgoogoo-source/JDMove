// VC 产品线（品牌 + 类目）授权校验与同类目回退匹配（纯函数）。
// 京东前台源商品有时挂在母婴等跨部门类目（如“母婴 > 婴童洗护 > 婴童乳霜纸 [31401]”），
// 而 VC 账号下该品牌的产品线只绑在家庭清洁/纸品等类目（如“清洁纸品 > 乳霜纸 [52259]”或“抽纸 > 乳霜纸 [31404]”）。
// 账号下如果碰巧给别的品牌绑了 31401（如润本），直接带 bId 打开 vcProductPublish 不会报打不开，
// 页面还会把 URL 里的 bId 预填进品牌框，直到最后点“发布商品”才报 code 201 / bCode 4010156（匹配产品线异常）。
import { parseCategoryText } from './category-pick.js';
import { parseSaveResponse } from './publish-throttle.js';
import { normalizeName } from './text.js';
import { vcTemplateCategory, vcTemplateLeaves } from './vc-templates.js';

const PRODUCT_LINE_BCODE = '4010156';
const PRODUCT_LINE_MSG_RE = /匹配产品线异常|产品线授权|未授权.*产品线|没有.*产品线/;

// 跨部门类目常见的人群/场景前缀：去掉后能把“婴童乳霜纸”和“乳霜纸”、“宝宝洗衣液”和“普通洗衣液”对上
const AUDIENCE_PREFIX_RE = /^(?:婴童|婴儿|宝宝|儿童|幼儿|少儿|成人|家用|商用|女士|男士|男性|女性|宠物|普通|常规|通用|标准)/;
// 不能仅凭这类泛称跨类目匹配（避免把“素食礼包/礼盒”匹配到“海味零食礼包/礼盒”）
const GENERIC_TERMS = new Set(['礼盒', '礼包', '大礼包', '套装', '组合', '用品', '配件', '其它', '其他', '工具']);
const MIN_TERM_LEN = 2;

/**
 * 提交结果是否是“匹配产品线异常”（品牌在该类目下未授权产品线）
 * @param {{responses?: string[], messages?: string[], error?: string}} [input]
 */
export function isProductLineMismatch({ responses = [], messages = [], error = '' } = {}) {
  const hit = responses.map(parseSaveResponse).find((r) => r && (r.bCode === PRODUCT_LINE_BCODE || PRODUCT_LINE_MSG_RE.test(r.msg)));
  if (hit) return true;
  return [error, ...messages].some((m) => PRODUCT_LINE_MSG_RE.test(String(m ?? '')));
}

/** 类目全路径里的末级名称：“母婴 > 婴童洗护 > 婴童乳霜纸” → “婴童乳霜纸” */
export function leafNameOf(nameOrPath) {
  const raw = String(nameOrPath ?? '').trim();
  if (!raw) return '';
  const parsed = parseCategoryText(raw);
  if (parsed.length) return parsed.at(-1).name;
  return raw.split('>').at(-1).trim().replace(/\[\d+\]$/, '').trim();
}

function stripPrefixes(word) {
  let out = normalizeName(word);
  let prev = '';
  while (out !== prev) {
    prev = out;
    const stripped = out.replace(AUDIENCE_PREFIX_RE, '');
    if (stripped.length >= MIN_TERM_LEN) out = stripped;
  }
  return out;
}

/** 类目名的斜杠分段（保留原词与去掉人群前缀的核心词） */
function categorySegments(leafName) {
  const rawParts = String(leafName ?? '')
    .split(/[/／]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return rawParts.map((raw) => ({ raw: normalizeName(raw), core: stripPrefixes(raw), label: raw }));
}

/**
 * 从源类目名提取用于匹配同类目的核心词（去重，过滤泛称和单字）
 * 例：“婴童乳霜纸” → ["乳霜纸"]；“棉柔巾/绵柔巾” → ["棉柔巾", "绵柔巾"]
 * @param {string} categoryName
 * @returns {string[]}
 */
export function categoryCoreTerms(categoryName) {
  const leaf = leafNameOf(categoryName);
  if (!leaf) return [];
  const terms = [];
  for (const seg of categorySegments(leaf)) {
    const core = seg.core;
    if (core.length >= MIN_TERM_LEN && !GENERIC_TERMS.has(core)) terms.push(core);
  }
  return [...new Set(terms)];
}

/**
 * 在类目选择页搜索时要用的关键词（可读中文，不把斜杠全拼在一起）
 * @param {string} categoryName
 * @returns {string[]}
 */
export function searchKeywordsForCategory(categoryName) {
  const leaf = leafNameOf(categoryName);
  if (!leaf) return [];
  const out = [];
  for (const part of leaf.split(/[/／]/).map((s) => s.trim()).filter(Boolean)) {
    const stripped = part.replace(AUDIENCE_PREFIX_RE, '').trim();
    const kw = stripped.length >= MIN_TERM_LEN ? stripped : part;
    if (kw.length >= MIN_TERM_LEN && !GENERIC_TERMS.has(normalizeName(kw))) out.push(kw);
  }
  return [...new Set(out)];
}

/**
 * 源类目核心词与候选末级类目名的匹配分：
 * 3 = 单名或全部段去前缀后精确相等（“婴童乳霜纸” ↔ “乳霜纸”）
 * 2 = 斜杠多义名里有非泛称分段精确相等（“棉柔巾/绵柔巾” ↔ “洗脸巾/棉柔巾/绵柔巾”，“婴童牙线” ↔ “牙线/牙线棒/牙签”）
 * 0 = 不匹配
 */
function matchScore(sourceTerms, candidateLeafName) {
  const segs = categorySegments(candidateLeafName);
  if (!segs.length || !sourceTerms.length) return 0;
  const sourceSet = new Set(sourceTerms);
  if (segs.length === 1 && sourceSet.has(segs[0].core) && !GENERIC_TERMS.has(segs[0].core)) return 3;
  if (segs.some((s) => sourceSet.has(s.core) && !GENERIC_TERMS.has(s.core))) return 2;
  return 0;
}

/** 商品标题是否提到候选类目的上级类目名（如标题以“抽纸”开头 → “抽纸 > 乳霜纸”优先于无上级命中的） */
function parentHintScore(candidatePathNames, product) {
  if (candidatePathNames.length < 2) return 0;
  const title = normalizeName(product?.title ?? '');
  if (!title) return 0;
  const parent = normalizeName(candidatePathNames.at(-2));
  if (parent.length < MIN_TERM_LEN) return 0;
  return title.slice(0, 18).includes(parent) ? 2 : title.includes(parent) ? 1 : 0;
}

function catalogCandidates(catalog) {
  const out = [];
  for (const entry of catalog?.entries ?? []) {
    const template = catalog.byId?.get(entry.categoryId);
    if (!template) continue;
    for (const leaf of vcTemplateLeaves(template)) {
      const { cateList, cateName } = vcTemplateCategory(template, leaf.id);
      const pathNames = cateName.split('>').map((s) => s.trim()).filter(Boolean);
      out.push({
        categoryId: String(leaf.id),
        cateList: cateList.map(String),
        name: cateName,
        leafName: leaf.name,
        pathNames,
        source: 'catalog',
      });
    }
  }
  return out;
}

function searchCandidates(searchResults) {
  const out = [];
  for (const item of searchResults ?? []) {
    const path = Array.isArray(item?.path) ? item.path : parseCategoryText(typeof item === 'string' ? item : item?.text);
    if (!path.length) continue;
    const leaf = path.at(-1);
    const pathNames = path.map((p) => String(p.name || '').trim()).filter(Boolean);
    out.push({
      categoryId: String(leaf.id),
      cateList: path.map((p) => String(p.id)),
      name: pathNames.join(' > '),
      leafName: String(leaf.name || ''),
      pathNames,
      source: 'search',
    });
  }
  return out;
}

/**
 * 找出可能承载同一商品的其他末级类目（按匹配度 + 商品标题与上级类目贴合度排序，排除原类目与已试过的类目）
 * @param {{target: {categoryId: string, cateList?: string[], name?: string, brandId?: number}, categoryText?: string,
 *   catalog?: import('./vc-templates.js').VcTemplateCatalog|null, searchResults?: Array<string|{text?: string, path?: Array<{name: string, id: number|string}>}>,
 *   product?: object|null, excludeIds?: Iterable<string|number>}} input
 * @returns {Array<{categoryId: string, cateList: string[], name: string, leafName: string, score: number, source: 'catalog'|'search'}>}
 */
export function findAlternativeCategories({ target, categoryText = '', catalog = null, searchResults = [], product = null, excludeIds = [] }) {
  const sourceName = leafNameOf(categoryText) || leafNameOf(target?.name) || leafNameOf(product?.leafCategory);
  const terms = categoryCoreTerms(sourceName);
  if (!terms.length) return [];

  const excluded = new Set([String(target?.categoryId ?? ''), ...[...excludeIds].map(String)].filter(Boolean));
  const merged = new Map();
  // 搜索结果优先保留（反映当前账号实时可见类目），再用本地模板补全
  for (const cand of [...searchCandidates(searchResults), ...catalogCandidates(catalog)]) {
    if (!cand.categoryId || excluded.has(cand.categoryId) || merged.has(cand.categoryId)) continue;
    const score = matchScore(terms, cand.leafName);
    if (!score) continue;
    const parentScore = parentHintScore(cand.pathNames, product);
    merged.set(cand.categoryId, { ...cand, score, parentScore });
  }
  return [...merged.values()]
    .sort((a, b) => b.score - a.score || b.parentScore - a.parentScore || a.cateList.length - b.cateList.length)
    .map(({ parentScore: _p, pathNames: _n, ...rest }) => rest);
}

/** 格式化类目下已授权的品牌列表：“润本（RUNBEN）[14917]” */
export function formatAuthBrands(brands = [], max = 5) {
  const list = (brands ?? [])
    .filter((b) => b && b.id)
    .map((b) => (b.name ? `${b.name}[${b.id}]` : `[${b.id}]`));
  if (!list.length) return '无';
  return list.length > max ? `${list.slice(0, max).join('、')} 等 ${list.length} 个品牌` : list.join('、');
}

/**
 * 品牌在该类目未授权时的可读报错说明（写明当前类目仅授权哪些品牌，以及建议切换的同类目）
 * @param {{target: {categoryId: string, name?: string, brandId: number|string}, categoryText?: string,
 *   authBrands?: Array<{id: string, name?: string}>, alternatives?: Array<{categoryId: string, name: string}>, manual?: boolean}} input
 */
export function brandMismatchMessage({ target, categoryText = '', authBrands = [], alternatives = [], manual = false }) {
  const catLabel = leafNameOf(categoryText) || leafNameOf(target?.name) || '当前类目';
  const prefix = manual ? '手动指定的类目' : '类目';
  const authNote = authBrands.length ? `（该类目下当前账号仅授权：${formatAuthBrands(authBrands)}）` : '（该类目下当前账号没有授权这个品牌的产品线）';
  const altNote = alternatives.length
    ? `；可选同类目：${alternatives.slice(0, 3).map((a) => `${a.name}[${a.categoryId}]`).join('、')}`
    : '';
  const hint = manual
    ? '请在「编辑」或「发布前检查」中更换为账号已授权的产品线类目'
    : '请核对账号授权产品线，或在「编辑」中指定已授权的类目ID路径';
  return `${prefix}「${catLabel}」[${target?.categoryId}] 未授权品牌 ${target?.brandId}${authNote}${altNote}。${hint}`;
}
