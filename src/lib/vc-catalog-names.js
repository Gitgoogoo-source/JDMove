import { closeTab, navigateTab, openWorkTab, runInPage } from './chrome-env.js';

export const VC_CATALOG_URL = 'https://wares-jdm.jd.com/ware/wareList?businessModel=1';
const SKU_PER_QUERY = 10;
const QUERY_WAIT_MS = 6000;

/** 主世界：用「全部商品」的 SKU 编码查询，从商品行或展开后的 SKU 行读取名称。 */
export async function readCatalogNamesInPage(skus, waitMs) {
  if (location.hostname !== 'wares-jdm.jd.com' || location.pathname !== '/ware/wareList') return {};
  const timeout = Date.now() + waitMs;
  const pause = () => new Promise((resolve) => setTimeout(resolve, 200));
  const visible = (el) => el.getClientRects().length > 0;
  let field;
  let button;
  do {
    field = [...document.querySelectorAll('input')].find((el) =>
      visible(el) && [...(el.labels ?? [])].some((label) => label.textContent.trim() === 'SKU编码'));
    button = [...document.querySelectorAll('button')].find((el) => visible(el) && el.textContent.trim() === '查询' && !el.disabled);
    const catalog = document.querySelector('[role="tab"][aria-selected="true"]')?.textContent.trim() === '全部商品';
    if (field && button && catalog) break;
    if (Date.now() >= timeout) return {};
    await pause();
  } while (true);

  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setValue.call(field, skus.join(','));
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await Promise.resolve();
  button.click();

  const wanted = new Set(skus);
  const read = () => {
    const roots = [...document.querySelectorAll('*')].filter((el) => el.__vue_app__ && el._vnode).map((el) => el._vnode);
    const hits = new Map();
    for (let seen = 0; seen < 20000 && roots.length; seen += 1) {
      const vnode = roots.pop();
      if (!vnode || typeof vnode !== 'object') continue;
      const component = vnode.component;
      if (component) {
        const rows = component.type?.name === 'JdProVTable' ? component.props?.data : null;
        for (const row of Array.isArray(rows) ? rows : []) {
          const entries = Array.isArray(row?.skuInfoVOList) ? [row, ...row.skuInfoVOList] : [row];
          for (const entry of entries) {
            const sku = String(entry?.skuId ?? '');
            const name = typeof entry?.skuName === 'string' ? entry.skuName : '';
            if (!wanted.has(sku) || !name.trim()) continue;
            const names = hits.get(sku) ?? new Set();
            names.add(name);
            hits.set(sku, names);
          }
        }
        roots.push(component.subTree);
      }
      if (vnode.suspense) roots.push(vnode.suspense.activeBranch);
      if (Array.isArray(vnode.children)) roots.push(...vnode.children);
    }
    return Object.fromEntries([...hits].filter(([, names]) => names.size === 1).map(([sku, names]) => [sku, [...names][0]]));
  };

  for (;;) {
    const names = read();
    if (Object.keys(names).length === wanted.size || Date.now() >= timeout) return names;
    await pause();
  }
}

/** 用已有工作标签页或新建的后台标签页查询商品名称。 */
export async function lookupCatalogNames(skuIds, { tabId } = {}) {
  const skus = [...new Set(skuIds.map(String).filter((sku) => /^\d{6,20}$/.test(sku)))];
  if (!skus.length) return {};
  const tab = tabId == null ? await openWorkTab(VC_CATALOG_URL, { active: false }) : null;
  try {
    if (!tab) await navigateTab(tabId, VC_CATALOG_URL);
    const names = {};
    for (let offset = 0; offset < skus.length; offset += SKU_PER_QUERY) {
      const group = skus.slice(offset, offset + SKU_PER_QUERY);
      const result = await runInPage(tab?.id ?? tabId, [], readCatalogNamesInPage, [group, QUERY_WAIT_MS]);
      for (const sku of group) {
        if (typeof result?.[sku] === 'string' && result[sku].trim()) names[sku] = result[sku];
      }
    }
    return names;
  } finally {
    if (tab) await closeTab(tab.id);
  }
}

/** 申请详情来自指定的申请单。SKU 列存在编号且只对应一个 SKU 时才认领。 */
export async function readSkuInApplyDetailsPage(applyId, waitMs) {
  if (location.hostname !== 'wares-jdm.jd.com' || location.pathname !== '/vcProductPublish/detail' ||
      new URL(location.href).searchParams.get('applyId') !== applyId) return '';
  const timeout = Date.now() + waitMs;
  for (;;) {
    const skus = new Set();
    for (const table of document.querySelectorAll('table')) {
      const column = [...table.querySelectorAll('thead tr:last-child th')].findIndex((th) => th.innerText.trim() === 'SKUID');
      if (column < 0) continue;
      for (const row of table.querySelectorAll('tbody tr')) {
        const sku = row.cells[column]?.innerText.split('\n').map((text) => text.trim()).find((text) => /^\d{6,20}$/.test(text));
        if (sku) skus.add(sku);
      }
    }
    if (skus.size) return skus.size === 1 ? [...skus][0] : '';
    if (Date.now() >= timeout) return '';
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** 列表之外的旧申请也能按精确申请单号重查 SKU。 */
export async function lookupApplicationSku({ applyId, categoryId }) {
  if (!/^[\w-]{4,64}$/.test(applyId ?? '') || !/^\d+$/.test(categoryId ?? '')) return '';
  const url = new URL('https://wares-jdm.jd.com/vcProductPublish/detail');
  url.search = new URLSearchParams({ categoryId, publishPageType: '8', applyId });
  const tab = await openWorkTab(url.href, { active: false });
  try {
    const sku = await runInPage(tab.id, [], readSkuInApplyDetailsPage, [applyId, QUERY_WAIT_MS]);
    return /^\d{6,20}$/.test(sku ?? '') ? sku : '';
  } finally {
    await closeTab(tab.id);
  }
}

/** 只查询已发布的记录。先补齐 SKU，再按 SKU 核对名称。 */
export async function reconcileMasterNames(masterRepo, { lookupNames = lookupCatalogNames, lookupSku = lookupApplicationSku } = {}) {
  const identified = [];
  for (const record of await masterRepo.namesPending()) {
    const sku = record.sku || await lookupSku(record).catch(() => '');
    if (sku) identified.push({ record, sku });
  }
  if (!identified.length) return [];
  const names = await lookupNames(identified.map(({ sku }) => sku)).catch(() => ({}));
  const updates = identified.flatMap(({ record, sku }) => {
    const name = names[sku];
    return name || sku !== record.sku ? [{ id: record.id, sku, name, expectedName: record.expectedName, requestedName: record.requestedName }] : [];
  });
  await masterRepo.resolveNames(updates);
  return updates;
}
