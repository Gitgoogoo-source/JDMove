// 任务面板里的“上架总表”：选总表所在的文件夹（一般是项目根目录）、授权、把发布成功的商品写进 上架总表.xlsx
import { chooseMasterDir, accessMasterDir } from '../lib/storage-location.js';
import { appendMasterFile, readMasterName, updateMasterName } from '../lib/master-file.js';
import { lookupCatalogNames, reconcileMasterNames } from '../lib/vc-catalog-names.js';
import { MASTER_FILE_NAME } from '../shared/master-sheet.js';

const UNSET_HINT = `还没有设置上架总表的位置：点“上架总表”选择项目根目录，发布成功的商品会写进 ${MASTER_FILE_NAME}`;

/**
 * @typedef {{state: 'written'|'waiting'|'error'|'busy'|'none', text: string}} FlushResult
 *   waiting：没设置位置或没授权，记录留着等用户点“上架总表”
 */

/**
 * @param {{masterRepo: ReturnType<typeof import('../shared/master-store.js').createMasterRepository>,
 *   onLog: (line: string) => void, onChange: () => void}} deps
 */
export function createMasterController({ masterRepo, onLog, onChange }) {
  let current = { handle: null, state: 'unset' };
  let pending = 0;
  let namesPending = 0;
  let writing = false;
  let checking = false;

  async function refreshPending() {
    const [records, names] = await Promise.all([masterRepo.pending(), masterRepo.namesPending()]);
    pending = records.length;
    namesPending = names.length;
    onChange();
  }

  async function refresh(interactive = false) {
    try {
      current = await accessMasterDir({ interactive });
    } catch (e) {
      onLog(`上架总表的文件夹不可用：${e.message}`);
      current = { handle: current.handle, state: 'denied' };
    }
    await refreshPending();
    return current.state;
  }

  /**
   * 把待写入的记录写进文件；没有权限时只提示（任务结束时不能弹授权窗口，要等用户点击）
   * @returns {Promise<FlushResult>}
   */
  async function flush() {
    const records = await masterRepo.pending();
    pending = records.length;
    if (!records.length || writing) {
      await refreshPending();
      if (writing) return { state: 'busy', text: '正在写入上架总表' };
      if (namesPending) return { state: 'waiting', text: `${namesPending} 个商品的名称待核对` };
      return { state: 'none', text: '' };
    }
    if (current.state !== 'granted') {
      const text = current.state === 'unset' ? `${records.length} 个商品待写入上架总表。${UNSET_HINT}` : `${records.length} 个商品待写入上架总表：请点“上架总表”授权写入 ${current.handle?.name ?? ''}/${MASTER_FILE_NAME}`;
      onLog(text);
      onChange();
      return { state: 'waiting', text };
    }
    writing = true;
    try {
      const res = await appendMasterFile(current.handle, records);
      await masterRepo.markWritten([...res.added, ...res.updated, ...res.duplicate], Date.now(), records);
      await refreshPending();
      const dup = res.duplicate.length ? `，${res.duplicate.length} 个商品编码已在总表里（没有重复写）` : '';
      const updated = res.updated.length ? `，补写 ${res.updated.length} 个商品名称` : '';
      const waiting = namesPending ? `，${namesPending} 个名称待核对` : '';
      const text = `已写入上架总表 ${res.file}：新增 ${res.added.length} 行${updated}${dup}，总表共 ${res.rows} 行${waiting}`;
      onLog(text);
      return { state: 'written', text };
    } catch (e) {
      const text = `写入上架总表失败（记录还在，下次任务结束或点“上架总表”时再写）：${e.message}`;
      onLog(text);
      return { state: 'error', text };
    } finally {
      writing = false;
      await refreshPending();
    }
  }

  async function retryNames() {
    if (checking) return;
    checking = true;
    try {
      const updates = await reconcileMasterNames(masterRepo);
      for (const { sku, name, expectedName, requestedName } of updates) {
        if (!name) onLog(`已找回 SKU ${sku}，名称待核对`);
        else if (expectedName && expectedName !== name) onLog(`SKU ${sku} 名称有差异，手填「${requestedName}」，京麦「${name}」`);
        else onLog(`已核对 SKU ${sku} 的京麦名称「${name}」`);
      }
      await refreshPending();
      if (current.state === 'granted' && pending) await flush();
    } finally {
      checking = false;
    }
  }

  async function checkName() {
    if (current.state !== 'granted') await refresh(true);
    if (current.state !== 'granted') return onLog('请先用「上架总表」选择目录并授权');
    const raw = prompt('输入总表里的京东商品编码 SKU');
    if (raw == null) return;
    const sku = raw.trim();
    if (!/^\d{6,20}$/.test(sku)) return onLog('请输入有效的京东商品编码 SKU');
    const dir = current.handle;
    const previousName = await readMasterName(dir, sku);
    const name = (await lookupCatalogNames([sku]))[sku];
    if (!name) return onLog(`京麦未返回 SKU ${sku} 的名称，请检查登录状态和商品编码`);
    if (previousName === name) return onLog(`SKU ${sku} 的总表名称已与京麦一致`);
    if (!confirm(`更新上架总表中 SKU ${sku} 的名称？\n\n总表：${previousName || '（空）'}\n京麦：${name}`)) return;
    if (await updateMasterName(dir, { sku, previousName, name })) onLog(`已更新 SKU ${sku} 的总表名称「${name}」`);
  }

  return {
    init: async () => {
      await refresh(false);
      if (namesPending) await retryNames();
    },
    retryNames: () => retryNames().catch((e) => onLog(`核对发布名称失败：${e.message}`)),
    checkName: () => checkName().catch((e) => onLog(`校对总表名称失败：${e.message}`)),
    label() {
      const wait = `${pending ? `（待写入 ${pending}）` : ''}${namesPending ? `（名称待核对 ${namesPending}）` : ''}`;
      if (current.state === 'unset') return `上架总表：未设置${wait}`;
      const name = current.handle?.name ?? '';
      return current.state === 'granted' ? `上架总表：${name}${wait}` : `上架总表：${name}（需授权）${wait}`;
    },
    title: () =>
      current.state === 'unset'
        ? `选择项目根目录：发布成功的商品写进这个文件夹里的 ${MASTER_FILE_NAME}`
        : `发布成功的商品写进 ${current.handle?.name ?? ''}/${MASTER_FILE_NAME}；点击授权并写入待写入的商品，没有待写入的时可以更换文件夹`,

    /** 点击“上架总表”：未设置时选文件夹；需授权时授权；有待写入的就写；都写完了时可以换文件夹 */
    async click() {
      if (current.state === 'prompt' || current.state === 'denied') await refresh(true);
      const choose = current.state === 'unset' || (current.state === 'granted' && !pending && !namesPending && confirm(`要更换上架总表所在的文件夹吗？（现在是 ${current.handle?.name}）`));
      if (choose) {
        try {
          const handle = await chooseMasterDir();
          if (!handle) return;
          await refresh(true);
          onLog(`上架总表位置已设为：${handle.name}/${MASTER_FILE_NAME}`);
        } catch (e) {
          return onLog(`选择上架总表的文件夹失败：${e.message}`);
        }
      }
      await retryNames();
      if (pending || current.state !== 'granted') await flush();
    },

    /**
     * 每轮发布结束后写文件；返回写入结果（发布结果弹窗里显示）
     * @returns {Promise<FlushResult|null>}
     */
    onRunEnd(info) {
      if (info.mode !== 'publish') return Promise.resolve(null);
      return flush().catch((e) => {
        const text = `写入上架总表失败：${e.message}`;
        onLog(text);
        return { state: 'error', text };
      });
    },

    /** 有新记录时更新按钮上的待写入数量 */
    refreshPending,
  };
}
