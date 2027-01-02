// 手动批量下载的日期计算（不需要浏览器）：node --test test/exportPlan.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { financePlan, ordersRange, splitRange, defaultKinds, lastMonth, parseRangeFile, financeName, ordersName, affiliateName } from "../lib/exportPlan.js";

const r = (p) => p.ranges.map((x) => `${x.from}~${x.to}`);

test("财务：负责人文件夹现状（10-01~11-18 截断）→ 重下 10-11 月整月 + 12 月至今，删截断文件", () => {
  const files = ["MY 财务 260801-260930.xlsx", "MY 财务 261001-261118.xlsx", "MY 订单 260101-261203.xlsx", "PH2 财务 261001-261231.xlsx"];
  const p = financePlan({ files, site: "MY", today: "2026-12-17" });
  assert.deepEqual(r(p), ["2026-10-01~2026-11-30", "2026-12-01~2026-12-17"]);
  assert.equal(p.coveredUntil, "2026-09-30");
  assert.deepEqual(p.gaps, []);
  assert.deepEqual(p.superseded, ["MY 财务 261001-261118.xlsx"]);
  assert.equal(p.ranges[1].partial, true);
});

test("财务：同月再跑——本月至今的旧截断文件被替换；同名文件不删", () => {
  const files = ["MY 财务 261001-261130.xlsx", "MY 财务 261201-261217.xlsx"];
  const p = financePlan({ files, site: "MY", today: "2026-12-20" });
  assert.deepEqual(r(p), ["2026-12-01~2026-12-20"]);
  assert.deepEqual(p.superseded, ["MY 财务 261201-261217.xlsx"]);
  const q = financePlan({ files, site: "MY", today: "2026-12-17" });
  assert.deepEqual(r(q), ["2026-12-01~2026-12-17"]);
  assert.deepEqual(q.superseded, []);
  // 只有截断文件：从它所在月起
  assert.deepEqual(r(financePlan({ files: ["SG 财务 261001-261118.xlsx"], site: "SG", today: "2026-12-17" })), ["2026-10-01~2026-11-30", "2026-12-01~2026-12-17"]);
});

test("财务：站点名精确匹配，PH 不认 PH2/PHL 的文件", () => {
  assert.equal(parseRangeFile("PH2 财务 260801-260930.xlsx", "PH", "财务"), null);
  assert.equal(parseRangeFile("PHL 财务 260801-260930.xlsx", "PH", "财务"), null);
  assert.deepEqual(parseRangeFile("PH 财务 260801-260930.xlsx", "PH", "财务")?.to, "2026-09-30");
  assert.equal(parseRangeFile("PH 财务 260801-260930 (1).xlsx", "PH", "财务"), null);
});

test("财务：多个月缺口按 ≤3 个月且 ≤90 天分段", () => {
  // 已有到 3 月底；今天 12-17 → 4-6 月(91 天>90 → 4-5 月)、6-8 月(92 天 → 6-7)、8-10(92 → 8-9)、10-11(61)、12 月至今
  const p = financePlan({ files: ["TH 财务 260101-260331.xlsx"], site: "TH", today: "2026-12-17" });
  assert.deepEqual(r(p), ["2026-04-01~2026-05-31", "2026-06-01~2026-07-31", "2026-08-01~2026-09-30", "2026-10-01~2026-11-30", "2026-12-01~2026-12-17"]);
  for (const x of p.ranges) assert.ok((Date.parse(x.to) - Date.parse(x.from)) / 864e5 + 1 <= 90);
  // 1-3 月 90 天（非闰年）可以 3 个月一段
  const q = financePlan({ files: [], site: "TH", today: "2027-04-10", start: "2027-01-01" });
  assert.deepEqual(r(q), ["2027-01-01~2027-03-31", "2027-04-01~2027-04-10"]);
});

test("财务：目录里没有该站点 → 从 start 起；上月已整月覆盖 → 只下本月至今", () => {
  assert.deepEqual(r(financePlan({ files: [], site: "VN", today: "2026-12-17", start: "2026-10-05" })), ["2026-10-01~2026-11-30", "2026-12-01~2026-12-17"]);
  assert.deepEqual(r(financePlan({ files: ["VN 财务 261001-261130.xlsx"], site: "VN", today: "2026-12-17" })), ["2026-12-01~2026-12-17"]);
  // 本月 1 号：本月至今 = 1 天
  assert.deepEqual(r(financePlan({ files: ["VN 财务 261001-261130.xlsx"], site: "VN", today: "2026-12-01" })), ["2026-12-01~2026-12-01"]);
});

test("财务：更早的缺口只报告不补；跨年", () => {
  const p = financePlan({ files: ["JP 财务 260801-260831.xlsx", "JP 财务 261001-261130.xlsx"], site: "JP", today: "2027-01-05" });
  assert.deepEqual(p.gaps, ["2026-09"]);
  assert.deepEqual(r(p), ["2026-12-01~2026-12-31", "2027-01-01~2027-01-05"]);
});

test("订单：本年 1 月 1 日起；PH 设 8 月 1 日；跨年后回到 1 月 1 日；结束日可指定", () => {
  assert.deepEqual(ordersRange({ today: "2026-12-17" }), { from: "2026-01-01", to: "2026-12-17" });
  assert.deepEqual(ordersRange({ today: "2026-12-17", siteFrom: "2026-08-01" }), { from: "2026-08-01", to: "2026-12-17" });
  assert.deepEqual(ordersRange({ today: "2027-02-03", siteFrom: "2026-08-01" }), { from: "2027-01-01", to: "2027-02-03" });
  assert.deepEqual(ordersRange({ today: "2026-12-17", from: "2026-03-01", to: "2026-11-30" }), { from: "2026-03-01", to: "2026-11-30" });
  assert.throws(() => ordersRange({ today: "2026-12-17", to: "2026-12-20" }));
});

test("联盟订单：上一个整月；文件名照现有命名", () => {
  assert.deepEqual(lastMonth("2026-12-17"), { from: "2026-11-01", to: "2026-11-30", month: "2026-11" });
  assert.deepEqual(lastMonth("2027-01-02"), { from: "2026-12-01", to: "2026-12-31", month: "2026-12" });
  assert.equal(lastMonth("2028-03-01").to, "2028-02-29");
  assert.equal(affiliateName("JP", "2026-08", "达人订单"), "26.8月达人订单 JP.xlsx");
  assert.equal(affiliateName("MX-AR", "2026-11", "联盟服务商订单"), "26.11月联盟服务商订单 MX-AR.xlsx");
  assert.equal(ordersName("PH", "2026-08-01", "2026-12-03"), "PH 订单 260801-261203.xlsx");
  assert.equal(financeName("TH", "2026-11-01", "2026-11-30"), "TH 财务 261101-261130.xlsx");
});

test("财务：整月文件已下好、旧截断文件还在（上次漏删）→ 本次也删掉旧截断文件", () => {
  const files = ["MY 财务 260801-260930.xlsx", "MY 财务 261001-261118.xlsx", "MY 财务 261001-261130.xlsx"];
  const p = financePlan({ files, site: "MY", today: "2026-12-17" });
  assert.deepEqual(r(p), ["2026-12-01~2026-12-17"]);
  assert.deepEqual(p.superseded, ["MY 财务 261001-261118.xlsx"]);
});

test("不带 --only：1～15 日 订单+联盟+GMV Max，16 日起 财务", () => {
  assert.deepEqual(defaultKinds("2027-01-02"), ["orders", "affiliate", "gmvmax"]);
  assert.deepEqual(defaultKinds("2027-02-15"), ["orders", "affiliate", "gmvmax"]);
  assert.deepEqual(defaultKinds("2027-02-16"), ["finance"]);
  assert.deepEqual(defaultKinds("2027-01-20"), ["finance"]);
});

test("订单：1 月下上一年整年，2 月起回到本年至今", () => {
  const o = (today, x = {}) => { const v = ordersRange({ today, ...x }); return `${v.from}~${v.to}`; };
  assert.equal(o("2027-01-02"), "2026-01-01~2026-12-31");
  assert.equal(o("2026-12-31"), "2026-01-01~2026-12-31"); // 美国 / 墨西哥当地还是去年最后一天，结果相同
  assert.equal(o("2027-01-02", { siteFrom: "2026-08-01" }), "2026-08-01~2026-12-31");
  assert.equal(o("2028-01-02", { siteFrom: "2026-08-01" }), "2027-01-01~2027-12-31");
  assert.equal(o("2027-02-02", { siteFrom: "2026-08-01" }), "2027-01-01~2027-02-02");
  assert.equal(o("2027-01-20", { siteFrom: "2027-01-05" }), "2027-01-05~2027-01-20"); // 今年才开的店
  assert.equal(o("2027-01-20", { from: "2027-01-01" }), "2027-01-01~2027-01-20"); // 指定日期优先
});

test("订单拆段：首尾相接、不重不漏；一天拆不了", () => {
  const s = (from, to, count) => splitRange({ from, to, count, max: 200000 })?.map((x) => `${x.from}~${x.to}`);
  assert.deepEqual(s("2026-01-01", "2026-12-31", 270000), ["2026-01-01~2026-06-30", "2026-07-01~2026-12-31"]);
  assert.deepEqual(s("2026-08-01", "2026-12-31", 450000), ["2026-08-01~2026-08-31", "2026-09-01~2026-10-31", "2026-11-01~2026-12-31"]);
  assert.deepEqual(s("2027-01-01", "2027-02-10", 250000), ["2027-01-01~2027-01-31", "2027-02-01~2027-02-10"]);
  assert.deepEqual(s("2026-12-01", "2026-12-31", 250000), ["2026-12-01~2026-12-15", "2026-12-16~2026-12-31"]);
  assert.equal(s("2026-12-01", "2026-12-01", 250000), undefined);
});
