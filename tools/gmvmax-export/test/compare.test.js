import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { readWebFile, readApiFile, compare, compareFiles } from "../lib/compare.js";
import { writeWorkbook, reconcile } from "../lib/report.js";
import { parseRangeText, parseMonthHeader } from "../lib/webui.js";
import { webFileName, compareFileName, parseArgs } from "../lib/plan.js";

// 网页导出表头（负责人 01-02 给的 PH MAX 202611 样表，英文界面）
const WEB_HEAD = ["Post ID", "Creative", "Campaign ID", "Campaign name", "SPU ID", "Product name", "TikTok account", "Creative type", "Time posted", "Cost", "SKU orders", "Cost per order", "Gross revenue", "ROI", "Cost (affiliate)", "Currency"];
const C1 = "1874019850454321", C2 = "1874007724835906";
const WEB = [
  ["7692058744196238612", "t", C1, "807-R3", "1737036679742916598", "p", "a", "Video", "2026-10-02 20:16", "502.40", "517", "0.97", "2181.43", "4.34", "220.88", "USD"],
  ["N/A", "-", C2, "333-R3", "1730049044316130294", "p", "-", "Product card", "-", "139.68", "320", "0.44", "1782.30", "12.76", "132.32", "USD"],
  ["7700519791924104456", "t", C1, "807-R3", "1737036679742916598", "p", "b", "Video", "2026-10-25 15:29", "242.33", "344", "0.70", "1426.86", "5.89", "187.76", "USD"],
  ["7000000000000000001", "t", C1, "807-R3", "1737036679742916598", "p", "c", "Video", "-", "10.00", "1", "10", "20.00", "2", "0", "USD"], // 只在网页
];

async function writeWeb(file, rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  ws.addRow(WEB_HEAD);
  for (const r of rows) ws.addRow(r); // 全部存成文字，和导出的一样
  await wb.xlsx.writeFile(file);
}
// 接口按天：每个键拆成两天
function apiRows() {
  const day = (cid, gid, iid, d, cost, gmv, orders) => ({ advertiser_id: "7708595969667153926", campaign_id: cid, campaign_name: "x", item_group_id: gid, item_id: iid, stat_time_day: `2026-11-0${d} 00:00:00`, cost: String(cost), gross_revenue: String(gmv), orders: String(orders), currency: "USD" });
  return [
    day(C1, "1737036679742916598", "7692058744196238612", 1, 250.2, 1081.43, 217), day(C1, "1737036679742916598", "7692058744196238612", 2, 252.2, 1100, 300),
    day(C2, "1730049044316130294", "-1", 1, 100, 1000, 300), day(C2, "1730049044316130294", "-1", 2, 39.68, 782.3, 20),
    day(C1, "1737036679742916598", "7700519791924104456", 1, 242.0, 1426.86, 344), // 花费差 0.33
    day(C1, "1737036679742916598", "7111111111111111111", 3, 5, 0, 0), // 只在接口
  ];
}

test("日期框、日历头文字解析", () => {
  assert.deepEqual(parseRangeText("Dec 1, 2026 – Dec 31, 2026"), ["2026-12-01", "2026-12-31"]);
  assert.deepEqual(parseRangeText("Dec 26, 2026  -  Jan 2, 2027"), ["2026-12-26", "2027-01-02"]);
  assert.deepEqual(parseRangeText("2026-12-26 - 2027-01-02"), ["2026-12-26", "2027-01-02"]);
  assert.equal(parseRangeText("Last 7 days"), null);
  assert.deepEqual(parseMonthHeader("2026 - 12"), { y: 2026, m: 12 });
  assert.deepEqual(parseMonthHeader("2027-01"), { y: 2027, m: 1 });
  assert.deepEqual(parseMonthHeader("2026年12月"), { y: 2026, m: 12 });
  assert.deepEqual(parseMonthHeader("December 2026"), { y: 2026, m: 12 });
  assert.equal(parseMonthHeader("Sun"), null);
  assert.equal(webFileName("PH", "2026-12-01", "2026-12-31", "77"), "PH GMVMAX网页 261201-261231 77.xlsx");
  assert.equal(compareFileName("PH", "2026-12-01", "2026-12-31", "77"), "PH GMVMAX对照 261201-261231 77.xlsx");
  assert.equal(parseArgs(["--keep-open"], ["--keep-open"]).keepOpen, true);
  assert.throws(() => parseArgs(["--keep-open"]));
});

test("网页 vs 接口：商品卡 N/A ↔ -1，按天求和后比，列出差异 / 只在一边", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gmvcmp-"));
  const webFile = path.join(dir, "web.xlsx"), apiFile = path.join(dir, "api.xlsx"), out = path.join(dir, "cmp.xlsx");
  await writeWeb(webFile, WEB);
  const rows = apiRows();
  await writeWorkbook(apiFile, { site: "PH", advertiserId: "7708595969667153926", advertiserName: "", startDate: "2026-11-01", endDate: "2026-11-30", rows, rec: reconcile(rows, null), exportedAt: "" });

  const w = await readWebFile(webFile);
  assert.equal(w.rows.length, 4);
  assert.deepEqual(w.missing, []);
  assert.equal(w.rows[1].vid, "-1");
  assert.equal(w.rows[0].vid, "7692058744196238612");
  const a = await readApiFile(apiFile);
  assert.equal(a.rows.length, 6);

  const r = await compareFiles({ site: "PH", advertiserId: "7708595969667153926", startDate: "2026-11-01", endDate: "2026-11-30", webFile, apiFile, outFile: out, fs, path });
  assert.equal(r.status, "有差异");
  assert.deepEqual(r.res.counts, { same: 2, rounding: 0, diff: 1, onlyWeb: 1, onlyApi: 1, webDup: 0 });
  const k = r.res.keys.find((x) => x.vid === "7700519791924104456");
  assert.equal(k.cost_diff, 0.33);
  assert.equal(r.res.keys.find((x) => x.note === "只在接口").vid, "7111111111111111111");
  assert.equal(r.res.totals.web.cost, 894.41);
  assert.equal(r.res.totals.api.cost, 889.08);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(out);
  assert.deepEqual(wb.worksheets.map((s) => s.name), ["汇总", "按campaign", "按素材差异"]);
  const d = wb.getWorksheet("按素材差异");
  assert.equal(d.rowCount, 4);
  assert.equal(d.getRow(2).getCell(3).type, ExcelJS.ValueType.String);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("全部一致；差额 ≤ 0.05 算舍入、结果仍一致；≥ 10 万行标截断", () => {
  const w = [{ campaign_id: "1", product_id: "2", vid: "3", cost: 10.03, gross_revenue: 5, orders: 1 }];
  const a = [{ campaign_id: "1", product_id: "2", vid: "3", cost: 5.0, gross_revenue: 2.5, orders: 1 }, { campaign_id: "1", product_id: "2", vid: "3", cost: 5.0, gross_revenue: 2.5, orders: 0 }];
  const r = compare(w, a);
  assert.equal(r.counts.rounding, 1);
  assert.equal(r.status, "一致");
  const big = Array.from({ length: 100_000 }, (_, i) => ({ campaign_id: "1", product_id: "2", vid: String(i), cost: 1, gross_revenue: 1, orders: 0 }));
  const r2 = compare(big, [...big, { campaign_id: "1", product_id: "2", vid: "x", cost: 1, gross_revenue: 1, orders: 0 }]);
  assert.equal(r2.truncated, true);
  assert.equal(r2.status, "有差异（网页截断）");
  assert.equal(r2.keys[0].note, "只在接口（网页截断，可能是没导出来）");
});
