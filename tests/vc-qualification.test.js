import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/inject/backend-vc.js', import.meta.url), 'utf8');
const filingError = '请填写非特化妆品备案';

function qualificationPage({ validateHandle, formErrors, drawerOpen = false } = {}) {
  const calls = [];
  const input = {
    scrollIntoView: () => calls.push('scroll'),
    click: () => calls.push('open'),
  };
  const api = {
    fields: () => validateHandle ? ['quaInfoList'] : [],
    getRule: (field) => field === 'quaInfoList' ? { type: 'ShopQualification' } : { title: '商品标题' },
    el: () => ({ $: { exposed: { validateHandle } } }),
    validate: async () => {
      calls.push('form');
      if (formErrors) throw formErrors;
    },
  };
  const backend = {
    __media: true,
    mediaUtil: {},
    getFApi: () => api,
    util: {
      visible: () => true,
      qsa: (selector) => selector.includes('dialog-sure-btn') ? (drawerOpen ? [{}] : []) : [input],
    },
  };
  vm.runInNewContext(source, { window: { __JDMOVE__: { backend } } });
  return { calls, validate: async (options) => JSON.parse(JSON.stringify(await backend.vcValidate(options))) };
}

test('vcValidate: 调用商品资质组件的本地校验并打开资质抽屉', async () => {
  const page = qualificationPage({ validateHandle: async () => { throw filingError; } });
  assert.deepEqual(await page.validate({ openQualification: true }), {
    ok: false,
    errors: [`商品资质：${filingError}`],
    qualification: filingError,
  });
  assert.deepEqual(page.calls, ['form', 'scroll', 'open']);
});

test('vcValidate: 原生资质校验通过时继续正常校验', async () => {
  let checks = 0;
  const page = qualificationPage({ validateHandle: async () => { checks += 1; } });
  assert.deepEqual(await page.validate({ openQualification: true }), { ok: true, errors: [] });
  assert.equal(checks, 1);
  assert.deepEqual(page.calls, ['form']);
});

test('vcValidate: 保留其他字段错误，并避免把已打开的资质抽屉再打开一次', async () => {
  const validateHandle = async () => { throw new Error(filingError); };
  const page = qualificationPage({ validateHandle, formErrors: { productTitle: [{ message: '请输入商品标题' }] } });
  const { errors } = await page.validate({ openQualification: true });
  assert.deepEqual(errors, ['商品标题：请输入商品标题', `商品资质：${filingError}`]);
  assert.deepEqual(page.calls, ['form']);

  const opened = qualificationPage({ validateHandle, drawerOpen: true });
  assert.equal((await opened.validate({ openQualification: true })).qualification, filingError);
  assert.deepEqual(opened.calls, ['form']);
});
