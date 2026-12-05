// 注入到 VC 自营发布页（wares-jdm.jd.com/vcProductPublish，MAIN world）。依赖 backend-core.js、backend-media.js 先注入。
// 页面和 POP 发布页同一套技术（Vue3 + form-create，PublishProduct.setupState.fApi），字段不同：
// 价格/采购员/销售员/长宽高等直接用 fApi.setValue 写；ERP 是自动完成输入框，要选下拉候选才会带出姓名；
// SKU 表没有价格库存列，商品名称/条形码在表格里填，规格和 SKU属性在抽屉里填（见 backend-vc-drawer.js）
(() => {
  const NS = window.__JDMOVE__;
  if (!NS || !NS.backend || !NS.backend.__media || NS.backend.__vc) return;
  const B = NS.backend;
  const { sleep, qsa, visible, textOf, norm, waitFor, setNativeValue, click } = B.util;
  const { componentChain, commitInput } = B.mediaUtil;

  // ---------- 状态 ----------
  // 发布页打不开时整页换成“信息展示异常”：.err-page .err-msg 是原因 + 时间（“您选择的类目不是末级类目; 2026-11-08 19:02:12”）
  const ERR_MSG_SEL = '.err-page .err-msg';
  const ERR_TIME_RE = /[;；]\s*\d{4}-\d{2}-\d{2}[\d\s:]*$/;
  const NOT_LEAF_RE = /不是末级类目/;

  function pageErrorText() {
    const el = qsa(ERR_MSG_SEL).find(visible);
    return el ? textOf(el).replace(ERR_TIME_RE, '').trim() : '';
  }

  /**
   * @returns {{page: string, ready: boolean, pageError: string, notLeaf: boolean, publishDisabled: boolean|null,
   *   publishDisabledMsg: string, categoryText: string, brandId: unknown, loginRequired: boolean}}
   *   pageError：页面显示的打不开原因；notLeaf：原因是类目不是末级类目
   */
  function vcStatus() {
    const path = location.pathname;
    const page = /^\/vcProductPublish/.test(path) ? 'vc_publish' : /categorySelect/.test(path) ? 'category' : 'other';
    const api = page === 'vc_publish' ? B.getFApi() : null;
    const fields = api ? api.fields() : [];
    const store = B.pinia() && B.pinia().state.value['publish-product'];
    const cat = (document.body.innerText.match(/商品类目\s*\n*\s*([^\n]+)/) || [])[1] || '';
    const pageError = page === 'vc_publish' ? pageErrorText() : '';
    return {
      page,
      ready: fields.includes('imageList') && fields.includes('productTitle'),
      pageError,
      notLeaf: NOT_LEAF_RE.test(pageError),
      publishDisabled: store ? !!store.publishDisabled : null,
      publishDisabledMsg: store ? store.publishDisabledMsg || '' : '',
      categoryText: cat.trim(),
      brandId: api ? api.getValue('brandId') : null,
      loginRequired: /passport\.jd\.com/.test(location.href),
    };
  }

  // ---------- 表单字段 ----------
  function optionsOf(api, field) {
    const rule = api.getRule(field) || {};
    let opts = rule.props && rule.props.options;
    if (typeof opts === 'string') {
      try {
        opts = JSON.parse(opts);
      } catch {
        opts = [];
      }
    }
    if (!Array.isArray(opts) || !opts.length) opts = rule.options || [];
    return opts.filter((o) => o && o.label != null);
  }

  /** 下拉字段按选项文字取值（商品包装“普通商品”→ '1'）；没有选项的字段原样返回 */
  function optionValue(api, field, label) {
    const opts = optionsOf(api, field);
    if (!opts.length) return label;
    const want = norm(label);
    const hit = opts.find((o) => norm(o.label) === want) || opts.find((o) => want && (norm(o.label).includes(want) || want.includes(norm(o.label))));
    return hit ? hit.value : null;
  }

  /** 标题：在输入框里输入（页面监听输入框计算字数），写不进去再直接写表单值 */
  async function setTitle(api, title) {
    const input = qsa('input').find((i) => /此标题仅用于|请输入商品标题/.test(i.placeholder || '') && visible(i));
    if (input) {
      setNativeValue(input, title);
      input.dispatchEvent(new Event('blur'));
      await sleep(200);
    }
    if ((api.getValue('productTitle') || {}).title !== title) {
      api.setValue('productTitle', Object.assign({}, api.getValue('productTitle'), { title }));
    }
    return (api.getValue('productTitle') || {}).title === title;
  }

  /**
   * 写一个字段：值一律是字符串（和在输入框里手动输入一样）；下拉字段按选项文字换成页面的选项值。
   * 写完严格读回比较（类型也要一致）：页面把值改成数字或别的格式时算没写进去
   * @returns {string} 空串 = 写好了；否则为失败原因
   */
  async function writeField(api, { field, label, value }) {
    const text = String(value);
    // 没有选项的字段 optionValue 原样返回字符串；下拉字段用页面自己的选项值，不改类型
    const want = optionValue(api, field, text);
    if (want == null) return `${label}（没有“${text}”这个选项）`;
    api.setValue(field, want);
    await sleep(50);
    const got = api.getValue(field);
    if (got === want) return '';
    return `${label}（写入“${want}”，页面上是 ${JSON.stringify(got)}）`;
  }

  /**
   * 标题 + 计划里按页面格式转好的字段（型号、价格、长宽高、毛重、物流售后），见 shared/vc-form-values.js
   * @param {{title: string, entries: {field: string, label: string, value: string, critical: boolean}[]}} plan
   * @returns {Promise<{ok: boolean, failed: string[], skipped: string[]}>}
   *   failed：没写进去的（“标签（原因）”）；skipped：页面上没有这个字段
   */
  async function vcSetFields({ title, entries = [] }) {
    const api = B.getFApi();
    if (!api) return { ok: false, failed: ['表单未就绪'], skipped: [] };
    const failed = [];
    const skipped = [];
    if (title && !(await setTitle(api, title))) failed.push('标题');
    const fields = api.fields();
    for (const entry of entries) {
      if (entry.value == null || entry.value === '') continue;
      if (!fields.includes(entry.field)) {
        skipped.push(entry.label);
        continue;
      }
      const err = await writeField(api, entry);
      if (err) failed.push(err);
    }
    return { ok: failed.length === 0, failed, skipped };
  }

  // ---------- 保存前检查提交数据 ----------
  // 保存草稿/发布商品都先调 PublishProduct 的 convertData() 把表单转成提交数据（只读，不发请求）。
  // 这里用同一个函数生成提交数据，检查插件写过的字段是不是字符串；带小数的 JS 数字会被网关拒收（[455]/[456]）
  function publishProductSetup() {
    const api = B.getFApi();
    const inst = api && api.fields().includes('productTitle') ? api.el('productTitle') : null;
    let c = inst && inst.$ && inst.$.parent;
    for (let i = 0; c && i < 40; i += 1, c = c.parent) {
      if ((c.type.name || c.type.__name) === 'PublishProduct' && c.setupState) return c.setupState;
    }
    return null;
  }

  const PAYLOAD_SYNC_MS = 300;
  const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);

  /** 提交数据里所有带小数的 JS 数字的路径（最多 20 个） */
  function floatPaths(obj, prefix = '', out = [], depth = 0) {
    if (out.length >= 20 || depth > 6 || obj == null || typeof obj !== 'object') return out;
    for (const [k, v] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)) out.push(`${path}=${v}`);
      else if (v && typeof v === 'object') floatPaths(v, path, out, depth + 1);
    }
    return out;
  }

  /**
   * @param {{fields?: {field: string, label: string}[], skuUpc?: string, shortTitle?: string}} input 插件写过的字段和当前 SKU 数据
   * @returns {Promise<{ok: boolean, problems: string[], floats: string[], brandTitle?: string, title?: string, formSkuName?: string, skuNames?: string[], standardMismatch?: boolean, shortTitleMismatch?: boolean, error?: string}>}
   *   brandTitle：标题前面的品牌名；problems：插件写过、但提交数据里变成带小数数字的字段；floats：提交数据里所有带小数的数字（只提醒）
   */
  async function vcPayloadCheck({ fields = [], skuUpc = '', shortTitle = '' } = {}) {
    // setValue 之后表单数据要到下一轮才同步进 convertData（实测立刻调用读到的全是 null）
    await sleep(PAYLOAD_SYNC_MS);
    const tr = vcSkuRows()[0];
    const formSkuName = tr && cellOf(tr, 'Title', 'textarea')?.value;
    const setup = publishProductSetup();
    if (!setup || typeof setup.convertData !== 'function') return { ok: true, problems: [], floats: [], formSkuName, error: '页面没有 convertData，跳过检查' };
    let data;
    try {
      data = setup.convertData();
    } catch (e) {
      return { ok: true, problems: [], floats: [], formSkuName, error: `生成提交数据失败：${String((e && e.message) || e)}` };
    }
    // 实测会被拒收的是带小数的数字（毛重 4.33）；整数（下拉的选项值）不算问题
    const problems = fields
      .map(({ field, label }) => [label, getPath(data, field)])
      .filter(([, v]) => typeof v === 'number' && !Number.isInteger(v))
      .map(([label, v]) => `${label}=${v}（数字）`);
    const rows = Array.isArray(data?.skus) ? data.skus : [];
    return {
      ok: problems.length === 0,
      problems,
      floats: floatPaths(data),
      brandTitle: data?.productTitle?.titleBrandName ?? titleBrandName(),
      title: data?.productTitle?.title,
      formSkuName,
      skuNames: rows.map((sku) => sku?.skuName ?? ''),
      standardMismatch: rows.some((sku) => standardProductMismatch(sku, skuUpc)),
      shortTitleMismatch: Boolean(shortTitle && rows.some((sku) => skuShortTitles(sku).some((value) => value !== shortTitle))),
    };
  }

  /** 标题前面的品牌名，用于核对预览和匹配商品审核列表。 */
  function titleBrandName() {
    try {
      const value = B.getFApi().getValue('productTitle');
      return (value && typeof value.titleBrandName === 'string' && value.titleBrandName.trim()) || '';
    } catch {
      return '';
    }
  }

  // ---------- 采购员 / 销售员 ERP ----------
  const ERP_FIELDS = [
    ['buyerInfo', /采购员ERP/, '采购员', 'buyer'],
    ['salerInfo', /销售员ERP/, '销售员', 'saler'],
  ];

  /** 在自动完成输入框里输入 ERP，选中完全一致的候选，页面随之查出姓名 */
  async function pickErp(api, field, placeholderRe, code) {
    const input = qsa('input').find((i) => placeholderRe.test(i.placeholder || ''));
    if (!input) return `找不到输入框`;
    input.scrollIntoView({ block: 'center' });
    input.focus();
    click(input);
    setNativeValue(input, code);
    const li = await waitFor(
      () => qsa('.jd-autocomplete-suggestion__list li').find((x) => visible(x) && norm(textOf(x)) === norm(code)),
      { timeout: 6000 },
    );
    if (!li) {
      input.blur();
      return `没有找到 ERP“${code}”`;
    }
    li.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    click(li);
    const ok = await waitFor(() => (api.getValue(field) || {}).erpCode === code && (api.getValue(field) || {}).erpName, { timeout: 5000 });
    input.blur();
    return ok ? '' : '选中后没有带出姓名';
  }

  /**
   * 采购员 / 销售员 ERP（用户的 5 个手动字段之二）。codes 为字符串时两个字段填同一个（旧调用方式）；
   * 对象里没给的字段不动，沿用页面默认值
   * @param {string | {buyer?: string, saler?: string}} codes
   * @returns {Promise<{ok: boolean, people: string[], errors: string[]}>} people：页面上最终的“姓名(ERP)”
   */
  async function vcSetErp(codes) {
    const api = B.getFApi();
    if (!api) return { ok: false, people: [], errors: ['表单未就绪'] };
    const want = typeof codes === 'string' ? { buyer: codes, saler: codes } : codes || {};
    const errors = [];
    for (const [field, re, label, key] of ERP_FIELDS) {
      const code = String(want[key] || '').trim();
      if (!code) continue;
      const current = api.getValue(field) || {};
      if (current.erpCode === code && current.erpName) continue;
      const err = await pickErp(api, field, re, code);
      if (err) errors.push(`${label}：${err}`);
    }
    const people = ERP_FIELDS.map(([field, , label]) => {
      const v = api.getValue(field) || {};
      return `${label} ${v.erpName || '—'}(${v.erpCode || '—'})`;
    });
    return { ok: errors.length === 0, people, errors };
  }

  // ---------- 图片信息识别的状态 ----------
  // 放好图片还不够，要点“开始识别”且识别成功；页面只在点“发布商品”时才查这一项（没识别报“请先进行图片识别”）。
  // 识别组件 AIPublishNew 的 recognizeDisabled 就是页面的“已识别”标记（成功后按钮置灰，换图会重置）；
  // intelligentPublish（从智能发品进来的页面）不需要识别；识别进行中 PublishProduct.isAIReload 为 true
  const AI_REC_FIELD = 'aiRecImages';
  const NOT_RECOGNIZED_MSG = '请先进行图片识别';

  /** @returns {{recognized: boolean, reloading: boolean, images: number} | null} null：页面没有这个组件 */
  function aiRecState(api) {
    const inst = api && api.fields().includes(AI_REC_FIELD) ? api.el(AI_REC_FIELD) : null;
    const box = inst && inst.$el && inst.$el.querySelector('.ai-publish');
    const comp = box && box.__vueParentComponent;
    if (!comp || !comp.props || !('recognizeDisabled' in comp.props)) return null;
    let page = comp.parent;
    while (page && (page.type.name || page.type.__name) !== 'PublishProduct') page = page.parent;
    return {
      recognized: !!(comp.props.recognizeDisabled || comp.props.intelligentPublish),
      reloading: !!(page && page.setupState && page.setupState.isAIReload),
      images: qsa('.sortable-list img', inst.$el).filter(visible).length,
    };
  }

  // ---------- 本地校验 ----------
  // 校验结果里的键不一定是字段名（图片信息识别报在 recProduct 上）
  const QUALIFICATION_FIELD = 'quaInfoList';
  const QUALIFICATION_TITLE = '商品资质';
  const ERROR_TITLES = { recProduct: '图片信息识别', [QUALIFICATION_FIELD]: QUALIFICATION_TITLE };

  function formErrors(api, e) {
    const entries = e && typeof e === 'object' ? Object.entries(e) : [['表单', e]];
    return entries.map(([key, list]) => {
      const rule = api.getRule(key);
      const title = ERROR_TITLES[key] || (rule && typeof rule.title === 'string' ? rule.title : key);
      const msgs = Array.isArray(list) ? list.map((x) => (x && x.message) || String(x)) : [String((list && list.message) || list)];
      return `${title}：${[...new Set(msgs)].join('/')}`;
    });
  }

  // “商品资质”有独立的组件校验。婴童洗发沐浴类目的 SKU 备案编号已填写时，
  // 普通表单校验仍可能漏掉这一层的资质文件和到期日期。
  async function qualificationError(api) {
    if (!api.fields().includes(QUALIFICATION_FIELD) || api.getRule(QUALIFICATION_FIELD)?.type !== 'ShopQualification') return '';
    const component = api.el(QUALIFICATION_FIELD);
    const validator = component?.$?.exposed ?? component;
    if (typeof validator?.validateHandle !== 'function') return '';
    try {
      await validator.validateHandle();
      return '';
    } catch (error) {
      return String(error?.message || error || `请核对${QUALIFICATION_TITLE}`);
    }
  }

  function openQualificationDrawer() {
    if (qsa(`[ui-test-id="${QUALIFICATION_FIELD}-dialog-sure-btn"]`).some(visible)) return;
    const input = qsa(`input[ui-test-id="${QUALIFICATION_FIELD}-input"]`).find((el) => visible(el) && !el.disabled);
    if (!input) return;
    input.scrollIntoView({ block: 'center' });
    input.click();
  }

  /** 只跑页面的本地校验。图片识别和商品资质要用各自的组件检查。 */
  async function vcValidate({ openQualification = false } = {}) {
    const api = B.getFApi();
    let errors = [];
    try {
      await api.validate();
    } catch (e) {
      errors = formErrors(api, e);
    }
    // SKU 商品名称由表格单元格独立校验，不一定包含在 fApi.validate() 的错误里。
    const titleErrors = B.collectErrors?.().filter((e) => /^(?:SKU 商品名称|商品标题)：标题总长度不能超过/.test(e)) ?? [];
    errors = [...new Set([...errors, ...titleErrors])];
    const rec = aiRecState(api);
    const recTitle = ERROR_TITLES.recProduct;
    if (rec && rec.images && !rec.recognized && !errors.some((x) => x.startsWith(`${recTitle}：`))) {
      errors = [...errors, `${recTitle}：${NOT_RECOGNIZED_MSG}`];
    }
    const qualification = await qualificationError(api);
    if (qualification) {
      const prefix = `${QUALIFICATION_TITLE}：`;
      const otherErrors = errors.filter((x) => !x.startsWith(prefix));
      if (openQualification && !otherErrors.length) openQualificationDrawer();
      return { ok: false, errors: [...otherErrors, `${prefix}${qualification}`], qualification };
    }
    return { ok: errors.length === 0, errors };
  }

  // ---------- SKU 表 ----------
  const UPC_PLACEHOLDER_RE = /商品条形码/;

  /** SKU 表的行：VC 表格每行都有一个条形码输入框 */
  function vcSkuRows() {
    return qsa('tr').filter((tr) => visible(tr) && qsa('input', tr).some((i) => UPC_PLACEHOLDER_RE.test(i.placeholder || '')));
  }

  /** 表格组件里的行数据（skuName 等）；新发布页的表单 skus 要到保存时才生成，只能从组件读 */
  function vcSkuTableData() {
    const row = vcSkuRows()[0];
    const input = row && row.querySelector('input, textarea');
    let c = input && input.__vueParentComponent;
    for (let i = 0; c && i < 16; i += 1, c = c.parent) {
      if (c.props && Array.isArray(c.props.tableData)) return c.props.tableData;
    }
    return null;
  }

  const cellOf = (tr, componentName, tag = 'input, textarea') =>
    qsa(tag, tr).find((el) => componentChain(el, 3).includes(componentName)) || null;

  function standardProductCodes(row) {
    const linked = row?.upcSpuVO?.upcInfoList
      ?? row?.standProductData?.upcSpuVO?.upcInfoList
      ?? row?.standProductData?.nonComponentRequiredMap?.upcSpuVO?.upcInfoList;
    return (Array.isArray(linked) ? linked : []).map((value) => String(value?.upcCode || '').trim()).filter(Boolean);
  }

  function hasStandardProductLink(row) {
    if (!row || typeof row !== 'object') return false;
    return Boolean(
      String(row.skuSpuKeyAttrVal || '').trim()
      || Number(row.currencySpuId) > 0
      || row.standProductData
      || standardProductCodes(row).length > 0,
    );
  }

  function standardProductMismatch(row, upc) {
    if (!upc || !hasStandardProductLink(row)) return false;
    const codes = standardProductCodes(row);
    return codes.length > 0 && !codes.includes(upc);
  }

  function isSkuStandardRequired(api) {
    const tables = api?.getRule?.('skus')?.props?.skuTables;
    const cols = Array.isArray(tables) ? tables.flatMap((t) => t?.children ?? []) : [];
    const col = cols.find((c) => c?.field === 'skuSpuKeyAttrVal');
    return Boolean(col?.props?.rule?.required || col?.extra?.forceSkuSpu);
  }

  function skuShortTitles(row) {
    return [
      row?.shortTitle, row?.skuFeatures?.shortTitle, row?.['skuFeatures.shortTitle'], row?.skuTag?.shortTitle,
      Array.isArray(row?.features) ? row.features.find((feature) => feature?.key === 'shortTitle')?.value : '',
    ].filter((value) => typeof value === 'string' && value);
  }

  function syncShortTitle(row, shortTitle) {
    if (!row || (row['features.shortTitle'] ?? row.skuFeatures?.shortTitle) !== shortTitle) return;
    // 短标题输入更新 features.shortTitle，识图曾写入的旧字段也会随商品一起提交。
    if (Object.hasOwn(row, 'shortTitle')) row.shortTitle = shortTitle;
    if (Object.hasOwn(row, 'skuFeatures.shortTitle')) row['skuFeatures.shortTitle'] = shortTitle;
    if (row.skuFeatures && Object.hasOwn(row.skuFeatures, 'shortTitle')) row.skuFeatures.shortTitle = shortTitle;
    if (row.skuTag && Object.hasOwn(row.skuTag, 'shortTitle')) row.skuTag.shortTitle = shortTitle;
  }

  // 京麦识图回填 SKU 后会延迟 ~800ms 触发 trigger-ai-prefill → STANDARD_PREFILL，
  // 写入 currencySpuId/standProductData/upcSpuVO/upcInfo。这里等异步预填落定后再彻底解除关联。
  const AI_PREFILL_SETTLE_MS = 2500;

  function clearSpuStandard(api) {
    if (!api || !api.fields?.().includes('features.spugjsx')) return '';
    const rule = api.getRule?.('features.spugjsx');
    const required = Boolean(rule?.props?.rule?.required || rule?.validate?.some((v) => v?.required));
    if (required) return '';
    const prev = String(api.getValue('features.spugjsx') || '').trim();
    if (!prev) return '';
    const clearBtn = api.el?.('features.spugjsx')?.$el?.querySelector('.clear-icon, .jd-input__clear');
    if (clearBtn) click(clearBtn);
    api.setValue('features.spugjsx', '');
    return prev;
  }

  /** 解除图片信息识别自动关联的标准商品，只按采集数据填写发布页（必填类目不强行清空）。 */
  async function vcClearSkuStandard({ rowIndex = 0, wait = true } = {}) {
    const api = B.getFApi?.();
    const clearedSpu = clearSpuStandard(api);
    if (isSkuStandardRequired(api)) return { ok: true, cleared: clearedSpu, required: true };

    const current = () => vcSkuTableData()?.[rowIndex];
    const rowEl = () => vcSkuRows()[rowIndex];
    const domLabel = () => textOf(rowEl()?.querySelector('.shop-standard-product-attributes .adv-select-shadow-value'));
    const hasLink = () => hasStandardProductLink(current()) || Boolean(domLabel());

    // 刚完成识图且已经看到 skuSpuKeyAttrVal 时，等京麦延迟的 STANDARD_PREFILL 落定，避免清完又被回填
    const recognizedAt = Number(B.vcUtil?.recognizedAt) || 0;
    if (wait && recognizedAt > 0 && String(current()?.skuSpuKeyAttrVal || '').trim() && !Number(current()?.currencySpuId) && !current()?.standProductData) {
      const remain = AI_PREFILL_SETTLE_MS - (Date.now() - recognizedAt);
      if (remain > 0) {
        await waitFor(() => Number(current()?.currencySpuId) > 0 || Boolean(current()?.standProductData), { timeout: remain, interval: 100 });
      }
    }

    if (!hasLink()) return { ok: true, cleared: clearedSpu };
    const original = String(current()?.skuSpuKeyAttrVal || domLabel() || '').trim();
    const snap = current();
    const stdUpcs = new Set(standardProductCodes(snap));
    const prefilledSkuProps = snap?.standProductData?.skuProps && typeof snap.standProductData.skuProps === 'object'
      ? { ...snap.standProductData.skuProps }
      : null;
    const prefilledLockArr = new Set((snap?.standProductData?.lockArr ?? []).map(String));

    const tr = rowEl();
    const clearBtn = tr?.querySelector('.shop-standard-product-attributes .clear-icon, .shop-standard-product-attributes .jd-input__clear');
    if (clearBtn) {
      click(clearBtn);
      await waitFor(() => !String(current()?.skuSpuKeyAttrVal || '').trim(), { timeout: 1500, interval: 100 });
    }

    const row = current();
    if (row) {
      if (row.skuSpuKeyAttrVal) row.skuSpuKeyAttrVal = '';
      delete row.currencySpuId;
      delete row.isNewSpu;
      if (Array.isArray(row.lockArr)) {
        row.lockArr = prefilledLockArr.size ? row.lockArr.filter((id) => !prefilledLockArr.has(String(id))) : [];
      }
      if (Array.isArray(row.fieldLockArr)) row.fieldLockArr = [];
      if (prefilledSkuProps && row.skuProps && typeof row.skuProps === 'object') {
        for (const [k, v] of Object.entries(prefilledSkuProps)) {
          if (JSON.stringify(row.skuProps[k]) === JSON.stringify(v)) delete row.skuProps[k];
        }
        row.skuPropsNum = Object.values(row.skuProps).filter((v) => v != null && v !== '' && (!Array.isArray(v) || v.length > 0)).length;
      }
      // 标品预填会把错误标品的条形码写进 upcInfo：清掉这些非本 SKU 的条形码，后续由 vcSetSkuRow 写采集条形码
      if (stdUpcs.size > 0) {
        const curUpcs = Array.isArray(row.upcInfo?.upcCodeInfoList) ? row.upcInfo.upcCodeInfoList : [];
        const kept = curUpcs.filter((item) => !stdUpcs.has(String(item?.upcCode || '').trim()));
        if (kept.length !== curUpcs.length) {
          const upcBox = tr && qsa('input', tr).find((i) => UPC_PLACEHOLDER_RE.test(i.placeholder || ''));
          const nextVal = kept.map((item) => item.upcCode).filter(Boolean).join(';');
          if (upcBox && stdUpcs.has(String(upcBox.value || '').trim())) commitInput(upcBox, nextVal);
          if (row.upcInfo && typeof row.upcInfo === 'object') row.upcInfo.upcCodeInfoList = kept;
        }
      }
      delete row.upcSpuVO;
      delete row.standProductData;
    }
    await sleep(150);
    return { ok: true, cleared: original || clearedSpu };
  }

  /**
   * 第 rowIndex 行的商品名称、短标题和商品条形码
   * @returns {Promise<{ok: boolean, errors: string[], upcNotice: string}>} upcNotice：页面对条形码的提示（如重码，可正常发品）
   */
  async function vcSetSkuRow({ rowIndex = 0, name, upc, shortTitle }) {
    const tr = vcSkuRows()[rowIndex];
    if (!tr) return { ok: false, errors: [`找不到 SKU 表第 ${rowIndex + 1} 行`], upcNotice: '' };
    tr.scrollIntoView({ block: 'center' });
    const errors = [];
    const nameBox = cellOf(tr, 'Title', 'textarea');
    if (name && nameBox) {
      const trimmedName = name.trim();
      const row = trimmedName && trimmedName !== name ? vcSkuTableData()?.[rowIndex] : null;
      // 京麦会在 input 后延迟去掉首尾空格。通过行数据保留手填名称中品牌后的分隔空格。
      if (row) row.skuName = name;
      else commitInput(nameBox, name);
      await sleep(300);
      const writtenRow = vcSkuTableData()?.[rowIndex];
      if (nameBox.value !== name || (writtenRow && writtenRow.skuName !== name)) errors.push('商品名称没有写进去');
    } else if (name) errors.push('找不到商品名称输入框');
    const shortBox = shortTitle && cellOf(tr, 'VcShortTitle');
    if (shortBox) {
      commitInput(shortBox, shortTitle);
      await sleep(200);
      if (shortBox.value !== shortTitle) errors.push('商品短标题没有写进去');
      else syncShortTitle(vcSkuTableData()?.[rowIndex], shortTitle);
    }
    let upcNotice = '';
    const upcBox = qsa('input', tr).find((i) => UPC_PLACEHOLDER_RE.test(i.placeholder || ''));
    if (upc && upcBox) {
      commitInput(upcBox, upc);
      // 页面会查重码：有重复只提示“可正常发品但入仓需贴码”，不拦
      await sleep(2500);
      const cell = upcBox.closest('td') || upcBox.parentElement;
      upcNotice = (textOf(cell).match(/检测到[^【]*/) || [''])[0].trim();
      if (upcBox.value !== upc) errors.push('商品条形码没有写进去');
    }
    return { ok: errors.length === 0, errors, upcNotice };
  }

  /** 第 rowIndex 行规格、SKU属性单元格当前显示的内容（“已设置8项”），保存前核对用 */
  function vcSkuRowState(rowIndex = 0) {
    const tr = vcSkuRows()[rowIndex];
    if (!tr) return { ok: false };
    const spec = cellOf(tr, 'SaleDrawer');
    const attrs = cellOf(tr, 'ShopSkuAttributeCommon');
    const data = vcSkuTableData();
    const row = data && data[rowIndex];
    return {
      ok: true,
      rows: vcSkuRows().length,
      skuName: row?.skuName || cellOf(tr, 'Title', 'textarea')?.value || '',
      spec: spec ? spec.value : '',
      attrs: attrs ? attrs.value : '',
      hasStandardLink: !isSkuStandardRequired(B.getFApi?.()) && hasStandardProductLink(row),
    };
  }

  // ---------- 品牌授权校验（产品线） ----------
  // 直接带 bId 打开 vcProductPublish 时，若账号下有该类目（绑在别的品牌下），页面不会报打不开，
  // 而是按 bId 预填品牌框；点开品牌下拉框时页面才调 queryBrandList 拉取该类目真正授权的品牌列表。
  // 提前核对一次，未授权时在上传图片/填表前立刻拦截或切换同类目，避免提交时才报 bCode 4010156。
  const BRAND_LIST_API_RE = /[?&]api=dsm\.wareshopv2\.ware\.WareBrandService\.queryBrandList(?:&|$)/;
  const BRAND_OPTION_RE = /^(.*?)\[(\d+)\]/;
  const BRAND_DOM_FALLBACK_MS = 1500;
  const DEFAULT_BRAND_PAGE_SIZE = 50;

  function parseBrandListBody(text) {
    let body = null;
    try {
      body = JSON.parse(String(text || ''));
    } catch {
      return null;
    }
    if (!body || typeof body !== 'object' || String(body.code) !== '200') return null;
    const d = body.data;
    const list = Array.isArray(d && d.data) ? d.data : Array.isArray(d) ? d : null;
    if (!list) return null;
    const brands = list
      .filter((x) => x && x.brandId != null)
      .map((x) => ({ id: String(x.brandId).trim(), name: String(x.brandName || '').trim() }));
    const total = Number(d && d.totalCount);
    const pageSize = Number(d && d.pageSize);
    const complete = Number.isFinite(total) && total >= 0
      ? total <= list.length
      : Number.isFinite(pageSize) && pageSize > 0
        ? list.length < pageSize
        : list.length < DEFAULT_BRAND_PAGE_SIZE;
    return { brands, totalCount: Number.isFinite(total) ? total : null, complete };
  }

  function installBrandListCapture() {
    const responses = [];
    const restores = [];
    const record = (text, url) => {
      if (!BRAND_LIST_API_RE.test(String(url || ''))) return;
      const parsed = parseBrandListBody(text);
      if (parsed) responses.push(parsed);
    };
    if (typeof XMLHttpRequest !== 'undefined') {
      const origSend = XMLHttpRequest.prototype.send;
      restores.push(() => (XMLHttpRequest.prototype.send = origSend));
      XMLHttpRequest.prototype.send = function send(body) {
        this.addEventListener('load', () => {
          try {
            record(this.responseText, this.responseURL);
          } catch {
            /* 非文本响应忽略 */
          }
        });
        return origSend.call(this, body);
      };
    }
    if (typeof window.fetch === 'function') {
      const origFetch = window.fetch;
      restores.push(() => (window.fetch = origFetch));
      window.fetch = function fetchWithBrandCapture(...args) {
        return origFetch.apply(window, args).then((res) => {
          if (/json|text/.test(res.headers.get('content-type') || '')) res.clone().text().then((t) => record(t, res.url), () => undefined);
          return res;
        });
      };
    }
    return { responses, restore: () => [...restores].reverse().forEach((fn) => fn()) };
  }

  function brandDropdownItems(input) {
    const id = input.getAttribute && input.getAttribute('aria-controls');
    const listEl = id && typeof document.getElementById === 'function' ? document.getElementById(id) : null;
    const items = listEl ? qsa('li.jd-select-dropdown__item', listEl).filter(visible) : qsa('li.jd-select-dropdown__item').filter(visible);
    return items.filter((li) => BRAND_OPTION_RE.test(textOf(li)));
  }

  function parseBrandOption(li) {
    const m = textOf(li).match(BRAND_OPTION_RE);
    return m ? { id: m[2], name: m[1].trim() } : null;
  }

  function closeBrandDropdown(input) {
    try {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } catch {
      /* 某些模拟环境没有 KeyboardEvent */
    }
    if (input.getAttribute && input.getAttribute('aria-expanded') === 'true') click(input);
    if (typeof input.blur === 'function') input.blur();
  }

  /**
   * 核对当前发布页类目是否授权了指定品牌的产品线
   * @param {{brandId: number|string, timeoutMs?: number}} input
   * @returns {Promise<{ok: boolean, authorized: boolean|null, brands: {id: string, name: string}[], complete: boolean, reason?: string}>}
   *   authorized: true 已授权；false 明确未授权（已读完该类目全部授权品牌）；null 无法判断（如超过分页上限或下拉未响应，不误拦）
   */
  async function vcCheckBrandAuth({ brandId, timeoutMs = 5000 } = {}) {
    const want = String(brandId ?? '').trim();
    if (!want) return { ok: true, authorized: null, brands: [], complete: false, reason: '缺少品牌ID' };
    const api = B.getFApi();
    const inst = api && api.fields().includes('brandId') ? api.el('brandId') : null;
    const root = inst && inst.$el;
    const input = root && root.querySelector('input[role="combobox"], input.jd-input__inner');
    if (!input || input.disabled) return { ok: true, authorized: null, brands: [], complete: false, reason: '品牌下拉框不可交互' };

    const capture = installBrandListCapture();
    let result = null;
    try {
      if (typeof input.scrollIntoView === 'function') input.scrollIntoView({ block: 'center' });
      const openedAt = Date.now();
      click(input);
      // 优先等 queryBrandList 接口返回，避免读到页面初始化按 bId 预填的旧 DOM 选项；
      // 若页面缓存了品牌列表未发请求，等 BRAND_DOM_FALLBACK_MS 后再读可见下拉项
      const hit = await waitFor(
        () => {
          if (capture.responses.length) return { source: 'api', ...capture.responses.at(-1) };
          if (Date.now() - openedAt >= BRAND_DOM_FALLBACK_MS) {
            const domBrands = brandDropdownItems(input).map(parseBrandOption).filter(Boolean);
            if (domBrands.length) return { source: 'dom', brands: domBrands, complete: domBrands.length < DEFAULT_BRAND_PAGE_SIZE };
          }
          return null;
        },
        { timeout: timeoutMs, interval: 100 },
      );
      if (!hit) {
        closeBrandDropdown(input);
        return { ok: true, authorized: null, brands: [], complete: false, reason: '未读到授权品牌列表' };
      }
      const found = hit.brands.some((b) => b.id === want);
      const authorized = found ? true : hit.complete ? false : null;
      if (authorized === true) {
        const matchLi = await waitFor(
          () => brandDropdownItems(input).find((li) => (parseBrandOption(li) || {}).id === want),
          { timeout: 400, interval: 80 },
        );
        if (matchLi) click(matchLi);
        else closeBrandDropdown(input);
      } else {
        closeBrandDropdown(input);
      }
      await sleep(150);
      result = {
        ok: true,
        authorized,
        brands: hit.brands,
        complete: !!hit.complete,
        ...(authorized === null ? { reason: '授权品牌超过单页上限，跳过预检' } : {}),
      };
    } finally {
      capture.restore();
    }
    return result;
  }

  Object.assign(B, {
    __vc: true,
    vcUtil: { optionsOf, vcSkuRows, cellOf, aiRecState },
    vcStatus,
    vcCheckBrandAuth,
    vcSetFields,
    vcPayloadCheck,
    vcSetErp,
    vcValidate,
    vcClearSkuStandard,
    vcSetSkuRow,
    vcSkuRowState,
  });
})();
