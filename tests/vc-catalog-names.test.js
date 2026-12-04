import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readCatalogNamesInPage } from '../src/lib/vc-catalog-names.js';

test('按 SKU 编码读名称时支持展开的 SKU 行，排除冲突名称和仅匹配商品编码的行', async () => {
  class Input {
    labels = [{ textContent: 'SKU编码' }];
    getClientRects() { return [1]; }
    dispatchEvent() {}
    set value(text) { this.query = text; }
  }
  const input = new Input();
  const target = ['100349919643', '100349919644', '100349919645', '100349919646'];
  const rows = [
    { skuId: target[0], skuName: '展开的规格', productId: '100100123456' },
    { productId: '100100123456', skuInfoVOList: [{ skuId: target[1], skuName: '商品行内的规格' }] },
    { productId: target[2], productName: '只有商品级名称' },
    { skuId: target[3], skuName: '名称一', skuInfoVOList: [{ skuId: target[3], skuName: '名称二' }] },
  ];
  const table = { __vue_app__: {}, _vnode: { component: { type: { name: 'JdProVTable' }, props: { data: rows } } } };
  const button = { textContent: '查询', getClientRects: () => [1], click() {} };
  const document = {
    querySelectorAll: (selector) => ({ input: [input], button: [button], '*': [table] })[selector] ?? [],
    querySelector: () => ({ textContent: '全部商品' }),
  };
  const read = vm.runInNewContext(`(${readCatalogNamesInPage.toString()})`, {
    document, location: new URL('https://wares-jdm.jd.com/ware/wareList'), HTMLInputElement: Input, Event,
  });
  const names = await read(target, 0);
  assert.equal(input.query, target.join(','));
  assert.deepEqual({ ...names }, { [target[0]]: '展开的规格', [target[1]]: '商品行内的规格' });
});

test('按 SKU 编码读名称时：当前在商品审核页会自动切回全部商品，且首次查询被全量加载覆盖后会重试查询', async () => {
  class Input {
    labels = [{ textContent: 'SKU编码' }];
    _val = '';
    getClientRects() { return [1]; }
    dispatchEvent() {}
    get value() { return this._val; }
    set value(text) { this._val = text; }
  }
  const input = new Input();
  const sku = '100350489833';
  const state = { tab: '商品审核', clicks: 0, rows: [{ productId: sku, productName: '未展开' }] };
  const allTab = { textContent: '全部商品', click() { state.tab = '全部商品'; } };
  const table = { __vue_app__: {}, _vnode: { component: { type: { name: 'JdProVTable' }, props: { get data() { return state.rows; } } } } };
  const button = {
    textContent: '查询',
    getClientRects: () => [1],
    click() {
      state.clicks += 1;
      // 第 1 次点击仍停留在全量未展开行（模拟首屏全量查询覆盖），第 2 次点击返回展开的 SKU 行
      if (state.clicks >= 2) {
        state.rows = [{ productId: sku, skuInfoVOList: [{ skuId: sku, skuName: '白猫测试商品' }] }];
      }
    },
  };
  let now = 1000;
  class FakeDate extends Date {
    static now() { return now; }
  }
  const fakeSetTimeout = (fn, ms) => {
    now += ms;
    return setTimeout(fn, 0);
  };
  const document = {
    querySelectorAll: (selector) => ({ input: [input], button: [button], '[role="tab"]': [allTab], '*': [table] })[selector] ?? [],
    querySelector: () => ({ textContent: state.tab }),
  };
  const read = vm.runInNewContext(`(${readCatalogNamesInPage.toString()})`, {
    document, location: new URL('https://wares-jdm.jd.com/ware/wareList'), HTMLInputElement: Input, Event, Date: FakeDate, setTimeout: fakeSetTimeout,
  });
  const names = await read([sku], 5000);
  assert.equal(state.tab, '全部商品');
  assert.equal(state.clicks, 2);
  assert.deepEqual({ ...names }, { [sku]: '白猫测试商品' });
});
