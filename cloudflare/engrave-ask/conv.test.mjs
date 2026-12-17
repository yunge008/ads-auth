// 建会话被平台拒绝（45109003）的整轮行为（1217.672）：模拟 D1、TikTok、飞书，node conv.test.mjs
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

let convCode = 45109003; const appended = [], botPosts = [];
const order = (id, uid) => ({ id, user_id: uid, status: "AWAITING_SHIPMENT", create_time: clock - 100, line_items: [{ seller_sku: "AR807-1-2K+Bc8" }] });
let orders = [order("A1", "u1")];
globalThis.fetch = async (url, init) => {
  const j = (o) => ({ status: 200, json: async () => o });
  if (url.startsWith("https://bot.example")) { botPosts.push(JSON.parse(init.body)); return j({}); }
  if (url.includes("/values_append")) { appended.push(...JSON.parse(init.body).valueRange.values); return j({ code: 0, data: {} }); }
  if (url.includes("/order/202309/orders/search")) return j({ code: 0, data: { orders } });
  if (url.includes("/customer_service/202309/conversations?")) return convCode === 0 ? j({ code: 0, data: { conversation_id: "C1" } }) : j({ code: convCode, message: "Unable to create a conversation as you did not meet the criteria for initiating conversations." });
  if (url.includes("/messages")) return j({ code: 0, data: { messages: [] } });
  throw new Error("未模拟 " + url);
};

// ① 45109003：记「跳过·不可发起」，写飞书记录表，本轮无错误、不发提醒、last_ok 前进
const r1 = await tick(env);
assert.deepEqual(r1.errs, []);
assert.equal(ask.get("A1").state, "跳过·不可发起");
assert.equal(ask.get("A1").logged, 1);
assert.equal(appended.length, 1); assert.equal(appended[0][6], "跳过·不可发起");
assert.equal(botPosts.length, 0);
assert.equal(runlog.at(-1)[5], "");
assert.equal(cfg.get("last_ok").v, String(clock));

// ② 下一轮：同一单不再排队、不再建会话
clock += 60; const before = appended.length;
const r2 = await tick(env);
assert.equal(r2.checked, 0); assert.equal(appended.length, before);

// ③ 其他错误码照旧算失败并提醒
clock += 60; convCode = 36004004; orders = [order("A2", "u2")];
const r3 = await tick(env);
assert.equal(ask.get("A2").state, "失败"); assert.equal(r3.errs.length, 1); assert.equal(botPosts.length, 1);
console.log("conv.test 3 组通过");
