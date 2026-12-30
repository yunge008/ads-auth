// Shopee 概览原型（1230.850，负责人 12-30）：给 Shopee Open Platform Go Live 申请截图用。
// 全部是示例数据，固定种子生成，刷新不变；不读库、不调接口、不写飞书。
// 接口拿到后换成 sp-fin 的标准行（docs/SP_FIN.md 第二步），页面只换数据来源。

export const SITES = ["PH", "TH"] as const;
export type Site = (typeof SITES)[number];
export const MONTHS = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"] as const;
export const CURRENCY: Record<Site, string> = { PH: "PHP", TH: "THB" };
/** 示例汇率：1 本币 = x USD */
export const FX: Record<Site, number> = { PH: 0.0172, TH: 0.0293 };

/** 接口分组：页面上每个数字标来源 */
export type Source = "order" | "payment" | "ads" | "product";
export const SOURCE_LABEL: Record<Source, string> = { order: "Order API", payment: "Payment API", ads: "Ads API", product: "Product API" };

export const ENDPOINTS: { source: Source; name: string; use: string; fields: string }[] = [
  { source: "order", name: "v2.order.get_order_list", use: "Orders created in the period", fields: "order_sn, order_status, create_time, update_time" },
  { source: "order", name: "v2.order.get_order_detail", use: "Items, quantity, amount, payment method", fields: "item_list, total_amount, payment_method, cancel_reason, pay_time" },
  { source: "payment", name: "v2.payment.get_escrow_list", use: "Orders released in each payout", fields: "order_sn, escrow_release_time, payout_amount" },
  { source: "payment", name: "v2.payment.get_escrow_detail_batch", use: "Per-order settlement and fee breakdown", fields: "escrow_amount, commission_fee, service_fee, seller_transaction_fee, actual_shipping_fee, seller_return_refund" },
  { source: "payment", name: "v2.payment.get_income_overview", use: "Released vs. pending totals", fields: "released / to-release amount" },
  { source: "ads", name: "v2.ads.get_all_cpc_ads_daily_performance", use: "Shop-level daily ad spend and sales", fields: "expense, impression, clicks, broad_gmv, broad_order" },
  { source: "ads", name: "v2.ads.get_product_campaign_daily_performance", use: "Spend and ROAS by campaign", fields: "campaign_id, expense, broad_gmv, broad_roi" },
  { source: "ads", name: "v2.ads.get_total_balance", use: "Remaining ad credit", fields: "total_balance" },
  { source: "product", name: "v2.product.get_item_base_info / get_model_list", use: "Match SKU to internal product cost", fields: "item_sku, model_sku" },
];

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const seedOf = (...p: (string | number)[]) => [...p.join("|")].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);
const r2 = (v: number) => Math.round(v * 100) / 100;
const daysIn = (ym: string) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).getUTCDate();
/** 当月数据截到 12-29 */
export const DATA_AS_OF = "2026-12-29";
const daysCounted = (ym: string) => (ym === DATA_AS_OF.slice(0, 7) ? +DATA_AS_OF.slice(8) : daysIn(ym));

export type MonthRow = {
  site: Site; ym: string;
  orders: number; units: number; gmv: number;
  completed: number; shipped: number; toShip: number; cancelled: number; returned: number;
  /** 已结算订单数 */
  released: number;
  /** 结算额（已结算 + 待结算的预计结算额） */
  escrow: number; releasedAmount: number;
  commission: number; service: number; transaction: number; shipping: number; refund: number;
  adSpend: number; adGmv: number; adOrders: number; impressions: number; clicks: number;
  cost: number;
};

const BASE: Record<Site, { orders: number; aov: number }> = { PH: { orders: 1850, aov: 11.4 }, TH: { orders: 1260, aov: 13.2 } };
const TREND = [0.86, 0.92, 0.97, 1.04, 1.18, 1.1];

export function monthRow(site: Site, ym: string): MonthRow {
  const r = rng(seedOf(site, ym));
  const i = MONTHS.indexOf(ym as (typeof MONTHS)[number]);
  const part = daysCounted(ym) / daysIn(ym);
  const orders = Math.round(BASE[site].orders * TREND[i] * (0.94 + r() * 0.12) * part);
  const units = Math.round(orders * (1.18 + r() * 0.12));
  const gmv = r2(orders * BASE[site].aov * (0.95 + r() * 0.1));
  const cancelled = Math.round(orders * (0.035 + r() * 0.03));
  const returned = Math.round(orders * (0.012 + r() * 0.012));
  const recent = ym === DATA_AS_OF.slice(0, 7) ? 1 : ym === "2026-11" ? 0.5 : 0;
  const toShip = Math.round(orders * 0.06 * recent);
  const shipped = Math.round(orders * (recent ? 0.34 * recent : 0.004));
  const completed = orders - cancelled - returned - toShip - shipped;
  const valid = gmv * (1 - (cancelled + returned) / orders);
  const commission = -r2(valid * (0.071 + r() * 0.008));
  const service = -r2(valid * (0.055 + r() * 0.01));
  const transaction = -r2(valid * 0.0224);
  const shipping = -r2(valid * (0.038 + r() * 0.012));
  const refund = -r2(gmv * (returned / orders) * 0.9);
  const escrow = r2(valid + commission + service + transaction + shipping);
  const released = Math.round((orders - cancelled) * (recent ? 1 - 0.55 * recent : 1));
  const releasedAmount = r2(escrow * (released / Math.max(1, orders - cancelled)));
  const adSpend = r2(gmv * (0.085 + r() * 0.035));
  const adGmv = r2(adSpend * (4.1 + r() * 1.8));
  const clicks = Math.round(adSpend / (0.045 + r() * 0.02));
  const impressions = Math.round(clicks / (0.018 + r() * 0.008));
  const adOrders = Math.round(adGmv / BASE[site].aov);
  const cost = -r2(units * (1 - (cancelled + returned) / orders) * (3.1 + r() * 0.4));
  return { site, ym, orders, units, gmv, completed, shipped, toShip, cancelled, returned, released, escrow, releasedAmount, commission, service, transaction, shipping, refund, adSpend, adGmv, adOrders, impressions, clicks, cost };
}

export const fees = (m: Pick<MonthRow, "commission" | "service" | "transaction" | "shipping">) => r2(m.commission + m.service + m.transaction + m.shipping);
/** 毛利 = 结算额 − 商品成本 − 广告费 */
export const profit = (m: Pick<MonthRow, "escrow" | "cost" | "adSpend">) => r2(m.escrow + m.cost - m.adSpend);

export function sumRows(rows: MonthRow[], site: Site, ym: string): MonthRow {
  const z = { site, ym } as MonthRow;
  const keys = ["orders", "units", "gmv", "completed", "shipped", "toShip", "cancelled", "returned", "released", "escrow", "releasedAmount", "commission", "service", "transaction", "shipping", "refund", "adSpend", "adGmv", "adOrders", "impressions", "clicks", "cost"] as const;
  for (const k of keys) z[k] = r2(rows.reduce((s, x) => s + x[k], 0));
  return z;
}

export type AdDay = { date: string; spend: number; gmv: number; clicks: number };
export function adDays(site: Site, ym: string): AdDay[] {
  const m = monthRow(site, ym), r = rng(seedOf("ads", site, ym)), n = daysCounted(ym);
  const w = Array.from({ length: n }, (_, d) => (0.75 + r() * 0.5) * (d % 7 === 5 || d % 7 === 6 ? 1.15 : 1) * (ym.endsWith("-11") && d === 10 ? 2.4 : ym.endsWith("-12") && d === 11 ? 2.2 : 1));
  const tw = w.reduce((a, b) => a + b, 0);
  return w.map((x, d) => {
    const roas = 4.1 + r() * 1.8;
    const spend = r2((m.adSpend * x) / tw);
    return { date: `${ym}-${String(d + 1).padStart(2, "0")}`, spend, gmv: r2(spend * roas), clicks: Math.round((m.clicks * x) / tw) };
  });
}

const PRODUCTS = [
  "Titanium Steel Custom Name Necklace",
  "Brass Initial Charm Bracelet",
  "Engraved Bar Necklace",
  "Couple Rings Set (2 pcs)",
  "Pearl Stud Earrings Set",
  "Minimalist Chain Anklet",
];
export type Campaign = { id: string; name: string; type: string; status: "Ongoing" | "Paused"; impressions: number; clicks: number; orders: number; spend: number; gmv: number };
export function campaigns(site: Site, ym: string): Campaign[] {
  const m = monthRow(site, ym), r = rng(seedOf("cmp", site, ym));
  const types = ["Product Ad · Auto", "Product Ad · Manual", "Product Ad · Auto", "Product Ad · GMV Max", "Product Ad · Manual", "Shop Ad"];
  const w = PRODUCTS.map(() => 0.4 + r());
  const tw = w.reduce((a, b) => a + b, 0);
  return PRODUCTS.map((p, i) => {
    const share = w[i] / tw, roas = 2.6 + r() * 4;
    const spend = r2(m.adSpend * share);
    const gmv = r2(spend * roas);
    const clicks = Math.round(m.clicks * share);
    return {
      id: String(180000000 + Math.floor(r() * 9e6) + i), name: i === 5 ? "Brand Shop Ad" : p, type: types[i], status: (r() < 0.85 ? "Ongoing" : "Paused") as Campaign["status"],
      impressions: Math.round(clicks / (0.016 + r() * 0.01)), clicks, orders: Math.round(gmv / BASE[site].aov), spend, gmv,
    };
  }).sort((a, b) => b.spend - a.spend);
}
export const adBalance = (site: Site) => (site === "PH" ? 412.6 : 286.35);

export type OrderStatus = "COMPLETED" | "SHIPPED" | "READY_TO_SHIP" | "CANCELLED" | "TO_RETURN";
export type DemoOrder = {
  sn: string; site: Site; created: string; status: OrderStatus; item: string; qty: number;
  /** 本币 */ amount: number; payment: "COD" | "Online"; escrow: number | null; released: string | null;
  commission: number; service: number; transaction: number; shipping: number;
};
const ALNUM = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export function orders(site: Site, ym: string, n = 48): DemoOrder[] {
  const r = rng(seedOf("ord", site, ym)), days = daysCounted(ym), recent = ym === DATA_AS_OF.slice(0, 7);
  const out: DemoOrder[] = [];
  for (let k = 0; k < n; k++) {
    const day = days - Math.floor((k / n) * days);
    const created = `${ym}-${String(day).padStart(2, "0")} ${String(8 + Math.floor(r() * 15)).padStart(2, "0")}:${String(Math.floor(r() * 60)).padStart(2, "0")}`;
    const x = r();
    const status: OrderStatus = x < 0.05 ? "CANCELLED" : x < 0.07 ? "TO_RETURN" : recent && day > days - 3 ? "READY_TO_SHIP" : recent && day > days - 9 ? "SHIPPED" : "COMPLETED";
    const qty = r() < 0.8 ? 1 : 2;
    const amount = r2(((site === "PH" ? 520 : 350) + r() * (site === "PH" ? 420 : 260)) * qty);
    const settled = status === "COMPLETED" ? 1 : status === "SHIPPED" ? 0.5 : 0;
    const commission = -r2(amount * 0.075), service = -r2(amount * 0.06), transaction = -r2(amount * 0.0224), shipping = -r2(amount * 0.04);
    const escrow = status === "CANCELLED" ? null : status === "TO_RETURN" ? 0 : r2(amount + commission + service + transaction + shipping);
    const rel = settled === 1 ? `${ym}-${String(Math.min(daysIn(ym), day + 7 + Math.floor(r() * 4))).padStart(2, "0")}` : null;
    let sn = `${ym.slice(2, 4)}${ym.slice(5, 7)}${String(day).padStart(2, "0")}`;
    for (let j = 0; j < 8; j++) sn += ALNUM[Math.floor(r() * ALNUM.length)];
    out.push({ sn, site, created, status, item: PRODUCTS[Math.floor(r() * 5)], qty, amount, payment: r() < (site === "PH" ? 0.55 : 0.3) ? "COD" : "Online", escrow, released: rel, commission, service, transaction, shipping });
  }
  return out;
}
