// 跑法：node --experimental-strip-types src/lib/sample-digest.test.ts
import assert from "node:assert/strict";
import { countBySite, DEFAULT_HEADER, digestText, planColumns, sheetRows, SHEET_URL, type DigestItem } from "./sample-digest.ts";

const now = Date.UTC(2026, 11, 18, 10, 47) / 1000; // 新加坡 12-18 18:47
const h = (x: number) => now + x * 3600;
const items: DigestItem[] = [
  { site: "PH", shop: "ARTPHRO.PH", username: "creator_a", nickname: "A", deadlineTs: h(29), gmvUsd: 14420.4, fulfill: 95.41, sku: "AR1087+AR3124-B+B4" },
  { site: "PH", shop: "ARTPHRO.PH", username: "creator_a", nickname: "A", deadlineTs: h(29), gmvUsd: 14420.4, fulfill: 95.41, sku: "AR1123-A+B4" },
  { site: "MX-AR", shop: "ARTPHRO.MX", username: "creator_b", nickname: "", deadlineTs: h(6), gmvUsd: 242, fulfill: 80, sku: "AR402+406" },
  { site: "JP", shop: "ARTPHRO.JP", username: "creator_c", nickname: "C", deadlineTs: h(47), gmvUsd: null, fulfill: null, sku: "AR339-B21" },
  { site: "PH", shop: "ARTPHRO.PH", username: "creator_d", nickname: "D", deadlineTs: h(1), gmvUsd: 2311, fulfill: 97.28, sku: "AR356" },
];

// 各站点数量按站点名排
assert.deepEqual(countBySite(items), [["JP", 1], ["MX-AR", 1], ["PH", 3]]);

// 空表 → 默认表头，需要写表头
const empty = planColumns([]);
assert.equal(empty.writeHeader, true);
assert.deepEqual(empty.header, DEFAULT_HEADER);
assert.deepEqual(planColumns(["", "", null]).writeHeader, true);

// 明细：最急在上，一行一个 SKU
const rows = sheetRows(items, empty.cols, now);
assert.equal(rows.length, 5);
assert.deepEqual(rows.map((r) => r[2]), ["@creator_d", "@creator_b", "@creator_a", "@creator_a", "@creator_c"]);
assert.deepEqual(rows[0], ["PH", "ARTPHRO.PH", "@creator_d", "D", "2026-12-18 19:47", 1, 2311, 97.28, "AR356", "2026-12-18 18:47"]);
assert.equal(rows[4][6], ""); // 无 GMV 留空
assert.equal(rows[4][7], "无"); // 无履约率

// 已有表头：按列名对齐，全角括号/空格不影响；不认识的列留空
const own = planColumns(["截止时间", "站点", "达人账号", "备注", "SKU", "剩余（小时）"]);
assert.equal(own.writeHeader, false);
assert.deepEqual(own.cols, ["deadline", "site", "username", null, "sku", "left"]);
assert.deepEqual(sheetRows(items.slice(4), own.cols, now)[0], ["2026-12-18 19:47", "PH", "@creator_d", "", "AR356", 1]);

// 对不上的表头不写（不覆盖别人的表）
assert.throws(() => planColumns(["订单号", "金额", "日期"]), /表头对不上/);

// 群通知：只有总数 + 各站点数量 + 链接
const text = digestText({ items, withinHours: 48, now, errors: [], sheetError: null, pageUrl: "https://x/outreach" });
assert.equal(
  text,
  [
    "📦 申样快过期·推荐批准：5 个 SKU（48 小时内到期，按默认规则）",
    "JP 1｜MX-AR 1｜PH 3",
    `明细（最急在上）：${SHEET_URL}`,
    "",
    "审核：https://x/outreach（达人建联 → 申样审核）",
  ].join("\n"),
);

// 写表失败 → 群里兜底发逐达人明细（同一达人多个 SKU 合一行）
const fb = digestText({ items, withinHours: 48, now, errors: [], sheetError: "飞书 token：99991663 invalid", pageUrl: "https://x/outreach" });
assert.match(fb, /⚠️ 明细写飞书表失败：飞书 token/);
assert.match(fb, /【PH · ARTPHRO.PH】3 个/);
assert.match(fb, /@creator_a（A）｜截止 12-19 23:47（剩 29 小时）｜GMV \$14,420｜履约 95.41%｜AR1087\+AR3124-B\+B4、AR1123-A\+B4/);
assert.ok(!fb.includes(SHEET_URL));

// 没有到期的
assert.equal(
  digestText({ items: [], withinHours: 48, now, errors: ["MY：HTTP 500"], sheetError: null, pageUrl: "https://x/outreach" }),
  ["📦 申样快过期·推荐批准：今天没有 48 小时内到期的", "", "⚠️ 读取失败 1 处：", "· MY：HTTP 500", "", "审核：https://x/outreach（达人建联 → 申样审核）"].join("\n"),
);

console.log("sample-digest: all pass");
