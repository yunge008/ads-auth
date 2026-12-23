// 跑法：bun src/lib/key-creator-card.test.ts
import assert from "node:assert/strict";
import { remindCard, type RemindItem } from "./key-creator-card";

const now = Date.parse("2026-12-23T01:00:00Z");
const x = (h: string, owner_bd: string, gmv: number, in_text: string | null = null): RemindItem => ({
  shop_id: "S", site: "PH", h, owner_bd, samples: 2, orders: 12, gmv, out_at: "2026-12-03T01:00:00Z", in_at: null, in_text, plan_end: null,
});
const s = JSON.stringify(remindCard([x("a", "甲", 10), x("b", "甲", 99, "hi\n[点我](http://x.cn/1) **now**"), x("c", "", 5)], 30, "https://p", 5, now));
for (const t of ["重点达人待跟进 · 5 位", "甲 · 2 位", "未归属 · 1 位", "另 2 位明天继续发", "20 天前", "达人消息 无记录"]) assert.ok(s.includes(t), t);
assert.ok(s.indexOf("@b") < s.indexOf("@a"), "同一 BD 内按 GMV 从高到低");
assert.ok(!s.includes("x.cn") && !s.includes("[点我]("), "达人消息里的链接不进群");
console.log("key-creator-card ok");
