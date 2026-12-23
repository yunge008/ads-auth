// 近 30 天：把按月登记的仓储费、税筹摊到每天。当月已登记用当月的（各日合计 = 当月），没登记用最近一个登记过的月份
import type { PanelConfig } from "./config";
import type { Row } from "./types";

export type MonthUnits = { site: string; ym: string; units: number };

/** rows 的 ym 是日期（2026-12-05） */
export function spreadMonthly(rows: Row[], cfg: PanelConfig, units: MonthUnits[]): Row[] {
  const unitsOf = new Map(units.map((u) => [`${u.ym}__${u.site}`, u.units]));
  /** ym 及之前最近一个有登记的月份；ok：该月还要满足的条件 */
  const latest = (m: Map<string, number>, site: string, ym: string, ok: (k: string) => boolean = () => true) =>
    [...m.keys()].filter((k) => k.endsWith(`__${site}`) && k.slice(0, 7) <= ym && ok(k)).sort().pop();
  return rows.map((r) => {
    const ym = r.ym.slice(0, 7), [y, m] = ym.split("-").map(Number);
    const s = latest(cfg.storage, r.country, ym, (k) => (unitsOf.get(k) ?? 0) > 0);
    const t = latest(cfg.tax, r.country, ym);
    return {
      ...r,
      storageLocal: s ? (cfg.storage.get(s)! / unitsOf.get(s)!) * r.o_units : undefined,
      taxRmb: t ? cfg.tax.get(t)! / new Date(Date.UTC(y, m, 0)).getUTCDate() : undefined,
    };
  });
}
