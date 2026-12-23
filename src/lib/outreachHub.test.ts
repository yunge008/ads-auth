// 跑法：bun src/lib/outreachHub.test.ts
import assert from "node:assert/strict";
import { add, groupBy, whoText, zero, type Combo } from "./outreachHub";

const R: Combo[] = [
  ["S", "TC", "T1", "P1", "a", "乙", 3, 2, 2, 20, 20, 3, 0, 0],
  ["S", "OPEN", "", "P1", "a", "乙", 1, 1, 1, 5, 5, 0, 0.25, 0],
  ["S", "TC", "T1", "P2", "b", "甲", 2, 2, 4, 40, 40, 6, 0, 1],
  ["S2", "TAP", "C9", "P1", "", "", 1, 1, 1, 9, 9, 1.5, 0, 0],
];
const all = (g: ReturnType<typeof groupBy>) => g.reduce((s, x) => ({ n: s.n + x.sum.n, gmv: s.gmv + x.sum.gmv, comm: s.comm + x.sum.comm }), { n: 0, gmv: 0, comm: 0 });

// 按 PID 与按达人合计相等 = 订单行合计
const t = R.reduce(add, zero()), p = all(groupBy(R, [], "pid"));
assert.deepEqual(all(groupBy(R, [], "handle")), p);
assert.deepEqual(p, { n: t.n, gmv: t.gmv, comm: t.comm });
assert.equal(t.n, 7);
assert.equal(t.gmv, 74);
// 同一商品 ID 不同店铺分开
assert.deepEqual(groupBy(R, [["S", "P1", "a", 2]], "pid").map((g) => [g.key, g.samples]), [["S|P1", 2], ["S|P2", 0], ["S2|P1", 0]]);
// 两个名字只在建立人 ≠ 归属人时写
const m = new Map([["T1", "甲"]]);
assert.deepEqual(R.map((r) => whoText(r, m)), ["计划 甲 · 归属 乙", "乙", "甲", "未归属"]);
// 按定向计划：只传 TC 行时合计 = 这些行；寄样不分计划 → 0
const tc = R.filter((r) => r[1] === "TC"), pl = groupBy(tc, [["S", "P1", "a", 2]], "plan");
assert.deepEqual(pl.map((g) => [g.id, g.pids.size, g.others.size, g.sum.n, g.sum.gmv, g.samples]), [["T1", 2, 2, 5, 60, 0]]);
console.log("outreachHub ok");
