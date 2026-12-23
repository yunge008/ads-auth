// 飞书该填还没填的费用：广告费所有站点都要；仓储费、税筹只有 US、MX 要。0 算填了，空白算没填。
// 当月不查（费用月底后才有），从下个月 1 日（新加坡）起查。
import type { Row } from "./types";

export type FeeName = "广告费" | "仓储费" | "税筹";
export type MissingFee = { fee: FeeName; ym: string; site: string };

const needMonthly = (site: string) => site === "US" || site.startsWith("MX");

/** 页面、导出里缺费用处显示的字；不写进飞书 */
export const MISSING = "飞书缺失";

/** 一个站点一个月缺哪几项 */
export function rowMissing(r: Row, now: number): FeeName[] {
  if (r.ym >= new Date(now + 8 * 3600_000).toISOString().slice(0, 7)) return [];
  const fees: FeeName[] = [];
  if (r.adEst || r.adCost == null) fees.push("广告费");
  if (needMonthly(r.country) && r.storageLocal == null) fees.push("仓储费");
  if (needMonthly(r.country) && r.taxRmb == null) fees.push("税筹");
  return fees;
}

export const missingFees = (rows: Row[], now: number): MissingFee[] =>
  rows.flatMap((r) => rowMissing(r, now).map((fee) => ({ fee, ym: r.ym, site: r.country })));

const COLS: Record<FeeName, number> = { 广告费: 8, 仓储费: 14, 税筹: 15 };
/** 分月回写表里要标「飞书缺失」的列（I / O / P），标在副行；总计行不标 */
export const missingCols = (l: { total: boolean; rows: Row[] }, now = Date.now()): Set<number> =>
  new Set(l.total ? [] : rowMissing(l.rows[0], now).map((f) => COLS[f]));
