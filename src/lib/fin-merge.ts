// 营收利润表「全部」：TK 与 SP 合成一张表，行 = 期间 → 平台 → 站点，列同飞书「全站点汇总YYYY」
import { sortCountry } from "./fin-panel/compute";
import { rowMissing } from "./fin-panel/fees";
import { tkRowOf } from "./fin-panel/tk";
import type { Row } from "./fin-panel/types";
import type { ViewRow } from "./sp-fin/columns";

export const MERGE_HEAD = ["月份", "平台", "站点", "财务GMV", "财务毛利", "财务毛利率", "财务ROI", "订单GMV", "订单毛利", "订单毛利率", "广告费", "订单ROI", "订单量", "客单价"];
export const MERGE_FMT = ["m", "m", "p", "r", "m", "m", "p", "m", "r", "i", "r"] as const;
export type Platform = "TK" | "SP";
export const MERGE_PLATFORMS: Platform[] = ["TK", "SP"];

/** 可相加的一格集合；settled / base = 已结算单数 ÷（订单 − 发货前取消） */
type Sums = { fGmv: number; fProfit: number; oGmv: number; oProfit: number; ad: number; orders: number; sample: number; settled: number; base: number };
export type MergeItem = Sums & { ym: string; platform: Platform; site: string; /** 广告费下面的小字 */ adNote: "" | "预估" | "飞书缺失" | "不全" };
export type MergeLine = { period: string; platform: string; site: string; kind: "total" | "platform" | "site"; /** null = 该月没有数据 */ sums: Sums | null; adNote: MergeItem["adNote"] };

const KEYS = ["fGmv", "fProfit", "oGmv", "oProfit", "ad", "orders", "sample", "settled", "base"] as const;
const sumOf = (xs: Sums[]): Sums => Object.fromEntries(KEYS.map((k) => [k, xs.reduce((a, x) => a + x[k], 0)])) as Sums;

export function tkItem(r: Row, now = Date.now()): MergeItem {
  const t = tkRowOf(r);
  return {
    ym: r.ym, platform: "TK", site: r.country, fGmv: t.financeGmv, fProfit: t.financeProfit, oGmv: t.orderGmv, oProfit: t.orderProfit, ad: t.adCost,
    orders: t.orders, sample: t.sample, settled: r.f_orders, base: r.o_settleBase, adNote: rowMissing(r, now).includes("广告费") ? "飞书缺失" : r.adEst ? "预估" : "",
  };
}
/** SP 订单GMV 取主行（含取消，同 TK 的销售GMV）；订单毛利取副行（去掉取消、退款，同 TK 的有效GMV口径） */
export function spItem(r: ViewRow): MergeItem {
  const n = (c: string) => r.m[c] ?? 0, ad = r.lock ? undefined : r.row?.ad.kind;
  return {
    ym: r.ym, platform: "SP", site: r.site, fGmv: n("C"), fProfit: n("G"), oGmv: n("BF"), oProfit: r.s.BH ?? 0, ad: n("M"), orders: n("BK"), sample: 0,
    settled: n("CF"), base: n("BK") - n("BW") + n("BX"), adNote: ad === "缺" ? "飞书缺失" : ad === "日费用不全" ? "不全" : "",
  };
}

/** 选了几个月就先出一段合计，再逐月（新的在前）；每段 = 总计 → 平台小计 → 站点。合计只加显示着的站点 */
export function mergeLines(items: MergeItem[], months: string[]): MergeLine[] {
  const ms = [...months].sort();
  const sites = MERGE_PLATFORMS.map((p) => ({ p, sites: [...new Set(items.filter((x) => x.platform === p).map((x) => x.site))].sort(sortCountry) })).filter((x) => x.sites.length);
  const count = sites.reduce((a, x) => a + x.sites.length, 0);
  const block = (period: string, xs: MergeItem[], month: string | null): MergeLine[] => {
    const line = (kind: MergeLine["kind"], platform: string, site: string, ys: MergeItem[]): MergeLine =>
      ({ period, platform, site, kind, sums: ys.length ? sumOf(ys) : null, adNote: month && kind === "site" ? ys[0]?.adNote ?? "" : "" });
    return [
      ...(count > 1 ? [line("total", sites.length > 1 ? "全部" : sites[0].p, "总计", xs)] : []),
      ...sites.flatMap(({ p, sites: ss }) => {
        const ys = xs.filter((x) => x.platform === p);
        return [
          ...(sites.length > 1 && ss.length > 1 ? [line("platform", p, "小计", ys)] : []),
          // 开通前的月份不列；开通后缺数据的月份留一行「-」
          ...ss.flatMap((s) => { const z = ys.filter((x) => x.site === s); return z.length || (month && items.some((x) => x.platform === p && x.site === s && x.ym < month)) ? [line("site", p, s, z)] : []; }),
        ];
      }),
    ];
  };
  if (!count) return [];
  return [
    ...(ms.length > 1 ? block(`${ms[0]}～${ms[ms.length - 1].slice(ms[0].slice(0, 4) === ms[ms.length - 1].slice(0, 4) ? 5 : 0)}`, items.filter((x) => ms.includes(x.ym)), null) : []),
    ...ms.reverse().flatMap((ym) => block(ym, items.filter((x) => x.ym === ym), ym)),
  ];
}

/** 11 格；n = Excel 行号，比率写公式 */
export function mergeCells(s: Sums, n = 1): { v: number | null; f?: string }[] {
  const q = (a: number, b: number, fa: string, fb: string) => ({ v: b ? a / b : null, f: `IF(${fb}=0,"-",${fa}/${fb})` });
  return [
    { v: s.fGmv }, { v: s.fProfit }, q(s.fProfit, s.fGmv, `E${n}`, `D${n}`), q(s.fGmv, s.ad, `D${n}`, `K${n}`),
    { v: s.oGmv }, { v: s.oProfit }, q(s.oProfit, s.oGmv, `I${n}`, `H${n}`), { v: s.ad }, q(s.oGmv, s.ad, `H${n}`, `K${n}`),
    { v: s.orders }, q(s.oGmv, s.orders - s.sample, `H${n}`, `(M${n}-${s.sample})`),
  ];
}
