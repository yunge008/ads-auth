// 手动批量下载（export.mjs）的页面操作：在紫鸟店铺浏览器里点 Seller Center / 联盟中心的「导出」，等文件生成后下载。
// 页面元素按负责人 12-17 录屏（订单下载 / 财务表 / 联盟订单，马来站中文界面）写的，都按「看得见的文字」找，不依赖 class 名。
// ⚠️ 未在真实店铺上跑过：日期输入格式、弹层结构、下载事件在紫鸟（connectOverCDP）里是否触发，都要第一次试跑核对。
// 每一步失败都会把截图和当前弹层的 HTML 存到 logs/，便于照着改。
import fs from "node:fs";
import path from "node:path";
import { CrawlError } from "./crawl.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// YYYY-MM-DD → 页面格式。记号：YYYY MM M DD D（大写 M 是月，HH mm ss 是时分秒）
export function fmtDate(iso, fmt, time = "00:00:00") {
  const [y, m, d] = iso.split("-");
  const [hh, mi, ss] = time.split(":");
  return fmt.replace(/YYYY|MM|M|DD|D|HH|mm|ss/g, (k) => ({ YYYY: y, MM: m, M: String(Number(m)), DD: d, D: String(Number(d)), HH: hh, mm: mi, ss })[k]);
}

// 找「看得见、标题是 title 的弹层」（抽屉 / 气泡 / 对话框），给它打标记，返回 locator；找不到返回 null
let layerSeq = 0;
export async function layer(page, title, { timeoutMs = 15000 } = {}) {
  const id = `L${++layerSeq}`;
  const src = title instanceof RegExp ? title.source : `^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ok = await page.evaluate(({ src, id }) => {
      const re = new RegExp(src);
      const vis = (el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
      const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
      const heads = [...document.querySelectorAll("body *")].filter((el) => re.test(own(el)) && vis(el));
      for (const h of heads.reverse()) { // 后出现的弹层在 DOM 后面
        for (let el = h.parentElement, i = 0; el && el !== document.body && i < 15; el = el.parentElement, i++) {
          const cs = getComputedStyle(el), b = el.getBoundingClientRect();
          if ((cs.position === "fixed" || cs.position === "absolute" || el.getAttribute("role") === "dialog") && b.width > 250 && b.height > 80) {
            document.querySelectorAll(`[data-zexp-layer="${id}"]`).forEach((x) => x.removeAttribute("data-zexp-layer"));
            el.setAttribute("data-zexp-layer", id);
            return true;
          }
        }
      }
      return false;
    }, { src, id }).catch(() => false);
    if (ok) return page.locator(`[data-zexp-layer="${id}"]`);
    await sleep(500);
  }
  return null;
}

// 弹层里的导出记录：每行文件名、「下载」是否可点；给可点的「下载」打标记 data-zexp-dl
export async function historyRows(scope) {
  return scope.evaluate((root) => {
    const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const nameOf = (txt) => (txt.split("\n").map((s) => s.trim()).find((s) => /\.(xlsx|csv)$/i.test(s)) || "");
    const names = [...new Set((root.innerText || "").split("\n").map((s) => s.trim()).filter((s) => /\.(xlsx|csv)$/i.test(s)))];
    const btns = [...root.querySelectorAll("*")].filter((el) => vis(el) && (el.textContent || "").trim() === "下载" && ![...el.children].some((c) => (c.textContent || "").trim() === "下载"));
    const rows = [];
    btns.forEach((b, i) => {
      let row = b.parentElement;
      for (let k = 0; row && row !== root && k < 8 && !/\.(xlsx|csv)/i.test(row.innerText || ""); k++) row = row.parentElement;
      const name = row ? nameOf(row.innerText || "") : "";
      if (!name) return;
      const btn = b.closest("button,a,[role=button]") || b;
      const dis = btn.disabled || btn.getAttribute("aria-disabled") === "true" || /disabled/i.test(btn.className || "") || getComputedStyle(btn).cursor === "not-allowed" || /导出中|生成中/.test(row.innerText || "");
      const key = `D${Date.now()}${i}`;
      btn.setAttribute("data-zexp-dl", key);
      rows.push({ name, ready: !dis, key, text: (row.innerText || "").replace(/\s+/g, " ").slice(0, 160) });
    });
    return { names, rows };
  });
}

// 等记录列表加载稳定（联盟中心的「已导出」先显示 (0) 和转圈，再出列表）
export async function stableNames(scope, { timeoutMs = 20000 } = {}) {
  let prev = null, same = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const { names } = await historyRows(scope).catch(() => ({ names: [] }));
    const busy = await scope.evaluate((root) => !!root.querySelector('[class*="spin" i], [class*="loading" i]')).catch(() => false);
    const k = names.join("|");
    if (!busy && k === prev) { if (++same >= 2) return new Set(names); } else same = 0;
    prev = k;
    await sleep(1500);
  }
  return new Set(prev ? prev.split("|").filter(Boolean) : []);
}

// 等新文件生成：before 里没有的文件名、「下载」可点。getScope() 每次重新取弹层（reopen 用于定时关开记录，让列表刷新）
export async function waitNewFile(getScope, before, { timeoutMs, log, reopen, reopenEvery = 30000 }) {
  const t0 = Date.now();
  let lastReopen = t0, lastMsg = 0;
  while (Date.now() - t0 < timeoutMs) {
    const scope = await getScope();
    if (scope) {
      const { rows } = await historyRows(scope).catch(() => ({ rows: [] }));
      const fresh = rows.filter((r) => !before.has(r.name));
      const ready = fresh.find((r) => r.ready);
      if (ready) return { scope, row: ready };
      if (Date.now() - lastMsg > 30000) { lastMsg = Date.now(); log(fresh.length ? `文件生成中：${fresh[0].text}` : "等新文件出现在导出记录里"); }
    }
    if (reopen && Date.now() - lastReopen > reopenEvery) { lastReopen = Date.now(); await reopen().catch(() => {}); }
    await sleep(3000);
  }
  throw new CrawlError(`等了 ${Math.round(timeoutMs / 60000)} 分钟，导出记录里没有出现可下载的新文件`);
}

// 点「下载」并存到 target（扩展名跟实际文件走）。下载事件没来时，可从紫鸟默认下载目录（exports.browser_download_dir）捞
export async function download(page, row, target, { fallbackDir, log, timeoutMs = 120000 }) {
  const context = page.context();
  const t0 = Date.now();
  let off = () => {};
  const got = new Promise((res) => {
    const on = (p) => p.on("download", res);
    const pages = context.pages();
    pages.forEach(on);
    context.on("page", on);
    off = () => { pages.forEach((p) => p.off("download", res)); context.off("page", on); };
  });
  await page.locator(`[data-zexp-dl="${row.key}"]`).first().click({ timeout: 15000 });
  const dl = await Promise.race([got, sleep(Math.min(timeoutMs, 60000)).then(() => null)]);
  off();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const fix = (name) => { const ext = path.extname(name || "").toLowerCase(); return ext && ext !== path.extname(target).toLowerCase() ? target.replace(/\.[^.]+$/, ext) : target; };
  if (dl) {
    const out = fix(dl.suggestedFilename());
    const tmp = `${out}.part`;
    await dl.saveAs(tmp);
    fs.renameSync(tmp, out);
    return { file: out, via: "下载事件", original: dl.suggestedFilename() };
  }
  if (!fallbackDir) throw new CrawlError("点了「下载」但没收到下载事件（紫鸟里下载可能走了浏览器自己的下载目录：在 config.exports.browser_download_dir 填紫鸟的下载目录后重试）");
  log(`没收到下载事件，去 ${fallbackDir} 找新文件`);
  while (Date.now() - t0 < timeoutMs) {
    const hit = fs.readdirSync(fallbackDir)
      .filter((n) => /\.(xlsx|csv)$/i.test(n))
      .map((n) => ({ n, st: fs.statSync(path.join(fallbackDir, n)) }))
      .filter((x) => x.st.mtimeMs >= t0 - 5000)
      .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)[0];
    if (hit) {
      await sleep(2000); // 等写完
      const out = fix(hit.n);
      fs.copyFileSync(path.join(fallbackDir, hit.n), out);
      return { file: out, via: `下载目录 ${hit.n}`, original: hit.n };
    }
    await sleep(2000);
  }
  throw new CrawlError(`下载目录 ${fallbackDir} 里 ${Math.round(timeoutMs / 1000)} 秒内没有新文件`);
}

// 打开页面；跳到登录页就报错（和评价采集同一口径）
export async function open(page, url, log) {
  for (let i = 1; i <= 3; i++) {
    try { await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 }); break; }
    catch (e) {
      if (/has been closed|Target closed/i.test(e.message) || i === 3) throw e;
      log(`打开页面失败（${String(e.message).split("\n")[0].slice(0, 80)}），第 ${i} 次重试`);
      await sleep(3000);
    }
  }
  await page.waitForLoadState("networkidle", { timeout: 20000 }).catch(() => {});
  if (/login|passport|account\/register/i.test(page.url())) throw new CrawlError(`跳到了登录页（${page.url().split("?")[0]}）：请在紫鸟里手动登录一次该店铺`);
  await sleep(2000);
}

const btn = (scope, name) => scope.getByRole("button", { name }).filter({ visible: true });
const txt = (scope, s) => scope.getByText(s, { exact: true }).filter({ visible: true });
async function clickFirst(cands, what) {
  for (const c of cands) if (await c.count().catch(() => 0)) { await c.first().click({ timeout: 10000 }); return; }
  throw new CrawlError(`找不到「${what}」`);
}

// 往日期输入框里键入；返回输入框最终的值
async function typeInto(input, value) {
  await input.click({ timeout: 10000 });
  await input.press("ControlOrMeta+A").catch(() => {});
  await input.press("Backspace").catch(() => {});
  await input.pressSequentially(value, { delay: 30 });
  await input.press("Enter").catch(() => {});
  await sleep(500);
  return input.inputValue().catch(() => "");
}

// 在 scope 里找「label 那一行」的两个日期输入框（开始、结束）
async function rangeInputs(scope, label) {
  const id = `R${Date.now()}`;
  const n = await scope.evaluate((root, { label, id }) => {
    const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const ok = (i) => vis(i) && !["radio", "checkbox", "hidden"].includes(i.type);
    let cands = [];
    if (label) {
      const head = [...root.querySelectorAll("*")].find((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() === label) && vis(el));
      for (let el = head; el && el !== root.parentElement; el = el.parentElement) {
        const ins = [...el.querySelectorAll("input")].filter(ok);
        if (ins.length >= 2) { cands = ins; break; }
      }
    }
    if (cands.length < 2) cands = [...root.querySelectorAll("input")].filter((i) => ok(i) && /开始|结束|自|至|start|end/i.test(i.placeholder || ""));
    const pick = cands.slice(-2);
    pick.forEach((el, k) => el.setAttribute("data-zexp-in", `${id}${k}`));
    return pick.length;
  }, { label, id });
  if (n < 2) return null;
  return [scope.locator(`[data-zexp-in="${id}0"]`), scope.locator(`[data-zexp-in="${id}1"]`)];
}

// 日期弹出的日历上有「确定 / 确认」就点一下（只点日历里的，不点外层弹层的按钮）
async function confirmPicker(page, outer) {
  const outerId = outer ? await outer.getAttribute("data-zexp-layer").catch(() => null) : null;
  const cand = page.locator(`button:visible`).filter({ hasText: /^\s*(确定|确认|OK)\s*$/ });
  const n = await cand.count().catch(() => 0);
  for (let i = n - 1; i >= 0; i--) {
    const b = cand.nth(i);
    const inOuter = outerId ? await b.evaluate((el, id) => !!el.closest(`[data-zexp-layer="${id}"]`), outerId).catch(() => false) : false;
    if (!inOuter) { await b.click({ timeout: 3000 }).catch(() => {}); await sleep(500); return true; }
  }
  return false;
}

async function setRange(page, scope, label, a, b, outer) {
  const ins = await rangeInputs(scope, label);
  if (!ins) throw new CrawlError(`找不到「${label || "日期"}」的开始/结束输入框`);
  const v1 = await typeInto(ins[0], a);
  const v2 = await typeInto(ins[1], b);
  await confirmPicker(page, outer);
  const v = [await ins[0].inputValue().catch(() => v1), await ins[1].inputValue().catch(() => v2)];
  const norm = (s) => (String(s).match(/\d+/g) || []).map(Number).join(","); // 2026/11/1 与 2026/11/01 视为相同
  if (norm(v[0]) !== norm(a) || norm(v[1]) !== norm(b)) throw new CrawlError(`日期没设上：想填 ${a} ~ ${b}，页面上是 ${v[0] || "空"} ~ ${v[1] || "空"}（日期格式可能不对，改 config.exports 里对应的 *_date_format）`);
}

// 出错时留证据：截图 + 当前弹层 HTML
export async function evidence(page, dir, tag) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const base = path.join(dir, `${tag}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`);
    await page.screenshot({ path: `${base}.png`, fullPage: false }).catch(() => {});
    const html = await page.evaluate(() => [...document.querySelectorAll("[data-zexp-layer]")].map((e) => e.outerHTML).join("\n\n") || document.body.outerHTML.slice(0, 300000)).catch(() => "");
    fs.writeFileSync(`${base}.html`, html);
    return `${base}.png`;
  } catch { return null; }
}

// ── 订单表：管理订单 → 筛选 → 订单创建时间 → 应用 → 导出 → 筛选出的订单 + Excel → 等导出历史记录里的新文件 → 下载
export async function exportOrders(page, { url, from, to, target, fmt = "YYYY-MM-DD", waitMs, fallbackDir, log }) {
  await open(page, url, log);
  await clickFirst([btn(page, /^筛选/), txt(page, /^筛选(\s*\(\d+\))?$/)], "筛选");
  const drawer = await layer(page, "筛选项");
  if (!drawer) throw new CrawlError("点「筛选」后没看到「筛选项」抽屉");
  if (!/订单创建时间/.test(await drawer.innerText())) throw new CrawlError("筛选项第一行不是「订单创建时间」，请先在页面上手动改回");
  await setRange(page, drawer, "订单创建时间", fmtDate(from, fmt), fmtDate(to, fmt), drawer);
  if (await drawer.isVisible().catch(() => false)) await clickFirst([btn(drawer, /^应用$/), txt(drawer, "应用")], "应用");
  await sleep(4000);
  const body = await page.locator("body").innerText();
  const count = (/找到\s*([\d,]+)\s*个订单/.exec(body) || [])[1];
  const shown = [fmtDate(from, "DD/MM/YYYY"), fmtDate(from, "MM/DD/YYYY"), fmtDate(from, "YYYY-MM-DD"), fmtDate(from, "YYYY/MM/DD")].some((s) => body.includes(s))
    && [fmtDate(to, "DD/MM/YYYY"), fmtDate(to, "MM/DD/YYYY"), fmtDate(to, "YYYY-MM-DD"), fmtDate(to, "YYYY/MM/DD")].some((s) => body.includes(s));
  if (!shown) throw new CrawlError(`点「应用」后页面上没显示 ${from} ~ ${to} 的筛选条件`);
  log(`筛选 ${from} ~ ${to}：找到 ${count ?? "?"} 个订单`);
  await clickFirst([btn(page, /^导出$/)], "导出");
  const dr = await layer(page, "导出订单");
  if (!dr) throw new CrawlError("点「导出」后没看到「导出订单」抽屉");
  const before = await stableNames(dr, { timeoutMs: 10000 });
  const scope = (/筛选出的订单\s*\((\d[\d,]*)/.exec(await dr.innerText()) || [])[1];
  await clickFirst([dr.getByText(/^筛选出的订单/).filter({ visible: true })], "筛选出的订单");
  await clickFirst([dr.getByText("Excel", { exact: true }).filter({ visible: true })], "Excel");
  if (scope && count && scope.replace(/,/g, "") !== count.replace(/,/g, "")) log(`⚠️ 导出范围 ${scope} 单 ≠ 筛选结果 ${count} 单`);
  await clickFirst([btn(dr, /^导出$/)], "导出（抽屉里）");
  const { row, scope: sc } = await waitNewFile(async () => (await dr.count()) ? dr : await layer(page, "导出订单", { timeoutMs: 3000 }), before, { timeoutMs: waitMs, log });
  const r = await download(page, row, target, { fallbackDir, log });
  await clickFirst([btn(sc, /^关闭$/), sc.locator("[aria-label*=close i]")], "关闭").catch(() => page.keyboard.press("Escape"));
  return { ...r, rows: count ? Number(count.replace(/,/g, "")) : null, exported: row.name };
}

// ── 财务表：财务 → 结算单 → 按订单查看 → 导出 → 选时间范围 → 确认 → 导出历史记录里等新文件 → 下载
export async function financeReady(page, { url, log }) {
  await open(page, url, log);
  await clickFirst([page.getByRole("tab", { name: "结算单" }).filter({ visible: true }), txt(page, "结算单")], "结算单");
  await sleep(2000);
  await clickFirst([txt(page, "按订单查看")], "按订单查看");
  await sleep(2000);
}
export async function exportFinance(page, { from, to, target, fmt = "DD/MM/YYYY", waitMs, fallbackDir, log }) {
  const openHist = async () => {
    await clickFirst([btn(page, /导出历史记录/), txt(page, "导出历史记录")], "导出历史记录");
    return layer(page, "已导出报告", { timeoutMs: 10000 });
  };
  const closeHist = async () => { await page.keyboard.press("Escape").catch(() => {}); await sleep(800); if (await layer(page, "已导出报告", { timeoutMs: 500 })) { await clickFirst([btn(page, /导出历史记录/)], "导出历史记录").catch(() => {}); await sleep(800); } };
  let hist = await openHist();
  if (!hist) throw new CrawlError("点「导出历史记录」后没看到「已导出报告」");
  const before = await stableNames(hist, { timeoutMs: 8000 });
  await closeHist();
  await clickFirst([btn(page, /^导出$/)], "导出");
  const pop = await layer(page, /请选择导出的时间范围/);
  if (!pop) throw new CrawlError("点「导出」后没看到「请选择导出的时间范围」");
  await setRange(page, pop, null, fmtDate(from, fmt), fmtDate(to, fmt), pop);
  // 气泡里的按钮：取消 + 确认（文字未核验），点不是「取消」的最后一个
  const btns = pop.locator("button:visible");
  let clicked = false;
  for (let i = (await btns.count()) - 1; i >= 0; i--) {
    const t = (await btns.nth(i).innerText().catch(() => "")).trim();
    if (!/取消/.test(t)) { await btns.nth(i).click({ timeout: 10000 }); clicked = true; break; }
  }
  if (!clicked) throw new CrawlError("时间范围气泡里找不到确认按钮");
  await sleep(3000);
  const { row } = await waitNewFile(async () => hist && (await hist.count()) ? hist : (hist = await openHist()), before, {
    timeoutMs: waitMs, log, reopen: async () => { await closeHist(); hist = await openHist(); },
  });
  const r = await download(page, row, target, { fallbackDir, log });
  await closeHist();
  return { ...r, exported: row.name };
}

// ── 联盟订单：联盟订单 → 导出订单 → 逐个订单类型（达人订单 / 联盟服务商订单）→ 订单创建时间 = 上月整月 → Excel → 导出 → 导出记录里等新文件 → 下载
export async function affiliateTypes(page, { url, log }) {
  await open(page, url, log);
  await clickFirst([btn(page, /^导出订单$/), txt(page, "导出订单")], "导出订单");
  const dr = await layer(page, "导出订单");
  if (!dr) throw new CrawlError("点「导出订单」后没看到「导出订单」抽屉");
  const types = await dr.evaluate((root) => {
    const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const head = [...root.querySelectorAll("*")].find((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() === "订单类型") && vis(el));
    for (let el = head; el && el !== root.parentElement; el = el.parentElement) {
      const radios = [...el.querySelectorAll('input[type=radio], [role=radio], [class*="radio" i]')].filter(vis);
      if (radios.length >= 2) {
        const labels = radios.map((r) => (r.closest("label") || r.parentElement)?.innerText?.trim()).filter((s) => s && s.length < 20);
        return [...new Set(labels)];
      }
    }
    return [];
  }).catch(() => []);
  await page.keyboard.press("Escape").catch(() => {});
  await sleep(800);
  return types;
}
export async function exportAffiliate(page, { url, type, from, to, target, fmt = "YYYY/M/D HH:mm:ss", waitMs, fallbackDir, log }) {
  const openHist = async () => {
    if (!(await layer(page, /^已导出/, { timeoutMs: 800 }))) await clickFirst([btn(page, /导出记录/), txt(page, "导出记录")], "导出记录");
    return layer(page, /^已导出/, { timeoutMs: 10000 });
  };
  const closeHist = async () => { await page.keyboard.press("Escape").catch(() => {}); await sleep(800); const l = await layer(page, /^已导出/, { timeoutMs: 500 }); if (l) await l.locator("[aria-label*=close i], [class*=close i]").first().click({ timeout: 3000 }).catch(() => {}); await sleep(500); };
  await open(page, url, log);
  let hist = await openHist();
  if (!hist) throw new CrawlError("点「导出记录」后没看到「已导出」列表");
  const before = await stableNames(hist);
  await closeHist();
  await clickFirst([btn(page, /^导出订单$/), txt(page, "导出订单")], "导出订单");
  const dr = await layer(page, "导出订单");
  if (!dr) throw new CrawlError("点「导出订单」后没看到「导出订单」抽屉");
  await clickFirst([dr.getByText(type, { exact: true }).filter({ visible: true })], `订单类型「${type}」`);
  await sleep(1000);
  await setRange(page, dr, "订单创建时间", fmtDate(from, fmt, "00:00:00"), fmtDate(to, fmt, "23:59:59"), dr);
  await clickFirst([dr.getByText("Excel", { exact: true }).filter({ visible: true })], "Excel");
  await sleep(2000);
  const count = (/导出订单数量[:：]\s*([\d,]+)/.exec(await dr.innerText()) || [])[1];
  log(`${type} ${from} ~ ${to}：导出订单数量 ${count ?? "?"}`);
  if (count === "0") { await clickFirst([btn(dr, /^取消$/)], "取消").catch(() => page.keyboard.press("Escape")); return { file: null, rows: 0, skipped: "0 单，没有导出" }; }
  await clickFirst([btn(dr, /^导出$/)], "导出（抽屉里）");
  await sleep(3000);
  const { row } = await waitNewFile(async () => hist && (await hist.count()) ? hist : (hist = await openHist()), before, {
    timeoutMs: waitMs, log, reopen: async () => { await closeHist(); hist = await openHist(); },
  });
  const r = await download(page, row, target, { fallbackDir, log });
  await closeHist();
  return { ...r, rows: count ? Number(count.replace(/,/g, "")) : null, exported: row.name };
}
