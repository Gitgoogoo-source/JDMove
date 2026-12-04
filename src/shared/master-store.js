// 上架总表的记录（chrome.storage.local）：发布成功就先记在这里，任务结束后再写进总表文件；
// 文件写不进去（没设置位置、没授权、文件被占用）时记录不丢，下次再写
export const MASTER_KEY = 'masterRecords';
// 已写进文件的记录只留最近这么多条（文件才是总表；这里留着方便排查）
export const MASTER_WRITTEN_KEEP = 2000;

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
  const load = async () => (await storage.get(MASTER_KEY)) ?? [];
  const canLookup = (r) => Boolean(r.sku || (r.applyId && /^\d+$/.test(String(r.categoryId ?? ''))));
  const needsName = (r) => r.nameStatus === 'pending' && canLookup(r);
  const isPending = (r) => !r.writtenAt && !(needsName(r) && !r.sku);

  return {
    list: () => load(),
    pending: async () => (await load()).filter(isPending),
    namesPending: async () => (await load()).filter(needsName),

    /** @param {import('./master-sheet.js').MasterRecord[]} records */
    add: (records) =>
      serial(async () => {
        if (!records.length) return;
        const list = await load();
        const ids = new Set(list.map((r) => r.id));
        await storage.set(MASTER_KEY, [...list, ...records.filter((r) => !ids.has(r.id))]);
      }),

    /** 异步回读只更新同一条记录，待写入的文件快照可能需要重写。 */
    resolveNames: (updates) =>
      serial(async () => {
        if (!updates.length) return;
        const byId = new Map(updates.map((update) => [update.id, update]));
        const list = await load();
        const next = list.map((record) => {
          const update = byId.get(record.id);
          if (!needsName(record) || !update?.sku || (record.sku && record.sku !== update.sku)) return record;
          if (update.name) return { ...record, sku: update.sku, name: update.name, nameStatus: 'verified', writtenAt: undefined };
          return record.sku ? record : { ...record, sku: update.sku };
        });
        if (next.some((record, index) => record !== list[index])) await storage.set(MASTER_KEY, next);
      }),

    /** 标记对应快照已写入；仍待回读的记录不会被清理。 */
    markWritten: (ids, now = Date.now(), snapshot = []) =>
      serial(async () => {
        const done = new Set(ids);
        const seen = new Map(snapshot.map((r) => [r.id, r]));
        const marked = (await load()).map((r) => {
          const old = seen.get(r.id);
          return done.has(r.id) && (!old || (r.sku === old.sku && r.name === old.name && r.nameStatus === old.nameStatus))
            ? { ...r, writtenAt: now } : r;
        });
        const written = marked.filter((r) => r.writtenAt && !needsName(r));
        const keep = new Set(written.slice(-MASTER_WRITTEN_KEEP).map((r) => r.id));
        await storage.set(MASTER_KEY, marked.filter((r) => !r.writtenAt || needsName(r) || keep.has(r.id)));
      }),
  };
}
