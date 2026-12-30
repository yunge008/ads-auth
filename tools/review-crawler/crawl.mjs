#!/usr/bin/env node
// 评价自动采集：紫鸟（WebDriver 模式）打开各店铺 → Seller Center 评价页 → 接口直连翻页 → 入库「评论查看」。
// 用法见 README.md。常用：
//   node crawl.mjs --list-stores            列出紫鸟里的店铺名（填 config 用）
//   node crawl.mjs --site PH --learn-time   学评价时间字段（页面默认请求不带时间时，跑一次；手动在页面选日期并查询）
//   node crawl.mjs --site PH --dry-run      只采不入库，结果存 logs/
//   node crawl.mjs                          全部店铺：采集并入库（计划任务每天跑这个）
//   node crawl.mjs --site PH --from 2026-10-01 --to 2026-11-29   指定日期段（补历史）
//   node crawl.mjs --retry-failed           只补跑上一次定时全量运行失败的站点（补跑计划任务用；没有待补跑就直接退出，不动紫鸟）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { ziniao } from "./lib/ziniao.js";
import { crawlRange, learnTime, pageDay, prepareContext, settle, isPageClosed, CrawlError } from "./lib/crawl.js";
import { buildUpload } from "./lib/payload.js";
import { client, sendAlert } from "./lib/adsauth.js";
import { mergeRows, buildAlert } from "./lib/alert.js";
import { retryDueMinutes } from "./lib/retryTask.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const cfgPath = opt("--config") || path.join(here, "config.json");
if (!fs.existsSync(cfgPath)) { console.error(`缺少配置文件 ${cfgPath}：复制 config.example.json 为 config.json 后填写`); process.exit(2); }
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
const logDir = path.join(here, "logs");
fs.mkdirSync(logDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const logFile = path.join(logDir, `run-${stamp}.log`);
const log = (site, msg) => { const line = `${new Date().toLocaleString()} [${site}] ${msg}`; console.log(line); fs.appendFileSync(logFile, line + "\n"); };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const yymmdd = (s) => s.slice(2).replace(/-/g, "");

// 失败站点自动补跑（1211，负责人选）：定时全量运行结束后，把没成功的站点记到 logs/retry-pending.json；
// 补跑任务（install-task.ps1 建，默认主任务 3 小时后）运行 --retry-failed，只跑这些站点、只补一次。入库按日期段整段替换，补跑不会重复。
const retryFile = path.join(logDir, "retry-pending.json");
const retryMode = flag("--retry-failed");
const RETRY_MAX_AGE_H = 20; // 超过这个时间的待补跑记录作废（避免隔天补跑和当天主任务撞上）
let retrySites = null, retryInfo = "";
if (retryMode) {
  let pend = null;
  try { pend = JSON.parse(fs.readFileSync(retryFile, "utf8")); } catch { /* 没有待补跑 */ }
  const ageH = pend ? (Date.now() - Date.parse(pend.at)) / 3600_000 : NaN;
  try { fs.unlinkSync(retryFile); } catch { /* 无 */ } // 只补一次：读到就删
  if (pend?.sites?.length && ageH >= 0 && ageH <= RETRY_MAX_AGE_H) { retrySites = pend.sites; retryInfo = `补跑 ${pend.at} 那次失败的站点：${pend.sites.join("、")}`; }
  else console.log(pend ? `待补跑记录已超过 ${RETRY_MAX_AGE_H} 小时（${pend.at}），不补跑` : "没有待补跑的站点，直接退出");
}
// 本次是否「定时全量运行」：只有它会记待补跑（手动 --site / --from / --to、试跑、学字段、补跑本身都不记）
const fullRun = !retryMode && !opt("--site") && !opt("--from") && !opt("--to") && !flag("--dry-run") && !flag("--learn-time") && !flag("--list-stores") && !flag("--close-ziniao") && !flag("--open-ziniao");
const results = [];
const queueRetry = () => {
  const okSites = new Set(results.filter((r) => r.ok).map((r) => r.site));
  if (!fullRun) {
    // 手动补跑（如过完滑动验证后照飞书里的命令跑）成功的站点，从待补跑里划掉，免得定时补跑再关一次紫鸟重跑
    if (retryMode || !fs.existsSync(retryFile) || !okSites.size) return;
    try {
      const pend = JSON.parse(fs.readFileSync(retryFile, "utf8"));
      const left = (pend.sites || []).filter((s) => !okSites.has(s));
      if (left.length) fs.writeFileSync(retryFile, JSON.stringify({ ...pend, sites: left }, null, 1)); else fs.unlinkSync(retryFile);
      log("汇总", left.length ? `待补跑站点剩：${left.join("、")}` : "待补跑站点已全部跑成功，清掉补跑记录");
    } catch { /* 记录坏了就不动 */ }
    return;
  }
  const sites = (cfg.stores || []).filter((s) => s.enabled !== false).map((s) => String(s.site).toUpperCase()).filter((s) => !okSites.has(s));
  try {
    if (sites.length) { fs.writeFileSync(retryFile, JSON.stringify({ at: new Date().toISOString(), sites, log: logFile }, null, 1)); log("汇总", `已记下待补跑站点：${sites.join("、")}`); }
    else if (fs.existsSync(retryFile)) fs.unlinkSync(retryFile);
  } catch (e) { log("汇总", `记待补跑站点失败：${e.message}`); }
};

// 飞书提醒（1230，负责人 12-30：一晚只发一张）：定时全量有失败 → 结果记到 logs/alert-pending.json、先不发，等补跑任务跑完合并成一张卡片；
// 补跑后全部成功 → 不发。补跑任务没建 / 已停用 → 当场发。发成功才删记录：补跑中途被杀、没启动的，下一次定时运行开头补发。
const alertFile = path.join(logDir, "alert-pending.json");
const readAlert = () => { try { const a = JSON.parse(fs.readFileSync(alertFile, "utf8")); return Array.isArray(a?.rows) ? a : null; } catch { return null; } };
const dropAlert = () => { try { fs.unlinkSync(alertFile); } catch { /* 无 */ } };
const saveAlert = (a) => { try { fs.writeFileSync(alertFile, JSON.stringify(a, null, 1)); return true; } catch (e) { log("汇总", `记待发提醒失败：${e.message}`); return false; } };
const send = async (a) => {
  const d = new Date(a.at), msg = buildAlert(a.rows, `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
  if (!msg) return true;
  const ok = await sendAlert(cfg.feishu_webhook, msg);
  log("汇总", ok ? "已发飞书提醒" : "飞书提醒发送失败，下次定时运行时补发");
  return ok;
};
let reported = false;
/** 汇报本次结果；startErr = 紫鸟没起来，本次该跑的站点全算失败。 */
const report = async (startErr) => {
  if (reported || flag("--dry-run") || flag("--learn-time") || flag("--list-stores")) return;
  reported = true;
  const enabled = (cfg.stores || []).filter((s) => s.enabled !== false).map((s) => String(s.site).toUpperCase());
  const want = retrySites ?? (opt("--site") ? opt("--site").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean) : enabled);
  const done = new Set(results.map((r) => r.site));
  const prev = fullRun ? null : readAlert();
  // 没跑到的站点（整次超时）：补跑时保留首跑的原因，不改成「未跑到」
  const known = new Set(startErr ? [] : (prev?.rows || []).map((r) => r.site));
  const mine = mergeRows([], [...results, ...want.filter((s) => !done.has(s) && !known.has(s)).map((site) => ({ site, ok: false, msg: startErr ? `启动失败：${startErr}` : "未跑到：整次运行超时" }))]);
  const cur = prev ? { at: prev.at, rows: mergeRows(prev.rows, mine) } : { at: new Date().toISOString(), rows: mine };
  if (fullRun && mine.some((r) => !r.ok)) {
    const due = cfg.feishu_webhook && fs.existsSync(retryFile) ? await retryDueMinutes() : null;
    if (due != null && due <= RETRY_MAX_AGE_H * 60 && saveAlert(cur)) { log("汇总", `补跑任务 ${due} 分钟后运行，飞书提醒等它跑完一起发`); return; }
  }
  if (!fullRun && !retryMode && prev) {
    // 手动重跑、补跑任务还没跑：更新待发记录，全好了就不用发
    if (cur.rows.every((r) => r.ok)) dropAlert(); else saveAlert(cur);
    if (fs.existsSync(retryFile)) return;
  }
  if (await send(cur)) dropAlert(); else saveAlert(cur);
};
// 上一次的提醒还没发出去（补跑没启动、中途被杀、发送失败）：现在补发
if (fullRun || (retryMode && !retrySites)) {
  const left = readAlert();
  if (left && await send(left)) dropAlert();
}

// 结束：设退出码让 Node 自然退出（Windows 上直接 process.exit 偶发 UV_HANDLE_CLOSING 断言）；10 秒后仍未退出再强制退出
const finish = (code) => { process.exitCode = code; setTimeout(() => process.exit(code), 10000).unref(); };
// 整次运行硬上限（1203：负责人发现 cmd 窗口卡住无反应）：超过就重开紫鸟并强制退出，nightly.bat 随之关窗口
const totalLimitMin = Math.max(10, Number(cfg.total_timeout_min || 90));
setTimeout(async () => {
  log("汇总", `超过 ${totalLimitMin} 分钟仍未结束，强制退出`);
  queueRetry();
  await report().catch(() => {});
  await Promise.race([restore().catch(() => {}), new Promise((r) => setTimeout(r, 30_000))]);
  process.exit(1);
}, totalLimitMin * 60_000).unref();
const zn = ziniao(cfg.ziniao);
const zlog = (m) => log("紫鸟", m);
let closedNormal = false, zStores = [];
// 跑完（含中途出错）：退出自动化模式的紫鸟，重新打开普通模式（只在本次关过普通模式时；config.ziniao.reopen_after=false 或 --keep-open 不重开）
// --reopen（nightly.bat 用，负责人 2026-12-03）：不管跑之前紫鸟开没开，跑完都打开普通模式的紫鸟
let restored = false;
const restore = async () => {
  if (restored || (!closedNormal && !flag("--reopen")) || cfg.ziniao.reopen_after === false || flag("--keep-open")) return;
  restored = true;
  closedNormal = false;
  await zn.exitWebdriver(zlog);
  zn.openNormal(zlog);
};

if (retryMode && !retrySites) {
  finish(0); // 没有待补跑：不关、不开紫鸟
} else if (flag("--close-ziniao")) {
  // 单独关紫鸟（任务计划程序「X 点关」）：普通模式或自动化模式都关
  if (!(await zn.running())) zlog("紫鸟没有在运行");
  else if (!(await zn.closeNormal(zlog))) await zn.exitWebdriver(zlog);
  finish(0);
} else if (flag("--open-ziniao")) {
  // 单独开紫鸟（任务计划程序「X 点开」）
  if (await zn.running()) zlog("紫鸟已在运行"); else zn.openNormal(zlog);
  finish(0);
} else {
  try {
    // 普通模式的紫鸟开着时先关掉（config.ziniao.close_normal=false 可关闭此行为）
    closedNormal = cfg.ziniao.close_normal !== false ? await zn.closeNormal(zlog) : false;
    await zn.start(zlog);
    zStores = await zn.list();
    if (flag("--list-stores")) {
      for (const s of zStores) console.log(`${s.browserName}\t(id ${s.browserId ?? ""})`);
      await restore();
      finish(0);
    } else await main();
  } catch (e) {
    log("汇总", `失败：${e.message}`);
    queueRetry();
    await report(e.message);
    await restore();
    finish(1);
  }
}

async function main() {

if (retrySites) log("补跑", retryInfo);
const sites = (retrySites ? retrySites.join(",") : opt("--site") || "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
// 不带 --site：跑全部 "enabled" 不为 false 的店铺（计划任务用）；带 --site：只跑点名的站点，不管 enabled
const stores = (cfg.stores || []).filter((s) => (sites.length ? sites.includes(String(s.site).toUpperCase()) : s.enabled !== false));
if (!stores.length) { await restore(); console.error(sites.length ? `config.stores 里没有站点 ${sites.join("、")}（看 "site" 是否写对）` : "config.stores 里没有启用的店铺（都写了 \"enabled\": false）"); return finish(2); }
const learnFile = path.join(here, "time-fields.json");
const learned = fs.existsSync(learnFile) ? JSON.parse(fs.readFileSync(learnFile, "utf8")) : {};
const learnMode = flag("--learn-time");
const dry = flag("--dry-run") || learnMode;
const api = dry ? null : client(cfg.ads_auth);
const meta = api ? await api.meta() : null;
// 回看天数：负责人 2026-12-02 定至少 60 天（尽量覆盖买家改评论，见「修改记录」）；config 里写小于 60 也按 60；手动 --days 不受限
const lookback = Number(opt("--days") || Math.max(60, Number(cfg.lookback_days) || 0));
const maxCatchUp = Number(cfg.max_catch_up_days || 120);
const MAX_RETRY = Math.max(0, Number(cfg.site_retries ?? 3)); // 入库失败重试次数（config.site_retries，默认 3；不重新采集）
const CRAWL_RETRY = Math.max(0, Number(cfg.crawl_retries ?? 1)); // 采集失败重新采集次数（config.crawl_retries，默认 1；多翻页易触发验证码）。1211 补回：1203 313155b 改 lag 时误删这两行，12-10 PH 重试分支报 CRAWL_RETRY is not defined 整批退出
// 截止日 = 页面时区今天往前 lag 天，默认 0 = 抓到最新（负责人 2026-12-03：凌晨跑也直接抓到当天，留言、订单、图片尽量全）。
// 最近两天评价页还没出全的问题改由服务端处理：星级只认到「北京今天 − 2 天」，之后用接口快照补（reviews upload_end）。
const lagDays = Math.max(0, Number(opt("--lag") ?? cfg.lag_days ?? 0));

// 正式运行（非试跑、非学习）时，每个站点的结果写入系统「紫鸟爬取记录」
const record = (site, ok, extra) => (api ? api.log({ shop_key: site, ok, ...extra }) : null);
// 同一个紫鸟店铺（环境）下的多个站点：只打开一次紫鸟，同一个标签页依次打开各站点评价页，全部跑完再关（负责人 2026-12-01）
const groups = [];
for (const st of stores) {
  const g = groups.find((x) => x.name === st.ziniao_store);
  if (g) g.stores.push(st); else groups.push({ name: st.ziniao_store, stores: [st] });
}
for (const g of groups) {
  const tag = g.stores.map((s) => String(s.site).toUpperCase()).join("/");
  const zs = zStores.find((x) => x.browserName === g.name);
  if (!zs) {
    for (const st of g.stores) { results.push({ site: String(st.site).toUpperCase(), ok: false, msg: `紫鸟里找不到店铺「${g.name}」（用 --list-stores 看准确名称）` }); await record(results.at(-1).site, false, { msg: results.at(-1).msg }); }
    log(tag, results.at(-1).msg);
    continue;
  }
  let page = null, browser = null, context = null;
  const openStore = async () => {
    const port = await zn.open(zs);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 60000 });
    context = browser.contexts()[0] ?? (await browser.newContext());
    await prepareContext(context);
  };
  // 采集失败重来：关掉这个紫鸟店铺窗口再重开（负责人 2026-12-03：不要在同一个窗口里再开标签）
  const reopenStore = async (site) => {
    log(site, `关闭紫鸟店铺「${g.name}」窗口，重新打开后从头采集`);
    if (browser) await browser.close().catch(() => {});
    browser = null; context = null; page = null;
    await zn.close(zs);
    await new Promise((res) => setTimeout(res, 5000));
    await openStore();
  };
  try {
    log(tag, `打开紫鸟店铺「${g.name}」（${g.stores.length} 个站点）`);
    await openStore();
  } catch (e) {
    for (const st of g.stores) { results.push({ site: String(st.site).toUpperCase(), ok: false, msg: `打开紫鸟店铺失败：${e.message}` }); await record(results.at(-1).site, false, { msg: results.at(-1).msg }); }
    log(tag, results.at(-1).msg);
    if (!flag("--keep-open")) await zn.close(zs);
    if (browser) await browser.close().catch(() => {});
    continue;
  }
  for (const [si, st] of g.stores.entries()) {
    const site = String(st.site).toUpperCase();
    // 同一店铺换下一个站点前随机歇一会儿（1211，少触发滑动验证；config.site_gap_sec，默认 20～60 秒）
    if (si > 0 && context) {
      const [a, b] = Array.isArray(cfg.site_gap_sec) ? cfg.site_gap_sec : [20, 60];
      const ms = Math.round((Number(a) + Math.random() * Math.max(0, Number(b) - Number(a))) * 1000);
      log(site, `等 ${Math.round(ms / 1000)} 秒再开始（放慢节奏）`);
      await new Promise((res) => setTimeout(res, ms));
    }
    // 重试分两种（负责人 2026-12-03）：已采到数据、只是入库（回传）失败 → 只重试入库，最多 MAX_RETRY 次，不重新翻页（翻页多了会触发风控验证码）；
    // 采集本身失败 → 重新采集最多 CRAWL_RETRY 次
    if (!context) { // 前一个站点重开店铺窗口失败
      results.push({ site, ok: false, msg: `紫鸟店铺「${g.name}」窗口重开失败，本站点未跑` });
      log(site, results.at(-1).msg);
      await record(site, false, { msg: results.at(-1).msg });
      continue;
    }
    let cached = null, crawlFails = 0, uploadFails = 0;
    // 兜底（1211）：脚本自身的意外错误（如 12-10 PH 重试分支里 CRAWL_RETRY 未定义）只记本站点失败，接着跑下一个站点，不拖停整批
    try {
      for (let attempt = 1; ; attempt++) {
        let from = null, to = null, got = null;
        // aborted：本次已判超时 → 后台还在跑的旧采集不再重试/打日志（12-04 MX-NE 超时后旧采集仍在后台跑）；last：最近一次采集进度时间
        let aborted = false, last = Date.now();
        try {
          // 取标签（负责人 2026-12-01：直接开新标签，不用先等）：
          //   第 1 次直接新开；被紫鸟关掉 → 第 2 次等紫鸟标签稳定后再新开；仍被关 → 第 3 次借用紫鸟自己的主标签
          const pick = async (attempt) => {
            if (attempt >= 2) await settle(context, { log: (m) => log(site, m) });
            let pg;
            if (attempt < 3) pg = await context.newPage();
            else {
              const open = context.pages().filter((p) => !p.isClosed());
              pg = open.find((p) => /^https?:/.test(p.url())) || open[0] || await context.newPage();
              log(site, `借用紫鸟标签：${pg.url().split("?")[0] || "空白页"}`);
            }
            await pg.bringToFront().catch(() => {});
            return pg;
          };
          // 同组站点共用同一个标签：上一个站点留下的标签还在就直接用（只换评价页地址）
          const withPage = async (fn) => {
            for (let i = 1; ; i++) {
              if (!page || page.isClosed()) page = await pick(i);
              try { return await fn(page); }
              catch (e) {
                if (aborted || !isPageClosed(e) || i >= 3) throw e;
                log(site, `评价页标签被紫鸟关闭，换一种方式重来（第 ${i} 次）`);
                page = null;
              }
            }
          };
          if (learnMode) {
            const lt = await withPage((pg) => learnTime(pg, { url: st.url, log: (m) => log(site, m) }));
            learned[lt.endpoint] = { ...lt, site, learnedAt: new Date().toISOString() };
            fs.writeFileSync(learnFile, JSON.stringify(learned, null, 1));
            results.push({ site, ok: true, msg: `已学到时间字段 ${lt.keys}（${lt.unit}）${lt.extras.length ? `，另有新增筛选键 ${lt.extras.map((e) => (e.key ? e.key + "." : "") + e.sub.join(".")).join("、")}` : ""}；保存在 time-fields.json` });
            log(site, results.at(-1).msg);
            break;
          }
          let r, p, summary, out;
          if (cached) {
            ({ from, to, r, p, summary, out } = cached);
            log(site, `已有采集数据（${summary}），只重试入库`);
          } else {
            // 日期段：默认 = 页面时区今天（lag_days=0）往前 lookback 天；系统里抓取覆盖（crawl_until）更早时自动补齐中间缺的天（最多 maxCatchUp 天）
            to = opt("--to") || await withPage((pg) => pageDay(pg, -lagDays));
            from = opt("--from") || addDays(to, -(lookback - 1));
            const shopMeta = meta?.shops?.find((s) => s.shop_key === site);
            const cu = shopMeta?.texts_until ?? shopMeta?.crawl_until; // 留言覆盖至（1202.453：有接口的站点 crawl_until 固定为接口起点，不能拿来续采）
            if (!opt("--from") && cu && addDays(cu, 1) < from) from = [addDays(cu, 1), addDays(to, -(maxCatchUp - 1))].sort().reverse()[0];
            if (!DATE.test(from) || !DATE.test(to) || from > to) throw new CrawlError(`日期段无效：${from} ~ ${to}`);
            log(site, `采集 ${from} ~ ${to}${cu ? `（系统抓取覆盖至 ${cu}）` : ""}`);
            // 超时两道（1204）：① 连续 stall_min 分钟（默认 3）没有任何采集进度 → 判卡住（12-02 MX-AR、12-04 MX-NE/MX-SJ 都卡在接口直连试探）；
            //               ② 整站超过 site_timeout_min 分钟（默认 10）
            const siteTimeoutMs = Math.max(1, Number(cfg.site_timeout_min || 10)) * 60_000;
            const stallMs = Math.max(1, Number(cfg.stall_min || 3)) * 60_000;
            const t0 = Date.now(); last = t0;
            let timer;
            r = await Promise.race([withPage((pg) => crawlRange(pg, { url: st.url, from, to, pageSize: cfg.page_size || 100, delayMs: cfg.delay_ms ?? 800, jitter: cfg.delay_jitter ?? 1, restEvery: cfg.rest_every ?? 25, restSec: cfg.rest_sec ?? [8, 20], reloadEvery: cfg.reload_every ?? 50, learned, log: (m) => { if (aborted) return; last = Date.now(); log(site, m); } })),
              new Promise((_, rej) => {
                timer = setInterval(() => {
                  if (Date.now() - last > stallMs) { aborted = true; rej(new CrawlError(`连续 ${stallMs / 60_000} 分钟没有采集进度（页面或接口无响应）`)); }
                  else if (Date.now() - t0 > siteTimeoutMs) { aborted = true; rej(new CrawlError(`超过 ${siteTimeoutMs / 60_000} 分钟未完成`)); }
                }, 5000);
              }),
            ]).finally(() => clearInterval(timer));
            // 评价页时区（紫鸟店铺浏览器按店铺所在地设置）：评论时间就是这个时区；逐日星级换算成新加坡日期入库
            const tzMin = await withPage((pg) => pg.evaluate(() => -new Date().getTimezoneOffset())).catch(() => 480);
            p = buildUpload(r.rows, { shop_key: site, from, to, tzMin, file: `${site} ${yymmdd(from)}-${yymmdd(to)}（自动采集）` });
            if (tzMin !== 480) log(site, `评价页时区 UTC${tzMin >= 0 ? "+" : "-"}${Math.abs(tzMin / 60)}，逐日条数按新加坡日期 ${p.range_from} ~ ${p.range_to} 入库`);
            got = { rows: p.rows_in_range, texts: p.texts.length };
            out = path.join(logDir, `${site} ${from}_${to}.json`);
            fs.writeFileSync(out, JSON.stringify({ info: r.info, complete: r.complete, rows: r.rows }, null, 1));
            summary = `采到 ${r.rows.length} 条（日期段内 ${p.rows_in_range}、段外 ${p.out_of_range}、无效 ${p.bad}），留言 ${p.texts.length}，商品 ${p.products}，翻页 ${r.info.pages}`;
            log(site, summary);
            if (!r.complete) throw new CrawlError(`采集不完整，未入库：${summary}`);
            if (p.rows_in_range === 0 && r.rows.length > 0) throw new CrawlError(`采到的评价全部不在 ${from} ~ ${to} 内（可能时间字段不是评价时间），未入库`);
            cached = { from, to, r, p, summary, out }; // 采集完整才缓存；之后失败只重试入库
          }
          got = { rows: p.rows_in_range, texts: p.texts.length };
          if (dry) { results.push({ site, ok: true, tries: attempt, from, to, ...got, msg: `[试跑，未入库] ${summary}；明细 ${out}` }); }
          else {
            const end = await api.upload(p);
            results.push({ site, ok: true, tries: attempt, from, to, ...got, msg: `已入库 ${from} ~ ${to}：${summary}；抓取覆盖 ${end.crawl_from} ~ ${end.crawl_until}` });
            await record(site, true, { rows_in_range: p.rows_in_range, rows_total: r.rows.length, texts: p.texts.length, products: p.products, range_from: from, range_to: to });
          }
          log(site, results.at(-1).msg);
          break;
        } catch (e) {
          let msg = e.message;
          // 采集失败（不论是否超时）都看一眼有没有滑动验证（1211：飞书里要给出「过完验证后重跑」的命令，得分清是不是验证导致）
          if (!cached && !learnMode && context) {
            // 超时先看是不是滑动验证码（负责人 2026-12-02：12-02 MX-AR 卡在滑动验证码）：检查本店铺所有标签页
            // 只认「看得见」的验证码弹层：TikTok 页面常驻的安全脚本元素（secsdk）不算（12-04 MX-NE/MX-SJ 误判为验证码，重来即成功）
            const hasCaptcha = async (pg) => Promise.race([new Promise((r) => setTimeout(() => r(false), 5000)), pg.evaluate(() => {
              const vis = (el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 60 && b.height > 60 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.1; };
              const els = [...document.querySelectorAll('[id*="captcha" i], [class*="captcha" i], iframe[src*="captcha" i], iframe[src*="verify" i]')];
              const t = (document.body?.innerText || "").slice(0, 20000);
              return els.some(vis) || /drag the (slider|puzzle)|slide to (verify|complete)|desliza para|arrastra la|拖动滑块|滑动验证/i.test(t);
            }).catch(() => false)]);
            let captcha = false;
            for (const pg of context.pages()) if (!pg.isClosed() && await hasCaptcha(pg).catch(() => false)) { captcha = true; break; }
            if (captcha) msg = `遇到滑动验证码，跳过本站点（原错误：${String(e.message).slice(0, 80)}）`;
          }
          // 超时后原页面可能还卡在页面内请求：关掉，同组下一个站点重新开标签
          if (aborted && page) { await page.close().catch(() => {}); page = null; }
          // 每个站点失败后重试 3 次（负责人 2026-12-03）；滑动验证码、日期段无效、学字段模式不重试
          const upFail = !!cached; // 采集已完成 → 失败在入库
          if (upFail) uploadFails++; else crawlFails++;
          const retry = !learnMode && !/滑动验证码|日期段无效/.test(msg) && (upFail ? uploadFails <= MAX_RETRY : crawlFails <= CRAWL_RETRY);
          if (retry) {
            const n = upFail ? uploadFails : crawlFails, max = upFail ? MAX_RETRY : CRAWL_RETRY;
            log(site, `${upFail ? "入库" : "采集"}失败：${msg}；${10 * n} 秒后第 ${n}/${max} 次重试${upFail ? "（只重试入库）" : "（重新采集）"}`);
            await new Promise((res) => setTimeout(res, 10_000 * n));
            if (upFail) continue;
            try { await reopenStore(site); continue; }
            catch (e2) { msg = `${msg}；重开紫鸟店铺失败：${e2.message}`; }
          }
          msg = `${upFail ? "入库失败（已采到数据，日志里有明细 json）" : "采集失败"}：${msg}`;
          results.push({ site, ok: false, tries: attempt, from, to, ...(got ?? {}), msg });
          log(site, `失败：${msg}`);
          if (!learnMode) await record(site, false, { msg, range_from: from, range_to: to });
          break; // 最终失败：结束本站点（1204 修：原来漏了 break，失败后又在同一窗口重跑，汇总里一站两行，且一直失败会无限重跑）
        }
      }
    } catch (e) {
      const msg = `脚本内部错误：${e?.message || e}`;
      results.push({ site, ok: false, msg });
      log(site, `失败：${msg}`);
      if (!learnMode) { try { await record(site, false, { msg }); } catch {} }
    }
  }
  // 不单独关标签：关店铺（stopBrowser）时一起关；--keep-open 时留着方便查看
  if (!flag("--keep-open")) await zn.close(zs);
  if (browser) await browser.close().catch(() => {});
}

const failed = results.filter((r) => !r.ok);
log("汇总", `成功 ${results.length - failed.length}，失败 ${failed.length}`);
// 汇总表（负责人 2026-12-03：失败的站点一眼看出来）：各列右对齐，中文按 2 个字符宽
{
  const w = (t) => [...String(t)].reduce((n, c) => n + (/[\u2E80-\uFFEF]/.test(c) ? 2 : 1), 0);
  const days = (a, b) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 86400_000) + 1 : null);
  const head = ["站点", "结果", "次数", "评论数", "留言", "回溯天数", "日期段"];
  const rows = results.map((r) => [r.site, r.ok ? "成功" : "失败", r.tries ?? 1, r.rows ?? "-", r.texts ?? "-", days(r.from, r.to) ?? "-", r.from && r.to ? `${r.from} ~ ${r.to}` : "-"]);
  const widths = head.map((h, i) => Math.max(w(h), ...rows.map((x) => w(x[i]))));
  const line = (cells) => cells.map((c, i) => " ".repeat(widths[i] - w(c)) + c).join("  ");
  log("汇总", "\n" + [line(head), line(widths.map((n) => "-".repeat(n))), ...rows.map(line)].join("\n"));
  for (const f of failed) log("汇总", `失败 ${f.site}：${f.msg}`);
}
queueRetry();
await report();
await restore();
finish(failed.length ? 1 : 0);
}
