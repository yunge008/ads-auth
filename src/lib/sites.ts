/** 全站国家/站点统一顺序（负责人 2026-12-01）。下拉、表格、矩阵都按它排。 */
export const SITE_ORDER = ["PH", "TH", "VN", "MY", "SG", "PH2", "PHL", "JP", "US", "MX-AR", "MX-NE", "MX-SJ", "BR"] as const;

/** 按 SITE_ORDER 排序；不在列表里的排最后、按字母 */
export function bySiteOrder(a: string, b: string): number {
  const ia = SITE_ORDER.indexOf(a as (typeof SITE_ORDER)[number]);
  const ib = SITE_ORDER.indexOf(b as (typeof SITE_ORDER)[number]);
  if (ia !== ib) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
  return a.localeCompare(b);
}

/** TikTok Shop 授权店铺 → 站点代码。tts_shops.region 是国家（PH/PH2 都记 PH，MX 三店都记 MX），
 *  非 sea 应用的 app_code 就是站点（ph2 → PH2、mx-ar → MX-AR、jp、us） */
export function ttsShopSite(s: { region?: string | null; app_code?: string | null; shop_id: string }): string {
  const app = (s.app_code ?? "").trim();
  return app && app !== "sea" ? app.toUpperCase() : (s.region ?? s.shop_id);
}
