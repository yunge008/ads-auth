// 跑法：node --experimental-strip-types src/lib/key-creator-card.test.ts
import assert from "node:assert/strict";
import { remindLine, type RemindItem } from "./key-creator-card.ts";

const now = Date.parse("2026-12-23T01:00:00Z");
const x: RemindItem = { shop_id: "S", site: "PH", h: "b", owner_bd: "", samples: 2, orders: 12, gmv: 1099, out_at: "2026-12-03T01:00:00Z", in_at: null, in_text: "hi\n[点我](http://x.cn/1) **now**", plan_end: null };
assert.equal(remindLine(x, now), "未归属 · PH @b · 发样 2 · 出单 12 · $1,099 · 我方 20 天前 · 达人 无记录「hi 点我 链接 now」");
console.log("key-creator-card ok");
