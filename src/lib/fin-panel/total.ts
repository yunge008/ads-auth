// 按月「总计」行：全部已接入站点之和（不随站点筛选变化），排在当月各站点最前。只在页面与导出出现，不回写飞书。
import type { Row, SiteParam } from "./types";
import { buildPair, COL_AN, estText, type Cell, type Layout } from "./writeback";
import { tkRowOf, type TkRow } from "./tk";

export const TOTAL = "总计";
/** 一个显示行：站点行 rows 只有 1 条；总计行 rows = 当月全部站点 */
export type Line = { ym: string; country: string; total: boolean; rows: Row[] };

/** 站点筛选含义：不选 = 总计 + 全部站点；只选「总计」= 只有总计行；选了站点没选总计 = 不出总计行 */
export function panelLines(all: Row[], picked: string[]): Line[] {
  const withTotal = !picked.length || picked.includes(TOTAL);
  const on = (c: string) => !picked.length || picked.includes(c);
  return [...new Set(all.map((r) => r.ym))].flatMap((ym) => {
    const rows = all.filter((r) => r.ym === ym);
    const sites: Line[] = rows.filter((r) => on(r.country)).map((r) => ({ ym, country: r.country, total: false, rows: [r] }));
    return withTotal ? [{ ym, country: TOTAL, total: true, rows }, ...sites] : sites;
  });
}

export function tkLine(l: Line): TkRow & { adEst: boolean } {
  const list = l.rows.map(tkRowOf);
  const s = { ...list[0], country: l.country, adEst: l.rows.some((r) => r.adEst) };
  for (const k of ["financeGmv", "financeProfit", "orderGmv", "orderProfit", "adCost", "orders", "sample"] as const) s[k] = list.reduce((a, b) => a + b[k], 0);
  return s;
}

/** 总计的 TTS1 / TTS2 两行：金额、件数逐列相加，比率用合计重算；各站点本币不同，本币客单价、本币汇率、履约率留空 */
export function pairOf(l: Line, layout: Layout, params: Record<string, SiteParam>, n: number): [Cell[], Cell[]] {
  if (!l.total) return buildPair(l.rows[0], layout, params[l.rows[0].country], n);
  const pairs = l.rows.map((r) => buildPair(r, layout, params[r.country], n));
  const g3 = layout.g3, cn = l.rows[0].cnRate;
  const sum = (i: number): Cell => {
    const v = pairs.map((p) => p[0][i].v).filter((x): x is number => typeof x === "number");
    return { v: v.length ? v.reduce((a, b) => a + b, 0) : pairs[0][0][i].v };
  };
  const M: Cell[] = pairs[0][0].map((_, i) => sum(i));
  const S: Cell[] = M.map(() => ({ v: "" }));
  const num = (i: number) => (typeof M[i].v === "number" ? (M[i].v as number) : 0);
  const div = (a: number, b: number) => (b ? a / b : 0);
  const main = (i: number, v: number | string) => { M[i] = { v }; };
  const sub = (i: number, v: number) => { if (typeof M[i].v === "number") S[i] = { v }; };
  [M, S].forEach((x, k) => { x[0] = { v: l.ym }; x[1] = { v: l.country }; x[2] = { v: k ? "TTS2" : "TTS1" }; });

  main(7, div(num(6), num(3)));
  main(9, div(num(3), num(8)));
  main(26, div(num(25), num(24)));
  main(27, div(num(24), num(8)));
  const base = num(28) - num(31);
  main(35, div(num(24), base));
  main(36, "");
  main(COL_AN, "");
  main(g3 + 6, div(num(g3 + 5), num(g3 + 1)));

  for (const i of [3, 4, 5, 8, 14, 16, 17, 18, 19, 20, 21, 22, 23]) sub(i, div(num(i), num(3)));
  for (const i of [11, 12, 13, 15, g3 + 2, g3 + 3, g3 + 4, g3 + 5]) sub(i, div(div(num(i), cn), num(3)));
  if (l.rows.some((r) => r.adEst)) S[8] = { v: estText(div(num(8), num(3))) };
  sub(27, div(num(8), num(24)));
  sub(28, 1);
  sub(29, div(num(29), num(28)));
  sub(30, div(num(30), l.rows.reduce((a, r) => a + r.o_nonSampleUnits, 0)));
  sub(31, div(num(31), num(28)));
  for (const i of [32, 33, 34]) sub(i, div(num(i), base));
  S[COL_AN] = { v: cn };
  const wh = [...Array(g3 - 40).keys()].map((k) => 40 + k);
  const whAll = wh.reduce((a, i) => a + num(i), 0);
  for (const i of wh) sub(i, div(num(i), whAll));
  sub(g3 + 1, div(num(g3 + 1), num(g3)));
  return [M, S];
}
