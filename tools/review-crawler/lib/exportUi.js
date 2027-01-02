// 手动批量下载（export.mjs）的页面操作：在紫鸟店铺浏览器里点 Seller Center / 联盟中心的「导出」，等文件生成后下载。
// 页面元素按负责人 12-17 录屏（订单下载 / 财务表 / 联盟订单，马来站中文界面）写的，都按「看得见的文字」找，不依赖 class 名。
// 1217.647：12-17 在负责人 Chrome（MY 店）里实测页面结构：三处日期框都是只读的日历（订单/财务 p-picker，联盟 core-picker），
// 不能打字，改为在日历里翻月点日期 + 点「确认/确定」，再读回框里的日期核对；订单先切「全部」页签。下载事件仍待紫鸟里核对。
// 每一步失败都会把截图和当前弹层的 HTML 存到 logs/，便于照着改。
import fs from "node:fs";
import path from "node:path";
import { CrawlError } from "./crawl.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 随机间隔（1217.665，负责人 12-17：操作要有随机性，降低触发滑动验证的可能）
export const rnd = (a, b) => Math.round(a + Math.random() * Math.max(0, b - a));

// ── 同一个紫鸟店铺里几个站点用同一窗口的不同页签并行（负责人 12-17）：后台页签浏览器不渲染，点击会卡住，
// 所以要点页面的步骤轮流来——先把自己的页签切到前面再点，点完让给别的页签；等文件生成（只读页面）时不占前台
let tabMode = false;
export function setTabMode(on) { tabMode = !!on; }
const fronts = new WeakMap(); // 浏览器上下文 → { holder, q }
export async function front(page, fn) {
  if (!tabMode || !page) return fn();
  const ctx = page.context();
  let st = fronts.get(ctx);
  if (!st) fronts.set(ctx, (st = { holder: null, q: Promise.resolve() }));
  if (st.holder === page) return fn(); // 自己已经在前台（嵌套调用）
  const prev = st.q; let done; st.q = new Promise((r) => (done = r));
  await prev;
  st.holder = page;
  try { await page.bringToFront().catch(() => {}); await sleep(600); return await fn(); }
  finally { st.holder = null; done(); }
}

// ── 滑动验证：等人来处理（负责人 12-17：遇到滑动条等人处理，不报错，最多等 30 分钟）
// 只认看得见的验证弹层（和评价采集 crawl.mjs 同一口径；页面常驻的 secsdk 安全脚本不算）
export async function hasCaptcha(page) {
  if (!page || page.isClosed()) return false;
  return Promise.race([sleep(5000).then(() => false), page.evaluate(() => {
    const vis = (el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 60 && b.height > 60 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.1; };
    const els = [...document.querySelectorAll('[id*="captcha" i], [class*="captcha" i], iframe[src*="captcha" i], iframe[src*="verify" i]')];
    const t = (document.body?.innerText || "").slice(0, 20000);
    return els.some(vis) || /drag the (slider|puzzle)|slide to (verify|complete)|desliza para|arrastra la|拖动滑块|滑动验证|拖动.{0,6}完成拼图/i.test(t);
  }).catch(() => false)]);
}
const gateCfg = { waitMs: 30 * 60_000, onStart: null, onEnd: null };
export function setHumanGate(o) { Object.assign(gateCfg, o); }
// 有验证就把窗口切到前面、提醒，等它消失（最多 waitMs）；没有验证立即返回 false，等到通过返回 true，超时抛错
export async function humanGate(page, log) {
  if (!(await hasCaptcha(page))) return false;
  return front(page, () => humanWait(page, log)); // 等人时这个页签一直在前台
}
async function humanWait(page, log) {
  const t0 = Date.now();
  await page.bringToFront().catch(() => {});
  gateCfg.onStart?.(page);
  let lastTip = t0;
  try {
    while (Date.now() - t0 < gateCfg.waitMs) {
      await sleep(5000);
      if (page.isClosed()) throw new CrawlError("等人过滑动验证时页面被关掉了");
      if (!(await hasCaptcha(page))) { log(`滑动验证已通过（等了 ${Math.round((Date.now() - t0) / 1000)} 秒），继续`); await sleep(3000); return true; }
      if (Date.now() - lastTip > 5 * 60_000) { lastTip = Date.now(); gateCfg.onStart?.(page, Math.round((Date.now() - t0) / 60000)); }
    }
  } finally { gateCfg.onEnd?.(page); }
  throw new CrawlError(`遇到滑动验证，等了 ${Math.round(gateCfg.waitMs / 60000)} 分钟没人处理`);
}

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
// 只提交一次，一直等到 timeoutMs（wait_min）；不再中途重新提交（1217.661）。restart / startMs 参数保留但不用
export async function waitNewFile(getScope, before, { timeoutMs, log, reopen, reopenEvery = 30000, restart, startMs = 120000, gate }) {
  const t0 = Date.now();
  let lastReopen = t0, lastMsg = 0;
  let every = rnd(reopenEvery * 0.75, reopenEvery * 1.5); // 每次刷新的间隔随机
  while (Date.now() - t0 < timeoutMs) {
    if (gate && (await gate())) lastReopen = 0;
    const scope = await getScope();
    if (scope) {
      const { rows } = await historyRows(scope).catch(() => ({ rows: [] }));
      const fresh = rows.filter((r) => !before.has(r.name));
      const ready = fresh.find((r) => r.ready);
      if (ready) return { scope, row: ready };
      const mins = Math.floor((Date.now() - t0) / 60000);
      if (Date.now() - lastMsg > 60000) { lastMsg = Date.now(); log(fresh.length ? `文件生成中（已等 ${mins} 分钟）：${fresh[0].text}` : `等新文件出现在导出记录里（已等 ${mins} 分钟）`); }
    }
    // 不再「120 秒没出新文件就重新提交」（负责人 12-17：大站点导出要很久，不能每 120 秒导出一次）：只提交一次，一直等到 wait_min
    if (reopen && Date.now() - lastReopen > every) { lastReopen = Date.now(); every = rnd(reopenEvery * 0.75, reopenEvery * 1.5); await reopen().catch(() => {}); }
    await sleep(rnd(2500, 5000));
  }
  throw new CrawlError(`等了 ${Math.round(timeoutMs / 60000)} 分钟，导出记录里没有出现可下载的新文件`);
}

// 点「下载」并存到 target（扩展名跟实际文件走）。下载事件没来时，可从紫鸟默认下载目录（exports.browser_download_dir）捞
let dirLock = Promise.resolve();
export async function download(page, row, target, opts) {
  return front(page, async () => {
    // 用下载目录捞文件时按「最新文件」认领，并行的几个站点要排队，免得拿错别的站点的文件
    if (!opts.fallbackDir) return download1(page, row, target, opts);
    const prev = dirLock; let done; dirLock = new Promise((r) => (done = r));
    await prev;
    try { return await download1(page, row, target, opts); } finally { done(); }
  });
}
async function download1(page, row, target, { fallbackDir, log, timeoutMs = 120000 }) {
  const context = page.context();
  const t0 = Date.now();
  let off = () => {};
  // 只认本页（和本页弹出的新页）的下载：同一个紫鸟店铺里几个站点并行时，别的页签的下载不能被这里接走
  const got = new Promise((res) => {
    const pops = [];
    const onPop = async (p) => { if ((await p.opener().catch(() => null)) === page) { pops.push(p); p.on("download", res); } };
    page.on("download", res);
    context.on("page", onPop);
    off = () => { page.off("download", res); pops.forEach((p) => p.off("download", res)); context.off("page", onPop); };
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
    await dl.delete().catch(() => {}); // 删掉浏览器下载列表里那个 GUID 名、无扩展名的临时副本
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
export async function open(page, url, log) { return front(page, () => open1(page, url, log)); }
async function open1(page, url, log) {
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
  await humanGate(page, log);
  // 新手引导气泡（「我知道了」）会挡住点击，先关掉
  for (const b of await page.getByRole("button", { name: /^我知道了$/ }).filter({ visible: true }).all().catch(() => [])) await b.click({ timeout: 3000 }).catch(() => {});
}

const btn = (scope, name) => scope.getByRole("button", { name }).filter({ visible: true });
const txt = (scope, s) => scope.getByText(s, { exact: true }).filter({ visible: true });
async function clickFirst(cands, what) {
  for (const c of cands) if (await c.count().catch(() => 0)) {
    await sleep(rnd(250, 900)); // 点之前随机停一下
    try { await c.first().click({ timeout: 10000 }); return; }
    catch (e) {
      // 常见原因：被引导气泡 / 浮层挡住。强制点一次，还不行就报出是哪个按钮
      try { await c.first().click({ timeout: 5000, force: true }); return; }
      catch { throw new CrawlError(`点「${what}」失败（可能被弹窗挡住）：${String(e.message).split("\n")[0]}`); }
    }
  }
  throw new CrawlError(`找不到「${what}」`);
}

// 页面上提示条（toast）的文字：点导出前先记一份，点完只把新冒出来的记进日志（页面常驻的公告条不算）
async function toastList(page) {
  return page.evaluate(() => [...document.querySelectorAll('[class*="toast" i], [class*="message-notice" i], [class*="notification" i], [role="alert"]')]
    .filter((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; })
    .map((el) => (el.innerText || "").trim().replace(/\s+/g, " ")).filter(Boolean)).catch(() => []);
}
async function logNewToasts(page, pre, log) {
  const now = [...new Set(await toastList(page))].filter((x) => !pre.includes(x) && !/在线支持回复/.test(x));
  if (now.length) log(`页面提示：${now.join(" / ").slice(0, 200)}`);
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

// 在当前打开的日历里翻到 y 年 m 月并点 d 日。日历是 TikTok 的 Pulse 组件（class 前缀 p- / core-，同一套结构）：
// 头部 .X-picker-header 里两个 .X-picker-header-label（「2026年」「12月」），左右各两个翻页图标（« ‹ … › »），
// 日期格 .X-picker-cell-in-view，不可选的带 -disabled。返回 "ok" 或失败原因。
async function pickDay(page, y, m, d) {
  // 1217.668（US 订单页「翻页次数超限」）加固：①页面上同时有别的日历时，只认最后弹出的那个弹层里的日历头；
  // ②年月从日历头整段文字里认（4 位数 = 年，「N月」/ 英文月份 / 1～12 = 月，不依赖两个 label 的先后）；
  // ③翻页按钮按位置找（日历头中线左边 = 往前，右边 = 往后；离中线远的是「跳一年」），用鼠标事件点（svg 图标没有 .click()）；
  // ④每点一次核对年月有没有变，没变就换下一个候选按钮，都不动就报出日历头文字和按钮，便于对照
  return page.evaluate(async ({ y, m, d }) => {
    const vis = (el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
    const sleep = (t) => new Promise((r) => setTimeout(r, t));
    const fire = (el) => { for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); };
    const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    const popOf = (el) => { let top = null; for (let x = el; x && x !== document.body; x = x.parentElement) { const ps = getComputedStyle(x).position; if (ps === "absolute" || ps === "fixed") top = x; } return top || document.body; };
    const ymOf = (h) => {
      const labels = [...h.querySelectorAll('[class*="header-label"], [class*="header-view"] > *, [class*="header-title"]')].filter(vis).map((x) => x.textContent.trim());
      const t = (labels.length ? labels.join(" ") : h.innerText).replace(/\s+/g, " ");
      const Y = Number((t.match(/\b(\d{4})\b|(\d{4})\s*年/) || []).slice(1).find(Boolean));
      let M = Number((t.match(/(\d{1,2})\s*月/) || [])[1]);
      if (!M) { const w = (t.toLowerCase().match(/jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec/) || [])[0]; if (w) M = MON[w]; }
      if (!M) M = Number((t.replace(String(Y), " ").match(/\b(\d{1,2})\b/) || [])[1]);
      return { y: Y, m: M >= 1 && M <= 12 ? M : NaN, text: t.slice(0, 40) };
    };
    const headsNow = () => {
      const hs = [...document.querySelectorAll('[class*="picker-header"]')].filter((h) => vis(h) && /(^|\s)[\w-]*picker-header(\s|$)/.test(String(h.className.baseVal ?? h.className)));
      if (!hs.length) return [];
      const pop = popOf(hs[hs.length - 1]); // 最后弹出的日历
      return [...new Set(hs)].filter((h) => popOf(h) === pop).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    };
    const navs = (h) => {
      const lab = [...h.querySelectorAll('[class*="header-label"], [class*="header-view"], [class*="header-title"]')];
      const inLab = (el) => lab.some((l) => l.contains(el));
      const raw = [...h.querySelectorAll('button, [role=button], [class*="prev"], [class*="next"], [class*="icon"], [class*="arrow"], svg')].filter((el) => vis(el) && !inLab(el));
      const els = [...new Set(raw.map((el) => el.closest('button, [role=button], [class*="prev"], [class*="next"]') && h.contains(el.closest('button, [role=button], [class*="prev"], [class*="next"]')) ? el.closest('button, [role=button], [class*="prev"], [class*="next"]') : el))]
        .filter((el, _, a) => !a.some((o) => o !== el && o.contains(el))) // 只留最外层（如 div.header-icon，不要它里面的 svg）
        .filter((el) => !/hidden|disabled/i.test(String(el.className.baseVal ?? el.className)));
      const hb = h.getBoundingClientRect(), mid = hb.left + hb.width / 2;
      const cx = (el) => { const b = el.getBoundingClientRect(); return b.left + b.width / 2; };
      const left = els.filter((el) => cx(el) < mid).sort((a, b) => cx(a) - cx(b)); // [« ‹]
      const right = els.filter((el) => cx(el) >= mid).sort((a, b) => cx(a) - cx(b)); // [› »]
      return { left, right };
    };
    const desc = (el) => `${el.tagName.toLowerCase()}.${String(el.className.baseVal ?? el.className).split(/\s+/).slice(0, 2).join(".")}`;
    let stuck = 0, tried = 0;
    for (let step = 0; step < 60; step++) {
      const hs = headsNow();
      if (!hs.length) return "没看到日历";
      const ps = hs.map((h) => ({ h, ...ymOf(h) }));
      if (ps.some((p) => !p.y || !p.m)) return `日历头读不出年月（${ps.map((p) => `「${p.text}」`).join("、")}）`;
      const hit = ps.find((p) => p.y === y && p.m === m);
      if (hit) {
        // 日期格：优先 title="YYYY-MM-DD"，其次本月格（in-view，不含上下月补位的格子）
        const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        const box = popOf(hit.h);
        const panel = (() => { for (let el = hit.h.parentElement; el && el !== box.parentElement; el = el.parentElement) if (el.querySelector('[class*="cell"]')) return el; return box; })();
        const cells = [...panel.querySelectorAll('[class*="cell"]')].filter(vis);
        const c = cells.find((x) => x.getAttribute("title") === iso)
          || cells.find((x) => /in-view/.test(x.className) && parseInt(x.textContent, 10) === d)
          || cells.find((x) => !/prev|next|other|outside|last-month|next-month/i.test(x.className) && x.textContent.trim() === String(d));
        if (!c) return "日历里没有这一天";
        if (/disabled/.test(c.className) || c.getAttribute("aria-disabled") === "true") return "这一天不可选（灰色）";
        fire(c.querySelector('[class*="inner"], div') || c); await sleep(300 + Math.random() * 400); return "ok";
      }
      const first = ps[0], last = ps[ps.length - 1], tgt = y * 12 + m, lo = first.y * 12 + first.m, hi = last.y * 12 + last.m;
      const back = tgt < lo;
      const { left, right } = navs(back ? first.h : last.h);
      const side = back ? left : right;
      if (!side.length) return `翻页按钮找不到（日历头「${(back ? first : last).text}」）`;
      const far = back ? lo - tgt >= 12 : tgt - hi >= 12;
      // 候选顺序：跳一年 / 跳一月，点了不动就轮到下一个
      const order = back ? (far ? [side[0], side.at(-1)] : [side.at(-1), side[0]]) : (far ? [side.at(-1), side[0]] : [side[0], side.at(-1)]);
      const btn = order[Math.min(tried, order.length - 1)];
      const before = `${first.y}-${first.m}`;
      fire(btn); await sleep(220 + Math.random() * 320);
      const nowH = headsNow(); const now = nowH.length ? ymOf(nowH[0]) : {};
      if (`${now.y}-${now.m}` === before) {
        stuck++; tried++;
        if (stuck >= 4) return `翻页点了没反应（日历头「${first.text}」，按钮 ${side.map(desc).join(" / ")}）`;
      } else { stuck = 0; tried = 0; }
    }
    return "翻页次数超限";
  }, { y, m, d });
}

// 日历里有「确认 / 确定」就点（只点日历内的，不点外层弹层的「导出」等按钮）
async function confirmPicker(page) {
  await page.evaluate(() => {
    const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const b = [...document.querySelectorAll("button")].filter(vis).find((b) => /^(确认|确定|OK)$/.test(b.innerText.trim()) && (() => {
      for (let el = b.parentElement, k = 0; el && k < 8; el = el.parentElement, k++) if (el.querySelector('[class*="picker-header"]')) return true;
      return false;
    })());
    if (b) b.click();
  }).catch(() => {});
  await sleep(1000);
}

// 读回的文字里依次能找到开始、结束日期（年月日 / 日月年 / 月日年 三种顺序都认）
function rangeShown(text, from, to) {
  const nums = (String(text).match(/\d+/g) || []).map(Number);
  const at = (start, iso) => {
    const [y, m, d] = iso.split("-").map(Number);
    for (let i = start; i + 2 < nums.length; i++) for (const p of [[y, m, d], [d, m, y], [m, d, y]]) if (nums[i] === p[0] && nums[i + 1] === p[1] && nums[i + 2] === p[2]) return i + 3;
    return -1;
  };
  const k = at(0, from);
  return k >= 0 && at(k, to) >= 0;
}

// 点 trigger 打开日历 → 点开始日 → 点结束日 → 确认 → 用 readBack() 读回核对
// 返回实际选上的结束日。结束日是今天且灰着（美国、墨西哥等时区还没到这一天）就退一天（负责人 12-17：返回到上一天截止即可）
const prevDay = (iso) => { const t = new Date(`${iso}T00:00:00Z`); t.setUTCDate(t.getUTCDate() - 1); return t.toISOString().slice(0, 10); };
const localToday = () => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; };
async function pickRange(page, trigger, from, to, readBack, log = () => {}) {
  await trigger.click({ timeout: 10000 });
  await sleep(1000);
  for (const [k, iso] of [["from", from], ["to", to]]) {
    const [y, m, d] = iso.split("-").map(Number);
    let r = await pickDay(page, y, m, d);
    if (r !== "ok" && k === "to" && /不可选/.test(r) && iso >= localToday() && prevDay(iso) >= from) {
      const p = prevDay(iso);
      r = await pickDay(page, ...p.split("-").map(Number));
      if (r === "ok") { log(`${iso} 在这个站点还选不了（当地还没到这一天），结束日改成 ${p}`); to = p; }
    }
    if (r !== "ok") throw new CrawlError(`日历上选不了 ${iso}：${r}`);
  }
  await confirmPicker(page);
  const shown = await readBack().catch(() => "");
  if (!rangeShown(shown, from, to)) throw new CrawlError(`日期没设上：想选 ${from} ~ ${to}，页面上是「${String(shown).replace(/\s+/g, " ").slice(0, 80) || "空"}」`);
  return to;
}
// 结束日退了一天时，文件名里的结束日跟着改
export const retarget = (target, to, to2) => (to2 && to2 !== to ? target.replace(`${to.slice(2).replace(/-/g, "")}.xlsx`, `${to2.slice(2).replace(/-/g, "")}.xlsx`) : target);

// 出错时留证据：截图 + 当前弹层 HTML
export async function evidence(page, dir, tag) { return front(page, () => evidence1(page, dir, tag)); }
async function evidence1(page, dir, tag) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const base = path.join(dir, `${tag}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`);
    await page.screenshot({ path: `${base}.png`, fullPage: false }).catch(() => {});
    const html = await page.evaluate(() => [...document.querySelectorAll("[data-zexp-layer]")].map((e) => e.outerHTML).join("\n\n") || document.body.outerHTML.slice(0, 300000)).catch(() => "");
    fs.writeFileSync(`${base}.html`, html);
    return `${base}.png`;
  } catch { return null; }
}

// 打开订单页的「导出订单」抽屉。多数站点是写着「导出」的按钮；US 是「找到 N 个订单」那一行右边只有图标的下载按钮（负责人 12-17 截图，1217.671）：
// 先找写着「导出」的，没有就在那一行的纯图标按钮里试——图标名 / aria-label 像下载、导出的先试，其余从右往左（「…更多」放最后），
// 点一个看「导出订单」抽屉出没出来，没出来按 Esc 换下一个（刷新、排序这类按钮点了无害）
async function openOrderExport(page, log = () => {}) {
  const named = btn(page, /^导出$/);
  if (await named.count().catch(() => 0)) { await clickFirst([named], "导出"); return layer(page, "导出订单"); }
  const keys = await page.evaluate(() => {
    const vis = (el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
    const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
    // 「找到 2226 个订单」的数字常在单独的 span 里（1217.672）：取 innerText 能匹配的最小元素，不只看自己的文字
    const re = /找到\s*[\d,]+\s*个订单/;
    const cnt = [...document.querySelectorAll("body *")].filter((el) => vis(el) && re.test(el.innerText || "") && (el.innerText || "").length < 200).sort((a, b) => a.innerText.length - b.innerText.length)[0] || null;
    // 真按钮（button / role=button）优先；class 像按钮的只在它不包着真按钮、也不在真按钮里面时才算（免得把整组按钮的外框当成一个按钮）
    const iconBtns = (root) => {
      const ok = (b) => vis(b) && b.querySelector("svg") && !(b.innerText || "").trim();
      const real = [...root.querySelectorAll("button, [role=button]")].filter(ok);
      const cls = [...root.querySelectorAll('[class*="button" i], [class*="btn" i]')].filter((b) => ok(b) && !b.matches("button, [role=button]") && !b.querySelector("button, [role=button]") && !b.parentElement?.closest("button, [role=button]"));
      return [...real, ...cls].filter((b, _, a) => !a.some((o) => o !== b && o.contains(b)));
    };
    let row = cnt, bs = [];
    for (let k = 0; row && row !== document.body && k < 8; k++, row = row.parentElement) { bs = iconBtns(row); if (bs.length >= 2) break; }
    // 那一行找不到：全页面图标按钮里只试名字像下载 / 导出的
    if (!bs.length) bs = iconBtns(document.body).filter((b) => /download|export|导出|下载/i.test(`${b.getAttribute("aria-label") || ""} ${b.getAttribute("title") || ""} ${b.innerHTML.slice(0, 2000)}`));
    if (!bs.length) return [{ diag: `${cnt ? `找到「${cnt.innerText.trim().slice(0, 30)}」那一行，` : "没找到「找到 N 个订单」，"}附近纯图标按钮 0 个` }];
    const name = (b) => `${b.getAttribute("aria-label") || ""} ${b.getAttribute("title") || ""} ${[...b.querySelectorAll("svg, use, path")].map((x) => `${x.getAttribute("class") || ""} ${x.getAttribute("href") || x.getAttribute("xlink:href") || ""}`).join(" ")}`;
    const x = (b) => b.getBoundingClientRect().left;
    const score = (b) => (/download|export|导出|下载/i.test(name(b)) ? 0 : /more|ellipsis|dots/i.test(name(b)) ? 2 : 1);
    return bs.sort((a, b) => score(a) - score(b) || x(b) - x(a)).map((b, i) => { const k = `IB${Date.now()}${i}`; b.setAttribute("data-zexp-ib", k); return { k, name: name(b).replace(/\s+/g, " ").trim().slice(0, 60) }; });
  }).catch(() => []);
  if (keys[0]?.diag) { log(`找导出按钮：${keys[0].diag}`); return null; }
  log(`找导出按钮：候选 ${keys.length} 个（${keys.map((x) => x.name || "无名称").join(" / ").slice(0, 200)}）`);
  for (const { k, name } of keys) {
    await sleep(rnd(300, 900));
    await page.locator(`[data-zexp-ib="${k}"]`).first().click({ timeout: 8000 }).catch(() => {});
    const dr = await layer(page, "导出订单", { timeoutMs: 4000 });
    if (dr) { log(`导出是图标按钮（${name || "无名称"}）`); return dr; }
    await page.keyboard.press("Escape").catch(() => {}); await sleep(rnd(600, 1200));
  }
  return null;
}

// ── 订单表：管理订单 → 筛选 → 订单创建时间 → 应用 → 导出 → 筛选出的订单 + Excel → 等导出历史记录里的新文件 → 下载
/** 订单数超过平台一次能导出的上限：还没点导出，调用方拆成几段再做 */
export class TooManyOrdersError extends Error {
  constructor(count, max) { super(`${count} 单，超过一次能导出的 ${max} 单`); this.count = count; }
}
const num = (s) => (s ? Number(String(s).replace(/,/g, "")) : 0);
export async function exportOrders(page, { url, from, to, target, waitMs, fallbackDir, log, max = Infinity }) {
  const { dr, before, count, to: to2 } = await front(page, () => ordersSubmit(page, { url, from, to, log, max }));
  target = retarget(target, to, to2);
  const { row, scope: sc } = await waitNewFile(async () => (await dr.isVisible().catch(() => false)) ? dr : await layer(page, "导出订单", { timeoutMs: 3000 }), before, {
    timeoutMs: waitMs, log, gate: () => humanGate(page, log),
    // 1217.665（B3）：订单等待时也定时关开「导出订单」抽屉让记录刷新（财务、联盟一直这样做）；间隔 45～90 秒随机。
    // 抽屉关不掉就不点，免得点到抽屉里的「导出」再提交一次
    reopenEvery: 60000,
    reopen: () => front(page, async () => {
      const d = await layer(page, "导出订单", { timeoutMs: 1500 });
      if (d) { await clickFirst([btn(d, /^关闭$/), d.locator("[aria-label*=close i]")], "关闭").catch(() => page.keyboard.press("Escape")); await sleep(rnd(800, 1600)); }
      if (await layer(page, "导出订单", { timeoutMs: 800 })) return;
      await openOrderExport(page, log);
    }),
    restart: () => front(page, async () => { const d = (await dr.count()) ? dr : await layer(page, "导出订单", { timeoutMs: 3000 }); if (!d) throw new CrawlError("重试导出时「导出订单」抽屉已关闭"); const pre = await toastList(page); await clickFirst([btn(d, /^导出$/)], "导出（抽屉里，重试）"); await sleep(1500); await logNewToasts(page, pre, log); }),
  });
  const r = await download(page, row, target, { fallbackDir, log });
  await front(page, () => clickFirst([btn(sc, /^关闭$/), sc.locator("[aria-label*=close i]")], "关闭").catch(() => page.keyboard.press("Escape")));
  return { ...r, rows: count ? Number(count.replace(/,/g, "")) : null, exported: row.name };
}
async function ordersSubmit(page, { url, from, to: to0, log, max }) {
  // 默认落在「待发货」页签：直接用 tab=all 打开「全部」（12-17 实测可用），没切过去再点页签
  const ua = new URL(url); ua.searchParams.set("tab", "all");
  await open(page, ua.toString(), log);
  await sleep(2000);
  if (!/tab=all/.test(page.url()) && !(await page.getByRole("tab", { name: /^全部/, selected: true }).filter({ visible: true }).count())) {
    await clickFirst([page.getByRole("tab", { name: /^全部/ }).filter({ visible: true })], "全部（订单页签）");
    await sleep(3000);
  }
  if (!/tab=all/.test(page.url()) && !(await page.getByRole("tab", { name: /^全部/, selected: true }).filter({ visible: true }).count())) throw new CrawlError("没切到「全部」页签");
  await clickFirst([btn(page, /^筛选/), txt(page, /^筛选(\s*\(\d+\))?$/)], "筛选");
  const drawer = await layer(page, "筛选项");
  if (!drawer) throw new CrawlError("点「筛选」后没看到「筛选项」抽屉");
  if (!/订单创建时间/.test(await drawer.innerText())) throw new CrawlError("筛选项第一行不是「订单创建时间」，请先在页面上手动改回");
  const oi = await rangeInputs(drawer, "订单创建时间");
  if (!oi) throw new CrawlError("找不到「订单创建时间」的自/至日期框");
  const to = await pickRange(page, oi[0], from, to0, async () => `${await oi[0].inputValue()} ${await oi[1].inputValue()}`, log);
  if (await drawer.isVisible().catch(() => false)) await clickFirst([btn(drawer, /^应用$/), txt(drawer, "应用")], "应用");
  await sleep(4000);
  const body = await page.locator("body").innerText();
  const count = (/找到\s*([\d,]+)\s*个订单/.exec(body) || [])[1];
  const shown = [fmtDate(from, "DD/MM/YYYY"), fmtDate(from, "MM/DD/YYYY"), fmtDate(from, "YYYY-MM-DD"), fmtDate(from, "YYYY/MM/DD")].some((s) => body.includes(s))
    && [fmtDate(to, "DD/MM/YYYY"), fmtDate(to, "MM/DD/YYYY"), fmtDate(to, "YYYY-MM-DD"), fmtDate(to, "YYYY/MM/DD")].some((s) => body.includes(s));
  if (!shown) throw new CrawlError(`点「应用」后页面上没显示 ${from} ~ ${to} 的筛选条件`);
  log(`筛选 ${from} ~ ${to}：找到 ${count ?? "?"} 个订单`);
  if (num(count) > max) throw new TooManyOrdersError(num(count), max);
  const dr = await openOrderExport(page, log);
  if (!dr) throw new CrawlError("打不开「导出订单」抽屉（没有写着「导出」的按钮，工具栏的图标按钮也都不是）");
  const before = await stableNames(dr, { timeoutMs: 10000 });
  const scope = (/筛选出的订单\s*\((\d[\d,]*)/.exec(await dr.innerText()) || [])[1];
  if (num(scope) > max) throw new TooManyOrdersError(num(scope), max);
  await clickFirst([dr.getByText(/^筛选出的订单/).filter({ visible: true })], "筛选出的订单");
  await clickFirst([dr.getByText("Excel", { exact: true }).filter({ visible: true })], "Excel");
  if (scope && count && scope.replace(/,/g, "") !== count.replace(/,/g, "")) log(`⚠️ 导出范围 ${scope} 单 ≠ 筛选结果 ${count} 单`);
  const pre0 = await toastList(page);
  await clickFirst([btn(dr, /^导出$/)], "导出（抽屉里）");
  await sleep(1500);
  await logNewToasts(page, pre0, log);
  return { dr, before, count, to };
}

// ── 财务表：财务 → 结算单 → 按订单查看 → 导出 → 选时间范围 → 确认 → 导出历史记录里等新文件 → 下载
export async function financeReady(page, { url, log }) { return front(page, () => financeReady1(page, { url, log })); }
async function financeReady1(page, { url, log }) {
  await open(page, url, log);
  // 两种页面：大多数站点是「结算单 → 按订单查看」；PHL 是「交易」页（已结算 / 待结算，右上「导出」「导出历史记录」，负责人 12-17 截图）
  const t0 = Date.now();
  let kind = null;
  while (!kind && Date.now() - t0 < 20000) {
    if (await page.getByRole("tab", { name: "结算单" }).filter({ visible: true }).count() || await txt(page, "结算单").count()) kind = "结算单";
    else if (await txt(page, "已结算").count() && await btn(page, /导出历史记录/).count()) kind = "交易";
    else await sleep(1000);
  }
  if (kind === "交易") {
    log("财务页是「交易」页（已结算 / 待结算），直接在「已结算」下导出");
    const tab = page.getByRole("tab", { name: "已结算" }).filter({ visible: true }); // 只点页签，不点表格里状态列的「已结算」
    if (await tab.count()) { await tab.first().click({ timeout: 10000 }).catch(() => {}); await sleep(1500); }
    return;
  }
  await clickFirst([page.getByRole("tab", { name: "结算单" }).filter({ visible: true }), txt(page, "结算单")], "结算单");
  await sleep(2000);
  await clickFirst([txt(page, "按订单查看")], "按订单查看");
  await sleep(2000);
}
// 页面上现在看得到的弹层标题（出错时写进原因，方便对照截图）
async function visibleLayers(page) {
  return page.evaluate(() => {
    const vis = (el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 250 && b.height > 80 && cs.visibility !== "hidden" && cs.display !== "none"; };
    return [...document.querySelectorAll('[role=dialog], [class*="popover" i], [class*="modal" i], [class*="drawer" i]')].filter(vis)
      .map((el) => el.innerText.replace(/\s+/g, " ").slice(0, 60)).filter(Boolean).slice(0, 3).join(" | ");
  }).catch(() => "");
}
// 财务页上的操作：导出历史记录（「已导出报告」，最新的排最上面）开/关、提交一段日期的导出
function financeKit(page, log) {
  const k = { hist: null };
  k.openHist = async () => {
    await clickFirst([btn(page, /导出历史记录/), txt(page, "导出历史记录")], "导出历史记录");
    return (k.hist = (await layer(page, "已导出报告", { timeoutMs: 10000 })) || (await layer(page, /^(导出历史记录|导出记录|已导出.*)$/, { timeoutMs: 5000 })));
  };
  k.scope = async () => (k.hist && (await k.hist.isVisible().catch(() => false)) ? k.hist : await k.openHist());
  k.closeHist = async () => { await page.keyboard.press("Escape").catch(() => {}); await sleep(800); if (await layer(page, "已导出报告", { timeoutMs: 500 })) { await clickFirst([btn(page, /导出历史记录/)], "导出历史记录").catch(() => {}); await sleep(800); } k.hist = null; };
  k.submit = async (from, to) => {
    await clickFirst([btn(page, /^导出$/)], "导出");
    const pop = (await layer(page, /请选择导出的时间范围/, { timeoutMs: 10000 })) || (await layer(page, /时间范围|结算日期|选择日期/, { timeoutMs: 5000 }));
    if (!pop) throw new CrawlError(`点「导出」后没看到选时间范围的弹窗（页面上的弹层：${(await visibleLayers(page)) || "没有"}）`);
    // 气泡里不是输入框，是写着「开始时间 - 结束时间」的框，点它出日历；选好后框里显示 DD/MM/YYYY - DD/MM/YYYY
    // 上一次选过的范围会留在框里（不再显示「开始时间」），这时点日期框本身
    const trig = pop.getByText(/^开始时间$/).filter({ visible: true });
    const shown = pop.getByText(/\d{2}\/\d{2}\/\d{4}/).filter({ visible: true });
    const inp = pop.locator("input").filter({ visible: true });
    const t = (await trig.count()) ? trig.first() : (await shown.count()) ? shown.first() : (await inp.count()) ? inp.first() : null;
    if (!t) throw new CrawlError(`时间范围弹窗里找不到日期框：${(await pop.innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 100)}`);
    const readBack = async () => `${await pop.innerText()} ${(await inp.evaluateAll((xs) => xs.map((x) => x.value).join(" ")).catch(() => ""))}`;
    const to2 = await pickRange(page, t, from, to, readBack, log);
    // 气泡里的按钮：取消 + 导出（12-17 实测），点「导出」
    const ok = pop.getByRole("button", { name: /^导出$/ }).filter({ visible: true });
    if (!(await ok.count())) throw new CrawlError("时间范围气泡里找不到「导出」按钮");
    const pre = await toastList(page);
    await ok.first().click({ timeout: 10000 });
    await sleep(2000);
    await logNewToasts(page, pre, log);
    if (await pop.isVisible().catch(() => false)) log(`⚠️ 点了「导出」气泡还在：${(await pop.innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 120)}`);
    await page.keyboard.press("Escape").catch(() => {});
    await sleep(1000);
    return to2;
  };
  for (const m of ["openHist", "closeHist", "submit"]) { const f = k[m]; k[m] = (...a) => front(page, () => f(...a)); }
  return k;
}

export async function exportFinance(page, { from, to, target, waitMs, fallbackDir, log }) {
  const k = financeKit(page, log);
  if (!(await k.openHist())) throw new CrawlError("点「导出历史记录」后没看到「已导出报告」");
  const before = await stableNames(k.hist, { timeoutMs: 8000 });
  await k.closeHist();
  target = retarget(target, to, await k.submit(from, to));
  const { row } = await waitNewFile(k.scope, before, {
    timeoutMs: waitMs, log, gate: () => humanGate(page, log), reopen: async () => { await k.closeHist(); await k.openHist(); },
    restart: async () => { await k.closeHist(); await sleep(30000); await k.submit(from, to); await k.openHist(); },
  });
  const r = await download(page, row, target, { fallbackDir, log });
  await k.closeHist();
  return { ...r, exported: row.name };
}

// 多个文件一起申请、一起等（负责人 12-17：财务多段、联盟多个订单类型）：按顺序逐个提交，每提交一个就在导出记录里
// 认领最上面新冒出来的文件名（后申请的在最上面），全部提交完再一起等生成，哪个好了先下哪个。
// k：openHist / closeHist / scope；items：[{ label, target, submit() }]，submit 返回 false = 不用导出（如 0 单）
// onEvent(item, kind, info)：kind = submitted / skipped / saved / failed
async function batchExport(page, k, items, { waitMs, fallbackDir, log, onEvent = () => {}, claimMs = waitMs }) {
  if (!(await k.openHist())) throw new CrawlError("打不开导出记录");
  const known = await stableNames(k.hist, { timeoutMs: 8000 }); // 已经有的 + 已认领的文件名
  await k.closeHist();
  // ① 逐个提交并认领文件名
  for (const it of items) {
    let claimed = null;
    for (let attempt = 1; attempt <= 1 && !claimed && !it.skipped; attempt++) { // 只提交一次，不重新提交（负责人 12-17）
      try {
        if ((await it.submit()) === false) { it.skipped = true; break; }
        const t0 = Date.now();
        let lastMsg = Date.now();
        while (!claimed && Date.now() - t0 < claimMs) {
          if (Date.now() - lastMsg > 60000) { lastMsg = Date.now(); log(`${it.label} 已提交 ${Math.floor((Date.now() - t0) / 60000)} 分钟，还在等记录里出现新文件`); }
          await humanGate(page, log);
          const sc = await k.scope();
          const { names } = sc ? await historyRows(sc).catch(() => ({ names: [] })) : { names: [] };
          const fresh = names.filter((x) => !known.has(x)); // 页面顺序 = 新的在上（「导出中」的行也算）
          if (fresh.length) { claimed = fresh[0]; if (fresh.length > 1) log(`⚠️ 记录里一下多了 ${fresh.length} 个新文件，按「最新在最上面」认领 ${claimed}`); }
          else await sleep(rnd(2500, 5000));
        }
        await k.closeHist();
      } catch (e) { it.error = String(e.message).split("\n")[0]; await k.closeHist().catch(() => {}); break; }
    }
    if (it.skipped) onEvent(it, "skipped");
    else if (claimed) { known.add(claimed); it.name = claimed; onEvent(it, "submitted", claimed); }
    else { it.error ??= `点了导出后等了 ${Math.round(claimMs / 60000)} 分钟，记录里一直没出现新文件，导出可能没成功`; onEvent(it, "failed", it.error); }
    if (it !== items.at(-1)) await sleep(rnd(4000, 12000)); // 两次提交之间随机隔几秒（1217.667 修：1217.665 把这行插在 if/else 中间，最后一项被误判失败）
  }
  // ② 一起等，谁好了先下谁
  const pending = () => items.filter((x) => x.name && !x.result && !x.error);
  const t0 = Date.now();
  let lastReopen = Date.now(), lastMsg = 0, every = rnd(30000, 60000);
  while (pending().length && Date.now() - t0 < waitMs) {
    if (await humanGate(page, log)) lastReopen = 0;
    if (Date.now() - lastReopen > every) { lastReopen = Date.now(); every = rnd(30000, 60000); await k.closeHist(); }
    const sc = await k.scope();
    if (sc) {
      for (const it of pending()) {
        const { rows } = await historyRows(sc).catch(() => ({ rows: [] }));
        const row = rows.find((x) => x.name === it.name);
        if (!row?.ready) continue;
        try { it.result = { ...(await download(page, row, it.target, { fallbackDir, log })), exported: it.name }; onEvent(it, "saved", it.result); }
        catch (e) { it.error = String(e.message).split("\n")[0]; onEvent(it, "failed", it.error); }
      }
      if (Date.now() - lastMsg > 30000 && pending().length) { lastMsg = Date.now(); log(`等 ${pending().length} 个文件生成：${pending().map((x) => `${x.label}=${x.name}`).join("，")}`); }
    }
    await sleep(rnd(2500, 5000));
  }
  for (const it of pending()) { it.error = `等了 ${Math.round(waitMs / 60000)} 分钟，${it.name} 还没生成好`; onEvent(it, "failed", it.error); }
  await k.closeHist().catch(() => {});
  return items;
}

// 财务多段：ranges [{ from, to, target, ... }]
export async function exportFinanceBatch(page, { ranges, waitMs, fallbackDir, log, onEvent }) {
  const k = financeKit(page, log);
  for (const r of ranges) { r.label = `${r.from}~${r.to}`; r.submit = async () => { r.target = retarget(r.target, r.to, await k.submit(r.from, r.to)); }; }
  return batchExport(page, k, ranges, { waitMs, fallbackDir, log, onEvent });
}

// ── 联盟订单：联盟订单 → 导出订单 → 逐个订单类型（达人订单 / 联盟服务商订单）→ 订单创建时间 = 上月整月 → Excel → 导出 → 导出记录里等新文件 → 下载
export async function affiliateTypes(page, { url, log }) { return front(page, () => affiliateTypes1(page, { url, log })); }
async function affiliateTypes1(page, { url, log }) {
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
        // 只取单个选项的文字（整组 radio-group 的文字含换行，要排除）
        const labels = radios.map((r) => (r.closest("label") || r.parentElement)?.innerText?.trim()).filter((s) => s && s.length < 20 && !/\n/.test(s));
        return [...new Set(labels)];
      }
    }
    return [];
  }).catch(() => []);
  await page.keyboard.press("Escape").catch(() => {});
  await sleep(800);
  return types;
}
function affiliateKit(page, log) {
  const k = { hist: null };
  k.openHist = async () => {
    if (!(await layer(page, /^已导出/, { timeoutMs: 800 }))) await clickFirst([btn(page, /导出记录/), txt(page, "导出记录")], "导出记录");
    return (k.hist = await layer(page, /^已导出/, { timeoutMs: 10000 }));
  };
  k.scope = async () => (k.hist && (await k.hist.isVisible().catch(() => false)) ? k.hist : await k.openHist());
  k.closeHist = async () => { await page.keyboard.press("Escape").catch(() => {}); await sleep(800); const l = await layer(page, /^已导出/, { timeoutMs: 500 }); if (l) await l.locator("[aria-label*=close i], [class*=close i]").first().click({ timeout: 3000 }).catch(() => {}); await sleep(500); k.hist = null; };
  // 提交一种订单类型的导出；0 单返回 false（不导出）
  k.submit = async (type, from, to, it = {}) => {
    await page.keyboard.press("Escape").catch(() => {});
    await clickFirst([btn(page, /^导出订单$/), txt(page, "导出订单")], "导出订单");
    const dr = await layer(page, "导出订单");
    if (!dr) throw new CrawlError("点「导出订单」后没看到「导出订单」抽屉");
    await clickFirst([dr.getByText(type, { exact: true }).filter({ visible: true })], `订单类型「${type}」`);
    await sleep(1000);
    // 开始/结束日期框只读，日历选日期后时间默认 00:00:00 / 23:59:59，点「确定」
    const ai = await rangeInputs(dr, "订单创建时间");
    if (!ai) throw new CrawlError("找不到「订单创建时间」的开始/结束日期框");
    await pickRange(page, ai[0], from, to, async () => `${await ai[0].inputValue()} ${await ai[1].inputValue()}`);
    await clickFirst([dr.getByText("Excel", { exact: true }).filter({ visible: true })], "Excel");
    await sleep(2000);
    const count = (/导出订单数量[:：]\s*([\d,]+)/.exec(await dr.innerText()) || [])[1];
    it.count = count;
    log(`${type} ${from} ~ ${to}：导出订单数量 ${count ?? "?"}`);
    if (count === "0") { await clickFirst([btn(dr, /^取消$/)], "取消").catch(() => page.keyboard.press("Escape")); return false; }
    const pre = await toastList(page);
    await clickFirst([btn(dr, /^导出$/)], "导出（抽屉里）");
    await sleep(2000);
    await logNewToasts(page, pre, log);
    await sleep(1000);
    return true;
  };
  for (const m of ["openHist", "closeHist", "submit"]) { const f = k[m]; k[m] = (...a) => front(page, () => f(...a)); }
  return k;
}

export async function exportAffiliate(page, { url, type, from, to, target, waitMs, fallbackDir, log }) {
  const k = affiliateKit(page, log);
  await open(page, url, log);
  if (!(await k.openHist())) throw new CrawlError("点「导出记录」后没看到「已导出」列表");
  const before = await stableNames(k.hist);
  await k.closeHist();
  const it = {};
  if (!(await k.submit(type, from, to, it))) return { file: null, rows: 0, skipped: "0 单，没有导出" };
  const { row } = await waitNewFile(k.scope, before, {
    timeoutMs: waitMs, log, gate: () => humanGate(page, log), reopen: async () => { await k.closeHist(); await k.openHist(); },
    restart: async () => { await k.closeHist(); await sleep(30000); await k.submit(type, from, to, it); await k.openHist(); },
  });
  const r = await download(page, row, target, { fallbackDir, log });
  await k.closeHist();
  return { ...r, rows: it.count ? Number(it.count.replace(/,/g, "")) : null, exported: row.name };
}

// 联盟多个订单类型一起申请：items [{ type, from, to, target, ... }]
export async function exportAffiliateBatch(page, { url, items, waitMs, fallbackDir, log, onEvent }) {
  const k = affiliateKit(page, log);
  await open(page, url, log);
  for (const it of items) { it.label = it.type; it.submit = () => k.submit(it.type, it.from, it.to, it); }
  return batchExport(page, k, items, { waitMs, fallbackDir, log, onEvent });
}
