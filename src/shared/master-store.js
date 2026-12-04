// 上架总表的记录（chrome.storage.local）：发布成功就先记在这里，任务结束后再写进总表文件；
// 文件写不进去（没设置位置、没授权、文件被占用）时记录不丢，下次再写
import { listingBrandTitle, MASTER_NAME_PENDING } from './master-sheet.js';
import { hasApplicationDetail } from './apply-list.js';

export const MASTER_KEY = 'masterRecords';
// 已写进文件的记录只留最近这么多条（文件才是总表；这里留着方便排查）
export const MASTER_WRITTEN_KEEP = 2000;

export const needsApplicationSku = (record) => !record.writtenAt && !record.sku && hasApplicationDetail(record);

/** 从旧版的本地快照还原名称。手填名称发布前已校验，expectedName 为页面品牌前缀加 SKU 行原文。 */
function restoreLegacyName(record) {
  if (!record.nameStatus || (record.writtenAt && record.name !== MASTER_NAME_PENDING)) return record;
  const brand = listingBrandTitle('', record.brand);
  const field = brand && record.expectedName?.startsWith(brand) ? record.expectedName.slice(brand.length) : '';
  const matchedManualName = field && (field === record.requestedName || record.expectedName === record.requestedName);
  const name = matchedManualName ? field : record.submittedName;
  if (!name?.trim() || name === MASTER_NAME_PENDING || name === record.name) return record;
  return { ...record, name, submittedName: name, writtenAt: record.sku ? undefined : record.writtenAt };
}

/**
 * @param {{get(key: string): Promise<any>, set(key: string, value: any): Promise<void>}} storage
 */
export function createMasterRepository(storage) {
  let chain = Promise.resolve();
  const serial = (fn) => {
    const locked = () => globalThis.navigator?.locks ? navigator.locks.request('jdmove-master-records', fn) : fn();
    const run = chain.then(locked, locked);
    chain = run.catch(() => undefined);
    return run;
  };
  /** @returns {Promise<import('./master-sheet.js').MasterRecord[]>} */
  const load = async () => ((await storage.get(MASTER_KEY)) ?? []).map(restoreLegacyName);

  return {
    list: () => load(),
    pending: async () => (await load()).filter((r) => !r.writtenAt && !needsApplicationSku(r)),
    skusPending: async () => (await load()).filter(needsApplicationSku),

    /** @param {import('./master-sheet.js').MasterRecord[]} records */
    add: (records) =>
      serial(async () => {
        if (!records.length) return;
        const list = await load();
        const ids = new Set(list.map((r) => r.id));
        await storage.set(MASTER_KEY, [...list, ...records.filter((r) => !ids.has(r.id))]);
      }),

    /** 申请单只用来补齐缺少的京东 SKU。 */
    resolveSkus: (updates) =>
      serial(async () => {
        if (!updates.length) return;
        const byId = new Map(updates.map(({ id, sku }) => [id, sku]));
        const list = await load();
        const next = list.map((record) => {
          const sku = byId.get(record.id);
          return needsApplicationSku(record) && /^\d{6,20}$/.test(sku ?? '') ? { ...record, sku } : record;
        });
        if (next.some((record, index) => record !== list[index])) await storage.set(MASTER_KEY, next);
      }),

    /** 只标记已写入的那份快照，未写入的记录继续保留。 */
    markWritten: (ids, now = Date.now(), snapshot = []) =>
      serial(async () => {
        const done = new Set(ids);
        const seen = new Map(snapshot.map((r) => [r.id, r]));
        const marked = (await load()).map((r) => {
          const old = seen.get(r.id);
          return done.has(r.id) && !needsApplicationSku(r) && (!old || (r.sku === old.sku && r.name === old.name))
            ? { ...r, writtenAt: now } : r;
        });
        const written = marked.filter((r) => r.writtenAt);
        const keep = new Set(written.slice(-MASTER_WRITTEN_KEEP).map((r) => r.id));
        await storage.set(MASTER_KEY, marked.filter((r) => !r.writtenAt || keep.has(r.id)));
      }),
  };
}
