// 「链接库存」：按 SKU 找各店链接，按 国家 × 仓库 归组。纯函数 + 前后端共用类型（单测 sku-stock.test.ts）。

export type StockMode = "exact" | "fuzzy";

export type SkuStockShop = {
  site: string; country: string;
  /** no_auth = 没有授权店铺，读不到（不等于 0） */
  state: "ok" | "no_auth" | "error";
  error?: string; links: number;
};
export type SkuStockWarehouse = {
  key: string; country: string; name: string; cn: boolean;
  /** 仓库系统里的实物库存；null = 没接实物库存 */
  physical: { code: string; at: string | null; canSync: boolean; rows: { sku: string; available: number }[] } | null;
};
export type SkuStockRow = {
  site: string; country: string; product_id: string; title: string | null; sku_id: string; seller_sku: string;
  /** 仓库 key → 件数；没有的 key = 该链接没设这个仓。null = 接口没返回这个 SKU 或该店读取失败 */
  qty: Record<string, number> | null;
};
export type SkuStockResult = {
  rows: SkuStockRow[]; shops: SkuStockShop[]; warehouses: SkuStockWarehouse[];
  /** 链接清单时间（每晚同步） */ listed_at: string | null;
  /** 库存读取时间 */ read_at: string;
  /** 命中太多，只取前 N 个 SKU */ truncated: number | null;
};

/** 去空格、去 AR 前缀；数字与字母之间的「-」可有可无（333-B = 333B） */
const canon = (s: string) =>
  s.toUpperCase().replace(/\s+/g, "").replace(/＋/g, "+").replace(/(^|[^A-Z0-9])AR-?(?=\d)/g, "$1").replace(/(\d)-(?=[A-Z])/g, "$1");
/** 末尾的 -K / -2K（及 B21K 这种写法）去掉；没有就返回 null。要在 canon 之前判断：167-45-K 的后缀是 -K，不是 -45K */
const dropK = (part: string) => {
  const p = part.toUpperCase().replace(/\s+/g, "");
  const b = p.replace(/-\d?K$/, "").replace(/([A-Z]\d+)K$/, "$1");
  return b === p ? null : canon(b);
};

/**
 * 精确：整个 SKU 相同，可带 -K / -2K 后缀，不含组合（负责人 12-22 口径）；搜组合时要求组成相同、顺序不限。
 * 模糊：SKU 里包含搜索词，组合也算；搜索词以数字开头时按整段数字起头（333 不命中 1333）。
 */
export function skuStockMatch(sku: string, query: string, mode: StockMode): boolean {
  const q = canon(query), c = canon(sku);
  if (!q || !c) return false;
  if (mode === "fuzzy") {
    for (let i = c.indexOf(q); i >= 0; i = c.indexOf(q, i + 1)) {
      if (!/^\d/.test(q) || i === 0 || !/\d/.test(c[i - 1])) return true;
    }
    return false;
  }
  const parts = (x: string) => x.replace(/＋/g, "+").split("+").map((p) => p.trim()).filter(Boolean);
  const left = parts(sku), want = parts(query);
  if (left.length !== want.length) return false;
  // 带 -K 的搜索词只认带 -K 的，先配对
  for (const w of want.sort((x, y) => Number(dropK(x) === null) - Number(dropK(y) === null))) {
    const i = left.findIndex((p) => canon(p) === canon(w) || (dropK(w) === null && dropK(p) === canon(w)));
    if (i < 0) return false;
    left.splice(i, 1);
  }
  return true;
}

/** 数据库粗筛用的片段（必为命中 SKU 的子串）：取最长的一段数字，没有数字就取最长的一段字母 */
export function coarseTerm(query: string): string {
  const pick = (re: RegExp) => (canon(query).match(re) ?? []).sort((a, b) => b.length - a.length)[0];
  return pick(/\d+/g) ?? pick(/[A-Z]+/g) ?? "";
}

export type TtsWarehouse = { id?: string; name?: string; type?: string; sub_type?: string; address?: { postal_code?: string; full_address?: string } };
/**
 * 同一国家里判断「同一个仓」：国内直发仓归为一个；其余按 仓名 + 地址 相同。
 * 例：PH 与 PH2 的 ARTPHRO.PH 仓库 ID 不同，但仓名、地址相同 → 同一列。
 */
export function warehouseKey(country: string, w: TtsWarehouse): { key: string; name: string; cn: boolean } {
  if (w.sub_type === "CB_DIRECT_SHIPPING_WAREHOUSE") return { key: `${country}|CN`, name: "国内仓", cn: true };
  const flat = (s?: string) => (s ?? "").toLowerCase().replace(/[\s,，.。]+/g, "");
  const name = (w.name ?? "").trim() || `仓 …${String(w.id ?? "").slice(-6)}`;
  return { key: `${country}|${flat(name)}|${flat(w.address?.full_address)}`, name, cn: false };
}
