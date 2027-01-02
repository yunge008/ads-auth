#!/usr/bin/env node
// 网页版：在紫鸟环境「TK广告-ECO」里打开 Ads Manager → GMV Max，逐个广告户下载整月 Creatives（Aggregated）导出表，
// 存到和接口版同一个「1. GMV MAX素材维度」文件夹；接口版文件也在时，自动出「对照」文件（负责人 2027-01-02：要网页下载，和接口对照）。
// 用法见 README.md。紫鸟打开 / 关闭沿用 review-crawler 的代码（只引用，不改它的文件）。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, previousMonth, monthRange, fileName, webFileName, compareFileName, outputDir, readJson, loadAccounts, selectSites, table } from "./lib/plan.js";
import { openDashboard, openCreatives, setMonthRange, exportAggregated, NoDataError, deepDump, mouseDownload } from "./lib/webui.js";
// 下载排队：几个站点并行时，从下载目录认领「最新文件」不能同时进行
let dlq = Promise.resolve();
const dlLock = (fn) => { const r = dlq.then(fn, fn); dlq = r.catch(() => {}); return r; };
import { readWebFile, compareFiles, WEB_TRUNCATE_ROWS } from "./lib/compare.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const rcDir = path.join(here, "..", "review-crawler");
const say = (s = "") => console.log(s);
const fail = (msg, code = 2) => { console.error(`\n错误：${msg}`); process.exit(code); };
const round2 = (n) => Math.round(n * 100) / 100;
const fmt = (n) => (n == null ? "" : Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

if (Number(process.versions.node.split(".")[0]) < 20) fail(`需要 Node.js 20 或更高，现在是 ${process.versions.node}`);
let args;
try { args = parseArgs(process.argv.slice(2), ["--keep-open"]); } catch (e) { fail(e.message); }
if (args.help) {
  say("用法：node web.js [--month 2026-12] [--site PH,SG] [--plan] [--force] [--keep-open] [--parallel 4]");
  say("  默认：上一个整月、全部站点同时跑（同一紫鸟环境的不同页签），已有网页文件跳过；--parallel 1 = 一个一个跑；--keep-open 跑完不关紫鸟环境");
  process.exit(0);
}

const cfgPath = path.resolve(args.config ?? path.join(rcDir, "config.json"));
let cfg, accounts, outDir, web;
try {
  cfg = readJson(cfgPath, "review-crawler 的 config.json");
  accounts = selectSites(loadAccounts(path.resolve(args.accounts ?? path.join(here, "accounts.json"))), args.sites);
  outDir = outputDir(cfg);
  web = readJson(path.join(here, "web.config.json"), "web.config.json");
} catch (e) { fail(e.message); }
const month = args.month ?? previousMonth();
const { startDate, endDate } = monthRange(month);
const noShop = accounts.filter((a) => !a.shop_id).map((a) => a.site);
if (noShop.length) fail(`accounts.json 里 ${noShop.join(", ")} 没填 shop_id`);
const urlOf = (a) => `https://ads.tiktok.com/i18n/gmv-max/dashboard?aadvid=${a.advertiser_id}&navigate_from=dashboard&oec_seller_id=${a.shop_id}&bc_id=${web.bc_id}`;
const existing = (a) => [".xlsx", ".csv"].map((x) => path.join(outDir, webFileName(a.site, startDate, endDate, a.advertiser_id, x))).find((f) => fs.existsSync(f));
const plans = accounts.map((a) => {
  const have = existing(a);
  return { ...a, url: urlOf(a), file: path.join(outDir, webFileName(a.site, startDate, endDate, a.advertiser_id)), have,
    apiFile: path.join(outDir, fileName(a.site, startDate, endDate, a.advertiser_id)),
    cmpFile: path.join(outDir, compareFileName(a.site, startDate, endDate, a.advertiser_id)),
    action: have ? (args.force ? "覆盖（--force）" : "跳过（已有文件）") : "下载" };
});

// 并行（负责人 2027-01-02：TK广告-ECO 里 11 个账号可以并行）：同一紫鸟环境开多个页签，点页面时轮流切到前面
const parallel = args.parallel ?? Math.max(1, Math.floor(Number(web.parallel ?? 11)) || 11);
const staggerMs = Math.max(0, Number(web.parallel_stagger_sec ?? 15)) * 1000;
say(`GMV Max 网页导出  ${month}（${startDate} ~ ${endDate}）　紫鸟环境：${web.ziniao_store}　最多 ${parallel} 个同时跑`);
say(`保存到：${outDir}`);
say("");
say(table(["站点", "广告户ID", "文件", "操作", "接口文件"], plans.map((p) => [p.site, p.advertiser_id, path.basename(p.file), p.action, fs.existsSync(p.apiFile) ? "有" : "无"])));
if (args.plan) {
  say("\n--plan：只列计划，没有打开紫鸟。页面地址：");
  for (const p of plans) say(`  ${p.site}  ${p.url}`);
  process.exit(0);
}
if (!fs.existsSync(path.dirname(outDir))) fail(`保存目录的上一级不存在：${path.dirname(outDir)}（检查 config.json 的 exports.orders_dir）`);
fs.mkdirSync(outDir, { recursive: true });

const todo = plans.filter((p) => !p.have || args.force);
const results = [];
const compareOne = async (p, file) => {
  try {
    const r = await compareFiles({ site: p.site, advertiserId: p.advertiser_id, startDate, endDate, webFile: file, apiFile: p.apiFile, outFile: p.cmpFile, fs, path });
    if (!r) return "无接口文件";
    if (r.missing?.length) say(`  ⚠ 网页文件缺列：${r.missing.join(", ")}`);
    return r.status;
  } catch (e) { return `对照失败：${e.message}`; }
};

for (const p of plans.filter((x) => !todo.includes(x))) {
  const r = { site: p.site, status: "已跳过", file: p.have };
  try { const w = await readWebFile(p.have); r.rows = w.rows.length; r.cost = round2(w.rows.reduce((s, x) => s + x.cost, 0)); r.gmv = round2(w.rows.reduce((s, x) => s + x.gross_revenue, 0)); } catch { /* 读不了就不显示 */ }
  r.cmp = await compareOne(p, p.have);
  results.push(r);
}

if (todo.length) {
  if (!fs.existsSync(path.join(rcDir, "node_modules", "playwright-core"))) fail(`review-crawler 没装依赖：在 ${rcDir} 里先运行 npm install`);
  const req = createRequire(path.join(rcDir, "package.json"));
  const { chromium } = req("playwright-core");
  const { ziniao } = await import(pathToFileURL(path.join(rcDir, "lib", "ziniao.js")).href);
  const ui = await import(pathToFileURL(path.join(rcDir, "lib", "exportUi.js")).href);
  const logDir = path.join(here, "logs");
  const zlog = (m) => say(`  紫鸟：${m}`);
  const zn = ziniao(cfg.ziniao || {});
  const waitMs = Math.max(5, Number(web.wait_min || 30)) * 60_000;
  ui.setHumanGate({ waitMs: Math.max(5, Number(web.captcha_wait_min || 30)) * 60_000, onStart: () => { process.stdout.write("\x07"); say(`  遇到滑动验证：请到紫鸟「${web.ziniao_store}」窗口手动拖完，过了会自动继续`); } });
  let closedNormal = false, browser = null, store = null;
  const pages = [];
  try {
    closedNormal = cfg.ziniao?.close_normal !== false ? await zn.closeNormal(zlog) : false;
    await zn.start(zlog);
    const list = await zn.list();
    store = list.find((s) => s.browserName === web.ziniao_store);
    if (!store) throw new Error(`紫鸟里没有叫「${web.ziniao_store}」的环境（有：${list.map((s) => s.browserName).slice(0, 30).join("、")}）`);
    zlog(`打开「${web.ziniao_store}」`);
    const port = await zn.open(store);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 60000 });
    const context = browser.contexts()[0] ?? (await browser.newContext());
    await new Promise((r) => setTimeout(r, 5000)); // 紫鸟刚打开时会自己开关启动页
    const n = Math.min(parallel, todo.length);
    ui.setTabMode(n > 1); // 多个页签时，点页面的步骤排队切到前台做
    const fg = (page, fn) => ui.front(page, fn);
    let broken = null, next = 0;
    const runOne = async (p, page) => {
      const r = { site: p.site, status: "", file: "" };
      results.push(r);
      const log = (m) => say(n > 1 ? `[${p.site}] ${String(m).trim()}` : m);
      say(`\n[${p.site}] ${p.name}（${p.advertiser_id}）开始`);
      const t0 = Date.now();
      try {
        await fg(page, async () => {
          await openDashboard(page, { url: p.url, advertiserId: p.advertiser_id, name: p.name, log });
          await ui.humanGate(page, log);
          await openCreatives(page, log);
          await setMonthRange(page, { startDate, endDate, log });
        });
        const got = await exportAggregated(page, {
          startDate, endDate, target: p.file, waitMs, log, gate: () => ui.humanGate(page, log), fg: (fn) => fg(page, fn),
          // 0102.902：轮到下载（排队 + 切到前台）之后才重新打开下拉、找记录，再点
          download: (pg, locate, target) => dlLock(() => fg(pg, async () => mouseDownload(pg, await locate(), target, { fallbackDir: cfg.exports?.browser_download_dir || "", log, timeoutMs: 120000 }))),
        });
        r.file = got.file;
        const w = await readWebFile(got.file);
        r.rows = w.rows.length;
        r.cost = round2(w.rows.reduce((s, x) => s + x.cost, 0));
        r.gmv = round2(w.rows.reduce((s, x) => s + x.gross_revenue, 0));
        r.status = r.rows >= WEB_TRUNCATE_ROWS ? "成功·截断" : r.rows === 0 ? "0 行" : "成功";
        log(`  已保存 ${path.basename(got.file)}（${r.rows} 行，${Math.round((Date.now() - t0) / 1000)} 秒，${got.via}）`);
        r.cmp = await compareOne(p, got.file);
        if (r.cmp !== "无接口文件") log(`  对照：${r.cmp} → ${path.basename(p.cmpFile)}`);
      } catch (e) {
        if (e instanceof NoDataError) { r.status = "0 行"; r.rows = 0; r.err = e.message; log(`  ${e.message}，不下载`); return; }
        r.status = "失败"; r.err = String(e.message).split("\n")[0];
        log(`  失败：${r.err}`);
        const shot = await ui.evidence(page, logDir, `gmvmax-${p.site}`).catch(() => null);
        if (shot) { log(`  截图：${shot}`); await deepDump(page, shot.replace(/\.png$/, ".deep.html"), fs); }
        if (/紫鸟|Target closed|has been closed/i.test(e.message)) broken = e.message;
      }
    };
    const worker = async (j) => {
      if (j) await new Promise((r) => setTimeout(r, staggerMs * j)); // 错开启动
      const page = await context.newPage();
      pages.push(page);
      while (!broken && next < todo.length) await runOne(todo[next++], page);
    };
    await Promise.all(Array.from({ length: n }, (_, j) => worker(j)));
  } catch (e) {
    say(`\n错误：${e.message}`);
    for (const p of todo) if (!results.some((r) => r.site === p.site)) results.push({ site: p.site, status: "未跑", err: e.message });
  } finally {
    for (const p of todo) if (!results.some((r) => r.site === p.site)) results.push({ site: p.site, status: "未跑", err: "前面出错中断" });
    for (const pg of pages) await pg.close().catch(() => {});
    await browser?.close().catch(() => {});
    if (store && !args.keepOpen) await zn.close(store);
    if (closedNormal && cfg.ziniao?.reopen_after !== false && !args.keepOpen) { await zn.exitWebdriver(zlog); zn.openNormal(zlog); }
  }
}

const order = new Map(plans.map((p, i) => [p.site, i]));
results.sort((a, b) => order.get(a.site) - order.get(b.site));
say("\n================ 结果 ================");
say(table(["站点", "行数", "花费", "GMV", "对照", "状态"], results.map((r) => [r.site, r.rows ?? "", fmt(r.cost), fmt(r.gmv), r.cmp ?? "", r.status]), new Set([1, 2, 3])));
say(`（网页导出超过 ${WEB_TRUNCATE_ROWS.toLocaleString()} 行会被截断，合计会比接口少，属正常；看对照文件里按 campaign 和按素材的差异）`);
const failed = results.filter((r) => r.status === "失败" || r.status === "未跑");
if (failed.length) {
  say("\n失败站点：");
  for (const r of failed) say(`  ${r.site}：${r.err ?? ""}`);
  say(`\n补跑命令：\n  gmvmax-web.bat --month ${month} --site ${failed.map((r) => r.site).join(",")}`);
}
process.exit(failed.length ? 1 : 0);
