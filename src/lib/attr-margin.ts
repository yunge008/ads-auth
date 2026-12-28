// 归因结果「预估毛利」：库内汇总（attr_margin_pull）+ 飞书成本 / 费用 → 同事 × 站点 一行。口径与例子见 docs/ATTR_MARGIN.md。
import { computePanel } from "./fin-panel/compute";
import { parseConfig, type PanelConfig } from "./fin-panel/config";
import { SETTLED_ENOUGH } from "./fin-panel/settle";
import { F_SETTLED, type FeishuTables, type SiteMonth } from "./fin-panel/types";

/** 接口入库从 2026-08 开始，更早没有订单明细 */
export const MARGIN_FROM = "2026-08";

/** [商品ID, SKU ID, 商家SKU, SKU名, 仓库, 单, 件, 售价, 发货前没取消的单, 已结算单, 已结算件, 结算额, 财务收入, 财务退款]（本币） */
export type OrderLine = [string, string, string, string, string, number, number, number, number, number, number, number, number, number];
export type OrdersDoc = {
  /** 本月已过的比例（1 = 已过完）；仓储费、税筹是整月金额，没过完按天数折 */
  elapsed: number;
  cur: OrderLine[];
  ref: OrderLine[];
  /** [同事, SKU ID, 商家SKU, SKU名, 仓库, 件] */
  smp: [string, string, string, string, string, number][];
  /** [同事, 样品单, 件, 已结算单, 结算额] */
  smpf: [string, number, number, number, number][];
  ref_smp: [number, number];
  pieces: Record<string, number>;
};
/** [桶, 同事, 角色, 商品ID, 订单, GMV, 花费]（USD） */
export type AdLine = [string, string, string, string, number, number, number];

/** 金额都是 USD；goods = 商品毛利（已扣取消、退款、平台费、佣金、运费、货本），其余为正数成本 */
export type MarginRow = {
  bucket: string; staff: string; role: string; site: string;
  orders: number; goods: number | null; storage: number; tax: number; ad: number;
  sample_orders: number; sample_units: number; sample: number;
};
export type SiteMargin = {
  rows: MarginRow[];
  /** 已结算单 ÷ 发货前没取消的单；≥99% 用实际结算，否则预估 */
  settled: number; actual: boolean;
  /** 仓储费、税筹当月飞书没登记，用最近一个登记月份 */
  storage_est: boolean; tax_est: boolean;
};

type Agg = { n: number; g: number; c: number; nb: number; ns: number; sc: number; S: number; G: number; R: number };
const zero = (): Agg => ({ n: 0, g: 0, c: 0, nb: 0, ns: 0, sc: 0, S: 0, G: 0, R: 0 });
const add = (a: Agg, b: Agg) => { for (const k of Object.keys(a) as (keyof Agg)[]) a[k] += b[k]; return a; };

export type SkuKey = [sku: string, seller: string, name: string, wh: string];
/** 每件成本（RMB）= 产品 + 包装 + 国内操作 + 海外仓头程、操作费；直接复用营收利润表的计算 */
export function unitCosts(site: string, keys: SkuKey[], tables: FeishuTables): Map<string, number> {
  const uniq = [...new Map(keys.map((k) => [k.join("|"), k])).entries()];
  const facts = uniq.map(([, [sku, seller, name, wh]], i) => ({
    site, ym: `k${i}`, refreshed_at: "",
    doc: { orders: { orders: 1, units: 1, sample: 0, cancel: 0, cancel_ship: 0, refund: 0, gmv: 0, nonsample_units: 1, settled_orders: 1 }, lines: [[sku, seller, name, wh, F_SETTLED, 1]], fees: {} },
  })) as SiteMonth[];
  const out = new Map<string, number>();
  for (const r of computePanel(facts, tables).rows) out.set(uniq[Number(r.ym.slice(1))][0], r.f_total + r.s_head + r.s_overs);
  return out;
}

/** 当月没登记 → 最近一个登记过的月份 */
export function feeOf(m: PanelConfig["storage"], month: string, site: string): [number, boolean] {
  const v = m.get(`${month}__${site}`);
  if (v != null) return [v, false];
  const prev = [...m.keys()].filter((k) => k.slice(9) === site && k.slice(0, 7) < month).sort().at(-1);
  return prev ? [m.get(prev)!, true] : [0, false];
}

export function siteMargin(site: string, month: string, orders: OrdersDoc, ads: AdLine[], tables: FeishuTables): SiteMargin {
  const cfg = parseConfig(tables), elapsed = orders.elapsed;
  const fx = cfg.params[site]?.rate ?? 0, cn = cfg.cnRate;
  if (!(fx > 0) || !(cn > 0)) throw new Error(`飞书「默认配置表」没有 ${site} 汇率`);
  const skuOf = (l: OrderLine): SkuKey => [l[1], l[2], l[3], l[4]];
  const smpSku = (l: OrdersDoc["smp"][number]): SkuKey => [l[1], l[2], l[3], l[4]];
  const cost = unitCosts(site, [...orders.cur.map(skuOf), ...orders.ref.map(skuOf), ...orders.smp.map(smpSku)], tables);
  const unit = (k: SkuKey) => (cost.get(k.join("|")) ?? 0) / cn;

  const group = (lines: OrderLine[]) => {
    const by = new Map<string, Agg>();
    for (const l of lines) {
      const c = unit(skuOf(l));
      const a: Agg = { n: l[5], g: l[7] / fx, c: l[6] * c, nb: l[8], ns: l[9], sc: l[10] * c, S: l[11] / fx, G: l[12] / fx, R: l[13] / fx };
      by.set(l[0], add(by.get(l[0]) ?? zero(), a));
    }
    return { by, all: [...by.values()].reduce(add, zero()) };
  };
  const cur = group(orders.cur);
  let ref = group(orders.ref);
  // 参照窗口单太少（如 US）：连本月已结算的一起算
  if (ref.all.n < 30 || ref.all.G <= 0) ref = group([...orders.ref, ...orders.cur.filter((l) => l[9] > 0)]);
  const settled = cur.all.nb > 0 ? cur.all.ns / cur.all.nb : 0;
  const actual = elapsed >= 1 && settled >= SETTLED_ENOUGH;

  // ── 每单商品毛利 ──
  const ratios = (a: Agg) => ({ keep: a.G / a.g, refund: -a.R / a.G, fee: (a.G + a.R - a.S) / a.G, cost: a.c > 0 ? a.sc / a.c : 0 });
  const all = ref.all.G > 0 && ref.all.g > 0 ? ratios(ref.all) : null;
  const perOrder = (pid: string): number | null => {
    const c = cur.by.get(pid), r = ref.by.get(pid);
    if (actual) { const a = c && c.n > 0 ? c : cur.all; return a.n > 0 ? (a.S - a.sc) / a.n : null; }
    if (!all) return null;
    const q = c && c.n >= 5 ? c : r && r.n >= 5 ? r : cur.all.n > 0 ? cur.all : ref.all;
    // 商品自己的取消 / 退款 / 费率，单少的往全站平均靠：n ÷ (n + 100)
    const own = r && r.G > 0 && r.c > 0 && r.g > 0 ? ratios(r) : null;
    const w = own ? r!.n / (r!.n + 100) : 0;
    const mix = (k: keyof typeof all) => (own ? w * own[k] + (1 - w) * all[k] : all[k]);
    return (q.g / q.n) * mix("keep") * (1 - mix("refund") - mix("fee")) - (q.c / q.n) * mix("cost");
  };
  const memo = new Map<string, number | null>();
  const unitProfit = (pid: string) => { if (!memo.has(pid)) memo.set(pid, perOrder(pid)); return memo.get(pid)!; };

  // ── 仓储费、税筹：÷ 店铺全部非样品订单，每单一样多 ──
  const [sto, storage_est] = feeOf(cfg.storage, month, site), [tax, tax_est] = feeOf(cfg.tax, month, site);
  const perStorage = cur.all.n > 0 ? (sto / fx) * elapsed / cur.all.n : 0;
  const perTax = cur.all.n > 0 ? (tax / cn) * elapsed / cur.all.n : 0;

  const rows = new Map<string, MarginRow>();
  const rowOf = (bucket: string, staff: string, role: string) => {
    const k = `${bucket}|${staff}|${role}`;
    let r = rows.get(k);
    if (!r) rows.set(k, (r = { bucket, staff, role, site, orders: 0, goods: 0, storage: 0, tax: 0, ad: 0, sample_orders: 0, sample_units: 0, sample: 0 }));
    return r;
  };
  for (const [bucket, staff, role, pid, o, , c] of ads) {
    const r = rowOf(bucket, staff, role), p = unitProfit(pid);
    r.orders += o; r.ad += c; r.storage += o * perStorage; r.tax += o * perTax;
    r.goods = r.goods == null || p == null ? null : r.goods + o * p;
  }

  // ── 样品：货本 + 运费等；对不上同事的按当月登记发样件数分 ──
  const smp = new Map<string, [number, number, number]>();
  const plus = (s: string, v: [number, number, number]) => { const e = smp.get(s) ?? [0, 0, 0]; smp.set(s, [e[0] + v[0], e[1] + v[1], e[2] + v[2]]); };
  // 没结算的样品单运费等：参照窗口平均；参照太少 → 本月已结算的平均
  const own = orders.smpf.reduce((a, l) => [a[0] + l[3], a[1] + l[4]], [0, 0]);
  const [fn, fs] = orders.ref_smp[0] >= 5 ? orders.ref_smp : own;
  const freight = fn >= 5 ? -fs / fn / fx : 1.5;
  for (const l of orders.smp) plus(l[0], [0, 0, l[5] * unit(smpSku(l))]);
  for (const [s, n, u, ns, S] of orders.smpf) plus(s, [n, u, -S / fx + (n - ns) * freight]);
  const rest = smp.get(""), pieces = Object.entries(orders.pieces), total = pieces.reduce((a, [, p]) => a + p, 0);
  if (rest && total > 0) {
    smp.delete("");
    for (const [s, p] of pieces) plus(s, [rest[0] * p / total, rest[1] * p / total, rest[2] * p / total]);
  }
  for (const [s, [n, u, c]] of smp) { const r = s ? rowOf("STAFF", s, "BD") : rowOf("SAMPLE", "", ""); r.sample_orders += n; r.sample_units += u; r.sample += c; }

  const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
  return {
    settled: r4(settled), actual, storage_est, tax_est,
    rows: [...rows.values()].map((r) => ({ ...r, orders: r4(r.orders), goods: r.goods == null ? null : r4(r.goods), storage: r4(r.storage), tax: r4(r.tax), ad: r4(r.ad), sample_orders: r4(r.sample_orders), sample_units: r4(r.sample_units), sample: r4(r.sample) })),
  };
}
