// 「全站点汇总YYYY」TK 部分：每个 国家×月份 一行。口径同 finance-order 回写TK总表：毛利为计算好的 USD 数值，比率写公式。
import { moneyOf } from "./compute";
import type { Row } from "./types";

export type TkRow = {
  ym: string; country: string; financeGmv: number; financeProfit: number; orderGmv: number; orderProfit: number;
  adCost: number; orders: number; sample: number;
};
const n2 = (v: number | undefined) => (v == null || !Number.isFinite(v) ? 0 : Number(v.toFixed(2)));
export function tkRowOf(r: Row): TkRow {
  const m = moneyOf(r);
  return {
    ym: r.ym, country: r.country, financeGmv: n2(m.gmv), financeProfit: n2(m.financeProfit), orderGmv: n2(m.orderGmv), orderProfit: n2(m.orderProfit),
    adCost: n2(m.ad), orders: r.o_orders, sample: r.o_sample,
  };
}
export const TK_HEADERS = ["月份", "平台", "国家", "财务GMV", "财务毛利", "财务毛利率", "财务ROI", "订单GMV", "订单毛利", "订单毛利率", "广告费", "订单ROI", "订单量", "客单价"];
/** D:N 共 11 格；n = 表内行号 */
export function tkCells(t: TkRow, n: number): Array<{ v: number; f?: string }> {
  const q = (a: number, b: number, fa: string, fb: string) => ({ v: b ? a / b : 0, f: `=IF(${fb}=0,0,${fa}/${fb})` });
  return [
    { v: t.financeGmv }, { v: t.financeProfit }, q(t.financeProfit, t.financeGmv, `E${n}`, `D${n}`), q(t.financeGmv, t.adCost, `D${n}`, `K${n}`),
    { v: t.orderGmv }, { v: t.orderProfit }, q(t.orderProfit, t.orderGmv, `I${n}`, `H${n}`),
    { v: t.adCost }, q(t.orderGmv, t.adCost, `H${n}`, `K${n}`), { v: t.orders }, q(t.orderGmv, t.orders - t.sample, `H${n}`, `(M${n}-${t.sample})`),
  ];
}
