#!/usr/bin/env node
// 只出对照文件：接口版（gmvmax.js）和网页版（web.js）的文件都在时，重新生成「对照」xlsx。不请求接口、不开紫鸟。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, previousMonth, monthRange, fileName, webFileName, compareFileName, outputDir, readJson, loadAccounts, selectSites, table } from "./lib/plan.js";
import { compareFiles } from "./lib/compare.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fail = (m) => { console.error(`\n错误：${m}`); process.exit(2); };
let args, cfg, accounts, outDir;
try {
  args = parseArgs(process.argv.slice(2));
  cfg = readJson(path.resolve(args.config ?? path.join(here, "..", "review-crawler", "config.json")), "review-crawler 的 config.json");
  accounts = selectSites(loadAccounts(path.resolve(args.accounts ?? path.join(here, "accounts.json"))), args.sites);
  outDir = outputDir(cfg);
} catch (e) { fail(e.message); }
const month = args.month ?? previousMonth();
const { startDate, endDate } = monthRange(month);
const fmt = (n) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rows = [];
for (const a of accounts) {
  const apiFile = path.join(outDir, fileName(a.site, startDate, endDate, a.advertiser_id));
  const webFile = [".xlsx", ".csv"].map((x) => path.join(outDir, webFileName(a.site, startDate, endDate, a.advertiser_id, x))).find((f) => fs.existsSync(f));
  if (!webFile || !fs.existsSync(apiFile)) { rows.push([a.site, "", "", "", "", !webFile && !fs.existsSync(apiFile) ? "两个文件都没有" : !webFile ? "缺网页文件" : "缺接口文件"]); continue; }
  try {
    const r = await compareFiles({ site: a.site, advertiserId: a.advertiser_id, startDate, endDate, webFile, apiFile, outFile: path.join(outDir, compareFileName(a.site, startDate, endDate, a.advertiser_id)), fs, path });
    const t = r.res.totals;
    rows.push([a.site, fmt(t.web.cost), fmt(t.api.cost), fmt(t.web.gmv), fmt(t.api.gmv), r.status]);
  } catch (e) { rows.push([a.site, "", "", "", "", `失败：${e.message}`]); }
}
console.log(`GMV Max 网页 vs 接口对照  ${month}　文件夹：${outDir}\n`);
console.log(table(["站点", "网页花费", "接口花费", "网页GMV", "接口GMV", "结果"], rows, new Set([1, 2, 3, 4])));
