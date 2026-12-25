// 跑法：node --experimental-strip-types src/lib/sync-status.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { manualNote, newerSync, parseManual, syncRowStatus } from "./sync-status.ts";

const fmt = (s: string) => s.slice(5, 16);
const nightly = {
  last_synced_at: "2026-12-24T15:07:17Z",
  note: "发样及素材统计：写入 1 行 | 同步达人登记：失败 attribution-sync-creators 546: x | 同步 GMV 目标：0 条 | 同步站点交接：交接 3 条",
};
const now = Date.parse("2026-12-25T14:00:00Z");
const manual = (note: string, at: string) => parseManual({ note, last_synced_at: at });

test("手动成功晚于定时失败 → 显示手动成功", () => {
  const s = syncRowStatus("creators", nightly, manual("ok 完成 · 登记 9 行", "2026-12-25T13:55:00Z"), fmt, now);
  assert.deepEqual(s, { tone: "ok", text: "12-25T13:55 手动 · 完成 · 登记 9 行" });
});
test("定时晚于手动 → 显示定时，失败照样红", () => {
  const s = syncRowStatus("creators", nightly, manual("ok 完成", "2026-12-24T10:00:00Z"), fmt, now);
  assert.equal(s.tone, "bad");
  assert.ok(s.text.includes("失败 attribution-sync-creators 546"));
});
test("手动失败晚于定时成功 → 红", () => {
  assert.equal(syncRowStatus("handovers", nightly, manual("bad 失败 · x", "2026-12-25T13:00:00Z"), fmt, now).tone, "bad");
});
test("无手动记录：与原逻辑一致", () => {
  assert.deepEqual(syncRowStatus("handovers", nightly, null, fmt, now), { tone: "ok", text: "12-24T15:07 · 交接 3 条" });
  assert.equal(syncRowStatus("targets", nightly, null, fmt, now).tone, "warn");
  assert.equal(syncRowStatus("targets", null, null, fmt, now).tone, "idle");
  assert.ok(syncRowStatus("targets", { ...nightly, note: "" }, null, fmt, now).text.includes("未跑此步"));
  const late = syncRowStatus("handovers", nightly, null, fmt, now + 24 * 3600e3);
  assert.equal(late.tone, "warn");
  assert.equal(syncRowStatus("creators", nightly, null, fmt, now + 24 * 3600e3).tone, "bad");
});
test("note 往返、坏数据、取较新", () => {
  const r = manual(manualNote("warn", "a | b\nc"), "2026-12-25T13:55:00.123+00:00");
  assert.deepEqual(r, { tone: "warn", text: "a | b\nc", at: "2026-12-25T13:55:00.123+00:00" });
  assert.equal(manual("乱写", "2026-12-25T13:55:00Z"), null);
  assert.equal(newerSync(r, null), r!);
});
