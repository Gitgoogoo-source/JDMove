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
