// 店铺×月份事实 + 飞书配置 → 主汇总行。口径逐条同 finance-order src/pages/summary-page.tsx（按订单创建时间）。
import { computeAllRows, extractMerchantSkuFromName, matchMerchantSku, normalizeMerchantSku, parseTable2, type ProductInfo } from "./spu-match";
import { parseConfig, type PanelConfig } from "./config";
import { F_CANCEL, F_REFUND, F_SAMPLE, F_SETTLED, F_SHIPPED, F_ZERO, type FeeKey, type Fees, type FeishuTables, type FactDoc, type Row, type SiteMonth } from "./types";

export const COUNTRY_ORDER = ["PH", "TH", "VN", "MY", "SG", "JP", "PH2", "PHL", "MX-AR", "MX-NE", "MX-SJ", "BR", "US"];
const rank = (c: string) => { const i = COUNTRY_ORDER.indexOf(c); return i < 0 ? COUNTRY_ORDER.length : i; };
export const sortCountry = (a: string, b: string) => rank(a) - rank(b) || a.localeCompare(b);
export const isMX = (c: string) => c.startsWith("MX-");

// ── 接口字段 → 11 个财务字段 ──
const sum = (doc: FactDoc, paths: string[], prefix = false): number => {
  let s = 0;
  for (const g of Object.values(doc.fees)) for (const [k, v] of Object.entries(g)) if (prefix ? paths.some((p) => k.startsWith(p)) : paths.includes(k)) s += Number(v);
  return Math.round(s * 100) / 100;
};
/** 该站点后台财务表本来就没有的列：显示「-」而不是 0（同 finance-order allowMissingByCountry） */
const NO_COLUMN: Record<string, FeeKey[]> = {
  PH: ["importTax"], PH2: ["importTax"], JP: ["sfpServiceFee"], US: ["sfpServiceFee"],
};
export function feesOf(site: string, doc: FactDoc): Fees {
  const mx = isMX(site);
  if (!Object.keys(doc.fees).length) return {};
  const f: Fees = {
    gmv: sum(doc, ["rev.subtotal_before_discount_amount", "rev.seller_discount_amount"]),
    refund: sum(doc, ["rev.refund_subtotal_before_discount_amount", "rev.seller_discount_refund_amount"]),
    settlement: sum(doc, ["settlement_amount"]),
    // MX「总费用」不含净运费，单独列示
    totalFees: sum(doc, mx ? ["fee_tax_amount"] : ["fee_tax_amount", "shipping_cost_amount"]),
    importTax: sum(doc, ["tax."], true),
    affiliateCommission: sum(doc, ["fee.affiliate_commission_amount"]),
    affiliateAdsCommission: sum(doc, ["fee.affiliate_ads_commission_amount", "fee.tap_shop_ads_commission"]),
    affiliatePartnerCommission: sum(doc, ["fee.affiliate_partner_commission_amount"]),
    // PH / PH2 后台「物流服务费」= dynamic_commission_amount，归 SFP；其他站同字段是增长服务费，留在平台费用
    sfpServiceFee: sum(doc, ["PH", "PH2", "PHL"].includes(site) ? ["fee.sfp_service_fee_amount", "fee.dynamic_commission_amount"] : ["fee.sfp_service_fee_amount"]),
    shippingFee: sum(doc, ["shipping_cost_amount"]),
    platformCompensation: sum(doc, ["adjustment_amount"]),
  };
  for (const k of NO_COLUMN[site] ?? []) if (!f[k]) delete f[k];
  return f;
}
const expense = (v: number | undefined) => (v == null ? 0 : v > 0 ? -v : v);
/** 平台费用 = 总费用 − 其余单列费用；对月合计算，不逐行算 */
export function platformFee(f: Fees, site: string): number | undefined {
  if (f.totalFees == null) return undefined;
  return expense(f.totalFees) - expense(f.importTax) - expense(f.affiliateCommission) - expense(f.affiliateAdsCommission)
    - expense(f.affiliatePartnerCommission) - expense(f.sfpServiceFee) - (isMX(site) ? 0 : expense(f.shippingFee));
}
/** 8 项平台费用合计（本币）= 回写 Q:X 之和 */
export const feeTotal = (f: Fees, site: string): number =>
  [platformFee(f, site), f.importTax, f.affiliateCommission, f.affiliateAdsCommission, f.affiliatePartnerCommission, f.sfpServiceFee, f.shippingFee, f.platformCompensation]
    .reduce<number>((s, v) => s + (v ?? 0), 0);

// ── 仓库 ──
const FIXED_DOMESTIC = ["the chinese mainland pickup warehouse", "artphro国内仓"];
export const normWh = (v: string) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
export const isFixedDomestic = (wh: string) => FIXED_DOMESTIC.includes(normWh(wh));
export const whHit = (wh: string, keywords: string[]) => {
  const w = (wh || "").trim().toLowerCase();
  return !!w && keywords.some((k) => w.includes(k.trim().toLowerCase()));
};

// ── 刻字（定制）SKU ──
const NOT_CUSTOM_NUM = ["170", "226", "340", "418", "1062", "169"];
const NOT_CUSTOM_SKU = new Set(["AR333-B21K", "AR333-A21K", "AR306-B21K", "AR306-A21K"]);
export function isCustomSku(sku: string): boolean {
  const u = sku.toUpperCase();
  return /^(AR|NE)\d/.test(u) && !NOT_CUSTOM_NUM.some((n) => u.includes(n)) && !NOT_CUSTOM_SKU.has(u) && u.includes("K");
}

export type PanelIssues = {
  /** 财务销售行里 SKU 匹配表查不到的 SKU（按 AR000 计成本） */
  missingSku: Array<{ country: string; ym: string; skuId: string; sellerSku: string; units: number }>;
  /** 匹配到了但成本为 0 的 SKU */
  zeroCost: Array<{ country: string; ym: string; skuId: string; sellerSku: string; units: number }>;
  blankCost: string[];
  /** 「月份 站点」：飞书广告费没填或当月全是 0，接口也没有花费 */
  noAd: string[];
  /** 「月份 站点」：飞书没登记，用 BC 接口花费预估 */
  estAd: string[];
};
export type PanelResult = { rows: Row[]; config: PanelConfig; issues: PanelIssues };

type Cost = { cost: number; spus: string[]; known: boolean };

/** adBc：「月份__站点」→ BC 接口 GMV Max 花费（USD），只在飞书广告费没填、或当月各站点全是 0 时用 */
export function computePanel(facts: SiteMonth[], tables: FeishuTables, adBc: Record<string, number> = {}): PanelResult {
  const cfg = parseConfig(tables);
  const products = cfg.products;
  const bySpu = new Map<string, ProductInfo>(products.map((p) => [p.spu.toUpperCase(), p]));
  const ar000 = bySpu.get("AR000")?.cost ?? 0;
  const skuMap = new Map(computeAllRows(parseTable2(tables.skuMap), products).map((r) => [r.skuId, r]));
  const cache = new Map<string, Cost>();
  const costOf = (skuId: string, sellerSku: string, skuName: string): Cost => {
    const key = `${skuId}|${sellerSku}|${skuName}`;
    let c = cache.get(key);
    if (c) return c;
    const hit = skuMap.get(skuId);
    if (hit) c = { cost: hit.cost, spus: hit.spus, known: true };
    else {
      const merchant = normalizeMerchantSku(sellerSku || skuName || skuId) || extractMerchantSkuFromName(skuName || sellerSku, products);
      const spus = merchant ? matchMerchantSku(merchant, products).spus : [];
      c = { cost: spus.reduce((s, x) => s + (bySpu.get(x.toUpperCase())?.cost ?? 0), 0), spus, known: false };
    }
    cache.set(key, c);
    return c;
  };
  const hasPack = (spus: string[]) => spus.some((s) => cfg.packSpus.has(s.toUpperCase()));

  const issues: PanelIssues = { missingSku: [], zeroCost: [], blankCost: cfg.blankCost, noAd: [], estAd: [] };
  const monthAd = new Map<string, number>();
  for (const [k, v] of cfg.adCost) { const m = k.split("__")[0]; monthAd.set(m, (monthAd.get(m) ?? 0) + v); }
  const rows: Row[] = [];
  for (const { site, ym, doc } of facts) {
    const p = cfg.params[site];
    const o = doc.orders;
    if (!o.orders && !Object.keys(doc.fees).length) continue;
    const base = o.orders - o.sample;
    const r: Row = {
      country: site, ym,
      o_orders: o.orders, o_units: o.units, o_gmv: Number(o.gmv), o_avg: base > 0 ? o.gmv / base : 0,
      o_effective: base > 0 ? o.gmv * (1 - o.cancel / base - o.refund / base) : 0,
      o_productOp: 0, o_head: 0, o_overs: 0, o_costAll: 0, o_settleBase: o.settle_base ?? o.orders - o.cancel + o.cancel_ship, o_nonSampleUnits: o.nonsample_units, o_customUnits: 0, o_sample: o.sample,
      o_cancel: o.cancel, o_cancelRate: base > 0 ? o.cancel / base : 0, o_cancelShip: o.cancel_ship,
      o_refund: o.refund, o_refundRate: base > 0 ? o.refund / base : 0, o_localRate: 0, o_byWh: {},
      f_orders: o.settled_orders, f_units: 0, f_product: 0, f_pkg: 0, f_op: 0, f_total: 0, f_avg: 0,
      s_head: 0, s_overs: 0, s_oversUnits: 0,
      fees: feesOf(site, doc), rate: p?.rate ?? 0, cnRate: cfg.cnRate,
      adCost: cfg.adCost.get(`${ym}__${site}`), storageLocal: cfg.storage.get(`${ym}__${site}`), taxRmb: cfg.tax.get(`${ym}__${site}`),
    };
    if (r.adCost == null || !monthAd.get(ym)) {
      const est = adBc[`${ym}__${site}`];
      if (est != null) { r.adCost = est; r.adEst = true; issues.estAd.push(`${ym} ${site}`); }
      else if (o.orders) issues.noAd.push(`${ym} ${site}`);
    }
    let localAll = 0, localOvers = 0;
    const seen = new Map<string, { sellerSku: string; units: number; zero: boolean }>();
    for (const [skuId, sellerSku, skuName, wh, flags, qty] of doc.lines) {
      const canc = !!(flags & F_CANCEL), shipped = !!(flags & F_SHIPPED), sample = !!(flags & F_SAMPLE);
      const overs = !!p && whHit(wh, p.oversWh);
      const c = costOf(skuId, sellerSku, skuName);
      const finUnit = (c.known ? c.cost : ar000) + (c.known && hasPack(c.spus) ? 0 : (p?.pkgCost ?? 0)) + (p?.domesticFee ?? 0);
      r.o_costAll += (finUnit + (overs ? p.headRmb + p.oversFee : 0)) * qty;
      if (!(flags & F_ZERO) && isCustomSku(sellerSku)) r.o_customUnits += qty;
      // 订单侧成本：正常、退货、发货后取消、样品；只排除发货前取消
      if (!canc || shipped || flags & F_REFUND) {
        r.o_productOp += c.cost * qty + (hasPack(c.spus) ? 0 : (p?.pkgCost ?? 0) * qty) + (p?.domesticFee ?? 0) * qty;
        if (overs) { r.o_head += p.headRmb * qty; r.o_overs += p.oversFee * qty; }
      }
      if (!canc || shipped) {
        const w = wh || "未知";
        r.o_byWh[w] = (r.o_byWh[w] ?? 0) + qty;
        if (!sample) { localAll += qty; if (overs) localOvers += qty; }
      }
      // 财务侧成本：财务销售行；匹配表没有的 SKU 按 AR000
      if (flags & F_SETTLED) {
        r.f_units += qty;
        r.f_product += (c.known ? c.cost : ar000) * qty;
        r.f_pkg += c.known && hasPack(c.spus) ? 0 : (p?.pkgCost ?? 0) * qty;
        r.f_op += (p?.domesticFee ?? 0) * qty;
        if (overs) { r.s_oversUnits += qty; r.s_head += p.headRmb * qty; r.s_overs += p.oversFee * qty; }
        if (!c.known || c.cost === 0) {
          const e = seen.get(skuId) ?? { sellerSku, units: 0, zero: c.known };
          e.units += qty;
          seen.set(skuId, e);
        }
      }
    }
    for (const [skuId, e] of seen) (e.zero ? issues.zeroCost : issues.missingSku).push({ country: site, ym, skuId, sellerSku: e.sellerSku, units: e.units });
    r.o_localRate = localAll > 0 ? localOvers / localAll : 0;
    r.f_total = r.f_product + r.f_pkg + r.f_op;
    r.f_avg = r.f_units > 0 ? r.f_total / r.f_units : 0;
    rows.push(r);
  }
  rows.sort((a, b) => b.ym.localeCompare(a.ym) || sortCountry(a.country, b.country));
  return { rows, config: cfg, issues };
}

// ── 汇总金额（USD）：与回写 G / Z 列公式同口径 ──
export type Money = {
  gmv: number; refund: number; settlement: number; platform: number; storage?: number; tax?: number; ad: number;
  financeProfit?: number; orderGmv: number; effective: number; orderProfit?: number;
  /** 仓储费 + 税筹 − 广告费 + 返点 */
  extra: number;
};
export function moneyOf(r: Row): Money {
  const usd = (v: number | undefined) => (v != null && r.rate > 0 ? v / r.rate : 0);
  const rmb = (v: number) => (r.cnRate > 0 ? v / r.cnRate : 0);
  const storage = r.storageLocal == null || r.rate <= 0 ? undefined : -r.storageLocal / r.rate;
  const tax = r.taxRmb == null ? undefined : -rmb(r.taxRmb);
  const ad = r.adCost ?? 0;
  const extra = (storage ?? 0) + (tax ?? 0) - ad + ad * 0.045;
  return {
    extra, gmv: usd(r.fees.gmv), refund: usd(r.fees.refund), settlement: usd(r.fees.settlement), platform: usd(feeTotal(r.fees, r.country)), storage, tax, ad,
    financeProfit: r.fees.gmv == null || r.fees.settlement == null ? undefined
      : usd(r.fees.settlement) - rmb(r.f_total + r.s_head + r.s_overs) + extra,
    orderGmv: usd(r.o_gmv), effective: usd(r.o_effective),
    orderProfit: r.o_effective > 0 ? usd(r.o_effective) - rmb(r.o_productOp + r.o_head + r.o_overs) + usd(feeTotal(r.fees, r.country)) + extra : undefined,
  };
}
