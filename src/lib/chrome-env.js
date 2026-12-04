// chrome.* 封装：存储适配器、工作窗口与标签页、页面脚本执行
import { createItemRepository, createSettingsRepository, createThrottleRepository } from '../shared/store.js';
import { createBatchRepository } from '../shared/batch.js';
import { createMasterRepository } from '../shared/master-store.js';

export const chromeStorage = {
  async get(key) {
    const res = await chrome.storage.local.get(key);
    return res[key];
  },
  async set(key, value) {
    await chrome.storage.local.set({ [key]: value });
  },
};

export const itemRepo = createItemRepository(chromeStorage);
export const settingsRepo = createSettingsRepository(chromeStorage);
export const throttleRepo = createThrottleRepository(chromeStorage);
export const batchRepo = createBatchRepository(chromeStorage);
export const masterRepo = createMasterRepository(chromeStorage);

const SW_SLEEP_MAX_MS = 20000;
const timerSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pageHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/**
 * 任务面板切到后台超过 5 分钟后，Chrome 会把连续的定时器限流到约每分钟一次，批量任务看起来就像卡住了。
 * 面板在后台时改由 Service Worker 计时：每次唤醒都是一条扩展消息，不受这种限流。
 */
export async function sleep(ms) {
  if (!pageHidden()) return timerSleep(ms);
  for (let left = ms; left > 0; left -= SW_SLEEP_MAX_MS) {
    const chunk = Math.min(left, SW_SLEEP_MAX_MS);
    try {
      await chrome.runtime.sendMessage({ type: 'sleep', ms: chunk });
    } catch {
      await timerSleep(chunk);
    }
  }
}
export const randomBetween = (min, max) => min + Math.random() * Math.max(0, max - min);

const NAV_START_TIMEOUT_MS = 8000;
const NAV_LOAD_TIMEOUT_MS = 45000;
export const NAV_BLOCKED_MSG = '页面没有跳转（可能被“离开此网站？”拦截），请关闭该提示后重试';

/**
 * 工作窗口：发布和采集都直接用任务面板所在的浏览器窗口（新开标签页）；
 * 取不到时退回最近使用的普通窗口
 */
export async function getWorkWindow() {
  try {
    const win = await chrome.windows.getCurrent();
    if (win && win.type === 'normal' && !win.incognito) return win;
  } catch {
    /* 非页面环境没有“当前窗口” */
  }
  return chrome.windows.getLastFocused({ windowTypes: ['normal'] });
}

export function waitForTabComplete(tabId, timeoutMs = NAV_LOAD_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('页面加载超时')), timeoutMs);
    function finish(error, tab) {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      chrome.tabs.onRemoved.removeListener(removed);
      if (error) reject(error);
      else resolve(tab);
    }
    function removed(id) {
      if (id === tabId) finish(new Error('标签页在加载完成前已关闭'));
    }
    function check(tab) {
      if (tab.status === 'complete' && tab.url && tab.url !== 'about:blank' && !tab.pendingUrl) finish(null, tab);
    }
    function listener(id, info, tab) {
      if (id === tabId && info.status === 'complete') check(tab);
    }
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.onRemoved.addListener(removed);
    chrome.tabs.get(tabId).then(check, (error) => finish(error));
  });
}

/**
 * 等待一次新的导航：必须先进入 loading 再 complete。
 * 页面拦截跳转时不会进入 loading，此时报错，而不是把旧页面当成新页面继续执行。
 */
function waitForNavigation(tabId, { startTimeoutMs = NAV_START_TIMEOUT_MS, timeoutMs = NAV_LOAD_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let started = false;
    const startTimer = setTimeout(() => started || finish(new Error(NAV_BLOCKED_MSG)), startTimeoutMs);
    const loadTimer = setTimeout(() => finish(new Error('页面加载超时')), timeoutMs);
    function finish(err, tab) {
      clearTimeout(startTimer);
      clearTimeout(loadTimer);
      chrome.tabs.onUpdated.removeListener(listener);
      if (err) reject(err);
      else resolve(tab);
    }
    function listener(id, info, tab) {
      if (id !== tabId) return;
      if (info.status === 'loading') started = true;
      else if (info.status === 'complete' && started) finish(null, tab);
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

/**
 * 屏蔽页面的“离开此网站？”确认：工作标签页由插件驱动，跳转/关闭时不需要确认，
 * 否则 Chrome 弹窗会挡住跳转，任务一直卡住。
 */
export async function disarmBeforeUnload(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: function disarmBeforeUnloadInPage() {
        window.onbeforeunload = null;
        if (window.__JDMOVE_UNLOAD_DISARMED__) return;
        window.__JDMOVE_UNLOAD_DISARMED__ = true;
        // 京麦发布页（micro-app）的监听会先于我们追加的监听执行，抢顺序拦不住；
        // 直接让页面里的 preventDefault / returnValue 对 beforeunload 失效，Chrome 就不会弹确认框
        const proto = BeforeUnloadEvent.prototype;
        Object.defineProperty(proto, 'returnValue', { configurable: true, get: () => '', set: () => {} });
        Object.defineProperty(proto, 'preventDefault', { configurable: true, writable: true, value: () => {} });
        Object.defineProperty(window, 'onbeforeunload', { configurable: true, get: () => null, set: () => {} });
      },
    });
  } catch {
    /* about:blank、无权限页面或已关闭的标签页：没有需要屏蔽的提示 */
  }
}

/**
 * 在工作窗口中新开标签页并等待加载完成。
 * active=true（默认，用于 VC 发布页等需要前台激活的场景）；
 * active=false（用于后台静默采集，不切走当前标签页、不抢窗口焦点，并禁止内存节省自动休眠）。
 */
export async function openWorkTab(url, { active = true } = {}) {
  const win = await getWorkWindow();
  const tab = await chrome.tabs.create({ windowId: win.id, url, active });
  try {
    if (!active) await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    return await waitForTabComplete(tab.id);
  } catch (error) {
    await closeTab(tab.id);
    throw error;
  }
}

/**
 * 激活标签页并把它所在的窗口切到前台（最小化的先恢复）。
 * 窗口被遮挡或最小化时 Chrome 不渲染页面，京东商品页的详情区（视口内才加载）就不会加载。
 * @returns {Promise<boolean>} 是否切换成功；标签页/窗口已关闭时为 false
 */
export async function bringTabToFront(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.tabs.update(tabId, { active: true });
    const win = await chrome.windows.get(tab.windowId);
    await chrome.windows.update(win.id, win.state === 'minimized' ? { state: 'normal', focused: true } : { focused: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * 在已有标签页中跳转并等待新页面加载完成
 * @param {{startTimeoutMs?: number, timeoutMs?: number}} [opts]
 */
export async function navigateTab(tabId, url, opts) {
  await disarmBeforeUnload(tabId);
  const navigated = waitForNavigation(tabId, opts);
  try {
    await chrome.tabs.update(tabId, { url });
  } catch (e) {
    navigated.catch(() => undefined);
    throw e;
  }
  return navigated;
}

/**
 * 等标签页落到符合 pattern 的地址（页面自己跳转，如提交后跳到成功页）
 * @returns {Promise<string>} 落地地址；超时或标签页已关闭时返回 ''
 */
export async function waitForTabUrl(tabId, pattern, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      return '';
    }
    if (tab.url && pattern.test(tab.url)) return tab.url;
    if (Date.now() >= end) return '';
    await timerSleep(200);
  }
}

export async function closeTab(tabId) {
  await disarmBeforeUnload(tabId);
  try {
    await chrome.tabs.remove(tabId);
  } catch {
    /* 标签页可能已被用户关闭 */
  }
}

/**
 * 在页面主世界执行：先注入脚本文件，再调用 func(...args)
 * @returns {Promise<any>}
 */
export async function runInPage(tabId, files, func, args = []) {
  if (files.length) await chrome.scripting.executeScript({ target: { tabId }, files, world: 'MAIN' });
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args, world: 'MAIN' });
  if (res && res.error) throw new Error(res.error.message || String(res.error));
  return res ? res.result : undefined;
}

export const BACKEND_FILES = ['src/inject/backend-core.js', 'src/inject/backend-media.js'];
export const ITEM_FILES = ['src/inject/jd-price.js', 'src/inject/jd-detail.js', 'src/inject/jd-item-extract.js'];
export const B2B_ITEM_FILES = ['src/inject/jd-detail.js', 'src/inject/b2b-goods.js', 'src/inject/b2b-item-extract.js'];
export const SHOP_FILES = ['src/inject/jd-shop-list.js'];
export const BG_HOOK_ID = 'jdmove-bg-collect-hook';
export const BG_HOOK_FILES = ['src/inject/jd-bg-hook.js'];
export const BG_HOOK_MATCHES = [
  'https://item.jd.com/*',
  'https://item.m.jd.com/*',
  'https://npcitem.jd.hk/*',
  'https://item.jingdonghealth.cn/*',
];

/**
 * 采集期间动态注册 document_start 钩子：在京东商品页加载之前代理 IntersectionObserver，
 * 使后台标签页也能触发详情区懒加载；任务结束后通过 disableBgCollectHook 卸载，不打扰日常浏览。
 */
export async function enableBgCollectHook() {
  if (!chrome.scripting?.registerContentScripts) return false;
  try {
    await chrome.scripting.unregisterContentScripts({ ids: [BG_HOOK_ID] }).catch(() => {});
    await chrome.scripting.registerContentScripts([
      {
        id: BG_HOOK_ID,
        matches: BG_HOOK_MATCHES,
        js: BG_HOOK_FILES,
        runAt: 'document_start',
        world: 'MAIN',
        persistAcrossSessions: false,
      },
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function disableBgCollectHook() {
  if (!chrome.scripting?.unregisterContentScripts) return;
  await chrome.scripting.unregisterContentScripts({ ids: [BG_HOOK_ID] }).catch(() => {});
}

// VC 发布页 / 类目选择页：公共桥接（工具、属性、详情、发布商品/保存草稿）之上再加五份（发布页的字段/ERP/SKU 行、规格与 SKU属性抽屉、图片空间，类目选择页的子类目，上架模板读取）
export const VC_BACKEND_FILES = [
  ...BACKEND_FILES,
  'src/inject/backend-vc.js',
  'src/inject/backend-vc-drawer.js',
  'src/inject/backend-vc-images.js',
  'src/inject/backend-vc-category.js',
  'src/inject/backend-vc-template.js',
];

/** 调用 VC 发布页 / 类目选择页的桥接 API（注入的脚本比 callBackend 多四份，方法名以 vc 开头） */
export function callVcBackend(tabId, method, ...args) {
  return invokeBackend(tabId, VC_BACKEND_FILES, method, args);
}

/** 调用后台桥接 API：window.__JDMOVE__.backend[method](...args) */
export function callBackend(tabId, method, ...args) {
  return invokeBackend(tabId, BACKEND_FILES, method, args);
}

function invokeBackend(tabId, files, method, args) {
  return runInPage(
    tabId,
    files,
    async (name, params) => {
      const api = window.__JDMOVE__ && window.__JDMOVE__.backend;
      if (!api || typeof api[name] !== 'function') return { ok: false, error: `桥接方法不存在：${name}` };
      try {
        return await api[name](...params);
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    },
    [method, args],
  );
}
