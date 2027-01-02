import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import { startMock, PASS } from "./mock.js";
import { makeClient } from "../lib/api.js";
import { previousMonth, monthRange, fileName, outputDir, parseArgs } from "../lib/plan.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "..", "gmvmax.js");
let mock, tmp, cfgFile, accFile, outDir;

const ACC = {
  SG: "7707158768131473429", PH: "2000000000000000002", TH: "3000000000000000003", VN: "4000000000000000004",
  MY: "5000000000000000005", JP: "6000000000000000006", US: "7000000000000000007",
  "MX-AR": "8000000000000000008", "MX-NE": "9000000000000000009",
};

before(async () => {
  mock = await startMock();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gmvmax-"));
  fs.mkdirSync(path.join(tmp, "月度数据存档", "2. 订单"), { recursive: true });
  cfgFile = path.join(tmp, "config.json");
  // 带 BOM，和 Windows 记事本存的一样
  fs.writeFileSync(cfgFile, "\uFEFF" + JSON.stringify({
    ads_auth: { functions_url: mock.url + "/", publishable_key: "pk_test", account_name: "评论自动采集", passcode: PASS },
    exports: { orders_dir: path.join(tmp, "月度数据存档", "2. 订单") + path.sep },
  }));
  accFile = path.join(tmp, "accounts.json");
  fs.writeFileSync(accFile, JSON.stringify(Object.fromEntries(Object.entries(ACC).map(([s, id]) => [s, { advertiser_id: id }]))));
  outDir = path.join(tmp, "月度数据存档", "1. GMV MAX素材维度");
});
after(() => { mock.server.closeAllConnections(); mock.server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

// 必须异步起子进程：模拟服务器和测试在同一个进程里，spawnSync 会把它卡住
const run = (...args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [script, "--config", cfgFile, "--accounts", accFile, ...args]);
  let stdout = "", stderr = "";
  p.stdout.on("data", (d) => { stdout += d; });
  p.stderr.on("data", (d) => { stderr += d; });
  p.on("close", (status) => resolve({ status, stdout, stderr }));
});
const file = (site) => path.join(outDir, fileName(site, "2026-12-01", "2026-12-31", ACC[site]));

test("月份与文件名", () => {
  assert.equal(previousMonth(new Date(2027, 0, 2)), "2026-12");
  assert.equal(previousMonth(new Date(2026, 2, 31)), "2026-02");
  assert.deepEqual(monthRange("2026-02"), { startDate: "2026-02-01", endDate: "2026-02-28" });
  assert.deepEqual(monthRange("2028-02"), { startDate: "2028-02-01", endDate: "2028-02-29" });
  assert.equal(fileName("PH", "2026-12-01", "2026-12-31", "7708595969667153926"), "PH GMVMAX 261201-261231 7708595969667153926.xlsx");
  assert.equal(outputDir({ exports: { orders_dir: "/a/b/2. 订单/" } }), path.join("/a/b", "1. GMV MAX素材维度"));
  assert.throws(() => parseArgs(["--month", "2026-13"]));
  assert.deepEqual(parseArgs(["--site", "sg,ph"]).sites, ["SG", "PH"]);
  assert.equal(parseArgs(["--parallel", "4"]).parallel, 4);
  assert.throws(() => parseArgs(["--parallel", "0"]));
});

test("真实 accounts.json：11 个站点，ID 是字符串", async () => {
  const { loadAccounts } = await import("../lib/plan.js");
  const list = loadAccounts(path.join(here, "..", "accounts.json"));
  assert.deepEqual(list.map((a) => a.site), ["PH", "PH2", "TH", "VN", "MY", "SG", "JP", "US", "MX-AR", "MX-NE", "MX-SJ"]);
  assert.equal(list.find((a) => a.site === "SG").advertiser_id, "7707158768131473429");
});

test("--plan 不请求接口", async () => {
  const before = mock.calls.length;
  const r = await run("--plan", "--month", "2026-12");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(mock.calls.length, before);
  assert.match(r.stdout, /SG GMVMAX 261201-261231 7707158768131473429\.xlsx/);
  assert.match(r.stdout, /密码：已填/);
  assert.ok(!r.stdout.includes(PASS) && !r.stderr.includes(PASS));
});

test("SG 正常：分页续 cursor、ID 存文本、对账一致、请求头正确", async () => {
  const n0 = mock.calls.length;
  const r = await run("--month", "2026-12", "--site", "SG");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!r.stdout.includes(PASS) && !r.stderr.includes(PASS), "口令不能出现在输出里");
  const calls = mock.calls.slice(n0);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].body.cursor, null);
  assert.deepEqual(calls[1].body.cursor, { campaign_ids: ["1800000000000000001", "1800000000000000002"], window_index: 1 });
  assert.deepEqual(calls[0].body, { advertiser_id: ACC.SG, start_date: "2026-12-01", end_date: "2026-12-31", format: "json", cursor: null });
  const h = calls[0].headers;
  assert.equal(h.apikey, "pk_test"); assert.equal(h.authorization, "Bearer pk_test");
  assert.equal(h["x-admin-name"], encodeURIComponent("评论自动采集"));
  assert.match(r.stdout, /SG\s+3\s+35\.50\s+300\.25\s+一致\s+成功/);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file("SG"));
  assert.deepEqual(wb.worksheets.map((w) => w.name), ["明细", "汇总"]);
  const ws = wb.getWorksheet("明细");
  const head = ws.getRow(1).values.slice(1);
  assert.deepEqual(head.slice(0, 9), ["advertiser_id", "advertiser_name", "country", "campaign_id", "campaign_name", "campaign_operation_status", "item_group_id", "item_id", "stat_time_day"]);
  for (const k of ["ad_video_view_rate_2s", "cost", "currency", "gross_revenue", "orders", "product_impressions", "tt_account_name"]) assert.ok(head.includes(k), k);
  assert.equal(ws.rowCount, 4);
  const col = (k) => head.indexOf(k) + 1;
  const c = (k) => ws.getRow(2).getCell(col(k));
  for (const k of ["advertiser_id", "campaign_id", "item_group_id", "item_id"]) {
    assert.equal(c(k).type, ExcelJS.ValueType.String, k);
    assert.equal(c(k).numFmt, "@", k);
  }
  assert.equal(c("advertiser_id").value, "7707158768131473429");
  assert.equal(c("item_id").value, "1729384756102938475");
  assert.equal(c("cost").value, 10.5);
  assert.equal(c("tt_account_name").value, "12345");
  assert.equal(c("stat_time_day").value, "2026-12-01 00:00:00");
  const sum = wb.getWorksheet("汇总");
  assert.equal(sum.getCell("B3").value, ACC.SG);
  assert.match(String(sum.getCell("B11").value), /^一致/);
  // 没有残留临时文件
  assert.deepEqual(fs.readdirSync(outDir).filter((f) => f.includes("partial")), []);
});

test("已有文件跳过，--force 覆盖", async () => {
  const mtime = fs.statSync(file("SG")).mtimeMs;
  const n0 = mock.calls.length;
  const r = await run("--month", "2026-12", "--site", "SG");
  assert.equal(r.status, 0);
  assert.equal(mock.calls.length, n0);
  assert.match(r.stdout, /已跳过/);
  assert.match((await run("--plan", "--month", "2026-12", "--site", "SG")).stdout, /跳过（已有文件）/);
  const r2 = await run("--month", "2026-12", "--site", "SG", "--force");
  assert.equal(r2.status, 0);
  assert.equal(mock.calls.length, n0 + 3);
  assert.ok(fs.statSync(file("SG")).mtimeMs >= mtime);
});

test("对账差异 sheet / 0 行 / 未对账 / errors 不保存 / cursor 重复 / 400 不重试", async () => {
  const n0 = mock.calls.length;
  const r = await run("--month", "2026-12", "--site", "PH,VN,MY,TH,JP,MX-NE");
  assert.equal(r.status, 1);
  const out = r.stdout;
  assert.match(out, /PH\s+1\s+10\.00\s+50\.00\s+有差异\s+已保存·有差异/);
  assert.match(out, /VN\s+0 行\s+0\.00\s+0\.00\s+一致\s+0 行/);
  assert.match(out, /MY\s+1\s+1\.00\s+2\.00\s+未对账\s+已保存·未对账/);
  assert.match(out, /TH\s+1\s+10\.00\s+50\.00\s+—\s+失败/);
  assert.match(out, /JP\s+.*失败/);
  assert.match(out, /next_cursor 连续两次相同/);
  assert.match(out, /MX-NE\s+.*失败/);
  assert.match(out, /补跑命令：\n  gmvmax\.bat --month 2026-12 --site TH,JP,MX-NE/);
  assert.match(out, /--site PH,MY --force/);
  assert.ok(!fs.existsSync(file("TH")), "errors 不为空不保存");
  assert.ok(!fs.existsSync(file("JP")));
  assert.ok(!fs.existsSync(file("MX-NE")));
  assert.ok(fs.existsSync(file("VN")));
  // MX-NE 400 只请求一次
  assert.equal(mock.calls.slice(n0).filter((c) => c.body.advertiser_id === ACC["MX-NE"]).length, 1);
  // JP：第 1 片 cursor=null → 第 2 片带 cursor，返回同一个 cursor → 停
  assert.equal(mock.calls.slice(n0).filter((c) => c.body.advertiser_id === ACC.JP).length, 2);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file("PH"));
  const d = wb.getWorksheet("对账差异");
  assert.ok(d);
  assert.equal(d.rowCount, 3);
  assert.equal(d.getRow(2).getCell(1).value, "1800000000000000001");
  assert.equal(d.getRow(2).getCell(1).type, ExcelJS.ValueType.String);
  assert.equal(d.getRow(2).getCell(6).value, -2);
  assert.equal(d.getRow(3).getCell(3).value, "明细里没有此 campaign");

  const wbm = new ExcelJS.Workbook();
  await wbm.xlsx.readFile(file("MY"));
  assert.match(String(wbm.getWorksheet("汇总").getCell("B11").value), /^未对账/);
  const wbv = new ExcelJS.Workbook();
  await wbv.xlsx.readFile(file("VN"));
  assert.equal(wbv.getWorksheet("汇总").getCell("B6").value, "0 行");
});

test("401/403 后面的站点不再请求", async () => {
  const n0 = mock.calls.length;
  const r = await run("--month", "2026-11", "--site", "MX-NE,MX-AR");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /MX-AR\s+.*失败/);
  assert.match(r.stdout, /MX-NE\s+.*未跑/);
  assert.equal(mock.calls.length, n0 + 1);
  assert.match(r.stdout, /--site MX-AR,MX-NE/);
});

test("客户端：503 重试后成功；超时重试后报错", async () => {
  const auth = { functions_url: mock.url, publishable_key: "pk", account_name: "评论自动采集", passcode: PASS };
  mock.state.flaky = 0;
  const logs = [];
  const c = makeClient({ auth, backoffMs: [10], log: (s) => logs.push(s) });
  const out = await c.exportAll({ advertiserId: "7000000000000000007", startDate: "2026-12-01", endDate: "2026-12-31" });
  assert.equal(out.rows.length, 0);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /HTTP 503/);

  const logs2 = [];
  const c2 = makeClient({ auth, timeoutMs: 200, backoffMs: [10], log: (s) => logs2.push(s) });
  const n0 = mock.calls.length;
  await assert.rejects(c2.exportAll({ advertiserId: "9100000000000000009", startDate: "2026-12-01", endDate: "2026-12-31" }), /请求超时/);
  assert.equal(mock.calls.length - n0, 4, "1 次 + 重试 3 次");
  assert.equal(logs2.length, 3);
});
