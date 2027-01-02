// Ads Manager → GMV Max 页面操作（负责人 2027-01-02 截图，英文界面）：
//   下方 Campaign list → Product GMV Max → 左侧「Creatives」→ 右侧日期选整月 → Export → Aggregated
//   → 等 Export history 里「Creative data YYYY-MM-DD - YYYY-MM-DD」生成完 → 点它下载。
// 元素都按「看得见的文字 + 位置」找，不依赖 class 名。⚠️ 未在紫鸟里实跑过，每一步失败都会留截图 + HTML（logs/）。
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => Math.round(a + Math.random() * Math.max(0, b - a));
export class UiError extends Error {}

/** 页面上「Campaign list」标题的纵坐标（下方列表区从这里往下）；没有返回 0。 */
async function listTop(page) {
  return page.evaluate(() => {
    const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
    const h = [...document.querySelectorAll("body *")].find((el) => /^(Campaign list|推广系列列表)$/i.test(own(el)));
    if (!h) return 0;
    h.scrollIntoView({ block: "start" });
    return h.getBoundingClientRect().top + window.scrollY;
  }).catch(() => 0);
}

async function clickMarked(page, attr, key, what) {
  const loc = page.locator(`[${attr}="${key}"]`).first();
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
    const ok = await page.evaluate((n) => (document.body?.innerText || "").includes(n), name).catch(() => false);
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
  const key = await page.evaluate((top) => {
    const vis = (el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
    const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
    const y = (el) => el.getBoundingClientRect().top + window.scrollY;
    const all = [...document.querySelectorAll("body *")].filter(vis);
    const pgm = all.find((el) => own(el) === "Product GMV Max" && y(el) > top);
    const mark = (el, k) => { const c = el.closest("button,[role=tab],[role=button],a,li") || el; c.setAttribute("data-gmx", k); return k; };
    const out = {};
    if (pgm) out.pgm = mark(pgm, "pgm");
    // 下方的 Creatives：同一排旁边有 Products 和 Campaigns（页面最上面也有一个 Creatives 标签，要排除）
    const cands = all.filter((el) => own(el) === "Creatives" && y(el) > top);
    for (const el of cands) {
      let row = el.parentElement;
      for (let i = 0; row && i < 5; i++, row = row.parentElement) {
        const t = row.innerText || "";
        if (/\bProducts\b/.test(t) && /\bCampaigns\b/.test(t) && t.length < 400) { out.cr = mark(el, "cr"); return out; }
      }
    }
    return out;
  }, top);
  if (key.pgm) await clickMarked(page, "data-gmx", "pgm", "Product GMV Max");
  if (!key.cr) throw new UiError("找不到列表里的「Creatives」标签");
  await clickMarked(page, "data-gmx", "cr", "Creatives");
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    const ok = await page.evaluate(() => [...document.querySelectorAll("th,[role=columnheader],div,span")].some((el) => (el.textContent || "").trim() === "Post ID" && el.getBoundingClientRect().width > 0)).catch(() => false);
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
  const en = [...s.matchAll(/([A-Za-z]{3,9})\.? (\d{1,2}), (\d{4})/g)].map((m) => { const mo = MON[m[1].slice(0, 3).toLowerCase()]; return mo ? `${m[3]}-${String(mo).padStart(2, "0")}-${m[2].padStart(2, "0")}` : null; }).filter(Boolean);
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
const RANGE_RE_SRC = "[A-Za-z]{3,9}\\.? \\d{1,2}, \\d{4} ?[–—~-] ?[A-Za-z]{3,9}\\.? \\d{1,2}, \\d{4}|\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2} ?[–—~-] ?\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}/\\d{1,2}/\\d{4} ?[–—~-] ?\\d{1,2}/\\d{1,2}/\\d{4}";

/**
 * 找列表区的日期框（文字像「Dec 26, 2026 – Jan 2, 2027」），打标记；返回框里的文字或 null。
 * 先找「Campaign list」以下的；没有再找整页离列表最近的（SG 这种没跑广告的户，日期框可能在别处）。
 * 找不到时 out.seen 记下页面上带年份的短文字，报错时给人看。
 */
async function markRangeBox(page, top, out = {}) {
  const r = await page.evaluate(({ top, src }) => {
    const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const y = (el) => el.getBoundingClientRect().top + window.scrollY;
    const re = new RegExp(src);
    const text = (el) => (el.tagName === "INPUT" ? el.value : el.innerText || "").replace(/\s+/g, " ").trim();
    const cands = [];
    for (const el of document.querySelectorAll("body *")) {
      if (!vis(el)) continue;
      const t = text(el);
      let hit = t.length <= 80 && re.test(t);
      if (!hit) {
        // 开始、结束是两个输入框的写法
        const ins = [...el.querySelectorAll(":scope > input, :scope > * > input")].filter(vis);
        hit = ins.length === 2 && /\d{4}/.test(ins[0].value) && /\d{4}/.test(ins[1].value) && (el.innerText || "").length < 80;
      }
      if (hit) cands.push(el);
    }
    const inner = cands.filter((el) => !cands.some((o) => o !== el && el.contains(o))); // 最里层
    const pick = inner.filter((el) => y(el) >= top).sort((a, b) => y(a) - y(b))[0]
      || inner.sort((a, b) => Math.abs(y(a) - top) - Math.abs(y(b) - top))[0];
    if (!pick) {
      const seen = [...new Set([...document.querySelectorAll("body *")].filter((el) => vis(el) && el.children.length <= 2)
        .map((el) => text(el)).filter((t) => t.length <= 60 && /20\d\d/.test(t)))].slice(0, 8);
      return { box: null, seen };
    }
    document.querySelectorAll("[data-gmx=range]").forEach((e) => e.removeAttribute("data-gmx"));
    pick.setAttribute("data-gmx", "range");
    const ins = [...pick.querySelectorAll("input")];
    return { box: ins.length === 2 ? `${ins[0].value} - ${ins[1].value}` : (text(pick).match(re)?.[0] ?? text(pick)) };
  }, { top, src: RANGE_RE_SRC });
  out.seen = r.seen ?? [];
  return r.box;
}

/** 日历弹层：两个月份头（按左右排），打标记；给翻页箭头打标记（prev1 = ‹，next1 = ›）。 */
async function calendarState(page) {
  return page.evaluate(() => {
    const vis = (el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
    const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
    const full = (el) => (el.innerText || "").replace(/\s+/g, " ").trim();
    const re = /^(\d{4}) ?[-/年.] ?(\d{1,2})月?$|^[A-Za-z]{3,9}\.? \d{4}$/;
    const heads = [...document.querySelectorAll("body *")].filter((el) => vis(el) && (re.test(own(el)) || (re.test(full(el)) && full(el).length < 20 && el.children.length <= 3)))
      .filter((el, _, a) => !a.some((o) => o !== el && el.contains(o))); // 最里层
    if (!heads.length) return { heads: [] };
    // 只要最后弹出的那个日历里的（DOM 里靠后），同一行的最多两个
    const last = heads[heads.length - 1];
    const ly = last.getBoundingClientRect().top;
    const row = heads.filter((h) => Math.abs(h.getBoundingClientRect().top - ly) < 12).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    document.querySelectorAll("[data-gmx^=cal]").forEach((e) => e.removeAttribute("data-gmx"));
    row.forEach((h, i) => h.setAttribute("data-gmx", `calh${i}`));
    // 翻页箭头：和月份头同一行、纯图标 / « ‹ › » 的可点元素
    const L = row[0].getBoundingClientRect(), R = row[row.length - 1].getBoundingClientRect();
    const midY = (L.top + L.bottom) / 2;
    let root = row[0];
    for (let i = 0; i < 6 && root.parentElement; i++) { root = root.parentElement; if (row.every((h) => root.contains(h)) && root.getBoundingClientRect().width > R.right - L.left) break; }
    const arrows = [...root.querySelectorAll("button, [role=button], span, i, svg, div")].filter((el) => {
      if (!vis(el)) return false;
      const b = el.getBoundingClientRect();
      if (Math.abs((b.top + b.bottom) / 2 - midY) > 14 || b.width > 40 || b.height > 40) return false;
      const t = (el.innerText || "").trim();
      return t === "" ? !!(el.querySelector("svg") || el.tagName.toLowerCase() === "svg") : /^[«‹›»<>]{1,2}$/.test(t);
    }).filter((el, _, a) => !a.some((o) => o !== el && o.contains(el))); // 最外层
    const left = arrows.filter((a) => a.getBoundingClientRect().right <= L.left + 2).sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left); // 近 → 远
    const right = arrows.filter((a) => a.getBoundingClientRect().left >= R.right - 2).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    if (left[0]) left[0].setAttribute("data-gmx", "calprev");
    if (right[0]) right[0].setAttribute("data-gmx", "calnext");
    return { heads: row.map((h) => (own(h) || full(h))), prev: !!left[0], next: !!right[0] };
  });
}

/** 在第 panel 个月份面板里找日期格 day（按 1,2,3… 连续的那一串认本月，排除前后月的灰色格），打标记。 */
async function markDay(page, panel, day, tag) {
  return page.evaluate(({ panel, day, tag }) => {
    const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const h = document.querySelector(`[data-gmx="calh${panel}"]`);
    if (!h) return "没找到月份头";
    const hb = h.getBoundingClientRect();
    // 面板 = 月份头往上找，第一个包含 ≥ 28 个纯数字小格子的元素；它不能同时包含另一个月份头
    let box = h.parentElement;
    const other = document.querySelector(`[data-gmx="calh${1 - panel}"]`);
    const cells = (el) => [...el.querySelectorAll("*")].filter((c) => vis(c) && c.children.length === 0 && /^\d{1,2}$/.test((c.textContent || "").trim()));
    for (let i = 0; box && i < 8; i++, box = box.parentElement) {
      if (other && box.contains(other)) { box = null; break; }
      if (cells(box).length >= 28) break;
    }
    let list;
    if (box) list = cells(box);
    else {
      // 两个面板在同一个容器里：按横坐标落在本月份头下方那一半来分
      let root = h.parentElement;
      for (let i = 0; root && i < 8 && cells(root).length < 56; i++) root = root.parentElement;
      if (!root) return "没找到日期格";
      const ob = other?.getBoundingClientRect();
      const split = ob ? (Math.max(hb.right, ob.right) + Math.min(hb.left, ob.left)) / 2 : null;
      list = cells(root).filter((c) => { const x = (c.getBoundingClientRect().left + c.getBoundingClientRect().right) / 2; return split == null || (panel === 0 ? x < split : x >= split); });
    }
    list = list.filter((c) => c.getBoundingClientRect().top > hb.bottom - 2);
    const n = list.map((c) => Number(c.textContent.trim()));
    const start = n.findIndex((v, i) => v === 1 && n[i + 1] === 2 && n[i + 2] === 3);
    if (start < 0) return `本月日期串没认出来（格子：${n.slice(0, 50).join(",")}）`;
    let end = start;
    while (end + 1 < n.length && n[end + 1] === n[end] + 1) end++;
    const idx = start + day - 1;
    if (idx > end) return `本月只有 ${n[end]} 天，没有 ${day} 号`;
    const el = list[idx];
    const c = el.closest("td,[role=gridcell],button,[role=button]") || el;
    c.setAttribute("data-gmx", tag);
    return "ok";
  }, { panel, day, tag });
}

/** 把下方列表的日期设成 startDate ~ endDate（同一个月）。设完读回日期框核对。 */
export async function setMonthRange(page, { startDate, endDate, log }) {
  const top = await listTop(page);
  const info = {};
  const before = await markRangeBox(page, top, info);
  if (!before) throw new UiError(`找不到日期框（像「Dec 26, 2026 – Jan 2, 2027」）；页面上带年份的文字：${info.seen.length ? info.seen.map((t) => `「${t}」`).join(" ") : "没有"}`);
  const cur = parseRangeText(before);
  if (cur && cur[0] === startDate && cur[1] === endDate) { log(`  日期已经是 ${startDate} ~ ${endDate}`); return; }
  await clickMarked(page, "data-gmx", "range", "日期框");
  await sleep(1200);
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
    await clickMarked(page, "data-gmx", goBack ? "calprev" : "calnext", goBack ? "上个月" : "下个月");
    await sleep(rnd(400, 800));
  }
  if (panel < 0) throw new UiError(`翻了 48 次还没翻到 ${ty}-${tm}`);
  for (const [day, tag] of [[1, "calday1"], [lastDay, "calday2"]]) {
    const r = await markDay(page, panel, day, tag);
    if (r !== "ok") throw new UiError(`选 ${day} 号失败：${r}`);
    await clickMarked(page, "data-gmx", tag, `${day} 号`);
    await sleep(rnd(500, 900));
  }
  // 有「确认 / Apply」按钮就点
  const confirm = page.getByRole("button", { name: /^(Confirm|Apply|OK|Done|确认|确定|应用)$/ }).filter({ visible: true });
  if (await confirm.count().catch(() => 0)) { await sleep(rnd(300, 700)); await confirm.last().click({ timeout: 8000 }).catch(() => {}); }
  await sleep(1500);
  await page.keyboard.press("Escape").catch(() => {});
  await sleep(1000);
  const after = await markRangeBox(page, await listTop(page));
  const got = parseRangeText(after);
  if (!got || got[0] !== startDate || got[1] !== endDate) throw new UiError(`日期没设对：框里现在是「${after ?? "（没找到）"}」，要的是 ${startDate} ~ ${endDate}`);
  log(`  日期已设为 ${startDate} ~ ${endDate}`);
  await page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
}

/** 打开 Export 下拉（已经开着就不点）。返回是否看到了 Export history / Aggregated。 */
async function openExportMenu(page, top) {
  const shown = () => page.evaluate(() => [...document.querySelectorAll("body *")].some((el) => /^(Export history|Aggregated)$/.test([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim()) && el.getBoundingClientRect().width > 0)).catch(() => false);
  if (await shown()) return true;
  const ok = await page.evaluate((top) => {
    const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
    const y = (el) => el.getBoundingClientRect().top + window.scrollY;
    const el = [...document.querySelectorAll("body *")].filter((e) => vis(e) && own(e) === "Export" && y(e) > top).pop();
    if (!el) return false;
    (el.closest("button,[role=button]") || el).setAttribute("data-gmx", "export");
    return true;
  }, top);
  if (!ok) throw new UiError("找不到列表右上的「Export」按钮");
  await clickMarked(page, "data-gmx", "export", "Export");
  for (let i = 0; i < 10; i++) { await sleep(800); if (await shown()) return true; }
  return false;
}

/** Export history 里名字是 want 的记录：按从上到下，每条 { key, busy } */
async function historyEntries(page, want) {
  return page.evaluate((want) => {
    const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
    const leaf = [...document.querySelectorAll("body *")].filter((el) => vis(el) && norm(el.innerText) === want && ![...el.children].some((c) => norm(c.innerText) === want));
    return leaf.map((el, i) => {
      // 记录行 = 往上到宽度明显变大前的那一层（含右侧转圈 / 下载图标）
      let row = el;
      for (let k = 0; k < 4 && row.parentElement; k++) {
        const p = row.parentElement;
        if (norm(p.innerText) !== want && norm(p.innerText).length > want.length + 30) break;
        row = p;
      }
      const spinning = [...row.querySelectorAll("*")].some((c) => /spin|loading|loader|rotat/i.test(String(c.getAttribute("class") || "")) || (getComputedStyle(c).animationName || "none") !== "none");
      const key = `H${Date.now()}${i}`;
      row.setAttribute("data-zexp-dl", key);
      return { key, busy: spinning, top: row.getBoundingClientRect().top };
    }).sort((a, b) => a.top - b.top);
  }, want);
}

/**
 * 点 Export → Aggregated，等 Export history 里新生成的「Creative data start - end」，点它下载到 target。
 * download(page, row, target) 用 review-crawler 的下载函数（含下载目录兜底）。
 */
export async function exportAggregated(page, { startDate, endDate, target, waitMs, log, download, gate, fg = (fn) => fn() }) {
  const want = `Creative data ${startDate} - ${endDate}`;
  // fg：并行时把「点页面」的几步切到前台排队做（review-crawler 的 front）；等文件生成时不占前台
  const before = await fg(() => startExport(page, want));
  log(`  已点 Aggregated，等 Export history 出现「${want}」（原来有 ${before.length} 条同名）`);
  const t0 = Date.now();
  let seenBusy = false, lastMsg = 0, tries = 0;
  while (Date.now() - t0 < waitMs) {
    if (gate) await gate();
    await sleep(rnd(8000, 14000));
    const now = await fg(async () => ((await openExportMenu(page, await listTop(page)).catch(() => false)) ? historyEntries(page, want) : null));
    if (!now) continue;
    const head = now[0];
    if (head?.busy) seenBusy = true;
    const fresh = now.length > before.length || seenBusy;
    if (head && fresh && !head.busy) {
      tries++;
      try {
        const r = await download(page, { key: head.key }, target);
        return { ...r, waitedSec: Math.round((Date.now() - t0) / 1000) };
      } catch (e) {
        log(`  点下载没拿到文件（第 ${tries} 次）：${String(e.message).split("\n")[0]}`);
        if (tries >= 3) throw e;
      }
    }
    if (!fresh && Date.now() - t0 > 180000) throw new UiError(`点 Aggregated 3 分钟后，Export history 里没出现新的「${want}」（原来有 ${before.length} 条，现在 ${now.length} 条）`);
    if (Date.now() - lastMsg > 60000) { lastMsg = Date.now(); log(`  文件生成中（已等 ${Math.floor((Date.now() - t0) / 60000)} 分钟）`); }
  }
  throw new UiError(`等了 ${Math.round(waitMs / 60000)} 分钟，「${want}」还没生成完`);
}

async function startExport(page, want) {
  const top = await listTop(page);
  if (!(await openExportMenu(page, top))) throw new UiError("点了 Export，没看到 Aggregated / Export history");
  const before = await historyEntries(page, want);
  const agg = await page.evaluate(() => {
    const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
    const el = [...document.querySelectorAll("body *")].find((e) => own(e) === "Aggregated" && e.getBoundingClientRect().width > 0);
    if (!el) return false;
    (el.closest("li,[role=menuitem],[role=option],button,[role=button]") || el).setAttribute("data-gmx", "agg");
    return true;
  });
  if (!agg) throw new UiError("Export 下拉里找不到「Aggregated」");
  await clickMarked(page, "data-gmx", "agg", "Aggregated");
  return before;
}
