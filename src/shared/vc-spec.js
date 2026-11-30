// 规格文本拆分（纯函数）：VC 发布页的规格、SKU属性是按类目拆开的结构化字段
// （如“层数 3 层”“单包抽数 100 抽 × 包数 36 包”），源商品只有一段文本“【王牌囤货装】 3层 100抽*36包”

// “数字 + 单位”：单位是一个汉字（层、抽、包、袋…）、“个月”或一串字母（g、ml、L、mm）；
// 排除加号后的数字（如 130+20抽），避免把增送部分错当单包数量
const QUANTITY_RE = /(?<![+\d.])(\d+(?:\.\d+)?)\s*(个月|[a-zA-Z]+|[一-龥])/g;
// “*单包”“*单提”等无数字的单件写法；排除“单包抽数”“单包净重”这类属性名
const SINGLE_PACK_RE = /(?:^|[\s*×xX/，,（(【[])单([包提袋盒卷桶])(?![抽片张节净重规数])/g;
// 规格开头的描述：【王牌囤货装】、[家庭装]
const DESC_RE = /[【[]([^】\]]+)[】\]]/;
const NUMBER_RE = /\d+(?:\.\d+)?/g;
// 标题/包装清单兜底提取时，只认纸品与包装的明确计数单位，避免误收年份、折扣等杂项数字
const FALLBACK_UNITS = new Set(['层', '抽', '片', '张', '节', '条', '包', '提', '卷', '盒', '袋', '支']);
const SHEET_UNITS = new Set(['抽', '片', '张', '节', '条']);
const PACK_UNITS = new Set(['包', '提', '卷', '盒', '袋']);
const PROMO_RE = /【[^】]*】/g;
const GIFT_RE = /[赠送]/;

/**
 * @param {unknown} text
 * @returns {{text: string, desc: string, quantities: {value: number, unit: string}[]}}
 */
export function parseSpecText(text) {
  const s = String(text ?? '').trim();
  const desc = (s.match(DESC_RE)?.[1] ?? '').trim();
  const quantities = [...s.matchAll(QUANTITY_RE)].map((m) => ({ value: Number(m[1]), unit: m[2] }));
  const seen = new Set(quantities.map((q) => q.unit));
  for (const m of s.matchAll(SINGLE_PACK_RE)) {
    if (!seen.has(m[1])) {
      seen.add(m[1]);
      quantities.push({ value: 1, unit: m[1] });
    }
  }
  return { text: s, desc, quantities };
}

/**
 * 按单位取数量（同一单位出现多次时取第一个），给“包数”“层数”这类带单位的输入框用
 * @param {{value: number, unit: string}[]} quantities
 * @returns {Record<string, string>}
 */
export function quantitiesByUnit(quantities) {
  return (quantities ?? []).reduce((acc, q) => (q.unit in acc ? acc : { ...acc, [q.unit]: String(q.value) }), {});
}

/**
 * 规格文本缺失（单品/下架无规格）或未写全时，按顺序从标题、包装清单兜底补齐纸品/包装数量单位。
 * 已有单位不覆盖；已有任一片/抽/节数时不再从后续文本补张/条（避免总张数覆盖单包数量）；
 * 含“+”的组合/赠品文本跳过，避免错取赠品或拆分数量。
 * @param {Record<string, string>} baseUnits
 * @param {Array<unknown>} texts
 * @returns {Record<string, string>}
 */
export function mergeFallbackUnits(baseUnits, texts) {
  const out = { ...(baseUnits ?? {}) };
  const hasAny = (set) => Object.keys(out).some((u) => set.has(u));
  for (const raw of texts ?? []) {
    const cleaned = String(raw ?? '').replace(PROMO_RE, ' ').trim();
    if (!cleaned || /[+＋]/.test(cleaned)) continue;
    const hadSheet = hasAny(SHEET_UNITS);
    const hadPack = hasAny(PACK_UNITS);
    for (const { value, unit } of parseSpecText(cleaned).quantities) {
      if (!FALLBACK_UNITS.has(unit) || unit in out) continue;
      if (unit === '支' && GIFT_RE.test(cleaned)) continue;
      if (hadSheet && SHEET_UNITS.has(unit)) continue;
      if (hadPack && PACK_UNITS.has(unit)) continue;
      out[unit] = String(value);
    }
  }
  return out;
}

/**
 * 文本里按顺序出现的数字（纸张尺寸“长195mm 宽133mm”→ [195, 133]）
 * @param {unknown} text
 * @returns {number[]}
 */
export function numbersIn(text) {
  return (String(text ?? '').match(NUMBER_RE) ?? []).map(Number);
}
