import test from 'node:test';
import assert from 'node:assert/strict';
import { collectedProductsSheet } from '../src/shared/collected-products-sheet.js';
import { buildXlsx } from '../src/shared/xlsx-write.js';
import { readXlsxSheets } from '../src/shared/xlsx-read.js';
import { readZipEntries } from '../src/shared/zip.js';

test('采集数据表保留源价格、三级类目、SKU、京东商品链接、UPC 和包装清单，缺失字段留空', async () => {
  const packList = '花生油1.8L×1瓶\n赠品250mL×1瓶';
  const bytes = buildXlsx([collectedProductsSheet([
    {
      skuId: '00012345678901234567',
      product: {
        title: '采集标题',
        price: 149.9,
        crumbs: ['粮油调味', '食用油', '花生油', '品牌'],
        upc: '036000291452',
        packList,
        params: [{ name: '包装清单', value: '花生油1.8L×1瓶' }],
      },
      edits: { title: '胡姬花花生油', vc: { jdPrice: 168 }, cateName: '目标类目', upc: '6914973609563' },
    },
    {
      skuId: '1234567',
      url: 'https://b2b.jd.com/goods/goods-detail/1234567',
      product: { title: '暂无报价的商品' },
      edits: { vc: { jdPrice: 39, packListing: '上架时填写的包装清单' } },
    },
    {
      skuId: '100229520979',
      product: {
        title: '未登记条形码的商品',
        upc: '0000000000000;100229520979',
        params: [{ name: '包装清单', value: '花生油2L×2瓶' }],
      },
    },
  ])]);
  const [sheet] = await readXlsxSheets(bytes);
  assert.equal(sheet.name, '采集数据');
  assert.deepEqual(sheet.rows, [
    ['商品名称', '京东自营价格', '一二三级类目', 'sku编码', '京东自营链接', '商品UPC/69码', '包装清单'],
    ['胡姬花花生油', '149.9', '粮油调味 > 食用油 > 花生油', '00012345678901234567', 'https://item.jd.com/00012345678901234567.html', '036000291452', packList],
    ['暂无报价的商品', '', '', '1234567', 'https://item.jd.com/1234567.html'],
    ['未登记条形码的商品', '', '', '100229520979', 'https://item.jd.com/100229520979.html', '', '花生油2L×2瓶'],
  ]);
  const xml = new TextDecoder().decode(readZipEntries(bytes).get('xl/worksheets/sheet1.xml').data);
  assert.match(xml, /<c r="B2"><v>149\.9<\/v><\/c>/);
  assert.match(xml, /<c r="D2" s="2" t="inlineStr">/);
  assert.match(xml, /<c r="F2" s="2" t="inlineStr">/);
  assert.match(xml, /<c r="G2" s="2" t="inlineStr">/);
  assert.doesNotMatch(xml, /<c r="F[34]"/);
  assert.doesNotMatch(xml, /<c r="G3"/);
});
