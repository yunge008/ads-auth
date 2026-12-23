// 评价同步「逐日出单」的新接口（1223.743）：GET /analytics/202611/shop_products/metric_performance_details
// 取代 2027-01-31 下线的 /analytics/202509/shop_products/{product_id}/performance（下线前已随机返回 410 / 36009034）。
// 2026-12-23 实测（10 店 × 前 8 个商品 × 2026-11-20～12-22）：metrics.orders 与旧接口 sales.orders 逐日相同；sku_orders 口径不同（偏大），不能用。
// 新接口不返回星级分布（ratings），星级仍只能取自旧接口，下线后只剩抓取。

/** 旧接口下线期返回的业务码。 */
export const RETIRED_CODE = 36009034;
export const isRetired = (e: unknown) => String((e as { message?: string })?.message ?? e).includes(String(RETIRED_CODE));

/** 一次查多少个商品：接口上限 200 个，但 商品数 × 天数 过大会报 36009003（实测 100×8、20×60 可用，200×8 时好时坏，50×60 失败）。 */
export function ordersBatchSize(days: number): number {
  return Math.max(1, Math.min(100, Math.floor(800 / Math.max(1, days))));
}

export type MetricDetails = {
  products?: { product_id?: string; trend?: { intervals?: { date?: string; metrics?: { orders?: number } }[] } }[];
  latest_available_date?: string;
};

/**
 * 商品 → 日期 → 出单。接口没返回的商品（不属于本店 / 已删除）不出现在结果里；
 * 没有 orders 字段的日子跳过（数据未就绪，不能当 0 写库）。
 */
export function parseOrders(data: MetricDetails | null | undefined): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const p of data?.products ?? []) {
    if (!p.product_id || !p.trend) continue;
    const m = new Map<string, number>();
    for (const iv of p.trend.intervals ?? []) {
      const o = iv.metrics?.orders;
      if (iv.date && o != null && Number.isFinite(Number(o))) m.set(iv.date, Number(o));
    }
    out.set(String(p.product_id), m);
  }
  return out;
}
