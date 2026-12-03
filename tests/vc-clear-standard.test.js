import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { el } from './helpers/mini-dom.js';

const VC_SRC = readFileSync(new URL('../src/inject/backend-vc.js', import.meta.url), 'utf8');

function setupVcPage({ rowData, stdRequired = false, forceSkuSpu = false, spuValue = '', spuRequired = false } = {}) {
  const tableData = [rowData];
  const upcInput = el('input', { placeholder: '多个商品条形码请以英文分号间隔，最多输入10个', value: rowData.upcInfo?.upcCodeInfoList?.[0]?.upcCode || '' });
  upcInput.__vueParentComponent = { props: { tableData }, parent: null };

  const stdValueEl = el('div.adv-select-shadow-value', { ownText: rowData.skuSpuKeyAttrVal || '' });
  let clearClicks = 0;
  const clearIcon = el('i.clear-icon', {
    onClick: () => {
      clearClicks += 1;
      // 复现京麦原生的清除行为：只清 skuSpuKeyAttrVal / currencySpuId / lockArr，却遗留 standProductData 和 upcSpuVO
      rowData.skuSpuKeyAttrVal = '';
      rowData.currencySpuId = 0;
      rowData.lockArr = [];
      stdValueEl.ownText = '';
    },
  });
  const stdWrap = el('div.shop-standard-product-attributes', {}, [stdValueEl, clearIcon]);
  const tr = el('tr', {}, [el('td', {}, [stdWrap]), el('td', {}, [upcInput])]);
  const body = el('div', {}, [tr]);

  const values = { 'features.spugjsx': spuValue };
  const api = {
    fields: () => (spuValue || spuRequired ? ['skus', 'features.spugjsx'] : ['skus']),
    getRule: (field) => {
      if (field === 'skus') {
        return {
          props: {
            skuTables: [{
              children: [{
                field: 'skuSpuKeyAttrVal',
                props: { rule: { required: stdRequired } },
                extra: { forceSkuSpu },
              }],
            }],
          },
        };
      }
      if (field === 'features.spugjsx') {
        return { props: { rule: { required: spuRequired } } };
      }
      return null;
    },
    getValue: (field) => values[field] ?? '',
    setValue: (field, val) => { values[field] = val; },
    el: () => null,
  };

  const util = {
    sleep: async () => {},
    qsa: (sel, root = body) => root.querySelectorAll(sel),
    visible: (n) => !!(n && n.offsetParent),
    textOf: (n) => (n ? String(n.textContent).replace(/\s+/g, ' ').trim() : ''),
    norm: (s) => String(s ?? '').toLowerCase().replace(/[\s:：,，()（）\[\]【】*＊/、\-_.]/g, ''),
    waitFor: async (fn) => {
      for (let i = 0; i < 6; i += 1) {
        const v = fn();
        if (v) return v;
      }
      return null;
    },
    setNativeValue: (n, v) => { n.value = v; },
    click: (n) => n.click(),
  };

  const backend = {
    __media: true,
    getFApi: () => api,
    util,
    mediaUtil: {
      componentChain: () => [],
      commitInput: (n, v) => { n.value = v; },
    },
  };
  vm.runInNewContext(VC_SRC, { window: { __JDMOVE__: { backend } }, document: body });
  return { backend, rowData, upcInput, values, getClearClicks: () => clearClicks };
}

test('vcClearSkuStandard: 点击清除图标并彻底删掉京麦遗留的 standProductData、upcSpuVO、currencySpuId 和错误条形码', async () => {
  const rowData = {
    skuSpuKeyAttrVal: '润本 10片装婴童手口湿巾 80g/袋',
    currencySpuId: 26513664,
    isNewSpu: false,
    lockArr: ['194022'],
    fieldLockArr: ['upcInfo'],
    skuProps: { '172696': '876530', '172694': '1002724' },
    skuPropsNum: 2,
    standProductData: {
      isDownComponent: true,
      isCoverPreFilled: true,
      nonComponentRequiredMap: {
        currencySpuId: 26513664,
        upcSpuVO: { upcInfoList: [{ upcCode: '6974837769161', isNewUpc: false }] },
      },
      skuProps: { '172696': '876530' },
      lockArr: ['194022'],
      upcSpuVO: { upcInfoList: [{ upcCode: '6974837769161', isNewUpc: false }] },
    },
    upcSpuVO: { upcInfoList: [{ upcCode: '6974837769161', isNewUpc: false }] },
    upcInfo: { upcCodeInfoList: [{ upcCode: '6974837769161', isNewUpc: false }] },
  };
  const page = setupVcPage({ rowData });
  const res = await page.backend.vcClearSkuStandard();
  assert.deepEqual(JSON.parse(JSON.stringify(res)), { ok: true, cleared: '润本 10片装婴童手口湿巾 80g/袋' });
  assert.equal(page.getClearClicks(), 1);
  assert.equal(rowData.skuSpuKeyAttrVal, '');
  assert.equal('currencySpuId' in rowData, false);
  assert.equal('isNewSpu' in rowData, false);
  assert.equal('standProductData' in rowData, false);
  assert.equal('upcSpuVO' in rowData, false);
  assert.deepEqual([...rowData.lockArr], []);
  assert.deepEqual([...rowData.fieldLockArr], []);
  assert.deepEqual(JSON.parse(JSON.stringify(rowData.skuProps)), { '172694': '1002724' }, '只清标品预填的 skuProps，保留用户已有项');
  assert.equal(rowData.skuPropsNum, 1);
  assert.deepEqual([...rowData.upcInfo.upcCodeInfoList], []);
  assert.equal(page.upcInput.value, '');
  assert.equal(page.backend.vcSkuRowState().hasStandardLink, false);
});

test('vcClearSkuStandard: 类目强制必填标准产品关键属性时不强行清空', async () => {
  const rowData = {
    skuSpuKeyAttrVal: '必选标品',
    currencySpuId: 12345,
    upcInfo: { upcCodeInfoList: [{ upcCode: '6900000000001' }] },
  };
  const page = setupVcPage({ rowData, stdRequired: true });
  const res = await page.backend.vcClearSkuStandard();
  assert.deepEqual(JSON.parse(JSON.stringify(res)), { ok: true, cleared: '', required: true });
  assert.equal(page.getClearClicks(), 0);
  assert.equal(rowData.skuSpuKeyAttrVal, '必选标品');
  assert.equal(page.backend.vcSkuRowState().hasStandardLink, false);
});

test('vcClearSkuStandard: 同时清理 SPU 层非必填的 features.spugjsx', async () => {
  const rowData = {};
  const page = setupVcPage({ rowData, spuValue: '识图回填的SPU标品' });
  const res = await page.backend.vcClearSkuStandard();
  assert.deepEqual(JSON.parse(JSON.stringify(res)), { ok: true, cleared: '识图回填的SPU标品' });
  assert.equal(page.values['features.spugjsx'], '');
});
