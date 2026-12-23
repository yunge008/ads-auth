// 近 30 天：把按月登记的仓储费、税筹平摊到每天（月额 ÷ 当月天数）。当月没登记用最近一个登记过的月份，标预估
import type { PanelConfig } from "./config";
import type { Row } from "./types";

/** rows 的 ym 是日期（2026-12-05），adCost 已是 BC 每日花费 */
export function spreadMonthly(rows: Row[], cfg: PanelConfig): Row[] {
  const adTotal = new Map<string, number>();
  for (const [k, v] of cfg.adCost) adTotal.set(k.slice(0, 7), (adTotal.get(k.slice(0, 7)) ?? 0) + v);
  return rows.map((r) => {
    const ym = r.ym.slice(0, 7), [y, m] = ym.split("-").map(Number), days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const perDay = (fee: Map<string, number>) => {
      const from = [...fee.keys()].filter((k) => k.endsWith(`__${r.country}`) && k.slice(0, 7) <= ym).sort().pop();
      return from ? { v: fee.get(from)! / days, est: from.slice(0, 7) !== ym } : undefined;
    };
    const s = perDay(cfg.storage), t = perDay(cfg.tax);
    // 与月表同一判断：飞书没填或当月全是 0 = 没登记
    const adEst = r.adCost != null && (cfg.adCost.get(`${ym}__${r.country}`) == null || !adTotal.get(ym));
    return { ...r, adEst, storageLocal: s?.v, storageEst: s?.est, taxRmb: t?.v, taxEst: t?.est };
  });
}
