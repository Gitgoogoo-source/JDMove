// 京麦的标题规则按 UTF-16 计长。双字符模式下，非 ASCII 和 ^ 的每个代码单元算 2。

export const DEFAULT_VC_TITLE_RULE = Object.freeze({ maxLength: 60, distZhChar: true });

const charWeight = (ch, distZhChar) =>
  distZhChar && (ch.charCodeAt(0) > 127 || ch === '^') ? 2 * ch.length : ch.length;

export function weightedLength(text, distZhChar = true) {
  let n = 0;
  for (const ch of String(text ?? '')) n += charWeight(ch, distZhChar);
  return n;
}

export function truncateWeighted(text, max, distZhChar = true) {
  let n = 0;
  let out = '';
  // 按完整字符截断，避免刚好到上限时切开 emoji 等代理对。
  for (const ch of String(text ?? '')) {
    const w = charWeight(ch, distZhChar);
    if (n + w > max) break;
    n += w;
    out += ch;
  }
  return out;
}

export function titleLengthError(text, { maxLength, distZhChar }) {
  const length = weightedLength(text, distZhChar);
  return length > maxLength ? `超过 ${maxLength} 个字符（实际 ${length}，超出 ${length - maxLength}）` : '';
}

/** 只在超长时省略汉字后可以省的空格，保留英文、数字之间的分隔。 */
export function compactTitleSpaces(text, { maxLength, distZhChar }) {
  let excess = weightedLength(text, distZhChar) - maxLength;
  if (excess <= 0) return text;
  return text.replace(/(?<=\p{Script=Han}) (?=[\p{Script=Han}0-9])/gu, (space) => {
    if (excess <= 0) return space;
    excess -= 1;
    return '';
  });
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {string} raw
 * @param {{removeWords?: string[], prefix?: string, suffix?: string, maxLength?: number, distZhChar?: boolean}} opts
 */
export function cleanTitle(raw, opts = {}) {
  const { removeWords = [], prefix = '', suffix = '', maxLength = DEFAULT_VC_TITLE_RULE.maxLength, distZhChar = true } = opts;
  const words = [...removeWords].filter(Boolean).sort((a, b) => b.length - a.length);
  let main = String(raw ?? '');
  for (const w of words) main = main.replace(new RegExp(escapeRe(w), 'g'), ' ');
  main = main.replace(/\s+/g, ' ').trim();
  const start = String(prefix ?? '').trimStart();
  const end = String(suffix ?? '').trimEnd();
  if (!main) return truncateWeighted(`${start}${end}`.trim(), maxLength, distZhChar).trimEnd();
  const budget = maxLength - weightedLength(start + end, distZhChar);
  const body = compactTitleSpaces(main, { maxLength: budget, distZhChar });
  const fitted = truncateWeighted(body, budget, distZhChar).trimEnd();
  // 前后缀挤掉整个商品名时，保留主体，避免生成只有前后缀的标题。
  if (!fitted) return truncateWeighted(compactTitleSpaces(main, { maxLength, distZhChar }), maxLength, distZhChar).trimEnd();
  return `${start}${fitted}${end}`;
}
