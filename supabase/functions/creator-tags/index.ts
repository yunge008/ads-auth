// 达人标签（接管 360，达人建联计划第 1 步，1214.616）
// 插件与网页共用；登录 = 本系统账号（x-admin-name + x-admin-passcode），需「outreach」页面权限；只勾「plugin-send」的账号只能登录插件，不能用网页（0102.863）。
// Body: { action, ... }
//   me                                   → { name, is_admin }（插件登录校验）
//   snapshot  { shop_id | site }         → 整站快照 { site, at, n, c: { 用户名: [当前归属, 360负责人, [标签...]] } }
//   tag_add   { shop_id | site, handle, tag }   BD 自定义群发标签（≤20 字）
//   tag_remove{ shop_id | site, handle, tag }   只删自己加的；管理员可删任何人的
//   import_360 { rows:[{handle, shop, owner, tag?, updated?}], replace_scope?:[{shop, owner}] }（第一批带：先删这些「站点 × 360负责人」的旧导入）  仅管理员；
//              店铺名 → 站点按 tts_shops（app_code 非 sea 用 app_code，否则 region）；每次最多 5,000 行，前端分批调。
//   plugin_login                         → { name, token }：插件登录（校验本系统用户名+密码，只在这一步连数据库）。
//              token = 用户名|签发时间|HMAC-SHA256(KOL_RELAY_SIGN_KEY)，Cloudflare Worker 用同一密钥验签，
//              不向 Cloudflare 导出任何密码或密码哈希。
//   cooldown_get → { sites, days }；cooldown_set { days: { VN: 7 } } 仅管理员：站点冷却天数，存 outreach_settings.cooldown_sites，
//              随 snapshot 的 cd 字段下发插件（中转 07:40 换新）；没设的站点 cd = null，插件用本机填的天数
//   touch_list { from, to, site?, bd?, result?, handle? }  群发记录只读（管理员全部；BD = 自己 + 负责站点），最多 2,000 行
//   touch_overlap { from, to, site? }    站点内重叠（1230.854）：冷却天数内被 2 个以上 BD 成功联系的达人；一般用户只看涉及自己的
//   relay_sync { ops:[{site, handle, tag, remove, by}], touches:[{site, shop_id, handle, status, detail, content, owner, by, at}] }
//              仅 Cloudflare 中转账号（页面权限 kol-relay）：写入插件白天攒下的标签改动与群发结果（outreach_touches kind=plugin_bulk），返回仍可用插件的账号名（停用/去掉权限的次日失效）与 店铺→站点。
// 数据库用量（负责人 12-14 选 Cloudflare 中转）：插件白天只连 Cloudflare Worker `kol-relay`，
// Worker 每天新加坡 07:40（早晨已唤醒窗口）调一次 relay_sync + 各站点 snapshot，白天不唤醒数据库（登录除外）。
import { corsHeaders } from "../_shared/feishu.ts";
import { admin, seesAll, verifyPasscode } from "../_shared/auth.ts";
import { normalizeHandle } from "../_shared/tts.ts";
import { sitePool } from "../_shared/ownership.ts";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

type Shop = { shop_id: string; shop_name: string | null; region: string | null; app_code: string | null };
const siteOfShop = (s: Shop) => {
  const app = (s.app_code ?? "").trim();
  return app && app !== "sea" ? app.toUpperCase() : String(s.region ?? "").toUpperCase();
};
async function shops(): Promise<Shop[]> {
  const { data, error } = await admin().from("tts_shops").select("shop_id,shop_name,region,app_code");
  if (error) throw error;
  return (data ?? []) as Shop[];
}
async function resolveSite(b: { shop_id?: string; site?: string }): Promise<string> {
  if (b.site) return String(b.site).trim().toUpperCase();
  const id = String(b.shop_id ?? "").trim();
  if (!id) throw new Error("shop_id 或 site 必填");
  const s = (await shops()).find((x) => x.shop_id === id);
  if (!s) throw new Error(`tts_shops 里没有 shop_id=${id}`);
  return siteOfShop(s);
}
const COOLDOWN_KEY = "cooldown_sites";
async function siteCooldowns(): Promise<Record<string, number>> {
  const { data, error } = await admin().from("outreach_settings").select("value").eq("key", COOLDOWN_KEY).maybeSingle();
  if (error) throw error;
  return (data?.value ?? {}) as Record<string, number>;
}
const cleanTag = (t: unknown) => String(t ?? "").trim().replace(/\s+/g, " ").slice(0, 20);
const toDate = (v: unknown): string | null => {
  const s = String(v ?? "").trim();
  if (!s || s === "-") return null;
  const m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
};
const dash = (v: unknown) => { const s = String(v ?? "").trim(); return !s || s === "-" ? null : s; };

const RELAY = "https://kol-relay.finance-order.workers.dev";
async function hmacHex(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
  return Array.from(sig).map((x) => x.toString(16).padStart(2, "0")).join("");
}
const resultOf = (st: string) => (st.startsWith("发送成功") ? "sent" : st.startsWith("跳过") ? "blocked" : "failed");
/** 中转里的一条群发结果 → outreach_touches 的一行（入库与网页「今天的记录」共用） */
function touchRow(shopList: Shop[]) {
  const poolOf = Object.fromEntries(shopList.map((x) => [x.shop_id, sitePool(String(x.region ?? ""))]));
  return (t: Record<string, unknown>) => {
    // site_pool 与 outreach-touch 同口径（tts_shops.region → sitePool，PH2 并入 PH）
    const site = poolOf[String(t.shop_id ?? "")] || sitePool(String(t.site ?? "")), handle = normalizeHandle(String(t.handle ?? "")), by = String(t.by ?? "");
    const at = Number(t.at) || 0, st = String(t.status ?? "");
    if (!site || !handle || !by || !at || !st) return [];
    const iso = new Date(at).toISOString();
    return [{
      site_pool: site, shop_id: String(t.shop_id ?? "") || null, creator_key: handle, username: handle, bd: by,
      channel: "affiliate", kind: "plugin_bulk", source: "plugin",
      touched_at: iso, touch_date: new Date(at + 8 * 3600e3).toISOString().slice(0, 10),
      content: String(t.content ?? "") || null, result: resultOf(st),
      reason: st === "发送成功" ? null : [st, String(t.detail ?? ""), t.owner ? `归属 ${t.owner}` : ""].filter(Boolean).join("；").slice(0, 500),
      message_type: "TEXT", batch_id: t.pkg ? String(t.pkg) : null, label: String(t.label ?? "").trim() || null, client_ref: `plg:${by}:${t.shop_id}:${handle}:${at}`,
    }];
  };
}
/** 中转里还没入库的群发记录（当天发的，次日 07:40 才入库）；读不到不影响已入库的 */
async function relayTouches(from: string, to: string, by: string | null) {
  const key = Deno.env.get("KOL_RELAY_SIGN_KEY");
  if (!key) throw new Error("未配置 KOL_RELAY_SIGN_KEY");
  const rows: Record<string, unknown>[] = [];
  let last_sync: unknown = null;
  for (let i = 0, after = 0; i < 8; i++) {
    const ts = Date.now();
    const res = await fetch(`${RELAY}/svc`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-kol-token": `#svc|${ts}|${await hmacHex(key, `#svc|${ts}`)}` },
      body: JSON.stringify({ op: "touches", from: Date.parse(`${from}T00:00:00+08:00`), to: Date.parse(`${to}T00:00:00+08:00`) + 864e5, after, ...(by ? { by } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });
    const j = await res.json().catch(() => ({})) as { rows?: Record<string, unknown>[]; more?: boolean; last_sync?: unknown; error?: string };
    if (!res.ok || !j.rows) throw new Error(j.error ?? `HTTP ${res.status}`);
    rows.push(...j.rows);
    last_sync = j.last_sync;
    if (!j.more) break;
    after = Number(j.rows[j.rows.length - 1].id);
  }
  return { rows, last_sync };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const acc = await verifyPasscode(req);
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(b.action ?? "");
    const db = admin();
    const relay = acc.isAdmin || acc.tabs.includes("kol-relay");
    const outreach = acc.isAdmin || acc.tabs.includes("outreach");
    // plugin-send（负责人 2027-01-02）：只开放插件群发，网页没有任何页面
    const pluginOnly = action === "plugin_login" && acc.tabs.includes("plugin-send");
    if (action === "relay_sync" ? !relay : !(pluginOnly || outreach || (relay && action === "snapshot"))) {
      return json({ error: `无权限访问 ${action === "relay_sync" ? "kol-relay" : "outreach"}` }, 403);
    }

    if (action === "plugin_login") {
      const key = Deno.env.get("KOL_RELAY_SIGN_KEY");
      if (!key) throw new Error("未配置 KOL_RELAY_SIGN_KEY");
      // 初始密码没改过：不发 token，插件弹出改密码（1230.854）
      const { data: me } = await db.from("app_accounts").select("must_change").eq("id", acc.id).maybeSingle();
      if (me?.must_change) return json({ name: acc.name, must_change: true });
      const payload = `${encodeURIComponent(acc.name)}|${Date.now()}`;
      return json({ name: acc.name, token: `${payload}|${await hmacHex(key, payload)}` });
    }

    if (action === "relay_sync") {
      const { data: accs, error } = await db.from("app_accounts").select("name,is_admin,tab_permissions,active,pwd_changed_at");
      if (error) throw error;
      const users = (accs ?? []) as { name: string; is_admin: boolean; tab_permissions: string[] | null; active: boolean; pwd_changed_at: string | null }[];
      const adminNames = new Set(users.filter((u) => u.is_admin).map((u) => u.name));
      const ops = Array.isArray(b.ops) ? (b.ops as Record<string, unknown>[]) : [];
      let applied = 0;
      for (const o of ops) {
        const site = String(o.site ?? "").toUpperCase(), handle = normalizeHandle(String(o.handle ?? "")), tag = cleanTag(o.tag), by = String(o.by ?? "");
        if (!site || !handle || !tag || !by) continue;
        if (o.remove) {
          let q = db.from("creator_tags").delete().eq("site", site).eq("handle", handle).eq("tag", tag);
          if (!adminNames.has(by)) q = q.eq("created_by", by);
          const { error: e } = await q;
          if (e) throw e;
        } else {
          const { error: e } = await db.from("creator_tags").upsert({ site, handle, tag, created_by: by }, { onConflict: "site,handle,tag", ignoreDuplicates: true });
          if (e) throw e;
        }
        applied++;
      }
      // 插件群发结果（达人建联第 2 步）：一条结果一行，client_ref 去重（Worker 重推不重复入库）。
      const touches = Array.isArray(b.touches) ? (b.touches as Record<string, unknown>[]) : [];
      const shopList = await shops();
      const rows = touches.flatMap(touchRow(shopList));
      for (let i = 0; i < rows.length; i += 500) {
        const { error: e } = await db.from("outreach_touches").upsert(rows.slice(i, i + 500), { onConflict: "client_ref", ignoreDuplicates: true });
        if (e) throw e;
      }
      const names = users.filter((u) => u.active && (u.is_admin || (u.tab_permissions ?? []).some((t) => t === "outreach" || t === "plugin-send"))).map((u) => u.name);
      const shopSites = Object.fromEntries(shopList.map((s) => [s.shop_id, siteOfShop(s)]));
      // 改过密码 → 之前签发的插件 token 从本次同步起失效
      const minToken = Object.fromEntries(users.filter((u) => u.pwd_changed_at).map((u) => [u.name, Date.parse(u.pwd_changed_at!)]));
      return json({ applied, touched: rows.length, min_token: minToken, names, admins: [...adminNames], shops: shopSites, sites: [...new Set(Object.values(shopSites))] });
    }

    if (action === "me") return json({ name: acc.name, is_admin: acc.isAdmin });

    // 群发记录只读查询。1221.713（负责人 12-21，**变更**，取代 12-14 Q5=A「BD 看自己 + 负责站点」）：
    // 一般用户只看自己发的；站长 / 管理员看全部。
    if (action === "touch_list") {
      const from = String(b.from ?? "").slice(0, 10), to = String(b.to ?? "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new Error("from / to 须为 YYYY-MM-DD");
      const ownOnly = !seesAll(acc);
      let q = db.from("outreach_touches")
        .select("site_pool,shop_id,username,bd,kind,source,touched_at,touch_date,content,result,reason,label")
        .gte("touch_date", from).lte("touch_date", to).order("touched_at", { ascending: false }).limit(2000);
      // 站点按店铺算：PH 与 PH2 分开（负责人 12-30）；site_pool 仍是合并口径，只供归属计算
      const list = await shops();
      const siteBy = Object.fromEntries(list.map((s) => [s.shop_id, siteOfShop(s)]));
      if (b.site) q = q.in("shop_id", list.filter((s) => siteOfShop(s) === String(b.site).toUpperCase()).map((s) => s.shop_id));
      if (ownOnly) q = q.eq("bd", acc.name);
      else if (b.bd) q = q.eq("bd", String(b.bd));
      if (b.result) q = q.eq("result", String(b.result));
      if (b.handle) q = q.ilike("creator_key", `%${normalizeHandle(String(b.handle)).replace(/[%_]/g, "")}%`);
      const { data, error: e } = await q;
      if (e) throw e;
      // 当天的记录还在中转里，直接并进来（负责人 2027-01-02：登记记录要当天可看）
      let live: Record<string, unknown>[] = [], lastSync: unknown = null, liveError = "";
      try {
        const r = await relayTouches(from, to, ownOnly ? acc.name : b.bd ? String(b.bd) : null);
        lastSync = r.last_sync;
        const key = (x: Record<string, unknown>) => `${x.bd}|${x.shop_id}|${x.username}|${Date.parse(String(x.touched_at))}`;
        const have = new Set((data ?? []).map(key));
        const h = normalizeHandle(String(b.handle ?? ""));
        live = (r.rows.flatMap(touchRow(list)) as Record<string, unknown>[]).filter((x) => !have.has(key(x))
          && (!b.site || siteBy[String(x.shop_id)] === String(b.site).toUpperCase())
          && (!b.result || x.result === b.result) && (!h || String(x.username).includes(h)));
      } catch (e) { liveError = (e as Error).message; }
      const all = [...live, ...(data ?? [])].sort((x, y) => Date.parse(String(y.touched_at)) - Date.parse(String(x.touched_at)));
      return json({
        rows: all.slice(0, 2000).map((r) => ({ ...r, site: siteBy[String(r.shop_id ?? "")] ?? r.site_pool })), sites: [...new Set(Object.values(siteBy))].sort(),
        capped: all.length > 2000 || (data ?? []).length >= 2000, own_only: ownOnly, last_sync: lastSync, live_error: liveError,
      });
    }

    // 站点内重叠：同一店铺同一达人，冷却天数内被 2 个以上 BD 成功联系
    if (action === "touch_overlap") {
      const from = String(b.from ?? "").slice(0, 10), to = String(b.to ?? "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new Error("from / to 须为 YYYY-MM-DD");
      const list = await shops(), cd = await siteCooldowns(), own = !seesAll(acc);
      const siteBy = Object.fromEntries(list.map((s) => [s.shop_id, siteOfShop(s)]));
      const shop = b.site ? list.find((s) => siteOfShop(s) === String(b.site).toUpperCase())?.shop_id ?? "-" : null;
      const { data, error: e } = await db.rpc("touch_overlaps", {
        p_from: from, p_to: to, p_shop: shop, p_bd: own ? acc.name : null,
        p_days: Object.fromEntries(list.map((s) => [s.shop_id, cd[siteOfShop(s)] ?? 14])),
      });
      if (e) throw e;
      return json({ rows: ((data ?? []) as { shop_id: string }[]).map((r) => ({ ...r, site: siteBy[r.shop_id] ?? "" })), sites: [...new Set(Object.values(siteBy))].sort(), own_only: own });
    }

    if (action === "snapshot") {
      const site = await resolveSite(b as { shop_id?: string; site?: string });
      const { data, error } = await db.rpc("creator_tag_snapshot", { p_site: site });
      if (error) throw error;
      return json({ ...(data as Record<string, unknown>), cd: (await siteCooldowns())[site] ?? null });
    }

    if (action === "cooldown_get") {
      const sites = [...new Set((await shops()).map(siteOfShop).filter(Boolean))].sort();
      return json({ sites, days: await siteCooldowns() });
    }
    if (action === "cooldown_set") {
      if (!acc.isAdmin) return json({ error: "仅管理员可改冷却天数" }, 403);
      const known = new Set((await shops()).map(siteOfShop));
      const days: Record<string, number> = {};
      for (const [k, v] of Object.entries((b.days ?? {}) as Record<string, unknown>)) {
        const site = k.trim().toUpperCase(), s = String(v ?? "").trim();
        if (!s) continue;
        if (!known.has(site)) throw new Error(`没有站点 ${site}`);
        if (!/^\d+$/.test(s) || Number(s) < 1 || Number(s) > 90) throw new Error(`${site}：冷却天数须为 1–90 的整数`);
        days[site] = Number(s);
      }
      const { error } = await db.from("outreach_settings").upsert(
        { key: COOLDOWN_KEY, value: days, note: "插件群发站点冷却天数", updated_at: new Date().toISOString(), updated_by: acc.name }, { onConflict: "key" });
      if (error) throw error;
      return json({ days });
    }

    if ((action === "tag_add" || action === "tag_remove") && !acc.isAdmin && !relay) {
      return json({ error: "仅管理员可改达人标签" }, 403);
    }
    if (action === "tag_add" || action === "tag_remove") {
      const site = await resolveSite(b as { shop_id?: string; site?: string });
      const handle = normalizeHandle(String(b.handle ?? ""));
      const tag = cleanTag(b.tag);
      if (!handle || !tag) throw new Error("handle、tag 必填");
      if (action === "tag_add") {
        const { error } = await db.from("creator_tags").upsert({ site, handle, tag, created_by: acc.name }, { onConflict: "site,handle,tag", ignoreDuplicates: true });
        if (error) throw error;
      } else {
        let q = db.from("creator_tags").delete().eq("site", site).eq("handle", handle).eq("tag", tag);
        if (!acc.isAdmin) q = q.eq("created_by", acc.name);
        const { error } = await q;
        if (error) throw error;
      }
      return json({ ok: true, site, handle, tag });
    }

    if (action === "import_360") {
      // 1221.713：导入会整片覆盖 creator_360，只给管理员（达人标签移到「达人管理」页，只管理员可见）
      if (!acc.isAdmin) return json({ error: "仅管理员可导入 360 数据" }, 403);
      const rows = Array.isArray(b.rows) ? (b.rows as Record<string, unknown>[]) : [];
      if (!rows.length || rows.length > 5000) throw new Error("rows 每次 1–5,000 行");
      const byName = new Map((await shops()).map((s) => [String(s.shop_name ?? "").trim().toLowerCase(), siteOfShop(s)]));
      const scope = Array.isArray(b.replace_scope) ? (b.replace_scope as { shop?: string; owner?: string }[]) : [];
      for (const x of scope) {
        const site = byName.get(String(x.shop ?? "").trim().toLowerCase());
        const owner = dash(x.owner);
        if (!site) continue;
        let q = db.from("creator_360").delete().eq("site", site);
        q = owner ? q.eq("owner", owner) : q.is("owner", null);
        const { error } = await q;
        if (error) throw error;
      }
      const unknownShops = new Map<string, number>();
      const out = new Map<string, Record<string, unknown>>();
      for (const r of rows) {
        const handle = normalizeHandle(String(r.handle ?? ""));
        const shop = String(r.shop ?? "").trim();
        const site = byName.get(shop.toLowerCase());
        if (!handle) continue;
        if (!site) { unknownShops.set(shop, (unknownShops.get(shop) ?? 0) + 1); continue; }
        out.set(`${site}|${handle}`, { site, handle, shop, owner: dash(r.owner), tag: dash(r.tag), updated_on: toDate(r.updated), imported_at: new Date().toISOString() });
      }
      const list = [...out.values()];
      for (let i = 0; i < list.length; i += 1000) {
        const { error } = await db.from("creator_360").upsert(list.slice(i, i + 1000), { onConflict: "site,handle" });
        if (error) throw error;
      }
      return json({ ok: true, received: rows.length, written: list.length, duplicate: rows.length - list.length - [...unknownShops.values()].reduce((a, n) => a + n, 0), unknown_shops: Object.fromEntries(unknownShops) });
    }

    throw new Error("action 只能是 me / plugin_login / snapshot / cooldown_get / cooldown_set / touch_list / touch_overlap / tag_add / tag_remove / import_360 / relay_sync");
  } catch (error) {
    const status = (error as Error & { status?: number }).status ?? 400;
    return json({ error: (error as Error).message }, status);
  }
});
