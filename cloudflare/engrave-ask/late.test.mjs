// 未发货临期预警·纯逻辑测试：node cloudflare/engrave-ask/late.test.mjs
import assert from "node:assert/strict";
import { lateRound, deadlineOf, lateRows, parseHours, hhmm, sgtDay, sgtMin, skuText } from "./logic.js";

// 新加坡 2026-12-18 08:05 = UTC 12-18 00:05
const T = (h, m) => Date.UTC(2026, 11, 18, h - 8, m) / 1000;
assert.equal(sgtDay(T(8, 5)), "2026-12-18"); assert.equal(sgtMin(T(8, 5)), 485);
assert.equal(sgtDay(T(7, 59)), "2026-12-18"); // UTC 12-17 23:59
const AM = hhmm("08:05", 0), PM = hhmm("12:05", 0);
assert.equal(AM, 485); assert.equal(hhmm("8点", 485), 485);

// 到点前不跑；08:05 起跑早晨轮；完成后不再跑；12:05 跑中午轮
assert.equal(lateRound(T(8, 4), AM, PM, null), null);
assert.equal(lateRound(T(8, 5), AM, PM, null), "am");
assert.equal(lateRound(T(8, 6), AM, PM, { day: "2026-12-18", am: "done" }), null);
assert.equal(lateRound(T(12, 5), AM, PM, { day: "2026-12-18", am: "done" }), "pm");
assert.equal(lateRound(T(12, 30), AM, PM, { day: "2026-12-18", am: "done", pm: "done" }), null);
// 昨天的状态不算今天
assert.equal(lateRound(T(8, 5), AM, PM, { day: "2026-12-17", am: "done", pm: "done" }), "am");
// 失败最多试 3 次
assert.equal(lateRound(T(8, 7), AM, PM, { day: "2026-12-18", amTry: 2 }), "am");
assert.equal(lateRound(T(8, 8), AM, PM, { day: "2026-12-18", amTry: 3 }), null);
// 早晨轮没跑成，到中午直接跑中午轮
assert.equal(lateRound(T(12, 5), AM, PM, { day: "2026-12-18", amTry: 3 }), "pm");

// 自动取消时间取两个字段中较早的；都没有 → null
assert.deepEqual(deadlineOf({ cancel_order_sla_time: 200, shipping_due_time: 100 }), { at: 100, field: "shipping_due_time" });
assert.deepEqual(deadlineOf({ cancel_order_sla_time: 200 }), { at: 200, field: "cancel_order_sla_time" });
assert.equal(deadlineOf({ cancel_order_sla_time: 0 }), null);

assert.equal(parseHours("30", 1), 30); assert.equal(parseHours(" 26 小时", 1), 26);
assert.equal(parseHours("", 30), 30); assert.equal(parseHours("abc", 30), 30); assert.equal(parseHours("0", 30), 30);

assert.equal(skuText({ line_items: [{ seller_sku: "A" }, { seller_sku: "A" }, { seller_sku: "B" }, { seller_sku: "C", display_status: "CANCELLED" }, { seller_sku: "G", is_gift: true }] }), "A×2, B");

// 选单与排序：< 30 小时列出（含已过时间），≥ 30 不列，非 AWAITING_SHIPMENT 不列，无取消时间计数
const now = T(8, 5), H = 3600;
const orders = [
  { id: "1", status: "AWAITING_SHIPMENT", cancel_order_sla_time: now + 29 * H, line_items: [{ seller_sku: "X" }] },
  { id: "2", status: "AWAITING_SHIPMENT", cancel_order_sla_time: now + 30 * H },
  { id: "3", status: "AWAITING_SHIPMENT", shipping_due_time: now + 2 * H, cancel_order_sla_time: now + 50 * H },
  { id: "4", status: "AWAITING_COLLECTION", cancel_order_sla_time: now + H },
  { id: "5", status: "AWAITING_SHIPMENT" },
  { id: "6", status: "AWAITING_SHIPMENT", cancel_order_sla_time: now - 1.5 * H },
];
const r = lateRows(orders, now, 30, "PH", "s1");
assert.deepEqual(r.rows.map((x) => [x.order_id, x.left]), [["6", -1.5], ["3", 2], ["1", 29]]);
assert.equal(r.rows[1].field, "shipping_due_time");
assert.equal(r.noDeadline, 1);
// 中午 26 小时：同一批 4 小时后
assert.deepEqual(lateRows(orders, now + 4 * H, 26, "PH", "s1").rows.map((x) => x.order_id), ["6", "3", "1"]);
console.log("late.test ok");
