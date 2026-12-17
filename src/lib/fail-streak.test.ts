// 跑法：node --experimental-strip-types src/lib/fail-streak.test.ts
import assert from "node:assert/strict";
import { failStreak, streakNote, shouldAlert } from "./fail-streak.ts";

// 连续失败计数：成功清零；旧格式「失败 …」当 1 次；空记录从 0 开始
assert.equal(failStreak(null, false), 1);
assert.equal(failStreak("成功 耗时 17s", false), 1);
assert.equal(failStreak("失败 HTTP 500：check app tenant fail", false), 2);
assert.equal(failStreak("失败（连续 5 次）HTTP 500", false), 6);
assert.equal(failStreak("失败（连续 5 次）HTTP 500", true), 0);
assert.equal(streakNote(3, "HTTP 500"), "失败（连续 3 次）HTTP 500");
assert.equal(streakNote(0, "耗时 17s"), "成功 耗时 17s");

// 模拟一天 14 轮：今天这种单次失败不提醒；连续 6 轮才提醒，第 12 轮再提醒一次
let note: string | null = "成功", alerts: number[] = [];
const day = [true, true, false, true, ...Array(10).fill(false)];
day.forEach((ok, i) => { const n = failStreak(note, ok); note = streakNote(n, "x"); if (shouldAlert(n)) alerts.push(i + 1); });
assert.deepEqual(alerts, [10]); // 第 5 轮起连续失败，第 10 轮满 6 次
note = "失败（连续 11 次）x"; assert.equal(shouldAlert(failStreak(note, false)), true); // 第 12 次
console.log("fail-streak.test 通过");
