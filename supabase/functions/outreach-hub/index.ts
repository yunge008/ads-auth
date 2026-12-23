// 达人建联第 3–5 步：定向计划管理 / 对话分析 / 重点达人（1223.743，负责人 2026-12-23）。
// **对 TikTok 只读**：只调 5 个查询接口（TT_PATHS），本函数里没有建计划、改计划、建会话、发消息的代码；发往其他路径直接报错。
//
// Body: { action, ... }
//   sync_step { force? }                定时 / 管理员：最多 4 家店并行各跑 ≤60 秒，计划 → 联盟订单 → 聊天，进度存 outreach_hub_shops
//   status                              各店同步时间与报错
//   plans { from, to }                  计划列表 + 期内出单组合（页面切 按 PID / 按达人 / 计划到期）
//   vids { from, to, shop_id, kind, plan, pid, handle }  展开到内容（VID）
//   comm_plans                          进行中定向计划里，佣金率超出默认范围的商品（站长 / 管理员）
//   comm { from, to }                   订单佣金对账（站长 / 管理员）
//   plan_owner { tc_id, bd }            管理员指定计划建立人（bd 空 = 恢复自动解析）
//   chat_stats { from, to, group, shop_id? }   group = bd / month / tpl
//   chat_creator { handle }             某达人的对话（只读）
//   key_list                            重点达人名单（按设置里的门槛）
//   settings_get / settings_set { key: key_creator | tc_plan, value }   改设置仅管理员；key: tc_comm（佣金默认范围）站长也能改
//   remind_list / remind_mark { items } 仅定时路由：该提醒的重点达人；发出飞书后记时间
// 权限：页面权限 outreach；一般用户只看自己（归属或计划建立人 = 账号名），站长 / 管理员看全部。
import { corsHeaders } from "../_shared/feishu.ts";
import { admin, sameName, seesAll, verifyPasscode, type AppAccount } from "../_shared/auth.ts";
import { cronAuthed } from "../_shared/cron.ts";
import { normalizeHandle, ttsCall, type TtsResult } from "../_shared/tts.ts";
import { sitePool } from "../_shared/ownership.ts";
import { dutyStaff, type SitePermission } from "../_shared/siteDuty.ts";
import { readPaged } from "../_shared/paged.ts";
import { cleanRule, commOut, dueDays, NO_RANGE, ownerOf, rangeFor, type CommRule, planCreator, toMsg, type Msg, type OwnRow, type RawMsg } from "../_shared/outreach-hub.ts";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const err = (msg: string, status = 400) => Object.assign(new Error(msg), { status });

const SOFT_MS = 60_000; // 单步时间；4 家店并行约 650 次调用，避开函数 CPU 上限
const SHOPS_PER_STEP = 4;
const CHAT_BACK_DAYS = 14; // 聊天首次回看天数
const MSG_PAGES = 10; // 单个会话最多翻 10 页（200 条）

const sgToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const rpc = async <T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> => {
  const { data, error } = await admin().rpc(fn, args);
  if (error) throw new Error(/schema cache/.test(error.message) ? "SQL 20261223160000 未执行" : `${fn}：${error.message}`);
  return data as T;
};

// ── 店铺 ──────────────────────────────────────────────────────────────────
type Shop = { shop_id: string; shop_cipher: string; shop_name: string | null; region: string | null; app_code: string | null; access_token: string; scopes: string[] | null };
const siteOf = (s: { region: string | null; app_code: string | null }) => (s.app_code && s.app_code !== "sea" ? s.app_code : s.region ?? "").toUpperCase();
/** 有联盟权限的店（US 没有 seller.affiliate_collaboration.read，不同步也不报错） */
async function affShops(): Promise<Shop[]> {
  const { data, error } = await admin().from("tts_shops").select("shop_id,shop_cipher,shop_name,region,app_code,access_token,scopes");
  if (error) throw new Error(error.message);
  return ((data ?? []) as Shop[]).filter((s) => (s.scopes ?? []).includes("seller.affiliate_collaboration.read"));
}
async function perms(): Promise<SitePermission[]> {
  const { data, error } = await admin().from("staff_site_permissions").select("staff_name,country,start_date,end_date");
  if (error) throw new Error(error.message);
  return (data ?? []) as SitePermission[];
}
const KEYS = { key_creator: "key_creator", tc_plan: "tc_plan" } as const;
type KeySet = { days: number; min_samples: number; min_orders: number; min_gmv: number; mode: "and" | "or"; remind: boolean; remind_days: number; quiet_days: number };
type TcSet = { expire_days: number; aliases: Record<string, string> };
async function settings(): Promise<{ key_creator: KeySet; tc_plan: TcSet }> {
  const { data, error } = await admin().from("outreach_settings").select("key,value").in("key", Object.values(KEYS));
  if (error) throw new Error(error.message);
  const m = Object.fromEntries((data ?? []).map((r: { key: string; value: unknown }) => [r.key, r.value]));
  if (!m.key_creator || !m.tc_plan) throw new Error("SQL 20261223160000 未执行");
  return m as { key_creator: KeySet; tc_plan: TcSet };
}

// ── TikTok 只读调用 ────────────────────────────────────────────────────────
const TT_PATHS = [
  /^POST \/affiliate_seller\/202508\/target_collaborations\/search$/,
  /^GET \/affiliate_seller\/202508\/target_collaborations\/\d+$/,
  /^POST \/affiliate_seller\/202410\/orders\/search$/,
  /^GET \/affiliate_seller\/202412\/conversations$/,
  /^GET \/affiliate_seller\/202412\/conversation\/\d+\/messages$/,
];
async function tt<T>(shop: Shop, method: "GET" | "POST", path: string, query: Record<string, string | number | boolean>, body?: unknown): Promise<T> {
  if (!TT_PATHS.some((p) => p.test(`${method} ${path}`))) throw new Error(`outreach-hub 只读：不允许 ${method} ${path}`);
  const r: TtsResult<T> = await ttsCall<T>({ method, path, accessToken: shop.access_token, shopCipher: shop.shop_cipher, query, body, timeoutMs: 20_000 });
  if (r.code !== 0) throw Object.assign(new Error(`${path.split("/").slice(3).join("/")} code=${r.code ?? r.http_status} ${r.message} request_id=${r.request_id}`), { code: r.code });
  return (r.data ?? {}) as T;
}
async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  const q = [...items];
  await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { for (let x = q.shift(); x !== undefined; x = q.shift()) await fn(x); }));
}

// ── 同步 ──────────────────────────────────────────────────────────────────
type Part = "plans" | "orders" | "chat";
const PARTS: Part[] = ["plans", "orders", "chat"];
type St = { plans?: { phase: "list" | "detail"; token: string }; orders?: { day: string; token: string; n: number }; chat?: { since: number; started: number; token: string } };
type HubRow = { shop_id: string; done: Partial<Record<Part, boolean>>; state: St & { chat_since?: number }; fails: Partial<Record<Part, number>>; errors: Partial<Record<Part, string>> };
type Ctx = { shop: Shop; site: string; row: HubRow; end: number; today: string; perms: SitePermission[]; aliases: Record<string, string>; n: { calls: number } };

type TcListItem = { id: string; name?: string; type?: string; start_time?: number; end_time?: number; create_time?: number; update_time?: number; creator_inivited_count?: number; creator_invited_count?: number;
  showcase_creator_count?: number; content_creator_count?: number; product_count?: number; free_sample_rule?: { has_free_sample?: boolean; is_sample_approval_exempt?: boolean };
  products?: { id?: string; title?: string; commission?: { rate?: number; shop_ads_commission_rate?: number }; collaboration_status?: string }[];
  creators?: { username?: string; showcase_product_count?: number; content_product_count?: number; collaboration_status?: string }[] };
const num = (v: unknown) => Number(v ?? 0) || 0;
function planItem(c: Ctx, p: TcListItem) {
  const invited = num(p.creator_invited_count ?? p.creator_inivited_count);
  const made = num(p.create_time) || num(p.start_time); // 明细接口没有 create_time，用开始时间
  const { bd, src } = planCreator(p.name ?? "", c.site, new Date((made + 8 * 3600) * 1000).toISOString().slice(0, 10), c.perms, c.aliases);
  return {
    id: p.id, name: p.name ?? "", type: p.type ?? null, st: num(p.start_time), en: num(p.end_time), ct: num(p.create_time), ut: num(p.update_time),
    invited, showcase: num(p.showcase_creator_count), content: num(p.content_creator_count), products: num(p.product_count),
    has_sample: p.free_sample_rule?.has_free_sample ?? null, sample_auto: p.free_sample_rule?.is_sample_approval_exempt ?? null, bd, src,
    // 加橱窗 / 出素材人数变了也要重读明细，逐达人的数才会更新
    sig: [num(p.update_time), invited, num(p.showcase_creator_count), num(p.content_creator_count), num(p.product_count)].join("|"),
  };
}
/** 返回 true = 这一部分今天读完了 */
async function syncPlans(c: Ctx): Promise<boolean> {
  const st = (c.row.state.plans ??= { phase: "list", token: "" });
  while (st.phase === "list") {
    if (Date.now() > c.end) return false;
    const d = await tt<{ target_collaborations?: TcListItem[]; next_page_token?: string }>(c.shop, "POST", "/affiliate_seller/202508/target_collaborations/search",
      { page_size: 100, page_token: st.token }, { collaboration_status: "VALID" });
    c.n.calls++;
    const items = (d.target_collaborations ?? []).filter((x) => x.id);
    if (items.length) await rpc("oh_plans_put", { p_shop: c.shop.shop_id, p_day: c.today, p_live: true, p_items: items.map((x) => planItem(c, x)) });
    st.token = items.length ? d.next_page_token ?? "" : "";
    if (!st.token) { await rpc("oh_plans_close", { p_shop: c.shop.shop_id, p_day: c.today }); st.phase = "detail"; }
  }
  return await planDetails(c);
}
async function planDetails(c: Ctx): Promise<boolean> {
  for (;;) {
    const todo = await rpc<string[]>("oh_plans_todo", { p_shop: c.shop.shop_id, p_limit: 100 });
    if (!todo.length) return true;
    await pool(todo, 3, async (id) => {
      if (Date.now() > c.end) return;
      let t: TcListItem | undefined;
      try {
        t = (await tt<{ target_collaboration?: TcListItem }>(c.shop, "GET", `/affiliate_seller/202508/target_collaborations/${id}`, {})).target_collaboration;
      } catch (e) {
        // 50001700 = 本店看不到这个计划（已删）：占一行空计划，别每天重查
        if ((e as { code?: number }).code !== 50001700) throw e;
      }
      c.n.calls++;
      const { data } = await admin().from("tc_plans").select("tc_id").eq("tc_id", id).maybeSingle();
      const item = planItem(c, t ?? { id });
      // 库里没有 = 订单里出现的已结束计划
      if (!data) await rpc("oh_plans_put", { p_shop: c.shop.shop_id, p_day: c.today, p_live: false, p_items: [{ ...item, id }] });
      await rpc("oh_plan_detail", {
        p_tc: id, p_sig: null,
        p_products: (t?.products ?? []).map((p) => ({ id: p.id, title: p.title, rate: p.commission?.rate ?? null, ads_rate: p.commission?.shop_ads_commission_rate ?? null, status: p.collaboration_status })),
        p_creators: (t?.creators ?? []).map((k) => ({ h: normalizeHandle(k.username ?? ""), sc: num(k.showcase_product_count), ct: num(k.content_product_count), status: k.collaboration_status })),
      });
    });
    if (Date.now() > c.end) return false;
  }
}

const OFFSET: Record<string, number> = { PH: 8, MY: 8, SG: 8, TH: 7, VN: 7, JP: 9, US: -8, MX: -6 };
type Money = { amount?: string; currency?: string };
type AffSku = { sku_id?: string; settlement_status?: string; open_collaboration_id?: string; target_collaboration_id?: string; campaign_id?: string; creator_username?: string; price?: Money; quantity?: number;
  content_type?: string; content_id?: string; product_id?: string; seller_sku?: string; commission_rate?: string; partner_commission_rate?: string; shop_ads_commission_rate?: string; fully_return?: string;
  estimated_commission_base?: Money; estimated_paid_commission?: Money; estimated_paid_shop_ads_commission?: Money; estimated_paid_partner_commission?: Money;
  actual_commission_base?: Money; actual_paid_commission?: Money; actual_paid_shop_ads_commission?: Money; actual_paid_partner_commission?: Money };
type AffOrder = { id: string; create_time?: number; skus?: AffSku[] };
// 接口文档：{} = 拿不到金额，不能当 0
const amt = (m?: Money) => (m?.amount === undefined || m.amount === "" ? null : Number(m.amount));
const rate = (v?: string) => (v === undefined || v === "" ? null : Math.round(Number(v)));

async function owners(pool: string, handles: string[]): Promise<Map<string, OwnRow[]>> {
  const m = new Map<string, OwnRow[]>();
  for (let i = 0; i < handles.length; i += 200) {
    const { data, error } = await admin().from("creator_ownership").select("country,match_key,owner_bd,first_register_date,owner_last_register_date,evidence")
      .eq("key_type", "HANDLE").in("match_key", handles.slice(i, i + 200)).limit(1000);
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as OwnRow[]) if (sitePool(r.country) === pool) m.set(r.match_key, [...(m.get(r.match_key) ?? []), r]);
  }
  return m;
}

async function syncOrders(c: Ctx): Promise<boolean> {
  const off = OFFSET[(c.shop.region ?? "").toUpperCase()];
  if (off === undefined) throw new Error(`未配置 ${c.shop.region} 的时区`);
  const { data, error } = await admin().from("aff_order_days").select("day,read_on").eq("shop_id", c.shop.shop_id).order("day", { ascending: false }).limit(100);
  if (error) throw new Error(error.message);
  const read = new Map(((data ?? []) as { day: string; read_on: string }[]).map((r) => [r.day, r.read_on]));
  // 「昨天」按店铺当地日期算：新加坡 08 点时墨西哥还是昨天
  const localToday = new Date(Date.now() + off * 3600e3).toISOString().slice(0, 10);
  for (;;) {
    const st = c.row.state.orders ?? (() => { const d = dueDays(localToday, read)[0]; return d ? (c.row.state.orders = { day: d, token: "", n: 0 }) : null; })();
    if (!st) return await planDetails(c); // 订单里新出现的已结束计划，补明细
    const from = Date.parse(`${st.day}T00:00:00Z`) / 1000 - off * 3600;
    for (let total = 0; ;) {
      if (Date.now() > c.end) return false;
      const d = await tt<{ orders?: AffOrder[]; next_page_token?: string; total_count?: number }>(c.shop, "POST", "/affiliate_seller/202410/orders/search",
        { page_size: 100, page_token: st.token }, { create_time_ge: from, create_time_lt: from + 86400 });
      c.n.calls++;
      total = num(d.total_count);
      const lines = (d.orders ?? []).flatMap((o) => (o.skus ?? []).map((s) => ({ o, s })));
      // TAP 单接口不给达人名：按内容 ID 从 co_vid 补
      const vids = [...new Set(lines.filter((l) => !l.s.creator_username && /^\d{5,19}$/.test(l.s.content_id ?? "")).map((l) => l.s.content_id!))];
      const byVid = new Map<string, string>();
      if (vids.length) {
        const { data: v, error: e } = await admin().from("co_vid").select("vid::text,handle").in("vid", vids);
        if (e) throw new Error(e.message);
        for (const x of (v ?? []) as { vid: string; handle: string | null }[]) if (x.handle) byVid.set(x.vid, x.handle);
      }
      const rows = lines.map(({ o, s }) => ({
        o: o.id, s: s.sku_id ?? "", c: s.content_id ?? "", d: st.day, t: num(o.create_time), p: s.product_id ?? "", ss: s.seller_sku ?? null,
        h: normalizeHandle(s.creator_username || byVid.get(s.content_id ?? "") || ""), tc: s.target_collaboration_id || null, oc: s.open_collaboration_id || null, ca: s.campaign_id || null,
        ctype: s.content_type ?? null, st: s.settlement_status ?? null, ret: /^y/i.test(String(s.fully_return ?? "")), cur: s.price?.currency ?? s.estimated_commission_base?.currency ?? null,
        q: num(s.quantity), price: amt(s.price), rate: rate(s.commission_rate), ads_rate: rate(s.shop_ads_commission_rate), partner_rate: rate(s.partner_commission_rate),
        est_base: amt(s.estimated_commission_base), est_comm: amt(s.estimated_paid_commission), est_ads: amt(s.estimated_paid_shop_ads_commission), est_partner: amt(s.estimated_paid_partner_commission),
        act_base: amt(s.actual_commission_base), act_comm: amt(s.actual_paid_commission), act_ads: amt(s.actual_paid_shop_ads_commission), act_partner: amt(s.actual_paid_partner_commission),
        bd: null as string | null,
      }));
      if (rows.length) {
        const own = await owners(sitePool(c.site), [...new Set(rows.map((r) => r.h).filter(Boolean))]);
        for (const r of rows) r.bd = ownerOf(own.get(r.h) ?? [], st.day) || null;
        await rpc("oh_orders_put", { p_shop: c.shop.shop_id, p_items: rows });
      }
      st.n += rows.length;
      st.token = rows.length ? d.next_page_token ?? "" : "";
      if (!st.token) {
        await rpc("oh_orders_day_done", { p_shop: c.shop.shop_id, p_day: st.day, p_today: localToday, p_total: total || st.n });
        read.set(st.day, localToday);
        delete c.row.state.orders;
        break;
      }
    }
  }
}

type Conv = { id: string; username?: string; creator_im_id?: string };
async function syncChat(c: Ctx): Promise<boolean> {
  const st = (c.row.state.chat ??= { since: c.row.state.chat_since ?? Math.floor(Date.now() / 1000) - CHAT_BACK_DAYS * 86400, started: Math.floor(Date.now() / 1000), token: "" });
  for (;;) {
    if (Date.now() > c.end) return false;
    const d = await tt<{ conversations?: Conv[]; next_page_token?: string; has_more?: boolean }>(c.shop, "GET", "/affiliate_seller/202412/conversations",
      { page_size: 25, only_need_conversation_id: false, page_token: st.token });
    c.n.calls++;
    const convs = (d.conversations ?? []).filter((x) => x.id);
    const msgs: Msg[] = [], read: Conv[] = [];
    let old = 0;
    await pool(convs, 3, async (v) => {
      let tok = "", newest = 0;
      for (let p = 0; p < MSG_PAGES; p++) {
        const m = await tt<{ messages?: RawMsg[]; next_page_token?: string; has_more?: boolean }>(c.shop, "GET", `/affiliate_seller/202412/conversation/${v.id}/messages`, { page_size: 20, page_token: tok });
        c.n.calls++;
        const ts = (m.messages ?? []).map((x) => num(x.message_body?.create_time)).filter(Boolean);
        newest = Math.max(newest, ...ts);
        for (const x of m.messages ?? []) { const y = toMsg(v.id, v.creator_im_id ?? "", x); if (y && y.t >= st.since) msgs.push(y); }
        tok = m.next_page_token ?? "";
        if (!m.has_more || !tok || (ts.length && Math.min(...ts) < st.since)) break;
      }
      if (newest >= st.since) read.push(v); else old++;
    });
    if (read.length) {
      await rpc("oh_im_put", { p_shop: c.shop.shop_id, p_convs: read.map((v) => ({ id: v.id, h: normalizeHandle(v.username ?? ""), im: v.creator_im_id ?? null })), p_msgs: msgs });
    }
    st.token = d.next_page_token ?? "";
    // 会话按最近消息从新到旧排（实测 PH / TH / VN / MY / JP / MX-AR）：整页都早于上次同步 = 读完了
    if (!d.has_more || !st.token || !convs.length || old === convs.length) {
      await rpc("oh_im_classify", { p_shop: c.shop.shop_id });
      c.row.state.chat_since = st.started - 3600; // 重叠 1 小时，消息按 ID 去重
      delete c.row.state.chat;
      return true;
    }
  }
}

const RUN: Record<Part, (c: Ctx) => Promise<boolean>> = { plans: syncPlans, orders: syncOrders, chat: syncChat };
async function syncStep(force: boolean) {
  const t0 = Date.now(), today = sgToday();
  const [shops, ps, set] = await Promise.all([affShops(), perms(), settings()]);
  const rows = await rpc<HubRow[]>("oh_claim", { p_day: today, p_shops: shops.map((s) => s.shop_id), p_n: SHOPS_PER_STEP, p_force: force });
  // 没认领到但还有店没做完 = 被上一步锁着（锁 3 分钟），页面等一会再来，不能当成做完了
  const unfinished = async () => (await admin().from("outreach_hub_shops").select("shop_id").eq("day", today).in("shop_id", shops.map((s) => s.shop_id)).not("done", "cs", '{"plans":true,"orders":true,"chat":true}')).data?.length ?? 0;
  if (!rows.length) return { elapsed_ms: Date.now() - t0, idle: true, left: await unfinished() };
  const out = await Promise.all(rows.map(async (row) => {
    const shop = shops.find((s) => s.shop_id === row.shop_id)!;
    const c: Ctx = { shop, site: siteOf(shop), row, end: t0 + SOFT_MS, today, perms: ps, aliases: set.tc_plan.aliases ?? {}, n: { calls: 0 } };
    const ok: Partial<Record<Part, string>> = {};
    const notes: string[] = [];
    for (const p of PARTS) {
      if (row.done[p] || Date.now() > c.end) continue;
      try {
        if (!(await RUN[p](c))) { notes.push(`${p} 未完`); break; }
        row.done[p] = true; ok[p] = new Date().toISOString(); delete row.errors[p];
        notes.push(`${p} 完成`);
      } catch (e) {
        // 一天内同一部分失败 3 次就放过，明天再来；游标保留，下一步接着读
        row.errors[p] = (e as Error).message.slice(0, 500);
        row.fails[p] = (row.fails[p] ?? 0) + 1;
        if (row.fails[p]! >= 3) row.done[p] = true;
        // 翻页游标可能已失效：第 2 次失败起从头读这一部分
        if (row.fails[p]! === 2 && row.state[p]) { if (p === "chat") row.state.chat!.token = ""; else delete row.state[p]; }
        notes.push(`${p} 失败：${row.errors[p]}`);
      }
    }
    await rpc("oh_save", { p_shop: row.shop_id, p_done: row.done, p_state: row.state, p_fails: row.fails, p_errors: row.errors, p_ok: ok });
    return `${c.site} ${c.n.calls} 次 · ${notes.join("；")}`;
  }));
  const left = await unfinished();
  const purged = left ? null : await rpc("oh_purge", {});
  return { elapsed_ms: Date.now() - t0, idle: false, shops: out, left, purged };
}

// ── 页面读取 ──────────────────────────────────────────────────────────────
const range = (b: Record<string, unknown>) => {
  const from = String(b.from ?? "").slice(0, 10), to = String(b.to ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw err("from / to 须为 YYYY-MM-DD");
  return { from, to };
};
async function siteMap() {
  const { data, error } = await admin().from("tts_shops").select("shop_id,region,app_code");
  if (error) throw new Error(error.message);
  return Object.fromEntries(((data ?? []) as { shop_id: string; region: string | null; app_code: string | null }[]).map((s) => [s.shop_id, siteOf(s)]));
}
async function ownerNow(sites: Record<string, string>, pairs: { shop_id: string; h: string }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>(), byPool = new Map<string, Set<string>>(), day = sgToday();
  for (const p of pairs) { const k = sitePool(sites[p.shop_id] ?? ""); byPool.set(k, (byPool.get(k) ?? new Set()).add(p.h)); }
  for (const [k, hs] of byPool) for (const [h, rows] of await owners(k, [...hs])) out.set(`${k}|${h}`, ownerOf(rows, day));
  return out;
}
type Combo = [string, string, string, string, string, string, ...number[]]; // shop, kind, plan, pid, handle, owner, …
type PlanRow = { tc_id: string; shop_id: string; creator_bd: string } & Record<string, unknown>;

async function plansView(acc: AppAccount, from: string, to: string) {
  const all = seesAll(acc), cut = new Date(Date.now() - 30 * 86400e3).toISOString();
  const cols = "tc_id,shop_id,name,start_at,end_at,created_at,live,invited,showcase,content,products,creator_bd,creator_src,detail_at";
  const [combo, live, sites, set] = await Promise.all([
    rpc<{ rows: Combo[]; total: Record<string, number>; samples: [string, string, string, number][]; days: unknown[] }>("oh_order_combos", { p_from: from, p_to: to }),
    readPaged<PlanRow>((a, z) => admin().from("tc_plans").select(cols).or(`live.eq.true,end_at.gte.${cut}`).order("tc_id").range(a, z)),
    siteMap(), settings(),
  ]);
  // 核对：各组合行数、GMV 合计必须 = 订单行直接合计；差了就不给表（最终计划第 7 条）
  const n = combo.rows.reduce((s, r) => s + Number(r[6]), 0), gmv = combo.rows.reduce((s, r) => s + Number(r[9]), 0);
  if (n !== combo.total.n || Math.abs(gmv - combo.total.gmv) > Math.max(1, combo.rows.length * 0.005)) {
    throw err(`汇总与订单行不一致：汇总 ${n} 行 / $${gmv.toFixed(2)}，订单 ${combo.total.n} 行 / $${combo.total.gmv}`, 500);
  }
  // 期内有单但已不在列表里的老计划
  const have = new Set(live.map((p) => p.tc_id));
  const miss = [...new Set(combo.rows.filter((r) => r[1] === "TC" && !have.has(r[2])).map((r) => r[2]))];
  const plans = [...live];
  for (let i = 0; i < miss.length; i += 200) {
    const { data, error } = await admin().from("tc_plans").select(cols).in("tc_id", miss.slice(i, i + 200));
    if (error) throw new Error(error.message);
    plans.push(...((data ?? []) as unknown as PlanRow[]));
  }
  const bdOf = new Map(plans.map((p) => [p.tc_id, p.creator_bd]));
  const mine = (r: Combo) => all || sameName(r[5], acc.name) || (r[1] === "TC" && sameName(bdOf.get(r[2]) ?? "", acc.name));
  const rows = combo.rows.filter(mine);
  const mineH = new Set(rows.map((r) => `${r[0]}|${r[4]}`));
  const sku = await skuOf(rows.map((r) => r[3]));
  const shown = all ? plans : plans.filter((p) => sameName(p.creator_bd, acc.name) || rows.some((r) => r[2] === p.tc_id));
  return {
    rows, total: all ? combo.total : null, samples: all ? combo.samples : combo.samples.filter((s) => mineH.has(`${s[0]}|${s[2]}`)), days: combo.days,
    plans: shown, sites, sku, expire_days: set.tc_plan.expire_days, own_only: !all,
  };
}

/** 商品 → 款号（页面显示款号，副行 PID） */
async function skuOf(all: string[]): Promise<Record<string, string>> {
  const pids = [...new Set(all.filter(Boolean))], sku: Record<string, string> = {};
  await pool(Array.from({ length: Math.ceil(pids.length / 100) }, (_, i) => pids.slice(i * 100, i * 100 + 100)), 4, async (ids) => {
    const { data } = await admin().from("sku_product_map").select("product_id,merchant_sku").in("product_id", ids).order("product_id").order("merchant_sku").limit(1000);
    for (const x of (data ?? []) as { product_id: string; merchant_sku: string }[]) if (x.merchant_sku) sku[x.product_id] ??= x.merchant_sku.match(/(?:AR|NE)\d{3,4}/i)?.[0].toUpperCase() ?? x.merchant_sku;
  });
  return sku;
}

const COMM_KEY = "tc_comm";
async function commRule(): Promise<CommRule> {
  const { data, error } = await admin().from("outreach_settings").select("value").eq("key", COMM_KEY).maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.value as CommRule | undefined) ?? { all: NO_RANGE, sites: {} };
}
/** 进行中的定向计划 × 商品，佣金率（接口值）超出默认范围的才返回；另给各站点常见佣金组合，方便定默认值 */
async function commPlans() {
  const now = new Date().toISOString();
  const [rule, sites, plans, products] = await Promise.all([
    commRule(), siteMap(),
    readPaged<{ tc_id: string; shop_id: string; name: string; creator_bd: string; end_at: string | null; detail_at: string | null }>((a, z) =>
      admin().from("tc_plans").select("tc_id,shop_id,name,creator_bd,end_at,detail_at").eq("live", true).or(`end_at.is.null,end_at.gt.${now}`).order("tc_id").range(a, z)),
    readPaged<{ tc_id: string; product_id: string; title: string | null; rate: number | null; ads_rate: number | null }>((a, z) =>
      admin().from("tc_plan_products").select("tc_id,product_id,title,rate,ads_rate,tc_plans!inner(live)").eq("tc_plans.live", true).order("tc_id").order("product_id").range(a, z)),
  ]);
  const by = new Map(plans.map((p) => [p.tc_id, p]));
  const usual = new Map<string, Map<string, number>>();
  const rows = [];
  let total = 0;
  for (const x of products) {
    const p = by.get(x.tc_id);
    if (!p) continue;
    total++;
    const site = sites[p.shop_id] ?? p.shop_id, m = usual.get(site) ?? new Map<string, number>(), k = `${x.rate ?? 0}|${x.ads_rate ?? 0}`;
    usual.set(site, m.set(k, (m.get(k) ?? 0) + 1));
    const r = rangeFor(rule, site), out = commOut(x.rate, x.ads_rate, r);
    if (out.nat || out.ads) rows.push({ tc_id: x.tc_id, shop_id: p.shop_id, site, name: p.name, bd: p.creator_bd, end_at: p.end_at, pid: x.product_id, title: x.title, rate: x.rate, ads_rate: x.ads_rate, out_nat: out.nat, out_ads: out.ads, range: r });
  }
  return {
    rows, rule, total, plans: plans.length, unread: plans.filter((p) => !p.detail_at).length, sku: await skuOf(rows.map((r) => r.pid)),
    usual: Object.fromEntries([...usual].sort(([a], [b]) => a.localeCompare(b)).map(([s, m]) => [s, [...m].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => [...k.split("|").map(Number), n])])),
    sites: [...new Set([...usual.keys(), ...(await affShops()).map(siteOf)])].sort(),
  };
}

async function keyList(acc: AppAccount | null) {
  const [set, sites] = await Promise.all([settings(), siteMap()]);
  const k = set.key_creator;
  type R = { shop_id: string; h: string; owner_bd?: string } & Record<string, unknown>;
  const rows = await rpc<R[]>("oh_key_creators", { p_days: k.days, p_samples: k.min_samples, p_orders: k.min_orders, p_gmv: k.min_gmv, p_mode: k.mode });
  const own = await ownerNow(sites, rows);
  for (const r of rows) r.owner_bd = own.get(`${sitePool(sites[r.shop_id] ?? "")}|${r.h}`) ?? "";
  return { rows: !acc || seesAll(acc) ? rows : rows.filter((r) => sameName(r.owner_bd, acc.name)), sites, settings: k, own_only: !!acc && !seesAll(acc) };
}

function cleanSettings(key: string, v: Record<string, unknown>): KeySet | TcSet {
  const int = (x: unknown, lo: number, hi: number, name: string) => { const n = Number(x); if (!Number.isFinite(n) || n < lo || n > hi) throw err(`${name} 须在 ${lo}–${hi} 之间`); return Math.round(n); };
  if (key === "key_creator") {
    const s: KeySet = {
      days: int(v.days, 1, 180, "统计天数"), min_samples: int(v.min_samples, 0, 1000, "发样门槛"), min_orders: int(v.min_orders, 0, 100000, "出单门槛"), min_gmv: int(v.min_gmv, 0, 10_000_000, "GMV 门槛"),
      mode: v.mode === "or" ? "or" : "and", remind: v.remind === true, remind_days: int(v.remind_days, 1, 180, "提醒间隔"), quiet_days: int(v.quiet_days, 0, 180, "未联系天数"),
    };
    if (!s.min_samples && !s.min_orders && !s.min_gmv) throw err("发样、出单、GMV 门槛至少填一项");
    return s;
  }
  const aliases = Object.fromEntries(Object.entries((v.aliases ?? {}) as Record<string, unknown>).map(([a, b]) => [a.trim().toLowerCase(), String(b ?? "").trim()]).filter(([a, b]) => /^[a-z0-9\u4e00-\u9fff]{2,20}$/.test(a) && b));
  return { expire_days: int(v.expire_days, 1, 60, "到期提醒天数"), aliases };
}

/** 简称或负责人变了 → 已有计划重新解析（管理员指定的不动） */
async function reparse() {
  const [ps, set, sites] = await Promise.all([perms(), settings(), siteMap()]);
  const rows = await readPaged<{ tc_id: string; shop_id: string; name: string; created_at: string | null; start_at: string | null; creator_bd: string; creator_src: string }>((a, z) =>
    admin().from("tc_plans").select("tc_id,shop_id,name,created_at,start_at,creator_bd,creator_src").neq("creator_src", "manual").order("tc_id").range(a, z));
  const groups = new Map<string, string[]>();
  for (const r of rows) {
    const day = new Date(Date.parse(r.created_at ?? r.start_at ?? "1970-01-01") + 8 * 3600e3).toISOString().slice(0, 10);
    const c = planCreator(r.name, sites[r.shop_id] ?? "", day, ps, set.tc_plan.aliases);
    if (c.bd !== r.creator_bd || c.src !== r.creator_src) { const k = JSON.stringify([c.bd, c.src]); groups.set(k, [...(groups.get(k) ?? []), r.tc_id]); }
  }
  let n = 0;
  for (const [k, ids] of groups) for (let i = 0; i < ids.length; i += 200) {
    const [bd, src] = JSON.parse(k);
    const { error } = await admin().from("tc_plans").update({ creator_bd: bd, creator_src: src }).in("tc_id", ids.slice(i, i + 200)).neq("creator_src", "manual");
    if (error) throw new Error(error.message);
    n += ids.slice(i, i + 200).length;
  }
  return n;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(b.action ?? "");
    const CRON = ["sync_step", "remind_list", "remind_mark"];
    if (CRON.includes(action) && (await cronAuthed(req))) {
      if (action === "sync_step") return json(await syncStep(false));
      if (action === "remind_list") {
        const { rows, sites, settings: k } = await keyList(null);
        if (!k.remind) return json({ off: true, items: [] });
        const ago = (iso: unknown) => (iso ? (Date.now() - Date.parse(String(iso))) / 86400e3 : Infinity);
        // 该提醒 = 距上次提醒 ≥ 间隔 且 店铺最近一次发消息 ≥ 未联系天数（没聊过也算）
        const items = rows.filter((r) => ago(r.reminded) >= k.remind_days - 0.5 && ago(r.out_at) >= k.quiet_days).map((r) => ({ ...r, site: sites[r.shop_id] ?? r.shop_id }));
        return json({ items, settings: k });
      }
      const items = (Array.isArray(b.items) ? b.items : []) as { shop_id: string; h: string; owner_bd?: string }[];
      if (items.length) {
        const { error } = await admin().from("key_creator_reminders").insert(items.map((x) => ({ shop_id: x.shop_id, handle: x.h, owner_bd: x.owner_bd || null })));
        if (error) throw new Error(error.message);
      }
      return json({ marked: items.length });
    }
    const acc = await verifyPasscode(req, "outreach");
    const all = seesAll(acc);
    const needAdmin = () => { if (!acc.isAdmin) throw err("仅管理员可执行该操作", 403); };

    if (action === "sync_step") { needAdmin(); return json(await syncStep(b.force === true)); }
    if (action === "status") {
      const [{ data, error }, sites] = await Promise.all([admin().from("outreach_hub_shops").select("shop_id,day,done,errors,ok_at,last_step_at"), siteMap()]);
      if (error) throw new Error(/schema cache/.test(error.message) ? "SQL 20261223160000 未执行" : error.message);
      return json({ rows: (data ?? []).map((r: { shop_id: string }) => ({ ...r, site: sites[r.shop_id] ?? r.shop_id })) });
    }
    if (action === "plans") { const r = range(b); return json(await plansView(acc, r.from, r.to)); }
    if (action === "vids") {
      const r = range(b), s = (k: string) => String(b[k] ?? "");
      const rows = await rpc<{ bd: string }[]>("oh_order_vids", { p_from: r.from, p_to: r.to, p_shop: s("shop_id"), p_kind: s("kind"), p_plan: s("plan"), p_pid: s("pid"), p_handle: s("handle") });
      if (all) return json({ rows });
      const { data } = s("kind") === "TC" ? await admin().from("tc_plans").select("creator_bd").eq("tc_id", s("plan")).maybeSingle() : { data: null };
      return json({ rows: sameName(data?.creator_bd, acc.name) ? rows : rows.filter((x) => sameName(x.bd, acc.name)) });
    }
    if (action === "comm_plans") {
      if (!all) throw err("佣金核对仅站长 / 管理员可看", 403);
      return json(await commPlans());
    }
    if (action === "comm") {
      if (!all) throw err("佣金核对仅站长 / 管理员可看", 403);
      const r = range(b);
      return json({ ...(await rpc<Record<string, unknown>>("oh_comm_check", { p_from: r.from, p_to: r.to })), sites: await siteMap() });
    }
    if (action === "plan_owner") {
      needAdmin();
      const bd = String(b.bd ?? "").trim();
      const { error } = await admin().from("tc_plans").update(bd ? { creator_bd: bd, creator_src: "manual" } : { creator_bd: "", creator_src: "none" }).eq("tc_id", String(b.tc_id ?? ""));
      if (error) throw new Error(error.message);
      if (!bd) await reparse();
      const { data } = await admin().from("tc_plans").select("creator_bd,creator_src").eq("tc_id", String(b.tc_id ?? "")).maybeSingle();
      return json(data ?? {});
    }
    if (action === "chat_stats") {
      const r = range(b), group = String(b.group ?? "bd");
      if (!["bd", "month", "tpl"].includes(group)) throw err("group 只能是 bd / month / tpl");
      const rows = await rpc<{ bd: string }[]>("oh_chat_stats", { p_from: r.from, p_to: r.to, p_group: group, p_shop: b.shop_id ? String(b.shop_id) : null });
      return json({ rows: all ? rows : rows.filter((x) => sameName(x.bd, acc.name)), sites: await siteMap(), own_only: !all });
    }
    if (action === "chat_creator") {
      const h = normalizeHandle(String(b.handle ?? ""));
      if (!h) throw err("达人用户名必填");
      const [msgs, sites] = await Promise.all([rpc<{ shop_id: string; bd: string | null; who: string; src: string | null }[]>("oh_chat_creator", { p_handle: h }), siteMap()]);
      const own = await ownerNow(sites, [...new Set(msgs.map((m) => m.shop_id))].map((shop_id) => ({ shop_id, h })));
      const ownerBy = (shop: string) => own.get(`${sitePool(sites[shop] ?? "")}|${h}`) ?? "";
      let rows = msgs;
      if (!all) {
        // 一般用户：归属自己、或自己当前负责的站点、或自己发过消息的店铺会话
        const ps = await perms(), today = sgToday();
        const ok = new Set(msgs.filter((m) => sameName(ownerBy(m.shop_id), acc.name) || sameName(m.bd, acc.name)
          || dutyStaff(ps, sites[m.shop_id] ?? "", today).some((s) => sameName(s, acc.name))).map((m) => m.shop_id));
        rows = msgs.filter((m) => ok.has(m.shop_id));
      }
      return json({ handle: h, rows, sites, owners: Object.fromEntries([...new Set(rows.map((m) => m.shop_id))].map((s) => [s, ownerBy(s)])), hidden: msgs.length - rows.length });
    }
    if (action === "key_list") return json(await keyList(acc));
    if (action === "settings_get") {
      const [s, ps] = await Promise.all([settings(), perms()]);
      return json({ ...s, staff: [...new Set(ps.map((p) => p.staff_name))] });
    }
    if (action === "settings_set") {
      const key = String(b.key ?? "");
      if (key === COMM_KEY) {
        if (!all) throw err("佣金默认值仅站长 / 管理员可改", 403);
        const value = cleanRule((b.value ?? {}) as Record<string, unknown>, Object.values(await siteMap()));
        const { error } = await admin().from("outreach_settings").upsert({ key, value, note: "定向计划佣金默认范围（%）", updated_at: new Date().toISOString(), updated_by: acc.name }, { onConflict: "key" });
        if (error) throw new Error(error.message);
        return json({ value });
      }
      needAdmin();
      if (!(key in KEYS)) throw err("key 只能是 key_creator / tc_plan / tc_comm");
      const value = cleanSettings(key, (b.value ?? {}) as Record<string, unknown>);
      const { error } = await admin().from("outreach_settings").update({ value, updated_at: new Date().toISOString(), updated_by: acc.name }).eq("key", key);
      if (error) throw new Error(error.message);
      return json({ value, reparsed: key === "tc_plan" ? await reparse() : 0 });
    }
    throw err("action 只能是 sync_step / status / plans / vids / comm_plans / comm / plan_owner / chat_stats / chat_creator / key_list / settings_get / settings_set");
  } catch (error) {
    return json({ error: (error as Error).message }, (error as Error & { status?: number }).status ?? 500);
  }
});
