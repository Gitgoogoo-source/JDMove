// 注入到京东商品页（MAIN world，document_start）执行，仅在开启后台静默采集期间由扩展动态注册。
// 作用：轻量代理 window.IntersectionObserver（不主动触发时对页面 100% 透明），
// 当采集标签页在后台/被遮挡导致 Chrome 暂停渲染时，由采集脚本显式调用
// window.__JDMOVE_BG__.triggerDetailIntersection() 触发京东详情区的懒加载观察回调，
// 让页面自己的代码正常发起 pc_item_getWareGraphic 请求并渲染 #detail-main。
(() => {
  const G = globalThis;
  if (G.__JDMOVE_BG__) return;

  const OriginalIO = G.IntersectionObserver;
  const records = new Set();
  const byObserver = new WeakMap();

  if (typeof OriginalIO === 'function') {
    class HookedIntersectionObserver extends OriginalIO {
      constructor(callback, options) {
        super(callback, options);
        const rec = { observer: this, callback, options, targets: new Set() };
        byObserver.set(this, rec);
        records.add(rec);
      }

      observe(target) {
        const rec = byObserver.get(this);
        if (rec && target) rec.targets.add(target);
        return super.observe(target);
      }

      unobserve(target) {
        const rec = byObserver.get(this);
        if (rec) rec.targets.delete(target);
        return super.unobserve(target);
      }

      disconnect() {
        const rec = byObserver.get(this);
        if (rec) {
          rec.targets.clear();
          records.delete(rec);
        }
        return super.disconnect();
      }
    }

    try {
      G.IntersectionObserver = HookedIntersectionObserver;
    } catch {
      /* 极少数只读环境跳过 */
    }
  }

  // 后台标签页里 Chrome 会暂停 requestAnimationFrame：仅在主动触发详情加载后的短窗口内
  // 对仍在排队的 rAF 用 setTimeout 补发一次，避免影响平时运行或造成持续 CPU 消耗。
  const origRAF = typeof G.requestAnimationFrame === 'function' ? G.requestAnimationFrame.bind(G) : null;
  const origCancelRAF = typeof G.cancelAnimationFrame === 'function' ? G.cancelAnimationFrame.bind(G) : null;
  const pendingRAF = new Map();
  let boostUntil = 0;

  const nowTs = () => (typeof G.performance?.now === 'function' ? G.performance.now() : Date.now());
  const isHidden = () => typeof G.document !== 'undefined' && G.document.visibilityState === 'hidden';

  function runPendingRAF(id) {
    const fn = pendingRAF.get(id);
    if (!fn) return;
    pendingRAF.delete(id);
    try {
      fn(nowTs());
    } catch {
      /* 页面自身回调异常不中断其他回调 */
    }
  }

  if (origRAF && origCancelRAF) {
    const wrappedRAF = (cb) => {
      if (typeof cb !== 'function') return origRAF(cb);
      const id = origRAF((ts) => {
        if (!pendingRAF.delete(id)) return;
        cb(ts);
      });
      pendingRAF.set(id, cb);
      if (isHidden() && Date.now() < boostUntil) {
        setTimeout(() => runPendingRAF(id), 16);
      }
      return id;
    };
    const wrappedCancelRAF = (id) => {
      pendingRAF.delete(id);
      return origCancelRAF(id);
    };
    try {
      G.requestAnimationFrame = wrappedRAF;
      G.cancelAnimationFrame = wrappedCancelRAF;
    } catch {
      /* 忽略不可写环境 */
    }
  }

  function flushPendingRAF(windowMs = 4000) {
    boostUntil = Math.max(boostUntil, Date.now() + windowMs);
    if (!isHidden() || !pendingRAF.size) return 0;
    const ids = Array.from(pendingRAF.keys());
    for (const id of ids) setTimeout(() => runPendingRAF(id), 16);
    return ids.length;
  }

  const DETAIL_SELECTORS = ['.imgtext-ske', '#SPXQ-title', '#detail-main', '#J-detail-content', '#detail'];

  function detailAnchors() {
    const doc = G.document;
    if (!doc || typeof doc.querySelectorAll !== 'function') return [];
    const nodes = [];
    for (const sel of DETAIL_SELECTORS) {
      for (const el of doc.querySelectorAll(sel)) {
        if (!nodes.includes(el)) nodes.push(el);
        if (sel === '#SPXQ-title' && el.parentElement && !nodes.includes(el.parentElement)) {
          nodes.push(el.parentElement);
        }
      }
    }
    return nodes;
  }

  function relatesTo(target, anchors) {
    for (const anchor of anchors) {
      if (target === anchor) return true;
      if (typeof anchor.contains === 'function' && anchor.contains(target)) return true;
      if (typeof target.contains === 'function' && target.contains(anchor)) return true;
    }
    return false;
  }

  function makeEntry(target) {
    const viewW = Number(G.innerWidth) || 1280;
    const viewH = Number(G.innerHeight) || 800;
    const fallbackRect = { top: 0, left: 0, right: viewW, bottom: viewH, width: viewW, height: viewH, x: 0, y: 0 };
    let rect = fallbackRect;
    if (typeof target.getBoundingClientRect === 'function') {
      try {
        const r = target.getBoundingClientRect();
        if (r && (r.width > 0 || r.height > 0)) rect = r;
      } catch {
        /* 退回视口尺寸 */
      }
    }
    return {
      time: nowTs(),
      rootBounds: fallbackRect,
      boundingClientRect: rect,
      intersectionRect: rect,
      isIntersecting: true,
      isVisible: true,
      intersectionRatio: 1,
      target,
    };
  }

  function invokeRecord(rec, targets) {
    if (!targets.length || typeof rec.callback !== 'function') return 0;
    try {
      rec.callback(targets.map(makeEntry), rec.observer);
      return targets.length;
    } catch {
      return 0;
    }
  }

  /**
   * 主动触发详情区对应的 IntersectionObserver 回调，并兼容派发 scroll / 唤醒后台 rAF。
   * @param {{all?: boolean}} [opts] all=true 时触发页面上所有已挂载的 observer 目标（兜底重试用）
   * @returns {{matched: number, triggered: number, rafFlushed: number}}
   */
  function triggerDetailIntersection({ all = false } = {}) {
    const anchors = detailAnchors();
    let matched = 0;
    let triggered = 0;

    for (const rec of [...records]) {
      const live = Array.from(rec.targets).filter((el) => el && el.isConnected !== false);
      if (!live.length) continue;
      const targets = all ? live : live.filter((el) => relatesTo(el, anchors));
      if (!targets.length) continue;
      matched += targets.length;
      triggered += invokeRecord(rec, targets);
    }

    // 没精准命中任何详情观察器（例如页面改了骨架类名或监听挂在外层容器）时，退回触发全部活跃观察器
    if (!all && matched === 0) {
      for (const rec of [...records]) {
        const live = Array.from(rec.targets).filter((el) => el && el.isConnected !== false);
        if (!live.length) continue;
        matched += live.length;
        triggered += invokeRecord(rec, live);
      }
    }

    // 兼容同时监听 scroll 事件触发懒加载的旧版模块
    if (typeof G.dispatchEvent === 'function' && typeof G.Event === 'function') {
      try {
        G.dispatchEvent(new G.Event('scroll'));
      } catch {
        /* 忽略 */
      }
    }

    const rafFlushed = flushPendingRAF();
    return { matched, triggered, rafFlushed };
  }

  G.__JDMOVE_BG__ = {
    triggerDetailIntersection,
    /** 仅用于测试或排查：当前记录到的活跃观察器数量 */
    observerCount: () => records.size,
  };
})();
