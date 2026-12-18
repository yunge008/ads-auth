// Cloudflare Worker `engrave-ask`：无留言刻字单 → 查买家对话 → 客户没发过消息就发一句询问刻字内容（负责人 2026-12-15，第 1 步，不接 AI）。
// 现阶段默认「只登记」：判定结果写飞书「刻字询问记录」，不发任何消息。真正发送要同时满足：
//   ① 飞书「刻字询问话术」B1 = 发送  ② Worker 变量 ALLOW_SEND = "1"（硬闸，负责人看过只登记结果后才设）
// 不碰 Lovable 数据库：每天新加坡 07:45（早晨已唤醒窗口）调一次 Lovable 路由 engrave-ask-token 取店铺短期令牌，存 D1。
//
// 定时：
//   "* * * * *"  每分钟：查各店近 10 分钟有更新的订单（断档最多补 1 小时）→ 刻字单判定 → 排队查对话（每轮最多 MAX_CONV 单）→ 写飞书
//   其中 UTC 23:45（新加坡 07:45）那一分钟先拉令牌（账户免费额度共 5 个 cron，只剩 1 个）
// 绑定：D1 `DB`（schema.sql）
// 变量（wrangler.toml [vars]）：TOKEN_URL、FEISHU_SS、LOG_SHEET、TPL_SHEET、MAX_CONV、MAX_AGE_H、ALLOW_SEND
// 密钥（Cloudflare 后台 → Workers → engrave-ask → Settings → Variables and Secrets）：
//   ENGRAVE_ASK_KEY（= Lovable 库 engrave_ask_settings.ask_key）、FEISHU_APP_SECRET、FEISHU_BOT_WEBHOOK、TEST_KEY（可选，手动测试用）；FEISHU_APP_ID 在 wrangler.toml [vars]（1217.646）
import { judgeOrder, buyerSpoke, textOf, sgt, normKey, normFace, convFail, lateRound, lateRows, parseHours, hhmm, sgtDay, deadlineOf } from "./logic.js";

const TT = "https://open-api.tiktokglobalshop.com";
const FS = "https://open.feishu.cn/open-apis";
const now = () => Math.floor(Date.now() / 1000);
const enc = new TextEncoder();
const WAIT = new Set(["ON_HOLD", "AWAITING_SHIPMENT"]);

// ───────────── D1 配置 ─────────────
async function cfgAll(env) {
  const { results } = await env.DB.prepare("select k, v, at from cfg").all();
  const m = {};
  for (const r of results ?? []) m[r.k] = { v: r.v, at: r.at };
  return m;
}
const cfgSet = (env, k, v) => env.DB.prepare("insert into cfg (k, v, at) values (?1, ?2, ?3) on conflict(k) do update set v = ?2, at = ?3").bind(k, String(v), now());

// ───────────── TikTok Shop 签名调用 ─────────────
async function hmac(secret, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** TikTok 偶发的 HTTP 5xx / 36009003 Internal error / 网络错误：瞬时错误 */
export const isTransient = (r) => r.code === 36009003 || (r.code === null && /HTTP 5\d\d|network|fetch|timed? ?out|connection/i.test(String(r.message)));
const TRANSIENT_TXT = /HTTP 5\d\d|36009003|network|fetch failed|timed? ?out|connection/i;

/** 瞬时错误隔 1 秒、3 秒原样重试 2 次；发消息（POST …/messages）不重试，避免重复发送 */
async function tts(shop, method, path, query = {}, body) {
  const noRetry = method === "POST" && /\/messages$/.test(path);
  let r;
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((ok) => setTimeout(ok, i === 1 ? 1000 : 3000));
    r = await ttsOnce(shop, method, path, query, body);
    if (noRetry || !isTransient(r)) break;
  }
  return r;
}
async function ttsOnce(shop, method, path, query = {}, body) {
  const bodyText = body === undefined ? "" : JSON.stringify(body);
  const q = { ...query, app_key: shop.app_key, timestamp: String(now()) };
  if (shop.shop_cipher) q.shop_cipher = shop.shop_cipher;
  let s = path;
  for (const k of Object.keys(q).sort()) s += k + q[k];
  q.sign = await hmac(shop.app_secret, shop.app_secret + s + bodyText + shop.app_secret);
  try {
    const r = await fetch(`${TT}${path}?${new URLSearchParams(q)}`, {
      method,
      headers: { "content-type": "application/json", "x-tts-access-token": shop.access_token },
      body: method === "POST" ? bodyText : undefined,
    });
    const j = await r.json().catch(() => ({ code: null, message: `HTTP ${r.status}` }));
    return { code: typeof j.code === "number" ? j.code : null, message: j.message ?? `HTTP ${r.status}`, data: j.data ?? null };
  } catch (e) {
    return { code: null, message: String(e), data: null };
  }
}

// ───────────── 飞书 ─────────────
// token 缓存：cfg.fs_token.v = JSON {t, exp}，exp = 取到时 now + 返回的 expire（剩余秒数）。
// 飞书在旧 token 剩余不到 30 分钟前再次请求会返回同一个旧 token（与 Lovable 共用同一应用，旧 token 可能是 Lovable 取的），
// 所以不能一律按 1.5 小时算（12-17 05:11 UTC 取到 03:41 发的旧 token，05:41 过期后每轮 99991663）。提前 5 分钟换。
const FS_TOKEN_BAD = new Set([99991661, 99991663, 99991677]); // 缺 token / token 无效 / token 过期
async function fsToken(env, cfg, force = false) {
  const c = cfg.fs_token;
  if (!force && c) {
    let o = null;
    try { o = JSON.parse(c.v); } catch { /* 旧格式（纯 token 字符串）：不知道到期时间，重新取 */ }
    if (o?.t && Number(o.exp) > now() + 300) return o.t;
  }
  const r = await fetch(`${FS}/auth/v3/tenant_access_token/internal`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: env.FEISHU_APP_ID, app_secret: env.FEISHU_APP_SECRET }),
  });
  const j = await r.json();
  if (j.code !== 0) throw new Error(`飞书 token：${j.code} ${j.msg}`);
  const v = JSON.stringify({ t: j.tenant_access_token, exp: now() + (Number(j.expire) > 0 ? Number(j.expire) : 600) });
  await cfgSet(env, "fs_token", v).run();
  cfg.fs_token = { v, at: now() };
  return j.tenant_access_token;
}
async function fsOnce(tok, method, path, body) {
  const r = await fetch(FS + path, {
    method, headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${tok}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return r.json().catch(() => ({ code: -1, msg: `HTTP ${r.status}` }));
}
/** 飞书接口：token 无效（99991661/99991663/99991677）时清缓存、强制重取一次 token 再重试一次。 */
async function fs(env, cfg, method, path, body) {
  let j = await fsOnce(await fsToken(env, cfg), method, path, body);
  if (FS_TOKEN_BAD.has(j.code)) {
    await env.DB.prepare("delete from cfg where k = 'fs_token'").run();
    delete cfg.fs_token;
    j = await fsOnce(await fsToken(env, cfg, true), method, path, body);
  }
  if (j.code !== 0) throw new Error(`飞书 ${path.split("?")[0]}：${j.code} ${j.msg}`);
  return j.data;
}
async function bot(env, cfg, kind, title, lines) {
  // 同类提醒 6 小时最多一次
  const k = `alert_${kind}`;
  if (!env.FEISHU_BOT_WEBHOOK || (cfg[k] && cfg[k].at > now() - 6 * 3600)) return;
  await fetch(env.FEISHU_BOT_WEBHOOK, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ msg_type: "post", content: { post: { zh_cn: { title, content: lines.map((t) => [{ tag: "text", text: t }]) } } } }),
  });
  await cfgSet(env, k, "1").run();
}

/** 话术表：B1 = 模式；第 4 行起 A 站点 B 产品组 C 刻字面（空 = 任意面）D 产品类型 E 刻字约束 F 话术（1 件）G 话术（多件）。10 分钟读一次，缓存在 D1。 */
async function loadTpl(env, cfg) {
  if (cfg.tpl && cfg.tpl.at > now() - 600) return JSON.parse(cfg.tpl.v);
  const d = await fs(env, cfg, "GET", `/sheets/v2/spreadsheets/${env.FEISHU_SS}/values/${encodeURIComponent(`${env.TPL_SHEET}!A1:G300`)}?valueRenderOption=ToString`);
  const rows = d?.valueRange?.values ?? [];
  const mode = String(rows[0]?.[1] ?? "").trim() || "只登记";
  const list = [];
  for (const r of rows.slice(3)) {
    const site = String(r?.[0] ?? "").trim(), key = normKey(r?.[1]);
    if (site && key) list.push([site, key, normFace(r?.[2]), String(r?.[5] ?? ""), String(r?.[6] ?? "")]);
  }
  const t = { mode, list };
  await cfgSet(env, "tpl", JSON.stringify(t)).run();
  return t;
}

// ───────────── 令牌 ─────────────
async function pullTokens(env) {
  if (!env.ENGRAVE_ASK_KEY) throw new Error("Worker 未设密钥 ENGRAVE_ASK_KEY");
  const r = await fetch(env.TOKEN_URL, { method: "POST", headers: { "x-engrave-ask-key": env.ENGRAVE_ASK_KEY ?? "" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !Array.isArray(j.shops)) throw new Error(`取令牌 HTTP ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  await env.DB.batch([cfgSet(env, "shops", JSON.stringify(j.shops)), env.DB.prepare("delete from cfg where k = 'pull_fail'")]);
  return j.shops;
}

// ───────────── 每分钟一轮 ─────────────
async function tick(env) {
  const cfg = await cfgAll(env);
  const t0 = now();
  try {
    await fsToken(env, cfg);
  } catch (e) {
    await bot(env, cfg, "feishu", "刻字询问：飞书 token 失败", [String(e)]);
    return { error: String(e) };
  }
  // 话术表读不到（飞书报错等）不能让整轮中断：有旧缓存就沿用并记错，没有就记 runlog + 提醒后结束本轮（1217.660）
  const errs = [];
  let tpl;
  try {
    tpl = await loadTpl(env, cfg);
  } catch (e) {
    errs.push(`读话术表：${String(e)}`);
    if (cfg.tpl) tpl = JSON.parse(cfg.tpl.v);
    else {
      await bot(env, cfg, "tick", "刻字询问：本轮有错误", errs);
      await env.DB.prepare("insert or replace into runlog (at, seen, queued, done, logged, err) values (?1,0,0,0,0,?2)").bind(t0, errs.join(" | ").slice(0, 1000)).run();
      return { error: errs[0] };
    }
  }
  if (tpl.mode === "关闭") return { mode: tpl.mode };
  const tplMap = new Map(tpl.list.map(([site, key, face, one, multi]) => [`${site}|${key}|${face}`, { one, multi }]));

  let shops = cfg.shops ? JSON.parse(cfg.shops.v) : null;
  if (!shops && env.ENGRAVE_ASK_KEY && !(cfg.pull_fail && cfg.pull_fail.at > now() - 3600)) {
    try { shops = await pullTokens(env); } catch (e) { await cfgSet(env, "pull_fail", String(e)).run(); await bot(env, cfg, "pull", "刻字询问：取店铺令牌失败", [String(e)]); }
  }
  if (!shops?.length) return { error: "无店铺令牌" };
  // 令牌里可能有只给临期预警用的店（1217.673）：刻字询问只查 ASK_SITES 里的站点（未设 = 全部）
  const askSites = String(env.ASK_SITES ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (askSites.length) shops = shops.filter((s) => askSites.includes(s.site));
  if (!shops.length) return { error: "ASK_SITES 内无店铺令牌" };
  const shopOf = new Map(shops.map((s) => [String(s.shop_id), s]));

  // ① 查单：update_time ≥ max(上次成功 − 2 分钟, 现在 − 1 小时)，至少回看 10 分钟
  const last = Number(cfg.last_ok?.v ?? 0);
  const ge = Math.min(t0 - 600, Math.max(last - 120, t0 - 3600));
  const maxAge = Number(env.MAX_AGE_H ?? 24) * 3600;
  const ins = [], logRows = [];
  let seen = 0;
  // 只查两种待处理状态（1217.674）：原来不分状态查近 10 分钟所有更新、最多 3 页×50，
  // 发货/签收等更新一多就只看到最新 150 条，刚进待发货的单可能被挤掉。现在按状态分开查、每页 100、翻到底（每状态最多 LIST_PAGES 页）
  const maxP = Number(env.LIST_PAGES ?? 5);
  for (const shop of shops) {
    for (const order_status of WAIT) {
      let page_token = "", p = 0;
      for (; p < maxP; p++) {
        const r = await tts(shop, "POST", "/order/202309/orders/search",
          { page_size: "100", sort_field: "update_time", sort_order: "DESC", ...(page_token ? { page_token } : {}) }, { order_status, update_time_ge: ge });
        if (r.code !== 0) { errs.push(`${shop.site} orders/search ${order_status} ${r.code} ${r.message}`); page_token = ""; break; }
        for (const o of r.data?.orders ?? []) {
          seen++;
          if (!WAIT.has(o.status) || Number(o.create_time) < t0 - maxAge) continue;
          const j = judgeOrder(o, shop.site, tplMap);
          if (!j) continue;
          ins.push(env.DB.prepare(
            "insert into ask (order_id, shop_id, site, create_time, buyer_uid, skus, groups, state, reason, msg, first_at, logged) values (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12) on conflict(order_id) do nothing",
          ).bind(String(o.id), String(shop.shop_id), shop.site, Number(o.create_time), String(o.user_id ?? ""), j.skus, j.groups, j.state, j.reason, j.msg, t0,
            // 有客户留言 / 商家备注的单只在 D1 去重，不写飞书（负责人 12-15）
            j.state === "跳过·有留言" || j.state === "跳过·有备注" ? 1 : 0));
        }
        page_token = r.data?.next_page_token ?? "";
        if (!page_token) break;
      }
      if (page_token) errs.push(`${shop.site} ${order_status} 近 ${Math.round((t0 - ge) / 60)} 分钟更新超过 ${maxP * 100} 单，只看了最新的 ${maxP * 100} 单`);
    }
  }
  if (ins.length) await env.DB.batch(ins);

  // ② 排队单查对话（每轮最多 MAX_CONV 单）
  const { results: queue } = await env.DB.prepare("select * from ask where state = 'queue' order by first_at limit ?1").bind(Number(env.MAX_CONV ?? 6)).all();
  const upd = [];
  const canSend = tpl.mode === "发送" && env.ALLOW_SEND === "1";
  for (const a of queue ?? []) {
    const shop = shopOf.get(a.shop_id);
    let state, reason = "", conv = "";
    if (!shop) { state = "失败"; reason = "店铺无令牌"; }
    else if (!a.buyer_uid) { state = "失败"; reason = "订单无 user_id"; }
    else {
      const c = await tts(shop, "POST", "/customer_service/202309/conversations", {}, { buyer_user_id: a.buyer_uid });
      conv = c.data?.conversation_id ?? "";
      if (c.code !== 0 || !conv) ({ state, reason } = convFail(c.code, c.message)); // 45109003 → 跳过·不可发起，不算本轮错误（1217.672）
      else {
        // 窗口 = 下单前 3 天至今（Q2 默认），倒序翻页直到早于窗口，最多 3 页
        const since = Number(a.create_time) - 3 * 86400;
        let spoke = null, pt = "", err = "";
        for (let p = 0; p < 3 && !spoke; p++) {
          const m = await tts(shop, "GET", `/customer_service/202309/conversations/${conv}/messages`,
            { page_size: "10", sort_order: "DESC", sort_field: "create_time", ...(pt ? { page_token: pt } : {}) });
          if (m.code !== 0) { err = `读消息 ${m.code} ${m.message}`; break; }
          const ms = m.data?.messages ?? [];
          spoke = buyerSpoke(ms, since);
          pt = m.data?.next_page_token ?? "";
          if (!pt || !ms.length || Math.min(...ms.map((x) => Number(x.create_time ?? 0))) < since) break;
        }
        if (err) { state = "失败"; reason = err.slice(0, 200); }
        else if (spoke) { state = "跳过·客户已发消息"; reason = `${sgt(spoke.at)} ${spoke.type} ${spoke.text}`; }
        else if (!a.msg) { state = "跳过·话术未填"; }
        else if (!canSend) { state = "待发·只登记"; }
        else {
          const s = await tts(shop, "POST", `/customer_service/202606/conversations/${conv}/messages`, {},
            { type: "TEXT", content: JSON.stringify({ content: a.msg }) });
          if (s.code === 0) state = "已发送";
          else { state = "失败"; reason = `发送 ${s.code} ${s.message}`.slice(0, 200); }
        }
      }
    }
    upd.push(env.DB.prepare("update ask set state = ?2, reason = ?3, conv_id = ?4, done_at = ?5 where order_id = ?1").bind(a.order_id, state, reason, conv, now()));
    if (state === "失败") errs.push(`${a.site} ${a.order_id} ${reason}`);
  }
  if (upd.length) await env.DB.batch(upd);

  // ③ 写飞书：本轮新落定的单（不含仍在排队的）
  const { results: fresh } = await env.DB.prepare("select * from ask where logged = 0 and state <> 'queue' order by first_at limit 200").all();
  if (fresh?.length) {
    for (const a of fresh) {
      logRows.push([sgt(a.done_at || a.first_at), a.site, `'${a.order_id}`, sgt(a.create_time), a.skus, a.groups, a.state, a.reason ?? "", a.conv_id ? `'${a.conv_id}` : "", a.msg ?? ""]);
    }
    try {
      await fs(env, cfg, "POST", `/sheets/v2/spreadsheets/${env.FEISHU_SS}/values_append?insertDataOption=INSERT_ROWS`,
        { valueRange: { range: `${env.LOG_SHEET}!A1:J${logRows.length}`, values: logRows } });
      await env.DB.batch(fresh.map((a) => env.DB.prepare("update ask set logged = 1 where order_id = ?1").bind(a.order_id)));
    } catch (e) {
      errs.push(String(e));
    }
  }

  const tokenBad = errs.some((e) => /105001|105002|36004004|access.?token/i.test(e));
  if (tokenBad && !(cfg.pull_fail && cfg.pull_fail.at > now() - 3600)) {
    try { await pullTokens(env); } catch (e) { await cfgSet(env, "pull_fail", String(e)).run(); }
  }
  if (!errs.length) {
    await cfgSet(env, "last_ok", t0).run();
    if (cfg.tick_transient) await env.DB.prepare("delete from cfg where k='tick_transient'").run();
  } else if (errs.every((e) => TRANSIENT_TXT.test(e))) {
    // 全是 TikTok 瞬时错误：last_ok 不前移，下一分钟会回看这段；连续 3 轮（重试后仍失败）才提醒
    const n = Number(cfg.tick_transient?.v ?? 0) + 1;
    await cfgSet(env, "tick_transient", String(n)).run();
    if (n >= 3) await bot(env, cfg, "tick", `刻字询问：TikTok 接口连续 ${n} 分钟出错`, errs.slice(0, 8));
  } else await bot(env, cfg, "tick", "刻字询问：本轮有错误", errs.slice(0, 8));
  await env.DB.prepare("insert or replace into runlog (at, seen, queued, done, logged, err) values (?1,?2,?3,?4,?5,?6)")
    .bind(t0, seen, ins.length, upd.length, logRows.length, errs.join(" | ").slice(0, 1000)).run();
  return { mode: tpl.mode, seen, candidates: ins.length, checked: upd.length, logged: logRows.length, errs };
}

// ───────────── 未发货自动取消临期预警（1217.673）─────────────
// 新加坡 LATE_AM（默认 08:05）早晨预警：各店 AWAITING_SHIPMENT 单里距自动取消 < B1 小时（默认 30）；
// 新加坡 LATE_PM（默认 12:05）最后预警：复查早晨那批，仍 AWAITING_SHIPMENT 且 < B2 小时（默认 26）。
// 写飞书 FEISHU_SS 里的 sheet「未发货临期预警」（没有就自动新建），每轮覆盖：第 1–2 行设置与本次结果，第 4 行表头，第 5 行起明细（最急在前）。
// 不碰 Lovable 数据库：用 D1 里 07:45 取的令牌。跑预警的那一分钟不跑刻字询问（下一分钟回看 10 分钟补上）。
const LATE_TITLE = "未发货临期预警";
const LATE_HEAD = ["站点", "订单号", "剩余小时", "自动取消时间", "最晚发货时间", "下单时间", "SKU"];

async function lateSheet(env, cfg) {
  const d = await fs(env, cfg, "GET", `/sheets/v3/spreadsheets/${env.FEISHU_SS}/sheets/query`);
  const hit = (d?.sheets ?? []).find((x) => x.title === LATE_TITLE);
  if (hit) return hit.sheet_id;
  const a = await fs(env, cfg, "POST", `/sheets/v2/spreadsheets/${env.FEISHU_SS}/sheets_batch_update`,
    { requests: [{ addSheet: { properties: { title: LATE_TITLE } } }] });
  const sid = a?.replies?.[0]?.addSheet?.properties?.sheetId;
  if (!sid) throw new Error("新建 sheet 未返回 sheetId");
  await fs(env, cfg, "PUT", `/sheets/v2/spreadsheets/${env.FEISHU_SS}/values`,
    { valueRange: { range: `${sid}!A1:B2`, values: [["早晨预警（小时）", 30], ["中午最后预警（小时）", 26]] } });
  return sid;
}

/** 按店查 AWAITING_SHIPMENT（下单时间从早到晚，每页 100，最多 maxPages 页）。
 *  自动取消时间大致 = 下单时间 + 固定天数，所以某一页所有单都还剩 ≥ hours + 24 小时，后面更晚下的单就不用再翻（省请求和 CPU）。 */
async function awaitingOrders(shop, maxPages, errs, t0, hours) {
  const out = [];
  let page_token = "";
  for (let p = 0; p < maxPages; p++) {
    const r = await tts(shop, "POST", "/order/202309/orders/search",
      { page_size: "100", sort_field: "create_time", sort_order: "ASC", ...(page_token ? { page_token } : {}) }, { order_status: "AWAITING_SHIPMENT" });
    if (r.code !== 0) { errs.push(`${shop.site} orders/search ${r.code} ${r.message}`); break; }
    const os = r.data?.orders ?? [];
    out.push(...os);
    page_token = r.data?.next_page_token ?? "";
    const lefts = os.map((o) => deadlineOf(o)).filter(Boolean).map((d) => (d.at - t0) / 3600);
    if (page_token && lefts.length && Math.min(...lefts) >= hours + 24) { page_token = null; break; }
    if (!page_token) { page_token = null; break; }
  }
  if (page_token) errs.push(`${shop.site} 待发货超过 ${maxPages * 100} 单，只看了最早下的 ${maxPages * 100} 单`);
  return out;
}

/** 一轮预警分几分钟跑完（1217.674）：第 1 分钟读设置、建当轮待办（店铺列表），之后每分钟处理 1 家店（不超免费版每次 50 个外部请求、CPU 也少），
 *  最后一家处理完再整体排序写飞书。进行中的轮次存在 cfg.late.cur；30 分钟没推进视为中断，重开（计 1 次尝试）。 */
async function late(env, round) {
  const cfg = await cfgAll(env);
  const t0 = now(), day = sgtDay(t0);
  let st = {};
  try { st = JSON.parse(cfg.late?.v ?? "{}"); } catch { /* 旧值作废 */ }
  if (st.day !== day) st = { day, rows: st.rows ?? 0 };
  const tryK = round === "am" ? "amTry" : "pmTry";
  const save = () => cfgSet(env, "late", JSON.stringify(st)).run();
  let cur = st.cur && st.cur.round === round && st.cur.at > t0 - 1800 ? st.cur : null;
  try {
    const shops = cfg.shops ? JSON.parse(cfg.shops.v) : [];
    if (!cur) {
      st[tryK] = (st[tryK] ?? 0) + 1;
      delete st.cur;
      await save(); // 先记次数：出错时每轮最多试 3 次
      if (!shops.length) throw new Error("D1 无店铺令牌");
      const sid = await lateSheet(env, cfg);
      const set = await fs(env, cfg, "GET", `/sheets/v2/spreadsheets/${env.FEISHU_SS}/values/${encodeURIComponent(`${sid}!B1:B2`)}?valueRenderOption=ToString`);
      const xAm = parseHours(set?.valueRange?.values?.[0]?.[0], 30), xPm = parseHours(set?.valueRange?.values?.[1]?.[0], 26);
      const batch = round === "pm" && Array.isArray(st.batch) ? st.batch : null;
      cur = { round, at: t0, start: t0, sid, xAm, xPm, hours: round === "am" ? xAm : xPm, batch: !!batch,
        todo: batch ? [...new Set(batch.map((x) => x.shop_id))] : shops.map((x) => String(x.shop_id)),
        done: [], rows: [], noDeadline: 0, errs: [] };
      st.cur = cur;
    }
    const take = (orders, shop) => { const r = lateRows(orders, t0, cur.hours, shop.site, shop.shop_id); cur.rows.push(...r.rows); cur.noDeadline += r.noDeadline; };
    const shopId = cur.todo.shift();
    if (shopId) {
      const shop = shops.find((x) => String(x.shop_id) === shopId);
      if (cur.batch) {
        // 中午复查早晨那批：这家店的单每 50 个查一次详情
        const ids = st.batch.filter((x) => x.shop_id === shopId).map((x) => x.order_id);
        if (!shop) cur.errs.push(`店铺 ${shopId} 无令牌，${ids.length} 单未复查`);
        else for (let i = 0; i < ids.length; i += 50) {
          const r = await tts(shop, "GET", "/order/202309/orders", { ids: ids.slice(i, i + 50).join(",") });
          if (r.code !== 0) { cur.errs.push(`${shop.site} orders ${r.code} ${r.message}`); continue; }
          take(r.data?.orders ?? [], shop);
        }
      } else if (!shop) cur.errs.push(`店铺 ${shopId} 无令牌`);
      else take(await awaitingOrders(shop, 10, cur.errs, t0, cur.hours), shop);
      cur.done.push(shop?.site ?? shopId);
      cur.at = t0;
    }
    if (cur.todo.length) { await save(); return { round, step: cur.done.at(-1), pending: cur.todo.length }; }

    const { sid, xAm, xPm, rows, noDeadline, errs } = cur;
    rows.sort((a, b) => a.at - b.at);
    if (round === "am") st.batch = rows.map((r) => ({ order_id: r.order_id, shop_id: r.shop_id }));
    const name = round === "am" ? `早晨预警 < ${xAm} 小时` : `最后预警 < ${xPm} 小时`;
    const scope = cur.batch ? `早晨 ${st.batch.length} 单中仍未发货 ` : "";
    const status = `${sgt(cur.start)} ${name}（${cur.done.join("/")}）：${scope}${rows.length} 单` + (noDeadline ? `；${noDeadline} 单无自动取消时间未列` : "") + (errs.length ? `；有错误：${errs.join(" | ").slice(0, 300)}` : "");
    const body = [LATE_HEAD, ...rows.map((r) => [r.site, `'${r.order_id}`, r.left, sgt(r.at), sgt(r.rts), sgt(r.create_time), r.skus])];
    const n = Math.max(body.length, (st.rows ?? 0) + 1); // 覆盖：比上次短就把多出来的行清空
    while (body.length < n) body.push(LATE_HEAD.map(() => ""));
    await fs(env, cfg, "POST", `/sheets/v2/spreadsheets/${env.FEISHU_SS}/values_batch_update`, {
      valueRanges: [
        { range: `${sid}!D1:D1`, values: [[status]] },
        { range: `${sid}!A4:G${3 + n}`, values: body },
      ],
    });
    st.rows = rows.length;
    st[round] = "done";
    delete st.cur;
    await save();
    if (errs.length) await bot(env, cfg, "late", "未发货临期预警：有错误", errs.slice(0, 8));
    return { round, hours: cur.hours, shops: cur.done, rows: rows.length, noDeadline, errs };
  } catch (e) {
    // 中途出错：已推进的店保留，下一分钟接着跑；同一轮连错 3 次就放弃这一轮（下分钟重开，计尝试次数）
    if (st.cur) { st.cur.fail = (st.cur.fail ?? 0) + 1; if (st.cur.fail >= 3) delete st.cur; }
    await save().catch(() => {});
    if (!st.cur) await bot(env, cfg, "late", "未发货临期预警：失败", [`${round} 第 ${st[tryK]} 次：${String(e)}`]);
    return { round, error: String(e) };
  }
}

export default {
  async scheduled(event, env, ctx) {
    // 账户免费额度只剩 1 个 cron（共 5 个），拉令牌并进每分钟触发：UTC 23:45 = 新加坡 07:45 那一分钟先拉令牌再跑
    const t = new Date(event.scheduledTime);
    const pull = t.getUTCHours() === 23 && t.getUTCMinutes() === 45;
    ctx.waitUntil((async () => {
      if (pull) await pullTokens(env).catch(async (e) => bot(env, await cfgAll(env), "pull", "刻字询问：每日取令牌失败", [String(e)]));
      // 临期预警到点（且当天该轮未完成）就这一分钟只跑预警，不跑刻字询问（各自外部请求都不超免费版 50 个上限）
      if (!pull) {
        const st = await env.DB.prepare("select v from cfg where k = 'late'").first().catch(() => null);
        let o = null;
        try { o = JSON.parse(st?.v ?? "null"); } catch { /* 忽略 */ }
        const round = lateRound(Math.floor(event.scheduledTime / 1000), hhmm(env.LATE_AM, 485), hhmm(env.LATE_PM, 725), o);
        if (round) { await late(env, round); return; }
      }
      await tick(env);
    })());
  },
  // 手动：GET /?key=TEST_KEY&run=tokens|tick|status|late[&round=pm]（没设 TEST_KEY 就禁用；run=late 会覆盖飞书预警 sheet、改当天批次）
  async fetch(req, env) {
    const u = new URL(req.url);
    if (!env.TEST_KEY || u.searchParams.get("key") !== env.TEST_KEY) return new Response("ok");
    const run = u.searchParams.get("run");
    let out;
    if (run === "tokens") out = (await pullTokens(env)).map((s) => ({ site: s.site, shop_id: s.shop_id, access_expires_at: s.access_expires_at }));
    else if (run === "tick") out = await tick(env);
    else if (run === "late") out = await late(env, u.searchParams.get("round") === "pm" ? "pm" : "am");
    else {
      const { results: byState } = await env.DB.prepare("select state, count(*) n from ask group by state").all();
      const { results: runs } = await env.DB.prepare("select * from runlog order by at desc limit 10").all();
      out = { byState, runs };
    }
    return new Response(JSON.stringify(out, null, 1), { headers: { "content-type": "application/json; charset=utf-8" } });
  },
};
export { textOf, fsToken, fs, tick, late };
