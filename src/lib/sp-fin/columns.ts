// 月度汇总列定义：列字母与分组同飞书「月度汇总」A:CM；key 是导出、接口用的稳定字段名
import { subRow, type SpPanel, type SpRow, type Transit } from "./compute";
import type { Cells, SpLock, SpSite } from "./types";

export type Fmt = "money" | "int" | "pct" | "x2" | "rate";
export type SpCol = { col: string; key: string; label: string; unit: "" | "USD" | "本币" | "RMB" | "本币/USD"; group: string; fmt: Fmt; /** 副行格式；没有 = 副行不显示 */ sub?: Fmt; help?: string[] };

const HELP: Record<string, string[]> = {
  D: ["毛利额（充值时间）− GMV"],
  E: ["回款 + 损失赔偿 − 成本", "广告费按充值扣款算"],
  G: ["毛利额（充值时间）− 实际广告费 + 财务广告金"],
  M: ["整月每天都上传了日费用 → 用日费用合计", "否则用飞书「SP广告费实际消耗」月费用", "两边都有时，悬停金额看另一边的数"],
  N: ["−（广告自动充值 + 调整里的 Paid Ads Service）"],
  BB: ["按结算周期自然日摊到每个月", "周期 = 上一份拨款日 + 1 ～ 本次拨款日"],
  BC: ["调整场景 = Paid Ads Service"],
  BF: ["主行：商品小计 − 卖家券，含取消、退款，不含没付款的单", "副行：再去掉发货前取消"],
  BH: ["主行含在途订单的预估费用和成本", "副行：去掉发货前取消、财务退款、发货后取消且未结算"],
  BK: ["不含没付款的单：已取消或待付款 + 没有付款时间 + 不是货到付款", "PH 订单表没有付款方式列：只去掉系统因没收到付款取消的单"],
  BM: ["订单状态不含取消"],
  BV: ["已发货；SKU 以 -K / -2K 结尾，或变体名写明刻字"],
  BZ: ["已结算且已发货的件数 ×（产品 + 包装 + 操作费）+ 海外仓", "没锁定的月份用商品信息表最新成本；锁定时成本一起存"],
  CC: ["0.5 RMB/件"], CD: ["PH 1.2、TH 1.15 RMB × Full + 3PF 件数"],
  CK: ["（已结算已发货件数 − 未匹配件数）÷ 已发货件数"],
  CL: ["订单拨款本币 ÷ 按各结算文件汇率折的 USD"],
  tP: ["订单表实际费用 − 预估运费 × 校准比 + 未覆盖费率 × 在途商品小计 + 跨境税率 × 在途跨境商品小计"],
  tR: ["未结算且不是发货前取消"], tJ: ["财务卖家支付运费 ÷ 订单表预估运费（已结算订单）"],
};
type Raw = [string, string, string, SpCol["unit"], Fmt, (Fmt | "")?];
const G = (group: string, rows: Raw[]): SpCol[] => rows.map(([col, key, label, unit, fmt, sub]) => ({ col, key, label, unit, group, fmt, sub: sub || undefined, help: HELP[col] }));

export const SP_COLS: SpCol[] = [
  ...G("总览", [["C", "gmv", "GMV", "USD", "money"], ["D", "total_cost", "总成本", "USD", "money", "pct"], ["E", "profit_topup", "毛利额（充值时间）", "USD", "money", "pct"], ["F", "margin_topup", "毛利率（充值时间）", "", "pct"], ["G", "profit", "毛利额（使用时间）", "USD", "money", "pct"], ["H", "margin", "毛利率（使用时间）", "", "pct"], ["I", "roi", "ROI", "", "x2"]]),
  ...G("财务表", [["J", "fin_gmv", "财务GMV", "USD", "money", "pct"], ["K", "fin_received", "财务实际回款", "USD", "money", "pct"], ["L", "fin_aov", "财务客单价", "USD", "x2"], ["M", "ad_spend", "实际广告费", "USD", "money", "pct"], ["N", "ad_credit", "财务广告金", "USD", "money", "pct"], ["O", "fin_orders", "财务订单量", "", "int"], ["P", "payout", "拨款金额", "USD", "money", "pct"]]),
  ...G("商品小计", [["Q", "subtotal", "商品小计", "USD", "money", "pct"], ["R", "list_price", "商品原价", "本币", "money", "pct"], ["S", "item_discount", "商品折扣", "本币", "money", "pct"], ["T", "refund", "退款金额", "本币", "money", "pct"]]),
  ...G("优惠券及回扣", [["U", "vouchers", "优惠券及回扣", "USD", "money", "pct"], ["V", "shopee_rebate", "Shopee回扣", "本币", "money", "pct"], ["W", "seller_voucher", "卖家优惠券", "本币", "money", "pct"], ["X", "seller_cofund_voucher", "卖家合资优惠券", "本币", "money", "pct"], ["Y", "seller_coin", "卖家 Shopee 币回扣", "本币", "money", "pct"], ["Z", "seller_cofund_coin", "卖家合资 Shopee 币回扣", "本币", "money", "pct"]]),
  ...G("跨境物流", [["AA", "logistics", "跨境物流成本", "USD", "money", "pct"], ["AB", "buyer_shipping", "买家支付运费", "本币", "money", "pct"], ["AC", "shipping_discount", "运费折扣", "本币", "money", "pct"], ["AD", "shopee_shipping_subsidy", "Shopee运费补贴", "本币", "money", "pct"], ["AE", "seller_shipping", "卖家支付运费", "本币", "money", "pct"], ["AF", "return_shipping", "退货运费", "本币", "money", "pct"], ["AG", "shipping_insurance_saving", "运费险节省", "本币", "money", "pct"], ["AH", "return_to_seller_shipping", "退货给卖家运费", "本币", "money", "pct"], ["AI", "free_return_fail_fee", "免退服务费·派送失败", "本币", "money", "pct"], ["AJ", "free_return_refund_fee", "免退服务费·退货退款", "本币", "money", "pct"]]),
  ...G("费用与收费", [["AK", "fees", "费用与收费", "USD", "money", "pct"], ["AL", "affiliate_commission", "联盟营销佣金", "本币", "money", "pct"], ["AM", "commission", "佣金", "本币", "money", "pct"], ["AN", "service_fee", "服务费", "本币", "money", "pct"], ["AO", "service_infrastructure", "其中 CB Infrastructure", "本币", "money", "pct"], ["AP", "service_platform_shipping", "其中 CB Platform Shipping", "本币", "money", "pct"], ["AQ", "service_growth_support", "其中 CB Growth Support", "本币", "money", "pct"], ["AR", "platform_infrastructure", "平台基础设施费", "本币", "money", "pct"], ["AS", "insurance_service", "运费险服务费", "本币", "money", "pct"], ["AT", "transaction_fee", "交易手续费", "本币", "money", "pct"], ["AU", "tax", "税", "本币", "money", "pct"], ["AV", "customs", "关税", "本币", "money", "pct"], ["AW", "vat", "VAT", "本币", "money", "pct"], ["AX", "import_duty", "Import Duty", "本币", "money", "pct"], ["AY", "tech_support", "技术支持费", "本币", "money", "pct"], ["AZ", "ad_auto_topup", "广告自动充值", "本币", "money", "pct"], ["BA", "fbs_fee", "FBS Fee", "本币", "money", "pct"]]),
  ...G("调整", [["BB", "adjustment", "调整金额", "USD", "money", "pct"], ["BC", "adjustment_ads", "其中 广告费", "本币", "money", "pct"], ["BD", "adjustment_other", "其中 其他", "本币", "money", "pct"], ["BE", "loss_compensation", "损失赔偿", "本币", "money", "pct"]]),
  ...G("订单表", [["BF", "order_gmv", "订单GMV", "USD", "money", "money"], ["BG", "order_gmv_local", "订单GMV", "本币", "money", "money"], ["BH", "order_profit", "订单毛利额", "USD", "money", "money"], ["BI", "order_margin", "订单毛利率", "", "pct", "pct"], ["BJ", "order_roi", "订单ROI", "", "x2"], ["BK", "orders", "总订单量", "", "int"], ["BL", "units", "总件数", "", "int"], ["BM", "units_not_cancelled", "非取消件数", "", "int", "pct"], ["BN", "units_per_order", "件单比", "", "x2"],
    ["BO", "cb_orders", "跨境发 订单", "", "int", "pct"], ["BP", "cb_units", "跨境发 件数", "", "int", "pct"], ["BQ", "full_orders", "Full 订单", "", "int", "pct"], ["BR", "full_units", "Full 件数", "", "int", "pct"], ["BS", "tpf_orders", "3PF 订单", "", "int", "pct"], ["BT", "tpf_units", "3PF 件数", "", "int", "pct"], ["BU", "local_rate", "本地履约率", "", "pct"], ["BV", "engraved_units", "刻字件数", "", "int", "pct"], ["BW", "cancelled_orders", "取消订单", "", "int", "pct"], ["BX", "cancelled_after_ship", "发货后取消", "", "int", "pct"], ["BY", "return_orders", "退货订单", "", "int", "pct"]]),
  ...G("成本项", [["BZ", "cost", "成本", "USD", "money", "pct"], ["CA", "cost_product", "产品成本", "RMB", "money", "pct"], ["CB", "cost_package", "包装成本", "RMB", "money", "pct"], ["CC", "cost_operation", "操作费", "RMB", "money", "pct"], ["CD", "cost_overseas", "海外仓", "RMB", "money", "pct"], ["CE", "cost_per_unit", "件均成本", "RMB", "x2"], ["CF", "settled_orders", "已结算订单", "", "int", "pct"], ["CG", "settled_units", "已结算已发货件数", "", "int", "pct"], ["CH", "settled_full_units", "其中 Full", "", "int", "pct"], ["CI", "settled_tpf_units", "其中 3PF", "", "int", "pct"], ["CJ", "unmatched_units", "成本未匹配件数", "", "int", "pct"], ["CK", "coverage", "数据覆盖率", "", "pct"]]),
  ...G("汇率", [["CL", "settle_rate", "结算汇率", "本币/USD", "rate"], ["CM", "rmb_per_usd", "RMB/USD", "", "rate"]]),
];
/** 在途估算：未结算且没取消的订单 */
export const TRANSIT_COLS: SpCol[] = G("在途估算", [["tC", "transit_orders", "在途订单", "", "int"], ["tD", "transit_gmv", "在途GMV", "本币", "money"], ["tP", "transit_fees", "预估费用", "本币", "money"], ["tQ", "transit_fees_usd", "预估费用", "USD", "money"], ["tR", "transit_cost", "未结算订单成本", "RMB", "money"], ["tS", "transit_cost_usd", "未结算订单成本", "USD", "money"], ["tJ", "transit_shipping_ratio", "运费校准比", "", "x2"], ["tM", "transit_uncovered_rate", "未覆盖费率", "", "pct"], ["tO", "transit_tax_rate", "跨境税率", "", "pct"], ["tT", "cancel_before_ship", "发货前取消GMV", "本币", "money"], ["tU", "cancel_after_ship_unsettled", "发货后取消未结算GMV", "本币", "money"]]);
export const ALL_COLS = [...SP_COLS, ...TRANSIT_COLS];
export const GROUPS = [...new Set(ALL_COLS.map((c) => c.group))];

/** 页面一行 = 一个站点月：锁定的显示锁定值，没锁定的显示当前计算值 */
export type ViewRow = { site: SpSite; ym: string; m: Cells; s: Cells; row?: SpRow; lock?: SpLock; diffs: Diff[] };
export type Diff = { col: SpCol; sub: boolean; locked: number | null; now: number | null };
const TOL: Record<Fmt, number> = { money: 0.02, int: 0.5, pct: 1e-5, x2: 0.005, rate: 1e-4 };

export function viewRows(panel: SpPanel, locks: SpLock[]): ViewRow[] {
  const by = new Map(panel.rows.map((r) => [`${r.site}|${r.ym}`, r])), lk = new Map(locks.map((l) => [`${l.site}|${l.ym}`, l]));
  return [...new Set([...by.keys(), ...lk.keys()])].sort().map((k) => {
    const row = by.get(k), lock = lk.get(k), [site, ym] = k.split("|") as [SpSite, string];
    const src = lock?.result ?? row!;
    const diffs = lock && row ? SP_COLS.flatMap((col) => [false, true].flatMap((sub): Diff[] => {
      if (sub && !col.sub) return [];
      const locked = (sub ? lock.result.s : lock.result.m)[col.col] ?? null, now = (sub ? row.s : row.m)[col.col] ?? null, t = TOL[sub ? col.sub! : col.fmt];
      // 飞书「-」「暂估」和空副行没有数可比
      return locked == null || (now ?? 0) === locked || Math.abs((now ?? 0) - locked) <= t ? [] : [{ col, sub, locked, now }];
    })) : [];
    // 飞书副行有些格是空的，用锁定主行按同一公式补
    const s = lock?.source === "feishu" ? { ...subRow(src.m), ...Object.fromEntries(Object.entries(src.s).filter(([, v]) => v != null)) } : src.s;
    return { site, ym, m: src.m, s, row, lock, diffs };
  });
}
export const valueOf = (r: ViewRow, c: SpCol, sub = false): number | null | undefined => (c.col.startsWith("t") ? (sub ? undefined : r.row?.transit[c.col.slice(1) as keyof Transit]) : (sub ? r.s : r.m)[c.col]);

const nf = (v: number, d: number) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
/** 金额取整，小于 1 留 2 位；没有数显示 - */
export function show(v: number | null | undefined, f: Fmt): string {
  if (v == null || !Number.isFinite(v)) return "-";
  if (f === "pct") return `${nf(v * 100, 2)}%`;
  if (f === "x2") return nf(v, 2);
  if (f === "rate") return nf(v, 4);
  return f === "money" && v !== 0 && Math.abs(v) < 1 ? nf(v, 2) : nf(v, 0);
}
export const exact = (v: number | null | undefined, f: Fmt) => (v == null || f !== "money" ? undefined : nf(v, 2));

// ── 复制用汇总 ──
export type CopyRow = { label: string; site: SpSite; ytd: boolean; v: (number | null)[] };
export const COPY_HEAD = ["月份", "平台", "站点", "GMV（美金）", "毛利（美金）", "毛利率", "ROI", "GMV（美金）", "毛利（美金）", "毛利率", "广告费（美金）", "ROI", "订单量", "客单价（美金）"];
export const COPY_FMT: Fmt[] = ["money", "money", "pct", "x2", "money", "money", "pct", "money", "x2", "int", "x2"];
/** 全年至今（所选年份已有月份合计）+ 逐月；比率只用本行算 */
export function copyRows(rows: ViewRow[], year: string): CopyRow[] {
  const on = rows.filter((r) => r.ym.startsWith(year)), sites = [...new Set(on.map((r) => r.site))].sort();
  const line = (label: string, site: SpSite, ytd: boolean, xs: ViewRow[]): CopyRow => {
    const [d, e, h, i, k, m] = ["C", "G", "BF", "BH", "M", "BK"].map((c) => xs.reduce((a, r) => a + (r.m[c] ?? 0), 0)), q = (a: number, b: number) => (b ? a / b : null);
    return { label, site, ytd, v: [d, e, q(e, d), q(d, k), h, i, q(i, h), k, q(h, k), m, q(h, m)] };
  };
  return [
    ...sites.map((s) => line("全年至今", s, true, on.filter((r) => r.site === s))),
    ...[...new Set(on.map((r) => r.ym))].sort().flatMap((ym) => sites.flatMap((s) => { const x = on.filter((r) => r.site === s && r.ym === ym); return x.length ? [line(ym, s, false, x)] : []; })),
  ];
}
export const copyText = (rows: CopyRow[]) => [COPY_HEAD, ...rows.map((r) => [r.label, "SP", r.site, ...r.v.map((v, i) => (v == null ? "" : COPY_FMT[i] === "pct" ? `${(v * 100).toFixed(2)}%` : COPY_FMT[i] === "x2" ? v.toFixed(2) : String(Math.round(v))))])].map((r) => r.join("\t")).join("\n");
