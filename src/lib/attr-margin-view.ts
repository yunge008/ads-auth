// 归因结果「预估毛利」按同事 / 桶汇总（纯函数，页面用）
import type { MarginRow } from "./attr-margin";

export type MarginSum = Pick<MarginRow, "orders" | "goods" | "storage" | "tax" | "ad" | "sample_orders" | "sample_units" | "sample">;
export const emptyMargin = (): MarginSum => ({ orders: 0, goods: 0, storage: 0, tax: 0, ad: 0, sample_orders: 0, sample_units: 0, sample: 0 });
export function addMargin(a: MarginSum, b: MarginSum): MarginSum {
  return {
    orders: a.orders + b.orders, goods: a.goods == null || b.goods == null ? null : a.goods + b.goods,
    storage: a.storage + b.storage, tax: a.tax + b.tax, ad: a.ad + b.ad,
    sample_orders: a.sample_orders + b.sample_orders, sample_units: a.sample_units + b.sample_units, sample: a.sample + b.sample,
  };
}
/** 预估毛利 = 商品毛利 − 仓储费 − 税筹 − 样品成本 − 广告费 */
export const netOf = (r: Pick<MarginSum, "goods" | "storage" | "tax" | "sample" | "ad">): number | null =>
  r.goods == null ? null : r.goods - r.storage - r.tax - r.sample - r.ad;

/** 行 key：同事 = 姓名|角色，其余 = 桶名 */
export const marginKey = (r: Pick<MarginRow, "bucket" | "staff" | "role">) => (r.bucket === "STAFF" ? `${r.staff}|${r.role}` : r.bucket);

export function sumMargins(items: { month: string; rows: MarginRow[] }[], months: string[], site: string): Map<string, MarginSum> {
  const out = new Map<string, MarginSum>();
  for (const it of items) {
    if (!months.includes(it.month)) continue;
    for (const r of it.rows) if (!site || r.site === site) out.set(marginKey(r), addMargin(out.get(marginKey(r)) ?? emptyMargin(), r));
  }
  return out;
}

/** 订单数对得上本页归因订单才显示：对不上 = 有站点没算、月份早于 2026-08、或归因刚重算过 */
export const covers = (m: MarginSum | undefined, orders: number): m is MarginSum => !!m && Math.abs(m.orders - orders) <= Math.max(1, orders * 0.001);

/** 页面没单独列出的部分（没有归因 GMV 的同事的样品、对不上人的样品），使合计 = 各行之和 */
export function restOf(all: Map<string, MarginSum>, shown: Iterable<string>): MarginSum {
  const skip = new Set(shown);
  return [...all].filter(([k]) => !skip.has(k)).reduce((a, [, v]) => addMargin(a, v), emptyMargin());
}
