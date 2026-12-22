// 跑法：node --experimental-strip-types src/lib/date-range.test.ts
import assert from "node:assert/strict";
import { DATE_PRESETS, presetRange, sgToday } from "./date-range.ts";

const at = (today: string, max?: string) =>
  Object.fromEntries(DATE_PRESETS.map((p) => [p.k, presetRange(p, max, today)?.join("~") ?? null]));

// 普通日期
{
  assert.deepEqual(at("2026-12-22"), {
    today: "2026-12-22~2026-12-22", yday: "2026-12-21~2026-12-21",
    "7": "2026-12-16~2026-12-22", "15": "2026-12-08~2026-12-22", "30": "2026-11-23~2026-12-22",
    month: "2026-12-01~2026-12-22", lastmonth: "2026-11-01~2026-11-30", year: "2026-01-01~2026-12-22",
  });
}
// 元旦跨年 + 闰年 2 月
{
  const a = at("2027-01-01");
  assert.deepEqual([a.yday, a.month, a.lastmonth, a.year], ["2026-12-31~2026-12-31", "2027-01-01~2027-01-01", "2026-12-01~2026-12-31", "2027-01-01~2027-01-01"]);
  assert.equal(at("2028-03-31").lastmonth, "2028-02-01~2028-02-29");
}
// T+1 页面：今天不可选，近 7 天截到昨天；1 号没有本月
{
  const a = at("2026-12-22", "2026-12-21");
  assert.deepEqual([a.today, a.yday, a["7"], a.month], [null, "2026-12-21~2026-12-21", "2026-12-15~2026-12-21", "2026-12-01~2026-12-21"]);
  const b = at("2027-01-01", "2026-12-31");
  assert.deepEqual([b.month, b.year, b.lastmonth], [null, null, "2026-12-01~2026-12-31"]);
}
// 新加坡 0 点换日
{
  assert.equal(sgToday(Date.parse("2026-12-21T15:59:59Z")), "2026-12-21");
  assert.equal(sgToday(Date.parse("2026-12-21T16:00:00Z")), "2026-12-22");
}
console.log("date-range 测试通过");
