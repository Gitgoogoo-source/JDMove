// 注入到京东商品页（MAIN world）执行，返回原始商品数据。
// 页面结构经常改版，因此每项数据都有多套兜底策略；归一化在扩展侧完成。
(() => {
  const NS = (window.__JDMOVE__ = window.__JDMOVE__ || {});
  if (NS.extractItem && NS.extractPrice && NS.extractSkuIds && NS.extractSkuIdsWithTitles && NS.extractBgAware && NS.extractVideoFiltered) return;
  NS.extractSkuIdsWithTitles = true;
  NS.extractBgAware = true;
  NS.extractVideoFiltered = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = (el) => (el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '');
  const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  // 商品页域名，与 src/shared/url-utils.js 的 ITEM_HOSTS 一致：全球购跳到 npcitem.jd.hk，京东健康跳到 item.jingdonghealth.cn
  const ITEM_HOST_RE = /^(?:item(?:\.m)?\.jd\.com|npcitem\.jd\.hk|item\.jingdonghealth\.cn)$/;
  const first = (sels) => {
    for (const s of sels) {
      const el = document.querySelector(s);
      if (el && text(el)) return el;
    }
    return null;
  };

  function pageType() {
    const href = location.href;
    if (/bizsafe-intercept/.test(href)) return 'merchant_block';
    if (/pc-frequent|risk_handler|safe\.jd\.com/.test(href) || /频控|访问频繁/.test(document.title)) return 'throttle';
    if (/passport\.jd\.com/.test(href)) return 'login';
    if (/验证/.test(document.title) && !document.querySelector('.sku-name, #spec-list')) return 'throttle';
    if (ITEM_HOST_RE.test(location.hostname)) return 'item';
    return 'unknown';
  }

  function pageConfigProduct() {
    const p = window.pageConfig && window.pageConfig.product;
    if (!p || !p.skuid) return null;
    const pick = ['skuid', 'name', 'src', 'imageList', 'cat', 'brand', 'colorSize', 'desc', 'venderId', 'shopId', 'isSelf'];
    const out = {};
    for (const k of pick) if (p[k] !== undefined) out[k] = JSON.parse(JSON.stringify(p[k]));
    return out;
  }

  // 新版商品页（React）：在组件状态中寻找 wareBusiness 接口数据，优先用带商品主数据 wareInfoReadMap 的那份。
  // 单规格商品（如京东健康的药品）没有 colorSizeVO；页面先渲染的半成品状态只有 skuHeadVO（或再加 pageConfigVO）。
  // 已下架的商品（2026-11 实测 10139321640215）整份数据都没有 wareInfoReadMap 和价格，类目和品牌 ID 只在 pageConfigVO 里
  const isObject = (v) => Boolean(v && typeof v === 'object');
  const hasReadMap = (v) => isObject(v) && Boolean(v.skuHeadVO && v.wareInfoReadMap);
  const isRendered = (v) => isObject(v) && Boolean(v.skuHeadVO && v.crumbInfoVO && v.mainImageVO && v.pageConfigVO);
  /** 商品页的下架提示（itemOverVO.itemOverTip，如“商品已下架”）；在售时为空 */
  const offShelfTip = (b) => String((b && b.itemOverVO && b.itemOverVO.itemOverTip) || '').trim();
  function reactBusiness() {
    const root = document.getElementById('root');
    const key = root && Object.keys(root).find((k) => k.startsWith('__reactContainer'));
    if (!key) return null;
    const stack = [root[key]];
    let guard = 0;
    let rendered = null;
    while (stack.length && guard < 50000) {
      guard += 1;
      const f = stack.pop();
      if (!f) continue;
      let st = f.memoizedState;
      for (let i = 0; st && i < 40; i += 1, st = st.next) {
        const v = st.memoizedState && st.memoizedState.current;
        if (hasReadMap(v)) return v;
        if (!rendered && isRendered(v)) rendered = v;
      }
      if (f.child) stack.push(f.child);
      if (f.sibling) stack.push(f.sibling);
    }
    return rendered;
  }

  const { jfsOf } = NS;

  // 商品主数据里要带回扩展侧的字段：保质期（参数列表没有时兜底）、商品条形码（页面上不显示），
  // 以及 VC 自营发布用的四级类目 ID、品牌 ID、型号、包装长宽高（mm）、毛重（kg）、质保、
  // SPU、系列、危险品标记、features2（含 shortTitle / skuNameWithoutBrand）、销售属性；
  // 货号 item_num：POP 商品的 model 常是空的，货号有值
  const WARE_INFO_KEYS = [
    'shelf_life', 'upc_code',
    'category_id1', 'category_id2', 'category_id', 'category_id4',
    'brand_id', 'model', 'item_num', 'weight', 'length', 'width', 'height', 'warranty',
    'realSpuId', 'main_sku_id', 'seriesId', 'isdangergoods', 'features2', 'sale_attributes',
  ];
  const asText = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const pickWareInfo = (read) => Object.fromEntries(WARE_INFO_KEYS.map((k) => [k, asText(read[k])]));
  // 完整主数据：只写进本地“原始数据.json”备查（排查采集问题、以后补字段不用重新采集），不进商品数据
  const allWareInfo = (read) => Object.fromEntries(Object.entries(read).map(([k, v]) => [k, asText(v)]));
  // 没有主数据时（已下架的商品）用 pageConfigVO：cat 是一级到末级类目 ID，brand 是品牌 ID；其余字段留空
  function configWareInfo(cfg) {
    const cat = Array.isArray(cfg.cat) ? cfg.cat.map(asText) : [];
    const empty = Object.fromEntries(WARE_INFO_KEYS.map((k) => [k, '']));
    const ids = { category_id1: cat[0], category_id2: cat[1], category_id: cat[2], category_id4: cat[3], brand_id: asText(cfg.brand) };
    return Object.assign(empty, Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, v || ''])));
  }

  function fromBusiness(b) {
    const images = [];
    const mainArea = b.mainImageVO && b.mainImageVO.mainImageArea;
    if (mainArea && mainArea.imageUrl) images.push(jfsOf(mainArea.imageUrl));
    for (const c of (b.mainImageVO && b.mainImageVO.carouselArea) || []) {
      // siteType === '2' 或带 videos 的条目是主图视频封面（如采销讲解视频封面），不是商品主图；siteType === '3' 是规格参数入口
      if (!c || String(c.siteType) === '2' || (Array.isArray(c.videos) && c.videos.length)) continue;
      images.push(jfsOf(c.imageUrl));
    }
    // 规格：每个按钮的 skuList 表示包含该规格值的 SKU，逐维汇总得到每个 SKU 的规格组合
    const bySku = {};
    for (const dim of (b.colorSizeVO && b.colorSizeVO.colorSizeList) || []) {
      for (const btn of dim.buttons || []) {
        const skus = btn.skuList && btn.skuList.length ? btn.skuList : [btn.skuId];
        for (const sku of skus) {
          if (!sku) continue;
          bySku[sku] = Object.assign(bySku[sku] || { skuId: sku }, { [dim.title || '规格']: btn.text });
        }
      }
    }
    const attrs = ((b.productAttributeVO && b.productAttributeVO.coreAttributes) || []).concat(
      (b.productAttributeVO && b.productAttributeVO.attributes) || [],
    );
    const pageCfg = b.pageConfigVO || {};
    const readMap = b.wareInfoReadMap || null;
    const read = readMap || {};
    return {
      title: (b.skuHeadVO && b.skuHeadVO.skuTitle) || '',
      crumbs: ((b.crumbInfoVO && b.crumbInfoVO.crumbs) || []).map((c) => c.text).filter(Boolean),
      params: attrs.map((a) => [a.labelName, a.labelValue]),
      // 与页面显示一致：取主价格（京东价/补贴价等），不取页面不显示的原价 op
      priceText: NS.pickBusinessPrice(b),
      brandText: read.cn_brand || '',
      wareInfo: readMap ? pickWareInfo(readMap) : configWareInfo(pageCfg),
      wareInfoAll: readMap ? allWareInfo(readMap) : null,
      offShelf: offShelfTip(b),
      shopName: (b.itemShopInfo && b.itemShopInfo.shopName) || '',
      pageConfig: {
        skuid: (b.price && b.price.id) || skuIdFromUrl(),
        name: (b.skuHeadVO && b.skuHeadVO.skuTitle) || '',
        imageList: images.filter(Boolean),
        brand: pageCfg.brand || null,
        colorSize: Object.values(bySku),
        cat: (read.category_id && [read.category_id]) || (Array.isArray(pageCfg.cat) ? pageCfg.cat : []),
      },
    };
  }

  function skuIdFromUrl() {
    const m = location.pathname.match(/(\d{6,})\.html/);
    return m ? m[1] : '';
  }

  function crumbs() {
    const sels = ['#crumb-wrap .crumb .item a', '.crumb .item a', '[class*="crumb"] a', '[class*="breadcrumb"] a'];
    for (const s of sels) {
      const list = qsa(s).map(text).filter((t) => t && t.length < 30);
      if (list.length >= 2) return list;
    }
    return [];
  }

  function brandText() {
    const el = first(['#parameter-brand li a', '#parameter-brand li', '.p-parameter-brand a', '[class*="brand"] a[href*="brand"]']);
    return text(el).replace(/^品牌[：:]\s*/, '');
  }

  const attrText = (el) => {
    if (!el) return '';
    const titleEl = el.getAttribute && el.getAttribute('title') ? el : el.querySelector && el.querySelector('.text[title], [title]');
    const full = titleEl && titleEl.getAttribute && titleEl.getAttribute('title');
    return String(full || text(el)).replace(/\s+/g, ' ').trim();
  };

  // 参数：li "名称：值"、dl dt/dd、table th/td 多种结构
  function params() {
    const pairs = [];
    // 新版规格参数：高亮卡片是“值、名称”，普通行是“名称、值”；长文本优先取 [title] 里的完整值。
    for (const row of qsa('.highlight-attrs .item, .attrs .item')) {
      const name = attrText(row.querySelector('.desc .text, .label'));
      if (name && name !== '包装清单') pairs.push([name, attrText(row.querySelector('.title, .value'))]);
    }
    const roots = qsa(
      '#detail, .p-parameter, .parameter2, .Ptable, #parameter2, [class*="param"], [class*="Param"], [class*="spec-list"], [class*="specification"]',
    );
    const seenNodes = new Set();
    for (const root of roots) {
      for (const li of qsa('li', root)) {
        if (seenNodes.has(li)) continue;
        seenNodes.add(li);
        const t = text(li);
        const m = t.match(/^([^：:]{1,20})[：:]\s*(.{1,200})$/);
        if (m) pairs.push([m[1], m[2]]);
      }
      for (const dl of qsa('dl', root)) {
        const dts = qsa('dt', dl);
        const dds = qsa('dd', dl).filter((dd) => !dd.classList.contains('Ptable-tips'));
        dts.forEach((dt, i) => dds[i] && pairs.push([text(dt), text(dds[i])]));
      }
      for (const tr of qsa('tr', root)) {
        const cells = qsa('th, td', tr);
        if (cells.length === 2) pairs.push([text(cells[0]), text(cells[1])]);
      }
    }
    return pairs.filter(([k, v]) => k && v && k.length <= 20);
  }

  const isVideoThumb = (img) => {
    const cls = String(img.className || '');
    if (/play-icon/i.test(cls)) return true;
    if (img.closest && img.closest('.play-btn')) return true;
    const item = img.closest && img.closest('.item');
    return Boolean(item && item.querySelector && item.querySelector('.thumbnails-play-icon'));
  };

  function mainImages() {
    const sels = ['#spec-list img', '.spec-list img', '.lh li img', '[class*="thumb"] img', '[class*="preview"] img', '#spec-img', '[class*="main-img"] img'];
    const urls = [];
    for (const s of sels) {
      for (const img of qsa(s)) {
        if (isVideoThumb(img)) continue;
        const u = img.getAttribute('data-url') || img.getAttribute('data-origin') || img.getAttribute('data-src') || img.currentSrc || img.src;
        if (u && /360buyimg\.com/.test(u)) urls.push(u);
      }
      if (urls.length >= 3) break;
    }
    return urls;
  }

  const NON_MAIN_PRICE_SEL = '[class*="recommend"], [class*="Recommend"], [class*="guess"], [class*="similar"], [class*="hot-sale"], [class*="rank"]';

  function priceText() {
    const sels = [
      '.p-price .price',
      '.summary-price .price',
      '[class*="J-p-"]',
      '[class*="price"] [class*="num"]',
      '[class*="finalPrice"]',
      '[class*="price-now"]',
      '[class*="price"]',
    ];
    for (const s of sels) {
      for (const el of qsa(s)) {
        if (el.closest && el.closest(NON_MAIN_PRICE_SEL)) continue;
        const t = text(el);
        if (/\d/.test(t) && t.length < 30 && !/plus|PLUS|会员|原价|划线/.test(t + (el.className || ''))) return t;
      }
    }
    return '';
  }

  function saleDims() {
    const dims = [];
    for (const group of qsa('.specification-group')) {
      const name = text(group.querySelector('.specification-group-label'));
      const values = qsa('.specification-item-sku', group).map((el) => ({
        text: text(el.querySelector('.specification-item-sku-text')) || text(el),
        skuId: el.getAttribute('data-sku') || '',
        selected: el.classList.contains('specification-item-sku--selected'),
      })).filter((v) => v.text);
      if (name && values.length) dims.push({ name, values });
    }
    if (dims.length) return dims;
    for (const box of qsa('#choose-attrs .p-choose, [class*="choose-attr"], [class*="sku-attr"] > div')) {
      const name = (box.getAttribute('data-type') || text(box.querySelector('.dt, [class*="label"], [class*="title"]'))).replace(/[：:]/g, '').trim();
      const values = qsa('.item, [class*="item"], li', box)
        .map((el) => ({
          text: el.getAttribute('data-value') || text(el.querySelector('i, span')) || text(el),
          skuId: el.getAttribute('data-sku') || '',
          selected: el.classList.contains('selected') || el.getAttribute('aria-selected') === 'true',
        }))
        .filter((v) => v.text && v.text.length <= 40);
      if (name && values.length) dims.push({ name, values });
    }
    return dims;
  }

  // 新版商品详情的参数区里，“包装清单”单独占一行（.item.exclusive-row，div.label + div.value），
  // 单独保存到 packList；旧版页面是 .package-list 段落
  const PACK_LIST_LABEL = '包装清单';
  function packListValue(el) {
    const content = el?.getAttribute?.('title') || el?.innerText || el?.textContent || '';
    return content.split(/\r?\n/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  }

  function packListText() {
    for (const row of qsa('.item.exclusive-row, [class*="attrs"] .item')) {
      if (text(row.querySelector('.label')) !== PACK_LIST_LABEL) continue;
      const value = packListValue(row.querySelector('.value .text[title]') || row.querySelector('.value'));
      if (value) return value;
    }
    const old = document.querySelector('.package-list p, .package-list');
    return packListValue(old).replace(/^包装清单[：:]?\s*/, '');
  }

  function detailRoot() {
    const sels = ['#detail-main', '#J-detail-content', '.detail-content', '#detail .detail-content', '[class*="detail-content"]', '[class*="goods-detail"]', '[class*="graphic"]'];
    for (const s of sels) {
      const el = document.querySelector(s);
      if (el && el.querySelector('img, style, [class*="ssd-module"]')) return el;
    }
    return null;
  }

  function detailShelfLife(root) {
    const content = root?.innerText || root?.textContent || '';
    const values = new Set(Array.from(content.matchAll(
      /^\s*(?:产品)?保质期(?:限)?(?:[（(]未开封[）)])?\s*[：:]?\s*([1-9]\d*)\s*(个月|天|日|月|年)\s*(?:[（(]未开封[）)])?[。.]?[\t ]*$/gm,
    ), ([, amount, unit]) => amount + unit));
    return values.size === 1 ? [...values][0] : '';
  }

  // 新版商品页“商品详情”楼层：标题 #SPXQ-title 的父节点；骨架 .imgtext-ske 在详情加载完成后被替换
  const DETAIL_WAIT_MS = 8000;
  const DETAIL_POLL_MS = 400;

  async function detailSnapshot() {
    const root = detailRoot();
    const images = root ? NS.detailFromRoot(root, await NS.fetchExternalCss(root)) : [];
    const moduleCount = root ? root.querySelectorAll('.ssd-module').length : 0;
    const title = document.getElementById('SPXQ-title');
    const section = title && title.parentElement;
    const skeleton = document.querySelector('.imgtext-ske');
    const state = NS.classifyDetail({
      imageCount: images.length,
      moduleCount,
      hasSection: Boolean(section),
      skeleton: Boolean(skeleton),
      sectionText: text(section),
    });
    return { state, images, skeleton, shelfLife: detailShelfLife(root || section) };
  }

  function triggerBgDetail(all = false) {
    const bg = window.__JDMOVE_BG__;
    if (bg && typeof bg.triggerDetailIntersection === 'function') {
      bg.triggerDetailIntersection({ all });
      return true;
    }
    return false;
  }

  // 详情区要等骨架进入视口才会加载：把骨架滚到视口中间并等待，超时仍未加载记为 not_loaded；
  // 后台模式下 Chrome 暂停渲染管线，同时借助 jd-bg-hook 主动触发详情区对应的 IntersectionObserver。
  async function waitForDetail(timeout = DETAIL_WAIT_MS, { background = false, forceTriggerAll = false } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      const snap = await detailSnapshot();
      if (snap.state !== NS.DETAIL_STATE.pending) return snap;
      if (Date.now() >= end) return { ...snap, state: NS.DETAIL_STATE.notLoaded };
      if (snap.skeleton) snap.skeleton.scrollIntoView({ block: 'center' });
      if (background || document.visibilityState === 'hidden') triggerBgDetail(forceTriggerAll);
      await sleep(DETAIL_POLL_MS);
    }
  }

  function jumpToDetailAnchor() {
    const anchor = document.querySelector('.imgtext-ske') || document.getElementById('SPXQ-title');
    if (anchor && typeof anchor.scrollIntoView === 'function') {
      anchor.scrollIntoView({ block: 'center' });
    } else {
      window.scrollTo(0, Math.floor((document.documentElement.scrollHeight || 0) * 0.5));
    }
  }

  async function scrollThrough() {
    const total = document.documentElement.scrollHeight;
    const step = Math.max(400, Math.floor(window.innerHeight * 0.8));
    for (let y = 0; y < total; y += step) {
      window.scrollTo(0, y);
      await sleep(250 + Math.random() * 250);
    }
    await sleep(800);
    window.scrollTo(0, 0);
  }

  // 只读到没有主数据的商品数据时：已下架的商品直接用（主数据不会来）；在售的商品等到超时，
  // 主数据晚到（网络慢）时不会提前用残缺的数据，超时仍没有才用它
  async function waitForBusiness(timeout = 6000) {
    const end = Date.now() + timeout;
    let partial = null;
    while (Date.now() < end) {
      const b = reactBusiness();
      if (b && (b.wareInfoReadMap || offShelfTip(b))) return b;
      if (b) partial = b;
      else if (window.pageConfig && window.pageConfig.product && window.pageConfig.product.skuid) return null;
      await sleep(300);
    }
    return partial;
  }

  async function waitForPrice(timeout = 5000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const t = priceText();
      if (/\d/.test(t)) return t;
      await sleep(300);
    }
    return '';
  }

  NS.extractItem = async function extractItem(opts = {}) {
    const type = pageType();
    if (type !== 'item') return { pageType: type, url: location.href };
    const biz = await waitForBusiness();
    const fromBiz = biz ? fromBusiness(biz) : null;
    const pc = (fromBiz && fromBiz.pageConfig) || pageConfigProduct();
    // 已下架的商品页不显示价格，不用等
    const offShelf = (fromBiz && fromBiz.offShelf) || '';
    const price = fromBiz && fromBiz.priceText ? fromBiz.priceText : offShelf ? priceText() : await waitForPrice();
    const isBg = Boolean(opts.backgroundMode) || document.visibilityState === 'hidden';
    const forceTriggerAll = Boolean(opts.forceTriggerAll);
    if (opts.scrollDetail !== false) {
      // 后台标签页里 setTimeout 会被 Chrome 限流到 1s/次：跳过逐屏循环滚动，改为直接定位详情骨架并触发懒加载钩子
      if (isBg) {
        jumpToDetailAnchor();
        triggerBgDetail(forceTriggerAll);
      } else {
        await scrollThrough();
      }
    } else if (isBg) {
      jumpToDetailAnchor();
      triggerBgDetail(forceTriggerAll);
    }
    const detail = await waitForDetail(opts.detailWaitMs == null ? DETAIL_WAIT_MS : opts.detailWaitMs, {
      background: isBg,
      forceTriggerAll,
    });
    window.scrollTo(0, 0);
    const shopName = (fromBiz && fromBiz.shopName) || text(first(['.contact .name', '.J-hove-wrap .name', '[class*="shop-name"]', '[class*="shopName"]']));
    const self = document.querySelector('.u-jd, [class*="self-operated"], [class*="ziying"]');
    return {
      pageType: 'item',
      source: fromBiz ? 'react' : pc ? 'pageConfig' : 'dom',
      url: location.href.split('#')[0],
      skuId: (pc && String(pc.skuid)) || skuIdFromUrl(),
      pageConfig: pc,
      domTitle: (fromBiz && fromBiz.title) || text(first(['.sku-name', '.itemInfo-wrap .sku-name', '[class*="sku-title"]', '[class*="goods-title"]', 'h1'])),
      docTitle: document.title,
      crumbs: fromBiz && fromBiz.crumbs.length ? fromBiz.crumbs : crumbs(),
      brandText: (fromBiz && fromBiz.brandText) || brandText(),
      params: (fromBiz ? fromBiz.params : []).concat(params()),
      wareInfo: fromBiz ? fromBiz.wareInfo : null,
      wareInfoAll: fromBiz ? fromBiz.wareInfoAll : null,
      mainImages: mainImages(),
      priceText: price || priceText(),
      saleDims: saleDims(),
      packList: packListText(),
      detailShelfLife: detail.shelfLife,
      detailImages: detail.images,
      detailState: detail.state,
      isSelf: self || /自营/.test(shopName) ? true : null,
      offShelf,
    };
  };

  // 只读价格（检查已发布商品的京东今日价）：不滚动页面、不取图片，比完整采集快得多
  NS.extractPrice = async function extractPrice() {
    const type = pageType();
    if (type !== 'item') return { pageType: type, url: location.href };
    const biz = await waitForBusiness();
    const fromBiz = biz ? NS.pickBusinessPriceInfo(biz) : null;
    // 商品数据里没有价格时（如没有主数据的页面）读页面上显示的价格；已下架的商品页不显示价格，不用等
    const info = fromBiz && fromBiz.price ? fromBiz : { price: biz && offShelfTip(biz) ? '' : await waitForPrice(), label: '' };
    return {
      pageType: 'item',
      skuId: (biz && biz.price && String(biz.price.id || '')) || skuIdFromUrl(),
      priceText: info.price,
      label: info.label,
    };
  };

  const SKU_IDS_WAIT_MS = 10000;
  const SKU_IDS_POLL_MS = 400;

  // 当前 SPU 全部规格的 SKU 编码；页面数据还没渲染出来时返回 null
  function readSkuInfo() {
    const b = reactBusiness();
    if (b) {
      const ids = [(b.price && b.price.id) || skuIdFromUrl()];
      const specParts = {};
      for (const dim of (b.colorSizeVO && b.colorSizeVO.colorSizeList) || []) {
        for (const btn of dim.buttons || []) {
          const label = String(btn.text || '').replace(/\s+/g, ' ').trim();
          const skus = btn.skuList && btn.skuList.length ? btn.skuList : [btn.skuId];
          for (const rawSku of skus) {
            const sku = String(rawSku || '');
            ids.push(sku);
            if (/^\d+$/.test(sku) && label) {
              if (!specParts[sku]) specParts[sku] = [];
              if (!specParts[sku].includes(label)) specParts[sku].push(label);
            }
          }
        }
      }
      const specs = {};
      for (const [sku, parts] of Object.entries(specParts)) specs[sku] = parts.join(' ');
      const title = String((b.skuHeadVO && b.skuHeadVO.skuTitle) || '').replace(/\s+/g, ' ').trim();
      return { ids, title, specs };
    }
    const pc = window.pageConfig && window.pageConfig.product;
    if (pc && pc.skuid) {
      const ids = [pc.skuid];
      const specs = {};
      for (const row of pc.colorSize || []) {
        if (!row || !row.skuId) continue;
        const sku = String(row.skuId);
        ids.push(sku);
        const parts = Object.entries(row)
          .filter(([k]) => k !== 'skuId')
          .map(([, v]) => String(v || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean);
        if (parts.length) specs[sku] = parts.join(' ');
      }
      const title = String(pc.name || '').replace(/\s+/g, ' ').trim();
      return { ids, title, specs };
    }
    return null;
  }

  /**
   * 只读取当前 SPU 下全部规格的 SKU 编码与规格名（抓取店铺用，不取图片、价格）
   * @returns {Promise<{pageType: string, skuId: string, skuIds: string[], title: string, specs: Record<string, string>}>}
   */
  NS.extractSkuIds = async function extractSkuIds({ timeoutMs = SKU_IDS_WAIT_MS } = {}) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const type = pageType();
      const info = type === 'item' ? readSkuInfo() : null;
      if (info || type !== 'item' || Date.now() >= end) {
        const skuIds = Array.from(new Set(((info && info.ids) || []).map((v) => String(v || '')).filter((v) => /^\d+$/.test(v))));
        return { pageType: type, skuId: skuIdFromUrl(), skuIds, title: (info && info.title) || '', specs: (info && info.specs) || {} };
      }
      await sleep(SKU_IDS_POLL_MS);
    }
  };

  // 从当前列表页（店铺页/搜索页）提取商品 SKU
  NS.extractListSkus = function extractListSkus() {
    const ids = new Set();
    for (const a of qsa('a[href*="item.jd.com/"]')) {
      const m = a.href.match(/item\.jd\.com\/(\d{6,})\.html/);
      if (m) ids.add(m[1]);
    }
    for (const el of qsa('[data-sku]')) {
      const v = el.getAttribute('data-sku');
      if (/^\d{6,}$/.test(v)) ids.add(v);
    }
    return Array.from(ids);
  };
})();
