// 后台采集 document_start 钩子：代理 IntersectionObserver 并在后台标签页主动触发详情区懒加载
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const HOOK_CODE = readFileSync(new URL('../src/inject/jd-bg-hook.js', import.meta.url), 'utf8');

function makeNode(name, { children = [], isConnected = true, rect = { top: 100, left: 0, right: 800, bottom: 500, width: 800, height: 400, x: 0, y: 100 } } = {}) {
  const node = {
    name,
    isConnected,
    parentElement: null,
    children,
    contains(other) {
      if (other === node) return true;
      return node.children.some((c) => c.contains(other));
    },
    getBoundingClientRect: () => rect,
  };
  for (const c of children) c.parentElement = node;
  return node;
}

function createSandbox({ anchors = {}, visibilityState = 'hidden' } = {}) {
  const nativeCalls = [];
  class FakeIO {
    constructor(cb, opts) {
      this._cb = cb;
      this.options = opts;
      this.thresholds = [0];
    }
    observe(el) {
      nativeCalls.push(['observe', el.name]);
    }
    unobserve(el) {
      nativeCalls.push(['unobserve', el.name]);
    }
    disconnect() {
      nativeCalls.push(['disconnect']);
    }
    takeRecords() {
      return [];
    }
  }

  let rafSeq = 0;
  const rafNative = new Map();
  const events = [];
  const ctx = {
    IntersectionObserver: FakeIO,
    innerWidth: 1280,
    innerHeight: 800,
    performance: { now: () => 1234 },
    Event: class FakeEvent {
      constructor(type) {
        this.type = type;
      }
    },
    dispatchEvent: (e) => events.push(e.type),
    document: {
      visibilityState,
      querySelectorAll: (sel) => anchors[sel] ?? [],
    },
    requestAnimationFrame: (cb) => {
      const id = ++rafSeq;
      rafNative.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => {
      rafNative.delete(id);
    },
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Set,
    Map,
    WeakMap,
    Array,
    Number,
  };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.runInNewContext(HOOK_CODE, ctx);
  return { ctx, FakeIO, nativeCalls, rafNative, events };
}

test('jd-bg-hook: 优先精准触发详情骨架对应的 IntersectionObserver，并保留原生原型与透传', () => {
  const skeleton = makeNode('skeleton');
  const section = makeNode('section', { children: [skeleton] });
  const unrelated = makeNode('unrelated');
  const { ctx, FakeIO, nativeCalls, events } = createSandbox({ anchors: { '.imgtext-ske': [skeleton] } });

  const detailHits = [];
  const otherHits = [];
  const obs1 = new ctx.IntersectionObserver((entries, observer) => detailHits.push({ entries, observer }));
  const obs2 = new ctx.IntersectionObserver((entries) => otherHits.push(entries));

  assert.ok(obs1 instanceof FakeIO);
  assert.ok(obs1 instanceof ctx.IntersectionObserver);

  obs1.observe(section);
  obs2.observe(unrelated);
  assert.deepEqual(nativeCalls, [
    ['observe', 'section'],
    ['observe', 'unrelated'],
  ]);

  const res = ctx.__JDMOVE_BG__.triggerDetailIntersection();
  assert.equal(res.matched, 1);
  assert.equal(res.triggered, 1);
  assert.equal(detailHits.length, 1);
  assert.equal(detailHits[0].observer, obs1);
  assert.equal(detailHits[0].entries[0].target, section);
  assert.equal(detailHits[0].entries[0].isIntersecting, true);
  assert.equal(detailHits[0].entries[0].intersectionRatio, 1);
  assert.equal(otherHits.length, 0, '精准命中详情区时不误触发无关观察器');
  assert.deepEqual(events, ['scroll']);
});

test('jd-bg-hook: 找不到详情锚点或传 all=true 时兜底触发所有在 DOM 中的观察器；已 unobserve/disconnect/脱 DOM 的不触发', () => {
  const live = makeNode('live');
  const removed = makeNode('removed', { isConnected: false });
  const unobserved = makeNode('unobserved');
  const disconnected = makeNode('disconnected');
  const { ctx } = createSandbox();

  const seen = [];
  const obs1 = new ctx.IntersectionObserver((entries) => seen.push(...entries.map((e) => e.target.name)));
  const obs2 = new ctx.IntersectionObserver((entries) => seen.push(...entries.map((e) => e.target.name)));

  obs1.observe(live);
  obs1.observe(removed);
  obs1.observe(unobserved);
  obs1.unobserve(unobserved);
  obs2.observe(disconnected);
  obs2.disconnect();

  assert.equal(ctx.__JDMOVE_BG__.observerCount(), 1);
  const res = ctx.__JDMOVE_BG__.triggerDetailIntersection({ all: true });
  assert.equal(res.triggered, 1);
  assert.deepEqual(seen, ['live']);
});

test('jd-bg-hook: 后台态触发时用定时器补发排队中的 rAF，已取消的跳过且不重复执行', async () => {
  const { ctx, rafNative } = createSandbox({ visibilityState: 'hidden' });
  const fired = [];
  const id1 = ctx.requestAnimationFrame(() => fired.push('a'));
  const id2 = ctx.requestAnimationFrame(() => fired.push('b'));
  ctx.cancelAnimationFrame(id2);

  const res = ctx.__JDMOVE_BG__.triggerDetailIntersection();
  assert.equal(res.rafFlushed, 1);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(fired, ['a']);

  // 即使原生 rAF 之后再回调同一个 id，也不会重复执行
  rafNative.get(id1)?.(2000);
  assert.deepEqual(fired, ['a']);
});
