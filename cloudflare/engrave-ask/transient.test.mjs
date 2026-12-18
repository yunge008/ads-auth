// TikTok 瞬时错误（HTTP 503 / 36009003）重试 + 连续 3 轮才提醒：node transient.test.mjs
import assert from "node:assert/strict";
import { tick } from "./worker.js";

let clock = 2_000_000;
Date.now = () => clock * 1000;
const cfg = new Map(), ask = new Map(), runlog = [];
const rowOf = (a) => ({ order_id: a[0], shop_id: a[1], site: a[2], create_time: a[3], buyer_uid: a[4], skus: a[5], groups: a[6], state: a[7], reason: a[8], msg: a[9], first_at: a[10], logged: a[11], conv_id: "", done_at: 0 });
const DB = {
  prepare(sql) {
    const st = { args: [], bind(...a) { st.args = a; return st; },
      async run() {
        const a = st.args;
        if (/^insert into cfg/.test(sql)) cfg.set(a[0], { v: a[1], at: a[2] });
        else if (/^insert into ask/.test(sql)) { if (!ask.has(a[0])) ask.set(a[0], rowOf(a)); }
        else if (/^update ask set state/.test(sql)) Object.assign(ask.get(a[0]), { state: a[1], reason: a[2], conv_id: a[3], done_at: a[4] });
        else if (/^update ask set logged = 1/.test(sql)) ask.get(a[0]).logged = 1;
        else if (/^insert or replace into runlog/.test(sql)) runlog.push(a);
        else if (/^delete from cfg where k ?= ?'(\w+)'/.test(sql)) cfg.delete(sql.match(/'(\w+)'/)[1]);
        else throw new Error("未模拟 SQL " + sql);
      },
      async all() {
        if (/^select k, v, at from cfg/.test(sql)) return { results: [...cfg].map(([k, r]) => ({ k, ...r })) };
        if (/where state = 'queue'/.test(sql)) return { results: [...ask.values()].filter((r) => r.state === "queue").slice(0, st.args[0]) };
        if (/where logged = 0 and state <> 'queue'/.test(sql)) return { results: [...ask.values()].filter((r) => !r.logged && r.state !== "queue") };
        throw new Error("未模拟 SQL " + sql);
      } };
    return st;
  },
  async batch(sts) { for (const s of sts) await s.run(); },
};
const env = { DB, FEISHU_APP_ID: "a", FEISHU_APP_SECRET: "s", FEISHU_SS: "ss", LOG_SHEET: "log", TPL_SHEET: "tpl", MAX_CONV: "6", MAX_AGE_H: "24", ALLOW_SEND: "0", FEISHU_BOT_WEBHOOK: "https://bot.example/hook" };
cfg.set("fs_token", { v: JSON.stringify({ t: "T", exp: clock + 7200 }), at: clock });
cfg.set("tpl", { v: JSON.stringify({ mode: "只登记", list: [["PH", "807", "正反面", "Hi! 正反面", ""]] }), at: clock });
cfg.set("shops", { v: JSON.stringify([{ site: "PH", shop_id: "1", app_key: "k", app_secret: "s", access_token: "t" }]), at: clock });

cfg.set("last_ok", { v: String(clock - 60), at: clock - 60 });
const calls = [], appended = [];
// 每种状态 250 单（3 页）：旧写法不分状态、最多 3 页×50，会漏
const mk = (st, i) => ({ id: `${st[0]}${i}`, user_id: `u${i}`, status: st, create_time: clock - 100, buyer_message: "x", line_items: [{ seller_sku: "AR807-1-2K+Bc8" }] });
globalThis.setTimeout = (f) => { f(); return 0; };
let mode = "once"; // once = 第一次 503、重试成功；always = 一直 503；internal = 36009003
let n503 = 0; const bots = [];
globalThis.fetch = async (url, init) => {
  const j = (o, status = 200) => ({ status, json: async () => o });
  if (url.startsWith("https://bot.example")) { bots.push(JSON.parse(init.body).content.post.zh_cn.title); return j({}); }
  if (url.includes("/values_append")) return j({ code: 0, data: {} });
  if (url.includes("/order/202309/orders/search")) {
    calls.push(1);
    if (mode === "once" && n503++ === 0) return { status: 503, json: async () => { throw new Error("html"); } };
    if (mode === "always") return { status: 503, json: async () => { throw new Error("html"); } };
    if (mode === "internal") return j({ code: 36009003, message: "Internal error. Retry later." });
    return j({ code: 0, data: { orders: [], next_page_token: "" } });
  }
  throw new Error("未模拟 " + url);
};

// ① 一次 503 → 重试成功，本轮无错误、last_ok 前移、不提醒
let r = await tick(env);
assert.deepEqual(r.errs, []); assert.equal(calls.length, 3); // 503 + 重试 + 另一状态
assert.equal(Number(cfg.get("last_ok").v), clock); assert.equal(bots.length, 0);

// ② 一直 503：每次请求 3 次（含 2 次重试），连续第 1、2 轮不提醒、last_ok 不动，第 3 轮提醒
mode = "always"; const ok0 = clock;
for (let i = 1; i <= 3; i++) {
  clock += 60; calls.length = 0;
  r = await tick(env);
  assert.equal(calls.length, 6); assert.ok(r.errs.length > 0);
  assert.equal(Number(cfg.get("last_ok").v), ok0);
  assert.equal(bots.length, i < 3 ? 0 : 1, `第 ${i} 轮`);
}
assert.match(bots[0], /连续 3 分钟/);

// ③ 恢复后计数清零；36009003 同样算瞬时
mode = "ok"; clock += 60; r = await tick(env); assert.deepEqual(r.errs, []); assert.ok(!cfg.has("tick_transient"));
mode = "internal"; clock += 60; calls.length = 0; r = await tick(env);
assert.equal(calls.length, 6); assert.equal(Number(cfg.get("tick_transient").v), 1); assert.equal(bots.length, 1);
console.log("transient.test ok");
