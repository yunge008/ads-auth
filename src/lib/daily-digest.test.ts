// 跑法：node --experimental-strip-types src/lib/daily-digest.test.ts
import assert from "node:assert/strict";
import { digestCard, digestItems, digestText, digestTitle, judgeCrawl, judgeTask, MAX_LINES, sqlFailures, TASKS, type Notice, type Run } from "./daily-digest.ts";

const now = Date.parse("2027-01-02T00:00:05Z"); // 新加坡 01-02 08:00
const run = (job: string, at: string, content: string | null = '{"ok":true}', o: Partial<Run> = {}): Run => ({ job, at, status: 200, timed_out: false, error: null, content, ...o });
const note = (job: string, level: Notice["level"], title: string, lines: string[] = [], created_at = "2027-01-01T23:40:00Z"): Notice => ({ job, level, title, lines, links: [], created_at });
const T = (job: string) => TASKS.find((t) => t.jobs.includes(job))!;
const judge = (job: string, runs: Run[], ns: Notice[] = []) => judgeTask(T(job), runs, ns, now);

// 整个任务崩了（2027-01-01 23:00 真实记录）→ ❌，当时群里没有任何消息
const crash = judge("feishu-sync-nightly", [run("feishu-sync-nightly", "2027-01-01T15:00:00Z", "error code: 1102\n", { status: 503 })]);
assert.equal(crash?.level, "fail");
assert.match(crash!.title, /^飞书基础数据同步（23:00）：.*1102/);
// 没有运行记录：必跑的 ❌，没开的不列
assert.equal(judge("tts-token-refresh", [])?.level, "fail");
assert.equal(judge("shopee-daily", []), null);
// 刚发出、还没返回 → 不算失败
assert.equal(judge("sample-digest", [run("sample-digest", "2027-01-01T23:56:00Z", null, { status: null })])?.level, "warn");
// 首跑崩、补跑成功 → 正常
assert.equal(judge("attribution-snapshot-nightly", [
  run("attribution-snapshot-nightly", "2027-01-01T23:00:00Z", "error code: 1102\n", { status: 503 }),
  run("attribution-snapshot-retry", "2027-01-01T23:50:00Z"),
])?.level, "ok");
// 分步任务：中途有一步超时、最后做完 → 正常；没做完 → ❗
assert.equal(judge("gmv-api-daily", [run("gmv-api-daily", "2027-01-01T19:15:00Z", null, { status: null, timed_out: true }), run("gmv-api-daily", "2027-01-01T19:45:00Z", '{"ok":true,"finished":true}')])?.level, "ok");
assert.equal(judge("gmv-api-daily", [run("gmv-api-daily", "2027-01-01T19:45:00Z", '{"ok":true,"finished":false}')])?.level, "warn");
// 08:00 后才跑的报昨天那次
assert.equal(judge("attr-margin-daily-2", [run("attr-margin-daily-2", "2027-01-01T00:59:00Z", '{"ok":true,"done":[],"left":0,"errors":[]}')])?.title, "归因毛利（昨）");
// 上月归因重算只在 2、5 号跑：平时不列；返回 200 但有月份失败 → ❌
assert.equal(judge("attribution-snapshot-nightly-2", []), null);
assert.equal(judge("attribution-snapshot-nightly-2", [run("attribution-snapshot-nightly-2", "2027-01-01T00:20:00Z", '{"ok":false,"results":[{"error":"x"}]}')])?.level, "fail");
// 任务自己已写提醒 → 不再重复列
assert.equal(judge("reviews-nightly", [run("reviews-nightly", "2027-01-01T20:30:00Z", '{"ok":false,"finished":false}')], [note("reviews-nightly", "fail", "x")]), null);

// 评价采集：缺记录 / 部分失败 / 全好
const c = (shop_key: string, d: string, ok = true, msg: string | null = null) => ({ shop_key, d, ok, msg });
const hist = [c("PH", "2027-01-01"), c("TH", "2027-01-01")];
assert.equal(judgeCrawl(hist, "2027-01-02")?.level, "fail");
assert.match(judgeCrawl([...hist, c("PH", "2027-01-02")], "2027-01-02")!.lines!.at(-1)!, /--site TH$/);
assert.equal(judgeCrawl([...hist, c("PH", "2027-01-02"), c("TH", "2027-01-02")], "2027-01-02")?.level, "ok");

// 合成：同标题重试只留一条；没登记的任务报错也会出现；长列表截断；格式符不破坏卡片
const items = digestItems({
  now, extra: sqlFailures([{ jobname: "fin-panel-refresh", last_start: "2027-01-01T23:31:00Z", message: "ERROR: timeout" }]),
  notices: [note("a", "warn", "dup", [], "2027-01-01T22:00:00Z"), note("a", "warn", "dup", ["新"], "2027-01-01T23:00:00Z"), note("b", "warn", "x_*y*", Array.from({ length: 25 }, (_, i) => `l${i}`))],
  runs: [run("new-job", "2027-01-01T20:00:00Z", '{"error":"boom"}', { status: 500 })],
});
assert.equal(items.filter((x) => x.title === "dup").length, 1);
assert.deepEqual(items.find((x) => x.title === "dup")?.lines, ["新"]);
assert.ok(items.some((x) => x.title === "new-job（04:00）：HTTP 500 boom"));
assert.ok(items.some((x) => x.title.startsWith("数据库任务 fin-panel-refresh（07:31）")));
const js = JSON.stringify(digestCard(items, "01-02"));
assert.ok(js.includes(`另 ${25 - MAX_LINES} 条未列出`) && js.includes("x＿＊y＊") && js.includes('"template":"red"'));
assert.match(digestTitle(items, "01-02"), /^每日汇总 01-02　❌ \d+　❗ 2　✅ 0$/);
console.log("daily-digest ok");

{ // 余额表：整张原表在最后，多次生成只留最新；文字兜底也有
  const t = (v: string) => ({ name: "广告余额", elements: [{ tag: "column_set", v }], text: [`A 户｜${v}`] });
  const n = (v: string, at: string) => ({ job: "balance-alert-daily", level: "warn" as const, title: `余额 ${v}`, lines: [], links: [], created_at: at, detail: t(v) });
  const items = digestItems({ notices: [n("旧", "2027-01-01T23:38:00Z"), n("新", "2027-01-01T23:50:00Z")], runs: [], extra: [], now: Date.parse("2027-01-02T00:00:00Z") });
  const els = (digestCard(items, "01-02") as { elements: { tag: string; v?: string }[] }).elements;
  assert.deepEqual(els.filter((e) => e.tag === "column_set").map((e) => e.v), ["新"]);
  assert.equal(els[els.length - 1].v, "新");
  assert.ok(digestText(items, "01-02").endsWith("A 户｜新"));
}
