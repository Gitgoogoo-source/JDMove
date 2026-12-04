import { closeTab, navigateTab, openWorkTab, runInPage } from './chrome-env.js';
import { hasApplicationDetail } from '../shared/apply-list.js';

const QUERY_WAIT_MS = 10000;
const SKU_RETRY_DELAY_MS = 60_000;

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
export async function lookupApplicationSku({ applyId, categoryId }, { tabId } = {}) {
  if (!hasApplicationDetail({ applyId, categoryId })) return '';
  const url = new URL('https://wares-jdm.jd.com/vcProductPublish/detail');
  url.search = new URLSearchParams({ categoryId, publishPageType: '8', applyId });
  const tab = tabId == null ? await openWorkTab(url.href, { active: false }) : null;
  try {
    if (!tab) await navigateTab(tabId, url.href);
    const sku = await runInPage(tab?.id ?? tabId, [], readSkuInApplyDetailsPage, [applyId, QUERY_WAIT_MS]);
    return /^\d{6,20}$/.test(sku ?? '') ? sku : '';
  } finally {
    if (tab) await closeTab(tab.id);
  }
}

/** 发布时只拿到申请单号的记录，稍后按该申请单补齐京东分配的 SKU。 */
export async function reconcileMasterSkus(masterRepo, { lookupSku = lookupApplicationSku, now = Date.now() } = {}) {
  const updates = [];
  for (const record of await masterRepo.skusPending()) {
    if (Number(record.publishedAt) + SKU_RETRY_DELAY_MS > now) continue;
    const sku = await lookupSku(record).catch(() => '');
    if (sku) updates.push({ id: record.id, sku });
  }
  if (updates.length) await masterRepo.resolveSkus(updates);
  return updates;
}
