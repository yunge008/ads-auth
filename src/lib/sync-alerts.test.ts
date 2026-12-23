// 跑法：node --experimental-strip-types src/lib/sync-alerts.test.ts
import assert from "node:assert/strict";
import { failAlerts, fieldAlert } from "./sync-alerts.ts";

// 12-23 飞书里的 4 条：PH 等店 11-26 起就有，别的店首次出现不再发
const seen = new Set(["orders.新字段.request_cancel_time", "orders.新字段.split_or_combine_tag", "orders.新字段.line_items.buyer_service_fee"]);
for (const e of ["orders.新字段.request_cancel_time（例 587938388157498483=1797827893）", 'orders.新字段.split_or_combine_tag（例 587316233592931850="split"）',
  'orders.新字段.line_items.buyer_service_fee（例 587737294062258001="0"）', "orders.新字段.request_cancel_time（例 587976031876515214=1797990931）"]) assert.equal(fieldAlert(e, "VN 订单", seen), null);
// 全店第一次出现：非金额不发；金额为 0 不发；非 0 发一次，第二家店不发
const s = new Set<string>();
assert.equal(fieldAlert('orders.新字段.gift_note（例 1="abc"）', "PH 订单", s), null);
assert.equal(fieldAlert('orders.新字段.eco_fee（例 1="0"）', "PH 订单", s), null);
assert.match(fieldAlert('orders.新字段.eco_tax（例 1="2.5"）', "PH 订单", s)!, /新金额字段/);
assert.match(fieldAlert("finance.f.new_fee_amount（例 9=-3）", "PH 结算", s)!, /finance\.f\.new_fee_amount/);
assert.equal(fieldAlert("finance.f.new_fee_amount（例 8=-1）", "TH 结算", s), null);
// 可能丢数的：每店都发
assert.match(fieldAlert("orders.缺字段.payment（例 1）", "PH 订单", s)!, /缺少必有字段 payment/);
assert.match(fieldAlert("orders.缺字段.payment（例 2）", "TH 订单", s)!, /缺少必有字段 payment/);
assert.match(fieldAlert("orders.瘦身不一致（例 1：x）", "PH 订单", s)!, /瘦身/);

// 06:40 失败、06:52 成功 → 不发；连续 2 轮失败才发；没跑到的店计数不变
const job = (failed: boolean) => [{ key: "a|orders", label: "PH 订单", failed, reason: "HTTP 500" }];
let r = failAlerts({ "b|finance": 1 }, job(true)); assert.deepEqual(r.alerts, []);
r = failAlerts(r.next, job(false)); assert.deepEqual(r, { next: { "b|finance": 1 }, alerts: [] });
r = failAlerts(failAlerts({}, job(true)).next, job(true)); assert.equal(r.alerts.length, 1);
r = failAlerts(r.next, job(true)); assert.equal(r.alerts.length, 0);
console.log("sync-alerts.test 通过");
