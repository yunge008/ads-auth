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
import { c, table, status, coverage, makeOut } from "./lib/exportView.js";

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
const out = makeOut(logFile);
const sec = (ms) => `${Math.round(ms / 1000)} 秒`;
const defaultTypes = () => (Array.isArray(ex.affiliate_types) && ex.affiliate_types.length ? ex.affiliate_types : ["达人订单", "联盟服务商订单"]);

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
    } else tasks.push({ site, kind: j.kind, from: j.from, to: j.to, target: j.target, file: path.basename(j.target) });
  }
  for (const t of tasks) t.state = fs.existsSync(t.target) && !force ? "exists" : "todo";
  if (!urls(st).affiliate) for (const t of tasks) if (t.kind === "affiliate") { t.state = "fail"; t.msg = "config 里这个店铺没填 affiliate_url（联盟订单页地址，含 shop_id）"; }
  return tasks;
}
const stateText = (t) => (t.state === "ok" ? status.ok() : t.state === "fail" ? status.fail() : t.state === "skip" ? status.skip() : t.state === "exists" ? status.exists() : t.state === "run" ? status.run() : status.todo());
const fileText = (t) => (t.state === "todo" || t.state === "run" ? c.bold(c.white(t.file)) : t.state === "fail" ? c.red(t.file) : t.state === "ok" ? c.green(t.file) : c.dim(t.file));

function printSite(st, zsName, today, jobs, tasks) {
  const site = String(st.site).toUpperCase();
  out.head(`${site} · ${zsName ?? st.ziniao_store ?? ""} · 店铺今天 ${today}`);
  out.sub("已有数据");
  for (const l of table(["类型", "覆盖"], coverage(site, Object.fromEntries(only.map((k) => [k, dirs[k]]))), { indent: "    " }).slice(1)) out.line(l);
  if (jobs.finInfo) out.line(c.dim(`    ${jobs.finInfo}`));
  out.sub(`计划下载（${tasks.filter((t) => t.state === "todo").length} 个要下，${tasks.filter((t) => t.state === "exists").length} 个已存在）`);
  const rows = tasks.map((t, i) => [c.dim(String(i + 1)), names[t.kind], `${t.from} ~ ${t.to}`, fileText(t), stateText(t)]);
  for (const n of jobs.superseded || []) rows.push([c.dim("-"), "财务", c.dim("（旧的未满月文件）"), c.yellow(n), status.del()]);
  for (const l of table(["#", "类型", "日期段", "文件", "状态"], rows, { indent: "    " })) out.line(l);
  if (jobs.superseded?.length) out.line(c.dim("    待删除的文件：本站点财务新文件都成功（或已存在）后才删"));
  const why = [...new Set(tasks.filter((t) => t.state === "fail" && t.msg).map((t) => `${names[t.kind]}：${t.msg}`))];
  for (const w of why) out.line(c.red(`    ✗ ${w}`));
}

if (planOnly) {
  const today = oTo && oTo > localDay() ? oTo : localDay();
  out.line(c.dim(`按本机日期 ${today} 计算（真跑时按各店铺页面时区的今天）。联盟订单类型按 ${defaultTypes().join("、")} 列出，真跑时以页面为准。`));
  for (const st of stores) {
    let jobs;
    try { jobs = plan(st, today); } catch (e) { out.head(String(st.site).toUpperCase()); out.line(c.red(`    ${e.message}`)); continue; }
    printSite(st, null, today, jobs, toTasks(st, jobs, defaultTypes()));
  }
  out.blank();
  finish(0);
} else {
  await run();
}

async function run() {
  const zn = ziniao(cfg.ziniao);
  const zlog = (m) => out.note(`紫鸟：${m}`, "  ");
  let closedNormal = false, restored = false;
  const restore = async () => {
    if (restored || (!closedNormal && !flag("--reopen")) || cfg.ziniao.reopen_after === false || flag("--keep-open")) return;
    restored = true;
    await zn.exitWebdriver(zlog);
    zn.openNormal(zlog);
  };
  const limitMin = Math.max(10, Number(ex.total_timeout_min || 240));
  setTimeout(async () => { out.line(c.red(`超过 ${limitMin} 分钟仍未结束，强制退出（exports.total_timeout_min）`)); await Promise.race([restore().catch(() => {}), new Promise((r) => setTimeout(r, 30_000))]); process.exit(1); }, limitMin * 60_000).unref();
  const all = []; // 所有任务（汇总用）
  const siteFail = []; // 整个站点没跑成：{ site, msg }
  const deletions = []; // { site, file, ok, msg }
  out.line(c.dim(`开始 ${new Date().toLocaleString()} · 站点 ${stores.map((s) => String(s.site).toUpperCase()).join("、")} · 类型 ${only.map((k) => names[k]).join("、")} · 每个文件最多等 ${waitMs / 60000} 分钟`));
  try {
    closedNormal = cfg.ziniao.close_normal !== false ? await zn.closeNormal(zlog) : false;
    await zn.start(zlog);
    const zStores = await zn.list();
    const groups = [];
    for (const st of stores) { const g = groups.find((x) => x.name === st.ziniao_store); if (g) g.stores.push(st); else groups.push({ name: st.ziniao_store, stores: [st] }); }
    for (const g of groups) {
      const zs = zStores.find((x) => x.browserName === g.name);
      if (!zs) { for (const st of g.stores) siteFail.push({ site: String(st.site).toUpperCase(), msg: `紫鸟里找不到店铺「${g.name}」（node crawl.mjs --list-stores 看准确名称）` }); out.line(c.red(`  紫鸟里找不到店铺「${g.name}」`)); continue; }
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
      const pickPage = async (note) => {
        for (let i = 1; i <= 3; i++) {
          if (i >= 2) await settle(context, { log: note });
          let pg;
          if (i < 3) pg = await context.newPage().catch(() => null);
          else {
            const open = context.pages().filter((p) => !p.isClosed());
            pg = open.find((p) => /^https?:/.test(p.url())) || open[0] || await context.newPage().catch(() => null);
            if (pg) note(`借用紫鸟自己的标签：${pg.url().split("?")[0] || "空白页"}`);
          }
          if (!pg) continue;
          await pg.bringToFront().catch(() => {});
          await new Promise((r) => setTimeout(r, 3000));
          if (!pg.isClosed()) return pg;
          note(`新开的标签被紫鸟关掉了（第 ${i} 次），换一种方式再取`);
        }
        throw new Error("店铺窗口里取不到可用的标签页（新开的标签都被紫鸟关掉）");
      };
      const ensurePage = async (note) => {
        if (page && !page.isClosed() && browser?.isConnected()) return false;
        if (!browser?.isConnected()) { note("店铺窗口断开了，重新打开店铺"); await connect(); }
        page = await pickPage(note);
        return true;
      };
      try {
        zlog(`打开店铺「${g.name}」（${g.stores.map((s) => s.site).join("、")}）`);
        await zn.close(zs);
        await new Promise((r) => setTimeout(r, 5000));
        await connect();
        page = await pickPage(zlog);
      } catch (e) {
        for (const st of g.stores) siteFail.push({ site: String(st.site).toUpperCase(), msg: `打开紫鸟店铺「${g.name}」失败：${e.message}` });
        out.line(c.red(`  打开紫鸟店铺「${g.name}」失败：${e.message}`));
        if (!flag("--keep-open")) await zn.close(zs);
        if (browser) await browser.close().catch(() => {});
        continue;
      }
      for (const [si, st] of g.stores.entries()) {
        const site = String(st.site).toUpperCase();
        const note = (m) => out.note(m);
        if (si > 0) { const [a, b] = Array.isArray(ex.site_gap_sec) ? ex.site_gap_sec : [10, 30]; const ms = Math.round((a + Math.random() * Math.max(0, b - a)) * 1000); out.note(`${site}：等 ${sec(ms)}再开始（放慢节奏）`, "  "); await new Promise((r) => setTimeout(r, ms)); }
        const u = urls(st);
        let today, jobs;
        try {
          await ensurePage(note);
          await page.goto(u.orders, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
          today = await pageDay(page, 0).catch(() => localDay());
          jobs = plan(st, today);
        } catch (e) { siteFail.push({ site, msg: e.message }); out.head(site); out.line(c.red(`    ${e.message}`)); continue; }
        let tasks = toTasks(st, jobs, defaultTypes());
        printSite(st, g.name, today, jobs, tasks);
        all.push(...tasks);
        out.sub("进度");
        let financeOpened = false, typesChecked = !!(Array.isArray(ex.affiliate_types) && ex.affiliate_types.length);
        for (let i = 0; i < tasks.length; i++) {
          const t = tasks[i];
          const head = `${c.dim(`[${i + 1}/${tasks.length}]`)} ${names[t.kind]}  ${fileText({ ...t, state: t.state === "todo" ? "run" : t.state })}`;
          if (t.state === "exists") { out.line(`    ${head}  ${status.exists()}${c.dim("，跳过")}`); continue; }
          if (t.state === "fail") { out.line(`    ${head}  ${status.fail()}  ${c.red(t.msg)}`); continue; }
          // 联盟：第一次进联盟页时读页面上的订单类型，和计划对一遍
          if (t.kind === "affiliate" && !typesChecked) {
            typesChecked = true;
            await ensurePage(note).catch(() => {});
            const got = await affiliateTypes(page, { url: u.affiliate, log: note }).catch((e) => { note(`读订单类型失败：${e.message}`); return []; });
            if (got.length) {
              const planned = tasks.filter((x) => x.kind === "affiliate").map((x) => x.type);
              const extra = got.filter((x) => !planned.includes(x)), missing = planned.filter((x) => !got.includes(x));
              for (const x of tasks.filter((x) => x.kind === "affiliate" && missing.includes(x.type))) { x.state = "skip"; x.msg = "页面上没有这种订单类型"; }
              if (extra.length) {
                const tpl = tasks.find((x) => x.kind === "affiliate");
                const add = toTasks(st, [{ kind: "affiliate", from: tpl.from, to: tpl.to, month: tpl.month }], extra);
                tasks.push(...add); all.push(...add);
              }
              if (extra.length || missing.length) out.warn(`页面上的订单类型是 ${got.join("、")}${extra.length ? `，加下 ${extra.join("、")}` : ""}${missing.length ? `，没有 ${missing.join("、")}` : ""}`);
              if (t.state === "skip") { out.line(`    ${head}  ${status.skip()}  ${c.dim(t.msg)}`); continue; }
            }
          }
          out.line(`    ${head}`);
          t.state = "run";
          const t0 = Date.now();
          const fn = () => t.kind === "orders" ? exportOrders(page, { url: u.orders, from: t.from, to: t.to, target: t.target, waitMs, fallbackDir, log: note })
            : t.kind === "finance" ? exportFinance(page, { from: t.from, to: t.to, target: t.target, waitMs, fallbackDir, log: note })
              : exportAffiliate(page, { url: u.affiliate, type: t.type, from: t.from, to: t.to, target: t.target, waitMs, fallbackDir, log: note });
          try {
            if (await ensurePage(note)) financeOpened = false;
            if (t.kind === "finance" && !financeOpened) {
              try { await financeReady(page, { url: u.finance, log: note }); financeOpened = true; }
              catch (e) { throw new Error(`打开结算单页失败：${e.message}`); }
            }
            let r;
            try { r = await fn(); }
            catch (e1) {
              if (!isPageClosed(e1)) throw e1;
              out.warn("标签页被紫鸟关掉了，换个标签重做这个文件");
              await ensurePage(note);
              if (t.kind === "finance") await financeReady(page, { url: u.finance, log: note });
              r = await fn();
            }
            t.secs = Math.round((Date.now() - t0) / 1000);
            if (r.file) {
              t.state = "ok";
              if (r.file !== t.target) { t.file = path.basename(r.file); }
              t.msg = `${r.rows != null ? `${r.rows} 单 · ` : ""}${t.secs} 秒${r.via && r.via !== "下载事件" ? ` · 经${r.via}` : ""}`;
            } else { t.state = "skip"; t.msg = r.skipped; }
            out.line(`      ${t.state === "ok" ? status.ok() : status.skip()}  ${c.dim(t.msg)}`);
          } catch (e) {
            const pic = await evidence(page, logDir, `export-${site}-${t.kind}`);
            t.state = "fail"; t.msg = String(e.message).split("\n")[0]; t.pic = pic;
            if (t.kind === "finance") financeOpened = false;
            out.line(`      ${status.fail()}  ${c.red(t.msg)}`);
            if (pic) out.line(c.dim(`              截图 ${pic}`));
          }
        }
        // 财务新文件全部成功（含已存在跳过）后，删除旧的未满月文件（负责人 12-17：重叠的旧文件直接删除）
        if (jobs.superseded?.length) {
          const fin = tasks.filter((x) => x.kind === "finance");
          if (fin.every((x) => x.state === "ok" || x.state === "exists")) {
            for (const n of jobs.superseded) {
              try { fs.unlinkSync(path.join(dirs.finance, n)); deletions.push({ site, file: n, ok: true }); out.line(`    ${status.deleted()}  ${c.dim(n)}`); }
              catch (e) { deletions.push({ site, file: n, ok: false, msg: e.message }); out.line(`    ${c.red("✗ 删除失败")}  ${n}  ${c.red(e.message)}`); }
            }
          } else { for (const n of jobs.superseded) deletions.push({ site, file: n, ok: null }); out.line(c.dim(`    财务没有全部成功，旧文件先保留：${jobs.superseded.join("、")}`)); }
        }
      }
      if (!flag("--keep-open")) await zn.close(zs);
      if (browser) await browser.close().catch(() => {});
    }
  } catch (e) {
    siteFail.push({ site: "-", msg: e.message });
    out.line(c.red(`  出错：${e.message}`));
  }
  summary(all, siteFail, deletions);
  await restore();
  const bad = all.filter((t) => t.state === "fail").length + siteFail.length + deletions.filter((d) => d.ok === false).length;
  finish(bad ? 1 : 0);
}

function summary(all, siteFail, deletions) {
  out.head("汇总");
  const rows = all.map((t) => [t.site, names[t.kind], `${t.from} ~ ${t.to}`, fileText(t), stateText(t), c.dim(t.state === "fail" ? "见下方" : t.msg || "")]);
  for (const d of deletions) rows.push([d.site, "财务", c.dim("（旧的未满月文件）"), c.dim(d.file), d.ok ? status.deleted() : d.ok === false ? c.red("✗ 删除失败") : status.kept(), c.dim(d.ok === null ? "财务没全部成功" : d.msg || "")]);
  for (const f of siteFail) rows.push([f.site, "-", "-", c.dim("（整个站点没跑）"), status.fail(), c.dim("见下方")]);
  if (rows.length) for (const l of table(["站点", "类型", "日期段", "文件", "状态", "说明"], rows, { indent: "  " })) out.line(l);
  const n = (s) => all.filter((t) => t.state === s).length;
  const failed = all.filter((t) => t.state === "fail");
  out.blank();
  out.line(`  ${c.green(`新下载 ${n("ok")}`)}  ${c.dim(`已存在 ${n("exists")}`)}  ${c.dim(`跳过 ${n("skip")}`)}  ${failed.length + siteFail.length ? c.red(`失败 ${failed.length + siteFail.length}`) : c.dim("失败 0")}`);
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
    const kinds = siteFail.length ? only : [...new Set(failed.map((t) => t.kind))];
    const extra = [oFrom && `--from ${oFrom}`, oTo && `--to ${oTo}`, month && `--month ${month}`, fFrom && `--finance-from ${fFrom}`].filter(Boolean).join(" ");
    out.blank();
    out.sub("补跑命令（已下好的文件会自动跳过）");
    out.line(`    ${c.bold(c.yellow(`node export.mjs --site ${sites.join(",") || stores.map((s) => s.site).join(",")}${kinds.length < KINDS.length ? ` --only ${kinds.join(",")}` : ""}${extra ? ` ${extra}` : ""}`))}`);
  }
  out.blank();
  out.line(c.dim(`  日志：${logFile}`));
}
