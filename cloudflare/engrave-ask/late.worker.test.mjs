// 未发货临期预警·整轮模拟（D1 + TikTok + 飞书都是假的）：node cloudflare/engrave-ask/late.worker.test.mjs
import assert from "node:assert/strict";
import { late } from "./worker.js";

const rows = new Map();
const DB = {
  prepare(sql) {
    const st = { args: [], bind(...a) { st.args = a; return st; },
      async run() {
        if (/^insert into cfg/.test(sql)) rows.set(st.args[0], { v: st.args[1], at: st.args[2] });
        else throw new Error("未模拟 SQL " + sql);
      },
      async all() {
        if (/^select k, v, at from cfg/.test(sql)) return { results: [...rows].map(([k, r]) => ({ k, ...r })) };
        throw new Error("未模拟 SQL " + sql);
      } };
    return st;
  },
};
const env = { DB, FEISHU_APP_ID: "a", FEISHU_APP_SECRET: "s", FEISHU_SS: "SS" };
const H = 3600;
let clock = Date.UTC(2026, 11, 18, 0, 5) / 1000; // 新加坡 08:05
Date.now = () => clock * 1000;
rows.set("shops", { v: JSON.stringify([{ shop_id: "s1", site: "PH", app_key: "k", app_secret: "x", access_token: "t" }]), at: 0 });

let sheets = []; const writes = []; let detailIds = null; let searchBody = null; let searchN = 0; let page2 = null;
const t0 = clock;
const orders = [
  { id: "1", status: "AWAITING_SHIPMENT", cancel_order_sla_time: t0 + 29 * H, create_time: t0 - 40 * H, rts_sla_time: t0 + 5 * H, line_items: [{ seller_sku: "AR807-1-2K" }] },
  { id: "2", status: "AWAITING_SHIPMENT", cancel_order_sla_time: t0 + 40 * H, line_items: [] },
  { id: "3", status: "AWAITING_SHIPMENT", cancel_order_sla_time: t0 + 3 * H, line_items: [] },
];
const J = (o) => ({ status: 200, json: async () => o });
globalThis.fetch = async (url, init) => {
  const u = new URL(url);
  if (u.pathname.endsWith("/tenant_access_token/internal")) return J({ code: 0, tenant_access_token: "ft", expire: 7200 });
  if (u.host.includes("tiktok")) {
    if (u.pathname === "/order/202309/orders/search") { searchN++; searchBody = JSON.parse(init.body); return J({ code: 0, data: page2 ? { orders: page2, next_page_token: "p2" } : { orders } }); }
    if (u.pathname === "/order/202309/orders") {
      detailIds = u.searchParams.get("ids").split(",");
      // 中午：1 号已发货，3 号仍未发
      return J({ code: 0, data: { orders: [{ ...orders[0], status: "AWAITING_COLLECTION" }, orders[2]] } });
    }
  }
  if (u.pathname.endsWith("/sheets/query")) return J({ code: 0, data: { sheets } });
  if (u.pathname.endsWith("/sheets_batch_update")) { sheets.push({ sheet_id: "LS", title: "未发货临期预警" }); return J({ code: 0, data: { replies: [{ addSheet: { properties: { sheetId: "LS" } } }] } }); }
  if (init?.method === "PUT" && u.pathname.endsWith("/values")) { writes.push(["init", JSON.parse(init.body)]); return J({ code: 0, data: {} }); }
  if (u.pathname.includes("/values/")) return J({ code: 0, data: { valueRange: { values: [["30"], ["26"]] } } });
  if (u.pathname.endsWith("/values_batch_update")) { writes.push(["batch", JSON.parse(init.body)]); return J({ code: 0, data: {} }); }
  throw new Error("未模拟 " + url);
};

// 早晨：自动建 sheet、写默认 30/26；列出 3、1（< 30 小时，最急在前）
let r = await late(env, "am");
assert.equal(r.rows, 2); assert.deepEqual(r.errs, []);
assert.equal(searchBody.order_status, "AWAITING_SHIPMENT");
assert.deepEqual(writes[0][1].valueRange.values, [["早晨预警（小时）", 30], ["中午最后预警（小时）", 26]]);
let b = writes[1][1].valueRanges;
assert.equal(b[1].range, "LS!A4:G6");
assert.deepEqual(b[1].values.slice(1).map((x) => x[1]), ["'3", "'1"]);
assert.match(b[0].values[0][0], /早晨预警 < 30 小时（PH）：2 单/);
let st = JSON.parse(rows.get("late").v);
assert.equal(st.am, "done"); assert.deepEqual(st.batch.map((x) => x.order_id), ["3", "1"]);

// 中午 4 小时后：只复查早晨那批，1 已发货不列；表格比上次短，多出的一行清空
clock += 4 * H;
r = await late(env, "pm");
assert.deepEqual(detailIds, ["3", "1"]);
assert.equal(r.rows, 1);
b = writes[2][1].valueRanges;
assert.equal(b[1].range, "LS!A4:G6");
assert.deepEqual(b[1].values.map((x) => x[1]), ["订单号", "'3", ""]);
assert.match(b[0].values[0][0], /最后预警 < 26 小时（PH）：早晨 2 单中仍未发货 1 单/);
assert.equal(JSON.parse(rows.get("late").v).pm, "done");
// 某页所有单都还剩 ≥ 30 + 24 小时 → 不再翻下一页
clock += 20 * H; rows.delete("late"); searchN = 0;
page2 = [{ id: "9", status: "AWAITING_SHIPMENT", cancel_order_sla_time: clock + 60 * H, line_items: [] }];
r = await late(env, "am");
assert.equal(searchN, 1); assert.equal(r.rows, 0); assert.deepEqual(r.errs, []);

// 多店：每分钟只处理 1 家，最后一家处理完才写飞书；3 家店分 3 分钟
clock += 20 * H; rows.delete("late"); page2 = null; searchN = 0; const w0 = writes.length;
rows.set("shops", { v: JSON.stringify(["PH", "TH", "JP"].map((site, i) => ({ shop_id: `s${i}`, site, app_key: "k", app_secret: "x", access_token: "t" }))), at: 0 });
r = await late(env, "am"); assert.deepEqual([r.step, r.pending], ["PH", 2]); assert.equal(writes.length, w0);
clock += 60; r = await late(env, "am"); assert.deepEqual([r.step, r.pending], ["TH", 1]);
clock += 60; r = await late(env, "am");
assert.deepEqual(r.shops, ["PH", "TH", "JP"]); assert.equal(searchN, 3); assert.equal(writes.length, w0 + 1);
st = JSON.parse(rows.get("late").v); assert.equal(st.am, "done"); assert.equal(st.cur, undefined); assert.equal(st.amTry, 1);
assert.match(writes.at(-1)[1].valueRanges[0].values[0][0], /（PH\/TH\/JP）/);
console.log("late.worker.test ok");
