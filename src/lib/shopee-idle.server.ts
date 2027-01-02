// 没启用的店每周一看一次近 30 天订单、广告费；有活跃才提醒。只存一行结果（shopee_samples，api = idle_30d），不进订单表、广告费表、汇总
import type { SupabaseClient } from "@supabase/supabase-js";
import { adRanges, call, sgDay, type App, type Shop } from "./shopee.server";

type Json = Record<string, unknown>;
/** 订单 = 有效单（不含取消、没付款）；gmv = 有效单 Σ 折后单价 × 件数，当地币种；ads 为 null = 该店没有广告接口（SIP 副店） */
export type Idle = { from: string; to: string; orders: number; cancelled: number; gmv: number; ads: number | null; ad_gmv: number; cur: string; more: boolean };
export const IDLE = "idle_30d";
const DAY = 86400_000, PAGES = 20;
const CUR: Record<string, string> = { PH: "PHP", TH: "THB", VN: "VND", MY: "MYR", SG: "SGD", BR: "BRL", MX: "MXN", AR: "ARS", TW: "TWD", ID: "IDR" };
const arr = (v: unknown) => (Array.isArray(v) ? v : []) as Json[];
const before = (d: string, n: number) => new Date(Date.parse(d) - n * DAY).toISOString().slice(0, 10);
const dmy = (d: string) => d.split("-").reverse().join("-");

/** 周一查；周一没查成 → 之后每天补（从没查过的店等下个周一） */
export function idleDue(last: string | null, today: string): boolean {
  const back = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  return last ? last < before(today, back) : back === 0;
}

export async function checkIdle(app: App, shop: Shop, now = Date.now()): Promise<Idle> {
  const to = before(sgDay(now), 1), from = before(to, 29), t0 = Date.parse(`${from}T00:00:00+08:00`) / 1000, t1 = Date.parse(`${to}T00:00:00+08:00`) / 1000 + 86400;
  const out: Idle = { from, to, orders: 0, cancelled: 0, gmv: 0, ads: null, ad_gmv: 0, cur: CUR[shop.region ?? ""] ?? "", more: false };
  const get = async (what: string, path: string, query: Record<string, string | number>) => {
    const r = await call(app, path, { shop, query });
    if (r.error) throw new Error(`${what} ${r.error} ${r.message}`.trim());
    return r.body.response;
  };
  let pages = 0;
  // 接口一次最多 15 天
  for (let a = t0; a < t1; a += 15 * 86400) for (let cursor = ""; ;) {
    if (pages++ >= PAGES) { out.more = true; break; }
    const res = (await get("订单列表", "/api/v2/order/get_order_list", { time_range_field: "create_time", time_from: a, time_to: a + 15 * 86400 - 1, page_size: 100, cursor, response_optional_fields: "order_status" })) as Json;
    const list = arr(res?.order_list), live = list.filter((o) => o.order_status !== "CANCELLED" && o.order_status !== "UNPAID").map((o) => String(o.order_sn));
    out.cancelled += list.filter((o) => o.order_status === "CANCELLED").length;
    for (let i = 0; i < live.length; i += 50) {
      const d = arr(((await get("订单明细", "/api/v2/order/get_order_detail", { order_sn_list: live.slice(i, i + 50).join(","), response_optional_fields: "item_list" })) as Json)?.order_list);
      for (const o of d) { out.cur = String(o.currency || out.cur); for (const x of arr(o.item_list)) out.gmv += Number(x.model_discounted_price ?? 0) * Number(x.model_quantity_purchased ?? 0); }
    }
    out.orders += live.length;
    if (!res?.more || !res.next_cursor) break;
    cursor = String(res.next_cursor);
  }
  for (const [a, b] of adRanges(from, to)) {
    const r = await call(app, "/api/v2/ads/get_all_cpc_ads_daily_performance", { shop, query: { start_date: dmy(a), end_date: dmy(b) } });
    if (/permission/.test(r.error)) break;
    if (r.error) throw new Error(`广告费 ${r.error} ${r.message}`.trim());
    for (const x of arr(r.body.response)) { out.ads = (out.ads ?? 0) + Number(x.expense ?? 0); out.ad_gmv += Number(x.broad_gmv ?? 0); }
    out.ads ??= 0;
  }
  return out;
}

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
/** 有有效单或有广告花费 = 活跃；否则 null */
export function idleLine(name: string, x: Idle, usd: Record<string, number>): string | null {
  if (!x.orders && !x.ads) return null;
  const m = (v: number) => `${fmt(v)} ${x.cur}${usd[x.cur] ? `（≈ ${fmt(v / usd[x.cur])} USD）` : ""}`;
  return [
    `${name}：订单 ${x.more ? "≥ " : ""}${fmt(x.orders)}${x.cancelled ? `（另取消 ${fmt(x.cancelled)}）` : ""}`,
    `GMV ${x.more ? "≥ " : ""}${m(x.gmv)}`,
    x.ads === null ? "广告费 无接口" : `广告费 ${m(x.ads)}`,
    ...(x.ads ? [`广告 GMV ${m(x.ad_gmv)}`, `广告 ROI ${(x.ad_gmv / x.ads).toFixed(2)}`] : []),
  ].join(" · ");
}

/** 今天查出来的活跃店；没有 = 空 */
export async function idleNotice(db: SupabaseClient, shops: Shop[], today: string): Promise<string[]> {
  const [s, r] = await Promise.all([db.from("shopee_samples").select("shop_id,body").eq("api", IDLE).gte("fetched_at", `${today}T00:00:00+08:00`), db.from("gmv_exchange_rates").select("currency,usd_rate")]);
  if (s.error) throw new Error(s.error.message);
  const usd = Object.fromEntries((r.data ?? []).map((x) => [x.currency, Number(x.usd_rate)])), rows = s.data as { shop_id: number; body: Idle }[];
  const lines = rows.flatMap((x) => { const p = shops.find((y) => y.shop_id === x.shop_id && !y.sync); return p ? (idleLine(`${p.region ?? ""} ${p.shop_name ?? p.shop_id}`.trim(), x.body, usd) ?? []) : []; });
  return lines.length ? [`没启用但有活跃（${rows[0].body.from}～${rows[0].body.to}），考虑启用：`, ...lines] : [];
}
