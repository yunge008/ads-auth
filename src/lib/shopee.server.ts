// Shopee 开放平台 v2（只读）：签名、令牌、店铺、日广告费、字段样例。说明见 docs/SHOPEE_API.md
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkIdle, IDLE, idleDue, idleNotice } from "./shopee-idle.server";
import { seedDaily, syncState, syncTrouble } from "./shopee-sync.server";

export const HOST = "https://partner.shopeemobile.com";
export const REDIRECT = "https://ads-auth.lovable.app/oauth/shopee/callback";
/** 授权登录页按卖家所在地分域名 */
export const AUTH_HOSTS = { cn: "https://open.shopee.cn/auth", global: "https://open.shopee.com/auth", br: "https://open.shopee.com.br/auth" } as const;
export type AuthHost = keyof typeof AUTH_HOSTS;

export type App = { partner_id: number; partner_secret: string; key_until: string | null; notified_on: string | null };
export type Shop = {
  shop_id: number; region: string | null; shop_name: string | null; status: string | null; is_cb: boolean | null; is_sip: boolean | null;
  access_token: string; refresh_token: string; access_until: string | null; refresh_until: string | null; auth_until: string | null;
  daily_on: string | null; ads_from: string | null; ads_error: string | null; last_error: string | null; last_refresh_at: string | null; authorized_by: string; sync?: boolean;
};
const PUBLIC = "sync,shop_id,region,shop_name,status,is_cb,is_sip,access_until,refresh_until,auth_until,daily_on,ads_from,ads_error,last_error,last_refresh_at,authorized_by";
type Json = Record<string, unknown>;
type Q = Record<string, string | number>;

const DAY = 86400_000;
const must = <T,>(r: { data: T; error: { message: string } | null }): NonNullable<T> | T => {
  if (r.error) throw new Error(/shopee_|schema cache/i.test(r.error.message) ? `数据表未建（先执行 migration 20270102160000）：${r.error.message}` : r.error.message);
  return r.data;
};
export const sgDay = (ms = Date.now()) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const dmy = (d: string) => d.split("-").reverse().join("-");

export const sign = (secret: string, base: string) => createHmac("sha256", secret).update(base).digest("hex");

export async function loadApp(db: SupabaseClient): Promise<App> {
  const a = must(await db.from("shopee_app").select("partner_id,partner_secret,key_until,notified_on").eq("id", 1).maybeSingle()) as App | null;
  if (!a) throw new Error("还没填 Partner ID 和 Partner Key");
  return a;
}

// ── 调用 ──
export type Result = { error: string; message: string; body: Json };
/** shop 传了 = 店铺级接口；body 传了 = POST。限流退避重试；其他错误原样返回 */
export async function call(app: App, path: string, opt: { query?: Q; body?: Json; shop?: { shop_id: number; access_token: string }; /** POST 但只读，可以重试 */ retry?: boolean } = {}): Promise<Result> {
  for (let i = 0; ; i++) {
    const ts = Math.floor(Date.now() / 1000), s = opt.shop;
    const u = new URL(HOST + path);
    const q: Q = { partner_id: app.partner_id, timestamp: ts, sign: sign(app.partner_secret, `${app.partner_id}${path}${ts}${s ? s.access_token + s.shop_id : ""}`), ...(s ? { access_token: s.access_token, shop_id: s.shop_id } : {}), ...opt.query };
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, String(v));
    let r: Result;
    try {
      const res = await fetch(u, { method: opt.body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: opt.body && JSON.stringify(opt.body), signal: AbortSignal.timeout(30_000) });
      const body = (await res.json().catch(() => ({}))) as Json;
      r = { error: String(body.error ?? "") || (res.ok ? "" : `http_${res.status}`), message: String(body.message ?? ""), body };
    } catch {
      // 错误里可能带完整地址（含令牌），不外传
      r = { error: "network", message: "连接 Shopee 失败或超时", body: {} };
    }
    // 换令牌接口（POST）一律不重试：refresh_token 只能用一次
    if ((!opt.body || opt.retry) && i < 2 && /rate_limit|^network$|^http_5|error_server|error_network/.test(r.error)) { await new Promise((ok) => setTimeout(ok, 1500 * (i + 1))); continue; }
    return r;
  }
}
const okOr = (r: Result, what: string): Json => {
  if (r.error) throw new Error(`${what}：${r.error} ${r.message}`.trim());
  return r.body;
};

// ── 授权 ──
/** state = 时间.签名，24 小时内有效；不用存库 */
const stateOf = (app: App, ts: number) => `${ts}.${sign(app.partner_secret, `state|${ts}`).slice(0, 32)}`;
export function checkState(app: App, state: string, now = Date.now()): boolean {
  const ts = Number(state.split(".")[0]);
  if (!Number.isFinite(ts) || now - ts > DAY || ts > now + 60_000) return false;
  const a = Buffer.from(state), b = Buffer.from(stateOf(app, ts));
  return a.length === b.length && timingSafeEqual(a, b);
}
export function authUrl(app: App, host: AuthHost): string {
  const u = new URL(AUTH_HOSTS[host]);
  for (const [k, v] of Object.entries({ partner_id: String(app.partner_id), auth_type: "seller", redirect_uri: REDIRECT, response_type: "code", state: stateOf(app, Date.now()) })) u.searchParams.set(k, v);
  return u.toString();
}

type Token = { access_token: string; refresh_token: string; expire_in: number };
const until = (t: Token) => ({ access_token: t.access_token, refresh_token: t.refresh_token, access_until: new Date(Date.now() + Number(t.expire_in) * 1000).toISOString(), refresh_until: new Date(Date.now() + 30 * DAY).toISOString() });

export async function exchange(db: SupabaseClient, app: App, p: { code: string; shop_id?: number; main_account_id?: number }, by: string): Promise<{ shops: number[] }> {
  const b = okOr(await call(app, "/api/v2/auth/token/get", { body: { code: p.code, partner_id: app.partner_id, ...(p.main_account_id ? { main_account_id: p.main_account_id } : { shop_id: p.shop_id }) } }), "换取令牌失败");
  const ids = [...new Set([...((b.shop_id_list as number[] | undefined) ?? []), ...(p.shop_id ? [p.shop_id] : [])])];
  if (!b.access_token || !b.refresh_token || !ids.length) throw new Error("Shopee 没有返回店铺或令牌，重新授权");
  const now = new Date().toISOString(), t = until(b as unknown as Token);
  must(await db.from("shopee_shops").upsert(ids.map((shop_id) => ({ shop_id, ...t, refreshing_at: null, last_error: null, daily_on: null, last_refresh_at: now, authorized_by: by, authorized_at: now, updated_at: now }))));
  return { shops: ids };
}

/** 可用的令牌；快过期就换新的。同一店同时只有一个请求能换 */
export async function fresh(db: SupabaseClient, app: App, shop: Shop, force = false): Promise<Shop> {
  if (!force && shop.access_until && Date.parse(shop.access_until) > Date.now() + 10 * 60_000) return shop;
  const now = new Date().toISOString();
  const got = must(await db.from("shopee_shops").update({ refreshing_at: now }).eq("shop_id", shop.shop_id).eq("refresh_token", shop.refresh_token)
    .or(`refreshing_at.is.null,refreshing_at.lt.${new Date(Date.now() - 90_000).toISOString()}`).select("shop_id")) as unknown[];
  if (!got.length) throw new Error("令牌正在被另一个任务刷新，稍后再试");
  const r = await call(app, "/api/v2/auth/access_token/get", { body: { refresh_token: shop.refresh_token, partner_id: app.partner_id, shop_id: shop.shop_id } });
  if (r.error || !r.body.access_token || !r.body.refresh_token) {
    const msg = `刷新令牌失败：${r.error} ${r.message}`.trim();
    await db.from("shopee_shops").update({ refreshing_at: null, last_error: msg, updated_at: now }).eq("shop_id", shop.shop_id);
    throw new Error(msg);
  }
  const t = until(r.body as unknown as Token);
  // 旧 refresh_token 已作废，新的没存下来就只能重新授权 → 多试几次
  for (let i = 0; ; i++) {
    const { error } = await db.from("shopee_shops").update({ ...t, refreshing_at: null, last_error: null, last_refresh_at: now, updated_at: now }).eq("shop_id", shop.shop_id);
    if (!error) break;
    if (i >= 4) throw new Error(`新令牌没存下来：${error.message}`);
    await new Promise((ok) => setTimeout(ok, 500 * (i + 1)));
  }
  return { ...shop, ...t, last_error: null, last_refresh_at: now };
}

export async function loadShop(db: SupabaseClient, id: unknown): Promise<Shop> {
  const s = must(await db.from("shopee_shops").select(`${PUBLIC},access_token,refresh_token`).eq("shop_id", Number(id)).maybeSingle()) as unknown as Shop | null;
  if (!s) throw new Error("没有这个店铺");
  return s;
}
export async function listShops(db: SupabaseClient) {
  const [app, shops, sync] = await Promise.all([db.from("shopee_app").select("partner_id,key_until").eq("id", 1).maybeSingle(), db.from("shopee_shops").select(PUBLIC).order("sync", { ascending: false }).order("region").order("shop_id"), syncState(db)]);
  return { app: must(app) as { partner_id: number; key_until: string | null } | null, shops: must(shops) as unknown as Omit<Shop, "access_token" | "refresh_token">[], sync, redirect: REDIRECT };
}

/** Shopee 已关停的市场（CO、CL）：不再读取、不提醒 */
const OFFLINE = /shop_market_offline/;
/** 店铺名、站点、是否跨境 / SIP、授权到期日 */
export async function syncInfo(db: SupabaseClient, app: App, shop: Shop): Promise<void> {
  const r = await call(app, "/api/v2/shop/get_shop_info", { shop });
  if (OFFLINE.test(`${r.error} ${r.message}`)) await db.from("shopee_shops").update({ status: "OFFLINE", last_error: null }).eq("shop_id", shop.shop_id);
  const b = okOr(r, "读取店铺信息失败");
  const info = (b.response && typeof b.response === "object" ? b.response : b) as Json, { request_id: _r, error: _e, message: _m, ...rest } = info;
  must(await db.from("shopee_shops").update({
    shop_name: info.shop_name ?? null, region: info.region ?? null, status: info.status ?? null, is_cb: info.is_cb ?? null, is_sip: info.is_sip ?? null, merchant_id: info.merchant_id || null,
    auth_until: Number(info.expire_time) ? new Date(Number(info.expire_time) * 1000).toISOString() : null, info: rest, updated_at: new Date().toISOString(),
  }).eq("shop_id", shop.shop_id));
}

// ── 日广告费 ──
/** 接口限制：一次 ≤ 1 个月、起止不能同一天、最早 6 个月前 */
export function adRanges(from: string, to: string): [string, string][] {
  const out: [string, string][] = [];
  for (let a = from; a < to; a = addDays(a, 28)) out.push([a, addDays(a, 27) < to ? addDays(a, 27) : to]);
  // 末段只剩一天：往前借一天
  const last = out[out.length - 1];
  if (last && last[1] < to) out.push([addDays(to, -1), to]);
  return out;
}
/** 6 个月前的后一天 */
export function adEarliest(today: string): string {
  const [y, m, d] = today.split("-").map(Number), last = new Date(Date.UTC(y, m - 6, 0)).getUTCDate();
  return addDays(new Date(Date.UTC(y, m - 7, Math.min(d, last))).toISOString().slice(0, 10), 1);
}
type AdDay = { date: string; expense?: number; broad_gmv?: number; clicks?: number; impression?: number };
/** full = 补到最早；否则最近 4 天（归因窗口、各站日界不同，数会变） */
export async function pullAds(db: SupabaseClient, app: App, shop: Shop, full: boolean): Promise<{ days: number; errors: string[] }> {
  // 没有这个接口权限的店（SIP 副店）：状态不算错误
  const today = sgDay(), to = addDays(today, -1), first = adEarliest(today), errors: string[] = [];
  let days = 0;
  for (const [a, b] of adRanges(full ? first : addDays(today, -4), to)) {
    const r = await call(app, "/api/v2/ads/get_all_cpc_ads_daily_performance", { shop, query: { start_date: dmy(a), end_date: dmy(b) } });
    if (r.error) { errors.push(`${a}～${b}：${r.error} ${r.message}`.trim()); if (/permission|auth/.test(r.error)) break; continue; }
    const list = (Array.isArray(r.body.response) ? r.body.response : []) as AdDay[], at = new Date().toISOString();
    const rows = list.filter((x) => /^\d{2}-\d{2}-\d{4}$/.test(x.date) && x.expense != null).map((x) => ({ shop_id: shop.shop_id, day: dmy(x.date), expense: x.expense, gmv: x.broad_gmv ?? null, clicks: x.clicks ?? null, impressions: x.impression ?? null, raw: x, updated_at: at }));
    if (rows.length) must(await db.from("shopee_ad_days").upsert(rows));
    if (rows.length !== list.length) errors.push(`${a}～${b}：${list.length - rows.length} 天缺日期或花费`);
    days += rows.length;
  }
  must(await db.from("shopee_shops").update({ ads_error: errors.join("；").slice(0, 1000) || null, ...(full && !errors.length ? { ads_from: first } : {}) }).eq("shop_id", shop.shop_id));
  return { days, errors };
}

// ── 字段样例 ──
const PII = /^(buyer_user_?name|buyer_user_id|buyer_cpf_id|recipient_address|message_to_seller|note|dropshipper|invoice_data|payment_info|payee_id|encrypted_payout_id|prescription_images|buyer_proof_of_collection|pharmacist_name|image_info)$|phone|address|email|cpf/i;
export function scrub(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(scrub);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v as Json).filter(([k]) => !PII.test(k)).map(([k, x]) => [k, scrub(x)]));
}
const ORDER_FIELDS = "total_amount,item_list,pay_time,cancel_by,cancel_reason,buyer_cancel_reason,actual_shipping_fee,actual_shipping_fee_confirmed,estimated_shipping_fee,fulfillment_flag,pickup_done_time,package_list,payment_method,shipping_carrier,reverse_shipping_fee,affiliate_sample_type";
/** 每个接口各取一份真实返回；一个接口失败不影响其他 */
export async function pullSamples(db: SupabaseClient, app: App, shop: Shop): Promise<Record<string, string>> {
  const now = Math.floor(Date.now() / 1000), day = 86400, out: Record<string, string> = {};
  const get = async (api: string, path: string, query: Q, body?: Json) => {
    const r = await call(app, path, { shop, query, body });
    out[api] = r.error ? `${r.error} ${r.message}`.trim() : "ok";
    must(await db.from("shopee_samples").upsert({ shop_id: shop.shop_id, api, body: scrub(r.body), fetched_at: new Date().toISOString() }));
    return (r.body.response ?? {}) as Json;
  };
  const sn = (x: Json, k: string) => ((x[k] as { order_sn: string }[] | undefined) ?? []).map((o) => o.order_sn).filter(Boolean);
  const orders = sn(await get("order_list", "/api/v2/order/get_order_list", { time_range_field: "create_time", time_from: now - 15 * day, time_to: now, page_size: 20, response_optional_fields: "order_status" }), "order_list");
  const gone = sn(await get("order_list_cancelled", "/api/v2/order/get_order_list", { time_range_field: "create_time", time_from: now - 15 * day, time_to: now, page_size: 20, order_status: "CANCELLED", response_optional_fields: "order_status" }), "order_list");
  const both = [...new Set([...orders, ...gone])];
  if (both.length) await get("order_detail", "/api/v2/order/get_order_detail", { order_sn_list: both.join(","), response_optional_fields: ORDER_FIELDS });
  const paid = sn(await get("escrow_list", "/api/v2/payment/get_escrow_list", { release_time_from: now - 14 * day, release_time_to: now, page_size: 20 }), "escrow_list");
  if (paid.length) await get("escrow_detail", "/api/v2/payment/get_escrow_detail_batch", {}, { order_sn_list: paid });
  await get("payout_info", "/api/v2/payment/get_payout_info", { payout_time_from: now - 15 * day + 60, payout_time_to: now, page_size: 20, cursor: "" });
  await get("ads_balance", "/api/v2/ads/get_total_balance", {});
  return out;
}

// ── 每日任务 ──
/** 没有广告接口权限是长期状态：只在店铺列表显示，不每天发飞书 */
const NO_ADS = /permission/;
const left = (d: string | null, today: string) => (d ? Math.round((Date.parse(d.slice(0, 10)) - Date.parse(today)) / DAY) : Infinity);
/** 到期提醒：30、14、7 天各一次，最后 3 天每天 */
export const dueNotice = (n: number) => n === 30 || n === 14 || n === 7 || n <= 3;
export async function daily(db: SupabaseClient, notify: (level: "fail" | "warn", title: string, lines: string[]) => Promise<void>, final: boolean): Promise<Json> {
  const has = must(await db.from("shopee_app").select("id").maybeSingle());
  if (!has) return { skipped: "还没填应用" };
  const app = await loadApp(db), today = sgDay();
  const shops = must(await db.from("shopee_shops").select(`${PUBLIC},access_token,refresh_token`).order("sync", { ascending: false }).order("shop_id")) as unknown as Shop[];
  const failed: string[] = [], name = (s: Shop) => `${s.region ?? ""} ${s.shop_name ?? s.shop_id}`.trim(), start = Date.now();
  let done = 0;
  for (const s of shops) {
    if (s.status === "OFFLINE") continue;
    if (s.daily_on === today) { if (s.sync && s.ads_error && !NO_ADS.test(s.ads_error)) failed.push(`${name(s)}：广告费 ${s.ads_error}`); continue; }
    if (Date.now() - start > 240_000) { if (s.sync) failed.push(`${name(s)}：时间不够，没跑到`); continue; }
    try {
      const f = await fresh(db, app, s, true);
      await syncInfo(db, app, f);
      // 没启用的店只续授权，不读广告费、订单
      const ads = s.sync ? await pullAds(db, app, f, !s.ads_from) : { errors: [] };
      if (ads.errors.length && !NO_ADS.test(ads.errors[0])) failed.push(`${name(s)}：广告费 ${ads.errors[0]}`);
      must(await db.from("shopee_shops").update({ daily_on: today }).eq("shop_id", s.shop_id));
      done++;
    } catch (e) { if (s.sync && !OFFLINE.test((e as Error).message)) failed.push(`${name(s)}：${(e as Error).message}`); }
  }
  // 订单、结算入库的每日任务，由 shopee-sync（04:44 起）做
  if (!final) try { await seedDaily(db, shops.filter((s) => s.sync && s.status !== "OFFLINE").map((s) => s.shop_id)); } catch (e) { failed.push((e as Error).message); }
  else failed.push(...(await syncTrouble(db)));
  // 没启用的店：每周一看近 30 天有没有单、有没有广告费
  const idle = shops.filter((s) => !s.sync && s.status !== "OFFLINE"), seen = must(await db.from("shopee_samples").select("shop_id,fetched_at").eq("api", IDLE)) as { shop_id: number; fetched_at: string }[];
  for (const s of idle) {
    const last = seen.find((x) => x.shop_id === s.shop_id)?.fetched_at;
    if (!idleDue(last ? sgDay(Date.parse(last)) : null, today)) continue;
    try {
      if (Date.now() - start > 240_000) throw new Error("时间不够，没跑到");
      const body = await checkIdle(app, await fresh(db, app, await loadShop(db, s.shop_id)));
      must(await db.from("shopee_samples").upsert({ shop_id: s.shop_id, api: IDLE, body, fetched_at: new Date().toISOString() }));
    } catch (e) { if (final && !OFFLINE.test((e as Error).message)) failed.push(`${name(s)}：每周检查没查成，${(e as Error).message}`); }
  }
  if (final && app.notified_on !== today) {
    const now = (must(await db.from("shopee_shops").select("shop_id,region,shop_name,status,auth_until,sync")) as unknown as Shop[]).filter((s) => s.sync && s.status !== "OFFLINE");
    const due = now.flatMap((s) => { const n = left(s.auth_until, today); return dueNotice(n) ? [`${name(s)}：授权${n < 0 ? "已过期" : `还剩 ${n} 天`}`] : []; });
    const k = left(app.key_until, today);
    if (dueNotice(k)) due.push(`Partner Key ${k < 0 ? "已过期" : `还剩 ${k} 天`}，到 Shopee 后台换新后填到 设置 → Shopee授权`);
    const active = await idleNotice(db, shops, today);
    if (failed.length || due.length || active.length) {
      if (failed.length) await notify("fail", `Shopee 每日同步：${failed.length} 处失败`, failed.map((x) => x.slice(0, 300)));
      if (due.length) await notify("warn", "Shopee 授权快到期，到 设置 → Shopee授权 处理", due);
      if (active.length) await notify("warn", `Shopee ${active[0].replace(/：$/, "")}`, active.slice(1));
      await db.from("shopee_app").update({ notified_on: today }).eq("id", 1);
    }
  }
  return { shops: shops.length, done, failed };
}
