// 批量任务执行器：在任务面板页面中运行（页面保持打开即可持续执行）
import { validateSettings } from '../shared/settings.js';
import { collectFailurePatch, itemTitle, publishResultPatch } from '../shared/store.js';
import { throttleRecord } from '../shared/publish-throttle.js';
import { masterRecords } from '../shared/master-sheet.js';
import { needsApplicationSku } from '../shared/master-store.js';
import { itemRepo, settingsRepo, throttleRepo, masterRepo, sleep, randomBetween, enableBgCollectHook, disableBgCollectHook } from './chrome-env.js';
import { collectUrl, closeCollectTab } from './collector.js';
import { publishVcItem } from './publisher-vc.js';
import { crawlShop } from './shop-crawler.js';

const MAX_LOG_LINES = 60;
const PAUSE_STATUSES = ['throttle', 'login'];
// 这些模式在采集窗口里打开京东商品页：结束时关闭采集标签页
const COLLECT_TAB_MODES = new Set(['collect']);

/**
 * @typedef {{mode: string, ids: string[], tally: Record<string, number>, paused: boolean, stopped: boolean, aborted: boolean,
 *   pauseReason: string, abortReason?: string, results: import('../shared/publish-report.js').PublishResult[]}} RunEndInfo
 *   results：发布任务里每个处理过的商品的结果（其他任务为空）
 */

/**
 * @param {{onChange: () => void, onLog: (line: string) => void,
 *   saveLocal?: (item: object, opts?: {raw?: object}) => Promise<{dir: string, saved: number, failed: string[]}|null>,
 *   readLocalImages?: (item: object) => Promise<object|null>,
 *   onRunEnd?: (info: RunEndInfo) => void}} hooks
 *   saveLocal 把商品写到本地存储位置（刚采集时带上页面原始数据 raw）；未设置存储位置时返回 null；
 *   onRunEnd 每轮批量任务（采集/发布/保存）结束后调用（上架表批次据此判断采集完了没有；发布结束后写上架总表文件）
 * @param {{publish?: (item: object, settings: object, log: (msg: string) => void) => Promise<object>}} [deps]
 *   publish：发布单个商品，默认 VC 自营发布流程（测试时替换）
 */
export function createQueueRunner({ onChange, onLog, saveLocal = async () => null, readLocalImages, onRunEnd = () => {} }, { publish = publishVcItem } = {}) {
  let state = { running: false, mode: null, currentId: null, stopRequested: false, pauseReason: '', pausedMode: null };
  const setState = (patch) => {
    state = { ...state, ...patch };
    onChange();
  };

  const itemLogger = (id) => {
    let lines = [];
    return {
      log: (msg) => {
        const line = `${new Date().toLocaleTimeString()} ${msg}`;
        lines = [...lines, line].slice(-MAX_LOG_LINES);
        onLog(`[${id}] ${msg}`);
        itemRepo.update(id, { log: lines });
      },
    };
  };

  async function waitDelay(seconds) {
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end && !state.stopRequested) await sleep(250);
  }

  async function saveLocalOne(item, raw = null) {
    try {
      const res = await saveLocal(item, raw ? { raw } : undefined);
      if (!res) return 'skip';
      await itemRepo.update(item.id, { local: { dir: res.dir, savedAt: Date.now(), failed: res.failed.length } });
      const miss = res.failed.length ? `，${res.failed.length} 张下载失败：${res.failed.join('、')}` : '';
      onLog(`[${item.id}] 已保存到本地：${res.dir}（图片 ${res.saved} 张${miss}）`);
      return 'ok';
    } catch (e) {
      await itemRepo.update(item.id, { local: { ...(item.local ?? {}), error: e.message } });
      onLog(`[${item.id}] 保存到本地失败：${e.message}`);
      return 'fail';
    }
  }

  async function collectOne(item, settings) {
    await itemRepo.update(item.id, { status: 'collecting', message: '' });
    const res = await collectUrl(item.url, settings.collect);
    if (res.status === 'ok') {
      const saved = await itemRepo.saveCollected(res.product, item.id);
      const msg = res.warnings.length ? `采集完成，但${res.warnings.join('、')}` : '采集完成';
      await itemRepo.update(saved.id, { message: msg });
      onLog(`[${item.id}] ${msg}：${res.product.title}`);
      await saveLocalOne(saved, res.raw);
      return 'ok';
    }
    const patch = collectFailurePatch(item, res);
    await itemRepo.update(item.id, patch);
    if (PAUSE_STATUSES.includes(res.status)) {
      setState({ pauseReason: res.message, pausedMode: 'collect' });
      return 'pause';
    }
    onLog(`[${item.id}] ${item.product ? patch.message : `采集失败：${res.message}`}`);
    return 'fail';
  }

  // 这一轮发布里每个商品的结果（随 onRunEnd 带出，任务面板据此弹出发布结果、生成失败表格）
  let publishResults = [];

  /** 发布成功：记进上架总表（任务结束后写进文件），移出任务列表。 */
  async function finishPublished(item, res, records, log) {
    const known = new Map((await masterRepo.list()).filter((r) => r.sku).map((r) => [r.sku, r]));
    for (const r of records.filter((x) => known.has(x.sku))) {
      const prev = known.get(r.sku);
      const when = prev.publishedAt ? `，${new Date(prev.publishedAt).toLocaleString()} 发布` : '';
      log(`注意：商品编码sku ${r.sku} 已经记给过 ${prev.name || prev.sourceSku || '别的商品'}${when}，可能串号，请到 VC 后台核对`);
    }
    await masterRepo.add(records);
    const skus = records.map((r) => r.sku).filter(Boolean);
    const skuText = skus.length ? skus.join('、') : records.some(needsApplicationSku) ? '待按申请单回填' : '没拿到，留空';
    await itemRepo.finishPublished(item.id);
    log(`结果：${res.message}；已记入上架总表（商品编码sku ${skuText}），已移出任务列表`);
  }

  /** @returns {import('../shared/publish-report.js').PublishResult} */
  const publishResult = (item, res, records = []) => ({
    id: item.id,
    status: res.status,
    message: res.message ?? '',
    title: itemTitle(item),
    refUrl: item.url ?? '',
    skus: records.map((r) => r.sku).filter(Boolean),
    name: records[0]?.name ?? '',
    pendingSkuId: records.find(needsApplicationSku)?.id,
  });

  async function publishOne(item, settings) {
    await itemRepo.update(item.id, { status: 'publishing', message: '' });
    const { log } = itemLogger(item.id);
    let res;
    try {
      res = await publish(item, settings, log, { readLocalImages });
    } catch (error) {
      res = { status: 'need_action', message: `发布流程中断：${error?.message || String(error)}。请先核对京麦商品审核记录` };
    }
    if (res.status === 'published') {
      const records = masterRecords({ item, res });
      publishResults = [...publishResults, publishResult(item, res, records)];
      try {
        await finishPublished(item, res, records, log);
      } catch (error) {
        throw new Error(`SKU ${item.id} 已发布，本地记录处理失败：${error.message}`);
      }
    } else {
      publishResults = [...publishResults, publishResult(item, res)];
      await itemRepo.update(item.id, publishResultPatch(item, res));
      log(`结果：${res.message}`);
    }
    // 限流时店铺暂时不能保存任何新商品：整批暂停，记下建议的冷却时间
    if (res.status === 'throttle') {
      await throttleRepo.set(throttleRecord({ message: res.message, now: Date.now(), cooldownMin: settings.publish.throttleCooldownMin }));
      setState({ pauseReason: res.message, pausedMode: 'publish' });
      return 'pause';
    }
    if (res.status === 'published' && (await throttleRepo.get())) await throttleRepo.clear();
    return res.message?.includes('重新登录') ? 'pause' : 'ok';
  }

  /** 每种批量任务：单条处理函数 + 两条之间的间隔（秒） */
  function modeRunner(mode, settings) {
    const runners = {
      collect: [(item) => collectOne(item, settings), () => randomBetween(settings.collect.minDelaySec, settings.collect.maxDelaySec)],
      publish: [(item) => publishOne(item, settings), () => settings.publish.delaySec],
      save: [(item) => saveLocalOne(item), () => 0],
    };
    const [handle, delay] = runners[mode];
    return { handle, delay };
  }

  async function run(mode, ids) {
    if (state.running) return;
    const { value: settings } = validateSettings(await settingsRepo.get());
    const { handle, delay } = modeRunner(mode, settings);
    setState({ running: true, mode, stopRequested: false, pauseReason: '', pausedMode: null });
    publishResults = [];
    let paused = false;
    let aborted = false;
    let abortReason = '';
    let tally = {};
    const useBgHook = mode === 'collect' && settings.collect.backgroundMode;
    try {
      if (useBgHook) await enableBgCollectHook();
      for (const [idx, id] of ids.entries()) {
        if (state.stopRequested) break;
        const item = await itemRepo.findById(id);
        if (!item) continue;
        setState({ currentId: id });
        const outcome = await handle(item);
        tally = { ...tally, [outcome]: (tally[outcome] ?? 0) + 1 };
        if (outcome === 'pause') {
          paused = true;
          onLog(`已暂停：${state.pauseReason || '需要人工处理'}`);
          break;
        }
        const wait = delay();
        if (idx < ids.length - 1 && wait > 0) await waitDelay(wait);
      }
    } catch (e) {
      aborted = true;
      abortReason = e?.message || String(e);
      onLog(`任务异常中止：${abortReason}`);
    } finally {
      if (useBgHook) await disableBgCollectHook();
      // 暂停时保留采集页：频控/验证需要用户在该页面手动处理
      if (COLLECT_TAB_MODES.has(mode) && !paused) await closeCollectTab().catch((e) => onLog(`关闭采集标签页失败：${e.message}`));
      const stopped = state.stopRequested;
      setState({ running: false, currentId: null, mode: null });
      notifyEnd({ mode, ids, tally, paused, stopped, aborted, abortReason, pauseReason: paused ? state.pauseReason : '', results: publishResults });
    }
  }

  function notifyEnd(info) {
    try {
      onRunEnd(info);
    } catch (e) {
      onLog(`任务结束后的处理出错：${e.message}`);
    }
  }

  const pageLabel = (s) =>
    s.kind === 'spu' ? `展开规格 ${s.pageNo}/${s.pageCount}` : `${s.label ? `${s.label} ` : ''}第 ${s.pageNo}${s.pageCount ? `/${s.pageCount}` : ''} 页`;
  const foundNote = (s) =>
    s.kind === 'spu'
      ? `SKU ${s.spu} ${s.found ? `共 ${s.found} 个规格` : '没读到规格（已用列表上显示的规格）'}，新找到 ${s.added.length} 个商品`
      : `新找到 ${s.added.length} 个商品`;

  /** 每抓完一页/展开一个 SPU 就加入任务列表（以前发布过的也加入），同时写入顺带抓到的商品名称 */
  async function addShopPage(s) {
    const ids = [...new Set([...s.added, ...Object.keys(s.titles ?? {})])];
    const { added } = await itemRepo.addTasks(ids, { titles: s.titles });
    setState({ currentId: pageLabel(s) });
    const listTotal = s.total != null ? `，本列表共 ${s.total} 件` : '';
    onLog(`店铺${pageLabel(s)}：${foundNote(s)}，新增任务 ${added.length} 个（累计 ${s.skus.length}${listTotal}）`);
  }

  // 抓取店铺全部商品链接：每抓完一页就加入任务列表，中途暂停/停止也不会丢失已抓到的商品
  async function runShop(input) {
    if (state.running) return;
    const { value: settings } = validateSettings(await settingsRepo.get());
    setState({ running: true, mode: 'shop', currentId: null, stopRequested: false, pauseReason: '', pausedMode: null });
    let paused = false;
    try {
      const res = await crawlShop(input, {
        backgroundMode: settings.collect.backgroundMode,
        shouldStop: () => state.stopRequested,
        onPage: (s) => addShopPage(s),
      });
      const found = res.state.skus.length;
      const kept = '已加入任务列表';
      if (PAUSE_STATUSES.includes(res.status)) {
        paused = true;
        setState({ pauseReason: res.message, pausedMode: 'shop' });
        onLog(`抓取店铺已暂停：${res.message}（已抓到的 ${found} 个商品${kept}）`);
      } else if (res.status === 'error') {
        onLog(`抓取店铺失败：${res.message}${found ? `（已抓到的 ${found} 个商品${kept}）` : ''}`);
      } else {
        onLog(res.status === 'stopped' ? `抓取店铺已停止：共找到 ${found} 个商品` : `抓取店铺完成：${res.message}`);
      }
    } catch (e) {
      onLog(`抓取店铺异常中止：${e.message}`);
    } finally {
      // 暂停时保留店铺页：频控/验证需要用户在该页面手动处理
      if (!paused) await closeCollectTab().catch((e) => onLog(`关闭采集标签页失败：${e.message}`));
      setState({ running: false, currentId: null, mode: null });
    }
  }

  return {
    getState: () => state,
    crawlShop: runShop,
    collect: (ids) => run('collect', ids),
    publish: (ids) => run('publish', ids),
    saveLocal: (ids) => run('save', ids),
    stop: () => setState({ stopRequested: true }),
  };
}
