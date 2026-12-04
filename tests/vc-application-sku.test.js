import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readSkuInApplyDetailsPage } from '../src/lib/vc-application-sku.js';

function applicationDetails(url, rows) {
  const table = {
    querySelectorAll(selector) {
      if (selector === 'thead tr:last-child th') return [{ innerText: '货号' }, { innerText: 'SKUID' }];
      if (selector === 'tbody tr') return rows.map((cells) => ({ cells: cells.map((innerText) => ({ innerText })) }));
      return [];
    },
  };
  const document = { querySelectorAll: (selector) => selector === 'table' ? [table] : [] };
  return vm.runInNewContext(`(${readSkuInApplyDetailsPage.toString()})`, { document, location: new URL(url), URL });
}

const detailsUrl = 'https://wares-jdm.jd.com/vcProductPublish/detail?applyId=this-application';

test('申请详情只接受本申请 SKUID 列中的唯一编号', async () => {
  const read = applicationDetails(detailsUrl, [['88888888', '100350828087\n待审核'], ['99999999', '100350828087']]);
  assert.equal(await read('this-application', 0), '100350828087');
  assert.equal(await read('another-application', 0), '');
});

test('未分配、多个编号或进入其他页面时保持待回填', async () => {
  for (const [url, rows] of [
    [detailsUrl, [['88888888', '待分配']]],
    [detailsUrl, [['88888888', '100350828087'], ['88888889', '100350828241']]],
    ['https://wares-jdm.jd.com/ware/wareList', [['88888888', '100350828087']]],
  ]) {
    assert.equal(await applicationDetails(url, rows)('this-application', 0), '');
  }
});
