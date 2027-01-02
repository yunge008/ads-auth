#!/usr/bin/env node
// 按月把 GMV Max 明细存成 Excel：逐个广告户调 gmv-max-raw-export（只调接口，不开浏览器 / 紫鸟）。
// 用法见 README.md。登录信息运行时读 ../review-crawler/config.json 的 ads_auth，口令不打印、不落盘。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeClient, ApiError } from "./lib/api.js";
import { reconcile, writeWorkbook } from "./lib/report.js";
import { parseArgs, previousMonth, monthRange, fileName, webFileName, compareFileName, outputDir, readJson, loadAccounts, selectSites, table } from "./lib/plan.js";
import { compareFiles } from "./lib/compare.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const say = (s = "") => console.log(s);
const fail = (msg, code = 2) => { console.error(`\n错误：${msg}`); process.exit(code); };

const major = Number(process.versions.node.split(".")[0]);
if (major < 20) fail(`需要 Node.js 20 或更高，现在是 ${process.versions.node}`);

let args;
try { args = parseArgs(process.argv.slice(2)); } catch (e) { fail(e.message); }
if (args.help) {
  say("用法：node gmvmax.js [--month 2026-12] [--site PH,SG] [--plan] [--force]");
  say("  默认：上一个整月、accounts.json 里全部站点，已有文件跳过");
  say("  --plan   只列计划，不请求接口");
  say("  --force  覆盖已有文件");
  process.exit(0);
}

const cfgPath = path.resolve(args.config ?? path.join(here, "..", "review-crawler", "config.json"));
const accPath = path.resolve(args.accounts ?? path.join(here, "accounts.json"));
let cfg, accounts, outDir;
try {
  cfg = readJson(cfgPath, "review-crawler 的 config.json");
  accounts = selectSites(loadAccounts(accPath), args.sites);
  outDir = outputDir(cfg);
} catch (e) { fail(e.message); }

const auth = cfg.ads_auth ?? {};
const missing = ["functions_url", "publishable_key", "account_name", "passcode"].filter((k) => !String(auth[k] ?? "").trim());
const month = args.month ?? previousMonth();
const { startDate, endDate } = monthRange(month);
const plans = accounts.map((a) => {
  const file = path.join(outDir, fileName(a.site, startDate, endDate, a.advertiser_id));
  const exists = fs.existsSync(file);
  return { ...a, file, exists, action: exists ? (args.force ? "覆盖（--force）" : "跳过（已有文件）") : "下载" };
});

say(`GMV Max 明细导出  ${month}（${startDate} ~ ${endDate}）`);
say(`配置：${cfgPath}`);
say(`账号：${auth.account_name || "（未填）"}　密码：${String(auth.passcode ?? "").trim() ? "已填" : "未填"}`);
say(`保存到：${outDir}${fs.existsSync(outDir) ? "" : fs.existsSync(path.dirname(outDir)) ? "（不存在，运行时新建）" : "（上一级目录也不存在！）"}`);
say("");
say(table(["站点", "广告户ID", "文件", "操作"], plans.map((p) => [p.site, p.advertiser_id, path.basename(p.file), p.action])));

if (args.plan) {
  say("\n--plan：只列计划，没有请求接口。");
  if (missing.length) say(`注意：config.json 的 ads_auth 缺 ${missing.join(", ")}，正式运行前要补上。`);
  process.exit(0);
}

if (missing.length) fail(`config.json 的 ads_auth 缺 ${missing.join(", ")}`);
if (!fs.existsSync(path.dirname(outDir))) fail(`保存目录的上一级不存在：${path.dirname(outDir)}（检查 config.json 的 exports.orders_dir）`);
fs.mkdirSync(outDir, { recursive: true });

const client = makeClient({ auth, log: say });
const results = [];
let authAbort = null;
const fmt = (n) => (n == null ? "" : Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

for (const p of plans) {
  const r = { site: p.site, advertiser_id: p.advertiser_id, file: p.file, rows: null, cost: null, gmv: null, rec: "", status: "", errors: [] };
  results.push(r);
  if (authAbort) { r.status = "未跑"; r.errors = [`前面的站点报账号 / 权限错误：${authAbort}`]; continue; }
  if (p.exists && !args.force) { r.status = "已跳过"; r.rec = "—"; continue; }
  say(`\n[${p.site}] ${p.advertiser_id} 开始下载…`);
  const t0 = Date.now();
  try {
    const out = await client.exportAll({
      advertiserId: p.advertiser_id, startDate, endDate,
      onChunk: ({ n, rows, res }) => say(`  第 ${n} 片：累计 ${rows} 行${res.next_cursor ? `，还剩 ${res.campaigns_remaining ?? "?"} 个 campaign` : "，完成"}${res.errors.length ? `，本片 ${res.errors.length} 处失败` : ""}`),
    });
    r.rows = out.rows.length;
    const rec = reconcile(out.rows, out.campaignTotals);
    r.cost = rec.detailCost; r.gmv = rec.detailGmv; r.rec = rec.status;
    if (out.errors.length) {
      r.status = "失败"; r.errors = out.errors;
      r.rec = "—";
      say(`  接口返回 ${out.errors.length} 处失败，不保存：`);
      for (const e of out.errors.slice(0, 5)) say(`    · ${e}`);
      if (out.errors.length > 5) say(`    · …另 ${out.errors.length - 5} 处`);
      continue;
    }
    await writeWorkbook(p.file, {
      site: p.site, advertiserId: p.advertiser_id, advertiserName: out.rows[0]?.advertiser_name || p.name,
      startDate, endDate, rows: out.rows, rec, exportedAt: new Date().toLocaleString("zh-CN", { hour12: false }),
    });
    r.status = rec.status === "有差异" ? "已保存·有差异" : rec.status === "未对账" ? "已保存·未对账" : out.rows.length === 0 ? "0 行" : "成功";
    if (rec.status === "有差异") say(`  ⚠ 对账有差异：${rec.diffs.length} 个 campaign 花费或 GMV 差额超过 0.01，见文件里的「对账差异」sheet`);
    if (rec.status === "未对账") say("  ⚠ 接口没有返回 campaign_totals，未对账（不算通过）");
    say(`  已保存 ${path.basename(p.file)}（${out.rows.length} 行，${Math.round((Date.now() - t0) / 1000)} 秒）`);
    // 网页版文件已经在：顺带出对照文件（不影响本站点状态）
    const webFile = [".xlsx", ".csv"].map((x) => path.join(outDir, webFileName(p.site, startDate, endDate, p.advertiser_id, x))).find((f) => fs.existsSync(f));
    if (webFile) {
      try {
        const c = await compareFiles({ site: p.site, advertiserId: p.advertiser_id, startDate, endDate, webFile, apiFile: p.file, outFile: path.join(outDir, compareFileName(p.site, startDate, endDate, p.advertiser_id)), fs, path });
        say(`  和网页版对照：${c.status}`);
      } catch (e) { say(`  和网页版对照失败：${e.message}`); }
    }
  } catch (e) {
    r.status = "失败"; r.rec = "—"; r.errors = [e.message];
    say(`  失败：${e.message}`);
    if (e instanceof ApiError && e.auth) authAbort = e.message;
  }
}

say("\n================ 结果 ================");
say(table(["站点", "行数", "花费", "GMV", "对账", "状态"],
  results.map((r) => [r.site, r.rows == null ? "" : r.rows === 0 ? "0 行" : r.rows, fmt(r.cost), fmt(r.gmv), r.rec, r.status]),
  new Set([1, 2, 3])));
say("（花费、GMV 是各广告户自己的币种，不能跨站点相加）");

const failed = results.filter((r) => r.status === "失败" || r.status === "未跑");
const flagged = results.filter((r) => r.status.startsWith("已保存·"));
if (failed.length) {
  say("\n失败站点：");
  for (const r of failed) say(`  ${r.site}：${r.errors[0] ?? ""}`);
  const sites = failed.map((r) => r.site).join(",");
  say("\n补跑命令：");
  say(`  gmvmax.bat --month ${month} --site ${sites}`);
  say(`  （或 node gmvmax.js --month ${month} --site ${sites}）`);
}
if (flagged.length) {
  say("\n已保存但要看一下：" + flagged.map((r) => `${r.site}（${r.rec}）`).join("、"));
  say(`  重新下载覆盖：gmvmax.bat --month ${month} --site ${flagged.map((r) => r.site).join(",")} --force`);
}
process.exit(failed.length ? 1 : 0);
