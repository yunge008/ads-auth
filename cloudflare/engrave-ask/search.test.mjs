// 查单按状态分开、翻到底（1217.674）：模拟 D1、TikTok、飞书，node search.test.mjs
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

cfg.set("last_ok", { v: String(clock - 60), at: clock - 60 });
const calls = [], appended = [];
// 每种状态 250 单（3 页）：旧写法不分状态、最多 3 页×50，会漏
const mk = (st, i) => ({ id: `${st[0]}${i}`, user_id: `u${i}`, status: st, create_time: clock - 100, buyer_message: "x", line_items: [{ seller_sku: "AR807-1-2K+Bc8" }] });
const all = { ON_HOLD: Array.from({ length: 250 }, (_, i) => mk("ON_HOLD", i)), AWAITING_SHIPMENT: Array.from({ length: 250 }, (_, i) => mk("AWAITING_SHIPMENT", i)) };
globalThis.fetch = async (url, init) => {
  const j = (o) => ({ status: 200, json: async () => o });
  if (url.startsWith("https://bot.example")) return j({});
  if (url.includes("/values_append")) { appended.push(...JSON.parse(init.body).valueRange.values); return j({ code: 0, data: {} }); }
  if (url.includes("/order/202309/orders/search")) {
    const u = new URL(url), b = JSON.parse(init.body);
    calls.push({ ...b, page_size: u.searchParams.get("page_size"), page_token: u.searchParams.get("page_token") });
    const p = Number(u.searchParams.get("page_token") || 0), list = all[b.order_status];
    const size = Number(u.searchParams.get("page_size"));
    const next = (p + 1) * size < list.length ? String(p + 1) : "";
    return j({ code: 0, data: { orders: list.slice(p * size, (p + 1) * size), next_page_token: next } });
  }
  throw new Error("未模拟 " + url);
};

const r = await tick(env);
assert.deepEqual(r.errs, []);
assert.equal(calls.length, 6); // 2 种状态 × 3 页
assert.deepEqual([...new Set(calls.map((c) => c.order_status))].sort(), ["AWAITING_SHIPMENT", "ON_HOLD"]);
assert.ok(calls.every((c) => c.page_size === "100" && c.update_time_ge === clock - 600));
assert.equal(ask.size, 500); // 500 单全部判过（旧写法只有 150）
assert.equal(runlog.at(-1)[1], 500);

// 页数上限：超出就记错误（不静默）
clock += 60; calls.length = 0; ask.clear();
const r2 = await tick({ ...env, LIST_PAGES: "2" });
assert.equal(calls.length, 4); assert.equal(ask.size, 400);
assert.equal(r2.errs.length, 2); assert.match(r2.errs[0], /超过 200 单/);
console.log("search.test ok");
