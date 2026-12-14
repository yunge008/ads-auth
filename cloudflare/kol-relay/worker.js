// kol-relay：达人建联插件的白天中转（负责人 2026-12-14 选 Cloudflare 中转，Lovable 数据库白天不被唤醒）
//
// 插件 → 本 Worker（白天，任意次数）：
//   POST /snapshot {shop_id}                       → 该店铺所在站点的标签快照（KV 原样返回）
//   POST /tag {shop_id, handle, tag, remove?}      → 群发标签改动先存 D1，次日早上同步进 Lovable
//   POST /touch {touches:[{shop_id, handle, status, detail, content, owner, at}]} → 群发结果（含话术全文）先存 D1，次日早上写进 outreach_touches
//   请求头 x-kol-token = 插件登录时 Lovable 签发的 token（用户名|签发时间|HMAC），本 Worker 用同一把 SIGN_KEY 验签
// 本 Worker → Lovable（每天 UTC 23:40 = 新加坡 07:40（避开 07:00 快照与 5 号 07:20 上月重算），落在早晨已唤醒窗口，ads-auth docs/API_RATE_LIMITS.md §10.3）：
//   creator-tags relay_sync（带上未同步的标签改动，取回可用账号名、店铺→站点）+ 每个站点 snapshot → 写 KV
//
// 绑定：KV `KV`、D1 `DB`；变量 FN_URL、SUPABASE_KEY（公开 publishable key）、RELAY_NAME；
// 密钥 SIGN_KEY（= Lovable secret KOL_RELAY_SIGN_KEY）、RELAY_PASS（Lovable 账号「RELAY_NAME」的密码，该账号只勾 kol-relay 权限）。
// 免费额度：KV 每天写 ≈ 站点数 + 2 次；D1 每天写 = 标签改动条数；Workers 每天 10 万次请求。

const json = (b, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" } });
const normHandle = (s) => String(s || "").trim().replace(/^@+/, "").replace(/\s+/g, "").toLowerCase();
const cleanTag = (t) => String(t || "").trim().replace(/\s+/g, " ").slice(0, 20);

async function hmacHex(key, msg) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
  return Array.from(sig).map((x) => x.toString(16).padStart(2, "0")).join("");
}

// token = encodeURIComponent(用户名)|毫秒时间|hex；账号停用 / 去掉「达人建联」权限后，次日同步的名单里没有它即失效。
async function verify(req, env) {
  const t = req.headers.get("x-kol-token") || "";
  const parts = t.split("|");
  if (parts.length !== 3) return null;
  const want = await hmacHex(env.SIGN_KEY, `${parts[0]}|${parts[1]}`);
  if (want.length !== parts[2].length) return null;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ parts[2].charCodeAt(i);
  if (diff) return null;
  const name = decodeURIComponent(parts[0]);
  const names = await env.KV.get("names", "json");
  if (Array.isArray(names) && !names.includes(name)) return null;
  return name;
}

async function siteOf(env, shopId) {
  const shops = (await env.KV.get("shops", "json")) || {};
  return shops[String(shopId || "")] || "";
}

async function callFn(env, body) {
  const res = await fetch(env.FN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: env.SUPABASE_KEY,
      Authorization: `Bearer ${env.SUPABASE_KEY}`,
      "x-admin-name": encodeURIComponent(env.RELAY_NAME),
      "x-admin-passcode": env.RELAY_PASS,
    },
    body: JSON.stringify(body),
  });
  return res;
}

async function markSynced(env, table, rows) {
  if (!rows.length) return;
  const ids = rows.map((o) => o.id);
  await env.DB.prepare(`update ${table} set synced_at = ? where id in (${ids.map(() => "?").join(",")})`).bind(Date.now(), ...ids).run();
}

async function sync(env) {
  const started = Date.now();
  let j = null, opsN = 0, touchN = 0, applied = 0, touched = 0;
  // 每批 ≤2000 条标签改动 + ≤2000 条群发记录，最多 5 批（免费版每次触发 50 个子请求，留给各站点快照）
  for (let round = 0; round < 5; round++) {
    const { results: ops } = await env.DB.prepare("select id, site, handle, tag, remove, by from tag_ops where synced_at is null order by id limit 2000").all();
    const { results: touches } = await env.DB.prepare("select id, site, shop_id, handle, status, detail, content, owner, by, at from touches where synced_at is null order by id limit 2000").all();
    if (round > 0 && !ops.length && !touches.length) break;
    const res = await callFn(env, { action: "relay_sync", ops: ops.map((o) => ({ ...o, remove: !!o.remove })), touches });
    j = await res.json().catch(() => ({}));
    if (!res.ok || j.error) throw new Error(`relay_sync ${res.status} ${j.error || ""}`);
    await markSynced(env, "tag_ops", ops);
    await markSynced(env, "touches", touches);
    opsN += ops.length; touchN += touches.length; applied += j.applied || 0; touched += j.touched || 0;
    if (ops.length < 2000 && touches.length < 2000) break;
  }
  const cutoff = Date.now() - 30 * 864e5;
  await env.DB.prepare("delete from tag_ops where synced_at < ?").bind(cutoff).run();
  await env.DB.prepare("delete from touches where synced_at < ?").bind(cutoff).run();
  await env.KV.put("names", JSON.stringify(j.names || []));
  await env.KV.put("shops", JSON.stringify(j.shops || {}));
  const done = [];
  for (const site of j.sites || []) {
    const r = await callFn(env, { action: "snapshot", site });
    if (!r.ok) { done.push(`${site}:HTTP${r.status}`); continue; }
    await env.KV.put(`snap:${site}`, await r.text()); // 原样转存，不解析（省 CPU）
    done.push(site);
  }
  const log = { at: new Date().toISOString(), ms: Date.now() - started, ops: opsN, applied, touches: touchN, touched, sites: done };
  await env.KV.put("last_sync", JSON.stringify(log));
  return log;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type,x-kol-token" } });
    if (url.pathname === "/health") return json({ ok: true, last_sync: await env.KV.get("last_sync", "json") });
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!env.SIGN_KEY) return json({ error: "中转未配置 SIGN_KEY" }, 503);
    const name = await verify(req, env);
    if (!name) return json({ error: "登录已失效，请在插件弹窗重新登录" }, 401);
    const b = await req.json().catch(() => ({}));

    if (url.pathname === "/snapshot") {
      const site = await siteOf(env, b.shop_id);
      if (!site) return json({ error: `未知店铺 ${b.shop_id}（次日早上同步后才有新授权店铺）` }, 404);
      const body = await env.KV.get(`snap:${site}`, "stream");
      if (!body) return json({ error: `站点 ${site} 还没有快照` }, 404);
      return new Response(body, { headers: { "Content-Type": "application/json; charset=utf-8" } });
    }

    if (url.pathname === "/tag") {
      const site = await siteOf(env, b.shop_id);
      const handle = normHandle(b.handle);
      const tag = cleanTag(b.tag);
      if (!site || !handle || !tag) return json({ error: "shop_id / handle / tag 不完整" }, 400);
      await env.DB.prepare("insert into tag_ops (site, handle, tag, remove, by, at) values (?, ?, ?, ?, ?, ?)")
        .bind(site, handle, tag, b.remove ? 1 : 0, name, Date.now()).run();
      return json({ ok: true, site, handle, tag });
    }

    if (url.pathname === "/touch") {
      const list = Array.isArray(b.touches) ? b.touches.slice(0, 200) : [];
      const stmts = [];
      const shops = (await env.KV.get("shops", "json")) || {};
      for (const t of list) {
        const site = shops[String(t.shop_id || "")] || "";
        const handle = normHandle(t.handle);
        const at = Number(t.at) || 0;
        if (!site || !handle || !at) continue;
        stmts.push(env.DB.prepare("insert or ignore into touches (site, shop_id, handle, status, detail, content, owner, by, at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(site, String(t.shop_id), handle, String(t.status || "").slice(0, 40), String(t.detail || "").slice(0, 300),
            String(t.content || "").slice(0, 4000), t.owner ? String(t.owner).slice(0, 40) : null, name, at));
      }
      if (stmts.length) await env.DB.batch(stmts);
      return json({ ok: true, n: stmts.length, dropped: list.length - stmts.length });
    }

    return json({ error: "not found" }, 404);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(sync(env).catch(async (e) => {
      await env.KV.put("last_sync", JSON.stringify({ at: new Date(Date.now()).toISOString(), error: String(e.message || e) }));
    }));
  },
};
