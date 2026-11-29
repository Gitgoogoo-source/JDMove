// 源类目未授权当前品牌的产品线时，自动查找并验证账号下同品类、已授权该品牌的其他末级类目。
// 结果按“品牌ID:源类目ID”缓存在内存里，同一批里的同类商品直接打开已验证的类目，不再重复试错。
import {
  brandMismatchMessage,
  findAlternativeCategories,
  leafNameOf,
  searchKeywordsForCategory,
} from '../shared/vc-brand-category.js';
import { buildVcPublishUrl } from '../shared/url-utils.js';
import { callVcBackend, navigateTab, sleep } from './chrome-env.js';
import { CATEGORY_PAGE, landedPageKind } from './category-search.js';
import { loadVcCatalog } from './vc-templates.js';

const LOGIN_MSG = '商家后台需要重新登录';
const MAX_CANDIDATE_CHECKS = 5;
const MAX_SEARCH_KEYWORDS = 2;
const READY_TIMEOUT_MS = 25000;

/** 本次运行里已验证的跨类目改派：`${brandId}:${sourceCategoryId}` → { target, note } */
export const sharedBrandCategoryCache = new Map();

export const brandCategoryCacheKey = (brandId, categoryId) => `${String(brandId)}:${String(categoryId)}`;

/** 读取缓存里已验证的同类目（只对非手动指定的源类目生效） */
export function lookupCachedBrandCategory(target, cache = sharedBrandCategoryCache) {
  if (!target || target.from === 'manual') return null;
  const hit = cache.get(brandCategoryCacheKey(target.brandId, target.categoryId));
  return hit ? { target: { ...hit.target, brandId: target.brandId }, note: hit.note } : null;
}

export function rememberBrandCategory(cache, sourceTarget, resolvedTarget, note) {
  cache.set(brandCategoryCacheKey(sourceTarget.brandId, sourceTarget.categoryId), { target: resolvedTarget, note });
}

export function forgetBrandCategory(cache, brandId, categoryId) {
  cache.delete(brandCategoryCacheKey(brandId, categoryId));
}

async function waitCandidateReady(tabId, timeoutMs = READY_TIMEOUT_MS) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    last = await callVcBackend(tabId, 'vcStatus').catch(() => null);
    if (last && (last.ready || last.loginRequired || last.pageError)) return last;
    await sleep(1000);
  }
  return last ?? { ready: false };
}

/** 到类目选择页按核心词搜当前账号可见的类目（本地模板里找不到可用候选时的兜底） */
async function searchLiveCandidates(tabId, sourceName, log) {
  const keywords = searchKeywordsForCategory(sourceName).slice(0, MAX_SEARCH_KEYWORDS);
  if (!keywords.length) return { results: [] };
  await navigateTab(tabId, CATEGORY_PAGE);
  const kind = await landedPageKind(tabId);
  if (kind === 'login') return { loginRequired: true, results: [] };
  if (kind !== 'category') return { results: [] };
  const results = [];
  for (const kw of keywords) {
    const res = await callVcBackend(tabId, 'searchCategory', kw).catch(() => null);
    if (res?.ok && Array.isArray(res.results)) results.push(...res.results);
  }
  if (results.length) log(`类目搜索「${keywords.join(' / ')}」找到 ${results.length} 个账号可选类目`);
  return { results };
}

/**
 * 逐个验证候选类目是否对当前品牌已授权；遇到第一个验证通过的即停在它的发布页上返回
 * @returns {Promise<{target?: object, note?: string, loginRequired?: boolean, checked: object[]}>}
 */
async function probeCandidates({ tabId, target, sourceLabel, candidates, log, triedIds }) {
  const checked = [];
  for (const cand of candidates) {
    if (triedIds.size >= MAX_CANDIDATE_CHECKS) break;
    if (triedIds.has(cand.categoryId)) continue;
    triedIds.add(cand.categoryId);
    checked.push(cand);
    const candTarget = {
      categoryId: cand.categoryId,
      cateList: cand.cateList,
      brandId: target.brandId,
      name: cand.name,
      from: 'brand_fallback',
    };
    log(`尝试同类目：${cand.name} [${cand.categoryId}]`);
    try {
      await navigateTab(tabId, buildVcPublishUrl(candTarget));
    } catch {
      continue;
    }
    const kind = await landedPageKind(tabId);
    if (kind === 'login') return { loginRequired: true, checked };
    if (kind !== 'publish') continue;
    const st = await waitCandidateReady(tabId);
    if (st.loginRequired) return { loginRequired: true, checked };
    if (!st.ready) continue;
    const auth = await callVcBackend(tabId, 'vcCheckBrandAuth', { brandId: target.brandId }).catch(() => null);
    if (auth?.ok && auth.authorized === true) {
      const note = `原类目「${sourceLabel}」[${target.categoryId}] 未授权品牌 ${target.brandId}，已自动改用同类目「${cand.name}」[${cand.categoryId}]，请核对`;
      return { target: candTarget, note, checked };
    }
  }
  return { checked };
}

/**
 * 当源类目未授权品牌产品线时，自动寻找并切换到账号下已授权该品牌的同类目发布页。
 * 先从本地上架模板目录找同类目并逐个验证品牌授权；都没通过时再到类目选择页按核心词搜索兜底。
 * @param {{tabId: number, target: object, categoryText?: string, authBrands?: object[], product?: object,
 *   log: (msg: string) => void, cache?: Map<string, object>, loadCatalog?: () => Promise<{catalog: object}>}} input
 * @returns {Promise<{target: object, note: string} | {error: string, loginRequired?: boolean}>}
 */
export async function resolveAuthorizedCategory({
  tabId,
  target,
  categoryText = '',
  authBrands = [],
  product = null,
  log,
  cache = sharedBrandCategoryCache,
  loadCatalog = loadVcCatalog,
}) {
  const sourceLabel = leafNameOf(categoryText) || leafNameOf(target?.name) || leafNameOf(product?.leafCategory) || '当前类目';
  let catalog = null;
  try {
    catalog = (await loadCatalog())?.catalog ?? null;
  } catch {
    catalog = null;
  }

  const triedIds = new Set();
  const fromCatalog = findAlternativeCategories({ target, categoryText, catalog, product });
  const first = await probeCandidates({ tabId, target, sourceLabel, candidates: fromCatalog, log, triedIds });
  if (first.loginRequired) return { loginRequired: true, error: LOGIN_MSG };
  if (first.target) {
    rememberBrandCategory(cache, target, first.target, first.note);
    return { target: first.target, note: first.note };
  }

  // 本地模板里的同类目都不在授权产品线（或模板里没有）时，到类目选择页实时搜索账号可见类目
  if (triedIds.size < MAX_CANDIDATE_CHECKS) {
    const live = await searchLiveCandidates(tabId, sourceLabel, log);
    if (live.loginRequired) return { loginRequired: true, error: LOGIN_MSG };
    if (live.results.length) {
      const fromSearch = findAlternativeCategories({
        target,
        categoryText,
        searchResults: live.results,
        product,
        excludeIds: triedIds,
      });
      const second = await probeCandidates({ tabId, target, sourceLabel, candidates: fromSearch, log, triedIds });
      if (second.loginRequired) return { loginRequired: true, error: LOGIN_MSG };
      if (second.target) {
        rememberBrandCategory(cache, target, second.target, second.note);
        return { target: second.target, note: second.note };
      }
    }
  }

  return {
    error: brandMismatchMessage({ target, categoryText, authBrands, alternatives: [] }),
  };
}
