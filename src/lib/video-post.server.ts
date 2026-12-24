// 视频发布的服务端逻辑（1223.741）：达人令牌（creator token）+ TikTok Shop「Shoppable Video」接口。
// 与店铺授权 / _shared/tts.ts 完全分开：自己的签名客户端、自己的接口白名单、自己的 vp_ 表。
import { createHmac, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  anchorError, captionError, chunkRanges, COVER_MAX, DIRECT_MAX, EDITABLE, effectiveLimit, errText, isDefiniteReject, isLive, MISS_MINUTES, NEED_SCOPES,
  PUBLISHABLE, scheduleError, sgDayRange, sgStamp, STATUS_GROUPS, STATUS_LABEL, STUCK_MINUTES, USES_QUOTA, VIDEO_MAX, VIDEO_MIMES, VP_STATE_PREFIX,
  type Account, type Issue, type Job, type JobStatus, type Music, type Precheck, type Product, type Stat, statWindows,
} from "./video-post";
import { mediaSig, shopsByCountry } from "./creator-orders.server";

const API = process.env.VP_API_BASE ?? "https://open-api.tiktokglobalshop.com";
const AUTH = process.env.VP_AUTH_BASE ?? "https://auth.tiktok-shops.com";
const AUTH_PAGE = "https://shop.tiktok.com/alliance/creator/auth";

/** 只允许调用这些接口；写接口只有 上传 / 预审 / 发布 */
const ALLOW: RegExp[] = [
  /^GET \/analytics\/202609\/shop_videos\/batch_performance$/, // 唯一用店铺令牌的：发布后成效，只读
  /^GET \/affiliate_creator\/202508\/profiles$/,
  /^GET \/affiliate_creator\/202509\/shop_products$/,
  /^GET \/affiliate_creator\/202405\/showcases\/products$/,
  /^GET \/affiliate_creator\/202602\/music\/search$/,
  /^POST \/affiliate_creator\/202511\/photos\/photo_files$/,
  /^POST \/affiliate_creator\/202505\/videos\/video_files$/,
  /^POST \/open\/202512\/file\/init$/,
  /^POST \/affiliate_creator\/202511\/videos\/precheck_task$/,
  /^GET \/affiliate_creator\/202601\/videos\/precheck_tasks\/[\w-]+$/,
  /^POST \/affiliate_creator\/202607\/videos$/,
  /^GET \/affiliate_creator\/202509\/videos\/\d+\/status$/,
];

/** 给用户看的错误（400），其余异常按 500 */
export class VpError extends Error {}
/** 同一条正被另一边（定时 / 另一个页面）处理：不算出错 */
export class VpBusy extends VpError {}
/** TikTok 明确返回的错误码 */
export class TtError extends Error {
  constructor(public code: number, message: string) { super(errText(code, message)); }
}
/** 请求已发出但结果不明（超时 / 断线 / 非 JSON） */
export class TtUnclear extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
const httpsUrl = (v: unknown) => { const s = str(v, 2000); return /^https:\/\//.test(s) ? s : null; };

function must<T>(r: { data: T; error: { message: string; code?: string } | null }): T {
  if (r.error) {
    if (/vp_\w+.*(does not exist|schema cache)|PGRST205/.test(`${r.error.message} ${r.error.code ?? ""}`)) throw new VpError("视频发布 SQL 未执行（20261223100000_video_post.sql）");
    throw new Error(r.error.message);
  }
  return r.data;
}

// ---------- 签名客户端 ----------
type App = { code: string; app_key: string; app_secret: string };
type AccRow = Omit<Account, "posted_today" | "open_jobs"> & { open_id: string; access_token: string; refresh_token: string; updated_at: string };

async function loadApp(db: SupabaseClient, code: string): Promise<App> {
  const a = must(await db.from("tts_apps").select("code,app_key,app_secret").eq("code", code).maybeSingle()) as App | null;
  if (!a?.app_key || !a.app_secret) throw new VpError(`应用 ${code || "—"} 没填 App Key / Secret（设置 → TikTok Shop 授权）`);
  return a;
}

export function signTts(path: string, q: Record<string, string>, body: string, secret: string): string {
  const base = path + Object.keys(q).filter((k) => k !== "sign" && k !== "access_token").sort().map((k) => k + q[k]).join("") + body;
  return createHmac("sha256", secret).update(secret + base + secret).digest("hex");
}

type CallOpts = { query?: Record<string, string | number | undefined>; json?: unknown; form?: FormData; timeout?: number };
async function call<T>(app: App, token: string, method: "GET" | "POST", path: string, o: CallOpts = {}): Promise<T> {
  if (!ALLOW.some((r) => r.test(`${method} ${path}`))) throw new Error(`接口不在白名单：${method} ${path}`);
  const q: Record<string, string> = { app_key: app.app_key, timestamp: String(Math.floor(Date.now() / 1000)) };
  for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined && v !== "") q[k] = String(v);
  const body = o.json === undefined ? "" : JSON.stringify(o.json);
  q.sign = signTts(path, q, body, app.app_secret);
  const headers: Record<string, string> = { "x-tts-access-token": token };
  if (!o.form) headers["Content-Type"] = "application/json";
  return readTt<T>(() => fetch(`${API}${path}?${new URLSearchParams(q)}`, {
    method, headers, body: o.form ?? (body || undefined), signal: AbortSignal.timeout(o.timeout ?? 30_000),
  }));
}

async function readTt<T>(send: () => Promise<Response>): Promise<T> {
  let res: Response, text: string;
  try { res = await send(); text = await res.text(); } catch (e) { throw new TtUnclear(`TikTok 无响应：${(e as Error).message}`); }
  let j: { code?: number; message?: string; data?: T };
  try { j = JSON.parse(text); } catch { throw new TtUnclear(`TikTok 返回异常（HTTP ${res.status}）`); }
  if (typeof j.code !== "number") throw new TtUnclear(`TikTok 返回异常（HTTP ${res.status}）`);
  if (j.code !== 0) throw new TtError(j.code, j.message ?? "");
  return (j.data ?? {}) as T;
}

// ---------- 授权 ----------
type TokenData = {
  access_token?: string; refresh_token?: string; access_token_expire_in?: number; refresh_token_expire_in?: number;
  open_id?: string; user_type?: number; granted_scopes?: string[];
};
async function tokenCall(app: App, kind: "get" | "refresh", extra: Record<string, string>): Promise<TokenData> {
  const q = new URLSearchParams({ app_key: app.app_key, app_secret: app.app_secret, ...extra });
  const d = await readTt<TokenData>(() => fetch(`${AUTH}/api/v2/token/${kind}?${q}`, { signal: AbortSignal.timeout(20_000) }));
  if (!d.access_token || !d.refresh_token) throw new VpError("TikTok 没有返回令牌");
  return d;
}
/** expire_in 是到期的 Unix 秒；万一返回的是剩余秒数也能算对 */
const expIso = (v?: number) => (v ? new Date((v > 1e9 ? v : Date.now() / 1000 + v) * 1000).toISOString() : null);
const tokenRow = (d: TokenData) => ({
  access_token: d.access_token!, refresh_token: d.refresh_token!, access_expires_at: expIso(d.access_token_expire_in), refresh_expires_at: expIso(d.refresh_token_expire_in),
  ...(d.granted_scopes ? { granted_scopes: d.granted_scopes } : {}), last_error: null, updated_at: new Date().toISOString(),
});

export async function authStart(db: SupabaseClient, appCode: string, who: string) {
  const app = await loadApp(db, appCode);
  await db.from("vp_oauth_states").delete().lt("created_at", new Date(Date.now() - 86400_000).toISOString());
  const state = VP_STATE_PREFIX + randomBytes(24).toString("hex");
  must(await db.from("vp_oauth_states").insert({ state_token: state, app_code: app.code, created_by: who }));
  return { url: `${AUTH_PAGE}?${new URLSearchParams({ app_key: app.app_key, state })}` };
}

/** 授权回调不要求登录本系统（扫码的手机上没登录）：凭据 = 一次性 state，登录过的人才能生成，30 分钟有效、只用一次。
 *  state 行的去向：成功 = 删除，失败 = used_at 记为 1970，authStatus 靠这个区分。 */
export async function authFinish(db: SupabaseClient, appCode: string, code: string, state: string) {
  if (!code) throw new VpError("链接里没有授权码");
  const since = new Date(Date.now() - 30 * 60_000).toISOString();
  // 一次性：先占用再换令牌，重复打开回调页不会再换
  const st = must(await db.from("vp_oauth_states").update({ used_at: new Date().toISOString() }).eq("state_token", state).eq("app_code", appCode)
    .is("used_at", null).gte("created_at", since).select("created_by")) as { created_by: string }[];
  if (!st.length) throw new VpError("授权链接已用过或超过 30 分钟，重新生成");
  try {
    const r = await saveAuth(db, appCode, code, st[0].created_by);
    await db.from("vp_oauth_states").delete().eq("state_token", state);
    return r;
  } catch (e) {
    await db.from("vp_oauth_states").update({ used_at: new Date(0).toISOString() }).eq("state_token", state);
    throw e;
  }
}

/** 电脑端等扫码结果：waiting 还没扫完 / saving 正在换令牌 / done / failed */
export async function authStatus(db: SupabaseClient, state: string) {
  const r = must(await db.from("vp_oauth_states").select("used_at").eq("state_token", state).maybeSingle()) as { used_at: string | null } | null;
  if (!r) return { status: "done" };
  if (!r.used_at) return { status: "waiting" };
  const ms = Date.parse(r.used_at);
  return { status: ms === 0 || Date.now() - ms > 120_000 ? "failed" : "saving" };
}

async function saveAuth(db: SupabaseClient, appCode: string, code: string, who: string) {
  const app = await loadApp(db, appCode);
  const d = await tokenCall(app, "get", { auth_code: code, grant_type: "authorized_code" });
  if (d.user_type !== 1) throw new VpError("这是店铺账号的授权，要用 TikTok 达人 / 官号账号登录后授权");
  if (!d.open_id) throw new VpError("TikTok 没有返回账号 ID");
  const missing = NEED_SCOPES.filter((s) => !(d.granted_scopes ?? []).includes(s));
  if (missing.length) throw new VpError(`授权缺少权限 ${missing.join("、")}：先在 Partner Center 给应用开通，再重新授权`);
  const row = must(await db.from("vp_accounts").upsert({ app_code: app.code, open_id: d.open_id, authorized_by: who, ...tokenRow(d) }, { onConflict: "app_code,open_id" }).select("*").single()) as AccRow;
  let warn = "";
  try { await syncProfile(db, app, row); } catch (e) { warn = `账号资料没读到：${(e as Error).message}`; }
  const a = must(await db.from("vp_accounts").select("username").eq("id", row.id).single()) as { username: string };
  return { username: a.username, warn };
}

const OWN = ["TIKTOK_SHOP_OFFICIAL_ACCOUNT", "TIKTOK_MARKETING_ACCOUNT"];
/** 官号 / 渠道号绑定的是哪家店：拿它能挂的商品去 SKU 主表对站点代码，能分清 PH / PH2、MX-AR / MX-NE；对不上返回 null，用 TikTok 给的国家 */
async function siteOf(db: SupabaseClient, app: App, token: string, userType: string): Promise<string | null> {
  if (!OWN.includes(userType)) return null;
  try {
    const d = await call<{ products?: { id?: string }[] }>(app, token, "GET", "/affiliate_creator/202509/shop_products", { query: { page_size: 20 } });
    const ids = (d.products ?? []).map((p) => String(p.id ?? "")).filter(Boolean);
    if (!ids.length) return null;
    const rows = must(await db.from("sku_catalog").select("country").in("product_id", ids).eq("sku_order", 0)) as { country: string }[];
    const n = new Map<string, number>();
    for (const r of rows) n.set(r.country, (n.get(r.country) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  } catch { return null; }
}

async function syncProfile(db: SupabaseClient, app: App, a: AccRow) {
  const p = await call<Record<string, unknown>>(app, a.access_token, "GET", "/affiliate_creator/202508/profiles");
  const x = ((p.profile ?? p.creator ?? p) as { avatar?: { url?: string }; username?: string; selection_region?: string; register_region?: string; user_type?: string });
  must(await db.from("vp_accounts").update({
    username: str(x.username, 100) || a.username, avatar_url: httpsUrl(x.avatar?.url), user_type: str(x.user_type, 60) || null,
    region: (await siteOf(db, app, a.access_token, str(x.user_type, 60))) ?? (str(x.selection_region, 10) || str(x.register_region, 10) || null), last_error: null, updated_at: new Date().toISOString(),
  }).eq("id", a.id));
}

async function getAccount(db: SupabaseClient, id: unknown): Promise<AccRow> {
  if (!isUuid(id)) throw new VpError("没选账号");
  const a = must(await db.from("vp_accounts").select("*").eq("id", id).maybeSingle()) as AccRow | null;
  if (!a) throw new VpError("账号不存在或已断开");
  return a;
}

/** 令牌剩余不足 marginMs 时刷新；以旧 refresh_token 作条件写回，两边同时刷新只有一边落库 */
async function fresh(db: SupabaseClient, app: App, a: AccRow, marginMs = 10 * 60_000): Promise<AccRow> {
  if (a.access_expires_at && Date.parse(a.access_expires_at) - Date.now() > marginMs) return a;
  let d: TokenData;
  try { d = await tokenCall(app, "refresh", { refresh_token: a.refresh_token, grant_type: "refresh_token" }); } catch (e) {
    const usable = !!a.access_expires_at && Date.parse(a.access_expires_at) - Date.now() > 60_000;
    const m = `令牌续期失败：${(e as Error).message}`;
    if (!(e instanceof TtError)) { // 断线 / 超时：旧令牌没过期就继续用，不算授权失效
      if (usable) return a;
      throw new VpError(`@${a.username} ${m}`);
    }
    // TikTok 明确拒绝：可能是另一边刚续过、旧的作废了，等它落库再看
    await sleep(1500);
    const now = must(await db.from("vp_accounts").select("*").eq("id", a.id).single()) as AccRow;
    if (now.refresh_token !== a.refresh_token) return now;
    await db.from("vp_accounts").update({ last_error: m.slice(0, 300), updated_at: new Date().toISOString() }).eq("id", a.id).eq("refresh_token", a.refresh_token);
    if (usable) return { ...a, last_error: m };
    throw new VpError(`@${a.username} ${m}`);
  }
  const up = must(await db.from("vp_accounts").update(tokenRow(d)).eq("id", a.id).eq("refresh_token", a.refresh_token).select("*")) as AccRow[];
  return up[0] ?? (must(await db.from("vp_accounts").select("*").eq("id", a.id).single()) as AccRow);
}
async function ctx(db: SupabaseClient, id: unknown) {
  const a0 = await getAccount(db, id);
  const app = await loadApp(db, a0.app_code);
  return { app, acc: await fresh(db, app, a0) };
}

export async function listApps(db: SupabaseClient) {
  const r = must(await db.from("tts_apps").select("code,name,app_key,app_secret").order("code")) as (App & { name: string })[];
  return { apps: r.map((a) => ({ code: a.code, name: a.name, ready: !!(a.app_key && a.app_secret) })) };
}

const ACC_COLS = "id,app_code,username,avatar_url,user_type,region,granted_scopes,access_expires_at,refresh_expires_at,last_error,daily_limit,last_quota,authorized_by,created_at";
const sgToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
async function count(q: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const r = await q;
  if (r.error) throw new Error(r.error.message);
  return r.count ?? 0;
}
const usedOn = (db: SupabaseClient, id: string, date: string) => {
  const [a, b] = sgDayRange(date);
  return count(db.from("vp_jobs").select("id", { count: "exact", head: true }).eq("account_id", id).in("status", USES_QUOTA).gte("publish_started_at", a).lt("publish_started_at", b));
};
const OPEN: JobStatus[] = ["prechecking", "ready", "scheduled", "publishing", "processing", "missed"];

export async function listAccounts(db: SupabaseClient): Promise<{ accounts: Account[] }> {
  const rows = must(await db.from("vp_accounts").select(ACC_COLS).order("username")) as Account[];
  await Promise.all(rows.map(async (a) => {
    [a.posted_today, a.open_jobs] = await Promise.all([usedOn(db, a.id, sgToday()),
      count(db.from("vp_jobs").select("id", { count: "exact", head: true }).eq("account_id", a.id).in("status", OPEN))]);
  }));
  return { accounts: rows };
}
export async function saveAccount(db: SupabaseClient, id: unknown, limit: unknown) {
  const a = await getAccount(db, id);
  if (limit !== null && !(Number.isInteger(limit) && (limit as number) >= 1 && (limit as number) <= 100)) throw new VpError("每日上限填 1–100，或留空");
  must(await db.from("vp_accounts").update({ daily_limit: limit, updated_at: new Date().toISOString() }).eq("id", a.id));
}
export async function refreshAccount(db: SupabaseClient, id: unknown) {
  const { app, acc } = await ctx(db, id);
  await syncProfile(db, app, acc);
}
export async function disconnectAccount(db: SupabaseClient, id: unknown) {
  const a = await getAccount(db, id);
  const busy = must(await db.rpc("vp_disconnect", { p_id: a.id })) as number;
  if (busy) throw new VpError(`有 ${busy} 条正在发布，等结果出来再断开`);
}

// ---------- 商品 / 音乐 ----------
/** 商家 SKU（第一个代表 listing）：来自每晚 23:00 从 TikTok 同步的 SKU 主表，当天新上架的次日才有；读不到不影响选商品 */
async function skusOf(db: SupabaseClient, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  try {
    for (let from = 0; ids.length; from += 1000) {
      const rows = must(await db.from("sku_catalog").select("product_id,seller_sku").in("product_id", ids).order("product_id").order("sku_order").order("sku_id").range(from, from + 999)) as { product_id: string; seller_sku: string }[];
      for (const r of rows) if (r.seller_sku) out.set(r.product_id, [...(out.get(r.product_id) ?? []), r.seller_sku]);
      if (rows.length < 1000) break;
    }
  } catch (e) { console.error("[video-post] SKU", (e as Error).message); }
  return out;
}

/** 一次一页；页面连续读完全部商品后，在浏览器里搜索 / 排序（接口不能按 SKU 搜）。page_token = 「每页条数|TikTok 游标」 */
export async function listProducts(db: SupabaseClient, b: Record<string, unknown>) {
  const { app, acc } = await ctx(db, b.account_id);
  const own = OWN.includes(acc.user_type ?? "");
  type Amt = { amount?: string; minimum_amount?: string; currency?: string };
  type P = { id?: string; title?: string; price?: Amt & { original_price?: Amt; seller_discount_price?: Amt }; images?: { url?: string }[]; main_images?: { url?: string }[]; sales_count?: number };
  type D = { products?: P[]; next_page_token?: string; total_count?: number };
  const [, s, t] = /^(\d+)\|(.+)$/s.exec(str(b.page_token, 500)) ?? [];
  let size = s === "100" || (!s && own) ? 100 : 20;
  const read = () => own
    ? call<D>(app, acc.access_token, "GET", "/affiliate_creator/202509/shop_products", { query: { sort_field: "SALE", sort_order: "DESC", page_size: size, page_token: t } })
    : call<D>(app, acc.access_token, "GET", "/affiliate_creator/202405/showcases/products", { query: { origin: "SHOWCASE", page_size: size, page_token: t } });
  let d: D;
  try { d = await read(); } catch (e) {
    // 官方两份文档写的每页上限不同（100 / 20）：第一页被拒就用 20 再试
    if (t || size === 20 || !(e instanceof TtError) || /^10[56]\d{3}$/.test(String(e.code))) throw e;
    size = 20;
    d = await read();
  }
  const list = (d.products ?? []).filter((p) => p.id), skus = await skusOf(db, list.map((p) => String(p.id)));
  const products: Product[] = list.map((p) => {
    // 官号接口 price{amount,currency}；橱窗接口 price{seller_discount_price,original_price}{minimum_amount,currency}
    const a = p.price?.amount ? p.price : p.price?.seller_discount_price?.minimum_amount ? p.price.seller_discount_price : p.price?.original_price;
    return {
      id: String(p.id), title: p.title ?? "", price: [a?.amount ?? a?.minimum_amount, a?.currency].filter(Boolean).join(" "),
      image: httpsUrl(p.images?.[0]?.url ?? p.main_images?.[0]?.url), sales: p.sales_count ?? null, skus: skus.get(String(p.id)) ?? [],
    };
  });
  return { products, next: d.next_page_token ? `${size}|${d.next_page_token}` : null, total: d.total_count ?? null };
}
export async function searchMusic(db: SupabaseClient, b: Record<string, unknown>) {
  const { app, acc } = await ctx(db, b.account_id);
  const q = str(b.q, 100);
  if (!q) throw new VpError("输入音乐关键词");
  type M = { id?: string; title?: string; author?: string; cover_thumb?: { url_list?: string[] }; duration?: number; play_url?: { url_list?: string[] } };
  const d = await call<{ music?: M[] | M; next_page_token?: string; has_more?: boolean; search_id?: string }>(app, acc.access_token, "GET", "/affiliate_creator/202602/music/search", {
    query: { keyword: q, page_size: 10, page_token: str(b.page_token, 500), search_id: str(b.search_id, 200), region: acc.region?.slice(0, 2) /* 站点代码 PH2 / MX-AR → 国家 */ },
  });
  const list = Array.isArray(d.music) ? d.music : d.music ? [d.music] : [];
  const music: Music[] = list.filter((m) => m.id).map((m) => ({
    id: String(m.id), title: m.title ?? "", author: m.author ?? "", cover: httpsUrl(m.cover_thumb?.url_list?.[0]), duration: Number(m.duration) || 0, play: httpsUrl(m.play_url?.url_list?.[0]), relay: null as string | null,
  })).map((m) => (m.play ? { ...m, relay: `/api/public/hooks/co-media?${new URLSearchParams({ u: m.play, s: mediaSig(m.play) })}` } : m));
  return { music, next: d.has_more === false ? null : d.next_page_token || null, search_id: d.search_id ?? "" };
}

// ---------- 上传 ----------
type UploadRow = { id: string; account_id: string; file_name: string; mime: string; size_bytes: number; chunks: number; chunks_done: number; upload_url: string | null; upload_token: string | null; file_id: string | null };
const okUploadHost = (u: string) => {
  try {
    const x = new URL(u);
    if (process.env.VP_API_BASE && u.startsWith(process.env.VP_API_BASE)) return true;
    return x.protocol === "https:" && /(^|\.)(tiktokglobalshop\.com|tiktok-shops\.com|tiktokshop\.com)$/.test(x.hostname);
  } catch { return false; }
};

export async function uploadInit(db: SupabaseClient, b: Record<string, unknown>, who: string) {
  const size = Number(b.size), mime = str(b.mime, 40), name = (str(b.file_name, 150) || "video.mp4").replace(/[\\/\r\n"]/g, "_");
  if (!VIDEO_MIMES.includes(mime)) throw new VpError("只支持 MP4 / MOV / WebM");
  if (!Number.isSafeInteger(size) || size <= 0) throw new VpError("文件是空的");
  if (size > VIDEO_MAX) throw new VpError("视频超过 500MB");
  const { app, acc } = await ctx(db, b.account_id);
  const chunks = chunkRanges(size).length;
  let up: { upload_url?: string; upload_token?: string } = {};
  if (size > DIRECT_MAX) {
    up = await call(app, acc.access_token, "POST", "/open/202512/file/init", { json: { file_name: name, file_type: "video", file_size: size, total_chunk_count: chunks, target_path: "[POST]/affiliate_creator/202505/videos" } });
    if (!up.upload_url || !up.upload_token) throw new Error("TikTok 没有返回上传地址");
    if (!okUploadHost(up.upload_url)) throw new Error(`上传地址域名不在白名单：${up.upload_url.slice(0, 80)}`);
  }
  // 顺带清掉 90 天前的上传记录（任务里已存 file_id，不受影响）
  await db.from("vp_uploads").delete().lt("created_at", new Date(Date.now() - 90 * 86400_000).toISOString());
  const r = must(await db.from("vp_uploads").insert({ account_id: acc.id, file_name: name, mime, size_bytes: size, chunks, upload_url: up.upload_url ?? null, upload_token: up.upload_token ?? null, created_by: who }).select("id").single()) as { id: string };
  return { upload_id: r.id, chunks };
}

export async function uploadChunk(db: SupabaseClient, id: string, n: number, buf: ArrayBuffer) {
  if (!isUuid(id)) throw new VpError("上传记录无效");
  const u = must(await db.from("vp_uploads").select("*").eq("id", id).maybeSingle()) as UploadRow | null;
  if (!u) throw new VpError("上传记录不存在，重新上传");
  if (u.file_id) return { done: true };
  const range = chunkRanges(Number(u.size_bytes))[n - 1];
  if (!range) throw new VpError("分片序号无效");
  if (buf.byteLength !== range[1] - range[0]) throw new VpError(`分片大小不对（${buf.byteLength} / ${range[1] - range[0]}）`);
  const { app, acc } = await ctx(db, u.account_id);
  let fileId = "";
  if (!u.upload_url) {
    const form = new FormData();
    form.append("data", new Blob([buf], { type: u.mime }), u.file_name);
    const d = await call<{ video_file?: { id?: string } }>(app, acc.access_token, "POST", "/affiliate_creator/202505/videos/video_files", { form, timeout: 90_000 });
    fileId = d.video_file?.id ?? "";
    if (!fileId) throw new Error("TikTok 没有返回文件 ID");
  } else {
    const url = new URL(u.upload_url);
    url.searchParams.set("upload_token", u.upload_token ?? "");
    url.searchParams.set("chunk_num", String(n));
    url.searchParams.set("app_key", app.app_key);
    const d = await readTt<{ resource_id?: string }>(() => fetch(url, { method: "PUT", headers: { "Content-Type": u.mime, "x-tts-access-token": acc.access_token }, body: buf, signal: AbortSignal.timeout(90_000) }));
    fileId = d.resource_id ?? "";
    if (n === u.chunks && !fileId) throw new Error("最后一片传完但 TikTok 没有返回文件 ID");
  }
  must(await db.from("vp_uploads").update({ chunks_done: n, ...(fileId ? { file_id: fileId, upload_token: null, upload_url: null } : {}) }).eq("id", id));
  return { done: !!fileId };
}

export async function uploadCover(db: SupabaseClient, accountId: string, mime: string, buf: ArrayBuffer) {
  if (!["image/jpeg", "image/png"].includes(mime)) throw new VpError("封面只支持 JPG / PNG");
  if (!buf.byteLength || buf.byteLength > COVER_MAX) throw new VpError("封面为空或超过 10MB");
  const { app, acc } = await ctx(db, accountId);
  const form = new FormData();
  form.append("data", new Blob([buf], { type: mime }), mime === "image/png" ? "cover.png" : "cover.jpg");
  const d = await call<{ photo_file?: { photo_uri?: string } }>(app, acc.access_token, "POST", "/affiliate_creator/202511/photos/photo_files", { form, timeout: 60_000 });
  if (!d.photo_file?.photo_uri) throw new Error("TikTok 没有返回封面地址");
  return { cover_uri: d.photo_file.photo_uri };
}

// ---------- 任务 ----------
type JobRow = Job & { file_id: string; cover_uri: string | null; cover_ms: number | null; precheck_task_id: string | null; updated_at: string };
const JOB_COLS = "id,account_id,username,file_name,duration_ms,mode,status,scheduled_at,caption,product_id,product_title,product_image,anchor_title,thumb,music_id,music_title,is_ai,precheck,video_id,error,publish_started_at,published_at,published_by,created_by,created_at";
const getJob = async (db: SupabaseClient, id: unknown): Promise<JobRow> => {
  if (!isUuid(id)) throw new VpError("任务无效");
  const j = must(await db.from("vp_jobs").select("*").eq("id", id).maybeSingle()) as JobRow | null;
  if (!j) throw new VpError("任务不存在");
  return j;
};
/** 只有状态还是 from（且满足 when）时才改，防止两边同时操作互相覆盖；返回是否改到 */
async function move(db: SupabaseClient, id: string, from: readonly JobStatus[], patch: Record<string, unknown>, when: { mode?: string; dueBefore?: string } = {}): Promise<boolean> {
  let q = db.from("vp_jobs").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id).in("status", from as JobStatus[]);
  if (when.mode) q = q.eq("mode", when.mode);
  if (when.dueBefore) q = q.lt("scheduled_at", when.dueBefore);
  return (must(await q.select("id")) as unknown[]).length > 0;
}

/** 当日名额：已用 + 同日已排；超过就不让排 */
async function assertQuota(db: SupabaseClient, acc: AccRow, date: string, exceptJob?: string) {
  const lim = effectiveLimit(acc);
  if (!lim) return;
  const [a, b] = sgDayRange(date);
  let q = db.from("vp_jobs").select("id", { count: "exact", head: true }).eq("account_id", acc.id).in("status", ["prechecking", "scheduled"]).eq("mode", "schedule").gte("scheduled_at", a).lt("scheduled_at", b);
  if (exceptJob) q = q.neq("id", exceptJob);
  const [used, planned] = await Promise.all([usedOn(db, acc.id, date), count(q)]);
  // 这里只是提前提醒；真正不超名额靠 vp_claim 在发布那一刻锁账号后再数
  if (used + planned >= lim) throw new VpError(`@${acc.username} ${date} 已有 ${used + planned} 条，每日上限 ${lim}`);
}

export async function createJob(db: SupabaseClient, b: Record<string, unknown>, who: string) {
  const mode = b.mode === "schedule" ? "schedule" : b.mode === "now" ? "now" : null;
  if (!mode) throw new VpError("没选发布方式");
  const caption = typeof b.caption === "string" ? b.caption.trim() : "";
  const anchor = str(b.anchor_title, 200), productId = str(b.product_id, 40);
  const bad = captionError(caption) ?? anchorError(anchor) ?? (/^\d+$/.test(productId) ? null : "没选商品");
  if (bad) throw new VpError(bad);
  let at: string | null = null;
  if (mode === "schedule") {
    at = str(b.scheduled_at, 40);
    const e = scheduleError(at);
    if (e) throw new VpError(e);
    at = new Date(at).toISOString();
  }
  const dur = Number(b.duration_ms), duration = Number.isInteger(dur) && dur > 0 ? dur : null;
  const cms = Number(b.cover_ms), coverMs = b.cover_ms != null && Number.isInteger(cms) && cms >= 0 && (!duration || cms <= duration) ? Math.min(cms, duration ? Math.max(0, duration - 100) : cms) : null; // 离结尾至少 0.1 秒：转码后实际时长可能略短
  const thumb = typeof b.thumb === "string" && b.thumb.length <= 20_000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(b.thumb) ? b.thumb : null;
  if (!isUuid(b.client_key)) throw new VpError("页面版本太旧，刷新后再提交");
  if (!isUuid(b.upload_id)) throw new VpError("视频还没传完");
  const u = must(await db.from("vp_uploads").select("*").eq("id", b.upload_id).maybeSingle()) as UploadRow | null;
  if (!u?.file_id) throw new VpError("视频还没传完");
  if (u.account_id !== b.account_id) throw new VpError("视频是给另一个账号传的，重新上传");
  const { app, acc } = await ctx(db, u.account_id);
  await assertQuota(db, acc, at ? sgStamp(at).slice(0, 10) : sgToday());
  // 先建任务（upload_id 唯一：重复点提交只会成功一次），再开预审；预审开不起来就删掉任务，视频可再用
  const ins = await db.from("vp_jobs").insert({
    client_key: b.client_key, account_id: acc.id, username: acc.username, upload_id: u.id, file_id: u.file_id, file_name: u.file_name, duration_ms: duration, mode, status: "prechecking", scheduled_at: at,
    caption, product_id: productId, product_title: str(b.product_title, 300), product_image: httpsUrl(b.product_image), anchor_title: anchor,
    cover_uri: str(b.cover_uri, 300) || null, cover_ms: coverMs, thumb, music_id: /^\d+$/.test(str(b.music_id, 40)) ? str(b.music_id, 40) : null, music_title: str(b.music_title, 200) || null,
    is_ai: b.is_ai === true, created_by: who,
  }).select("id").single();
  if (ins.error?.code === "23505") throw new VpError("这条已经提交过了，去「排程」看");
  const id = (must(ins) as { id: string }).id;
  try {
    const d = await call<{ precheck?: { task_id?: string } }>(app, acc.access_token, "POST", "/affiliate_creator/202511/videos/precheck_task", { json: { video_info: { file_id: u.file_id }, product_link_info: { product_id: productId, title: anchor } } });
    if (!d.precheck?.task_id) throw new Error("TikTok 没有返回预审任务");
    must(await db.from("vp_jobs").update({ precheck_task_id: d.precheck.task_id }).eq("id", id));
  } catch (e) {
    await db.from("vp_jobs").delete().eq("id", id).eq("status", "prechecking");
    throw new VpError(`预审提交失败：${(e as Error).message}`);
  }
  return { id };
}

type RawRes = { status?: string; issues?: { risk?: string; code?: string; suggestions?: string[] | string }[] };
const issues = (r?: RawRes): Issue[] => (r?.issues ?? []).slice(0, 20).map((i) => ({ risk: i.risk, code: i.code, suggestions: ([] as string[]).concat(i.suggestions ?? []) }));

/** 预审进行中的任务：查一次结果。返回最新状态 */
async function checkPrecheck(db: SupabaseClient, j: JobRow): Promise<JobStatus> {
  if (!j.precheck_task_id) return j.status;
  const { app, acc } = await ctx(db, j.account_id);
  const d = await call<{ precheck_task?: { violation_check_result?: RawRes; good_quality_check_result?: RawRes } }>(app, acc.access_token, "GET", `/affiliate_creator/202601/videos/precheck_tasks/${j.precheck_task_id}`, { timeout: 15_000 });
  const v = d.precheck_task?.violation_check_result, g = d.precheck_task?.good_quality_check_result;
  const precheck: Precheck = { violation: { status: v?.status ?? "PROCESSING", issues: issues(v) }, quality: g?.status ? { status: g.status, issues: issues(g) } : null };
  if (precheck.violation.status === "PROCESSING") return "prechecking";
  const ok = precheck.violation.status === "SUCCESS";
  const next: JobStatus = !ok ? "blocked" : j.mode === "now" ? "ready" : "scheduled";
  // 查结果期间用户可能改成了定时 / 取消：没改到就以库里为准
  if (await move(db, j.id, ["prechecking"], { status: next, precheck, error: ok ? null : "预审未通过" }, { mode: j.mode })) return next;
  const cur = await getJob(db, j.id);
  return cur.status === "prechecking" && cur.mode !== j.mode ? checkPrecheck(db, cur) : cur.status;
}

/** 查一次发布结果 */
async function checkPosted(db: SupabaseClient, j: JobRow): Promise<JobStatus> {
  if (!j.video_id) return j.status;
  const { app, acc } = await ctx(db, j.account_id);
  const d = await call<{ video?: { post_status?: string; post_time?: string | number } }>(app, acc.access_token, "GET", `/affiliate_creator/202509/videos/${j.video_id}/status`);
  const s = d.video?.post_status, t = Number(d.video?.post_time);
  if (s === "SUCCESS") {
    await move(db, j.id, ["processing", "unknown"], { status: "published", error: null, published_at: new Date(t > 1e9 ? t * 1000 : Date.now()).toISOString() });
    return "published";
  }
  if (s === "FAIL") {
    await move(db, j.id, ["processing", "unknown"], { status: "failed", error: "TikTok 处理后发布失败" });
    return "failed";
  }
  return j.status;
}

/** 发布一条。先用 vp_claim 原子抢占（状态、到点、名额一起判），抢不到就不发，保证同一条只提交一次 */
export async function publishJob(db: SupabaseClient, id: string, who: string, kind: "user" | "auto" | "cron" = "user", pollMs = 0): Promise<JobStatus> {
  const j = await getJob(db, id);
  if (!PUBLISHABLE.includes(j.status)) throw new VpBusy(`当前状态「${STATUS_LABEL[j.status]}」不能发布`);
  if (j.precheck?.violation.status !== "SUCCESS") throw new VpError("预审没通过，不能发布");
  const { app, acc } = await ctx(db, j.account_id);
  const lim = effectiveLimit(acc), got = must(await db.rpc("vp_claim", { p_id: id, p_kind: kind, p_limit: lim, p_by: who })) as string;
  if (got === "limit") throw new VpError(`@${acc.username} 今天已发满 ${lim} 条`);
  if (got !== "ok") throw new VpBusy("这条已经在发布或被改动，刷新后再看");
  // 抢到后重读：文案可能刚被改过
  const c = await getJob(db, id);
  let videoId = "";
  try {
    const d = await call<{ video?: { id?: string }; quota?: string }>(app, acc.access_token, "POST", "/affiliate_creator/202607/videos", {
      json: {
        video_info: {
          file_id: c.file_id, title: c.caption, is_ai_generated: c.is_ai,
          ...(c.cover_uri ? { cover_uri: c.cover_uri } : c.cover_ms != null ? { cover_timestamp_ms: c.cover_ms } : {}), ...(c.music_id ? { music_id: c.music_id } : {}),
        },
        product_link_info: { product_id: c.product_id, title: c.anchor_title },
      },
      timeout: 60_000,
    });
    videoId = d.video?.id ?? "";
    if (d.quota) await db.from("vp_accounts").update({ last_quota: d.quota }).eq("id", acc.id);
  } catch (e) {
    const unclear = !(e instanceof TtError) || !isDefiniteReject(e.code);
    const status: JobStatus = unclear ? "unknown" : "failed";
    await move(db, id, ["publishing"], { status, error: `${unclear ? "不确定是否已发出，去 TikTok 核对：" : ""}${(e as Error).message}`.slice(0, 500) });
    return status;
  }
  if (!videoId) {
    await move(db, id, ["publishing"], { status: "unknown", error: "TikTok 没有返回视频 ID，去 TikTok 核对" });
    return "unknown";
  }
  await move(db, id, ["publishing"], { status: "processing", video_id: videoId });
  let st: JobStatus = "processing";
  for (const end = Date.now() + pollMs; st === "processing" && Date.now() < end;) {
    await sleep(4000);
    try { st = await checkPosted(db, await getJob(db, id)); } catch { break; /* 查询失败不影响已提交，之后再查 */ }
  }
  return st;
}

/** 提交后超过 10 分钟仍停在 publishing（函数中途被回收）→ 待核对 */
const reapStuck = (db: SupabaseClient) =>
  db.from("vp_jobs").update({ status: "unknown", error: "提交过程中断，不确定是否已发出，去 TikTok 核对", updated_at: new Date().toISOString() })
    .eq("status", "publishing").lt("publish_started_at", new Date(Date.now() - STUCK_MINUTES * 60_000).toISOString()).select("*");

/** 页面开着时定时调用：刷新这几条的预审 / 发布结果；「立即发布」的预审通过后（30 分钟内）直接发 */
export async function syncJobs(db: SupabaseClient, ids: unknown, who: string) {
  must(await reapStuck(db));
  const list = (Array.isArray(ids) ? ids : []).filter(isUuid).slice(0, 20);
  if (!list.length) return { jobs: [] };
  const rows = must(await db.from("vp_jobs").select("*").in("id", list)) as JobRow[];
  await Promise.all(rows.map(async (j) => {
    try {
      if (j.status === "prechecking" || j.status === "ready") {
        if (j.status === "prechecking") await checkPrecheck(db, j);
        const c = await getJob(db, j.id);
        if (c.status === "ready" && isLive(c)) await publishJob(db, j.id, j.created_by || who, "auto");
      } else if (j.status === "processing" || (j.status === "unknown" && j.video_id)) await checkPosted(db, j);
    } catch (e) {
      if (e instanceof VpBusy) return;
      await move(db, j.id, ["prechecking", "ready", "processing"], { error: (e as Error).message.slice(0, 500) });
    }
  }));
  return { jobs: must(await db.from("vp_jobs").select(JOB_COLS).in("id", list)) as unknown as Job[] };
}

export async function listJobs(db: SupabaseClient, b: Record<string, unknown>) {
  const size = Math.min(100, Math.max(1, Number(b.size) || 20)), page = Math.max(0, Number(b.page) || 0);
  const from = str(b.from, 10), to = str(b.to, 10), text = str(b.q, 80).replace(/[%*\\"]/g, " ").trim(); // 值放在双引号里，逗号 / 点 / 括号可照常搜
  const isDay = (d: string) => /^\d{4}-\d\d-\d\d$/.test(d);
  type G = (typeof STATUS_GROUPS)[number];
  // 日期只筛已发布（提交时间）、已取消（取消时间）；待发布 / 需处理永远全部显示，免得漏看
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- supabase-js 链式类型过深，tsc 推不出
  const apply = (q: any, g: G | typeof ALL) => {
    q = q.in("status", g.s);
    if (isUuid(b.account_id)) q = q.eq("account_id", b.account_id);
    if (text) q = q.or([...["caption", "product_title", "username"].map((c) => `${c}.ilike."*${text.replace(/^@/, "")}*"`), `product_id.eq."${text}"`].join(","));
    // 「全部」里日期也只筛已发布的
    if (g.k === "all") return isDay(from) && isDay(to) ? q.or(`status.neq.published,and(publish_started_at.gte."${sgDayRange(from)[0]}",publish_started_at.lt."${sgDayRange(to)[1]}")`) : q;
    const col = g.k === "done" ? "publish_started_at" : g.k === "cancelled" ? "updated_at" : null;
    return col && isDay(from) && isDay(to) ? q.gte(col, sgDayRange(from)[0]).lt(col, sgDayRange(to)[1]) : q;
  };
  const ALL = { k: "all", s: STATUS_GROUPS.filter((x) => x.k !== "cancelled").flatMap((x) => [...x.s]) } as const;
  const g = STATUS_GROUPS.find((x) => x.k === b.group) ?? ALL;
  const q = apply(db.from("vp_jobs").select(JOB_COLS), g);
  // 待发布按时间近→远（立即发布的在最前），其余新→旧；全部 = 没提交过的在前（近→远），提交过的在后（新→旧）
  const sorted = g.k === "all" ? q.order("publish_started_at", { ascending: false, nullsFirst: true }).order("scheduled_at", { ascending: true, nullsFirst: true }) : g.k === "todo" ? q.order("scheduled_at", { ascending: true, nullsFirst: true }) : q.order(g.k === "done" ? "publish_started_at" : "updated_at", { ascending: false });
  const [rows, ns] = await Promise.all([
    sorted.order("id").range(page * size, page * size + size - 1) as Promise<{ data: unknown[] | null; error: { message: string; code?: string } | null }>,
    Promise.all(STATUS_GROUPS.map((x) => count(apply(db.from("vp_jobs").select("id", { count: "exact", head: true }), x)))),
  ]);
  const counts: Record<string, number> = Object.fromEntries(STATUS_GROUPS.map((x, i) => [x.k, ns[i]]));
  counts.all = counts.todo + counts.alert + counts.done;
  // 翻到超出范围的页：PostgREST 报 PGRST103，当空页处理，前端会回到最后一页
  if (rows.error && rows.error.code !== "PGRST103") must(rows);
  return { jobs: (rows.data ?? []) as unknown as Job[], total: counts[g.k] as number, counts };
}

/** 已发布视频的成效：店铺令牌查 TikTok Shop 视频分析，每站点每 60 天一次调用，不落库（页面留 10 分钟缓存） */
export async function jobStats(db: SupabaseClient, ids: unknown) {
  const list = (Array.isArray(ids) ? ids : []).filter(isUuid).slice(0, 100);
  if (!list.length) return { stats: {}, notes: [] };
  const rows = must(await db.from("vp_jobs").select("video_id,published_at,vp_accounts(region)").in("id", list).eq("status", "published").not("video_id", "is", null).not("published_at", "is", null)) as unknown as { video_id: string; published_at: string; vp_accounts: { region: string | null } | null }[];
  const bySite = new Map<string, { id: string; from: string }[]>(), notes = new Set<string>();
  for (const r of rows) {
    const c = r.vp_accounts?.region;
    if (!c) { notes.add("账号已断开，查不到成效"); continue; }
    const from = sgStamp(new Date(Date.parse(r.published_at) - 86400_000).toISOString()).slice(0, 10); // 早一天：站点当地日期可能比新加坡早
    bySite.set(c, [...(bySite.get(c) ?? []), { id: r.video_id, from }]);
  }
  const stats: Record<string, Stat> = {};
  if (!bySite.size) return { stats, notes: [...notes] };
  const shops = await shopsByCountry(db), today = sgToday(), n = (x: unknown) => Number(x) || 0;
  type Perf = { sales?: { overall?: Record<string, unknown> & { gmv?: { amount?: string; currency?: string } } }; traffic?: Record<string, unknown> };
  await Promise.all([...bySite].map(async ([site, vids]) => {
    const shop = shops.get(site);
    if (!shop) return void notes.add(`${site} 没有店铺授权，查不到成效`);
    const mine: Record<string, Stat> = {};
    for (const [i, [a, b]] of statWindows(vids.map((v) => v.from).sort()[0], today).entries()) {
      const part = [...new Set(vids.filter((v) => v.from < b).map((v) => v.id))];
      if (!part.length) continue;
      if (i) await sleep(1000);
      let r: { latest_available_date?: string; videos?: { video_id?: string; video?: { id?: string }; performance?: { intervals?: Perf[] } }[] };
      try {
        r = await call({ code: site, app_key: shop.app_key, app_secret: shop.app_secret }, shop.access_token, "GET", "/analytics/202609/shop_videos/batch_performance", { query: { shop_cipher: shop.shop_cipher ?? undefined, video_ids: part.join(","), start_date_ge: a, end_date_lt: b, currency: "LOCAL" } });
      } catch (e) { return void notes.add(`${site} 成效读取失败：${(e as Error).message}`); } // 缺一段就整站不给数，免得把部分当累计
      for (const v of r.videos ?? []) {
        const id = String(v.video_id ?? v.video?.id ?? "");
        for (const x of v.performance?.intervals ?? []) { // 这段时间没数据的视频返回 VIDEO_NOT_FOUND，没有 performance
          const s = x.sales?.overall ?? {}, t = x.traffic ?? {}, o = mine[id];
          mine[id] = {
            views: n(o?.views) + n(t.views), likes: n(o?.likes) + n(t.likes), comments: n(o?.comments) + n(t.comments), shares: n(o?.shares) + n(t.shares), followers: n(o?.followers) + n(t.new_followers),
            impressions: n(o?.impressions) + n(s.product_impressions), clicks: n(o?.clicks) + n(s.product_clicks), items: n(o?.items) + n(s.items_sold), gmv: n(o?.gmv) + n(s.gmv?.amount),
            currency: s.gmv?.currency ?? o?.currency ?? "", asOf: o?.asOf ?? r.latest_available_date ?? "",
          };
        }
      }
    }
    Object.assign(stats, mine);
  }));
  return { stats, notes: [...notes] };
}

export async function updateJob(db: SupabaseClient, b: Record<string, unknown>) {
  const j = await getJob(db, b.id);
  const caption = typeof b.caption === "string" ? b.caption.trim() : j.caption;
  const e = captionError(caption);
  if (e) throw new VpError(e);
  const patch: Record<string, unknown> = { caption };
  if (b.scheduled_at && (j.scheduled_at === null || Date.parse(String(b.scheduled_at)) !== Date.parse(j.scheduled_at) || j.status === "missed")) {
    const at = str(b.scheduled_at, 40), se = scheduleError(at);
    if (se) throw new VpError(se);
    await assertQuota(db, await getAccount(db, j.account_id), sgStamp(at).slice(0, 10), j.id);
    Object.assign(patch, { scheduled_at: new Date(at).toISOString(), mode: "schedule", error: null, ...(j.status === "prechecking" ? {} : { status: j.precheck?.violation.status === "SUCCESS" ? "scheduled" : "prechecking" }) });
  }
  if (!EDITABLE.includes(j.status) || !(await move(db, j.id, [j.status], patch))) throw new VpError("这条已经开始发布或状态已变，刷新后再看");
}
export async function cancelJob(db: SupabaseClient, id: unknown) {
  const j = await getJob(db, id);
  if (!(await move(db, j.id, [...EDITABLE, "blocked"], { status: "cancelled", error: null }))) throw new VpError("这条已经开始发布或已结束，不能取消");
}
/** 待核对 → 人工确认结果 */
export async function resolveJob(db: SupabaseClient, id: unknown, ok: unknown, who: string) {
  const j = await getJob(db, id);
  const done = await move(db, j.id, ["unknown"], ok === true ? { status: "published", error: `${who} 人工确认已发布`, published_at: j.publish_started_at } : { status: "failed", error: `${who} 人工确认没发出` });
  if (!done) throw new VpError("状态已变，刷新后再看");
}

// ---------- 标签组 ----------
export async function listTags(db: SupabaseClient) {
  return { groups: must(await db.from("vp_tag_groups").select("id,name,tags").order("name")) };
}
export async function saveTags(db: SupabaseClient, b: Record<string, unknown>, who: string) {
  const name = str(b.name, 30), tags = (Array.isArray(b.tags) ? b.tags : []).map((t) => str(t, 100)).filter((t) => /^[\p{L}\p{M}\p{N}_]+$/u.test(t)).slice(0, 50);
  if (!name) throw new VpError("组名必填");
  if (!tags.length) throw new VpError("至少一个标签");
  const row = { name, tags, updated_by: who, updated_at: new Date().toISOString() };
  const r = isUuid(b.id) ? await db.from("vp_tag_groups").update(row).eq("id", b.id) : await db.from("vp_tag_groups").insert(row);
  if (r.error?.code === "23505") throw new VpError("组名已存在");
  must(r);
}
export async function deleteTags(db: SupabaseClient, id: unknown) {
  if (!isUuid(id)) throw new VpError("标签组无效");
  must(await db.from("vp_tag_groups").delete().eq("id", id));
}

// ---------- 定时 ----------
/** 一轮定时：预审结果 → 到点发布 → 查发布结果 → 续令牌。返回要通知的问题 */
export async function runTick(db: SupabaseClient, budgetMs = 200_000) {
  const t0 = Date.now(), left = () => budgetMs - (Date.now() - t0);
  const out = { published: 0, processing: 0, failed: 0, unknown: 0, missed: 0, prechecked: 0, refreshed: 0, errors: [] as string[], alerts: [] as string[] };
  const alert = (j: { username: string; scheduled_at: string | null; product_title: string }, what: string) =>
    out.alerts.push(`@${j.username} ${sgStamp(j.scheduled_at).slice(5) || "立即发布"} ${what} · ${j.product_title.slice(0, 40)}`);

  for (const j of must(await reapStuck(db)) as JobRow[]) { out.unknown++; alert(j, "提交中断，待核对"); }

  const late = new Date(Date.now() - MISS_MINUTES * 60_000).toISOString();
  const missed = must(await db.from("vp_jobs").select("*").in("status", ["scheduled", "prechecking"]).eq("mode", "schedule").lt("scheduled_at", late).limit(100)) as JobRow[];
  for (const j of missed) {
    const why = j.error ?? (j.status === "prechecking" ? "到点时预审还没结果" : `超过排程时间 ${MISS_MINUTES} 分钟没发出`);
    // 预审没结果的标「错过」后不能直接发（vp_claim 会拦），改时间会回到预审
    if (await move(db, j.id, [j.status], { status: "missed", error: why }, { dueBefore: late })) { out.missed++; alert(j, `错过时间：${why}`); }
  }

  // 先发到点的，再查预审：预审接口慢不能挤掉发布
  const due = must(await db.from("vp_jobs").select("*").eq("status", "scheduled").lte("scheduled_at", new Date().toISOString()).order("scheduled_at").limit(50)) as JobRow[];
  for (const j of due) {
    if (left() < 90_000) break; // 留够一次提交的时间，剩下的下一轮发
    try {
      const s = await publishJob(db, j.id, "定时", "cron");
      if (s === "failed" || s === "unknown") { out[s]++; alert(j, `${s === "failed" ? "失败" : "待核对"}：${(await getJob(db, j.id)).error ?? ""}`); } else out.processing++;
    } catch (e) {
      if (e instanceof VpBusy) continue;
      // 还没提交就出错（令牌、名额、网络）：留在排程里，下一轮再试，30 分钟后转「错过」；第一次出错就通知，不等到下一个窗口
      const m = (e as Error).message;
      out.errors.push(`发布 @${j.username}：${m}`);
      if (!j.error) alert(j, `没发出，${MISS_MINUTES} 分钟内会重试：${m}`);
      await move(db, j.id, ["scheduled"], { error: m.slice(0, 500) });
    }
  }

  // 预审最多用 60 秒。「立即发布」由打开的页面推进，超过 30 分钟没人管才在这里收尾（转待发布，不自动发）
  const preEnd = Date.now() + 60_000;
  for (const j of must(await db.from("vp_jobs").select("*").eq("status", "prechecking").or(`mode.eq.schedule,created_at.lt."${late}"`).order("scheduled_at", { nullsFirst: false }).limit(20)) as JobRow[]) {
    if (Date.now() > preEnd || left() < 60_000) break;
    try {
      if (!j.precheck_task_id) {
        if (Date.parse(j.created_at) < Date.parse(late) && await move(db, j.id, ["prechecking"], { status: "blocked", error: "预审没提交成功，复制到新建重发" })) alert(j, "预审没提交成功，不会发布");
        continue;
      }
      const s = await checkPrecheck(db, j);
      if (s !== "prechecking") out.prechecked++;
      if (s === "blocked") alert(j, "预审未过，不会发布");
      if (s === "ready") alert(j, "预审已过但页面已关，没有发出，到「待发布」里手动发");
    } catch (e) { out.errors.push(`预审 @${j.username}：${(e as Error).message}`); }
  }
  if (due.length && left() > 40_000) await sleep(15_000);

  for (const j of must(await db.from("vp_jobs").select("*").eq("status", "processing").order("publish_started_at").limit(50)) as JobRow[]) {
    if (left() < 30_000) break;
    try {
      const s = await checkPosted(db, j);
      if (s === "published") { out.published++; out.processing = Math.max(0, out.processing - 1); }
      if (s === "failed") { out.failed++; alert(j, "TikTok 处理后发布失败"); }
    } catch (e) { out.errors.push(`查结果 @${j.username}：${(e as Error).message}`); }
  }

  const soon = new Date(Date.now() + 48 * 3600_000).toISOString();
  for (const a of must(await db.from("vp_accounts").select("*").lt("access_expires_at", soon).order("access_expires_at").limit(20)) as AccRow[]) {
    if (left() < 25_000) break;
    try {
      const n = await fresh(db, await loadApp(db, a.app_code), a, 48 * 3600_000);
      if (n.refresh_token !== a.refresh_token) out.refreshed++;
      if (n.last_error && !a.last_error) out.alerts.push(`@${a.username} ${n.last_error}，${sgStamp(a.access_expires_at)} 前重新授权`); // 只在第一次失败时通知
    } catch (e) {
      out.errors.push((e as Error).message);
      if (!a.last_error) out.alerts.push(`${(e as Error).message}，要重新授权`);
    }
  }
  return out;
}

