// VC 发布页 SKU 表的两个抽屉：规格（按类目拆成结构化字段）、SKU属性。依赖 backend-vc.js 先注入。
// 两个抽屉的字段都是 .shop-dynamic-component（标题 .shop-dynamic-component-title，带 is-required-star 为必填），
// 控件按 class 区分：
//   .sale-number-units        数字 + 单位下拉（层数 3 层）
//   .sale-base-group          只读框，点开是弹层，里面再放几组数字 + 单位（规格：单包抽数 × 包数）
//   .sale-custom-notes        文本（产品描述）
//   .sale-structured-template 可输入可选择，选项是一排按钮（包装形式）
//   .jd-select-v2             新版下拉，选项 li.jd-select-dropdown__option-item
//   .jd-select                旧版下拉，选项 li.jd-select-dropdown__item
//   只读输入框                点开是数字弹层（纸张尺寸：长、宽），弹层里有“确定”
//   普通输入框                后面可能带单位（包数 [包]），只填数字
(() => {
  const NS = window.__JDMOVE__;
  if (!NS || !NS.backend || !NS.backend.__vc || NS.backend.__vcDrawer) return;
  const B = NS.backend;
  const { sleep, qsa, visible, textOf, norm, waitFor, setNativeValue, click, buttonByText } = B.util;
  const { commitInput } = B.mediaUtil;
  const { vcSkuRows, cellOf } = B.vcUtil;

  const NUMBER_RE = /\d+(?:\.\d+)?/;
  const firstNumber = (v) => (String(v ?? '').match(NUMBER_RE) || [''])[0];
  const allNumbers = (v) => String(v ?? '').match(/\d+(?:\.\d+)?/g) || [];
  const unitOfValue = (v) => String(v ?? '').replace(/[\d.\s]+/g, '').trim();
  const COUNT_UNIT_FALLBACKS = { 片: ['张', '条'], 抽: ['片', '张'], 包: ['提', '袋'] };
  const specUnitValue = (units, unit) => {
    if (!units || !unit) return null;
    if (units[unit] != null) return units[unit];
    const alt = (COUNT_UNIT_FALLBACKS[unit] || []).find((u) => units[u] != null);
    return alt != null ? units[alt] : null;
  };
  const editable = (root) => qsa('input.jd-input__inner, textarea', root).find((i) => !i.readOnly && !i.disabled) || null;

  function plannedValue(label, values) {
    const want = norm(label);
    const keys = Object.keys(values || {});
    const exact = keys.find((k) => norm(k) === want);
    if (exact) return values[exact];
    const near = keys.find((k) => norm(k).length >= 2 && (want.includes(norm(k)) || norm(k).includes(want)));
    return near ? values[near] : null;
  }

  // 行内规格的字段没有标题，用输入框的提示文字当名称；“请设置”这类通用提示的是规格组合本身
  const GENERIC_PLACEHOLDER_RE = /^(请设置|请选择|请输入)?$/;
  const SPEC_LABEL = '规格';

  function untitledLabel(root) {
    const box = qsa('input, textarea', root)[0];
    const hint = box ? String(box.placeholder || '').trim() : '';
    return GENERIC_PLACEHOLDER_RE.test(hint) ? SPEC_LABEL : hint;
  }

  /** 抽屉 / 行内规格里的顶层动态字段容器 */
  function topComponents(container) {
    return qsa('.shop-dynamic-component', container).filter(
      (c) => !(c.parentElement && c.parentElement.closest('.shop-dynamic-component')),
    );
  }

  function tipsMeta(root) {
    const tips = root.querySelector('.shop-form-item-tips');
    if (!tips || typeof tips.getAttribute !== 'function') return { label: '', required: false };
    const raw = String(tips.getAttribute('requiredtips') || '').trim();
    const label = raw.replace(/^(?:请输入|请选择|请填写|请设置)/, '').trim();
    const required = tips.getAttribute('required') === 'true';
    return { label, required };
  }

  function parseComponentField(root) {
    const t = root.querySelector('.shop-dynamic-component-title');
    const tips = tipsMeta(root);
    if (t) {
      const title = textOf(t).replace(/[*＊]/g, '').replace(/重要$/, '').trim();
      return {
        root,
        label: title || tips.label,
        required: t.classList.contains('is-required-star') || tips.required,
      };
    }
    const structured = !!root.querySelector('.sale-base-group, .sale-number-units, .sale-structured-template, .sale-vc-unstructured');
    return { root, label: qsa('input', root).length ? (untitledLabel(root) || tips.label) : tips.label, required: structured || tips.required };
  }

  /** 抽屉 / 行内规格里的字段。行内规格没有必填星号：规格组合（数量 + 单位）当必填，文字说明选填 */
  function fieldsOf(container) {
    return topComponents(container).map(parseComponentField).filter((f) => f.label);
  }

  /** 抽屉宽度大于视口时，第一列（如 31404 的是否印花/包装形式、16806 的批准文号/总净含量区间、16809 的刷头分类）会被横向裁切并懒卸载 DOM；重置横向滚动确保可见 */
  function resetHorizontalScroll(container) {
    for (const el of [container, ...qsa('.jd-drawer__body, .jd-scrollbar__wrap', container)]) {
      if (el && typeof el.scrollLeft === 'number' && el.scrollLeft > 0) el.scrollLeft = 0;
    }
  }

  /** 抽屉固定宽（如 1082px 且右对齐）在窄视口下会向左溢出视口，导致第一列被 IntersectionObserver 卸载；临时限制为 100vw 并允许横向滚动，关闭后还原 */
  function fitDrawerToViewport(drawer) {
    const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 0;
    const rect = typeof drawer.getBoundingClientRect === 'function' ? drawer.getBoundingClientRect() : null;
    if (!vw || !rect || (rect.left >= 0 && rect.width <= vw)) return () => {};
    const body = drawer.querySelector('.jd-drawer__body');
    const saved = [
      [drawer, 'maxWidth', drawer.style?.maxWidth ?? ''],
      ...(body ? [[body, 'overflowX', body.style?.overflowX ?? '']] : []),
    ];
    if (drawer.style) drawer.style.maxWidth = '100vw';
    if (body && body.style) body.style.overflowX = 'auto';
    return () => {
      for (const [el, prop, prev] of saved) if (el.style) el.style[prop] = prev;
    };
  }

  /** 确保某个动态字段已被京麦挂载出标题与控件（被视口裁切时滚入视口并短暂等待渲染） */
  async function ensureFieldMounted(root) {
    const mounted = () => root.querySelector('.shop-dynamic-component-title, input, textarea, .jd-select-v2, .jd-select');
    const rect = typeof root.getBoundingClientRect === 'function' ? root.getBoundingClientRect() : null;
    const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : Infinity;
    const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : Infinity;
    const clipped = rect && (rect.left < 0 || rect.top < 0 || rect.right > vw || rect.bottom > vh);
    if (!mounted() || clipped) {
      if (typeof root.scrollIntoView === 'function') root.scrollIntoView({ block: 'center', inline: 'center' });
      if (!mounted()) await waitFor(mounted, { timeout: 1200, interval: 80 });
    }
  }

  const CLASSIC_OPTION = '.jd-select-dropdown__item';
  const V2_OPTION = 'li.jd-select-dropdown__option-item';
  const V2_POPUP = '.jd-select-v2__popper';
  const V2_SELECTION = '.jd-select-v2__placeholder.is-has-model-value, .jd-select-v2__tags .jd-select-v2__tags-text';
  const visibleOptions = (sel, root) => qsa(sel, root).filter(visible);
  const v2Selection = (box) => qsa(V2_SELECTION, box).map(textOf).filter(Boolean);
  const v2Count = (box) => v2Selection(box).length + Number(textOf(box.querySelector('.jd-select-v2__collapse-tag')).match(NUMBER_RE)?.[0] ?? 0);
  const exactText = (els, value) => {
    const want = norm(value);
    return want ? els.find((el) => norm(textOf(el)) === want) : null;
  };
  const pickText = (els, value) => {
    const want = norm(value);
    if (!want) return null;
    return exactText(els, value) || els.find((el) => {
      const text = norm(textOf(el));
      return text && (text.includes(want) || want.includes(text));
    }) || null;
  };

  function hoverClick(el) {
    el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    click(el);
  }

  /** 等上一个下拉收起，避免把它的选项当成这一个的 */
  const optionsClosed = (sel) => waitFor(() => !visibleOptions(sel).length, { timeout: 1500 });

  /**
   * 旧版下拉（单位）：点里面的输入框才会展开（点外层不展开，所以不用 openSelect）
   * @returns {Promise<string[]>} 展开后的选项文字；展不开时为空
   */
  async function openClassic(selectRoot) {
    const input = selectRoot.querySelector('input');
    if (!input) return [];
    await optionsClosed(CLASSIC_OPTION);
    hoverClick(input);
    const items = await waitFor(() => {
      const list = visibleOptions(CLASSIC_OPTION);
      return list.length ? list : null;
    }, { timeout: 3000 });
    return items ? items.map(textOf) : [];
  }

  /** 收起旧版下拉：再点一次输入框（点页面空白处可能把抽屉或弹层一起关掉） */
  async function closeClassic(selectRoot) {
    if (!visibleOptions(CLASSIC_OPTION).length) return;
    const input = selectRoot.querySelector('input');
    if (input) click(input);
    await optionsClosed(CLASSIC_OPTION);
  }

  /** 旧版下拉：选文字等于 wanted 中第一个有的选项；返回选中的文字 */
  async function pickClassic(selectRoot, wanted) {
    const input = selectRoot.querySelector('input');
    const current = input?.value || '';
    const already = wanted.find((w) => w === current);
    if (already) return already;
    const labels = await openClassic(selectRoot);
    const label = wanted.find((w) => labels.includes(w));
    const hit = label && visibleOptions(CLASSIC_OPTION).find((li) => textOf(li) === label);
    if (hit) click(hit);
    else await closeClassic(selectRoot);
    await optionsClosed(CLASSIC_OPTION);
    return hit && await waitFor(() => input?.value === label, { timeout: 800 }) ? label : null;
  }

  /** 旧版下拉的全部选项文字（展开再收起） */
  async function classicOptions(selectRoot) {
    const labels = await openClassic(selectRoot);
    await closeClassic(selectRoot);
    return labels;
  }

  /** 数字 + 单位：值“3层”直接拆；没有值时按单位下拉的选项去规格里找同单位的数量 */
  async function fillNumberUnit(box, value, ctx) {
    const input = editable(box);
    const select = box.querySelector('.jd-select');
    if (!input) return false;
    let num = firstNumber(value);
    let units = value ? [unitOfValue(value)].filter(Boolean) : [];
    if (!num && select) {
      const opts = await classicOptions(select);
      const unit = opts.find((u) => ctx.units[u] != null) || opts.find((u) => specUnitValue(ctx.units, u) != null);
      if (unit) {
        num = specUnitValue(ctx.units, unit);
        units = [unit];
      }
    }
    if (!num) return false;
    commitInput(input, num);
    await sleep(150);
    const unit = select && units.length ? await pickClassic(select, units) : 'none';
    return input.value === num && !!unit;
  }

  /** 弹层里的几组数字 + 单位（规格：单包抽数 × 包数）；全部填完弹层自动应用 */
  async function fillGroup(root, value, ctx) {
    const trigger = root.querySelector('.sale-base-group input');
    if (!trigger) return false;
    click(trigger);
    const pop = await waitFor(() => qsa('.jd-popper').find((p) => visible(p) && p.querySelector('.sale-number-units')), { timeout: 3000 });
    if (!pop) return false;
    for (const box of qsa('.sale-number-units', pop)) {
      const inner = editable(box);
      const own = plannedValue((inner && inner.placeholder) || '', ctx.values);
      await fillNumberUnit(box, own, ctx);
    }
    await sleep(300);
    click(root.querySelector('.shop-dynamic-component-title') || root);
    await sleep(300);
    return !!trigger.value;
  }

  async function fillText(root, value) {
    const input = editable(root);
    if (!input || !value) return false;
    commitInput(input, String(value));
    await sleep(100);
    return input.value === String(value);
  }

  /** 可输入可选择（包装形式、刷毛分类、材质、尺码、适用体重）：只选页面给的选项，多值时优先按首个词精确匹配，匹配不上不乱填 */
  async function fillTemplate(root, value) {
    const input = root.querySelector('.sale-structured-template input');
    if (!input || !value) return false;
    if (input.value && norm(input.value) === norm(value)) return true;
    const tokens = String(value).split(/[\s,，、/;；|]+/).filter(Boolean);
    const leaves = (p) => qsa('button, span, div', p).filter(
      (e) => !e.children.length && textOf(e) && !e.closest('.sale-structured-content_header'),
    );
    const matchBtn = (els) => exactText(els, value)
      || (tokens.length > 1 && tokens.map((t) => exactText(els, t)).find(Boolean))
      || pickText(els, value);
    // 已预填不同值时，京麦点击只开搜索弹层、看不到完整候选，先清空再打开完整列表
    if (input.value) {
      const clear = root.querySelector('.sale-structured-template .jd-input__clear');
      if (clear) click(clear);
      else setNativeValue(input, '');
      await sleep(100);
    }
    const before = new Set(qsa('.jd-popper').filter(visible));
    click(input);
    const pop = await waitFor(
      () => qsa('.jd-popper').find((p) => !before.has(p) && visible(p) && matchBtn(leaves(p))),
      { timeout: 2500 },
    );
    const hit = pop && matchBtn(leaves(pop));
    if (hit) {
      click(hit.closest('button') || hit);
      return Boolean(await waitFor(() => input.value, { timeout: 1200, interval: 100 }));
    }
    if (document.body) click(document.body);
    await sleep(200);
    return false;
  }

  /**
   * 新版下拉的搜索框不保存选中值。用当前控件的选中标签验收；选项可能挂在控件内，也可能挂在页面外层。
   */
  async function fillSelectV2(root, value, { exact = false } = {}) {
    if (!value) return false;
    const box = root.querySelector('.jd-select-v2');
    const wrapper = box.querySelector('.jd-select-v2__wrapper') || box;
    const combo = box.querySelector('input.jd-select-v2__combobox-input');
    const expanded = () => combo?.getAttribute('aria-expanded') === 'true';
    const press = (key) => combo?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    const selected = (label) => v2Selection(box).some((text) => norm(text) === norm(label));
    const close = async () => {
      if (!expanded()) return;
      press('Escape');
      if (await waitFor(() => !expanded(), { timeout: 600 })) return;
      click(wrapper);
      await waitFor(() => !expanded(), { timeout: 600 });
    };
    await close();
    if (selected(value)) return true;

    // 部分下拉的弹层挂在 body，只有这次打开后新出现的选项属于当前字段。
    const before = new Set(visibleOptions(V2_OPTION));
    const options = () => {
      if (combo?.getAttribute('aria-expanded') === 'false') return null;
      const popup = box.querySelector(V2_POPUP) || qsa(V2_POPUP).find((el) =>
        visible(el) && wrapper.getAttribute('aria-describedby')?.split(/\s+/).includes(el.id));
      const list = popup ? visibleOptions(V2_OPTION, popup) : visibleOptions(V2_OPTION).filter((el) => !before.has(el));
      return list.length ? list : null;
    };
    wrapper.scrollIntoView({ block: 'nearest', inline: 'center' });
    click(wrapper);
    let items = await waitFor(options, { timeout: 1600 });
    if (!items && combo && !expanded()) {
      combo.focus({ preventScroll: true });
      if (!expanded()) press('ArrowDown');
    }
    if (!items) items = await waitFor(options, { timeout: 1600 });

    async function findOption(want, allowPartial) {
      const initial = options() ?? [];
      const hit = exactText(initial, want);
      if (hit) return hit;
      // 虚拟列表只渲染前几项，先按原文搜索，再考虑与可见选项近似匹配。
      if (combo && wrapper.classList.contains('is-filterable')) {
        combo.focus({ preventScroll: true });
        setNativeValue(combo, want);
        const found = await waitFor(() => exactText(options() ?? [], want), { timeout: 1500, interval: 100 });
        if (found) return found;
        setNativeValue(combo, '');
        if (allowPartial && pickText(initial, want)) {
          return waitFor(() => pickText(options() ?? [], want), { timeout: 1000 });
        }
      }
      return allowPartial ? pickText(options() ?? [], want) : null;
    }

    try {
      if (!items) return false;
      const multi = items.some((item) => item.querySelector('.jd-checkbox__label'));
      const choices = !multi || exactText(items, value) ? [value] : [...new Set(String(value).split(/[\s,，、;；|]+/).filter(Boolean))];
      let applied = false;
      const selectOne = async (want, allowPartial) => {
        if (selected(want)) return true;
        const hit = await findOption(want, allowPartial);
        if (!hit) return false;
        const label = textOf(hit);
        const checkbox = hit.querySelector('input.jd-checkbox__original');
        // 虚拟列表筛选会复用复选框 DOM。原生 checked 可能还是上一项的值，选项的 aria-selected 才随数据更新。
        const hasAriaState = hit.getAttribute?.('aria-selected') != null;
        const isSelected = () => selected(label) || (textOf(hit) === label && (
          hasAriaState ? hit.getAttribute('aria-selected') === 'true' : checkbox?.checked
        ));
        if (isSelected()) return true;
        const count = multi ? v2Count(box) : 0;
        click(hasAriaState ? hit : hit.querySelector('.jd-checkbox__label') || hit);
        return Boolean(await waitFor(() => isSelected() || (multi && v2Count(box) > count), { timeout: 1200 }));
      };
      for (const want of choices) {
        if (await selectOne(want, !multi && !exact)) {
          applied = true;
          continue;
        }
        if (multi && want.includes('/')) {
          for (const part of want.split('/').filter(Boolean)) {
            if (await selectOne(part, false)) applied = true;
          }
        }
      }
      return applied;
    } finally {
      await close();
    }
  }

  /** 只读框点开是数字弹层（纸张尺寸：长、宽），按顺序填文本里的数字，再点弹层里的“确定” */
  async function fillNumberPopover(root, value, unit = '') {
    const nums = allNumbers(value);
    const trigger = qsa('input', root).find((i) => i.readOnly && !i.closest('.jd-select, .jd-select-v2'));
    if (!trigger || !nums.length) return false;
    if (unit && trigger.value === value) return true;
    const before = new Set(qsa('.jd-popper').filter(visible));
    click(trigger);
    const pop = await waitFor(() => qsa('.jd-popper').find((p) => !before.has(p) && visible(p) && buttonByText('确定', p) && editable(p)), { timeout: 3000 });
    if (!pop) return false;
    if (unit) {
      const classic = pop.querySelector('.jd-select');
      const v2 = pop.querySelector('.jd-select-v2');
      const fixed = textOf(pop.querySelector('.jd-input-group__append'));
      const selected = classic ? await pickClassic(classic, [unit]) : v2 ? await fillSelectV2(pop, unit, { exact: true }) : fixed === unit;
      if (!selected) {
        click(buttonByText('取消', pop) || trigger);
        return false;
      }
    }
    const inputs = qsa('input.jd-input__inner', pop).filter((i) => !i.readOnly && !i.closest('.jd-select, .jd-select-v2') && visible(i));
    inputs.forEach((input, i) => nums[i] != null && commitInput(input, nums[i]));
    await sleep(150);
    click(buttonByText('确定', pop));
    const applied = await waitFor(() => !visible(pop) && (unit ? trigger.value === value : !!trigger.value), { timeout: 1200 });
    if (!applied && visible(pop)) click(buttonByText('取消', pop) || trigger);
    return !!applied;
  }

  function exactSpecValue(label, specValues) {
    const want = norm(label);
    const key = Object.keys(specValues || {}).find((k) => norm(k) === want);
    return key ? specValues[key] : null;
  }

  function attrMaxLength(root, input) {
    if (input.maxLength > 0) return input.maxLength;
    const host = root.querySelector('.shop-form-item-tips');
    const n = Number(host && typeof host.getAttribute === 'function' && host.getAttribute('attributelength'));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  async function fillPlain(root, value, ctx) {
    const input = editable(root);
    if (!input) return false;
    const append = root.querySelector('.jd-input-group__append');
    const unit = append ? textOf(append) : '';
    const raw = value != null ? value : unit ? specUnitValue(ctx.units, unit) : null;
    if (raw == null) return false;
    let text = unit ? firstNumber(raw) : String(raw);
    const maxLen = !unit ? attrMaxLength(root, input) : 0;
    if (maxLen > 0) text = text.slice(0, maxLen);
    if (!text) return false;
    commitInput(input, text);
    await sleep(100);
    return input.value === text;
  }

  /** 字段本身是旧版下拉：按文字（可模糊）选 */
  async function fillClassic(root, value, { exact = false } = {}) {
    const select = root.querySelector('.jd-select');
    if (!value || !select) return false;
    await openClassic(select);
    const options = visibleOptions(CLASSIC_OPTION);
    const hit = exact ? exactText(options, value) : pickText(options, value);
    if (hit) click(hit);
    else await closeClassic(select);
    await optionsClosed(CLASSIC_OPTION);
    return !!hit;
  }

  async function fillField({ root, label }, ctx) {
    const value = plannedValue(label, ctx.values);
    const number = ctx.fallbackNumbers?.[label] ?? ctx.quantityFields?.numbers?.[label];
    const selection = ctx.quantityFields?.select?.[label] ?? value;
    const exact = /^是否(?:特殊化妆品|儿童化妆品|消字号商品)$/.test(label);
    if (number !== undefined && qsa('input', root).some((i) => i.readOnly && !i.closest('.jd-select, .jd-select-v2'))) {
      return !!number && fillNumberPopover(root, number, unitOfValue(number));
    }
    if (root.querySelector('.sale-base-group')) return fillGroup(root, value, ctx);
    if (root.querySelector('.sale-number-units')) return number === '' ? false : fillNumberUnit(root.querySelector('.sale-number-units'), number ?? value, ctx);
    // 规格描述（【王牌爆款】）只写进“产品描述”，备注这类说明框不拿它填
    if (root.querySelector('.sale-custom-notes')) return fillText(root, value != null ? value : REMARK_RE.test(label) ? null : ctx.desc);
    if (root.querySelector('.sale-structured-template')) return fillTemplate(root, value);
    if (root.querySelector('.jd-select-v2')) return fillSelectV2(root, selection, { exact });
    if (root.querySelector('.jd-select')) return fillClassic(root, selection, { exact });
    if (qsa('input', root).some((i) => i.readOnly)) return fillNumberPopover(root, value);
    // 非结构化规格框（如牙膏“香型规格”）只用精确销售规格或当前规格文本，绝不模糊匹配成“香型”等普通参数
    if (root.querySelector('.sale-vc-unstructured')) {
      return fillPlain(root, exactSpecValue(label, ctx.specValues) || ctx.specText || null, ctx);
    }
    const plainValue = exactSpecValue(label, ctx.specValues) ?? number ?? value;
    return fillPlain(root, plainValue, ctx);
  }

  const REMARK_RE = /备注/;
  const DRAWER_CONFIRM_TRIES = 3;

  function recognizedSinglePack(row, net) {
    const el = row.querySelector('.shop-standard-product-attributes .adv-select-shadow-value')
      || row.querySelector('.shop-standard-product-attributes');
    const name = textOf(el);
    const match = /(?:^|[^\d.])(\d+(?:\.\d+)?\s*(?:ml|l|kg|g))\s*[/／]\s*([瓶桶袋盒箱])(?:\s|$)/i.exec(name);
    if (!match || match[1].replace(/\s/g, '').toLowerCase() !== String(net).toLowerCase()) return '';
    return `1${match[2]}`;
  }

  function skuFallbackNumbers(row, values, quantityFields, useRecognizedPack) {
    const fallback = {};
    const pack = useRecognizedPack && recognizedSinglePack(row, quantityFields?.numbers?.['单件净含量']);
    if (pack) fallback['包装规格'] = pack;
    if (!plannedValue('保质期', values)) {
      const api = B.getFApi?.();
      const days = Number(api?.getValue('features.sldays') ?? api?.getValue('sldays'));
      if (Number.isSafeInteger(days) && days > 0) fallback['保质期'] = `${days}天`;
    }
    return fallback;
  }

  function hasFieldValue(root) {
    const select = root.querySelector('.jd-select-v2');
    return (select && v2Selection(select).length > 0) || qsa('input', root).some((i) => i.value && !i.closest('.jd-select-v2'));
  }

  /** 逐个字段填写；返回填好的、必填但还空着的 */
  async function fillFields(container, ctx) {
    resetHorizontalScroll(container);
    const filled = [];
    const missing = [];
    for (const root of topComponents(container)) {
      await ensureFieldMounted(root);
      const field = parseComponentField(root);
      if (!field.label) continue;
      if (typeof root.scrollIntoView === 'function') root.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      let done = false;
      try {
        done = await fillField(field, ctx);
      } catch {
        done = false;
      }
      if (done) filled.push(field.label);
      else if ((field.required && !hasFieldValue(field.root)) || needsExactNumber(field, ctx.quantityFields)) {
        missing.push(field.label);
      }
    }
    return { filled, missing };
  }

  function needsExactNumber({ label, root }, quantityFields) {
    // 区间下拉可能和数字框同名，不能用数字计划去判定区间下拉缺项。
    return quantityFields?.numbers?.[label] !== undefined
      && (root.querySelector('.sale-number-units') || !root.querySelector('.jd-select-v2, .jd-select'));
  }

  /**
   * 行内规格（SaleTile，湿厕纸/卷纸）：规格格子里直接是 产品描述 / “请设置”（单包数量 × 包装规格 弹层）/ 备注，
   * 没有抽屉也没有“确定”，必填的都有值就算填好
   */
  async function fillInlineSpec(tile, ctx) {
    tile.scrollIntoView({ block: 'center' });
    const { filled, missing } = await fillFields(tile, ctx);
    return { opened: true, confirmed: !missing.length, filled, missing, errors: [] };
  }

  async function confirm(drawer) {
    for (let i = 0; i < DRAWER_CONFIRM_TRIES; i += 1) {
      await sleep(400);
      const ok = buttonByText('确定', drawer);
      if (!ok) break;
      click(ok);
      if (await waitFor(() => !visible(drawer), { timeout: 2500 })) return { confirmed: true, errors: [] };
    }
    const errorsIn = (root) => qsa('.jd-form-item__error, .shop-dynamic-component-error, [class*="error"]', root)
      .filter(visible).map(textOf).filter(Boolean);
    const fieldErrors = fieldsOf(drawer).flatMap(({ root, label }) => errorsIn(root).map((message) => `${label}：${message}`));
    const errors = fieldErrors.length ? fieldErrors : errorsIn(drawer);
    const close = buttonByText('关闭', drawer) || buttonByText('取消', drawer);
    if (close) click(close);
    await sleep(400);
    return { confirmed: false, errors: [...new Set(errors)] };
  }

  /**
   * 打开第 rowIndex 行某一列的抽屉，逐个字段填写后点“确定”
   * @param {'SaleDrawer'|'ShopSkuAttributeCommon'} column
   * @param {{rowIndex?: number, values?: Record<string, string>, units?: Record<string, string>, desc?: string}} plan
   */
  async function fillRowDrawer(column, { rowIndex = 0, values = {}, units = {}, desc = '', specValues = null, specText = '', quantityFields, useRecognizedPack }) {
    const tr = vcSkuRows()[rowIndex];
    const trigger = tr && cellOf(tr, column);
    const tile = !trigger && tr && column === 'SaleDrawer' ? tr.querySelector('.sale-dimension-container .sale-tile') : null;
    if (tile) return fillInlineSpec(tile, { values, units, desc, specValues, specText });
    if (!trigger) return { opened: false, confirmed: false, filled: [], missing: [], errors: ['找不到单元格'] };
    const before = new Set(qsa('.jd-drawer').filter(visible));
    trigger.scrollIntoView({ block: 'center', inline: 'center' });
    click(trigger);
    let drawer = await waitFor(() => qsa('.jd-drawer').find((d) => visible(d) && !before.has(d)), { timeout: 3500 });
    if (!drawer) {
      // 较窄视口下 SKU属性 单元格可能被右侧粘性“操作”列遮挡：将表格横向容器滚到该格再点一次
      const cell = trigger.closest && trigger.closest('td');
      if (cell && typeof cell.scrollIntoView === 'function') cell.scrollIntoView({ block: 'center', inline: 'center' });
      click(trigger);
      drawer = await waitFor(() => qsa('.jd-drawer').find((d) => visible(d) && !before.has(d)), { timeout: 3000 });
    }
    if (!drawer) return { opened: false, confirmed: false, filled: [], missing: [], errors: ['抽屉没有打开'] };
    await sleep(500);
    const restoreDrawer = fitDrawerToViewport(drawer);
    try {
      resetHorizontalScroll(drawer);
      const fallbackNumbers = column === 'ShopSkuAttributeCommon' ? skuFallbackNumbers(tr, values, quantityFields, useRecognizedPack) : {};
      const { filled, missing } = await fillFields(drawer, { values, units, desc, specValues, specText, quantityFields, fallbackNumbers });
      if (column === 'ShopSkuAttributeCommon' && missing.length) return { opened: true, confirmed: false, filled, missing, errors: [] };
      const result = await confirm(drawer);
      const recognizedPack = filled.includes('包装规格') ? fallbackNumbers['包装规格'] : undefined;
      return { opened: true, ...result, filled, missing, ...(recognizedPack && { recognizedPack }) };
    } finally {
      restoreDrawer();
    }
  }

  Object.assign(B, {
    __vcDrawer: true,
    /** 规格（结构化）：values 为源参数，units 为规格里按单位拆出的数量，desc 为规格的描述（【王牌囤货装】） */
    vcFillSpec: (plan) => fillRowDrawer('SaleDrawer', plan),
    /** SKU属性：values 为源参数/属性默认值/属性覆盖，units 同上（包数这类只带单位的输入框用） */
    vcFillSkuAttrs: (plan) => fillRowDrawer('ShopSkuAttributeCommon', plan),
  });
})();
