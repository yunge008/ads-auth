#!/usr/bin/env node
// 手动批量下载报表（负责人 12-17）：紫鸟按店铺顺序打开各站点，依次下载
// 不带 --only 时按日期决定下哪几类（负责人 2027-01-02）：1～15 日 = 订单 + 联盟订单 + GMV Max；16 日起 = 财务
//   1. 订单表：本年 1 月 1 日起（站点可设 orders_from，如 PH 2026-08-01）到今天；1 月改下上一年整年。按订单创建时间筛选后导出 Excel；
//      超过 orders_max（默认 20 万单）自动拆成几个文件
//   2. 财务表：看 finance_dir 里已有的「{站点} 财务 yymmdd-yymmdd.xlsx」，从缺的整月开始，2～3 个整月一个文件（一次最多 90 天）+ 本月 1 日至今一个文件
//   3. 联盟订单：上一个整月，「订单类型」里每种各一个文件（达人订单 / 联盟服务商订单）
//   4. GMV Max 素材维度（0102.904 并入）：上一个整月，调 ../gmvmax-export/web.js（紫鸟环境「TK广告-ECO」，11 个广告户），
//      店铺三类表都下完后再跑；文件存到订单目录上一级的「1. GMV MAX素材维度」
// 只手动运行，不进计划任务（nightly.bat / install-task.ps1 / scheduler.mjs 都不调用它）。
// 用法见 README.md「手动批量下载订单 / 财务 / 联盟订单」。常用：
//   node export.mjs --plan                      只列出每个站点要下载哪些文件，不打开紫鸟
//   node export.mjs                             月初跑 = 订单 + 联盟 + GMV Max；20 号左右跑 = 财务
//   node export.mjs --only orders,finance,affiliate,gmvmax  四类都下
//   node export.mjs --only gmvmax --month 2026-11     只下 GMV Max 11 月
//   node export.mjs --site MY                   只跑 MY
//   node export.mjs --site MY,PH --only finance 只下财务表
//   node export.mjs --from 2026-03-01 --to 2026-11-30   订单表指定日期段
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { chromium } from "playwright-core";
import { ziniao } from "./lib/ziniao.js";
import { pageDay, settle, isPageClosed } from "./lib/crawl.js";
import { DATE, financePlan, ordersRange, splitRange, defaultKinds, lastMonth, ordersName, financeName, affiliateName } from "./lib/exportPlan.js";
import { exportOrders, TooManyOrdersError, financeReady, exportFinance, affiliateTypes, exportAffiliate, evidence, humanGate, setHumanGate, setTabMode, exportFinanceBatch, exportAffiliateBatch, rnd } from "./lib/exportUi.js";
import { c, pad, table, status, coverage, makeOut, matrix, tally } from "./lib/exportView.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const cfgPath = opt("--config") || path.join(here, "config.json");
if (!fs.existsSync(cfgPath)) { console.error(`缺少配置文件 ${cfgPath}：复制 config.example.json 为 config.json 后填写`); process.exit(2); }
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const ex = cfg.exports || {};
const logDir = path.join(here, "logs");
fs.mkdirSync(logDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const logFile = path.join(logDir, `export-${stamp}.log`);
const finish = (code) => { process.exitCode = code; setTimeout(() => process.exit(code), 10000).unref(); };
const localDay = () => { const d = new Date(), p = (x) => String(x).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

// ── 参数
const KINDS = ["orders", "finance", "affiliate", "gmvmax"];
const oFrom = opt("--from"), oTo = opt("--to"), fFrom = opt("--finance-from"), month = opt("--month");
// 没写 --only：带了某类表的日期参数就只下那一类（--month 2026-10 = 只下联盟），都没带就按今天几号决定
// GMV Max 用 --month 指定月份要写 --only gmvmax --month 2026-10（只写 --month 仍只下联盟，和原来一样）
const byParam = [(oFrom || oTo) && "orders", fFrom && "finance", month && "affiliate"].filter(Boolean);
const only = opt("--only") ? opt("--only").split(",").map((s) => s.trim()).filter(Boolean) : byParam.length ? byParam : defaultKinds(localDay());
for (const k of only) if (!KINDS.includes(k)) { console.error(`--only 只能是 ${KINDS.join(" / ")}，收到 ${k}`); process.exit(2); }
for (const [n, v] of [["--from", oFrom], ["--to", oTo], ["--finance-from", fFrom]]) if (v && !DATE.test(v)) { console.error(`${n} 要写成 YYYY-MM-DD，收到 ${v}`); process.exit(2); }
if (month && !/^\d{4}-\d{2}$/.test(month)) { console.error(`--month 要写成 YYYY-MM，收到 ${month}`); process.exit(2); }
const force = flag("--force"), planOnly = flag("--plan");
const dirs = { orders: ex.orders_dir, finance: ex.finance_dir, affiliate: ex.affiliate_dir };
const wantGmv = only.includes("gmvmax");
const shopKinds = only.filter((k) => k !== "gmvmax");
for (const k of shopKinds) if (!dirs[k]) { console.error(`config.json 的 "exports" 里没填 ${k}_dir（${k === "orders" ? "订单" : k === "finance" ? "财务" : "联盟订单"}表存放目录）`); process.exit(2); }
const waitMs = Math.max(1, Number(ex.wait_min || 60)) * 60_000; // 默认 60 分钟（1217.661，原 15）：大站点生成要几十分钟
const fallbackDir = ex.browser_download_dir || null;
// 并行（负责人 12-17：PH/TH/VN/MY/SG 在同一个紫鸟店铺里，多开一起跑）：同一紫鸟店铺最多几个站点同时跑；--parallel 1 = 一个一个跑
const staggerMs = Math.max(0, Number(ex.parallel_stagger_sec ?? 15)) * 1000;
const keepOpen = flag("--keep-open") || ex.keep_open === true; // 跑完不关店铺、不退出自动化模式（下次直接接着用，免得反复开关触发风控）
const useWindows = ex.parallel_windows === true; // 默认同一紫鸟店铺用同一窗口的多个页签（负责人 12-17）；true = 每站点一个独立窗口
const winSize = Array.isArray(ex.window_size) && ex.window_size.length === 2 ? ex.window_size.map(Number) : [1400, 900];
// 滑动验证：等人来拖，最多几分钟（负责人 12-17：不报错，最多等 30 分钟）
const captchaMin = Math.max(1, Number(ex.captcha_wait_min ?? 30));

// ── 店铺（顺序 = config.stores 的顺序）。不带 --site：店铺写了 "export": true/false 就按它，没写就跟评价采集的 "enabled" 一样；带 --site 只跑点名的
const sitesArg = (opt("--site") || "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
const stores = (cfg.stores || []).filter((s) => (sitesArg.length ? sitesArg.includes(String(s.site).toUpperCase()) : (s.export ?? s.enabled !== false) !== false));
// 最多几个站点同时跑（所有紫鸟店铺合计；0 或不填 = 全部站点一起跑，负责人 12-17）
// 同一站点的订单 / 财务 / 联盟各开一个页签同时跑（1217.665，负责人 12-17，原为按顺序）；每个紫鸟店铺同时在跑的任务（页签）最多 tabs_per_store 个，多的排队
// --parallel N（或 exports.parallel）= 所有店铺合计最多 N 个任务同时跑；--parallel 1 = 全部一个一个跑
const parallelSet = Math.floor(Number(opt("--parallel") ?? ex.parallel ?? 0)) || 0;
const tabsCap = parallelSet === 1 ? 1 : Math.max(1, Math.floor(Number(ex.tabs_per_store ?? 6)) || 6);
const laneGap = Array.isArray(ex.lane_gap_sec) && ex.lane_gap_sec.length === 2 ? ex.lane_gap_sec.map(Number) : [8, 25]; // 同一店铺两个任务开始之间随机隔几秒
const parallel = (() => { const v = Math.floor(Number(opt("--parallel") ?? ex.parallel ?? 0)) || 0; return v > 0 ? v : Math.max(1, stores.length); })();
if (!stores.length && only.some((k) => k !== "gmvmax")) { console.error(sitesArg.length ? `config.stores 里没有站点 ${sitesArg.join("、")}` : "config.stores 里没有要下载的店铺"); process.exit(2); }
const region = (st) => { try { const r = new URL(st.url).searchParams.get("shop_region"); if (r) return r; } catch { /* 无 */ } return String(st.site).toUpperCase().replace(/[-\d].*$/, "").replace(/L$/, ""); };
const origin = (st) => { try { return new URL(st.url).origin; } catch { return "https://seller.tiktokshopglobalselling.com"; } };
const urls = (st) => ({
  orders: st.order_url || `${origin(st)}/order?shop_region=${region(st)}`,
  finance: st.finance_url || `${origin(st)}/finance/bills?shop_region=${region(st)}&tab=overview`,
  affiliate: /^https?:\/\//.test(st.affiliate_url || "") ? st.affiliate_url : null,
});

// 某站点要下的文件（today = 店铺页面时区的今天；--plan 用本机日期）
function plan(st, today) {
  const site = String(st.site).toUpperCase();
  const jobs = [];
  if (only.includes("orders")) {
    const r = ordersRange({ today, siteFrom: st.orders_from || ex.orders_from, from: oFrom, to: oTo });
    jobs.push({ kind: "orders", ...r, target: path.join(dirs.orders, ordersName(site, r.from, r.to)) });
  }
  if (only.includes("finance")) {
    const files = fs.existsSync(dirs.finance) ? fs.readdirSync(dirs.finance) : [];
    const start = fFrom || st.finance_from || ex.finance_from || st.orders_from || ex.orders_from;
    const p = financePlan({ files: fFrom ? [] : files, site, today, start, maxMonths: ex.finance_months_max || 3, maxDays: 90 });
    jobs.push(...p.ranges.map((r) => ({ kind: "finance", ...r, target: path.join(dirs.finance, financeName(site, r.from, r.to)) })));
    jobs.finInfo = `财务整月文件覆盖至 ${p.coveredUntil ?? "（没有整月文件，从 " + p.ranges[0].from + " 起）"}${p.gaps.length ? `；更早缺 ${p.gaps.join("、")}（不自动补，要补用 --finance-from）` : ""}`;
    jobs.superseded = ex.finance_delete_superseded === false ? [] : p.superseded;
  }
  if (only.includes("affiliate")) {
    // --month 指定某月：取「该月下一个月」的上一个整月 = 该月
    const m = month ? lastMonth(new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 1)).toISOString().slice(0, 10)) : lastMonth(today);
    jobs.push({ kind: "affiliate", ...m, target: null });
  }
  return jobs;
}
const names = { orders: "订单", finance: "财务", affiliate: "联盟", gmvmax: "GMV Max" };
const out = makeOut(logFile);
const sec = (ms) => `${Math.round(ms / 1000)} 秒`;
const defaultTypes = () => (Array.isArray(ex.affiliate_types) && ex.affiliate_types.length ? ex.affiliate_types : ["达人订单", "联盟服务商订单"]);

// 0 单记录（1217.670，负责人 12-17：0 单的执行完记下来，下次不用再跑）：联盟订单某月某类型导出数量为 0 时没有文件，
// 记到 export-zero.json（文件名 → 核对日期，本机，不进仓库），计划时视为「成功·0单」，不再打开紫鸟去查；--force 重查
const zeroFile = path.join(here, "export-zero.json");
const zero = new Map(Object.entries((() => { try { return JSON.parse(fs.readFileSync(zeroFile, "utf8")); } catch { return {}; } })()));
const markZero = (t) => {
  zero.set(t.file, localDay());
  try { fs.writeFileSync(zeroFile, JSON.stringify(Object.fromEntries(zero), null, 1)); } catch (e) { out.warn(`写 0 单记录失败：${e.message}`); }
};

// 订单拆段记录（负责人 2027-01-02：超过 20 万条导不出就拆段）：整段文件名 → 拆成的几段，存本机 export-split.json；
// 补跑时直接按拆好的段列计划，已下好的段跳过
const ordersMax = Math.floor(Number(ex.orders_max)) || 200_000;
const splitFile = path.join(here, "export-split.json");
const splits = (() => { try { return JSON.parse(fs.readFileSync(splitFile, "utf8")); } catch { return {}; } })();
const splitOrders = (t, count) => {
  const parts = splitRange({ from: t.from, to: t.to, count, max: ordersMax });
  if (!parts) return null;
  splits[t.file] = parts;
  try { fs.writeFileSync(splitFile, JSON.stringify(splits, null, 1)); } catch (e) { out.warn(`写拆段记录失败：${e.message}`); }
  return parts;
};
const ordersParts = (site, r) => {
  const name = ordersName(site, r.from, r.to);
  return splits[name] && !fs.existsSync(path.join(dirs.orders, name)) ? splits[name].flatMap((p) => ordersParts(site, p)) : [r];
};

// jobs → 逐个文件的任务（联盟按订单类型展开；类型先按 config / 默认两种，进页面读到后再对一遍）
function toTasks(st, jobs, types) {
  const site = String(st.site).toUpperCase();
  const tasks = [];
  for (const j of jobs) {
    if (j.kind === "affiliate") {
      for (const type of types) {
        const target = path.join(dirs.affiliate, affiliateName(site, j.month, type));
        tasks.push({ site, kind: "affiliate", from: j.from, to: j.to, month: j.month, type, target, file: path.basename(target) });
      }
    } else if (j.kind === "orders") {
      for (const r of ordersParts(site, j)) { const file = ordersName(site, r.from, r.to); tasks.push({ site, kind: "orders", from: r.from, to: r.to, target: path.join(dirs.orders, file), file }); }
    } else tasks.push({ site, kind: j.kind, from: j.from, to: j.to, target: j.target, file: path.basename(j.target) });
  }
  for (const t of tasks) {
    t.state = fs.existsSync(t.target) && !force ? "exists" : "todo";
    const z = zero.get(t.file);
    if (t.state === "todo" && z && !force) { t.state = "skip"; t.msg = `0 单（${z} 已核过，不再导出；--force 重查）`; }
  }
  if (!urls(st).affiliate) for (const t of tasks) if (t.kind === "affiliate") { t.state = "fail"; t.msg = "config 里这个店铺没填 affiliate_url（联盟订单页地址，含 shop_id）"; }
  return tasks;
}
const stateText = (t) => (t.state === "ok" ? status.ok() : t.state === "fail" ? status.fail() : t.state === "skip" ? status.skip() : t.state === "exists" ? status.exists() : t.state === "run" ? status.run() : status.todo());
const fileText = (t) => (t.state === "todo" || t.state === "run" ? c.bold(c.white(t.file)) : t.state === "fail" ? c.red(t.file) : t.state === "ok" ? c.green(t.file) : c.dim(t.file));

function printSite(st, zsName, today, jobs, tasks) {
  const site = String(st.site).toUpperCase();
  out.head(`${site} · ${zsName ?? st.ziniao_store ?? ""} · 店铺今天 ${today}`);
  out.sub("已有数据");
  for (const l of table(["类型", "覆盖"], coverage(site, Object.fromEntries(shopKinds.map((k) => [k, dirs[k]]))), { indent: "    " }).slice(1)) out.line(l);
  if (jobs.finInfo) out.line(c.dim(`    ${jobs.finInfo}`));
  // 要下的文件放到最后的矩阵里（1217.662）；这里只列完整文件名，方便对照
  const todo = tasks.filter((t) => t.state === "todo");
  out.sub(`计划下载（${todo.length} 个要下，${tasks.filter((t) => t.state === "exists").length} 个已存在）${todo.length ? `：${todo.map((t) => c.white(t.file)).join(c.dim("、"))}` : ""}`);
  if (jobs.superseded?.length) out.line(`    ${c.yellow("待删除")} ${jobs.superseded.join("、")}${c.dim("（本站点财务新文件都成功或已存在后才删）")}`);
  const why = [...new Set(tasks.filter((t) => t.state === "fail" && t.msg).map((t) => `${names[t.kind]}：${t.msg}`))];
  for (const w of why) out.line(c.red(`    ✗ ${w}`));
}

// 进度矩阵：行 = 站点，列 = 订单表 / 财务表1、2… / 联盟表1、2…（负责人 12-17）
function printMatrix(title, rows) {
  out.head(title);
  for (const l of matrix(rows)) out.line(l);
  out.line(`  ${tally(rows.flatMap((r) => r.tasks || []))}`);
}
const planRows = [];

const KIND_WHY = opt("--only") || byParam.length ? "按参数" : `按今天 ${localDay()}：1～15 日下订单 + 联盟 + GMV Max，16 日起下财务；要别的加 --only`;
out.line(`${c.bold(`本次下载：${only.map((k) => names[k]).join("、")}`)}${c.dim(`（${KIND_WHY}）`)}`);
if (planOnly && !shopKinds.length) {
  gmvPlan();
  finish(0);
} else if (planOnly) {
  const today = oTo && oTo > localDay() ? oTo : localDay();
  out.line(c.dim(`按本机日期 ${today} 计算（真跑时按各店铺页面时区的今天）。联盟订单类型按 ${defaultTypes().join("、")} 列出，真跑时以页面为准。`));
  for (const st of stores) {
    let jobs;
    try { jobs = plan(st, today); } catch (e) { out.head(String(st.site).toUpperCase()); out.line(c.red(`    ${e.message}`)); continue; }
    const tasks = toTasks(st, jobs, defaultTypes());
    printSite(st, null, today, jobs, tasks);
    planRows.push({ site: String(st.site).toUpperCase(), tasks });
  }
  printMatrix("计划", planRows);
  if (wantGmv) gmvPlan();
  finish(0);
} else if (!shopKinds.length) {
  finish(await runGmv());
} else {
  await run();
}

// ── GMV Max（0102.904，负责人 2027-01-02：并入月初这次下载）：调 ../gmvmax-export/web.js，输出原样记进本次日志。
// 店铺三类表全部跑完后才跑（不和店铺同时开，免得紫鸟同时开关太多窗口）；紫鸟已在自动化模式时 web.js 只开关自己的「TK广告-ECO」，
// 退出自动化模式、重开普通紫鸟仍由本脚本最后统一做。--site 只传 accounts.json 里有的站点（PHL 没有广告户）。
function gmvArgs() {
  const dir = path.join(here, "..", "gmvmax-export");
  let sites = null;
  if (sitesArg.length) {
    let have = [];
    try { have = Object.keys(JSON.parse(fs.readFileSync(path.join(dir, "accounts.json"), "utf8"))).map((x) => x.toUpperCase()); } catch { /* 读不了就全部跳过，web.js 自己会报 */ }
    sites = sitesArg.filter((x) => have.includes(x));
  }
  const a = ["--config", path.resolve(cfgPath)];
  if (wantGmv && month && opt("--only")) a.push("--month", month);
  if (sites) a.push("--site", sites.join(","));
  if (force) a.push("--force");
  if (parallelSet === 1) a.push("--parallel", "1");
  if (keepOpen) a.push("--keep-open");
  return { dir, sites, a };
}
function gmvPlan() {
  const { dir, sites, a } = gmvArgs();
  out.head("GMV Max 素材维度（网页导出）");
  if (sites && !sites.length) { out.line(c.dim("    --site 里没有 GMV Max 广告户的站点，跳过")); return; }
  const r = spawnSync(process.execPath, [path.join(dir, "web.js"), ...a, "--plan"], { cwd: dir, encoding: "utf8" });
  // 页面地址那几行对核对计划没用，不抄
  for (const l of `${r.stdout || ""}${r.stderr || ""}`.split(/\r?\n/)) if (l.trim() && !/--plan：|https?:\/\//.test(l)) out.line(`    ${l}`);
  if (r.error) out.line(c.red(`    GMV Max 计划读不出来：${r.error.message}`));
}
async function runGmv() {
  const { dir, sites, a } = gmvArgs();
  out.head("GMV Max 素材维度（网页导出）");
  if (sites && !sites.length) { out.line(c.dim("    --site 里没有 GMV Max 广告户的站点，跳过")); return 0; }
  if (!fs.existsSync(path.join(dir, "web.js"))) { out.line(c.red(`    找不到 ${dir}\\web.js：git pull 后再跑`)); return 1; }
  if (!fs.existsSync(path.join(dir, "node_modules", "exceljs"))) { out.line(c.red(`    ${dir} 没装依赖：在那个文件夹里先运行 npm install`)); return 1; }
  const code = await new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(dir, "web.js"), ...a], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    const pipe = (st) => { let buf = ""; st.setEncoding("utf8"); st.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { out.line(`    ${buf.slice(0, i).replace(/\r$/, "")}`); buf = buf.slice(i + 1); } }); st.on("end", () => { if (buf.trim()) out.line(`    ${buf}`); }); };
    pipe(p.stdout); pipe(p.stderr);
    p.on("error", (e) => { out.line(c.red(`    启动 GMV Max 失败：${e.message}`)); resolve(1); });
    p.on("close", (c0) => resolve(c0 ?? 1));
  });
  if (code) out.line(c.yellow(`    GMV Max 有站点没成功，只补 GMV Max：node export.mjs --only gmvmax${sites ? ` --site ${sites.join(",")}` : ""}${month && opt("--only") ? ` --month ${month}` : ""}（已下好的站点会跳过）`));
  return code;
}

async function run() {
  const zn = ziniao(cfg.ziniao);
  const zlog = (m) => out.note(`紫鸟：${m}`, "  ");
  let closedNormal = false, restored = false;
  const restore = async () => {
    if (restored || (!closedNormal && !flag("--reopen")) || cfg.ziniao.reopen_after === false || keepOpen) return;
    restored = true;
    await zn.exitWebdriver(zlog);
    zn.openNormal(zlog);
  };
  const limitMin = Math.max(10, Number(ex.total_timeout_min || 360)); // 1217.665：默认 240 → 360 分钟
  setTimeout(async () => { out.line(c.red(`超过 ${limitMin} 分钟仍未结束，强制退出（exports.total_timeout_min）`)); await Promise.race([restore().catch(() => {}), new Promise((r) => setTimeout(r, 30_000))]); process.exit(1); }, limitMin * 60_000).unref();
  const all = []; // 所有任务（汇总用）
  let liveRowsAll = null; // 矩阵的行（按 config 里的站点顺序）
  const siteFail = []; // 整个站点没跑成：{ site, msg }
  const deletions = []; // { site, file, ok, msg }
  const siteOf = new WeakMap(); // 页面 → 站点（滑动验证提醒用）
  setHumanGate({
    waitMs: captchaMin * 60_000,
    onStart: (pg, mins) => { process.stdout.write("\x07"); out.warn(`${siteOf.get(pg) ?? ""} 遇到滑动验证：请到紫鸟里该站点的窗口手动拖完${mins ? `（已等 ${mins} 分钟）` : ""}，最多等 ${captchaMin} 分钟，过了会自动继续`, "  "); },
  });
  out.line(c.dim(`开始 ${new Date().toLocaleString()} · 站点 ${stores.map((s) => String(s.site).toUpperCase()).join("、")} · 类型 ${only.map((k) => names[k]).join("、")} · 每个文件最多等 ${waitMs / 60000} 分钟 · 最多 ${parallel} 个站点同时跑（所有店铺合计） · 滑动验证最多等 ${captchaMin} 分钟`));
  // 按需启动（1217.666 修复，上轮遗漏：原来一开始就打开所有紫鸟店铺，包括没有待执行文件的）：先按本机日期列计划、打印矩阵，
  // 只打开有「待执行」文件的站点所在的紫鸟店铺；计划里全是已有 / 跳过的站点和店铺不打开
  const today0 = localDay();
  const pre = new Map();
  for (const st of stores) {
    try { const jobs = plan(st, today0); const tasks = toTasks(st, jobs, defaultTypes()); pre.set(st, { jobs, tasks }); printSite(st, st.ziniao_store, today0, jobs, tasks); }
    catch (e) { pre.set(st, { err: String(e.message).split("\n")[0] }); out.head(String(st.site).toUpperCase()); out.line(c.red(`    ${e.message}`)); }
  }
  const preRow = (st) => ({ site: String(st.site).toUpperCase(), tasks: pre.get(st).tasks || [], err: pre.get(st).err });
  printMatrix(`计划（按本机日期 ${today0}；开紫鸟后按各店铺页面时区的今天再核一次）`, stores.map(preRow));
  const need = stores.filter((st) => pre.get(st).tasks?.some((t) => t.state === "todo"));
  const idle = stores.filter((st) => !need.includes(st));
  for (const st of idle) { all.push(...(pre.get(st).tasks || [])); if (pre.get(st).err) siteFail.push({ site: String(st.site).toUpperCase(), msg: pre.get(st).err }); }
  liveRowsAll = () => stores.map(preRow);
  const needStores = [...new Set(need.map((st) => st.ziniao_store))];
  if (!need.length) {
    out.line(c.green(`  店铺${shopKinds.map((k) => names[k]).join("、")}没有要下载的文件，不为它们打开店铺`));
    summary(all, siteFail, deletions, stores.map(preRow));
    const g = wantGmv ? await runGmv() : 0;
    finish(g || siteFail.length || all.some((t) => t.state === "fail") ? 1 : 0); return;
  }
  out.line(`  ${c.bold("只启动这些紫鸟店铺")}：${needStores.map((n) => `${n}（${need.filter((st) => st.ziniao_store === n).map((st) => String(st.site).toUpperCase()).join("、")}）`).join("；")}${idle.length ? c.dim(`；不用开：${idle.map((st) => String(st.site).toUpperCase()).join("、")}（没有待执行的文件）`) : ""}`);
  try {
    closedNormal = cfg.ziniao.close_normal !== false ? await zn.closeNormal(zlog) : false;
    await zn.start(zlog);
    const zStores = await zn.list();
    const groups = [];
    for (const st of need) { const g = groups.find((x) => x.name === st.ziniao_store); if (g) g.stores.push(st); else groups.push({ name: st.ziniao_store, stores: [st] }); }
    const n = parallel;
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    // 计数信号量：take() 拿不到就排队（先来先得），give() 归还
    const sema = (k) => { let used = 0; const q = []; return { take: () => (used < k ? (used++, Promise.resolve()) : new Promise((r) => q.push(r))), give: () => { const r = q.shift(); if (r) r(); else used--; } }; };
    const pool = async (items, k, fn) => { let i = 0; await Promise.all(Array.from({ length: Math.min(k, items.length) }, async () => { while (i < items.length) { const j = i++; await fn(items[j], j); } })); };
    // 紫鸟 WebDriver 的打开 / 关闭店铺排队做，避免几个店铺同时开关互相干扰
    let zLock = Promise.resolve();
    const zSerial = (fn) => { const p = zLock.then(fn, fn); zLock = p.catch(() => {}); return p; };

    // ── 每个紫鸟店铺一个连接（负责人 12-17：PH TH VN MY SG 在同一个紫鸟店铺里一起跑，其他店铺各开自己的紫鸟店铺同时跑）
    // 第一个要用它的站点开始时才打开；店铺里所有站点做完就关
    const makeGroup = (g, zs) => {
      const G = { g, zs, browser: null, context: null, gen: 0, connecting: null, opened: false, failed: null, winLock: Promise.resolve(), warnedTab: false, used: new Set(), created: new Set(), borrowed: new Set(), wasOpen: false, left: 0, closed: false };
      const multi = n > 1 && g.stores.length > 1;
      G.connect = () => (G.connecting ??= (async () => {
        try {
          if (G.failed) throw G.failed;
          if (G.browser) await G.browser.close().catch(() => {});
          // 负责人 12-17：店铺窗口已经开着就不关不重开（反复开关容易触发风控滑动），直接连上、在里面开新页签；
          // 只有连不上时才关掉重开一次
          if (!G.opened) zlog(`连接店铺「${g.name}」（${g.stores.map((s) => s.site).join("、")}${multi ? useWindows ? `，店铺里每个站点一个窗口` : `，同一窗口里每个站点一个页签` : ""}）`);
          const attach = async () => {
            const t0 = Date.now();
            const port = await zSerial(() => zn.open(zs)); // 已开着的店铺：紫鸟直接返回它的调试端口（⚠️ 未在紫鸟上核验）
            G.browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 60000 });
            G.context = G.browser.contexts()[0] ?? (await G.browser.newContext());
            // 判断是不是本来就开着：连上时已有正常网页（不是紫鸟自己的启动页 / 检测页），或紫鸟几秒内就返回了端口
            const urls0 = G.context.pages().map((p) => p.url());
            return urls0.some((u) => /^https?:/.test(u) && !/ziniao|superbrowser/i.test(u)) || Date.now() - t0 < 3000;
          };
          let was;
          try { was = await attach(); }
          catch (e) {
            if (G.opened) throw e;
            zlog(`连不上店铺「${g.name}」（${String(e.message).split("\n")[0]}），关掉重开一次`);
            if (G.browser) await G.browser.close().catch(() => {});
            await zSerial(() => zn.close(zs)); await pause(5000);
            was = await attach(); was = false;
          }
          if (!G.opened) { G.wasOpen = was; if (was) zlog(`店铺「${g.name}」本来就开着，直接在里面开新页签，这个店铺的站点全做完后关掉`); }
          G.gen++;
          // 紫鸟刚打开店铺时会自己开关标签（启动页、IP 检测页），等它稳定再开我们的页签
          if (!G.wasOpen) await settle(G.context, { log: zlog }).catch(() => {});
        } catch (e) {
          if (!G.opened) G.failed = new Error(`打开紫鸟店铺「${g.name}」失败：${String(e.message).split("\n")[0]}`);
          throw G.failed || e;
        } finally { G.opened = true; G.connecting = null; }
      })());
      // ── 取页面：店铺里有几个站点并行时，每个站点一个独立窗口（同一窗口里的后台页签会被浏览器暂停渲染，点击会卡住），错开摆放
      // 新窗口开不出来 / 被紫鸟关掉时，退回和评价采集同一套取标签办法（①新开 ②等 8 秒再新开 ③借紫鸟自己的标签）
      const targetIdOf = async (p) => { const s = await G.context.newCDPSession(p); try { return (await s.send("Target.getTargetInfo")).targetInfo.targetId; } finally { await s.detach().catch(() => {}); } };
      const newWindow = async (slot, url = "about:blank") => {
        const cdp = await G.browser.newBrowserCDPSession();
        try {
          const { targetId } = await cdp.send("Target.createTarget", { url, newWindow: true });
          let pg = null;
          for (let k = 0; k < 30 && !pg; k++) {
            for (const p of G.context.pages()) if (!p.isClosed() && (await targetIdOf(p).catch(() => null)) === targetId) { pg = p; break; }
            if (!pg) await pause(500);
          }
          if (!pg) throw new Error("新窗口开了但连不上");
          G.created.add(pg);
          const { windowId } = await cdp.send("Browser.getWindowForTarget", { targetId });
          await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } }).catch(() => {});
          await cdp.send("Browser.setWindowBounds", { windowId, bounds: { left: 20 + slot * 60, top: 10 + slot * 40, width: winSize[0], height: winSize[1] } }).catch(() => {});
          return pg;
        } finally { await cdp.detach().catch(() => {}); }
      };
      // 新页签直接带真网址打开（about:blank 空白页可能被紫鸟的网址管控关掉，⚠️ 推测，未核验）：
      // ① CDP 带网址新建页签 ② 在店铺已有的网页里 window.open（同一窗口，和人点链接开新页签一样）③ 等紫鸟标签稳定再试 ④ 借用没人在用的已有标签
      const byTarget = async (targetId) => {
        for (let k = 0; k < 30; k++) {
          for (const p of G.context.pages()) if (!p.isClosed() && (await targetIdOf(p).catch(() => null)) === targetId) return p;
          await pause(500);
        }
        return null;
      };
      const createTab = async (url) => {
        const cdp = await G.browser.newBrowserCDPSession();
        try { const { targetId } = await cdp.send("Target.createTarget", { url }); return await byTarget(targetId); }
        finally { await cdp.detach().catch(() => {}); }
      };
      const openFromPage = async (url) => {
        const src = G.context.pages().find((p) => !p.isClosed() && /^https?:/.test(p.url()));
        if (!src) return null;
        const wait = G.context.waitForEvent("page", { timeout: 15000 }).catch(() => null);
        const ok = await src.evaluate((u) => !!window.open(u, "_blank"), url).catch(() => false);
        return ok ? await wait : null;
      };
      const tabsNow = () => { const ps = G.context.pages().filter((p) => !p.isClosed()); return `${ps.length} 个：${ps.map((p) => p.url().split("?")[0].slice(0, 60) || "空白页").join("，")}`; };
      const pickTab = async (note, url) => {
        const ways = [
          ["带网址新建页签", () => createTab(url)],
          ["在已有网页里开新页签", () => openFromPage(url)],
          ["等紫鸟标签稳定后带网址新建页签", async () => { await settle(G.context, { log: note }); return createTab(url); }],
          ["借用没人在用的已有标签", async () => {
            const open = G.context.pages().filter((p) => !p.isClosed() && !G.used.has(p));
            const pg = open.find((p) => /^https?:/.test(p.url())) || open[0] || null;
            if (pg) { note(`借用紫鸟已有的标签：${pg.url().split("?")[0] || "空白页"}`); G.borrowed.add(pg); }
            return pg;
          }],
        ];
        for (const [how, fn] of ways) {
          const pg = await fn().catch((e) => { note(`${how}失败：${String(e.message).split("\n")[0].slice(0, 100)}`); return null; });
          if (!pg) { note(`${how}：没拿到页签（店铺里现在 ${tabsNow()}）`); continue; }
          if (!G.borrowed.has(pg)) G.created.add(pg);
          await pg.bringToFront().catch(() => {});
          await pause(3000);
          if (!pg.isClosed()) { note(`${how}成功（店铺里现在 ${tabsNow()}）`); return pg; }
          note(`${how}：页签 3 秒内没了（店铺里现在 ${tabsNow()}），换下一种`);
        }
        throw new Error("店铺窗口里取不到可用的标签页（新开的页签都没留住）");
      };
      G.getPage = async (slot, note, url) => {
        const prev = G.winLock; let done; G.winLock = new Promise((r) => (done = r));
        await prev;
        try {
          if (multi && useWindows) {
            for (let i = 1; i <= 2; i++) {
              const pg = await newWindow(slot, url).catch((e) => { note(`开新窗口失败：${String(e.message).split("\n")[0]}`); return null; });
              if (pg) { await pause(3000); if (!pg.isClosed()) return pg; note(`新窗口被紫鸟关掉了（第 ${i} 次）`); }
              await settle(G.context, { log: note }).catch(() => {});
            }
            if (!G.warnedTab) { G.warnedTab = true; out.warn(`店铺「${g.name}」开不了独立窗口，改用同一窗口的页签`, "  "); }
          }
          const pg = await pickTab(note, url);
          G.used.add(pg);
          return pg;
        } finally { done(); }
      };
      G.close = async () => {
        if (G.closed) return; G.closed = true;
        // 这个店铺的站点全做完就关掉它的紫鸟窗口（负责人 12-17：完成的站点就关闭紫鸟窗口；本来就开着的也关）
        if (G.opened && !keepOpen) await zSerial(() => zn.close(zs));
        if (G.browser) await G.browser.close().catch(() => {}); // 只断开连接，不关浏览器
      };
      return G;
    };

    setTabMode((n > 1 || tabsCap > 1) && !useWindows); // 同一窗口多页签：点页面的步骤轮流切到前台做
    const groupList = [];
    for (const g of groups) {
      const zs = zStores.find((x) => x.browserName === g.name);
      if (!zs) { for (const st of g.stores) siteFail.push({ site: String(st.site).toUpperCase(), msg: `紫鸟里找不到店铺「${g.name}」（node crawl.mjs --list-stores 看准确名称）` }); out.line(c.red(`  紫鸟里找不到店铺「${g.name}」`)); continue; }
      groupList.push(makeGroup(g, zs));
    }

      // 一起申请没成（1217.665，B1）：等超时的（提交后记录里一直没出现、或等满 wait_min 还没生成好）直接记失败，不再单独重交（负责人：等超时不自动重试）；
      // 其他原因（如日期没选上、提交时出错）留给后面单独再做一次
      const batchFail = (w, t, info) => {
        if (/等了 \d+ 分钟|一直没出现新文件|还没生成好/.test(String(info))) {
          t.state = "fail"; t.done = true; t.msg = String(info);
          out.line(`    ${w.tag} ${status.fail()}  ${c.red(t.file)}  ${c.red(t.msg)}`);
        } else out.warn(`${w.site} ${t.file} 一起申请没成：${info}（稍后单独再做一次）`);
      };

      // 财务多段一起申请、一起等；下好的段 done=true，没成的留给后面单独再做一次
      const financeBatch = async (w, fin) => {
        const fileOf = (t) => c.bold(c.white(t.file));
        out.line(`    ${w.tag} 财务 ${fin.length} 段一起申请：${fin.map((t) => fileOf(t)).join("、")}`);
        const t0 = Date.now();
        for (const t of fin) { t.state = "run"; t.t0 = t0; }
        for (let attempt = 1; attempt <= 2; attempt++) {
          const left = fin.filter((t) => !t.done);
          if (!left.length) break;
          try {
            await w.ensure();
            await financeReady(w.page, { url: w.u.finance, log: w.note });
            await exportFinanceBatch(w.page, {
              ranges: left.map((t) => ({ from: t.from, to: t.to, target: t.target, t })), waitMs, fallbackDir, log: w.note,
              onEvent: (r, kind, info) => {
                const t = r.t;
                if (kind === "submitted") out.line(`    ${w.tag} ${c.dim("已申请")} ${t.file} ${c.dim(`→ 记录里的 ${info}`)}`);
                else if (kind === "saved") {
                  t.state = "ok"; t.done = true; t.secs = Math.round((Date.now() - t0) / 1000);
                  if (info.file !== t.target) t.file = path.basename(info.file);
                  t.msg = `${t.secs} 秒（一起申请）${info.via && info.via !== "下载事件" ? ` · 经${info.via}` : ""}`;
                  out.line(`    ${w.tag} ${status.ok()}  ${c.green(t.file)}  ${c.dim(t.msg)}`);
                } else batchFail(w, t, info);
              },
            });
            break;
          } catch (e) {
            if (attempt === 1 && (isPageClosed(e) || (await humanGate(w.page, w.note).catch(() => false)))) { out.warn(`${w.site} 财务一起申请中断，重来一次（${String(e.message).split("\n")[0]}）`); continue; }
            out.warn(`${w.site} 财务一起申请出错：${String(e.message).split("\n")[0]}，没下好的段单独再做`);
            break;
          }
        }
      };

      // 联盟几种订单类型一起申请、一起等（负责人 12-17）；0 单的直接跳过，没成的留给后面单独再做一次
      const affiliateBatch = async (w, aff) => {
        out.line(`    ${w.tag} 联盟 ${aff.length} 种订单类型一起申请：${aff.map((t) => t.type).join("、")}`);
        const t0 = Date.now();
        for (const t of aff) { t.state = "run"; t.t0 = t0; }
        for (let attempt = 1; attempt <= 2; attempt++) {
          const left = aff.filter((t) => !t.done);
          if (!left.length) break;
          try {
            await w.ensure();
            await exportAffiliateBatch(w.page, {
              url: w.u.affiliate, items: left.map((t) => ({ type: t.type, from: t.from, to: t.to, target: t.target, t })), waitMs, fallbackDir, log: w.note,
              onEvent: (it, kind, info) => {
                const t = it.t;
                if (kind === "submitted") out.line(`    ${w.tag} ${c.dim("已申请")} ${t.file} ${c.dim(`→ 记录里的 ${info}`)}`);
                else if (kind === "skipped") { t.state = "skip"; t.done = true; t.msg = "0 单，没有导出"; markZero(t); out.line(`    ${w.tag} ${status.skip()}  ${c.dim(t.file)}  ${c.dim(t.msg)}`); }
                else if (kind === "saved") {
                  t.state = "ok"; t.done = true; t.secs = Math.round((Date.now() - t0) / 1000);
                  if (info.file !== t.target) t.file = path.basename(info.file);
                  const rows = it.count ? `${it.count.replace(/,/g, "")} 单 · ` : "";
                  t.msg = `${rows}${t.secs} 秒（一起申请）${info.via && info.via !== "下载事件" ? ` · 经${info.via}` : ""}`;
                  out.line(`    ${w.tag} ${status.ok()}  ${c.green(t.file)}  ${c.dim(t.msg)}`);
                } else batchFail(w, t, info);
              },
            });
            break;
          } catch (e) {
            if (attempt === 1 && (isPageClosed(e) || (await humanGate(w.page, w.note).catch(() => false)))) { out.warn(`${w.site} 联盟一起申请中断，重来一次（${String(e.message).split("\n")[0]}）`); continue; }
            out.warn(`${w.site} 联盟一起申请出错：${String(e.message).split("\n")[0]}，没下好的类型单独再做`);
            break;
          }
        }
      };


    // ── 每个站点一个 worker；排队顺序在店铺之间轮流（每个店铺的第一个站点先开始），同时跑的站点总数 ≤ parallel（所有店铺合计）
    const byGroup = groupList.map((G) => G.g.stores.map((st, k) => ({ G, st, k })));
    const order = [];
    for (let k = 0; byGroup.some((x) => x[k]); k++) for (const x of byGroup) if (x[k]) order.push(x[k]);
    const workers = order.map(({ G, st }, slot) => {
      const site = String(st.site).toUpperCase();
      const w = { G, st, site, slot, u: urls(st), page: null, gen: -1, tag: c.cyan(pad(site, 4)) };
      w.note = (m) => out.note(`${site} ${m}`);
      w.ensure = async () => {
        if (w.page && !w.page.isClosed() && G.browser?.isConnected() && w.gen === G.gen) return false;
        if (!G.browser?.isConnected()) { if (G.opened) w.note("店铺窗口断开了，重新打开店铺"); await G.connect(); }
        w.page = await G.getPage(slot % 8, w.note, w.u.orders); w.gen = G.gen; siteOf.set(w.page, site);
        return true;
      };
      return w;
    });

    // ① 准备：各站点打开订单页、按店铺时区算今天、列计划（并行时错开 parallel_stagger_sec 秒启动）
    await pool(workers, n, async (w, j) => {
      if (j > 0) {
        if (n > 1) await pause(staggerMs * Math.min(j, n - 1));
        else { const [a, b] = Array.isArray(ex.site_gap_sec) ? ex.site_gap_sec : [10, 30]; const ms = Math.round((a + Math.random() * Math.max(0, b - a)) * 1000); w.note(`等 ${sec(ms)}再开始（放慢节奏）`); await pause(ms); }
      }
      try {
        await w.ensure();
        await w.page.goto(w.u.orders, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
        await humanGate(w.page, w.note);
        w.today = await pageDay(w.page, 0).catch(() => localDay());
        w.jobs = plan(w.st, w.today);
        w.tasks = toTasks(w.st, w.jobs, defaultTypes());
        all.push(...w.tasks);
      } catch (e) { w.err = String(e.message).split("\n")[0]; siteFail.push({ site: w.site, msg: w.err }); }
    });
    // 店铺页面时区的今天和本机日期不同时，计划会变（例：本机已过零点、站点当地还是昨天），重新打印这个站点
    for (const G of groupList) for (const st of G.g.stores) {
      const w = workers.find((x) => x.st === st);
      if (w.err) { out.head(w.site); out.line(c.red(`    ${w.err}`)); continue; }
      if (w.today !== today0) { out.warn(`${w.site} 店铺页面今天是 ${w.today}（本机 ${today0}），按页面日期重新列计划`, "  "); printSite(w.st, G.g.name, w.today, w.jobs, w.tasks); }
    }
    const ready = workers.filter((w) => !w.err);
    // 每个站点拆成 订单 / 财务 / 联盟 三条线（lane），各用一个页签；准备阶段打开的订单页留给该站点第一条开始的线用
    const makeLane = (w, kind, idx) => {
      const L = { w, G: w.G, st: w.st, site: w.site, kind, idx, u: w.u, jobs: w.jobs, page: null, gen: -1, tag: c.cyan(pad(w.site, 4)) };
      L.tasks = w.tasks.filter((t) => t.kind === kind);
      L.note = (m) => out.note(`${w.site} ${names[kind]} ${m}`);
      L.ensure = async () => {
        const G = L.G;
        if (L.page && !L.page.isClosed() && G.browser?.isConnected() && L.gen === G.gen) return false;
        if (!G.browser?.isConnected()) { if (G.opened) L.note("店铺窗口断开了，重新打开店铺"); await G.connect(); }
        if (w.spare && !w.spare.isClosed() && w.gen === G.gen) { L.page = w.spare; w.spare = null; }
        else L.page = await G.getPage(w.slot % 8, L.note, L.u[kind] || L.u.orders);
        L.gen = G.gen; siteOf.set(L.page, w.site);
        return true;
      };
      return L;
    };
    const lanes = [];
    for (const w of ready) {
      w.spare = w.page;
      const kinds = KINDS.filter((k) => w.tasks.some((t) => t.kind === k));
      w.lanesLeft = kinds.length;
      kinds.forEach((k, idx) => lanes.push(makeLane(w, k, idx)));
    }
    lanes.sort((a, b) => a.idx - b.idx); // 先排每个站点的第一条线（用上准备阶段的页签），再第二、第三条
    for (const G of groupList) { G.left = lanes.filter((L) => L.G === G).length; G.sem = sema(tabsCap); if (!G.left) await G.close(); }
    const liveRows = () => stores.map((st) => { const w = workers.find((x) => x.st === st); return w ? { site: w.site, tasks: w.tasks, err: w.err } : preRow(st); });
    liveRowsAll = liveRows;
    out.setFooter(() => ["", c.bold(c.cyan(`━━ 进度 ${new Date().toLocaleTimeString()} ━━`)), ...matrix(liveRows()), `  ${tally(liveRows().flatMap((r) => r.tasks || []))}`]);
    out.blank();
    out.sub(`进度${lanes.length > 1 ? `（${ready.length} 个站点 ${lanes.length} 个任务；每个紫鸟店铺最多 ${tabsCap} 个任务同时跑${parallelSet > 0 ? `，所有店铺合计最多 ${parallelSet} 个` : ""}，开始时间随机错开 ${laneGap[0]}～${laneGap[1]} 秒；${useWindows ? "同一紫鸟店铺的站点各开一个窗口" : "同一紫鸟店铺的任务在同一窗口的不同页签里，点页面时轮流切到前面"}；别最小化紫鸟窗口、别用其他窗口整个盖住它）` : ""}`);

    // ② 下载：每条线（某站点的订单 / 财务 / 联盟）内部按顺序做，线之间并行（1217.665 起；原为站点内订单 → 财务 → 联盟串行）
    const runLane = async (w) => {
      {
        const { tasks, u, note } = w;
        let financeOpened = false, typesChecked = !!(Array.isArray(ex.affiliate_types) && ex.affiliate_types.length);
        for (let i = 0; i < tasks.length; i++) {
          const t = tasks[i];
          if (t.done) continue; // 财务一起申请时已经下好
          const head = `    ${w.tag} ${c.dim(`[${i + 1}/${tasks.length}]`)} ${names[t.kind]}  ${fileText({ ...t, state: t.state === "todo" ? "run" : t.state })}`;
          if (t.state === "exists") { out.line(`${head}  ${status.exists()}${c.dim("，跳过")}`); continue; }
          if (t.state === "fail") { out.line(`${head}  ${status.fail()}  ${c.red(t.msg)}`); continue; }
          // 联盟：第一次进联盟页时读页面上的订单类型，和计划对一遍
          if (t.kind === "affiliate" && !typesChecked) {
            typesChecked = true;
            await w.ensure().catch(() => {});
            const got = await affiliateTypes(w.page, { url: u.affiliate, log: note }).catch((e) => { note(`读订单类型失败：${e.message}`); return []; });
            if (got.length) {
              const planned = tasks.filter((x) => x.kind === "affiliate").map((x) => x.type);
              const extra = got.filter((x) => !planned.includes(x)), missing = planned.filter((x) => !got.includes(x));
              for (const x of tasks.filter((x) => x.kind === "affiliate" && missing.includes(x.type))) { x.state = "skip"; x.msg = "页面上没有这种订单类型"; }
              if (extra.length) {
                const tpl = tasks.find((x) => x.kind === "affiliate");
                const add = toTasks(w.st, [{ kind: "affiliate", from: tpl.from, to: tpl.to, month: tpl.month }], extra);
                tasks.push(...add); w.w.tasks.push(...add); all.push(...add);
              }
              if (extra.length || missing.length) out.warn(`${w.site} 页面上的订单类型是 ${got.join("、")}${extra.length ? `，加下 ${extra.join("、")}` : ""}${missing.length ? `，没有 ${missing.join("、")}` : ""}`);
              if (t.state === "skip") { out.line(`${head}  ${status.skip()}  ${c.dim(t.msg)}`); continue; }
            }
          }
          // 财务有 2 段以上要下：一起申请、一起等（负责人 12-17）；一起申请没成的段落下面再单独做一次
          if (t.kind === "finance" && !t.batched) {
            const fin = tasks.filter((x) => x.kind === "finance" && x.state === "todo");
            fin.forEach((x) => (x.batched = true));
            if (fin.length > 1) { await financeBatch(w, fin); financeOpened = false; if (t.done) continue; }
          }
          // 联盟有 2 种以上订单类型要下：一起申请、一起等（负责人 12-17）
          if (t.kind === "affiliate" && !t.batched && t.state === "todo") {
            const aff = tasks.filter((x) => x.kind === "affiliate" && x.state === "todo");
            aff.forEach((x) => (x.batched = true));
            if (aff.length > 1) { await affiliateBatch(w, aff); financeOpened = false; if (t.done) continue; }
          }
          out.line(head);
          t.state = "run"; t.t0 = Date.now();
          const t0 = t.t0;
          const fn = () => t.kind === "orders" ? exportOrders(w.page, { url: u.orders, from: t.from, to: t.to, target: t.target, waitMs, fallbackDir, log: note, max: ordersMax })
            : t.kind === "finance" ? exportFinance(w.page, { from: t.from, to: t.to, target: t.target, waitMs, fallbackDir, log: note })
              : exportAffiliate(w.page, { url: u.affiliate, type: t.type, from: t.from, to: t.to, target: t.target, waitMs, fallbackDir, log: note });
          try {
            if (await w.ensure()) financeOpened = false;
            if (t.kind === "finance" && !financeOpened) {
              try { await financeReady(w.page, { url: u.finance, log: note }); financeOpened = true; }
              catch (e) { throw new Error(`打开财务页失败：${e.message}`); }
            }
            let r;
            for (let attempt = 1; ; attempt++) {
              try { r = await fn(); break; }
              catch (e1) {
                if (attempt >= 3 || e1 instanceof TooManyOrdersError) throw e1;
                const m1 = String(e1.message).split("\n")[0];
                if (isPageClosed(e1)) { out.warn(`${w.site} 标签页被紫鸟关掉了，换个标签重做这个文件`); await w.ensure(); }
                else if (await humanGate(w.page, note)) note("验证过了，这个文件从头再做一次"); // 有滑动验证：等人处理完重做；等超时会直接报错
                else if (attempt === 1 && !/^等了 \d+ 分钟|一直没出现新文件/.test(m1)) note(`出错了（${m1}），重新打开页面再做一次`); // 等生成超时的不重做，免得再导出一遍 // 负责人 12-17：过了滑动验证后页面状态不对，重试即可
                else throw e1;
                if (t.kind === "finance") await financeReady(w.page, { url: u.finance, log: note });
              }
            }
            t.secs = Math.round((Date.now() - t0) / 1000);
            if (r.file) {
              t.state = "ok";
              if (r.file !== t.target) { t.file = path.basename(r.file); }
              t.msg = `${r.rows != null ? `${r.rows} 单 · ` : ""}${t.secs} 秒${r.via && r.via !== "下载事件" ? ` · 经${r.via}` : ""}`;
            } else { t.state = "skip"; t.msg = r.skipped; if (/0 单/.test(r.skipped || "")) markZero(t); }
            out.line(`    ${w.tag} ${t.state === "ok" ? status.ok() : status.skip()}  ${t.state === "ok" ? c.green(t.file) : c.dim(t.file)}  ${c.dim(t.msg)}`);
          } catch (e) {
            const parts = e instanceof TooManyOrdersError ? splitOrders(t, e.count) : null;
            if (parts) { // 换成拆好的几段，接着从第一段做
              const add = toTasks(w.st, parts.map((p) => ({ kind: "orders", ...p })), []);
              for (const list of [tasks, w.w.tasks, all]) list.splice(list.indexOf(t), 1, ...add);
              out.warn(`${w.site} 订单 ${e.message}，拆成 ${add.length} 个文件：${add.map((x) => x.file).join("、")}`);
              i--;
              continue;
            }
            const pic = await evidence(w.page, logDir, `export-${w.site}-${t.kind}`);
            t.state = "fail"; t.msg = String(e.message).split("\n")[0]; t.pic = pic;
            if (t.kind === "finance") financeOpened = false;
            out.line(`    ${w.tag} ${status.fail()}  ${c.red(t.file)}  ${c.red(t.msg)}`);
            if (pic) out.line(c.dim(`         截图 ${pic}`));
          }
        }
        // 财务新文件全部成功（含已存在跳过）后，删除旧的未满月文件（负责人 12-17：重叠的旧文件直接删除）
        const sup = w.kind === "finance" ? w.jobs.superseded || [] : [];
        if (sup.length) {
          const fin = tasks.filter((x) => x.kind === "finance");
          if (fin.every((x) => x.state === "ok" || x.state === "exists")) {
            const fresh = new Set(fin.map((x) => x.file)); // 结束日退了一天时，新文件可能跟旧文件同名，不能删
            for (const nm of sup) {
              if (fresh.has(nm)) continue;
              try { fs.unlinkSync(path.join(dirs.finance, nm)); deletions.push({ site: w.site, file: nm, ok: true }); out.line(`    ${w.tag} ${status.deleted()}  ${c.dim(nm)}`); }
              catch (e) { deletions.push({ site: w.site, file: nm, ok: false, msg: e.message }); out.line(`    ${w.tag} ${c.red("✗ 删除失败")}  ${nm}  ${c.red(e.message)}`); }
            }
          } else { for (const nm of sup) deletions.push({ site: w.site, file: nm, ok: null }); out.line(c.dim(`    ${w.site} 财务没有全部成功，旧文件先保留：${sup.join("、")}`)); }
        }
      }
    };
    const all1 = sema(parallelSet > 0 ? parallelSet : Infinity);
    // 同一店铺两个任务开始之间随机隔 lane_gap_sec 秒（负责人 12-17：操作要有随机性，避免滑动验证）
    const gap = async (G) => {
      const prev = G.startLock || Promise.resolve(); let done; G.startLock = new Promise((r) => (done = r));
      await prev;
      try { const ms = (G.lastStart || 0) + rnd(laneGap[0] * 1000, laneGap[1] * 1000) - Date.now(); if (ms > 0) await pause(ms); G.lastStart = Date.now(); }
      finally { done(); }
    };
    const closeTab = async (G, pg) => { // 做完的页签关掉，控制页签数；店铺窗口里只剩它一个时不关（免得把窗口关了）
      if (!pg || pg.isClosed() || G.borrowed.has(pg) || !G.context) return;
      if (G.context.pages().filter((p) => !p.isClosed()).length > 1) await pg.close().catch(() => {});
    };
    await Promise.all(lanes.map(async (L) => {
      const G = L.G;
      await G.sem.take(); await all1.take();
      try {
        await gap(G);
        await runLane(L);
      } catch (e) {
        for (const t of L.tasks) if (t.state === "run" || t.state === "todo") { t.state = "fail"; t.msg = String(e.message).split("\n")[0]; }
        out.warn(`${L.site} ${names[L.kind]} 出错：${String(e.message).split("\n")[0]}`);
      } finally {
        all1.give(); G.sem.give();
        await closeTab(G, L.page);
        if (--L.w.lanesLeft === 0) { await closeTab(G, L.w.spare); out.line(`    ${L.tag} ${c.bold("本站点完成")}`); }
        if (--G.left === 0) await G.close();
      }
    }));
    for (const G of groupList) await G.close();
  } catch (e) {
    siteFail.push({ site: "-", msg: e.message });
    out.line(c.red(`  出错：${e.message}`));
  }
  summary(all, siteFail, deletions, liveRowsAll?.());
  const gmvBad = wantGmv ? await runGmv() : 0; // 紫鸟还在自动化模式，web.js 不会重复开关
  await restore();
  const bad = all.filter((t) => t.state === "fail").length + siteFail.length + deletions.filter((d) => d.ok === false).length + (gmvBad ? 1 : 0);
  finish(bad ? 1 : 0);
}

function summary(all, siteFail, deletions, rows) {
  out.setFooter(null);
  for (const t of all) if (t.state === "run") { t.state = "fail"; t.msg ??= "没跑完（被中断）"; }
  printMatrix("汇总", rows || [...new Set(all.map((t) => t.site))].map((site) => ({ site, tasks: all.filter((t) => t.site === site) })));
  const okNew = all.filter((t) => t.state === "ok");
  if (okNew.length) { out.blank(); out.sub(c.green(`新下载 ${okNew.length} 个`)); for (const t of okNew) out.line(`    ${c.green(t.file)}  ${c.dim(t.msg || "")}`); }
  if (deletions.length) {
    out.blank(); out.sub("旧的未满月文件");
    for (const d of deletions) out.line(`    ${d.ok ? status.deleted() : d.ok === false ? c.red("✗ 删除失败") : status.kept()}  ${c.dim(d.file)}  ${c.dim(d.ok === null ? "财务没全部成功，先保留" : d.msg || "")}`);
  }
  const failed = all.filter((t) => t.state === "fail");
  if (failed.length || siteFail.length) {
    out.blank();
    out.sub(c.red("失败明细"));
    for (const f of siteFail) { out.line(`    ${c.red("✗")} ${c.bold(f.site)} 整个站点`); out.line(`      原因：${f.msg}`); }
    for (const t of failed) {
      out.line(`    ${c.red("✗")} ${c.bold(t.file)}  ${c.dim(`${t.site} ${names[t.kind]} ${t.from} ~ ${t.to}`)}`);
      out.line(`      原因：${t.msg}`);
      if (t.pic) out.line(c.dim(`      截图：${t.pic}`));
    }
    const sites = [...new Set([...failed.map((t) => t.site), ...siteFail.map((f) => f.site).filter((s) => s !== "-")])];
    const kinds = siteFail.length ? shopKinds : [...new Set(failed.map((t) => t.kind))];
    const extra = [opt("--parallel") && `--parallel ${opt("--parallel")}`, oFrom && `--from ${oFrom}`, oTo && `--to ${oTo}`, month && `--month ${month}`, fFrom && `--finance-from ${fFrom}`].filter(Boolean).join(" ");
    out.blank();
    out.sub("补跑命令（已下好的文件会自动跳过）");
    out.line(`    ${c.bold(c.yellow(`node export.mjs --site ${sites.join(",") || stores.map((s) => s.site).join(",")}${` --only ${kinds.join(",")}`}${extra ? ` ${extra}` : ""}`))}`);
  }
  out.blank();
  out.line(c.dim(`  日志：${logFile}`));
}
