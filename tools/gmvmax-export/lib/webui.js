import fs from "node:fs";
import path from "node:path";
// Ads Manager → GMV Max 页面操作（负责人 2027-01-02 截图，英文界面）：
//   下方 Campaign list → Product GMV Max → 左侧「Creatives」→ 右侧日期选整月 → Export → Aggregated
//   → 等 Export history 里「Creative data YYYY-MM-DD - YYYY-MM-DD」生成完 → 点它下载。
// 元素都按「看得见的文字 + 位置」找，不依赖 class 名。
// 0102.883：列表区的日期框、表格、Export 菜单是 ks-* 网页组件（shadow DOM 里，document.querySelectorAll 看不到；
//   SG 试跑实锤：页面 HTML 里只有 <ks-date-range-picker-940> 外壳），所以所有查找都走下面 G.* 的「穿透 shadow」遍历。
// ⚠️ 除「打开页面 → 切到 Creatives」外，其余步骤未在紫鸟里跑通过；每一步失败都会留截图 + 页面 HTML（含 shadow 内容）到 logs/。
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => Math.round(a + Math.random() * Math.max(0, b - a));
export class UiError extends Error {}
/** 列表里没数据（Export 一直灰、页面显示空表）：这个户这个月没跑 GMV Max。 */
export class NoDataError extends UiError {}

// 页面里用的辅助函数（每次 evaluate 前注入一次；导航后会丢，所以每次都检查）。所有遍历都穿透打开的 shadow root。
const GMX_SRC = `(() => {
  if (window.__gmx) return;
  const G = {};
  G.kids = (n) => { const out = []; if (n.shadowRoot) out.push(...n.shadowRoot.children); out.push(...n.children); return out; };
  G.all = (root) => { const out = []; const walk = (n) => { for (const c of G.kids(n)) { out.push(c); walk(c); } }; walk(root || document.body); return out; };
  G.vis = (el) => { const b = el.getBoundingClientRect(); if (!(b.width > 0 && b.height > 0)) return false; const cs = getComputedStyle(el); return cs.visibility !== "hidden" && cs.display !== "none"; };
  G.up = (el) => el.parentElement || (el.parentNode && el.parentNode.host) || null;
  G.contains = (a, b) => { for (let x = b; x; x = G.up(x)) if (x === a) return true; return false; };
  G.closest = (el, sel) => { for (let x = el; x; x = G.up(x)) if (x.matches && x.matches(sel)) return x; return null; };
  G.own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").replace(/\\s+/g, " ").trim();
  G.text = (el) => {
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") return el.value || "";
    const parts = [];
    const walk = (n) => {
      if (n.nodeType === 3) { parts.push(n.textContent); return; }
      if (n.nodeType !== 1 && n.nodeType !== 11) return;
      if (n.nodeType === 1) {
        const tag = n.tagName;
        if (tag === "STYLE" || tag === "SCRIPT" || tag === "TEMPLATE") return;
        const cs = getComputedStyle(n);
        if (cs.display === "none" || cs.visibility === "hidden") return;
        if (tag === "INPUT") { parts.push(" " + (n.value || "") + " "); return; }
        if (n.shadowRoot) { n.shadowRoot.childNodes.forEach(walk); return; }
        if (tag === "SLOT") { const as = n.assignedNodes({ flatten: true }); (as.length ? as : [...n.childNodes]).forEach(walk); return; }
      }
      n.childNodes.forEach(walk);
      if (n.nodeType === 1 && /^(DIV|P|LI|TR|TD|TH|BR|SECTION|UL|TABLE)$/.test(n.tagName)) parts.push(" ");
    };
    walk(el);
    return parts.join("").replace(/\\s+/g, " ").trim();
  };
  G.y = (el) => el.getBoundingClientRect().top + window.scrollY;
  G.unmark = (prefix) => G.all().forEach((e) => { const v = e.getAttribute("data-gmx"); if (v && v.startsWith(prefix)) e.removeAttribute("data-gmx"); });
  G.mark = (el, key) => { G.unmark(key); el.setAttribute("data-gmx", key); return key; };
  G.innermost = (list) => list.filter((el) => !list.some((o) => o !== el && G.contains(el, o)));
  G.outermost = (list) => list.filter((el) => !list.some((o) => o !== el && G.contains(o, el)));
  G.clickable = (el) => G.closest(el, "button,[role=button],[role=tab],[role=menuitem],[role=option],a,li") || (() => { for (let x = el; x; x = G.up(x)) if (/^KS-(BUTTON|ICON-BUTTON|DROPDOWN|MENU|TAB)/.test(x.tagName)) return x; return null; })() || el;
  G.disabled = (el) => { for (let x = el, i = 0; x && i < 5; x = G.up(x), i++) { if (x.hasAttribute && (x.hasAttribute("disabled") || x.getAttribute("aria-disabled") === "true" || /(^|[-_ ])disabled/i.test(String(x.getAttribute("class") || "")))) return true; } return false; };
  // 整页（含 shadow 内容）转成 HTML，失败留证用
  G.dump = () => {
    const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const ser = (n, d) => {
      if (d > 60) return "";
      if (n.nodeType === 3) return esc(n.textContent);
      if (n.nodeType !== 1) return "";
      const tag = n.tagName.toLowerCase();
      if (tag === "script" || tag === "style" || tag === "svg" || tag === "path") return tag === "svg" ? "<svg/>" : "";
      const attrs = [...n.attributes].filter((a) => !/^(style|elementtiming)$/.test(a.name)).map((a) => " " + a.name + '="' + esc(a.value).replace(/"/g, "&quot;") + '"').join("");
      let inner = "";
      if (n.shadowRoot) inner += '<template shadowrootmode="open">' + [...n.shadowRoot.childNodes].map((c) => ser(c, d + 1)).join("") + "</template>";
      if (tag === "input") inner += "<!-- value=" + esc(n.value) + " -->";
      inner += [...n.childNodes].map((c) => ser(c, d + 1)).join("");
      return "<" + tag + attrs + ">" + inner + "</" + tag + ">";
    };
    return ser(document.body, 0).slice(0, 3000000);
  };
  window.__gmx = G;
})()`;
async function ev(page, fn, arg) {
  await page.evaluate(GMX_SRC);
  return page.evaluate(fn, arg);
}

/** 失败留证：整页 HTML（含 shadow 里的内容），存成 base.deep.html。 */
export async function deepDump(page, file, fs) {
  try { const html = await ev(page, () => window.__gmx.dump()); fs.writeFileSync(file, html); return file; } catch { return null; }
}

/** 页面上「Campaign list」标题的纵坐标（下方列表区从这里往下）；没有返回 0。 */
async function listTop(page) {
  return ev(page, () => {
    const G = window.__gmx;
    const h = G.all().find((el) => /^(Campaign list|推广系列列表)$/i.test(G.own(el)));
    if (!h) return 0;
    h.scrollIntoView({ block: "start" });
    return G.y(h);
  }).catch(() => 0);
}

async function clickMarked(page, key, what) {
  const loc = page.locator(`[data-gmx="${key}"]`).first(); // Playwright 的 CSS 选择器本身穿透打开的 shadow root
  await sleep(rnd(300, 900));
  try { await loc.click({ timeout: 10000 }); }
  catch { try { await loc.click({ timeout: 5000, force: true }); } catch (e) { throw new UiError(`点「${what}」失败：${String(e.message).split("\n")[0]}`); } }
}

/** 打开广告户的 GMV Max 页，核对广告户。 */
export async function openDashboard(page, { url, advertiserId, name, log }) {
  for (let i = 1; i <= 3; i++) {
    try { await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 }); break; }
    catch (e) { if (i === 3) throw e; log(`  打开页面失败（${String(e.message).split("\n")[0].slice(0, 80)}），第 ${i} 次重试`); await sleep(3000); }
  }
  await page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
  if (/login|passport|sso/i.test(new URL(page.url()).pathname + new URL(page.url()).host)) throw new UiError(`跳到了登录页（${page.url().split("?")[0]}）：请先在紫鸟里打开这个环境登录一次 Ads Manager`);
  if (!page.url().includes(`aadvid=${advertiserId}`)) throw new UiError(`页面地址里不是这个广告户（现在：${page.url().slice(0, 160)}）`);
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    const ok = await ev(page, (n) => window.__gmx.text(document.body).includes(n), name).catch(() => false);
    if (ok) return;
    await sleep(2000);
  }
  throw new UiError(`60 秒内页面上没出现广告户名「${name}」，可能没切到这个户或页面没加载完`);
}

/** 下方列表切到 Product GMV Max → Creatives，等表头出现 Post ID。 */
export async function openCreatives(page, log) {
  const top = await listTop(page);
  if (!top) throw new UiError("找不到「Campaign list」列表区");
  await sleep(1500);
  const key = await ev(page, (top) => {
    const G = window.__gmx;
    const all = G.all().filter(G.vis);
    const out = {};
    const pgm = all.find((el) => G.own(el) === "Product GMV Max" && G.y(el) > top);
    if (pgm) out.pgm = G.mark(G.clickable(pgm), "pgm");
    // 下方的 Creatives：同一排旁边有 Products 和 Campaigns（页面最上面也有一个 Creatives 标签，要排除）
    for (const el of all.filter((e) => G.own(e) === "Creatives" && G.y(e) > top)) {
      let row = G.up(el);
      for (let i = 0; row && i < 6; i++, row = G.up(row)) {
        const t = G.text(row);
        if (/\bProducts\b/.test(t) && /\bCampaigns\b/.test(t) && t.length < 400) { out.cr = G.mark(G.clickable(el), "cr"); return out; }
      }
    }
    return out;
  }, top);
  if (key.pgm) await clickMarked(page, "pgm", "Product GMV Max");
  if (!key.cr) throw new UiError("找不到列表里的「Creatives」标签");
  await clickMarked(page, "cr", "Creatives");
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    const ok = await ev(page, () => { const G = window.__gmx; return G.all().some((el) => (G.own(el) === "Post ID" || (el.children.length === 0 && (el.textContent || "").trim() === "Post ID")) && G.vis(el)); }).catch(() => false);
    if (ok) { log("  已切到 Creatives"); return; }
    await sleep(1500);
  }
  throw new UiError("切到 Creatives 后 45 秒没看到表头「Post ID」");
}

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** 「Dec 1, 2026 – Dec 31, 2026」/「2026-12-01 - 2026-12-31」→ [start, end]（YYYY-MM-DD）；认不出返回 null。 */
export function parseRangeText(text) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  const iso = [...s.matchAll(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/g)].map((m) => `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`);
  if (iso.length === 2) return iso;
  const en = [...s.matchAll(/([A-Za-z]{3,9})\.? (\d{1,2}) ?, ?(\d{4})/g)].map((m) => { const mo = MON[m[1].slice(0, 3).toLowerCase()]; return mo ? `${m[3]}-${String(mo).padStart(2, "0")}-${m[2].padStart(2, "0")}` : null; }).filter(Boolean);
  return en.length === 2 ? en : null;
}
/** 日历头「2026 - 12」「2026年12月」「December 2026」「Dec 2026」→ {y, m}；认不出返回 null。 */
export function parseMonthHeader(text) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  let m = s.match(/^(\d{4}) ?[-/年.] ?(\d{1,2})月?$/);
  if (m) return { y: Number(m[1]), m: Number(m[2]) };
  m = s.match(/^([A-Za-z]{3,9})\.? (\d{4})$/);
  if (m && MON[m[1].slice(0, 3).toLowerCase()]) return { y: Number(m[2]), m: MON[m[1].slice(0, 3).toLowerCase()] };
  return null;
}

// 日期框文字：「Dec 26, 2026 – Jan 2, 2027」「2026-12-26 ~ 2027-01-02」「26/12/2026 - 02/01/2027」，后面可以带时区等小字
const RANGE_RE_SRC = "[A-Za-z]{3,9}\\.? \\d{1,2} ?, ?\\d{4} ?[–—~-] ?[A-Za-z]{3,9}\\.? \\d{1,2} ?, ?\\d{4}|\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2} ?[–—~-] ?\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}/\\d{1,2}/\\d{4} ?[–—~-] ?\\d{1,2}/\\d{1,2}/\\d{4}";

/**
 * 找「Campaign list」以下的日期框（文字像「Dec 26, 2026 – Jan 2, 2027」），打标记；返回 { box: 框里的文字 | "" | null }。
 * 只认列表区以下的：页面最上面概览区也有一个日期框（SG 截图），改它不影响列表和导出。
 * shadow 关着读不到文字时，退回认 <ks-date-range-picker-*> 外壳（box = ""）。找不到时 seen 列出带年份的短文字。
 */
async function markRangeBox(page, top) {
  return ev(page, ({ top, src }) => {
    const G = window.__gmx;
    const re = new RegExp(src);
    const below = G.all().filter((el) => G.vis(el) && G.y(el) >= top - 5);
    const hits = G.innermost(below.filter((el) => { const t = G.text(el); return t.length <= 90 && re.test(t); }));
    const pick = hits.sort((a, b) => G.y(a) - G.y(b))[0];
    if (pick) {
      const wrap = G.closest(pick, "[class*=picker i]"); // 点整个框，不点框里的某个字
      G.mark(wrap && G.text(wrap).length <= 120 ? wrap : pick, "range");
      return { box: G.text(pick).match(re)[0] };
    }
    const host = below.find((el) => /^KS-DATE-RANGE-PICKER/.test(el.tagName));
    if (host) { G.mark(host, "range"); return { box: "", host: true }; }
    const seen = [...new Set(below.filter((el) => el.children.length <= 2).map(G.text).filter((t) => t.length <= 60 && /20\d\d/.test(t)))].slice(0, 8);
    return { box: null, seen };
  }, { top, src: RANGE_RE_SRC });
}

/** 日历弹层：两个月份头（按左右排），打标记；给翻页箭头打标记（calprev = ‹，calnext = ›）。 */
async function calendarState(page) {
  return ev(page, () => {
    const G = window.__gmx;
    const re = /^(\d{4}) ?[-/年.] ?(\d{1,2})月?$|^[A-Za-z]{3,9}\.? \d{4}$/;
    const vis = G.all().filter(G.vis);
    const cls = (el, c) => (el.classList && el.classList.contains(c));
    // ks 日历（MX-NE 05:35 页面结构）：每个月一个 .date-grid；头 = .date-grid-header__labels 里两个按钮「December」「2026」；
    // 翻页 = 头两侧 .date-grid-header__controls 里的 ks-icon（chevron-left / chevron-right），另一侧带 --hidden。
    const ksHeads = vis.filter((el) => cls(el, "date-grid-header__labels")).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).slice(0, 2);
    if (ksHeads.length) {
      G.unmark("cal");
      ksHeads.forEach((h, i) => h.setAttribute("data-gmx", `calh${i}`));
      const arrow = (h, name) => {
        const hdr = G.closest(h, ".date-grid-header") || G.up(h);
        const ic = G.all(hdr).find((e) => e.tagName === "KS-ICON" && e.getAttribute("name") === name && G.vis(e) && !G.closest(e, ".date-grid-header__controls--hidden"));
        return ic ? (G.closest(ic, "ks-icon-button-940") || (() => { for (let x = ic; x; x = G.up(x)) if (/^KS-ICON-BUTTON/.test(x.tagName)) return x; return ic; })()) : null;
      };
      const prev = arrow(ksHeads[0], "chevron-left"), next = arrow(ksHeads[ksHeads.length - 1], "chevron-right");
      if (prev) prev.setAttribute("data-gmx", "calprev");
      if (next) next.setAttribute("data-gmx", "calnext");
      return { heads: ksHeads.map((h) => G.kids(h).map((c) => G.text(c)).filter(Boolean).join(" ") || G.text(h)), prev: !!prev, next: !!next, ks: true };
    }
    const heads = G.innermost(vis.filter((el) => { if (re.test(G.own(el))) return true; const t = G.text(el); return t.length < 20 && re.test(t) && G.kids(el).length <= 3; }));
    if (!heads.length) return { heads: [] };
    // 只要最后弹出的那个日历里的（遍历里靠后），同一行的最多两个
    const last = heads[heads.length - 1];
    const ly = last.getBoundingClientRect().top;
    const row = heads.filter((h) => Math.abs(h.getBoundingClientRect().top - ly) < 12).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).slice(0, 2);
    G.unmark("cal");
    row.forEach((h, i) => h.setAttribute("data-gmx", `calh${i}`));
    // 翻页箭头：和月份头同一行、纯图标 / « ‹ › » 的可点元素
    const L = row[0].getBoundingClientRect(), R = row[row.length - 1].getBoundingClientRect();
    const midY = (L.top + L.bottom) / 2;
    let root = row[0];
    for (let i = 0; i < 8 && G.up(root); i++) { root = G.up(root); if (row.every((h) => G.contains(root, h)) && root.getBoundingClientRect().width > R.right - L.left + 60) break; }
    const arrows = G.outermost(G.all(root).filter((el) => {
      if (!G.vis(el)) return false;
      const b = el.getBoundingClientRect();
      if (Math.abs((b.top + b.bottom) / 2 - midY) > 14 || b.width > 40 || b.height > 40) return false;
      const t = G.text(el);
      return t === "" ? (el.tagName.toLowerCase() === "svg" || G.all(el).some((c) => c.tagName.toLowerCase() === "svg") || /^KS-ICON/.test(el.tagName)) : /^[«‹›»<>]{1,2}$/.test(t);
    }));
    const left = arrows.filter((a) => a.getBoundingClientRect().right <= L.left + 2).sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left); // 近 → 远
    const right = arrows.filter((a) => a.getBoundingClientRect().left >= R.right - 2).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    if (left[0]) G.clickable(left[0]).setAttribute("data-gmx", "calprev");
    if (right[0]) G.clickable(right[0]).setAttribute("data-gmx", "calnext");
    return { heads: row.map((h) => (re.test(G.own(h)) ? G.own(h) : G.text(h))), prev: !!left[0], next: !!right[0] };
  });
}

/** 在第 panel 个月份面板里找日期格 day（按 1,2,3… 连续的那一串认本月，排除前后月的灰色格），打标记。 */
async function markDay(page, panel, day, tag) {
  return ev(page, ({ panel, day, tag }) => {
    const G = window.__gmx;
    const find = (k) => G.all().find((e) => e.getAttribute("data-gmx") === k);
    const h = find(`calh${panel}`);
    if (!h) return "没找到月份头";
    const other = find(`calh${1 - panel}`);
    if (h.classList && h.classList.contains("date-grid-header__labels")) {
      const grid = G.closest(h, ".date-grid");
      if (!grid) return "没找到月份面板（.date-grid）";
      const items = G.all(grid).filter((c) => c.classList && c.classList.contains("date-grid-body__date-item") && !c.classList.contains("date-grid-body__date-item--outside-current-period"));
      const el = items.find((c) => (c.textContent || "").trim() === String(day));
      if (!el) return `本月没有 ${day} 号（本月格子 ${items.length} 个）`;
      if (el.classList.contains("date-grid-body__date-item--disabled")) return `${day} 号是灰的不能选`;
      G.mark(el, tag);
      return "ok";
    }
    const hb = h.getBoundingClientRect();
    const cells = (el) => G.all(el).filter((c) => G.vis(c) && G.kids(c).length === 0 && /^\d{1,2}$/.test((c.textContent || "").trim()));
    // 面板 = 月份头往上找，第一个包含 ≥ 28 个纯数字小格子的元素；它不能同时包含另一个月份头
    let box = G.up(h);
    for (let i = 0; box && i < 10; i++, box = G.up(box)) {
      if (other && G.contains(box, other)) { box = null; break; }
      if (cells(box).length >= 28) break;
    }
    let list;
    if (box) list = cells(box);
    else {
      // 两个面板在同一个容器里：按横坐标落在本月份头下方那一半来分
      let root = G.up(h);
      for (let i = 0; root && i < 10 && cells(root).length < 56; i++) root = G.up(root);
      if (!root) return "没找到日期格";
      const ob = other?.getBoundingClientRect();
      const split = ob ? (Math.max(hb.right, ob.right) + Math.min(hb.left, ob.left)) / 2 : null;
      list = cells(root).filter((c) => { const x = (c.getBoundingClientRect().left + c.getBoundingClientRect().right) / 2; return split == null || (panel === 0 ? x < split : x >= split); });
    }
    list = list.filter((c) => c.getBoundingClientRect().top > hb.bottom - 2)
      .sort((a, b) => { const A = a.getBoundingClientRect(), B = b.getBoundingClientRect(); return Math.abs(A.top - B.top) > 4 ? A.top - B.top : A.left - B.left; });
    const n = list.map((c) => Number(c.textContent.trim()));
    const start = n.findIndex((v, i) => v === 1 && n[i + 1] === 2 && n[i + 2] === 3);
    if (start < 0) return `本月日期串没认出来（格子：${n.slice(0, 50).join(",")}）`;
    let end = start;
    while (end + 1 < n.length && n[end + 1] === n[end] + 1) end++;
    const idx = start + day - 1;
    if (idx > end) return `本月只有 ${n[end]} 天，没有 ${day} 号`;
    const el = list[idx];
    G.mark(G.closest(el, "td,[role=gridcell],button,[role=button]") || el, tag);
    return "ok";
  }, { panel, day, tag });
}

/** 把下方列表的日期设成 startDate ~ endDate（同一个月）。设完读回日期框核对（读不到文字时交给导出文件名核对）。 */
export async function setMonthRange(page, { startDate, endDate, log }) {
  const top = await listTop(page);
  const before = await markRangeBox(page, top);
  if (before.box == null) throw new UiError(`列表区找不到日期框（像「Dec 26, 2026 – Jan 2, 2027」）；列表区带年份的文字：${before.seen?.length ? before.seen.map((t) => `「${t}」`).join(" ") : "没有"}`);
  const cur = parseRangeText(before.box);
  if (cur && cur[0] === startDate && cur[1] === endDate) { log(`  日期已经是 ${startDate} ~ ${endDate}`); return; }
  await clickMarked(page, "range", "日期框");
  await sleep(1500);
  const [ty, tm] = startDate.split("-").map(Number);
  const lastDay = Number(endDate.slice(8, 10));
  let panel = -1;
  for (let step = 0; step < 48; step++) {
    const st = await calendarState(page);
    if (!st.heads.length) throw new UiError("点了日期框，没看到日历");
    const ms = st.heads.map(parseMonthHeader);
    panel = ms.findIndex((x) => x && x.y === ty && x.m === tm);
    if (panel >= 0) break;
    const first = ms[0];
    if (!first) throw new UiError(`日历的月份头认不出来：${st.heads.join(" / ")}`);
    const goBack = first.y * 12 + first.m > ty * 12 + tm;
    if (!(goBack ? st.prev : st.next)) throw new UiError(`日历上找不到${goBack ? "往前" : "往后"}翻月的箭头（月份头：${st.heads.join(" / ")}）`);
    await clickMarked(page, goBack ? "calprev" : "calnext", goBack ? "上个月" : "下个月");
    await sleep(rnd(400, 800));
  }
  if (panel < 0) throw new UiError(`翻了 48 次还没翻到 ${ty}-${tm}`);
  for (const [day, tag] of [[1, "calday1"], [lastDay, "calday2"]]) {
    const r = await markDay(page, panel, day, tag);
    if (r !== "ok") throw new UiError(`选 ${day} 号失败：${r}`);
    await clickMarked(page, tag, `${day} 号`);
    await sleep(rnd(500, 900));
  }
  // 有「确认 / Apply」按钮就点（getByRole 也穿透 shadow）
  const okKey = await ev(page, () => {
    const G = window.__gmx;
    const b = G.all().filter((e) => /^KS-BUTTON/.test(e.tagName) && G.vis(e) && /^(Confirm|Apply|OK|确认|确定|应用)$/.test(G.text(e))).pop();
    return b ? G.mark(b, "calok") : null;
  });
  if (okKey) { await sleep(rnd(300, 700)); await clickMarked(page, "calok", "Confirm"); }
  else {
    const confirm = page.getByRole("button", { name: /^(Confirm|Apply|OK|Done|确认|确定|应用)$/ }).filter({ visible: true });
    if (await confirm.count().catch(() => 0)) { await sleep(rnd(300, 700)); await confirm.last().click({ timeout: 8000 }).catch(() => {}); }
  }
  await sleep(1500);
  await page.keyboard.press("Escape").catch(() => {});
  await sleep(1000);
  const after = await markRangeBox(page, await listTop(page));
  const got = parseRangeText(after.box);
  if (got && (got[0] !== startDate || got[1] !== endDate)) throw new UiError(`日期没设对：框里现在是「${after.box}」，要的是 ${startDate} ~ ${endDate}`);
  if (!got) log(`  ⚠ 日期框文字读不到（${after.box === "" ? "组件不给读" : "没找到"}），靠导出文件名「Creative data ${startDate} - ${endDate}」核对`);
  else log(`  日期已设为 ${startDate} ~ ${endDate}`);
  await page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
}

/** 列表右上的 Export 按钮：{ found, disabled, empty }（empty = 列表显示无数据）。 */
async function exportButton(page, top) {
  return ev(page, (top) => {
    const G = window.__gmx;
    const vis = G.all().filter(G.vis);
    const el = vis.filter((e) => G.own(e) === "Export" && G.y(e) > top).pop();
    const empty = vis.some((e) => G.y(e) > top && (/^KS-EMPTY-STATE/.test(e.tagName) || /^(No data|No results|暂无数据)/i.test(G.own(e))));
    const loading = vis.some((e) => G.y(e) > top && /^KS-SPINNER/.test(e.tagName)) || vis.some((e) => G.y(e) > top && /skeleton/i.test(String(e.getAttribute("class") || "")));
    if (!el) return { found: false, empty, loading };
    const btn = G.clickable(el);
    G.mark(btn, "export");
    return { found: true, disabled: G.disabled(btn) || G.disabled(el), empty, loading };
  }, top);
}

/** 打开 Export 下拉（已经开着就不点）。返回是否看到了 Export history / Aggregated。 */
async function openExportMenu(page, top) {
  const shown = () => ev(page, () => { const G = window.__gmx; return G.all().some((el) => /^(Export history|Aggregated)$/.test(G.own(el)) && G.vis(el)); }).catch(() => false);
  if (await shown()) return true;
  const b = await exportButton(page, top);
  if (!b.found) throw new UiError("找不到列表右上的「Export」按钮");
  await clickMarked(page, "export", "Export");
  for (let i = 0; i < 10; i++) { await sleep(800); if (await shown()) return true; }
  return false;
}

/** Export history 里名字是 want 的记录：按从上到下，每条 { key, busy } */
async function historyEntries(page, want) {
  return ev(page, (want) => {
    const G = window.__gmx;
    const vis = G.all().filter(G.vis);
    // MX-NE 05:50：记录已生成（截图里「Creative data 2026-12-01 - 2026-12-31」+ 下载图标），但按全文完全相等没认出来 → 放宽：
    // 文字里有 Creative data + 起止日期（中间的横线、空格不限）就算
    const [s, e] = want.replace(/^Creative data /, "").split(" - ");
    const re = new RegExp("Creative data\\s*" + s + "\\s*[-–—~至]\\s*" + e);
    const leaf = G.innermost(vis.filter((el) => { const t = G.text(el); return t.length < want.length + 40 && re.test(t); }));
    const out = leaf.map((el, i) => {
      // 记录行 = 往上到文字明显变长前的那一层（含右侧转圈 / 下载图标）
      let row = el;
      for (let k = 0; k < 6 && G.up(row); k++) {
        const p = G.up(row);
        if (G.text(p).length > want.length + 40) break;
        row = p;
      }
      const all = [row, ...G.all(row)];
      const spinning = all.some((c) => /spin|loading|loader|rotat/i.test(String(c.getAttribute("class") || "")) || /^KS-SPINNER/.test(c.tagName) || (getComputedStyle(c).animationName || "none") !== "none");
      // 点右侧下载图标（ks-icon name 含 download），没有才点整行
      const ic = all.find((c) => c.tagName === "KS-ICON" && /download/i.test(c.getAttribute("name") || "") && G.vis(c));
      let btn = row;
      if (ic) { btn = ic; for (let x = ic, k = 0; x && x !== row && k < 4; x = G.up(x), k++) if (/^(BUTTON|A|KS-ICON-BUTTON|KS-BUTTON)/.test(x.tagName) || x.getAttribute("role") === "button") { btn = x; break; } }
      const key = `H${Date.now()}${i}`;
      btn.setAttribute("data-zexp-dl", key);
      row.setAttribute("data-zexp-row", key);
      return { key, busy: spinning, icon: !!ic, top: row.getBoundingClientRect().top };
    }).sort((a, b) => a.top - b.top);
    if (!out.length) out.seen = vis.filter((el) => /Creative data/.test(G.own(el)) || (G.kids(el).length === 0 && /Creative data/.test(el.textContent || ""))).map((el) => G.text(el).slice(0, 80)).slice(0, 5);
    return out.length ? out : { list: [], seen: out.seen };
  }, want).then((r) => (Array.isArray(r) ? r : Object.assign(r.list, { seen: r.seen })));
}

/**
 * 点 Export → Aggregated，等 Export history 里新生成的「Creative data start - end」，点它下载到 target。
 * download(page, row, target) 用 review-crawler 的下载函数（含下载目录兜底）。
 * 列表没数据（Export 一直灰 + 空表）→ 抛 NoDataError。
 */
export async function exportAggregated(page, { startDate, endDate, target, waitMs, log, download, gate, fg = (fn) => fn() }) {
  const want = `Creative data ${startDate} - ${endDate}`;
  // 等列表加载完、Export 能点（SG 截图：表格转骨架屏时 Export 是灰的）
  const t1 = Date.now();
  for (;;) {
    const b = await fg(async () => exportButton(page, await listTop(page)));
    if (b.found && !b.disabled) break;
    if (Date.now() - t1 > 90000) {
      if (b.empty || (b.found && b.disabled && !b.loading)) throw new NoDataError("列表没有数据（Export 是灰的），这个月应该没跑 GMV Max");
      throw new UiError(b.found ? "90 秒后 Export 按钮还是灰的（列表一直在加载）" : "找不到列表右上的「Export」按钮");
    }
    await sleep(3000);
  }
  // fg：并行时把「点页面」的几步切到前台排队做（review-crawler 的 front）；等文件生成时不占前台
  const before = await fg(() => startExport(page, want));
  log(`  已点 Aggregated，等 Export history 出现「${want}」（原来有 ${before.length} 条同名）`);
  const t0 = Date.now();
  let seenBusy = false, lastMsg = 0, tries = 0, reclicked = false, seenLogged = false;
  while (Date.now() - t0 < waitMs) {
    if (gate) await gate();
    await sleep(rnd(8000, 14000));
    const now = await fg(async () => ((await openExportMenu(page, await listTop(page)).catch(() => false)) ? historyEntries(page, want) : null));
    if (!now) continue;
    if (!now.length && now.seen?.length && !seenLogged) { seenLogged = true; log(`  Export history 里看到的文字：${now.seen.map((t) => `「${t}」`).join(" ")}（和要找的格式对不上）`); }
    const head = now[0];
    if (head?.busy) seenBusy = true;
    // 同名旧记录（比如上一次运行点出来的）：重点过一次还没有新记录，就下载现有这条（同一个日期范围，内容相同）
    const fresh = now.length > before.length || seenBusy || (reclicked && now.length > 0 && Date.now() - t0 > 90000);
    if (head && fresh && !head.busy) {
      tries++;
      // 0102.902：01-02 14:2x 11 站并行，PH 下载成功，其余全报「点了没反应 / 下载图标不见了」。
      // 原因：上面找记录和下面点下载不在同一次前台里，中间排队等别的站下载（PH 就占了 12 分钟），
      // 切走前台后 Export 下拉会自己收起，记下的图标位置就失效了。改为：轮到下载时再打开下拉、重新找记录再点。
      const locate = async () => {
        if (!(await openExportMenu(page, await listTop(page)))) throw new UiError("轮到下载时 Export 下拉打不开");
        const cur = await historyEntries(page, want);
        if (!cur[0]) throw new UiError(`轮到下载时 Export history 里找不到「${want}」`);
        if (cur[0].busy) throw new UiError("轮到下载时这条记录又在生成中");
        return { key: cur[0].key };
      };
      try {
        const r = await download(page, locate, target);
        return { ...r, waitedSec: Math.round((Date.now() - t0) / 1000) };
      } catch (e) {
        log(`  点下载没拿到文件（第 ${tries} 次）：${String(e.message).split("\n")[0]}`);
        if (tries >= 3) throw e;
      }
    }
    if (!fresh && !reclicked && Date.now() - t0 > 45000) {
      reclicked = true;
      log("  45 秒没看到新记录，再点一次 Aggregated");
      await fg(() => startExport(page, want)).catch((e) => log(`  再点失败：${String(e.message).split("\n")[0]}`));
      continue;
    }
    if (!fresh && Date.now() - t0 > 180000) throw new UiError(`点 Aggregated 3 分钟后，Export history 里没出现新的「${want}」（原来有 ${before.length} 条，现在 ${now.length} 条；日期可能没设上）`);
    if (Date.now() - lastMsg > 60000) { lastMsg = Date.now(); log(`  文件生成中（已等 ${Math.floor((Date.now() - t0) / 60000)} 分钟）`); }
  }
  throw new UiError(`等了 ${Math.round(waitMs / 60000)} 分钟，「${want}」还没生成完`);
}

async function startExport(page, want) {
  const top = await listTop(page);
  if (!(await openExportMenu(page, top))) throw new UiError("点了 Export，没看到 Aggregated / Export history");
  const before = await historyEntries(page, want);
  const agg = await ev(page, () => {
    const G = window.__gmx;
    const el = G.all().find((e) => G.own(e) === "Aggregated" && G.vis(e));
    if (!el) return false;
    // MX-NE 05:35 页面：Aggregated 是 <ks-text> 放在 div.granularityItem-* 里，外层是整个 <ks-dropdown-menu>。
    // 原来用 G.clickable 往上找，找到的是整个下拉菜单外壳，点了等于没点（负责人 01-02「点不到 Aggregated」）。
    const item = G.closest(el, "[class*=granularityItem],[data-uid*=granularityitem]");
    const target = item || G.closest(el, "button,[role=button],[role=menuitem],[role=option],li") || el;
    G.mark(target, "agg");
    return true;
  });
  if (!agg) throw new UiError("Export 下拉里找不到「Aggregated」");
  await clickMarked(page, "agg", "Aggregated");
  return before;
}


/**
 * 点 Export history 记录右侧的下载图标并存到 target（0102.890）。
 * MX-NE 05:51：review-crawler 的 download 用 locator.click，图标在下拉弹层（shadow + 顶层）里，Playwright 判定一直不可点 → 15 秒超时 ×3。
 * 改为：算出图标中心坐标，像人一样用鼠标点；收不到下载事件再在页面里直接触发 click；都没有再去下载目录找新文件。
 */
export async function mouseDownload(page, row, target, { fallbackDir = "", log = () => {}, timeoutMs = 120000 } = {}) {
  const context = page.context();
  const t0 = Date.now();
  // 0102.891：MX-NE 06:13 报「下载图标不见了」= 标记的元素宽高为 0（外壳类组件 display:contents 没有自己的框）。
  // 依次取：标记元素 → 它里面第一个有大小的 → 它外面第一个有大小的 → 整条记录的最右端（负责人：点最右侧下载按钮）
  const pos = await ev(page, (key) => {
    const G = window.__gmx;
    const find = (a) => G.all().find((e) => e.getAttribute(a) === key);
    const el = find("data-zexp-dl"), row = find("data-zexp-row");
    if (!el && !row) return { err: "没找到" };
    const sz = (e) => { const b = e.getBoundingClientRect(); return b.width > 2 && b.height > 2 ? b : null; };
    const ctr = (b, how, tag) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2, how, tag });
    if (el) {
      let b = sz(el); if (b) return ctr(b, "图标", el.tagName);
      const d = G.all(el).find((c) => sz(c)); if (d) return ctr(sz(d), "图标内层", d.tagName);
      for (let x = G.up(el), k = 0; x && k < 4 && x !== row; x = G.up(x), k++) { b = sz(x); if (b && b.width < 80) return ctr(b, "图标外层", x.tagName); }
    }
    let r = row && sz(row);
    if (!r && row) { const d = G.all(row).filter((c) => sz(c)); if (d.length) { const bs = d.map((c) => c.getBoundingClientRect()); r = { left: Math.min(...bs.map((q) => q.left)), right: Math.max(...bs.map((q) => q.right)), top: Math.min(...bs.map((q) => q.top)), bottom: Math.max(...bs.map((q) => q.bottom)) }; } }
    if (!r) return { err: "记录宽高为 0" };
    return { x: r.right - 18, y: (r.top + r.bottom) / 2, how: "记录最右端", tag: row.tagName };
  }, row.key);
  if (!pos || pos.err) throw new UiError(`下载图标不见了（${pos?.err || "页面没返回"}，下拉菜单可能关了）`);
  // 0102.902：点之前确认这个坐标上真的是这条记录（下拉收起、被别的东西盖住时直接改用页面内点击）
  const onTarget = await ev(page, ({ key, x, y }) => {
    const G = window.__gmx;
    const row = G.all().find((e) => e.getAttribute("data-zexp-row") === key);
    let e = document.elementFromPoint(x, y);
    for (let k = 0; e && e.shadowRoot && k < 10; k++) { const d = e.shadowRoot.elementFromPoint(x, y); if (!d || d === e) break; e = d; }
    return !!(row && e && (G.contains(row, e) || G.contains(e, row)));
  }, { key: row.key, x: pos.x, y: pos.y }).catch(() => true);
  log(`  点下载：${pos.how}（${pos.tag}，坐标 ${Math.round(pos.x)},${Math.round(pos.y)}${onTarget ? "" : "，这个位置上不是这条记录"}）`);
  // 0102.899：MX-NE 13:5x 日志——鼠标点了其实有效，但下载事件 20 秒后才到，被当成没反应又点了一次，
  // 浏览器里就多出几个 GUID 名、没扩展名的临时文件（负责人「本地打不开」）。改为：整段只挂一个监听，
  // 鼠标点后等 60 秒；还没有再页面内点一次、再等 60 秒；拿到第一个后，之后 10 秒内多来的下载直接删掉。
  const got = [];
  let wake = () => {};
  const onDl = (d) => { got.push(d); wake(); };
  const pops = [];
  const onPop = async (pg) => { if ((await pg.opener().catch(() => null)) === page) { pops.push(pg); pg.on("download", onDl); } };
  page.on("download", onDl);
  context.on("page", onPop);
  const waitDl = (ms) => got.length ? Promise.resolve(got[0]) : Promise.race([new Promise((r) => { wake = () => r(got[0]); }), sleep(ms).then(() => got[0] || null)]);
  let dl = null;
  const inPage = () => ev(page, (key) => {
    const G = window.__gmx;
    const el = G.all().find((e) => e.getAttribute("data-zexp-dl") === key) || G.all().find((e) => e.getAttribute("data-zexp-row") === key);
    if (!el) return;
    const inner = el.shadowRoot?.querySelector("button") || G.all(el).find((c) => c.tagName === "BUTTON") || el;
    inner.click();
  }, row.key).catch(() => {});
  try {
    if (onTarget) {
      await page.mouse.click(pos.x, pos.y);
      dl = await waitDl(60000);
    }
    if (!dl) {
      log(onTarget ? "  鼠标点下载 60 秒没反应，改在页面里直接点" : "  改在页面里直接点");
      await inPage();
      dl = await waitDl(60000);
    }
  } finally {
    // 拿到了就再等 10 秒把重复的下载清掉；没拿到立刻撤监听
    const cleanup = () => { page.off("download", onDl); pops.forEach((x) => x.off("download", onDl)); context.off("page", onPop); got.slice(1).forEach((d) => d.delete().catch(() => {})); };
    if (dl) setTimeout(cleanup, 10000); else cleanup();
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const fix = (name) => { const ext = path.extname(name || "").toLowerCase(); return ext && ext !== path.extname(target).toLowerCase() ? target.replace(/\.[^.]+$/, ext) : target; };
  if (dl) {
    const out = fix(dl.suggestedFilename());
    const tmp = `${out}.part`;
    await dl.saveAs(tmp);
    fs.renameSync(tmp, out);
    await dl.delete().catch(() => {});
    log(`  下载地址：${String(dl.url()).replace(/[?#].*$/, "").slice(0, 120)}`);
    return { file: out, via: "下载事件", original: dl.suggestedFilename() };
  }
  if (!fallbackDir) throw new UiError("点了下载图标但没收到下载事件（紫鸟的下载可能直接存进了浏览器下载目录：在 ../review-crawler/config.json 的 exports.browser_download_dir 填那个目录后重试）");
  log(`  没收到下载事件，去 ${fallbackDir} 找新文件`);
  while (Date.now() - t0 < timeoutMs) {
    const hit = fs.readdirSync(fallbackDir).filter((n) => /\.(xlsx|csv)$/i.test(n))
      .map((n) => ({ n, st: fs.statSync(path.join(fallbackDir, n)) })).filter((x) => x.st.mtimeMs >= t0 - 5000)
      .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)[0];
    if (hit) { await sleep(2000); const out = fix(hit.n); fs.copyFileSync(path.join(fallbackDir, hit.n), out); return { file: out, via: `下载目录 ${hit.n}`, original: hit.n }; }
    await sleep(2000);
  }
  throw new UiError(`下载目录 ${fallbackDir} 里 ${Math.round(timeoutMs / 1000)} 秒内没有新文件`);
}
