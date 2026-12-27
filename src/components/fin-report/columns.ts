// 主汇总表列定义：每格两行（主值 + 占比 / 本币）。先把行折成可相加的 Agg，合计行与明细行用同一套算法。
import { moneyOf, platformFee } from "@/lib/fin-panel/compute";
import { forecastOf } from "@/lib/fin-panel/forecast";
import { rowMissing, type FeeName } from "@/lib/fin-panel/fees";
import type { FeeKey, Row } from "@/lib/fin-panel/types";
import { NOTE } from "./notes";

type N = number | undefined;
export type Agg = {
  n: number; adEst: boolean; storageEst: boolean; taxEst: boolean;
  /** 往月飞书还没填的费用；合计行不标 */
  miss: FeeName[];
  /** 没有推算的行 = 实际值，合计才能相加 */
  fcast: boolean; fcGmv: N; fcProfit: N;
  gmv: N; refund: N; settlement: N; ad: N; financeProfit: N; productOp: number; head: number; overs: number; storage: N; taxRmb: N; costUsd: (rmb: number) => number;
  fees: Partial<Record<FeeKey | "platform", number>>;
  sGmv: number; sLocal: N; effective: number; orderProfit: N; orders: number; units: number; custom: number; nonSample: number; sample: number; cancel: number; cancelShip: number; refundOrders: number;
  localRate: N; rate: N; byWh: Record<string, number>; whAll: number;
  fOrders: number; fUnits: number; fProduct: number; fPkg: number; fOp: number;
};
const FEE_KEYS: FeeKey[] = ["importTax", "affiliateCommission", "affiliateAdsCommission", "affiliatePartnerCommission", "sfpServiceFee", "shippingFee", "platformCompensation"];

/** ref：参照月的同站点行；只给没结算完的月份传 */
export function aggOf(r: Row, ref?: Row): Agg {
  const m = moneyOf(r);
  const fc = forecastOf(r, ref, m.extra);
  const usd = (v: N) => (v == null || !(r.rate > 0) ? undefined : v / r.rate);
  const fees: Agg["fees"] = { platform: usd(platformFee(r.fees, r.country)) };
  for (const k of FEE_KEYS) fees[k] = usd(r.fees[k]);
  return {
    n: 1, adEst: !!r.adEst, storageEst: !!r.storageEst, taxEst: !!r.taxEst, miss: rowMissing(r, Date.now()), fcast: !!fc, fcGmv: fc?.gmv ?? m.gmv, fcProfit: fc?.profit ?? m.financeProfit, gmv: usd(r.fees.gmv), refund: usd(r.fees.refund), settlement: usd(r.fees.settlement), ad: r.adCost, financeProfit: m.financeProfit,
    productOp: -r.f_total, head: -r.s_head, overs: -r.s_overs, storage: m.storage, taxRmb: r.taxRmb == null ? undefined : -r.taxRmb, costUsd: (v) => (r.cnRate ? v / r.cnRate : 0), fees,
    sGmv: m.orderGmv, sLocal: r.o_gmv, effective: m.effective, orderProfit: m.orderProfit, orders: r.o_orders, units: r.o_units, custom: r.o_customUnits, nonSample: r.o_nonSampleUnits,
    sample: r.o_sample, cancel: r.o_cancel, cancelShip: r.o_cancelShip, refundOrders: r.o_refund, localRate: r.o_localRate, rate: r.rate,
    byWh: r.o_byWh, whAll: Object.values(r.o_byWh).reduce((a, b) => a + b, 0),
    fOrders: r.f_orders, fUnits: r.f_units, fProduct: r.f_product, fPkg: r.f_pkg, fOp: r.f_op,
  };
}

const add = (a: N, b: N): N => (a == null ? b : b == null ? a : a + b);
export function sumAgg(list: Agg[]): Agg | null {
  if (!list.length) return null;
  const s: Agg = { ...list[0], fees: { ...list[0].fees }, byWh: { ...list[0].byWh } };
  for (const x of list.slice(1)) {
    s.adEst ||= x.adEst;
    s.storageEst ||= x.storageEst;
    s.taxEst ||= x.taxEst;
    s.fcast ||= x.fcast;
    for (const k of ["n", "fcGmv", "fcProfit", "gmv", "refund", "settlement", "ad", "financeProfit", "productOp", "head", "overs", "storage", "taxRmb", "sGmv", "effective", "orderProfit", "orders", "units", "custom", "nonSample", "sample",
      "cancel", "cancelShip", "refundOrders", "whAll", "fOrders", "fUnits", "fProduct", "fPkg", "fOp"] as const) (s as Record<string, unknown>)[k] = add(s[k] as N, x[k] as N);
    for (const k of Object.keys(x.fees) as (keyof Agg["fees"])[]) s.fees[k] = add(s.fees[k], x.fees[k]);
    for (const [w, u] of Object.entries(x.byWh)) s.byWh[w] = (s.byWh[w] ?? 0) + u;
  }
  // 各站点本币、汇率不同，合计行不显示本币与本地履约率
  if (list.length > 1) { s.miss = []; s.sLocal = undefined; s.localRate = undefined; s.rate = undefined; }
  return s;
}

export const nf = (v: number, d: number) => (Math.abs(v) < 0.5 / 10 ** d ? 0 : v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
export const show = (v: N, d = 2) => (v == null || !Number.isFinite(v) ? "-" : nf(v, d));
/** 金额：整数；绝对值小于 1 才留 2 位 */
export const amt = (v: number) => nf(v, Math.abs(v) >= 0.005 && Math.abs(v) < 1 ? 2 : 0);
/** 客单价、件均等单价：2 位；上千的本币（VN）小数没有意义，取整 */
export const unit = (v: number) => nf(v, Math.abs(v) < 1000 ? 2 : 0);
const money = (v: N) => (v == null || !Number.isFinite(v) ? "-" : amt(v));
const each = (v: N) => (v == null || !Number.isFinite(v) ? "-" : unit(v));
export const pct = (a: N, b: N, d = 2) => (a == null || !b ? "-" : `${nf((a / b) * 100, d)}%`);

export type Col = { key: string; group: 1 | 2 | 3; label: string; unit: string; main: (a: Agg) => string; sub?: (a: Agg) => string; help?: string[]; bad?: (a: Agg) => boolean;
  /** 取整的金额列：悬停看 2 位小数 */
  full?: (a: Agg) => string;
  /** 飞书没填这项费用时显示「飞书缺失」 */
  miss?: FeeName };

const usdCol = (key: string, label: string, f: (a: Agg) => N, help?: string[]): Col =>
  ({ key, group: 1, label, unit: "USD/占比", main: (a) => money(f(a)), full: (a) => show(f(a)), sub: (a) => pct(f(a), a.gmv), help });
const rmbCol = (key: string, label: string, f: (a: Agg) => N, group: 1 | 3, help?: string[]): Col =>
  ({ key, group, label, unit: "RMB/占比", main: (a) => money(f(a)), full: (a) => show(f(a)), sub: (a) => { const v = f(a); return v == null ? "-" : pct(a.costUsd(v), a.gmv); }, help });
const cnt = (key: string, label: string, unit: string, f: (a: Agg) => number, sub?: (a: Agg) => string, help?: string[]): Col =>
  ({ key, group: 2, label, unit, main: (a) => show(f(a), 0), sub, help });
const est = (on: boolean, text: string) => `${on ? "预估 " : ""}${text}`;
const base = (a: Agg) => a.orders - a.sample;

/** ref：参照月；有值才出「预估毛利」列。daily：按日表 */
export function summaryColumns(warehouses: string[], ref?: string, daily = false): Col[] {
  return [
    usdCol("gmv", "财务GMV", (a) => a.gmv, NOTE.fgmv),
    usdCol("refund", "财务退款", (a) => a.refund),
    usdCol("settlement", "财务回款", (a) => a.settlement, ["TikTok 结算金额", "含运费补贴、调整等全部流水"]),
    { ...usdCol("fp", "财务毛利", (a) => a.financeProfit, daily ? NOTE.fprofit : [...NOTE.fprofit, NOTE.noMonthly]), bad: (a) => (a.financeProfit ?? 0) < 0 },
    ...(ref ? [
      { key: "fcp", group: 1, label: "预估毛利", unit: "USD/占比", main: (a) => (a.fcast ? money(a.fcProfit) : "-"), full: (a) => (a.fcast ? show(a.fcProfit) : ""), sub: (a) => (a.fcast ? pct(a.fcProfit, a.fcGmv) : ""), bad: (a) => a.fcast && (a.fcProfit ?? 0) < 0,
        help: [`只算没结算完的月份，取消 / 退款 / 费率取 ${ref} 实际`, "预计GMV = 销售GMV ×（1 − 发货前取消率）", "预计GMV ×（1 − 退款率 − 平台费率）", "− 本月下单商品成本 × 发货比例 − 广告费等", "占比 = ÷ 预计GMV", "SG、US 单量太少，用实际值"] },
    ] satisfies Col[] : []),
    { ...usdCol("ad", "广告费", (a) => a.ad, daily ? NOTE.adDay : NOTE.ad), sub: (a) => est(a.adEst, pct(a.ad, a.gmv)), miss: "广告费" },
    { key: "roi", group: 1, label: "ROI", unit: "GMV÷广告", main: (a) => (a.ad ? show((a.gmv ?? 0) / a.ad) : "-"), help: NOTE.froi },
    rmbCol("productOp", "产品包装+操作", (a) => a.productOp, 1, NOTE.product),
    rmbCol("head", "头程", (a) => a.head, 1, NOTE.head),
    rmbCol("overs", "海外仓代发", (a) => a.overs, 1, NOTE.overs),
    { ...usdCol("storage", "海外仓储费", (a) => a.storage, daily ? NOTE.storageDay : NOTE.storage), sub: (a) => est(a.storageEst, pct(a.storage, a.gmv)), miss: "仓储费" },
    { ...rmbCol("tax", "税筹", (a) => a.taxRmb, 1, daily ? NOTE.taxDay : NOTE.tax), sub: (a) => (a.taxRmb == null ? "-" : est(a.taxEst, pct(a.costUsd(a.taxRmb), a.gmv))), miss: "税筹" },
    usdCol("platform", "平台费用", (a) => a.fees.platform, ["总费用 − 后面单列的各项", "只含已结算订单"]),
    usdCol("importTax", "进口关税", (a) => a.fees.importTax),
    usdCol("aff", "自然流佣金", (a) => a.fees.affiliateCommission),
    usdCol("ads", "广告佣金", (a) => a.fees.affiliateAdsCommission),
    usdCol("partner", "联盟机构佣金", (a) => a.fees.affiliatePartnerCommission),
    usdCol("sfp", "SFP服务费", (a) => a.fees.sfpServiceFee),
    usdCol("ship", "尾程费用", (a) => a.fees.shippingFee),
    usdCol("comp", "平台赔偿", (a) => a.fees.platformCompensation),
    { key: "sGmv", group: 2, label: "销售GMV", unit: "USD/本币", main: (a) => money(a.sGmv), full: (a) => show(a.sGmv), sub: (a) => money(a.sLocal), help: ["折扣前小计 − 商家折扣", "含取消单", NOTE.unpaid] },
    { key: "op", group: 2, label: "订单毛利", unit: "USD/占比", main: (a) => money(a.orderProfit), full: (a) => show(a.orderProfit), sub: (a) => pct(a.orderProfit, a.sGmv), bad: (a) => (a.orderProfit ?? 0) < 0, help: NOTE.oprofit },
    cnt("orders", "订单量", "数量", (a) => a.orders, undefined, ["含取消、样品", NOTE.unpaid]),
    cnt("units", "件数", "数量/件单比", (a) => a.units, (a) => (a.orders ? show(a.units / a.orders) : "-")),
    cnt("custom", "刻字", "件数/占比", (a) => a.custom, (a) => pct(a.custom, a.nonSample)),
    cnt("sample", "样品", "订单/占比", (a) => a.sample, (a) => pct(a.sample, a.orders)),
    cnt("cancel", "总取消", "订单/率", (a) => a.cancel, (a) => pct(a.cancel, base(a)), ["率 = ÷（订单量 − 样品）", NOTE.unpaid]),
    cnt("cancelShip", "发货后取消", "订单/率", (a) => a.cancelShip, (a) => pct(a.cancelShip, base(a))),
    cnt("ret", "退货", "订单/率", (a) => a.refundOrders, (a) => pct(a.refundOrders, base(a)), ["有退货退款记录且未取消"]),
    { key: "aov", group: 2, label: "客单价", unit: "USD/本币", main: (a) => (base(a) > 0 ? show(a.sGmv / base(a)) : "-"), sub: (a) => (a.sLocal != null && base(a) > 0 ? each(a.sLocal / base(a)) : "-") },
    { key: "local", group: 2, label: "本地", unit: "履约率", main: (a) => (a.localRate == null ? "-" : `${nf(a.localRate * 100, 2)}%`), help: ["海外仓发货件数 ÷ 全部发货件数（不含样品）"] },
    ...warehouses.map((w): Col => ({ key: `wh:${w}`, group: 2, label: w, unit: "发货件/占比", main: (a) => (a.byWh[w] ? show(a.byWh[w], 0) : "-"), sub: (a) => (a.byWh[w] ? pct(a.byWh[w], a.whAll) : "") })),
    { key: "fOrders", group: 3, label: "订单量", unit: "数量", main: (a) => show(a.fOrders, 0), help: ["已结算的有效发货订单"] },
    { key: "fUnits", group: 3, label: "件数", unit: "数量/件单比", main: (a) => show(a.fUnits, 0), sub: (a) => (a.fOrders ? show(a.fUnits / a.fOrders) : "-") },
    rmbCol("fProduct", "产品", (a) => a.fProduct, 3, NOTE.product.slice(1)),
    rmbCol("fPkg", "包装", (a) => a.fPkg, 3, ["SKU 自带包装的不计"]),
    rmbCol("fOp", "操作", (a) => a.fOp, 3),
    rmbCol("fTotal", "总成本", (a) => a.fProduct + a.fPkg + a.fOp, 3),
    { key: "fAvg", group: 3, label: "件均", unit: "RMB", main: (a) => (a.fUnits ? show((a.fProduct + a.fPkg + a.fOp) / a.fUnits) : "-") },
  ];
}
