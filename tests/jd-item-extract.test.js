// 商品页采集脚本（src/inject/jd-item-extract.js）在 Node 里用假的页面跑：
// 京东新版商品页是 React，商品数据挂在组件状态里（useRef 的 current），脚本遍历 fiber 树找它
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ITEM_HOSTS } from '../src/shared/url-utils.js';
import { normalizeProduct } from '../src/shared/product-normalize.js';
import { fiber, loadItemPage as loadPage } from './helpers/item-page.js';

const loadItemPage = ({ hostname = 'item.jd.com', tree = null } = {}) => loadPage({ url: `https://${hostname}/100200187696.html`, tree });

// 2026-11 京东大药房 100200187696（跳到 item.jingdonghealth.cn）的商品数据节选：单规格商品，没有 colorSizeVO
const HEALTH_BIZ = {
  skuHeadVO: { skuTitle: '宝瑞坦 复方感冒灵颗粒14g/袋*10袋/盒' },
  crumbInfoVO: { crumbs: [{ text: '医药' }, { text: '非处方药' }, { text: '感冒用药' }, { text: '风热感冒' }, { text: '寳瑞坦' }] },
  productAttributeVO: {
    attributes: [
      { labelName: '品牌', labelValue: '寳瑞坦' },
      { labelName: '商品编号', labelValue: '100200187696' },
      { labelName: '产品规格', labelValue: '14g/袋*10袋/盒' },
    ],
  },
  price: { id: '100200187696', m: '23.00', op: '22.50', p: '22.50' },
  itemShopInfo: { shopName: '京东大药房' },
  mainImageVO: { mainImageArea: { imageUrl: '//img14.360buyimg.com/n1/jfs/t1/1/2/3/a.jpg' }, carouselArea: [] },
  pageConfigVO: { brand: 235513 },
  wareInfoReadMap: {
    category_id1: '13314',
    category_id2: '21909',
    category_id: '21919',
    category_id4: '21953',
    brand_id: '235513',
    cn_brand: '寳瑞坦',
    model: '复方感冒灵颗粒',
    item_num: '',
    weight: '0.169',
    length: '145',
    width: '96',
    height: '44',
    upc_code: '6930077801306',
    vender_name: '京东大药房',
  },
};
// 同一棵树上还有只带标题的半成品状态（页面先渲染标题，商品数据后到）
const PARTIAL = { skuHeadVO: { skuTitle: '宝瑞坦 复方感冒灵颗粒14g/袋*10袋/盒' }, ext: {}, abData: {} };
const healthTree = () => fiber(PARTIAL, { child: fiber({ skuHeadVO: PARTIAL.skuHeadVO, pageConfigVO: {} }, { sibling: fiber(HEALTH_BIZ) }) });

test('采集脚本认得所有商品页域名（与 url-utils 的 ITEM_HOSTS 一致）', async () => {
  for (const hostname of ITEM_HOSTS) {
    const NS = loadItemPage({ hostname, tree: healthTree() });
    assert.equal((await NS.extractPrice()).pageType, 'item', hostname);
  }
  assert.equal((await loadItemPage({ hostname: 'www.jd.hk' }).extractPrice()).pageType, 'unknown');
});

test('没有 colorSizeVO 的单规格商品（京东健康）也能读到商品数据，跳过只有标题的半成品状态', async () => {
  const NS = loadItemPage({ hostname: 'item.jingdonghealth.cn', tree: healthTree() });
  const price = await NS.extractPrice();
  assert.equal(price.priceText, '22.50');
  assert.equal(price.skuId, '100200187696');

  const raw = await NS.extractItem({ scrollDetail: false, detailWaitMs: 0 });
  assert.equal(raw.source, 'react');
  assert.equal(raw.domTitle, '宝瑞坦 复方感冒灵颗粒14g/袋*10袋/盒');
  assert.deepEqual(Array.from(raw.crumbs), ['医药', '非处方药', '感冒用药', '风热感冒', '寳瑞坦']);
  assert.equal(raw.wareInfo.category_id4, '21953');
  assert.equal(raw.wareInfo.model, '复方感冒灵颗粒');
  assert.deepEqual(Array.from(raw.pageConfig.colorSize), []);
  assert.equal(raw.detailState, 'not_loaded');

  const ids = await NS.extractSkuIds({ timeoutMs: 0 });
  assert.deepEqual(Array.from(ids.skuIds), ['100200187696']);
});

test('商品主数据带上货号（POP 商品的型号常是空的，货号有值），并保留完整主数据备查', async () => {
  const biz = { ...HEALTH_BIZ, wareInfoReadMap: { ...HEALTH_BIZ.wareInfoReadMap, model: '', item_num: 'V2182-A' } };
  const raw = await loadItemPage({ tree: fiber(biz) }).extractItem({ scrollDetail: false, detailWaitMs: 0 });
  assert.equal(raw.wareInfo.item_num, 'V2182-A');
  assert.equal(raw.wareInfoAll.vender_name, '京东大药房');
  assert.equal(raw.wareInfoAll.category_id4, '21953');
});

test('图文详情只采集明确标注且不冲突的整件保质期', async () => {
  const detail = { querySelector: () => ({}), querySelectorAll: () => [] };
  const dom = {
    querySelector: (sel) => sel === '#detail-main' ? detail : null,
    querySelectorAll: () => [],
  };
  const NS = loadPage({ url: 'https://item.jd.com/100200187696.html', tree: healthTree(), dom });
  detail.innerText = '产品信息\n保质期：3年\n开封后保质期：6个月\n功效持续：7天';
  assert.equal((await NS.extractItem({ scrollDetail: false, detailWaitMs: 0 })).detailShelfLife, '3年');
  detail.innerText += '\n保质期：2年';
  assert.equal((await NS.extractItem({ scrollDetail: false, detailWaitMs: 0 })).detailShelfLife, '');
});

test('新版规格区识别当前选项，主数据只含其他 SKU 时仍可回填', async () => {
  const option = (value, selected) => ({
    querySelector: () => ({ textContent: value }),
    getAttribute: () => null,
    classList: { contains: (name) => name === 'specification-item-sku--selected' && selected },
  });
  const group = {
    querySelector: () => ({ textContent: '规格' }),
    querySelectorAll: () => [option('邻近 SKU 750ml', false), option('500ml', true)],
  };
  const dom = {
    querySelector: () => null,
    querySelectorAll: (selector) => selector === '.specification-group' ? [group] : [],
  };
  const biz = { ...HEALTH_BIZ, colorSizeVO: { colorSizeList: [{ title: '规格', buttons: [{ skuId: '100200187697', text: '邻近 SKU 750ml' }] }] } };
  const raw = await loadPage({ dom, tree: fiber(biz) }).extractItem({ scrollDetail: false, detailWaitMs: 0 });
  assert.deepEqual(normalizeProduct(raw).saleDims, [{ name: '规格', values: ['500ml'] }]);
  assert.deepEqual(normalizeProduct(raw, { allVariants: true }).variants.map((v) => v.skuId), ['100200187697', '100200187696']);
});

test('同时有没带主数据的商品数据和带 wareInfoReadMap 的商品数据时，用带主数据的那份', async () => {
  const { wareInfoReadMap, ...noReadMap } = HEALTH_BIZ;
  const rendered = { ...noReadMap, pageConfigVO: { brand: '1', cat: [1, 2, 3] } };
  const NS = loadItemPage({ hostname: 'item.jingdonghealth.cn', tree: fiber(rendered, { child: fiber(HEALTH_BIZ) }) });
  const raw = await NS.extractItem({ scrollDetail: false, detailWaitMs: 0 });
  assert.equal(raw.wareInfo.category_id4, wareInfoReadMap.category_id4);
  assert.equal(raw.wareInfo.brand_id, '235513');
  assert.equal(raw.offShelf, '');
});

test('在售商品的主数据晚到（先渲染出没有 wareInfoReadMap 的商品数据）时等主数据，不提前用残缺的数据', async () => {
  const { wareInfoReadMap, ...noReadMap } = HEALTH_BIZ;
  const tree = fiber({ ...noReadMap, pageConfigVO: { brand: '235513', cat: [13314, 21909, 21919] } });
  setTimeout(() => {
    tree.child = fiber(HEALTH_BIZ);
  }, 2000);
  const NS = loadItemPage({ hostname: 'item.jingdonghealth.cn', tree });
  const raw = await NS.extractItem({ scrollDetail: false, detailWaitMs: 0 });
  assert.equal(raw.wareInfo.category_id4, wareInfoReadMap.category_id4);
  assert.equal(raw.wareInfo.upc_code, wareInfoReadMap.upc_code);
  assert.ok(raw.wareInfoAll, '完整主数据写进原始数据.json');
});

test('extractSkuIds: 展开 SPU 时顺带返回主标题和各规格 SKU 的规格名', async () => {
  const biz = {
    ...HEALTH_BIZ,
    skuHeadVO: { skuTitle: '威露士沐浴露1L*3家庭装' },
    price: { id: '100103856391', p: '69.90' },
    colorSizeVO: {
      colorSizeList: [
        {
          title: '功效规格',
          buttons: [
            { text: '氨基酸经典丨大瓶装1L', skuId: '100043025636', skuList: ['100043025636'] },
            { text: '【家庭装】大瓶1L*3', skuId: '100103856391', skuList: ['100103856391'] },
          ],
        },
      ],
    },
  };
  const res = await loadPage({ url: 'https://item.jd.com/100103856391.html', tree: fiber(biz) }).extractSkuIds({ timeoutMs: 0 });
  assert.deepEqual(Array.from(res.skuIds), ['100103856391', '100043025636']);
  assert.equal(res.title, '威露士沐浴露1L*3家庭装');
  assert.deepEqual(JSON.parse(JSON.stringify(res.specs)), {
    100043025636: '氨基酸经典丨大瓶装1L',
    100103856391: '【家庭装】大瓶1L*3',
  });
});

test('extractItem: 后台模式下跳过耗时逐屏滚动，直接触发 __JDMOVE_BG__ 钩子并拿到详情图', async () => {
  let detailLoaded = false;
  const triggerCalls = [];
  const skeleton = { scrollIntoView: () => {} };
  const img = {
    tagName: 'IMG',
    getAttribute: (name) => (name === 'src' ? 'https://img30.360buyimg.com/popWaterMark/jfs/t1/1/2/3/detail.jpg' : null),
  };
  const detailEl = {
    querySelector: (sel) => (sel.includes('img') ? img : null),
    querySelectorAll: (sel) => (sel.includes('img') ? [img] : []),
  };
  const dom = {
    querySelector: (sel) => {
      if (sel === '.imgtext-ske') return detailLoaded ? null : skeleton;
      if (sel === '#detail-main') return detailLoaded ? detailEl : null;
      return null;
    },
    querySelectorAll: () => [],
  };
  const bg = {
    triggerDetailIntersection: (arg) => {
      triggerCalls.push(arg);
      detailLoaded = true;
    },
  };
  const started = Date.now();
  const NS = loadPage({ tree: healthTree(), dom, bg, visibilityState: 'hidden', scrollHeight: 12000 });
  const raw = await NS.extractItem({ scrollDetail: true, backgroundMode: true, detailWaitMs: 2000 });
  assert.ok(Date.now() - started < 1000, '后台模式不应执行多屏循环 scrollThrough');
  assert.equal(triggerCalls.length >= 1, true);
  assert.equal(raw.detailState, 'ok');
  assert.deepEqual(Array.from(raw.detailImages), ['https://img30.360buyimg.com/popWaterMark/jfs/t1/1/2/3/detail.jpg']);
});

test('colorSizeVO 按钮的 skuList 为空数组时回退到 btn.skuId，避免漏采当前规格', async () => {
  const tree = fiber({
    skuHeadVO: { skuTitle: '维达 抽纸 兔兔柔保湿纸3层40抽*40包' },
    price: { id: '100339309748', p: '86.90' },
    colorSizeVO: {
      colorSizeList: [{ title: '规格', buttons: [{ text: '3层 40抽*40包', skuId: '100339309748', skuList: [] }] }],
    },
    wareInfoReadMap: { category_id: '31401', brand_id: '17519' },
  });
  const NS = loadPage({ url: 'https://item.jd.com/100339309748.html', tree });
  const raw = await NS.extractItem({ scrollDetail: false, detailWaitMs: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(raw.pageConfig.colorSize)), [{ skuId: '100339309748', 规格: '3层 40抽*40包' }]);
});

test('DOM 兜底读取参数优先取 [title] 完整值，且价格跳过“为你推荐”卡片', async () => {
  const card = {
    querySelector: (sel) => ({
      '.desc .text, .label': { textContent: '功效', getAttribute: () => '功效' },
      '.title, .value': { textContent: '清新口气 亮白 ...', getAttribute: () => '清新口气 亮白 去牙渍' },
    })[sel] || null,
  };
  const recPrice = { textContent: '¥9.90', className: 'price', closest: (sel) => sel.includes('recommend') };
  const mainPrice = { textContent: '¥17.90', className: 'price', closest: () => null };
  const dom = {
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel === '.highlight-attrs .item, .attrs .item') return [card];
      if (sel === '[class*="price"]') return [recPrice, mainPrice];
      return [];
    },
  };
  const raw = await loadPage({ url: 'https://item.jd.com/100433048582.html', dom }).extractItem({ scrollDetail: false, detailWaitMs: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(raw.params)), [['功效', '清新口气 亮白 去牙渍']]);
  assert.equal(raw.priceText, '¥17.90');
});

test('主图采集过滤 mainImageVO 视频封面与规格入口，DOM 兜底跳过播放图标与视频缩略图', async () => {
  const biz = {
    ...HEALTH_BIZ,
    mainImageVO: {
      mainImageArea: { imageUrl: 'jfs/t1/1/2/3/m1.png' },
      carouselArea: [
        {
          imageUrl: 'https://img10.360buyimg.com/pcpubliccms/s228x228_jfs/t1/1/2/3/m1.png.avif',
          siteType: '2',
          videos: [{ cover: 'https://jvod.300hu.com/v1.jpg', playUrl: 'https://jvod.300hu.com/v1.mp4' }],
        },
        {
          imageUrl: 'https://m.360buyimg.com/ceco/jfs/t1/9/8/7/video-cover.jpg.avif',
          siteType: '2',
          videos: [{ cover: 'https://m.360buyimg.com/ceco/jfs/t1/9/8/7/video-cover.jpg', playUrl: 'https://jvod.300hu.com/v2.mp4' }],
        },
        { imageUrl: 'https://img10.360buyimg.com/pcpubliccms/s228x228_jfs/t1/1/2/3/m1.png.avif', siteType: '1' },
        { imageUrl: 'https://img10.360buyimg.com/pcpubliccms/s228x228_jfs/t1/1/2/3/m2.jpg.avif', siteType: '1' },
        { siteType: '3' },
      ],
    },
  };
  const raw = await loadPage({ url: 'https://item.jd.com/100215145690.html', tree: fiber(biz) }).extractItem({ scrollDetail: false, detailWaitMs: 0 });
  assert.deepEqual(normalizeProduct(raw).mainImages, [
    'https://img14.360buyimg.com/sku/jfs/t1/1/2/3/m1.png',
    'https://img14.360buyimg.com/sku/jfs/t1/1/2/3/m2.jpg',
  ]);

  const videoItem = { querySelector: (sel) => (sel === '.thumbnails-play-icon' ? {} : null) };
  const imgItem = { querySelector: () => null };
  const makeImg = (src, cls, parent) => ({
    src,
    className: cls,
    getAttribute: () => null,
    closest: (sel) => (sel === '.item' ? parent : sel === '.play-btn' && cls === 'icon' ? {} : null),
  });
  const thumbImgs = [
    makeImg('https://m.360buyimg.com/ceco/jfs/t1/9/8/7/video-cover.jpg.avif', 'image', videoItem),
    makeImg('https://img12.360buyimg.com/imagetools/jfs/t1/1/play.png', 'thumbnails-play-icon', videoItem),
    makeImg('https://img12.360buyimg.com/imagetools/jfs/t1/1/play.png', 'icon', null),
    makeImg('https://img10.360buyimg.com/pcpubliccms/s228x228_jfs/t1/1/2/3/m1.png.avif', 'image', imgItem),
    makeImg('https://img10.360buyimg.com/pcpubliccms/s228x228_jfs/t1/1/2/3/m2.jpg.avif', 'image', imgItem),
    makeImg('https://img10.360buyimg.com/pcpubliccms/s228x228_jfs/t1/1/2/3/m3.jpg.avif', 'image', imgItem),
  ];
  const dom = {
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '[class*="thumb"] img' ? thumbImgs : []),
  };
  const domRaw = await loadPage({ url: 'https://item.jd.com/100215145690.html', dom }).extractItem({ scrollDetail: false, detailWaitMs: 0 });
  assert.deepEqual(normalizeProduct(domRaw).mainImages, [
    'https://img14.360buyimg.com/sku/jfs/t1/1/2/3/m1.png',
    'https://img14.360buyimg.com/sku/jfs/t1/1/2/3/m2.jpg',
    'https://img14.360buyimg.com/sku/jfs/t1/1/2/3/m3.jpg',
  ]);
});
