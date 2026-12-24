// 「发样与素材」SKU 搜索的匹配规则（负责人 2026-12-22：搜 807-1 只出 807-1 / 807-1-K / 807-1-2K）。
// 前端已按 & / 空格 / 逗号拆成多个 token，任一命中即可；每个 token 按写法分三种：
// - 只有款号（"333"、"AR333"）：数字整段相等 → 333-A、AR333、333+311 ✓，3331 ✗
// - 只有字母（"B"）：子串
// - 款号带规格（"807-1"、"333-B"）：SKU 按非「字母数字-」字符拆段（+ 、 / 等），某一段去掉可选的
//   -K / -2K 后缀后与之相等。333B 与 333-B 两种登记写法视为同一个；AR 之类的前缀忽略。
// token 自带 "+"（"369-1+369-2"）：每一段都要命中。

function segments(sku: string): string[] {
  return sku
    .toUpperCase()
    .replace(/\s*-+\s*/g, "-")
    .split(/[^A-Z0-9-]+/)
    .filter(Boolean);
}

// 去字母前缀；数字与字母之间的 "-" 可有可无（333-B = 333B，807-1-K = 807-1K）
function canon(segment: string): string {
  return segment.replace(/^[A-Z]+-?(?=\d)/, "").replace(/(\d)-(?=[A-Z])/g, "$1").replace(/-$/, "");
}

function matchesPart(sku: string, part: string): boolean {
  if (!/\d/.test(part)) return sku.toUpperCase().includes(part);
  if (/^[A-Z]*\d+$/.test(part)) {
    const digits = part.match(/\d+/)![0];
    return (sku.match(/\d+/g) ?? ([] as string[])).includes(digits);
  }
  const want = canon(part);
  return segments(sku).some((seg) => {
    const c = canon(seg);
    return c.startsWith(want) && /^(-?K|-\d+K)?$/.test(c.slice(want.length));
  });
}

export function skuMatchesAny(sku: string, tokens: string[]): boolean {
  return tokens.some((t) => {
    const parts = t.toUpperCase().split(/[+＋]/).map((p) => p.trim()).filter(Boolean);
    return parts.length > 0 && parts.every((p) => matchesPart(sku, p));
  });
}
