#!/usr/bin/env node
// 手动批量下载报表（负责人 12-17）：紫鸟按店铺顺序打开各站点，依次下载
//   1. 订单表：本年 1 月 1 日起（站点可设 orders_from，如 PH 2026-08-01）到今天，订单创建时间筛选后导出 Excel
//   2. 财务表：看 finance_dir 里已有的「{站点} 财务 yymmdd-yymmdd.xlsx」，从缺的整月开始，2～3 个整月一个文件（一次最多 90 天）+ 本月 1 日至今一个文件
//   3. 联盟订单：上一个整月，「订单类型」里每种各一个文件（达人订单 / 联盟服务商订单）
// 只手动运行，不进计划任务（nightly.bat / install-task.ps1 / scheduler.mjs 都不调用它）。
// 用法见 README.md「手动批量下载订单 / 财务 / 联盟订单」。常用：
//   node export.mjs --plan                      只列出每个站点要下载哪些文件，不打开紫鸟
//   node export.mjs --site MY                   只跑 MY
//   node export.mjs --site MY,PH --only finance 只下财务表
//   node export.mjs --from 2026-03-01 --to 2026-11-30   订单表指定日期段
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { ziniao } from "./lib/ziniao.js";
import { pageDay, settle, isPageClosed } from "./lib/crawl.js";
import { DATE, financePlan, ordersRange, lastMonth, ordersName, financeName, affiliateName } from "./lib/exportPlan.js";
import { exportOrders, financeReady, exportFinance, affiliateTypes, exportAffiliate, evidence } from "./lib/exportUi.js";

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
const log = (site, msg) => { const line = `${new Date().toLocaleString()} [${site}] ${msg}`; console.log(line); fs.appendFileSync(logFile, line + "\n"); };
const finish = (code) => { process.exitCode = code; setTimeout(() => process.exit(code), 10000).unref(); };
const localDay = () => { const d = new Date(), p = (x) => String(x).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

// ── 参数
const KINDS = ["orders", "finance", "affiliate"];
const only = (opt("--only") || KINDS.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
for (const k of only) if (!KINDS.includes(k)) { console.error(`--only 只能是 ${KINDS.join(" / ")}，收到 ${k}`); process.exit(2); }
const oFrom = opt("--from"), oTo = opt("--to"), fFrom = opt("--finance-from"), month = opt("--month");
for (const [n, v] of [["--from", oFrom], ["--to", oTo], ["--finance-from", fFrom]]) if (v && !DATE.test(v)) { console.error(`${n} 要写成 YYYY-MM-DD，收到 ${v}`); process.exit(2); }
if (month && !/^\d{4}-\d{2}$/.test(month)) { console.error(`--month 要写成 YYYY-MM，收到 ${month}`); process.exit(2); }
const force = flag("--force"), planOnly = flag("--plan");
const dirs = { orders: ex.orders_dir, finance: ex.finance_dir, affiliate: ex.affiliate_dir };
for (const k of only) if (!dirs[k]) { console.error(`config.json 的 "exports" 里没填 ${k}_dir（${k === "orders" ? "订单" : k === "finance" ? "财务" : "联盟订单"}表存放目录）`); process.exit(2); }
const waitMs = Math.max(1, Number(ex.wait_min || 15)) * 60_000;
const fallbackDir = ex.browser_download_dir || null;

// ── 店铺（顺序 = config.stores 的顺序）。不带 --site：店铺写了 "export": true/false 就按它，没写就跟评价采集的 "enabled" 一样；带 --site 只跑点名的
const sitesArg = (opt("--site") || "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
const stores = (cfg.stores || []).filter((s) => (sitesArg.length ? sitesArg.includes(String(s.site).toUpperCase()) : (s.export ?? s.enabled !== false) !== false));
if (!stores.length) { console.error(sitesArg.length ? `config.stores 里没有站点 ${sitesArg.join("、")}` : "config.stores 里没有要下载的店铺"); process.exit(2); }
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
const names = { orders: "订单", finance: "财务", affiliate: "联盟" };

if (planOnly) {
  const today = oTo && oTo > localDay() ? oTo : localDay();
  console.log(`按本机日期 ${today} 计算（真跑时按各店铺页面时区的今天）：`);
  for (const st of stores) {
    const site = String(st.site).toUpperCase();
    let jobs;
    try { jobs = plan(st, today); } catch (e) { console.log(`[${site}] ${e.message}`); continue; }
    if (jobs.finInfo) console.log(`[${site}] ${jobs.finInfo}`);
    for (const n of jobs.superseded || []) console.log(`[${site}] 财务新文件全部下载成功后删除旧截断文件：${n}`);
    for (const j of jobs) {
      const t = j.kind === "affiliate" ? `${path.join(dirs.affiliate, affiliateName(site, j.month, "{订单类型}"))}${urls(st).affiliate ? "" : "（⚠️ 没填 affiliate_url，会跳过）"}` : `${j.target}${fs.existsSync(j.target) && !force ? "（已存在，跳过）" : ""}`;
      console.log(`[${site}] ${names[j.kind]} ${j.from} ~ ${j.to} → ${t}`);
    }
  }
  finish(0);
} else {
  await run();
}

async function run() {
  const zn = ziniao(cfg.ziniao);
  const zlog = (m) => log("紫鸟", m);
  let closedNormal = false, restored = false;
  const restore = async () => {
    if (restored || (!closedNormal && !flag("--reopen")) || cfg.ziniao.reopen_after === false || flag("--keep-open")) return;
    restored = true;
    await zn.exitWebdriver(zlog);
    zn.openNormal(zlog);
  };
  const limitMin = Math.max(10, Number(ex.total_timeout_min || 240));
  setTimeout(async () => { log("汇总", `超过 ${limitMin} 分钟仍未结束，强制退出`); await Promise.race([restore().catch(() => {}), new Promise((r) => setTimeout(r, 30_000))]); process.exit(1); }, limitMin * 60_000).unref();
  const results = [];
  try {
    closedNormal = cfg.ziniao.close_normal !== false ? await zn.closeNormal(zlog) : false;
    await zn.start(zlog);
    const zStores = await zn.list();
    const groups = [];
    for (const st of stores) { const g = groups.find((x) => x.name === st.ziniao_store); if (g) g.stores.push(st); else groups.push({ name: st.ziniao_store, stores: [st] }); }
    for (const g of groups) {
      const zs = zStores.find((x) => x.browserName === g.name);
      if (!zs) { for (const st of g.stores) results.push({ site: String(st.site).toUpperCase(), kind: "-", ok: false, msg: `紫鸟里找不到店铺「${g.name}」（node crawl.mjs --list-stores 看准确名称）` }); log(g.name, results.at(-1).msg); continue; }
      let browser = null, page = null;
      // 紫鸟打开店铺后会自己开关标签页（启动页、IP 检测页），刚新开的标签可能马上被关（12-17 MY 实测）。
      // 取标签和评价采集同一套：①直接新开 ②等紫鸟标签稳定 8 秒再新开 ③借用紫鸟自己的标签；浏览器断开才重开店铺
      let context = null;
      const connect = async () => {
        if (browser) await browser.close().catch(() => {});
        const port = await zn.open(zs);
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 60000 });
        context = browser.contexts()[0] ?? (await browser.newContext());
        page = null;
      };
      const pickPage = async (slog) => {
        for (let i = 1; i <= 3; i++) {
          if (i >= 2) await settle(context, { log: slog });
          let pg;
          if (i < 3) pg = await context.newPage().catch(() => null);
          else {
            const open = context.pages().filter((p) => !p.isClosed());
            pg = open.find((p) => /^https?:/.test(p.url())) || open[0] || await context.newPage().catch(() => null);
            if (pg) slog(`借用紫鸟自己的标签：${pg.url().split("?")[0] || "空白页"}`);
          }
          if (!pg) continue;
          await pg.bringToFront().catch(() => {});
          await new Promise((r) => setTimeout(r, 3000));
          if (!pg.isClosed()) return pg;
          slog(`新开的标签被紫鸟关掉了（第 ${i} 次），换一种方式再取`);
        }
        throw new Error("店铺窗口里取不到可用的标签页（新开的标签都被紫鸟关掉）");
      };
      const ensurePage = async (slog) => {
        if (page && !page.isClosed() && browser?.isConnected()) return false;
        if (!browser?.isConnected()) { slog("店铺窗口断开了，重新打开店铺"); await connect(); }
        page = await pickPage(slog);
        return true;
      };
      try {
        log(g.name, `打开紫鸟店铺「${g.name}」（${g.stores.length} 个站点）`);
        await zn.close(zs);
        await new Promise((r) => setTimeout(r, 5000));
        await connect();
        page = await pickPage((m) => log(g.name, m));
      } catch (e) {
        for (const st of g.stores) results.push({ site: String(st.site).toUpperCase(), kind: "-", ok: false, msg: `打开紫鸟店铺失败：${e.message}` });
        log(g.name, results.at(-1).msg);
        if (!flag("--keep-open")) await zn.close(zs);
        if (browser) await browser.close().catch(() => {});
        continue;
      }
      for (const [si, st] of g.stores.entries()) {
        const site = String(st.site).toUpperCase();
        const slog = (m) => log(site, m);
        if (si > 0) { const [a, b] = Array.isArray(ex.site_gap_sec) ? ex.site_gap_sec : [10, 30]; const ms = Math.round((a + Math.random() * Math.max(0, b - a)) * 1000); slog(`等 ${Math.round(ms / 1000)} 秒再开始`); await new Promise((r) => setTimeout(r, ms)); }
        const u = urls(st);
        let today, jobs;
        try {
          await ensurePage(slog);
          await page.goto(u.orders, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
          today = await pageDay(page, 0).catch(() => localDay());
          jobs = plan(st, today);
        } catch (e) { results.push({ site, kind: "-", ok: false, msg: e.message }); slog(e.message); continue; }
        slog(`店铺页面今天 = ${today}${jobs.finInfo ? "；" + jobs.finInfo : ""}`);
        let financeOpened = false, affTypes = null;
        for (const j of jobs) {
          const tag = `${names[j.kind]} ${j.from} ~ ${j.to}`;
          const step = async (fn, target) => {
            if (target && fs.existsSync(target) && !force) { results.push({ site, kind: names[j.kind], ok: true, range: `${j.from} ~ ${j.to}`, msg: `已存在，跳过：${path.basename(target)}` }); slog(results.at(-1).msg); return; }
            const t0 = Date.now();
            try {
              await ensurePage(slog);
              let r;
              try { r = await fn(); }
              catch (e1) {
                if (!isPageClosed(e1)) throw e1;
                slog("标签页被紫鸟关掉了，换个标签重做这个文件");
                await ensurePage(slog);
                if (j.kind === "finance") await financeReady(page, { url: u.finance, log: slog });
                r = await fn();
              }
              const msg = r.file ? `已保存 ${path.basename(r.file)}${r.rows != null ? `（${r.rows} 单）` : ""}，${Math.round((Date.now() - t0) / 1000)} 秒` : r.skipped;
              results.push({ site, kind: names[j.kind], ok: true, range: `${j.from} ~ ${j.to}`, msg });
              slog(`${tag}：${msg}${r.via && r.via !== "下载事件" ? `（经${r.via}）` : ""}`);
            } catch (e) {
              const pic = await evidence(page, logDir, `export-${site}-${j.kind}`);
              results.push({ site, kind: names[j.kind], ok: false, range: `${j.from} ~ ${j.to}`, msg: `${String(e.message).split("\n")[0]}${pic ? `（截图 ${path.basename(pic)}）` : ""}` });
              slog(`${tag} 失败：${results.at(-1).msg}`);
              if (j.kind === "finance") financeOpened = false;
            }
          };
          if (j.kind === "orders") {
            await step(() => exportOrders(page, { url: u.orders, from: j.from, to: j.to, target: j.target, waitMs, fallbackDir, log: slog }), j.target);
          } else if (j.kind === "finance") {
            if (fs.existsSync(j.target) && !force) { await step(null, j.target); continue; }
            if (await ensurePage(slog).catch(() => false)) financeOpened = false;
            if (!financeOpened) {
              try { await financeReady(page, { url: u.finance, log: slog }); financeOpened = true; }
              catch (e) { results.push({ site, kind: "财务", ok: false, range: `${j.from} ~ ${j.to}`, msg: `打开结算单页失败：${e.message}` }); slog(results.at(-1).msg); await evidence(page, logDir, `export-${site}-finance`); continue; }
            }
            await step(() => exportFinance(page, { from: j.from, to: j.to, target: j.target, waitMs, fallbackDir, log: slog }), j.target);
          } else if (j.kind === "affiliate") {
            if (!u.affiliate) { results.push({ site, kind: "联盟", ok: false, range: `${j.from} ~ ${j.to}`, msg: "config 里这个店铺没填 affiliate_url（联盟订单页地址，含 shop_id），跳过" }); slog(results.at(-1).msg); continue; }
            if (!affTypes) {
              await ensurePage(slog).catch(() => {});
              affTypes = Array.isArray(ex.affiliate_types) && ex.affiliate_types.length ? ex.affiliate_types : await affiliateTypes(page, { url: u.affiliate, log: slog }).catch((e) => { slog(`读订单类型失败：${e.message}`); return []; });
              if (!affTypes.length) { affTypes = ["达人订单", "联盟服务商订单"]; slog("页面上没读到订单类型，按录屏里的两种：达人订单、联盟服务商订单"); }
              else slog(`订单类型：${affTypes.join("、")}`);
            }
            for (const type of affTypes) {
              const target = path.join(dirs.affiliate, affiliateName(site, j.month, type));
              await step(() => exportAffiliate(page, { url: u.affiliate, type, from: j.from, to: j.to, target, waitMs, fallbackDir, log: slog }), target);
            }
          }
        }
        // 财务新文件全部成功（含已存在跳过）后，删除被完整覆盖的旧截断文件（负责人 12-17：重叠的旧文件直接删除）
        if (jobs.superseded?.length) {
          const fin = results.filter((x) => x.site === site && x.kind === "财务");
          const need = jobs.filter((x) => x.kind === "finance").length;
          if (fin.length === need && fin.every((x) => x.ok)) {
            for (const n of jobs.superseded) {
              try { fs.unlinkSync(path.join(dirs.finance, n)); results.push({ site, kind: "财务", ok: true, msg: `已删除旧截断文件 ${n}` }); slog(results.at(-1).msg); }
              catch (e) { results.push({ site, kind: "财务", ok: false, msg: `删除旧文件 ${n} 失败：${e.message}` }); slog(results.at(-1).msg); }
            }
          } else slog(`财务没有全部下载成功，旧截断文件保留：${jobs.superseded.join("、")}`);
        }
      }
      if (!flag("--keep-open")) await zn.close(zs);
      if (browser) await browser.close().catch(() => {});
    }
  } catch (e) {
    log("汇总", `失败：${e.message}`);
    results.push({ site: "-", kind: "-", ok: false, msg: e.message });
  }
  const failed = results.filter((r) => !r.ok);
  log("汇总", `成功 ${results.length - failed.length}，失败 ${failed.length}\n` + results.map((r) => `${r.ok ? "✓" : "✗"} ${r.site} ${r.kind} ${r.range ?? ""}：${r.msg}`).join("\n"));
  log("汇总", `日志：${logFile}`);
  await restore();
  finish(failed.length ? 1 : 0);
}
