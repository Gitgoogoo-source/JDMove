// 单个商品的编辑弹窗：标题 / VC 自营字段 / UPC / 类目 / 属性覆盖
import { h, openDialog, safeImgSrc } from './dom.js';
import { cateListInputError, parseCateListInput, mappingSourceFor } from '../shared/category-pick.js';
import { parseAttrDefaults } from '../shared/settings.js';
import { searchShopCategories } from '../lib/category-search.js';
import { normalizeUpc, productUpc } from '../shared/sku-attrs.js';
import { vcFields } from './vc-fields.js';

const field = (label, control, hint) => h('label', { class: 'field' }, h('span', {}, label), control, hint ? h('small', {}, hint) : null);

function overridesToText(overrides) {
  return Object.entries(overrides ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function categoryPicker(item, onLog) {
  const cateInput = h('input', {
    value: item.edits?.cateList?.join(',') ?? '',
    placeholder: '留空=自动匹配；或填类目ID，如 17991,17994,18132',
  });
  const nameInput = h('input', { type: 'hidden', value: item.edits?.cateName ?? '' });
  // 填了内容却解析不出类目ID时拦住保存（以前会悄悄存成“自动匹配”）
  const checkCate = () => cateInput.setCustomValidity(cateListInputError(cateInput.value));
  cateInput.addEventListener('input', () => {
    nameInput.value = '';
    checkCate();
  });
  checkCate();
  const keyword = h('input', { value: item.product?.leafCategory ?? '', placeholder: '搜索关键词' });
  const results = h('div', { class: 'cat-results' });
  const searchBtn = h('button', { type: 'button' }, '搜索店铺类目');
  // 关键词框里按回车是搜索，不提交弹窗
  keyword.addEventListener('keydown', (ev) => {
    // 输入法选字时的回车不算（isComposing / keyCode 229）
    if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return;
    ev.preventDefault();
    if (!searchBtn.disabled) searchBtn.click();
  });
  searchBtn.addEventListener('click', async () => {
    searchBtn.disabled = true;
    results.replaceChildren(h('span', { class: 'muted' }, '搜索中（会在工作窗口打开类目页）…'));
    try {
      const list = await searchShopCategories(keyword.value.trim());
      results.replaceChildren(
        ...(list.length
          ? list.map((r) =>
              h('button', {
                type: 'button',
                onclick: () => {
                  cateInput.value = r.path.map((n) => n.id).join(',');
                  nameInput.value = r.path.map((n) => n.name).join(' > ');
                  checkCate();
                },
              }, r.text),
            )
          : [h('span', { class: 'muted' }, '没有结果，换个关键词试试')]),
      );
    } catch (e) {
      results.replaceChildren(h('span', { class: 'muted' }, e.message));
      onLog(`类目搜索失败：${e.message}`);
    } finally {
      searchBtn.disabled = false;
    }
  });
  const saveMap = h('input', { type: 'checkbox', checked: true });
  const node = h(
    'fieldset',
    {},
    h('legend', {}, '目标类目'),
    field('类目ID路径', cateInput, '填类目ID（数字，逗号分隔），或在下面搜索后点选“末级类目”；不是末级类目时发布页无法打开'),
    h('div', { class: 'row2' }, field('搜索关键词（不会保存，只用来查类目ID）', keyword), searchBtn),
    results,
    h('label', { class: 'check' }, saveMap, '同时记住：以后同一源类目自动使用此类目'),
    nameInput,
  );
  return {
    node,
    read: () => ({ cateList: parseCateListInput(cateInput.value), cateName: nameInput.value, saveMap: saveMap.checked }),
  };
}

function productInfo(p) {
  if (!p) return h('p', { class: 'muted' }, '尚未采集');
  return h(
    'fieldset',
    {},
    h('legend', {}, '采集数据'),
    h('div', { class: 'thumbs' }, ...p.mainImages.slice(0, 10).map((u) => h('img', { class: 'thumb', src: safeImgSrc(u), referrerpolicy: 'no-referrer', alt: '' }))),
    h('div', { class: 'sub' }, `详情图 ${p.detailImages.length} 张 · 规格 ${p.saleDims.map((d) => `${d.name}(${d.values.length})`).join(' ') || '无'} · 品牌 ${p.brand?.name || '—'}`),
    h('dl', { class: 'params' }, ...p.params.flatMap((x) => [h('dt', {}, x.name), h('dd', {}, x.value)])),
  );
}

/** 商品条形码：与发布时同一套规则校验，无效时阻止保存 */
function upcInput(value, scraped) {
  const placeholder = scraped ? `${scraped}（采集到的，留空即使用）` : '如 6901234567892';
  const input = h('input', { value: value ?? '', placeholder, inputmode: 'numeric' });
  const check = () => input.setCustomValidity(input.value.trim() && !normalizeUpc(input.value) ? 'UPC 应为 8~14 位数字的有效条形码（校验位正确，不能是 0000… 这类占位值）' : '');
  input.addEventListener('input', check);
  check();
  return input;
}

/**
 * @param {{onLog: Function, settings: object}} opts settings：当前设置（VC 默认 ERP 用作提示）
 * @returns {Promise<{edits: object, mapping: object|null} | null>}
 */
export async function editItem(item, { onLog, settings }) {
  const e = item.edits ?? {};
  const vc = vcFields(item, settings?.vc);
  const title = h('input', { value: e.title ?? '', placeholder: item.product?.title || item.shopTitle || '' });
  const upc = upcInput(e.upc, productUpc(item.product));
  const overrides = h('textarea', { placeholder: '属性名=值，每行一条，如：\n产地=中国大陆\n保质期=365' }, overridesToText(e.attrOverrides));
  const cat = categoryPicker(item, onLog);
  const logView = h('pre', { class: 'sub' }, (item.log ?? []).join('\n') || '暂无日志');

  const dialog = h(
    'dialog',
    {},
    h(
      'form',
      { method: 'dialog' },
      h('div', { class: 'dlg-head' }, `编辑 SKU ${item.skuId}`),
      h(
        'div',
        { class: 'dlg-body' },
        field('商品标题', title, '手填名称同时用于商品标题和 SKU 商品名称。留空时自动生成，品牌由京麦添加。'),
        vc.node,
        field('UPC（商品条形码）', upc, '填到 SKU 表的“商品条形码”。留空=用采集到的条形码；采集不到时请手动填写（自营商品入仓需要条形码）'),
        cat.node,
        field('属性覆盖', overrides, '优先级高于采集数据和默认值'),
        productInfo(item.product),
        h('fieldset', {}, h('legend', {}, '最近日志'), logView),
      ),
      // “取消”不是提交按钮：输入框里按回车时提交的是“保存”（会校验），不会被当成取消悄悄关掉
      h(
        'div',
        { class: 'dlg-foot' },
        h('button', { type: 'button', onclick: () => dialog.close('cancel') }, '取消'),
        h('button', { value: 'save', class: 'primary' }, '保存'),
      ),
    ),
  );
  const result = await openDialog(dialog);
  if (result !== 'save') return null;

  const c = cat.read();
  const titleText = title.value.trim();
  const edits = {
    title: titleText || undefined,
    titleProblem: !titleText || titleText === e.title ? e.titleProblem : undefined,
    // 旧版本填的品牌名（决定本地品牌文件夹）原样保留
    brandName: e.brandName,
    upc: normalizeUpc(upc.value) || undefined,
    attrOverrides: parseAttrDefaults(overrides.value),
    cateList: c.cateList.length ? c.cateList : undefined,
    cateName: c.cateList.length ? c.cateName : undefined,
    vc: vc.read(),
  };
  const source = mappingSourceFor(item.product);
  const mapping =
    c.saveMap && c.cateList.length && source ? { source, cateList: c.cateList, name: c.cateName || c.cateList.join(',') } : null;
  return { edits, mapping };
}
