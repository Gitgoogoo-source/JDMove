// VC 自营发布：源商品的类目/品牌 → 直接打开 VC 发布页 → 按计划逐项填写 → 页面本地校验 → 点“发布商品”，记下京东分配的 SKU
import { buildVcPublishPlan, vcPreflight, vcTarget, vcActionLabel } from '../shared/vc-plan.js';
import { descriptionHtml } from '../shared/publish-plan.js';
import { buildVcPublishUrl, imgzoneUrl } from '../shared/url-utils.js';
import { callVcBackend, openWorkTab, navigateTab, closeTab, sleep, waitForTabUrl, runInPage, masterRepo } from './chrome-env.js';
import { landedPageKind } from './category-search.js';
import { forgetLeaf, resolveLeafTarget, sharedLeafCache } from './vc-leaf.js';
import {
  forgetBrandCategory,
  lookupCachedBrandCategory,
  resolveAuthorizedCategory,
  sharedBrandCategoryCache,
} from './vc-brand-category.js';
import { startImagePrep } from './image-prep.js';
import { readPublishImageUrls } from './local-store.js';
import { createStopwatch } from '../shared/stopwatch.js';
import { detectSaveThrottle, parseSaveResponse } from '../shared/publish-throttle.js';
import {
  brandMismatchMessage,
  findAlternativeCategories,
  formatAuthBrands,
  isProductLineMismatch,
} from '../shared/vc-brand-category.js';
import { loadVcCatalog, loadVcTemplate } from './vc-templates.js';
import {
  APPLY_LIST_URL,
  parseApplyRecords,
  parseApplyRows,
  pickPublishedSku,
  readApplyRecordsInPage,
  readApplyRowsInPage,
  readPublishMarkInPage,
  skuByApplyId,
} from '../shared/apply-list.js';
import { listingBrandTitle, listingName } from '../shared/master-sheet.js';
import { itemBrand } from '../shared/brand-folders.js';
import { lookupApplicationSku } from './vc-application-sku.js';

const LOGIN_MSG = '商家后台需要重新登录';
const NOT_OPENED_MSG = 'VC 发布页没有打开：品牌可能没有授权，或类目不在账号的产品线里（可在「编辑」中指定类目ID和品牌ID）';
const LAND_TIMEOUT_MS = 5000;
// 详情图转存时每次传给页面的张数
const DETAIL_CHUNK = 6;
// 发布成功后页面 100ms 内整页跳走（发布页代码核实）：VC 跳到“商品管理 → 申请中”（ware/wareList?…activeTab=ApplyWare），
// 部分发布类型跳到 ware/publish-success?wareId=…；脚本可能来不及返回结果
const PUBLISHED_LANDING_RE = /^https:\/\/[^/?#]+\/ware\/(?:wareList\?[^#]*activeTab=ApplyWare|publish-success\?)/;
const APPLY_LIST_RE = /\/ware\/wareList\?[^#]*activeTab=ApplyWare/;
// 商品审核列表加载出商品行最多等这么久
const APPLY_LIST_WAIT_MS = 10000;
// 商品审核列表里没找到刚发布的商品时：隔几秒刷新列表再找，一共找这么多次
const APPLY_LIST_TRIES = 3;
const APPLY_LIST_RETRY_MS = 3000;

async function waitVcReady(tabId, timeoutMs = 40000) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    last = await callVcBackend(tabId, 'vcStatus').catch(() => null);
    // 页面显示了打不开的原因（如“您选择的类目不是末级类目”）：再等也不会好
    if (last && (last.ready || last.loginRequired || last.pageError)) return last;
    await sleep(1000);
  }
  return last ?? { ready: false };
}

const stop = (status, message) => ({ stop: { status, message } });
const valueOf = (plan, field) => plan.form.find((e) => e.field === field)?.value ?? '—';

/** 没写进去就不能保存的字段：标题 + 计划里标了 critical 的（型号、三个价格、长宽高、毛重） */
const criticalLabels = (plan) => ['标题', ...plan.form.filter((e) => e.critical).map((e) => e.label)];

async function fillFields(tabId, plan, log, timer) {
  const res = await callVcBackend(tabId, 'vcSetFields', { title: plan.title, entries: plan.form });
  timer.lap('基本信息与物流');
  if (res?.skipped?.length) log(`页面上没有这些字段，已跳过：${res.skipped.join('、')}`);
  const failed = res?.failed ?? [res?.error || '表单未就绪'];
  const critical = criticalLabels(plan);
  if (failed.some((f) => critical.some((c) => f === c || f.startsWith(`${c}（`)) || f === '表单未就绪')) {
    return stop('failed', `这些字段没有写进去：${failed.join('、')}`);
  }
  if (failed.length) log(`部分字段没有写进去：${failed.join('、')}`);
  log(`物流：长 ${valueOf(plan, 'length')} × 宽 ${valueOf(plan, 'wide')} × 高 ${valueOf(plan, 'height')} mm，毛重 ${valueOf(plan, 'weight')} kg`);
  log(`标题：${plan.title}`);
  log(`价格：市场价 ¥${plan.prices.marketPrice} / 京东价 ¥${plan.prices.jdPrice} / 采购价 ¥${plan.prices.costPrice}`);
  if (plan.erp.buyer || plan.erp.saler) {
    const erp = await callVcBackend(tabId, 'vcSetErp', plan.erp);
    timer.lap('采购员/销售员');
    if (!erp?.ok) return stop('need_action', `采购员/销售员 ERP 填写失败：${(erp?.errors ?? ['页面没有返回结果']).join('；')}`);
    log(erp.people.join('，'));
  }
  const props = await callVcBackend(tabId, 'setProps', plan.props.values);
  const addresses = plan.addresses.length ? await callVcBackend(tabId, 'setAddressProps', plan.addresses) : null;
  timer.lap('属性');
  if (!props?.ok) log(`部分属性写入异常：${props?.failed?.join(',')}`);
  const filledAddresses = new Set(addresses?.filled ?? []);
  const unmatched = plan.props.report.filter((r) => !filledAddresses.has(r.field)
    && (r.status === 'unmatched' || (r.status === 'missing' && r.value == null)));
  if (unmatched.length) log(`未填属性：${unmatched.map((r) => r.title).join('、')}`);
  return {};
}

/** 方图（上传）→ 透图（上传 PNG）→ 图片信息识别（勾选刚传的第一张主图） */
async function fillImages(tabId, log, { timer, images, png, localImages }) {
  let mains;
  try {
    mains = await images.main;
  } catch (e) {
    return stop('need_action', `本地主图处理失败：${e.message}`);
  }
  timer.lap('等待主图处理');
  if (!mains.length) return stop('failed', '主图处理失败，没有可上传的图片');
  const main = await callVcBackend(tabId, 'vcPutImages', { field: 'imageList', images: mains });
  timer.lap('方图上传');
  if (!main?.ok) return stop('failed', `方图上传失败：${(main?.errors ?? []).join('；') || '页面没有返回结果'}`);
  log(`方图 ${main.count} 张`);
  const transparent = await callVcBackend(tabId, 'vcPutImages', { field: 'transparentImageList', images: [png] });
  timer.lap('透图上传');
  if (!transparent?.ok || transparent.count !== 1) return stop('failed', `透图上传失败：${(transparent?.errors ?? []).join('；') || '页面未回填一张透图'}`);
  log(`已上传本地透图 ${localImages.dir}/${localImages.transparentName}`);
  const rec = await callVcBackend(tabId, 'vcPutImages', { field: 'aiRecImages', names: [mains[0].name] });
  timer.lap('图片信息识别');
  if (!rec?.ok) return stop('failed', `图片信息识别没有放上图片：${(rec?.errors ?? []).join('；') || '页面没有返回结果'}`);
  return {};
}

/**
 * 图片信息识别：图片放好后点“开始识别”并选“补充数据”（已填的不动，只补空白字段）。
 * 不识别的话点“发布商品”会被页面拦下（请先进行图片识别）。放在详情和 SKU 之前：识别会补填 SKU 行的空白列，后面的步骤再按计划覆盖
 */
async function recognizeImages(tabId, plan, log, timer) {
  const rec = await callVcBackend(tabId, 'vcRecognize', { text: plan.title });
  timer.lap('图片识别');
  if (!rec?.ok) {
    const why = (rec?.errors ?? []).join('；') || '页面没有返回结果';
    return stop('need_action', `图片信息识别没有完成（${why}），请在发布页点“开始识别”→“补充数据”后再发布`);
  }
  if (!rec.already) log('图片信息识别：已识别（补充数据，已填内容不变，请核对页面自动补上的字段）');
  return {};
}

const drawerNote = (r) => [r?.missing?.length ? `必填项没填：${r.missing.join('、')}` : '', ...(r?.errors ?? [])].filter(Boolean).join('；');

/** 详情图转存（可选）+ 代码模式写入商品详情 */
async function fillDescription(tabId, plan, settings, log, { timer, images }) {
  // 源商品没有详情图时发布前检查已经拦下；走到这里说明设置里的详情图数量为 0
  if (!plan.detailImageUrls.length) {
    log('详情图数量设置为 0，跳过商品详情');
    return;
  }
  let urls = plan.detailImageUrls;
  if (settings.publish.reuploadDetailImages) {
    const slices = await images.detail;
    timer.lap('等待详情图处理');
    const uploaded = [];
    for (let i = 0; i < slices.length; i += DETAIL_CHUNK) {
      const res = await callVcBackend(tabId, 'uploadDetailImages', slices.slice(i, i + DETAIL_CHUNK));
      if (res?.errors?.length) log(`详情图上传问题：${res.errors.join('；')}`);
      if (!res?.ok) throw new Error(res?.error || '详情图上传失败');
      uploaded.push(...res.urls);
    }
    urls = uploaded.map(imgzoneUrl);
    timer.lap('详情图上传');
    log(`详情图已转存 ${urls.length} 张`);
  }
  const desc = await callVcBackend(tabId, 'setDescriptionHtml', descriptionHtml(urls));
  timer.lap('详情写入');
  if (!desc?.ok) throw new Error(desc?.error || '商品详情写入失败');
  if (desc.direct) log('详情编辑器没有同步内容，已直接写入表单，请在页面上核对商品详情');
}

/** SKU 表（单行）：解除图片识别自动关联的标准商品 → 规格（选填，填不好跳过）→ 商品名称、条形码 → SKU属性（必填） */
async function fillSku(tabId, plan, settings, log, timer) {
  const { shortTitle, upc } = plan.sku;
  const cleared = await callVcBackend(tabId, 'vcClearSkuStandard');
  if (cleared?.cleared) log(`已清除图片识别自动关联的标准商品：${cleared.cleared}`);
  const ctx = { values: plan.skuAttrValues, units: plan.skuAttrUnits, desc: plan.sku.spec.desc };
  if (plan.sku.spec.text) {
    const spec = await callVcBackend(tabId, 'vcFillSpec', { ...ctx, specValues: plan.sku.specValues, specText: plan.sku.spec.text });
    timer.lap('规格');
    if (spec?.confirmed) log(`规格：已填写 ${spec.filled.join('、')}`);
    else log(`规格没有填好（${drawerNote(spec) || '抽屉没有关上'}），单规格商品跳过规格栏`);
  }
  const row = await callVcBackend(tabId, 'vcSetSkuRow', { name: plan.sku.name, upc, ...(shortTitle && { shortTitle }) });
  timer.lap('SKU 商品名称/条形码');
  if (!row?.ok) return stop('failed', `SKU 表没有写好：${(row?.errors ?? []).join('；')}`);
  log(`SKU 商品名称：${plan.sku.name}`);
  if (row.upcNotice) log(`商品条形码 ${plan.sku.upc}：${row.upcNotice}`);
  if (settings.publish.fillSkuAttrs) {
    const attrs = await callVcBackend(tabId, 'vcFillSkuAttrs', {
      ...ctx, quantityFields: plan.skuQuantityFields,
    });
    timer.lap('SKU属性');
    if (!attrs?.confirmed) {
      return stop('need_action', `SKU属性没有填好（${drawerNote(attrs) || '抽屉没有关上'}），请在「编辑 → 属性覆盖」中补充后重新发布`);
    }
    log(`SKU属性：已填写 ${attrs.filled.join('、')}`);
  }
  // 填抽屉时页面可能重建这一行，或识图延迟回填标品：按需再清理/补写一次
  const state = await callVcBackend(tabId, 'vcSkuRowState');
  if (state?.ok && state.hasStandardLink) {
    const late = await callVcBackend(tabId, 'vcClearSkuStandard', { wait: false });
    if (late?.cleared) log(`已清除延迟关联的标准商品：${late.cleared}`);
  }
  if (state?.ok && (state.skuName !== plan.sku.name || (state.hasStandardLink && upc))) {
    const restored = await callVcBackend(tabId, 'vcSetSkuRow', {
      name: plan.sku.name,
      ...(state.hasStandardLink && upc && { upc }),
      ...(state.hasStandardLink && shortTitle && { shortTitle }),
    });
    if (!restored?.ok) return stop('failed', `SKU 表没有写好：${(restored?.errors ?? []).join('；')}`);
  }
  return {};
}

async function fillVcForm(tabId, plan, settings, log, ctx) {
  for (const step of [
    () => fillFields(tabId, plan, log, ctx.timer),
    () => fillImages(tabId, log, ctx),
    () => recognizeImages(tabId, plan, log, ctx.timer),
    () => fillDescription(tabId, { detailImageUrls: plan.images.detailImageUrls }, settings, log, ctx).then(() => ({})),
    () => fillSku(tabId, plan, settings, log, ctx.timer),
  ]) {
    const res = await step();
    if (res.stop) return res;
  }
  return {};
}

/**
 * 保存前用页面自己的 convertData() 生成提交数据，确认插件写的字段没有变成带小数的数字：
 * 写成数字（尤其带小数）时保存接口返回“无效的字符串/数字，请核对后再试 [456]/[455]”
 */
async function checkPayload(tabId, plan, log) {
  const res = await callVcBackend(tabId, 'vcPayloadCheck', {
    fields: plan.form.map(({ field, label }) => ({ field, label })),
    skuUpc: plan.sku.upc,
    shortTitle: plan.sku.shortTitle,
  });
  if (res?.error) log(`提交数据检查：${res.error}`);
  if (res?.floats?.length) log(`提交数据里有带小数的数字（请留意保存结果）：${res.floats.join('、')}`);
  if (res && res.ok === false && res.problems?.length) {
    return stop('failed', `这些字段在提交数据里是带小数的数字，保存会被拒收（[455]/[456]）：${res.problems.join('、')}`);
  }
  if (res?.standardMismatch) return stop('need_action', '京麦提交数据中的标准商品条形码与当前 SKU 不一致，请核对发布页');
  if (res?.shortTitleMismatch) return stop('need_action', '京麦提交数据中的短标题与源商品不一致，请核对 SKU 表');
  if (plan.requestedName) {
    if (typeof res?.title !== 'string' || !res.skuNames?.length) {
      return stop('need_action', '京麦提交数据里读不到商品标题或 SKU 商品名称，请核对发布页');
    }
    if (res.title !== plan.title || res.skuNames.length !== 1 || res.skuNames[0] !== plan.sku.name || res.brandTitle !== plan.brandTitle) {
      return stop('need_action', `京麦提交名称与手填名称不一致。预期「${plan.brandTitle}${plan.title}」，实际商品标题「${res.brandTitle || ''}${res.title}」，SKU 商品名称「${res.skuNames.join('、')}」`);
    }
  }
  // 首选 SKU 表第一行的输入框原文。页面重新渲染时从同一行的提交数据或已确认的填写值恢复。
  let skuName = res?.formSkuName?.trim() ? res.formSkuName : res?.skuNames?.[0];
  if (typeof skuName !== 'string' || !skuName.trim()) {
    const row = await callVcBackend(tabId, 'vcSkuRowState');
    skuName = row?.ok && typeof row.skuName === 'string' && row.skuName.trim() ? row.skuName : plan.sku.name;
  }
  return { brandTitle: res?.brandTitle || '', skuName };
}

/**
 * 商品审核列表的一次读取：优先读组件数据（带 applyId）；读不到组件（页面结构变了）时退回读每行文字（没有 applyId）
 * @returns {Promise<{rows: import('../shared/apply-list.js').ApplyRow[], byApplyId: boolean}>}
 */
async function readApplyList(tabId) {
  const records = await runInPage(tabId, [], readApplyRecordsInPage, [APPLY_LIST_WAIT_MS]);
  if (records !== null) return { rows: parseApplyRecords(records), byApplyId: true };
  return { rows: parseApplyRows(await runInPage(tabId, [], readApplyRowsInPage, [APPLY_LIST_WAIT_MS])), byApplyId: false };
}

/** 一次读取里找 SKU：有申请单号且读到了组件数据就只按申请单号对；否则按名称和提交时间兜底（对不准返回 ''） */
function skuFromRows({ rows, byApplyId }, want) {
  if (want.applyId && byApplyId) return { sku: skuByApplyId(rows, want.applyId), how: `申请单 ${want.applyId}` };
  return { sku: pickPublishedSku(rows, want), how: '商品名称和提交时间' };
}

/**
 * 发布接口的返回里没有 SKU（实测一直没有，只有申请单号 applyId）：到“商品管理 → 商品审核”列表找回商品编码（单 SKU 商品就是 SKU）。
 * 按 applyId 精确对；没有 applyId 时才按名称 + 提交时间兜底，跳过已经记给别的商品的 SKU（taken），对不准就留空
 * @param {{applyId?: string, name: string, since: number, serverTime?: number, taken?: Set<string>}} want
 * @returns {Promise<string>} 找不到时为 ''
 */
async function skuFromApplyList(tabId, want, log, retryMs = APPLY_LIST_RETRY_MS) {
  try {
    const url = await waitForTabUrl(tabId, APPLY_LIST_RE, 0);
    let last = { rows: [], byApplyId: false };
    for (let attempt = 1; attempt <= APPLY_LIST_TRIES; attempt += 1) {
      // 第一次：页面自己跳到列表了就直接读；没找到时刷新列表再读（新提交的商品可能还没进列表）
      if (attempt > 1 || !url) await navigateTab(tabId, APPLY_LIST_URL);
      last = await readApplyList(tabId);
      const { sku, how } = skuFromRows(last, want);
      if (sku) {
        log(`在商品审核列表里找到了 SKU ${sku}（按${how}）`);
        return sku;
      }
      if (attempt < APPLY_LIST_TRIES) {
        log(`商品审核列表里暂时没找到这个商品（读到 ${last.rows.length} 行），${retryMs / 1000} 秒后刷新再找`);
        await sleep(retryMs);
      }
    }
    const why = want.applyId && last.byApplyId ? `申请单 ${want.applyId} 不在列表里` : '按商品名称和提交时间对不准（没有或有多个同名商品）';
    log(`商品审核列表里没找到这个商品（${why}），暂未取回京东商品编码`);
    return '';
  } catch (e) {
    log(`到商品审核列表找 SKU 失败：${e.message}`);
    return '';
  }
}

/** 已经记给别的商品的 SKU：上架总表记录里的 + 调用方给的（按名称兜底时不再选，同一商品连发防串号） */
async function takenSkusFor(extra) {
  const records = await masterRepo.list().catch(() => []);
  return new Set([...extra, ...records.map((r) => r.sku).filter(Boolean)]);
}

/** 页面跳走、脚本没把结果带回来时：到跳转后的页面读回发布页存下的发布结果（同域名 sessionStorage） */
async function publishMark(tabId, nonce) {
  try {
    return await runInPage(tabId, [], readPublishMarkInPage, [nonce]);
  } catch {
    return null;
  }
}

/** 点“发布商品”；页面整页跳走、脚本来不及返回时按落地地址判断，并读回发布页存下的申请单号 */
async function submitVc(tabId, landTimeoutMs) {
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let result;
  let error;
  try {
    result = await callVcBackend(tabId, 'runAction', 'vc_publish', { nonce });
  } catch (e) {
    error = e;
  }
  if (result && !result.unconfirmed && (result.ok || result.confirmText || result.errors?.length || result.messages?.length)) {
    if (result.ok && !result.applyId && !result.productId && !result.skuIds?.length) {
      const mark = await publishMark(tabId, nonce);
      if (mark && mark.failure == null && (mark.applyId || mark.productId || mark.skuIds?.length)) {
        return {
          ...result,
          skuIds: Array.isArray(mark.skuIds) ? mark.skuIds.map(String) : [],
          productId: mark.productId || '',
          applyId: mark.applyId || '',
          serverTime: mark.serverTime || 0,
          saveResponses: mark.text ? [mark.text] : result.saveResponses ?? [],
        };
      }
    }
    return result;
  }
  const landed = await waitForTabUrl(tabId, PUBLISHED_LANDING_RE, landTimeoutMs);
  if (landed) {
    const mark = await publishMark(tabId, nonce);
    const productId = new URL(landed).searchParams.get('wareId') || mark?.productId || '';
    const applyId = mark?.applyId || new URL(landed).searchParams.get('applyId') || '';
    const note = applyId ? `申请单 ${applyId}，SKU 待从商品审核列表取回` : productId ? `商品编号 ${productId}，没拿到 SKU` : '页面已跳到商品审核列表，没拿到申请单号';
    return {
      ...result,
      ok: true,
      url: landed,
      messages: [`商品已发布（${note}）`],
      errors: [],
      confirmText: '',
      skuIds: Array.isArray(mark?.skuIds) ? mark.skuIds.map(String) : [],
      productId,
      applyId,
      serverTime: mark?.serverTime || 0,
      saveResponses: mark?.text ? [mark.text] : result?.saveResponses ?? [],
    };
  }
  if (error) throw error;
  return result;
}

/** 商品标题用于匹配申请单，商品上架名称取自提交前的 SKU 表。 */
const listingOf = (plan, brandTitle, skuName) => ({
  title: plan.title, brandTitle, prices: plan.prices, upc: plan.sku.upc || '',
  submittedName: skuName,
});

function submitOutcome(result, plan, target, tabId, log) {
  const throttle = !result?.ok && detectSaveThrottle({ responses: result?.saveResponses, messages: result?.messages, confirmText: result?.confirmText });
  if (throttle) {
    log(`${throttle.message}，已关闭发布页`);
    return { status: 'throttle', message: throttle.message, target };
  }
  if (result?.confirmText) return { status: 'need_action', message: `页面弹出确认：${result.confirmText}`, target, tabId };
  if (!result?.ok) {
    const detail = [result?.error, ...(result?.errors ?? []), ...(result?.messages ?? [])].filter(Boolean).join('；');
    const response = result?.saveResponses?.map(parseSaveResponse).find(Boolean);
    const codes = response && [
      response.code && `code ${response.code}`,
      response.bCode && `bCode ${response.bCode}`,
      response.traceId && `trace-id ${response.traceId}`,
    ].filter(Boolean).join('，');
    const brandMismatch = isProductLineMismatch({
      responses: result?.saveResponses,
      messages: result?.messages,
      error: result?.error,
    });
    return {
      status: 'failed',
      message: (detail || '提交未成功') + (codes ? `（${codes}）` : ''),
      target,
      tabId,
      ...(brandMismatch ? { brandMismatch: true } : {}),
    };
  }
  const skuIds = result.skuIds ?? [];
  const where = result.applyId ? `按申请单 ${result.applyId} 到商品审核列表里找` : '没拿到申请单号，到商品审核列表里按商品名称和提交时间找';
  log(skuIds.length ? `已发布，京东分配的 SKU：${skuIds.join('、')}` : `已发布，发布接口不返回 SKU，${where}`);
  return {
    status: 'published',
    message: (result.messages ?? []).join('；') || '商品已发布',
    target,
    skuIds,
    productId: result.productId || '',
    applyId: result.applyId || '',
    serverTime: result.serverTime || 0,
  };
}

const WORK_PAGE_GONE = /Frame with ID 0 was removed|No tab with id: \d+|The tab was closed/i;

async function publishOnPage(tab, item, settings, log, target, ctx) {
  let submitting = false;
  try {
    log(`目标类目：${target.name} [${target.cateList.join(',')}]，品牌ID ${target.brandId}`);
    const landed = await landedPageKind(tab.id);
    if (landed === 'login') return { status: 'need_action', message: LOGIN_MSG, target };
    if (landed !== 'publish') return { status: 'failed', message: NOT_OPENED_MSG, target };
    const st = await waitVcReady(tab.id);
    if (st.loginRequired) return { status: 'need_action', message: LOGIN_MSG, target };
    // notLeaf：由 publishVcItem 换成末级类目后重开发布页
    if (st.notLeaf) return { status: 'failed', notLeaf: true, message: `VC 发布页提示：${st.pageError}`, target };
    if (st.pageError) return { status: 'failed', message: `VC 发布页打不开：${st.pageError}`, target };
    if (!st.ready) return { status: 'failed', message: 'VC 发布页未就绪（页面加载超时，或类目不在账号的产品线里）', target };
    if (st.publishDisabled) log(`注意：${st.publishDisabledMsg}`);
    ctx.timer.lap('页面就绪');

    if (!ctx.skipBrandCheck) {
      const auth = await callVcBackend(tab.id, 'vcCheckBrandAuth', { brandId: target.brandId }).catch(() => null);
      if (auth?.ok && auth.authorized === false) {
        log(`产品线预检：类目「${target.name}」[${target.categoryId}] 未授权品牌 ${target.brandId}（当前类目仅授权：${formatAuthBrands(auth.brands)}）`);
        return {
          status: 'failed',
          brandMismatch: true,
          authBrands: auth.brands ?? [],
          categoryText: st.categoryText || '',
          message: brandMismatchMessage({
            target,
            categoryText: st.categoryText,
            authBrands: auth.brands,
            manual: target.from === 'manual',
          }),
          target,
        };
      }
    }

    const schema = await callVcBackend(tab.id, 'getFormSchema');
    if (!schema?.ok) throw new Error(schema?.error || '读取表单结构失败');
    const plan = buildVcPublishPlan({ product: item.product, edits: item.edits, settings, schema, template: ctx.template, localImages: ctx.localImages });
    plan.warnings.forEach((w) => log(w));
    if (plan.blockers.length) return { status: 'need_action', message: plan.blockers.join('；'), target };

    const filled = await fillVcForm(tab.id, plan, settings, log, ctx);
    if (filled.stop) return { ...filled.stop, target, tabId: tab.id };
    const check = await callVcBackend(tab.id, 'vcValidate', { openQualification: true });
    ctx.timer.lap('页面校验');
    if (check?.qualification) {
      const message = `${check.errors.join('；')}。请在当前京麦发布页「基本信息 → 商品资质」上传所需资质文件、填写到期日期，点击「确定」后继续。`;
      return { status: 'need_action', message, target, tabId: tab.id };
    }
    if (!check?.ok) return { status: 'failed', message: `页面校验没通过：${(check?.errors ?? []).join('；')}`, target, tabId: tab.id };
    const payload = await checkPayload(tab.id, plan, log);
    if (payload.stop) return { ...payload.stop, target, tabId: tab.id };

    if (!vcActionLabel(settings.publish.action)) {
      return { status: 'filled', message: '已填写完成，请在工作窗口中检查后手动点“发布商品”', target, tabId: tab.id };
    }
    const since = Date.now();
    submitting = true;
    const result = await submitVc(tab.id, ctx.landTimeoutMs);
    ctx.timer.lap('发布商品');
    const listing = listingOf(plan, listingBrandTitle(payload.brandTitle, itemBrand(item)), payload.skuName);
    let outcome = { ...submitOutcome(result, plan, target, tab.id, log), listing };
    if (outcome.status !== 'published') return outcome;
    if (!outcome.skuIds.length) {
      const taken = outcome.applyId ? new Set() : await takenSkusFor(ctx.takenSkus);
      const name = plan.requestedName ? plan.brandTitle + plan.title : listingName(listing.brandTitle, listing.title);
      const want = { applyId: outcome.applyId, name, since, serverTime: outcome.serverTime, taken };
      let sku = await skuFromApplyList(tab.id, want, log, ctx.applyRetryMs);
      if (!sku && outcome.applyId && target?.categoryId) {
        sku = await lookupApplicationSku({ applyId: outcome.applyId, categoryId: target.categoryId }, { tabId: tab.id }).catch(() => '');
        if (sku) log(`在申请详情页里找到了 SKU ${sku}（按申请单 ${outcome.applyId}）`);
      }
      if (sku) {
        const ids = [outcome.applyId && `申请单 ${outcome.applyId}`, `SKU ${sku}`].filter(Boolean).join('，');
        outcome = { ...outcome, skuIds: [sku], message: `商品已发布（${ids}）` };
      }
    }
    return outcome;
  } catch (e) {
    if (WORK_PAGE_GONE.test(e.message)) {
      if (submitting) return { status: 'need_action', message: '提交时发布页已离开，未确认结果。请先到商品审核列表核对', target, tabId: tab.id };
      return { status: 'failed', frameRemoved: true, message: '提交前发布页已关闭或刷新，填写中断', target, tabId: tab.id };
    }
    return { status: 'failed', message: e.message, target, tabId: tab.id };
  }
}

// 只在点击发布之前恢复一次。从干净表单重新填写，避免继续操作已经重建的图片组件。
async function publishInVcTab(tab, item, settings, log, target, ctx) {
  const first = await publishOnPage(tab, item, settings, log, target, ctx);
  if (!first.frameRemoved) return first;
  const url = buildVcPublishUrl(target);
  const current = await chrome.tabs.get(tab.id).catch(() => null);
  if (current && (current.pendingUrl || current.url) !== url) return first;
  let workTab = tab;
  try {
    log('提交前发布页中断，重新打开同一商品的表单并恢复填写一次');
    if (current) await navigateTab(tab.id, url);
    else workTab = await openWorkTab(url);
    const result = await publishOnPage(workTab, item, settings, log, target, ctx);
    if (workTab.id !== tab.id && !result.tabId) await closeTab(workTab.id);
    return result;
  } catch (e) {
    return { status: 'failed', message: `恢复发布页失败：${e.message}`, target, tabId: workTab.id };
  }
}

/** 刚创建的标签页可能在加载期间关闭。此时还没填写或提交，可以从新标签页重试一次。 */
async function openPublishTab(target, log) {
  const url = buildVcPublishUrl(target);
  try {
    return await openWorkTab(url);
  } catch (error) {
    log(`打开京麦发布页失败（${error.message}），重新打开一次`);
    await sleep(500);
    return openWorkTab(url);
  }
}

/** 自动换过类目时在结果里写明，不只写在日志里（发布后要按这个核对类目） */
const withLeafNote = (result, note) => (note ? { ...result, message: `${result.message}（${note}）` } : result);

/** 源类目不是末级类目：到类目选择页选子类目，在同一个标签页里换成末级类目的发布页再填一遍 */
async function retryWithLeaf(tab, item, settings, log, leafArgs, ctx) {
  const leaf = await resolveLeafTarget({ ...leafArgs, tabId: tab.id });
  ctx.timer.lap('选末级类目');
  if (leaf.error) return { status: 'need_action', message: leaf.error, target: leafArgs.target };
  try {
    await navigateTab(tab.id, buildVcPublishUrl(leaf.target));
  } catch (e) {
    return { status: 'failed', message: e.message, target: leaf.target };
  }
  ctx.timer.lap('打开页面');
  const { notLeaf, ...result } = await publishInVcTab(tab, item, settings, log, leaf.target, ctx);
  if (!notLeaf) return withLeafNote(result, leaf.note);
  forgetLeaf(leafArgs.cache, leaf.target.cateList);
  const message = `自动选的子类目「${leaf.target.name}」[${leaf.target.categoryId}] 在 VC 发布页上仍提示不是末级类目，请在「编辑」中填写类目ID路径`;
  return { ...result, message };
}

/** 源类目未授权当前品牌的产品线：自动换到账号下已授权的同类目并重走发布；手动指定的类目不悄悄改，给出可选同类目提示 */
async function retryWithBrandCategory(tab, item, settings, log, brandArgs, ctx) {
  const { sourceTarget, categoryText, authBrands, cache, loadCatalog, loadTemplate } = brandArgs;
  if (sourceTarget.from !== 'source') {
    let alternatives = [];
    try {
      const { catalog } = (await loadCatalog()) ?? {};
      alternatives = findAlternativeCategories({ target: sourceTarget, categoryText, catalog, product: item.product });
    } catch {
      /* 读取目录失败不影响提示 */
    }
    return {
      status: 'need_action',
      message: brandMismatchMessage({
        target: sourceTarget,
        categoryText,
        authBrands,
        alternatives,
        manual: sourceTarget.from === 'manual',
      }),
      target: sourceTarget,
    };
  }
  const resolved = await resolveAuthorizedCategory({
    tabId: tab.id,
    target: sourceTarget,
    categoryText,
    authBrands,
    product: item.product,
    log,
    cache,
    loadCatalog,
  });
  ctx.timer.lap('匹配授权类目');
  if (resolved.error) return { status: 'need_action', message: resolved.error, target: sourceTarget };
  log(resolved.note);
  const nextTemplate = await templateFor(resolved.target, log, loadTemplate);
  const { brandMismatch, notLeaf, authBrands: _a, categoryText: _c, ...result } = await publishInVcTab(
    tab,
    item,
    settings,
    log,
    resolved.target,
    { ...ctx, template: nextTemplate, skipBrandCheck: true },
  );
  if (brandMismatch) {
    forgetBrandCategory(cache, sourceTarget.brandId, sourceTarget.categoryId);
    return { ...result, status: 'need_action' };
  }
  return withLeafNote(result, resolved.note);
}

/** 去掉内部重试标记字段，避免泄漏到调用方 */
function cleanResult(res) {
  const { notLeaf: _nl, brandMismatch: _bm, authBrands: _ab, categoryText: _ct, ...rest } = res;
  return rest;
}

/**
 * 类目的上架模板（templates/vc/，按类目ID路径从末级往上找）；没有模板或读取失败时返回 null，按原来的默认规则发布
 */
async function templateFor(target, log, loadTemplate) {
  try {
    const template = await loadTemplate(target.cateList);
    if (template) log(`上架模板：${template.path.map((p) => p.name).join(' > ')}（${template.capturedAt.slice(0, 10)} 录制）`);
    else log('这个类目没有上架模板，按默认规则检查');
    return template;
  } catch (e) {
    log(`上架模板读取失败（${e.message}），按默认规则检查`);
    return null;
  }
}

/**
 * 发布单个条目到 VC 自营店铺
 * @param {{imageMakers?: {main?: Function, detail?: Function, localTransparent?: Function}, readLocalImages?: (item: object) => Promise<object|null>,
 *   landTimeoutMs?: number, applyRetryMs?: number,
 *   leafCache?: Map<string, object[]>, brandCategoryCache?: Map<string, object>,
 *   loadTemplate?: (cateList: string[]) => Promise<object|null>, loadCatalog?: () => Promise<{catalog: object}>,
 *   takenSkus?: Set<string>}} [deps]
 *   leafCache：读到的子类目（类目ID → 子类目），默认整个运行期共用一份；brandCategoryCache：品牌+源类目 → 已验证的授权同类目；
 *   loadTemplate：读上架模板（测试时替换）；loadCatalog：读全部模板目录（匹配同类目用，测试时替换）
 *   takenSkus：已经记给别的商品的 SKU（上架总表记录里的自动加上），按商品名称兜底找 SKU 时不再选它们
 * @returns {Promise<{status: 'published'|'filled'|'need_action'|'failed'|'throttle', message: string, target?: object, tabId?: number,
 *   skuIds?: string[], listing?: import('../shared/master-sheet.js').PublishListing}>}
 *   skuIds：京东分配的 SKU；listing：发布时填进页面的标题/价格/条形码（写进上架总表）；tabId：需要人工检查时保留的发布页
 */
export async function publishVcItem(
  item,
  settings,
  log,
  {
    imageMakers,
    readLocalImages = async () => null,
    landTimeoutMs = LAND_TIMEOUT_MS,
    applyRetryMs = APPLY_LIST_RETRY_MS,
    leafCache = sharedLeafCache,
    brandCategoryCache = sharedBrandCategoryCache,
    loadTemplate = loadVcTemplate,
    loadCatalog = loadVcCatalog,
    takenSkus = new Set(),
  } = {},
) {
  if (!item.product) return { status: 'need_action', message: '尚未采集' };
  const picked = vcTarget({ product: item.product, edits: item.edits, settings });
  if (picked.error) return { status: 'need_action', message: picked.error };
  const localImages = await readPublishImageUrls(item, readLocalImages);
  try {
    return await publishWithImages(item, settings, log, {
      picked,
      localImages,
      imageMakers,
      landTimeoutMs,
      applyRetryMs,
      leafCache,
      brandCategoryCache,
      loadTemplate,
      loadCatalog,
      takenSkus,
    });
  } finally {
    localImages?.release?.();
  }
}

async function publishWithImages(
  item,
  settings,
  log,
  { picked, localImages, imageMakers, landTimeoutMs, applyRetryMs, leafCache, brandCategoryCache, loadTemplate, loadCatalog, takenSkus },
) {
  // 同一批里已经验证过该品牌在源类目未授权、需改用同类目：直接用已验证的同类目，省掉一次无效打开
  const cachedBrand = lookupCachedBrandCategory(picked.target, brandCategoryCache);
  const baseTarget = cachedBrand ? cachedBrand.target : picked.target;
  if (cachedBrand) log(cachedBrand.note);

  const template = await templateFor(baseTarget, log, loadTemplate);
  const { blockers } = vcPreflight({ product: item.product, edits: item.edits, settings, template, localImages });
  if (blockers.length) return { status: 'need_action', message: blockers.join('；'), target: baseTarget };
  // 之前已经读到过这个类目的子类目（不是末级类目）：直接换成子类目，不再打开会报错的发布页
  const leafArgs = { product: item.product, edits: item.edits, log, cache: leafCache };
  const known = await resolveLeafTarget({ ...leafArgs, target: baseTarget });
  if (known.error) return { status: 'need_action', message: known.error, target: baseTarget };
  const { target } = known;

  const timer = createStopwatch();
  const { images: imagePlan } = buildVcPublishPlan({ product: item.product, edits: item.edits, settings, schema: { attrs: [] }, localImages });
  log(`主图来源：${localImages.dir}（${imagePlan.mainImageUrls.length} 张）`);
  // 文件名带时间戳：按文件名在图片空间里勾选时不会选到以前传过的同名图片
  const sku = `vc_${item.skuId}_${Date.now() % 1e6}`;
  const images = startImagePrep(
    { sku, ...imagePlan, reuploadDetail: settings.publish.reuploadDetailImages },
    { log, timer, makers: imageMakers },
  );
  let png;
  try {
    png = await images.transparent;
  } catch (e) {
    images.cancel();
    return { status: 'need_action', message: `无法处理本地透图「${localImages.dir}/${localImages.transparentName}」。${e.message}。请更换透明底 PNG 后再发布。`, target };
  }
  let tab;
  try {
    tab = await openPublishTab(target, log);
  } catch (e) {
    images.cancel();
    return { status: 'failed', message: `打开京麦发布页失败（已重试一次）：${e.message}`, target };
  }
  timer.lap('打开页面');
  const ctx = { timer, images, png, localImages, landTimeoutMs, applyRetryMs, template, takenSkus };
  let result;
  try {
    const first = await publishInVcTab(tab, item, settings, log, target, ctx);
    // 缓存的子类目或品牌授权已经失效时，重新从源类目匹配。
    if (first.notLeaf && known.changed) forgetLeaf(leafCache, target.cateList);
    if (first.brandMismatch && cachedBrand) forgetBrandCategory(brandCategoryCache, picked.target.brandId, picked.target.categoryId);
    if (first.notLeaf) {
      const retryFrom = known.changed ? baseTarget : target;
      result = await retryWithLeaf(tab, item, settings, log, { ...leafArgs, target: retryFrom }, ctx);
    } else if (first.brandMismatch) {
      result = await retryWithBrandCategory(tab, item, settings, log, {
        sourceTarget: picked.target,
        categoryText: first.categoryText || '',
        authBrands: first.authBrands ?? [],
        cache: brandCategoryCache,
        loadCatalog,
        loadTemplate,
      }, ctx);
    } else {
      const autoNote = [cachedBrand?.note, known.note].filter(Boolean).join('；');
      result = withLeafNote(first, autoNote);
    }
    return cleanResult(result);
  } finally {
    images.cancel();
    log(`耗时：${timer.summary()}`);
    if (!result?.tabId) await closeTab(tab.id);
  }
}
