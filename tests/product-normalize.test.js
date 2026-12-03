import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectWarnings, normalizeProduct, validateProduct, withCollectedParams } from '../src/shared/product-normalize.js';

const legacyRaw = {
  url: 'https://item.jd.com/100001.html',
  skuId: '100001',
  pageConfig: {
    skuid: 100001,
    name: '德芙 丝滑牛奶巧克力 252g',
    imageList: ['jfs/t1/1/a.jpg', 'jfs/t1/1/b.jpg', 'jfs/t1/1/a.jpg'],
    brand: 5962,
    colorSize: [
      { skuId: 100001, 口味: '牛奶', 规格: '252g' },
      { skuId: 100002, 口味: '黑巧', 规格: '252g' },
      { skuId: 100003, 口味: '牛奶', 规格: '504g' },
    ],
  },
  domTitle: '  德芙（Dove）丝滑牛奶巧克力 252g碗装  ',
  docTitle: '【德芙】德芙巧克力【行情 报价 价格 评测】-京东',
  crumbs: ['食品饮料', '休闲食品', '巧克力', '德芙（Dove）'],
  brandText: '德芙（Dove）',
  params: [
    ['商品名称', '德芙丝滑牛奶巧克力'],
    ['商品编号', '100001'],
    ['原产地', '中国大陆'],
    ['净含量', '252g'],
    ['原产地', '重复的会被忽略'],
    ['', '空名称忽略'],
  ],
  mainImages: ['//img14.360buyimg.com/n5/jfs/t1/1/zzz.jpg'],
  priceText: '￥59.90',
  saleDims: [],
  detailImages: [
    '//img30.360buyimg.com/sku/jfs/t1/2/d1.jpg',
    'https://misc.360buyimg.com/lib/img/e/blank.gif',
    'data:image/png;base64,xxx',
    '//img30.360buyimg.com/sku/jfs/t1/2/d1.jpg',
    '//img30.360buyimg.com/sku/jfs/t1/2/d2.jpg!q70.dpg.webp',
  ],
  isSelf: true,
};

test('normalizeProduct prefers pageConfig images and dedupes', () => {
  const p = normalizeProduct(legacyRaw);
  assert.deepEqual(p.mainImages, [
    'https://img14.360buyimg.com/sku/jfs/t1/1/a.jpg',
    'https://img14.360buyimg.com/sku/jfs/t1/1/b.jpg',
  ]);
});

test('normalizeProduct cleans title, brand, price and crumbs', () => {
  const p = normalizeProduct(legacyRaw);
  assert.equal(p.title, '德芙（Dove）丝滑牛奶巧克力 252g碗装');
  assert.deepEqual(p.brand, { id: 5962, name: '德芙（Dove）' });
  assert.equal(p.price, 59.9);
  assert.deepEqual(p.crumbs, ['食品饮料', '休闲食品', '巧克力', '德芙（Dove）']);
  assert.equal(p.leafCategory, '巧克力');
});

test('normalizeProduct keeps first param value and drops noise', () => {
  const p = normalizeProduct(legacyRaw);
  assert.deepEqual(p.params, [
    { name: '商品名称', value: '德芙丝滑牛奶巧克力' },
    { name: '原产地', value: '中国大陆' },
    { name: '净含量', value: '252g' },
  ]);
});

test('normalizeProduct builds sale dims and variants from colorSize', () => {
  const p = normalizeProduct(legacyRaw, { allVariants: true });
  assert.deepEqual(p.saleDims, [
    { name: '口味', values: ['牛奶', '黑巧'] },
    { name: '规格', values: ['252g', '504g'] },
  ]);
  assert.equal(p.variants.length, 3);
  assert.deepEqual(p.variants[1], { skuId: '100002', values: { 口味: '黑巧', 规格: '252g' } });
});

test('normalizeProduct keeps only the current SKU variant unless allVariants', () => {
  const single = normalizeProduct(legacyRaw, { allVariants: false });
  assert.deepEqual(single.variants, [{ skuId: '100001', values: { 口味: '牛奶', 规格: '252g' } }]);
  assert.deepEqual(single.saleDims, [
    { name: '口味', values: ['牛奶'] },
    { name: '规格', values: ['252g'] },
  ]);
  const unknown = normalizeProduct({ ...legacyRaw, skuId: '999999', pageConfig: { ...legacyRaw.pageConfig, skuid: 999999 } }, { allVariants: false });
  assert.deepEqual(unknown.variants, []);
  assert.deepEqual(unknown.saleDims, []);
});

test('normalizeProduct filters placeholder detail images', () => {
  const p = normalizeProduct(legacyRaw);
  assert.deepEqual(p.detailImages, [
    'https://img30.360buyimg.com/sku/jfs/t1/2/d1.jpg',
    'https://img30.360buyimg.com/sku/jfs/t1/2/d2.jpg',
  ]);
});

test('normalizeProduct falls back to DOM data when pageConfig missing', () => {
  const p = normalizeProduct({
    url: 'https://item.jd.com/9.html',
    skuId: '9',
    pageConfig: null,
    domTitle: '',
    docTitle: '【奥利奥】奥利奥饼干 原味 349g【行情 报价 价格 评测】-京东',
    crumbs: [],
    brandText: '',
    params: [['品牌', '奥利奥（Oreo）']],
    mainImages: ['//img14.360buyimg.com/n5/s54x54_jfs/t1/9/x.jpg'],
    priceText: '',
    saleDims: [{ name: '口味', values: [{ text: '原味', skuId: '9', selected: true }, { text: '巧克力味', skuId: '10' }] }],
    detailImages: [],
  }, { allVariants: true });
  assert.equal(p.title, '奥利奥饼干 原味 349g');
  assert.deepEqual(p.brand, { id: null, name: '奥利奥（Oreo）' });
  assert.deepEqual(p.mainImages, ['https://img14.360buyimg.com/sku/jfs/t1/9/x.jpg']);
  assert.equal(p.price, null);
  assert.deepEqual(p.saleDims, [{ name: '口味', values: ['原味', '巧克力味'] }]);
  assert.deepEqual(p.variants, [
    { skuId: '9', values: { 口味: '原味' } },
    { skuId: '10', values: { 口味: '巧克力味' } },
  ]);
});

test('normalizeProduct handles missing everything gracefully', () => {
  const p = normalizeProduct({});
  assert.equal(p.title, '');
  assert.deepEqual(p.mainImages, []);
  assert.deepEqual(p.saleDims, []);
  assert.equal(p.leafCategory, '');
});

test('validateProduct reports missing essentials', () => {
  assert.deepEqual(validateProduct(normalizeProduct(legacyRaw)), []);
  const errs = validateProduct(normalizeProduct({}));
  assert.ok(errs.includes('缺少标题'));
  assert.ok(errs.includes('缺少主图'));
  assert.ok(errs.includes('缺少价格'));
});

test('validateProduct: 没有采到详情图时提示（发布时会被拦下）', () => {
  assert.ok(!validateProduct(normalizeProduct(legacyRaw)).some((e) => e.includes('详情图')));
  const errs = validateProduct(normalizeProduct({ ...legacyRaw, detailImages: [] }));
  assert.ok(errs.some((e) => e.includes('缺少详情图')));
});

test('validateProduct: 按详情区加载状态说明为什么缺少详情图', () => {
  const noDetail = normalizeProduct({ ...legacyRaw, detailImages: [] });
  const notLoaded = validateProduct(noDetail, { detailState: 'not_loaded' }).find((e) => e.includes('详情图'));
  assert.match(notLoaded, /采集窗口/);
  assert.match(notLoaded, /重新采集/);
  const empty = validateProduct(noDetail, { detailState: 'empty' }).find((e) => e.includes('详情图'));
  assert.match(empty, /没有商品介绍/);
  assert.doesNotMatch(empty, /重新采集/);
  const parseFailed = validateProduct(noDetail, { detailState: 'parse_failed' }).find((e) => e.includes('详情图'));
  assert.match(parseFailed, /没解析出详情图/);
  assert.match(parseFailed, /重新采集/);
  // 采到了详情图时不管状态如何都不提示
  assert.ok(!validateProduct(normalizeProduct(legacyRaw), { detailState: 'not_loaded' }).some((e) => e.includes('详情图')));
});

test('源页面参数里没有保质期时，取 wareInfoReadMap.shelf_life（天）', () => {
  const p = normalizeProduct({ ...legacyRaw, wareInfo: { shelf_life: '364', IsYouShelfLife: '1' } });
  assert.deepEqual(p.params.find((x) => x.name === '保质期'), { name: '保质期', value: '364天' });
});

test('参数里已有保质期时以参数为准；shelf_life 为 0 或缺失时不补', () => {
  const withParam = normalizeProduct({
    ...legacyRaw,
    params: [...legacyRaw.params, ['保质期', '12个月']],
    wareInfo: { shelf_life: '364' },
  });
  assert.equal(withParam.params.find((x) => x.name === '保质期').value, '12个月');
  for (const wareInfo of [{ shelf_life: '0' }, { shelf_life: '' }, {}, undefined]) {
    const p = normalizeProduct({ ...legacyRaw, wareInfo });
    assert.equal(p.params.find((x) => x.name === '保质期'), undefined);
  }
});

test('保质期先用参数和主数据，再用图文详情的明确标注，跳过零值', () => {
  const raw = { params: [['保质期', '0天']], detailShelfLife: '3年' };
  assert.deepEqual(normalizeProduct(raw).params, [{ name: '保质期', value: '3年' }]);
  assert.deepEqual(normalizeProduct({ ...raw, wareInfo: { shelf_life: '730' } }).params, [{ name: '保质期', value: '730天' }]);
});

test('儿童化妆品由备案名称和适用年龄共同确认，保留明确的源值', () => {
  const type = (params) => normalizeProduct({ domTitle: '儿童保湿霜', params }).params.find((p) => p.name === '是否儿童化妆品')?.value;
  const filing = ['批准文号/备案编号', '沪G妆网备字2025001234'];
  const name = ['产品（注册/备案）名称', '品牌婴幼儿保湿霜'];
  const age = ['适用年龄', '0岁以上'];
  assert.equal(type([filing, name, age]), '儿童化妆品');
  assert.equal(type([filing, age]), undefined);
  assert.equal(type([name, age]), undefined);
  assert.equal(type([filing, name]), undefined);
  assert.equal(type([filing, name, age, ['是否儿童化妆品', '非儿童化妆品']]), '非儿童化妆品');
  assert.equal(type([['批准文号/备案编号', '浙国牙膏网备字2025000024'], name, age]), undefined);
});

test('农药登记证号保留明文证号，去掉复用本 SKU 的占位值', () => {
  const number = (value) => normalizeProduct({
    skuId: '100012340056', params: [['农药登记证号', value]],
  }).params.find((p) => p.name === '农药登记证号')?.value;
  assert.equal(number('100012340056'), undefined);
  assert.equal(number('WP20201234'), 'WP20201234');
});

test('按明确的备案或注册编号补化妆品类型，保留原值并跳过冲突编号', () => {
  const type = (params) => normalizeProduct({ params }).params.find((p) => p.name === '是否特殊化妆品')?.value;
  const filing = ['批准文号/备案编号', '沪G妆网备字2025001234'];
  const registered = ['化妆品注册证编号', '国妆特进字20250001'];
  assert.equal(type([filing]), '非特殊化妆品');
  assert.equal(type([registered]), '特殊化妆品');
  assert.equal(type([filing, registered]), undefined);
  assert.equal(type([['批准文号', '国妆原备字2025000012']]), undefined);
  assert.equal(type([filing, ['是否特殊化妆品', '跨境商品']]), '跨境商品');
  const nonCosmeticLabel = ['是否特殊化妆品', '非妆字号'];
  assert.equal(type([nonCosmeticLabel, ['批准文号/备案编号', '皖G妆网备字2024000673']]), '非特殊化妆品');
  assert.equal(type([nonCosmeticLabel]), '非妆字号');
  assert.equal(type([nonCosmeticLabel, registered]), '非妆字号');
  assert.equal(type([nonCosmeticLabel, filing, registered]), '非妆字号');
  // 牙膏备案编号（含/不含“网”字、进口备案）同样可确认为非特殊化妆品，并归一化多值中的制表符空白
  assert.equal(type([['批准文号/备案编号', '浙国牙膏备字2023000262']]), '非特殊化妆品');
  assert.equal(type([nonCosmeticLabel, ['批准文号/备案编号', '浙国牙膏网备字2025000024']]), '非特殊化妆品');
  assert.equal(type([['批准文号/备案编号', '国牙膏网备进字(沪)2024000001']]), '非特殊化妆品');
  const multi = normalizeProduct({
    params: [['批准文号/备案编号', '浙国牙膏网备字2023000289\t 浙国牙膏网备字2023000190\t 浙国牙膏网备字2023000260']],
  });
  assert.equal(
    multi.params.find((p) => p.name === '批准文号/备案编号').value,
    '浙国牙膏网备字2023000289 浙国牙膏网备字2023000190 浙国牙膏网备字2023000260',
  );
});

test('取 wareInfoReadMap.upc_code 作为商品条形码', () => {
  const p = normalizeProduct({ ...legacyRaw, wareInfo: { shelf_life: '364', upc_code: '6914973609563' } });
  assert.equal(p.upc, '6914973609563');
});

test('牙膏备案栏的条形码和型号仅保留在原始数据中，待核对当前规格', () => {
  const name = '批准文号/备案编号';
  const raw = {
    skuId: '100415614536',
    crumbs: ['个人护理', '口腔护理', '牙膏', '纳爱斯'],
    brandText: '纳爱斯',
    wareInfo: { category_id: '16806', brand_id: '60172', upc_code: '100415614536' },
  };
  for (const value of ['6910019035273', '修护牙釉质']) {
    const input = { ...raw, params: [[name, value]] };
    const product = normalizeProduct(input);
    assert.deepEqual(product.params, []);
    assert.equal(product.upc, '');
    assert.match(collectWarnings(product)[0], /未采集到有效的牙膏备案编号/);
    assert.equal(input.params[0][1], value);
    assert.deepEqual(withCollectedParams({ ...product, params: [{ name, value }] }).params, []);
  }
  const selected = normalizeProduct({
    ...raw,
    params: [[name, '修护牙釉质'], [name, '浙国牙膏网备字 2026000075 6910019035273、浙国牙膏网备字2026000076']],
  });
  assert.equal(selected.params[0].value, '浙国牙膏网备字2026000075 浙国牙膏网备字2026000076');
  assert.deepEqual(collectWarnings(selected), []);
  assert.equal(normalizeProduct({ params: [[name, '国药准字H20200001']] }).params[0].value, '国药准字H20200001');
});

test('婴童牙膏也会排除备案号栏的条码占位，并按实际包装补规格', () => {
  const name = '批准文号/备案编号';
  const raw = {
    skuId: '100000120012',
    domTitle: '测试品牌儿童牙膏香橙味65g*2支',
    brandText: '测试品牌',
    packList: '儿童牙膏65g*2、牙刷*1',
  };
  const categories = [
    { crumbs: ['母婴', '婴童洗护', '婴童口腔护理', '婴童牙膏', '测试品牌'] },
    { wareInfo: { category_id: '13289', category_id4: '29624' } },
  ];
  const upcPlaceholder = '6901234567892';
  const filing = '粤国牙膏网备字2025001234';
  for (const category of categories) {
    const params = [[name, upcPlaceholder], [name, filing]];
    const product = normalizeProduct({ ...raw, ...category, params });
    const values = Object.fromEntries(product.params.map(({ name, value }) => [name, value]));
    assert.equal(values[name], filing);
    assert.equal(values['包装规格'], '2支');
    assert.equal(values['总净含量'], '130g');
    const legacy = withCollectedParams({ ...product, params: [{ name, value: upcPlaceholder }] });
    assert.equal(legacy.params.some((p) => p.name === name), false);
    assert.ok(collectWarnings(legacy).some((warning) => warning.includes('未采集到有效的牙膏备案编号')));
  }
});

test('upc_code 缺失或不是 8~14 位数字时 upc 为空', () => {
  for (const wareInfo of [{ upc_code: '' }, { upc_code: '无' }, { upc_code: '123' }, {}, undefined]) {
    assert.equal(normalizeProduct({ ...legacyRaw, wareInfo }).upc, '', JSON.stringify(wareInfo));
  }
});

test('京东没有条形码时 upc_code 填的是 SKU 编号本身：不当作条形码', () => {
  // 实例：item.jd.com/100229520979 的 wareInfoReadMap.upc_code === '100229520979'
  const raw = { ...legacyRaw, skuId: '100229520979', pageConfig: { ...legacyRaw.pageConfig, skuid: 100229520979, colorSize: [] } };
  assert.equal(normalizeProduct({ ...raw, wareInfo: { upc_code: '100229520979' } }).upc, '');
  // 同款其它规格的 SKU 编号也不是条形码
  assert.equal(normalizeProduct({ ...legacyRaw, wareInfo: { upc_code: '100002' } }, { allVariants: true }).upc, '');
  assert.equal(normalizeProduct({ ...legacyRaw, wareInfo: { upc_code: '10000205' } }).upc, '10000205');
});

test('upc_code 为“SKU编号;条形码”多值格式时取出条形码', () => {
  const raw = { ...legacyRaw, skuId: '100050587042', pageConfig: { ...legacyRaw.pageConfig, skuid: 100050587042, colorSize: [] } };
  assert.equal(normalizeProduct({ ...raw, wareInfo: { upc_code: '100050587042;6914973600058' } }).upc, '6914973600058');
});

// 2026-11 10139321640215：页面没返回商品数据时退回 HTML 采集，没有品牌参数，面包屑最后一级是品牌
const domRaw = {
  source: 'dom',
  skuId: '10139321640215',
  domTitle: '维达（Vinda）超韧抽纸3层M码 餐巾纸面巾纸 150抽*3包',
  crumbs: ['家庭清洁/纸品', '清洁纸品', '抽纸', '常规抽纸', '维达（Vinda）'],
  brandText: '',
  wareInfo: null,
  mainImages: ['jfs/t1/1/a.jpg'],
  priceText: '21.34',
};

// 2026-11-20 7224900：页面品牌写“洁柔”，面包屑末级是“洁柔（C&S）”，末级也是品牌，不是叶子类目
test('normalizeProduct: 品牌名和面包屑末级只差括号里的别名时，末级仍当作品牌', () => {
  for (const brandText of ['维达', 'Vinda', '维达（Vinda）', '维达(Vinda)']) {
    const p = normalizeProduct({ ...domRaw, brandText });
    assert.equal(p.leafCategory, '常规抽纸', brandText);
  }
  const other = normalizeProduct({ ...domRaw, brandText: '清风', domTitle: '清风抽纸' });
  assert.equal(other.leafCategory, '维达（Vinda）', '品牌对不上时不猜');
});

test('normalizeProduct: 没有品牌参数时，标题开头的面包屑末级当作品牌，不当作叶子类目', () => {
  const p = normalizeProduct(domRaw);
  assert.equal(p.brand.name, '维达（Vinda）');
  assert.equal(p.leafCategory, '常规抽纸');
  // 标题开头不是面包屑末级时不猜
  const other = normalizeProduct({ ...domRaw, domTitle: '超韧抽纸3层M码' });
  assert.equal(other.brand.name, '');
  assert.equal(other.leafCategory, '维达（Vinda）');
});

test('normalizeProduct: 面包屑末级不像品牌（叶子类目）时，即使标题以它开头也不当作品牌', () => {
  const p = normalizeProduct({ ...domRaw, domTitle: '牙刷套装 软毛 4支', crumbs: ['个护健康', '口腔护理', '牙刷'] });
  assert.equal(p.brand.name, '');
  assert.equal(p.leafCategory, '牙刷');
  const latin = normalizeProduct({ ...domRaw, domTitle: 'Vinda 抽纸', crumbs: ['家庭清洁/纸品', '抽纸', 'Vinda'] });
  assert.equal(latin.brand.name, 'Vinda');
  assert.equal(latin.leafCategory, '抽纸');
});

test('collectWarnings: 没读到类目ID时提示（发布时会被拦下）；下架时提示', () => {
  const [missing] = collectWarnings(normalizeProduct(domRaw));
  assert.match(missing, /没有读到源商品的类目ID和品牌ID/);
  assert.match(missing, /重新采集/);
  assert.match(missing, /类目ID路径/);
  const ok = normalizeProduct({ ...domRaw, wareInfo: { category_id1: '15901', category_id2: '15902', category_id: '15908', brand_id: '17519' } });
  assert.deepEqual(collectWarnings(ok), []);
  assert.deepEqual(collectWarnings({ ...ok, offShelf: '商品已下架' }), ['源商品已下架（商品已下架）：页面不显示价格和规格，请核对采集到的信息']);
  // 下架商品页本来就没有这些数据：不建议重新采集
  const offMissing = collectWarnings({ ...normalizeProduct(domRaw), offShelf: '商品已下架' })[0];
  assert.doesNotMatch(offMissing, /重新采集/);
  assert.match(offMissing, /类目ID路径/);
  assert.match(collectWarnings({ ...ok, vc: { ...ok.vc, brandId: null }, brand: { id: null, name: '' } })[0], /品牌ID/);
});
