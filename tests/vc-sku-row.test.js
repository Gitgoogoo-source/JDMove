import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { el, input } from './helpers/mini-dom.js';

const VC_SRC = readFileSync(new URL('../src/inject/backend-vc.js', import.meta.url), 'utf8');

function skuPage(inputName = (value) => value.trim()) {
  const nameBox = el('textarea');
  let skuName = '';
  const rowData = {
    get skuName() { return skuName; },
    set skuName(value) {
      skuName = value;
      nameBox.value = value;
    },
  };
  nameBox.__vueParentComponent = { props: { tableData: [rowData] } };
  const tr = el('tr', {}, [el('td', {}, [nameBox]), el('td', {}, [input('商品条形码')])]);
  const body = el('div', {}, [tr]);
  let pendingName;
  const backend = {
    __media: true,
    util: {
      qsa: (selector, root = body) => root.querySelectorAll(selector),
      visible: (node) => Boolean(node.offsetParent),
      sleep: async () => {
        if (pendingName !== undefined) rowData.skuName = pendingName;
        pendingName = undefined;
      },
    },
    mediaUtil: {
      componentChain: (node) => (node === nameBox ? ['Title'] : []),
      commitInput: (_node, value) => {
        rowData.skuName = value;
        pendingName = inputName(value);
      },
    },
  };
  vm.runInNewContext(VC_SRC, { window: { __JDMOVE__: { backend } } });
  return { backend, nameBox, rowData };
}

test('vcSetSkuRow: 保留 SKU 8486340 拆出品牌后留下的分隔空格', async () => {
  const name = ' 护手霜焕亮滋润保湿持久留香秋冬润肤雪松玫瑰40g';
  const { backend, nameBox, rowData } = skuPage();
  const result = await backend.vcSetSkuRow({ name });
  assert.equal(result.ok, true);
  assert.equal(nameBox.value, name);
  assert.equal(rowData.skuName, name);
});

test('vcSetSkuRow: 商品名称中间的空格和规格原样保留', async () => {
  const name = '抽纸  36包【手填】';
  const { backend, rowData } = skuPage();
  assert.equal((await backend.vcSetSkuRow({ name })).ok, true);
  assert.equal(rowData.skuName, name);
});

test('vcSetSkuRow: 页面改写商品名称时仍然报错', async () => {
  const { backend } = skuPage(() => '京麦生成的名称');
  const result = await backend.vcSetSkuRow({ name: '表里的名称' });
  assert.equal(result.ok, false);
  assert.deepEqual(Array.from(result.errors), ['商品名称没有写进去']);
});
