import assert from "node:assert/strict";
import { skuGroup, normKey, normFace, judgeOrder, buyerSpoke, convFail } from "./logic.js";
assert.deepEqual(skuGroup("AR807-2-2K+Bc8"), { key: "807", face: "正反面" });
assert.deepEqual(skuGroup("AR333-B-K+B4"), { key: "333", face: "正面" });
assert.deepEqual(skuGroup("AR183-B-K+AR333-B-K+B4"), { key: "183+333", face: "正面" });
assert.deepEqual(skuGroup("AR3120-2K+AR3121-2K+Bc8"), { key: "3120+3121", face: "正反面" });
assert.deepEqual(skuGroup("AR3125-19-K"), { key: "3125", face: "正面" });
assert.equal(skuGroup("AR141"), null);
assert.equal(normKey("333+183"), "183+333");
const L = (sku, x = {}) => ({ seller_sku: sku, ...x });
const tpl = new Map([["PH|807|正反面", { one: "Hi! 正反面" }], ["PH|333|正面", { one: "Hi! 333", multi: "Hi! 333 多件" }], ["PH|183+333|正面", { one: "" }], ["PH|3120|*", { one: "Hi 3120" }], ["PH|333+333|正面", { one: "金银" }]]);
assert.deepEqual(skuGroup("AR333-A-K+AR333-B-K"), { key: "333+333", face: "正面" });
assert.equal(normKey("333A+333B"), "333+333");
assert.equal(normFace(""), "*"); assert.equal(normFace("正反面"), "正反面");
// 刻字面空 = 任意面
assert.equal(judgeOrder({ line_items: [L("AR3120-2K+Bc8")] }, "PH", tpl).msg, "Hi 3120");
assert.equal(judgeOrder({ line_items: [L("AR333-A-K+AR333-B-K")] }, "PH", tpl).msg, "金银");
// A 单个 807 正反面，无留言无备注 → 排队
let j = judgeOrder({ line_items: [L("AR807-1-2K+Bc8"), L("AR141")] }, "PH", tpl);
assert.equal(j.state, "queue"); assert.equal(j.msg, "Hi! 正反面");
// B 有留言 → 跳过
assert.equal(judgeOrder({ buyer_message: "Ana", line_items: [L("AR807-1-2K")] }, "PH", tpl).state, "跳过·有留言");
// C 有商家备注 → 跳过
assert.equal(judgeOrder({ seller_note: "x", line_items: [L("AR333-B-K")] }, "PH", tpl).state, "跳过·有备注");
// D 807 正面 未配置 → 不在试点
assert.equal(judgeOrder({ line_items: [L("AR807-1-K")] }, "PH", tpl).state, "跳过·不在试点");
// E 两组都配置 → 合并
j = judgeOrder({ line_items: [L("AR807-1-2K"), L("AR333-B-K"), L("AR333-B-K")] }, "PH", tpl);
assert.equal(j.msg, "Hi! 正反面\n\nHi! 333 多件");
// F 已取消的刻字行 / 赠品不算 → 非刻字单
assert.equal(judgeOrder({ line_items: [L("AR807-1-2K", { display_status: "CANCELLED" }), L("AR141")] }, "PH", tpl), null);
// G 其他站点没配置 → 不在试点
assert.equal(judgeOrder({ line_items: [L("AR807-1-2K")] }, "TH", tpl).state, "跳过·不在试点");
// 对话
const since = 1000;
assert.equal(buyerSpoke([{ create_time: 2000, type: "BUYER_ENTER_FROM_ORDER", sender: { role: "BUYER" } }, { create_time: 2000, type: "TEXT", sender: { role: "SHOP" } }, { create_time: 2000, type: "TEXT", sender: { role: "ROBOT" } }], since), null);
assert.equal(buyerSpoke([{ create_time: 500, type: "TEXT", sender: { role: "BUYER" }, content: '{"content":"old"}' }], since), null);
assert.equal(buyerSpoke([{ create_time: 1500, type: "TEXT", sender: { role: "BUYER" }, content: '{"content":"Name: Ana"}' }], since).text, "Name: Ana");
assert.equal(buyerSpoke([{ create_time: 1500, type: "ORDER_CARD", sender: { role: "BUYER" } }], since).type, "ORDER_CARD");
// 建会话被平台按买家条件拒绝（45109003）→ 跳过·不可发起；其他码仍是失败
assert.deepEqual(convFail(45109003, "Unable to create a conversation as you did not meet the criteria for initiating conversations."), { state: "跳过·不可发起", reason: "平台不允许对该买家发起会话（45109003）" });
assert.equal(convFail(36004004, "access token expired").state, "失败");
assert.equal(convFail(null, "HTTP 500").reason, "建会话 null HTTP 500");
console.log("logic ok");
