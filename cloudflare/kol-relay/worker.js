// kol-relay：达人建联插件的白天中转（负责人 2026-12-14 选 Cloudflare 中转，Lovable 数据库白天不被唤醒）
//
// 插件 → 本 Worker（白天，任意次数）：
//   POST /snapshot {shop_id}                       → 该店铺所在站点的标签快照（KV 原样返回）
//   POST /tag {shop_id, handle, tag, remove?}      → 群发标签改动先存 D1，次日早上同步进 Lovable
//   POST /touch {touches:[{shop_id, handle, status, detail, content, owner, at}]} → 群发结果（含话术全文）先存 D1，次日早上写进 outreach_touches
//   POST /hist {shop_id, after}                    → 该站点全部 BD 发送成功的记录，按 id 增量：rows [id, 用户名, 群发标签, 群发人, 毫秒]
//        带 after_note 时另返回备注 notes [id, 用户名, 归因人, 起始日, 备注, 毫秒]
//   POST /note {shop_id, handle, owner, start, text} → 达人备注（所有 BD 可见；只追加，最新一条为准，空 = 清掉）
//   POST /pkgs {shop_id}                           → 本人在该站点能用的任务包（不含名单）
//   POST /pkg_claim {id}                           → 领取 / 继续：名单（去掉已发成功的）+ 默认话术；过期、取消的返回 410
//   /touch 的每条可带 pkg = 任务包 id，任务包进度由此得出
// Lovable 函数 outreach-packages → 本 Worker（#svc 短时签名）：
//   POST /svc {op:"put", pkg} · {op:"cancel", id} · {op:"state", ids:[]}
// Lovable 函数 creator-tags → 本 Worker：{op:"touches", from, to, by?, after} 还没入库的群发记录（网页当天就能看到），每页 500
//   请求头 x-kol-token = 插件登录时 Lovable 签发的 token（用户名|签发时间|HMAC），本 Worker 用同一把 SIGN_KEY 验签
// 本 Worker → Lovable（每天新加坡 07:40，失败则 08:10、08:40 各再试一次；cron UTC `10,40 0,23 * * *`，07:10 那次空转（避开 07:00 快照与 5 号 07:20 上月重算），落在早晨已唤醒窗口，ads-auth docs/API_RATE_LIMITS.md §10.3）：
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

// 任务包：创建后 24 小时没领取 → 过期；领取后 24 小时没有新进展 → 过期。每个达人都有结果 → 发完。
const PKG_IDLE = 24 * 3600e3;
const pkgState = (p, done, now = Date.now()) =>
  p.closed || (done >= p.n ? "done" : !p.claimed_at ? (now > p.expires_at ? "expired" : "open") : now > Math.max(p.claimed_at, p.last_at || 0) + PKG_IDLE ? "expired" : "claimed");
const resultOf = (st) => (st.startsWith("发送成功") ? "sent" : st.startsWith("跳过") ? "blocked" : "failed");
/** 每个达人取最后一次结果；发送成功后不再被后面的结果覆盖 */
async function pkgResults(env, id) {
  const { results } = await env.DB.prepare("select handle, status, detail, at from touches where pkg = ? order by at").bind(id).all();
  const m = new Map();
  for (const t of results) {
    const r = resultOf(t.status);
    if ((m.get(t.handle) || [])[1] === "sent") continue;
    m.set(t.handle, [t.handle, r, r === "sent" ? null : [t.status, t.detail].filter(Boolean).join("；").slice(0, 300), new Date(t.at).toISOString()]);
  }
  return m;
}
/** 过期后落库，之后补传的旧结果不会让它复活 */
async function settle(env, p, done) {
  const state = pkgState(p, done);
  if (!p.closed && state === "expired") await env.DB.prepare("update pkgs set closed = 'expired', closed_at = ? where id = ? and closed is null").bind(Date.now(), p.id).run();
  return state;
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
  // 名单每天 07:40 更新：之后才登录的（新账号）以登录时的校验为准；名单里没有、或改过密码之前签发的失效
  const at = Number(parts[1]) || 0;
  const meta = (await env.KV.get("names_meta", "json")) || {};
  if (Array.isArray(names) && !names.includes(name) && !(meta.at && at > meta.at)) return null;
  if (((meta.min || {})[name] || 0) > at) return null;
  return name;
}

/** Lovable 函数的短时签名：#svc|毫秒|hmac。用户名经 encodeURIComponent 后不会出现 #，不会冒充 */
async function verifySvc(req, env) {
  const p = (req.headers.get("x-kol-token") || "").split("|");
  return p.length === 3 && p[0] === "#svc" && Math.abs(Date.now() - Number(p[1])) < 300e3 && p[2] === (await hmacHex(env.SIGN_KEY, `#svc|${p[1]}`));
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
    signal: AbortSignal.timeout(90_000),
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
    const { results: touches } = await env.DB.prepare("select id, site, shop_id, handle, status, detail, content, owner, by, at, pkg, label from touches where synced_at is null order by id limit 2000").all();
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
  // 发送成功的长期留（插件悬停看全部群发历史），只清掉话术全文（Lovable 里有）；跳过 / 失败的 30 天删
  await env.DB.prepare("delete from touches where synced_at < ? and status not like '发送成功%'").bind(cutoff).run();
  await env.DB.prepare("update touches set content = null where synced_at < ? and content is not null").bind(cutoff).run();
  await env.DB.prepare("delete from pkgs where created_at < ?").bind(cutoff).run();
  await env.KV.put("names", JSON.stringify(j.names || []));
  await env.KV.put("names_meta", JSON.stringify({ at: started, min: j.min_token || {} }));
  await env.KV.put("shops", JSON.stringify(j.shops || {}));
  const done = [], bad = [];
  for (const site of j.sites || []) {
    const r = await callFn(env, { action: "snapshot", site }).catch((e) => ({ ok: false, status: String(e.message || e).slice(0, 60) }));
    if (!r.ok) { bad.push(`${site}:${r.status}`); continue; }
    await env.KV.put(`snap:${site}`, await r.text()); // 原样转存，不解析（省 CPU）
    done.push(site);
  }
  if (bad.length) throw new Error(`快照没取到 ${bad.join(" ")}`);   // 没取到的站点仍用上一版，等下一次重试
  const log = { at: new Date().toISOString(), ms: Date.now() - started, ops: opsN, applied, touches: touchN, touched, sites: done };
  await env.KV.put("last_sync", JSON.stringify(log));
  return log;
}

/** 同步「日」从新加坡 07:30 起算 */
const syncDay = (t) => new Date(t + 30 * 60e3).toISOString().slice(0, 10);

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type,x-kol-token" } });
    if (url.pathname === "/health") return json({ ok: true, last_sync: await env.KV.get("last_sync", "json") });
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!env.SIGN_KEY) return json({ error: "中转未配置 SIGN_KEY" }, 503);
    if (url.pathname === "/svc") {
      if (!(await verifySvc(req, env))) return json({ error: "签名无效" }, 401);
      const b = await req.json().catch(() => ({}));
      if (b.op === "put") {
        const p = b.pkg;
        await env.DB.prepare("insert or ignore into pkgs (id, site, bd, name, message, items, n, created_at, expires_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(p.id, p.site, p.bd, p.name, p.message, JSON.stringify(p.items), p.items.length, p.created_at, p.expires_at).run();
        return json({ ok: true });
      }
      if (b.op === "cancel") {
        await env.DB.prepare("update pkgs set closed = 'cancelled', closed_at = ? where id = ? and closed is null").bind(Date.now(), b.id).run();
        return json({ ok: true });
      }
      if (b.op === "state") {
        const out = [];
        for (const id of (b.ids || []).slice(0, 40)) {
          const p = await env.DB.prepare("select id, n, expires_at, claimed_at, last_at, closed from pkgs where id = ?").bind(id).first();
          if (!p) { out.push({ id, missing: true }); continue; }
          const res = await pkgResults(env, id);
          out.push({ id, state: await settle(env, p, res.size), claimed_at: p.claimed_at, last_at: p.last_at, items: [...res.values()] });
        }
        return json({ pkgs: out });
      }
      if (b.op === "touches") {
        const { results } = await env.DB.prepare(
          `select id, site, shop_id, handle, status, detail, content, owner, by, at, pkg, label from touches where synced_at is null and id > ? and at >= ? and at < ?${b.by ? " and by = ?" : ""} order by id limit 500`)
          .bind(...[Number(b.after) || 0, Number(b.from) || 0, Number(b.to) || Date.now(), ...(b.by ? [String(b.by)] : [])]).all();
        return json({ rows: results, more: results.length === 500, last_sync: await env.KV.get("last_sync", "json") });
      }
      return json({ error: "op 无效" }, 400);
    }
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

    if (url.pathname === "/hist") {
      const site = await siteOf(env, b.shop_id);
      if (!site) return json({ error: `未知店铺 ${b.shop_id}` }, 404);
      const { results } = await env.DB.prepare("select id, handle, label, by, at from touches where site = ? and id > ? and status like '发送成功%' order by id limit 5000").bind(site, Number(b.after) || 0).all();
      const out = { rows: results.map((t) => [t.id, t.handle, t.label, t.by, t.at]), more: results.length === 5000 };
      if (b.after_note !== undefined) {
        const { results: ns } = await env.DB.prepare("select id, handle, owner, start, text, at from notes where site = ? and id > ? order by id limit 5000").bind(site, Number(b.after_note) || 0).all();
        out.notes = ns.map((t) => [t.id, t.handle, t.owner, t.start, t.text, t.at]);
        out.more = out.more || ns.length === 5000;
      }
      return json(out);
    }

    if (url.pathname === "/note") {
      const site = await siteOf(env, b.shop_id);
      const handle = normHandle(b.handle);
      if (!site || !handle) return json({ error: "shop_id / handle 不完整" }, 400);
      const start = /^\d{4}-\d{2}-\d{2}$/.test(b.start || "") ? b.start : "";
      await env.DB.prepare("insert into notes (site, handle, owner, start, text, by, at) values (?, ?, ?, ?, ?, ?, ?)")
        .bind(site, handle, String(b.owner || "").slice(0, 40), start, String(b.text || "").trim().slice(0, 300), name, Date.now()).run();
      return json({ ok: true });
    }

    if (url.pathname === "/pkgs") {
      const site = await siteOf(env, b.shop_id);
      const { results } = await env.DB.prepare(
        "select p.id, p.name, p.message, p.n, p.expires_at, p.claimed_at, p.last_at, p.closed, (select count(distinct handle) from touches t where t.pkg = p.id) as done from pkgs p where p.bd = ? and p.site = ? and p.closed is null order by p.created_at").bind(name, site).all();
      const list = [];
      for (const p of results) {
        const state = await settle(env, p, p.done);
        if (state !== "open" && state !== "claimed") continue;
        list.push({ id: p.id, name: p.name, message: p.message, n: p.n, done: p.done, state, until: state === "open" ? p.expires_at : Math.max(p.claimed_at, p.last_at || 0) + PKG_IDLE });
      }
      return json({ site, list });
    }

    if (url.pathname === "/pkg_claim") {
      const p = await env.DB.prepare("select * from pkgs where id = ? and bd = ?").bind(String(b.id || ""), name).first();
      if (!p) return json({ error: "没有这个任务包" }, 404);
      const res = await pkgResults(env, p.id);
      const state = await settle(env, p, res.size);
      if (state === "expired" || state === "cancelled") return json({ error: state === "expired" ? "任务包已过期，名单已放开" : "任务包已取消" }, 410);
      if (!p.claimed_at) await env.DB.prepare("update pkgs set claimed_at = ? where id = ? and claimed_at is null").bind(Date.now(), p.id).run();
      return json({ id: p.id, site: p.site, name: p.name, message: p.message, items: JSON.parse(p.items).filter(([h]) => (res.get(h) || [])[1] !== "sent") });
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
      const mine = new Map();                         // 任务包 id → 是不是本人的
      for (const id of new Set(list.map((t) => String(t.pkg || "")).filter(Boolean))) {
        mine.set(id, !!(await env.DB.prepare("select 1 as x from pkgs where id = ? and bd = ?").bind(id, name).first()));
      }
      const last = new Map();
      for (const t of list) {
        const pkg = mine.get(String(t.pkg || "")) ? String(t.pkg) : null;
        const site = shops[String(t.shop_id || "")] || "";
        const handle = normHandle(t.handle);
        const at = Number(t.at) || 0;
        if (!site || !handle || !at) continue;
        if (pkg) last.set(pkg, Math.max(last.get(pkg) || 0, at));
        stmts.push(env.DB.prepare("insert or ignore into touches (site, shop_id, handle, status, detail, content, owner, by, at, pkg, label) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(site, String(t.shop_id), handle, String(t.status || "").slice(0, 40), String(t.detail || "").slice(0, 300),
            String(t.content || "").slice(0, 4000), t.owner ? String(t.owner).slice(0, 40) : null, name, at, pkg, String(t.label || "").trim().slice(0, 30) || null));
      }
      for (const [id, at] of last) stmts.push(env.DB.prepare("update pkgs set last_at = max(coalesce(last_at, 0), ?) where id = ? and closed is null").bind(at, id));
      if (stmts.length) await env.DB.batch(stmts);
      const n = stmts.length - last.size;
      return json({ ok: true, n, dropped: list.length - n });
    }

    return json({ error: "not found" }, 404);
  },

  async scheduled(event, env, ctx) {
    const at = new Date(event.scheduledTime);
    if (at.getUTCHours() === 23 && at.getUTCMinutes() < 30) return;
    ctx.waitUntil((async () => {
      const last = (await env.KV.get("last_sync", "json")) || {};
      const ok = last.error ? last.ok_at : last.at;                     // 最近一次成功
      if (ok && syncDay(Date.parse(ok)) === syncDay(event.scheduledTime)) return;   // 今天已成功，不再唤醒数据库
      try { await sync(env); } catch (e) {
        await env.KV.put("last_sync", JSON.stringify({ at: new Date().toISOString(), error: String(e.message || e).slice(0, 300), ok_at: ok || null }));
      }
    })());
  },
};
