// 注入到京麦后台的 VC 发布页 / 类目选择页（wares-jdm.jd.com，MAIN world）：公共工具、类目搜索、商品属性。
// 发布页是 Vue3 + form-create：通过组件树拿到 fApi 直接读写表单值，fApi 写不了的部分走 DOM 模拟。
(() => {
  const NS = (window.__JDMOVE__ = window.__JDMOVE__ || {});
  if (NS.backend && NS.backend.__core) return;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const visible = (el) => !!(el && el.isConnected && (el.offsetParent || el.getClientRects().length));
  const textOf = (el) => (el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '');
  const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[\s:：,，()（）\[\]【】*＊/、\-_.]/g, '');

  function check(fn) {
    try {
      return fn() || null;
    } catch {
      return null; // 页面尚未就绪，继续轮询
    }
  }

  // 超时后再检查一次：标签页在后台（窗口被遮挡、最小化）时 Chrome 把定时器限流到至少 1 秒，
  // 一次 sleep 就可能越过时限；不补这一次，点击后页面已经渲染好的结果会被当成“没出现”
  async function waitFor(fn, { timeout = 15000, interval = 200 } = {}) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = check(fn);
      if (v) return v;
      await sleep(interval);
    }
    return check(fn);
  }

  function walkComponents(visit) {
    const host = document.querySelector('#app');
    const app = host && host.__vue_app__;
    if (!app) return;
    const seen = new Set();
    const stack = [app._container._vnode];
    while (stack.length) {
      const v = stack.pop();
      if (!v) continue;
      const c = v.component;
      if (c && !seen.has(c)) {
        seen.add(c);
        if (visit(c) === true) return;
        stack.push(c.subTree);
      }
      if (Array.isArray(v.children)) for (const ch of v.children) if (ch && typeof ch === 'object') stack.push(ch);
      if (v.dynamicChildren) stack.push(...v.dynamicChildren);
      if (v.suspense) stack.push(v.suspense.activeBranch);
    }
  }

  function getFApi() {
    if (NS.__fApi && NS.__fApiHost === location.href) return NS.__fApi;
    let api = null;
    walkComponents((c) => {
      if ((c.type.name || c.type.__name) === 'PublishProduct' && c.setupState && c.setupState.fApi) {
        api = c.setupState.fApi;
        return true;
      }
      return false;
    });
    if (api) {
      NS.__fApi = api;
      NS.__fApiHost = location.href;
    }
    return api;
  }

  function pinia() {
    const app = document.querySelector('#app') && document.querySelector('#app').__vue_app__;
    return app && app.config.globalProperties.$pinia;
  }

  function setNativeValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function click(el) {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    el.click();
  }

  function buttonByText(label, root = document) {
    return qsa('button', root).find((b) => visible(b) && textOf(b) === label) || null;
  }

  function visibleDialogs() {
    return qsa('.jd-dialog, .jd-message-box, .jd-drawer, [role="dialog"]').filter(visible);
  }

  function messages() {
    return qsa('.jd-message, .jd-notification, .jd-message-box__message').filter(visible).map(textOf).filter(Boolean);
  }

  // ---------- 类目搜索（类目选择页，编辑弹窗里“搜索店铺类目”用） ----------
  // 类目搜索下拉框：结果条目，以及下拉层里的“暂无数据”（不看整个页面，页面别处也可能有这四个字）
  const CATEGORY_POPUP_SEL = '.jd-dropdown-menu, .jd-popper, .jd-select-dropdown, [class*="dropdown"], [class*="popper"]';
  function categoryDropdown() {
    const items = qsa('li.jd-dropdown-menu__item').filter(visible).map(textOf).filter((t) => /\[\d+\]/.test(t));
    const empty = !items.length && qsa(CATEGORY_POPUP_SEL).some((el) => visible(el) && /暂无数据/.test(textOf(el)));
    return { items, key: items.length ? items.join('\n') : empty ? '<empty>' : '' };
  }

  const isCategoryInput = (el) => /类目名称/.test(el.placeholder || '');

  // 发布只走“普通发品”，不使用“智能发品”。类目页可能默认停在“智能发品”（没有类目搜索框），这里切到“普通发品”；
  // 页面可能较晚才渲染出标签，放在轮询里调用
  function findCategoryInput() {
    const input = qsa('input').find(isCategoryInput);
    if (input) return input;
    const tab = qsa('.jd-tabs__item').find((el) => visible(el) && /^普通发品/.test(textOf(el)));
    if (tab) click(tab);
    return null;
  }

  /**
   * 输入关键词后，下拉框在接口返回前仍显示上一次的内容：
   * 与上一次相同的内容、“暂无数据”都要在输入后至少 settleMs 且连续两次读取一致才认定
   */
  async function searchCategory(keyword, opts = {}) {
    const { timeout = 8000, settleMs = 1500, interval = 200 } = opts;
    const input = await waitFor(findCategoryInput);
    if (!input) return { ok: false, error: '找不到“普通发品”的类目搜索框', results: [] };
    const stale = categoryDropdown().key;
    setNativeValue(input, '');
    await sleep(Math.min(settleMs, 300));
    await waitFor(() => !categoryDropdown().key, { timeout: Math.min(settleMs, 1000), interval });
    input.focus();
    setNativeValue(input, keyword);
    const typedAt = Date.now();
    let prev = null;
    const view = await waitFor(
      () => {
        const v = categoryDropdown();
        const stable = v.key !== '' && v.key === prev;
        prev = v.key;
        if (!stable) return null;
        const settled = Date.now() - typedAt >= settleMs;
        const fresh = v.items.length > 0 && v.key !== stale;
        return fresh || settled ? v : null;
      },
      { timeout, interval },
    );
    return { ok: true, results: view ? view.items : [] };
  }

  // ---------- 表单结构 ----------
  // 多段数字（ShopAttrMultiInputUnit，纸张尺寸 长×宽）：值是 [{name, unit, value}]，见 src/shared/attr-numbers.js
  const isMultiNumber = (rule) => /multiInputUnit/i.test(String(rule.type || ''));

  function attrKind(rule) {
    const type = String(rule.type || '');
    if (isMultiNumber(rule)) return 'numbers';
    if (/checkbox|multi/i.test(type)) return 'multi';
    if (/select|radio/i.test(type) || (rule.props && (rule.props.options || []).length)) return 'select';
    return 'input';
  }

  /** 多段数字的各段：段名（长、宽）和可选单位（每段的 subOptions） */
  function numberSegments(rule) {
    if (!isMultiNumber(rule)) return undefined;
    return ((rule.props && rule.props.options) || [])
      .filter((o) => o && o.label != null)
      .map((o) => ({
        name: String(o.label),
        units: [...new Set((o.subOptions || []).map((u) => String(u.value ?? u.label ?? '')).filter(Boolean))],
      }));
  }

  const brandTitleRules = () => pinia()?.state?.value?.['publish-product']?.brandTitleRules;

  function titleRule(maxLength, distZhChar) {
    const rule = {};
    if (Number.isInteger(Number(maxLength)) && Number(maxLength) > 0) rule.maxLength = Number(maxLength);
    if (typeof distZhChar === 'boolean') rule.distZhChar = distZhChar;
    return rule;
  }

  function getTitleRules(api) {
    const title = api.getRule('productTitle');
    const sku = api.getRule('skus')?.props?.skuTables?.flatMap((table) => table.children ?? [])
      .find((column) => column.field === 'skuName');
    const brand = brandTitleRules();
    const titleMax = title?.validate?.find((v) => Number(v?.max) > 0)?.max;
    const mode = brand?.distZhChar ?? title?.props?.distZhChar;
    return {
      title: titleRule(brand?.productNameLength || titleMax, mode),
      skuName: titleRule(brand?.productNameLength || sku?.props?.rule?.maxText || sku?.props?.rule?.max, mode),
    };
  }

  function attributeFields(groups) {
    return groups.flatMap((g) => (g.children ?? []).map((c) => {
      const p = c.props ?? {};
      const rule = p.rule ?? {};
      return {
        field: String(c.field),
        title: c.title || '',
        type: c.type,
        kind: attrKind(c),
        required: Boolean(rule.required || p.required === true || c.extra?.required === true || c.validate?.some((v) => v?.required === true)),
        suffix: p.suffix || '',
        maxLength: rule.max || 0,
        options: Array.isArray(p.options) ? p.options.map((o) => ({ label: o.label, value: String(o.value) })) : [],
        segments: numberSegments(c),
      };
    }));
  }

  async function getFormSchema() {
    const api = getFApi();
    if (!api) return { ok: false, error: '发布页表单未就绪' };
    const fields = api.fields();
    // 品牌和类目规则异步返回，优先读取两个标题校验器最终采用的上限和计数模式。
    if (fields.includes('productTitle')) {
      await waitFor(() => {
        const rule = brandTitleRules();
        const name = api.getValue('productTitle')?.titleBrandName;
        return typeof name === 'string' && (!rule || (Number(rule.productNameLength) > 0 && typeof rule.distZhChar === 'boolean'));
      }, { timeout: 2500, interval: 100 });
    }
    const attrs = attributeFields(api.getRule('productProp')?.props?.template ?? []);
    const skuGroups = api.getRule('skus')?.props?.skuTables?.flatMap((table) => table.children ?? [])
      .find((column) => column.field === 'skuProps')?.children;
    const brandTitle = api.getValue('productTitle')?.titleBrandName;
    return {
      ok: true,
      attrs,
      ...(Array.isArray(skuGroups) && { skuAttrs: attributeFields(skuGroups) }),
      fields,
      titleRules: getTitleRules(api),
      brandTitle: typeof brandTitle === 'string' ? brandTitle.trim() : undefined,
    };
  }

  // ---------- 商品属性 ----------
  function setProps(values) {
    const api = getFApi();
    const current = api.getValue('productProp') || {};
    api.setValue('productProp', Object.assign({}, current, values));
    const after = api.getValue('productProp') || {};
    const failed = Object.keys(values).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(values[k]));
    return { ok: failed.length === 0, failed };
  }

  const regionName = (value) => norm(value).replace(/(?:特别行政区|维吾尔自治区|壮族自治区|回族自治区|自治区|省|市)$/, '');

  function addressLoader(field) {
    const input = document.querySelector(`.field-${CSS.escape(field)} .shop-address-area .jd-cascader input`);
    if (!input || input.disabled) return null;
    let component = input.__vueParentComponent;
    while (component && (component.type.name || component.type.__name) !== 'JdCascader') component = component.parent;
    return component?.props?.props?.lazyLoad;
  }

  function loadRegions(load, level, data) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve([]), 3000);
      const done = (list) => {
        clearTimeout(timer);
        resolve(Array.isArray(list) ? list : []);
      };
      Promise.resolve().then(() => load({ level, data }, done)).catch(() => done([]));
    });
  }

  async function findRegionPath(load, name) {
    const match = (list) => list.filter((entry) => entry?.leaf && entry.id != null && regionName(entry.name) === name);
    const roots = await loadRegions(load, 0, null);
    const direct = match(roots);
    if (direct.length) return direct.length === 1 ? [direct[0].id] : null;
    const paths = [];
    for (const root of roots) {
      if (root?.leaf || root?.id == null) continue;
      const options = match(await loadRegions(load, 1, root));
      paths.push(...options.map((region) => [root.id, region.id]));
    }
    return paths.length === 1 ? paths[0] : null;
  }

  /** 用发布页级联选择器自己的选项读取地区路径，只写匹配到的唯一末级地区。 */
  async function setAddressProps(addresses) {
    const api = getFApi();
    const filled = [];
    const failed = [];
    for (const { field, title, value } of addresses) {
      const wanted = regionName(value);
      const load = wanted && await waitFor(() => addressLoader(field), { timeout: 2500, interval: 100 });
      const path = typeof load === 'function' ? await findRegionPath(load, wanted) : null;
      if (!path) {
        failed.push(title);
        continue;
      }
      api.setValue('productProp', { ...api.getValue('productProp'), [field]: path });
      const expected = JSON.stringify(path);
      const accepted = await waitFor(() => JSON.stringify(api.getValue('productProp')?.[field]) === expected, { timeout: 1200, interval: 100 });
      if (accepted) filled.push(field);
      else failed.push(title);
    }
    return { filled, failed };
  }

  function collectErrors() {
    return qsa('.jd-form-item__error')
      .filter(visible)
      .map((err) => {
        const message = textOf(err);
        if (message.startsWith('标题总长度不能超过')) {
          const label = err.closest('td') ? 'SKU 商品名称' : '商品标题';
          return `${label}：${message}`;
        }
        const fi = err.closest('.jd-form-item');
        const lab = fi && fi.querySelector('.jd-form-item__label');
        return `${textOf(lab) || '字段'}：${message}`;
      });
  }

  NS.backend = Object.assign(NS.backend || {}, {
    __core: true,
    util: { sleep, qsa, visible, textOf, norm, waitFor, setNativeValue, click, buttonByText, visibleDialogs, messages, walkComponents },
    getFApi,
    pinia,
    searchCategory,
    getTitleRules,
    getFormSchema,
    setProps,
    setAddressProps,
    collectErrors,
  });
})();
