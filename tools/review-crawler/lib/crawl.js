// 在已登录的 Seller Center 评价页（/product/rating）里采集一段日期内的全部评价。
// 做法与 webscraper「TK评论抓取」接口直连一致：页面加载时发出的评论请求当模板，
// 只改页码 / 每页条数 / 评价时间，经页面自身的 XHR/fetch 重放（页面安全 SDK 自动补签名）。
// 时间格式化、请求改写、评价解析都在页面里用插件原代码（vendor/tiktok_core.js）完成，
// 所以「评论时间」与插件导出的 Excel 完全同一口径（页面所在时区）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = fs.readFileSync(path.join(here, "../vendor/tiktok_capture_hook.js"), "utf8");
const CORE = fs.readFileSync(path.join(here, "../vendor/tiktok_core.js"), "utf8");
const WINDOW_LIMIT = 10000; // TikTok 评论接口按页码最多翻到第 1 万条
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class CrawlError extends Error {}
/** 标签页被紫鸟关掉：调用方换一个新标签页重来 */
export class PageClosedError extends Error {}
export const isPageClosed = (e) => e instanceof PageClosedError || /has been closed|Target closed|Target page, context or browser/i.test(String(e?.message || e));

/**
 * 紫鸟打开店铺后会自己开关标签页（IP 检测页、启动页、插件弹窗），期间新开的标签可能被关或被打断。
 * 等到连续 quietMs 没有标签页开/关/跳转，再开始操作（参照 yuehua-ziniao-webdriver close_extra_tabs 的「稳定期」8 秒）。
 */
export async function settle(context, { quietMs = 8000, maxMs = 60000, log = () => {} } = {}) {
  const t0 = Date.now();
  let last = Date.now();
  const bump = () => { last = Date.now(); };
  const watch = (p) => { p.on("close", bump); p.on("framenavigated", (f) => { if (f === p.mainFrame()) bump(); }); };
  context.pages().forEach(watch);
  context.on("page", (p) => { bump(); watch(p); });
  while (Date.now() - last < quietMs && Date.now() - t0 < maxMs) await sleep(500);
  log(`紫鸟启动标签已稳定（等了 ${Math.round((Date.now() - t0) / 1000)} 秒，当前 ${context.pages().length} 个标签）`);
}

/** 新页面加载前注册监听（document_start，与插件 manifest 相同） */
export async function prepareContext(context) {
  await context.addInitScript({ content: HOOK });
}

/** 打开/刷新评价页：Seller Center 加载中常自行跳转（net::ERR_ABORTED / frame detached），视为正常，等页面落定；真失败重试 3 次 */
async function nav(page, url, log = () => {}) {
  for (let i = 1; i <= 3; i++) {
    // 给当前文档打标记：中断后标记还在 = 没换成新页面（仍是旧页），不能当成功
    const mark = `nav${Date.now()}${i}`;
    await page.evaluate((m) => { window.__rcNavMark = m; }, mark).catch(() => {});
    try {
      if (url) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
      else await page.reload({ waitUntil: "domcontentloaded", timeout: 90000 });
      return;
    } catch (e) {
      const msg = String(e?.message || e).split("\n")[0];
      if (/has been closed|Target closed/i.test(msg)) throw new PageClosedError(`评价页标签被关闭（${msg.slice(0, 60)}）`);
      if (!/ERR_ABORTED|frame was detached|interrupted by another navigation/i.test(msg) && i === 3) throw e;
      await page.waitForLoadState("domcontentloaded", { timeout: 30000 }).catch(() => {});
      await sleep(3000);
      const here = page.url(), samePage = !url || (() => { try { return new URL(here).pathname === new URL(url).pathname; } catch { return false; } })();
      const fresh = await page.evaluate((m) => window.__rcNavMark !== m, mark).catch(() => false);
      if (/ERR_ABORTED|frame was detached|interrupted by another navigation/i.test(msg) && here.startsWith("http") && samePage && fresh) {
        log(`页面加载中跳转（${msg.slice(0, 60)}），当前 ${page.url().split("?")[0]}，继续`);
        return;
      }
      if (/login|passport|account\/register/i.test(here)) throw new CrawlError(`评价页跳到了登录页（${here.split("?")[0]}）：请在紫鸟里手动登录一次该店铺 Seller Center`);
      if (i === 3) throw e;
      log(`打开评价页失败（${msg.slice(0, 80)}），第 ${i} 次重试`);
    }
  }
}

async function inject(page) {
  // evaluate 走 CDP，不受页面 CSP 限制；监听已装则跳过（版本判断在 hook 内）
  await page.evaluate(HOOK);
  await page.evaluate(CORE);
}

/**
 * 页面内：从监听到的请求里挑「真正的评论列表」当模板（1211）。
 * 原来直接取最新一条记录；监听按响应文字含 review_list 等字样就收，TikTok 评价页的多语言翻译包
 * （路径 /obj/oec-atlas-i18n-sg/… 的 json，GET 静态文件）也含这些字样，且加载得比评论请求晚 → 被当成模板，
 * 之后改页码重放这个静态文件 → Failed to fetch（12-12 TH 已见；12-10 PH 很可能同因）。现在要求响应里解析得出评论列表（或明确 0 条），否则跳过。
 */
export const PICK_TEMPLATE = `(() => {
  const R = window.__TKR__, C = window.TKCore;
  if (!R) return null;
  const recs = R.recordsAfter(0, false);
  for (let i = recs.length - 1; i >= 0; i--) {
    const r = recs[i];
    if (!C) return r;
    const j = C.parseJson(r.responseText || "");
    if (j && C.findReviewPayload(j)) return r;
  }
  return null;
})()`;

/** 等页面自己发出第一条评论请求，作为模板 */
async function waitTemplate(page, log, timeoutMs = 45000) {
  const t0 = Date.now();
  let resubmitted = false;
  while (Date.now() - t0 < timeoutMs) {
    const href = page.url();
    if (/login|account\/register|passport/i.test(href)) throw new CrawlError(`评价页跳到了登录页（${href.split("?")[0]}）：请在紫鸟里手动登录一次该店铺 Seller Center`);
    const rec = await page.evaluate(PICK_TEMPLATE).catch(() => null);
    if (rec) return rec;
    if (!resubmitted && Date.now() - t0 > 15000) {
      resubmitted = true;
      log("15 秒内没捕获到评论请求，在页面上重新提交一次当前查询");
      await page.evaluate(() => window.__TKR__ && window.__TKR__.submitSearch(null)).catch(() => {});
    }
    await sleep(1000);
  }
  throw new CrawlError("45 秒内没捕获到评论接口请求：评价页没加载出来，或接口地址/字段已改（用插件「诊断 → 运行探针」看一下）");
}

/** 页面内：按模板生成请求 → 重放 → 解析成插件导出行 */
async function fetchPage(page, template, opts) {
  return page.evaluate(async ({ template, opts }) => {
    const C = window.TKCore, R = window.__TKR__;
    const { pagination } = C.analyzeTemplate(template, { activePage: template.activePage });
    let timeRange = null;
    if (opts.range) {
      const tr = C.findTimeRange(template);
      const day = (s, end) => { const [y, m, d] = s.split("-").map(Number); return end ? new Date(y, m - 1, d, 23, 59, 59, 999).getTime() : new Date(y, m - 1, d).getTime(); };
      timeRange = { ...tr, startMs: day(opts.range.from, false), endMs: day(opts.range.to, true) };
    }
    const spec = C.buildRequest(template, pagination, { page: opts.page, pageSize: opts.pageSize, timeRange, stripSign: opts.stripSign });
    const res = await R.replay(spec);
    const json = C.parseJson(res.text);
    const err = res.error || (res.status && res.status >= 400 ? `HTTP ${res.status}` : "") || C.apiError(json);
    let payload = json ? C.findReviewPayload(json) : null;
    // 0 条评价时接口可能不返回列表字段（负责人 SG 实测）：只有明确找到总数 = 0 才当作空结果；没有总数仍按出错，避免把异常响应当 0 条入库
    if (!payload && json && !err) {
      const zeroTotal = (o, d = 0) => !!o && typeof o === "object" && d <= 4 &&
        (["total", "total_count", "totalCount", "total_num", "count"].some((k) => o[k] !== undefined && Number(o[k]) === 0) ||
          Object.values(o).some((v) => zeroTotal(v, d + 1)));
      if (zeroTotal(json)) payload = { list: [], total: 0, hasMore: false };
    }
    const shapeHint = !payload && json ? "；响应结构 " + JSON.stringify(C.shape(json)).slice(0, 300) : "";
    return {
      status: res.status, error: err || (payload ? "" : (res.text ? "响应中没有评论列表" + shapeHint : "空响应")),
      total: payload ? payload.total : null, hasMore: payload ? payload.hasMore : null,
      rows: payload ? payload.list.map(C.flattenReview) : [],
      sizeKnown: pagination.pageSize, hasSize: !!pagination.sizePath, pageKind: pagination.kind,
    };
  }, { template, opts });
}

// ── 时间筛选字段：页面默认请求不带评价时间时，学一次（负责人在页面上手动选日期），之后每次自动套用 ──
// learned = { start, end, extras }；每项 { where:"q"|"b", key?, sub:[路径], sample:原值 }
// 不当作筛选条件记下的参数：签名/指纹（fp、verifyFp 等会过期）、分页、时间戳
export const SKIP_EXTRA = /^(x-bogus|x-gnarly|_signature|a_bogus|mstoken|x-tt-params|fp|verifyfp|verify_fp|s_v_web_id|device_id|aid|app_name|page|page_?size|size|limit|offset|cursor|ts|timestamp|_t|nonce)$/i;

const PAGE_FNS = `(() => {
  const C = window.TKCore;
  const setDeep = (obj, sub, value) => {
    let node = obj;
    for (let i = 0; i < sub.length - 1; i++) {
      if (node[sub[i]] == null || typeof node[sub[i]] !== "object") node[sub[i]] = typeof sub[i + 1] === "number" ? [] : {};
      node = node[sub[i]];
    }
    node[sub[sub.length - 1]] = value;
  };
  const getDeep = (obj, sub) => sub.reduce((n, k) => (n == null ? undefined : n[k]), obj);
  window.__RC__ = {
    // 请求树路径 → 可移植位置（query 用参数名，不用下标）
    locate(rec, path) {
      const tree = C.parseRequest(rec);
      if (path[0] === "q") {
        const entry = tree.q[path[1]];
        return { where: "q", key: entry.k, sub: path.slice(3), sample: path.length > 3 ? getDeep(entry.v, path.slice(3)) : entry.v };
      }
      if (tree.bodyKind !== "json") throw new Error("请求体不是 JSON（" + tree.bodyKind + "），暂不支持套用时间字段");
      return { where: "b", sub: path.slice(1), sample: getDeep(tree.b, path.slice(1)) };
    },
    apply(template, items) {
      const t = { ...template };
      for (const it of items) {
        if (it.where === "q") {
          const u = new URL(t.url, location.href);
          if (!it.sub.length) u.searchParams.set(it.key, String(it.sample));
          else { const o = C.parseJson(u.searchParams.get(it.key) || "{}", true) || {}; setDeep(o, it.sub, it.sample); u.searchParams.set(it.key, C.stringifyJson(o)); }
          t.url = u.href;
        } else {
          const o = C.parseJson(t.body || "{}", true);
          if (!o || typeof o !== "object") throw new Error("请求体不是 JSON，无法套用时间字段");
          setDeep(o, it.sub, it.sample);
          t.body = C.stringifyJson(o);
        }
      }
      return t;
    },
  };
})()`;

/** 打开评价页，等负责人在页面上选「评价时间」并查询，学出时间字段的位置 */
export async function learnTime(page, { url, log = console.log, timeoutMs = 300000 }) {
  await nav(page, url, log);
  await inject(page);
  const base = await waitTemplate(page, log);
  await inject(page);
  await page.evaluate(PAGE_FNS);
  log("请在紫鸟打开的评价页上：选择「评价时间 / 日期范围」（任意几天）→ 点查询。5 分钟内有效");
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(2000);
    const got = await page.evaluate((baseSeq) => {
      const C = window.TKCore, R = window.__TKR__;
      if (!C || !R || !window.__RC__) return { reinject: true };
      for (const rec of R.recordsAfter(baseSeq, false).reverse()) {
        const tr = C.findTimeRange(rec);
        if (!tr) continue;
        return { rec, startPath: tr.startPath, endPath: tr.endPath, keys: tr.keys, unit: tr.info.unit };
      }
      return null;
    }, base.seq).catch(() => ({ reinject: true }));
    if (got?.reinject) { await inject(page).catch(() => {}); await page.evaluate(PAGE_FNS).catch(() => {}); continue; }
    if (!got) continue;
    // 新增的其他筛选键（例如时间类型）一并记下；签名、页码、每页条数不记
    const learned = await page.evaluate(({ base, got, skipSrc }) => {
      const SKIP_EXTRA = new RegExp(skipSrc, "i");
      const C = window.TKCore, RC = window.__RC__;
      const start = RC.locate(got.rec, got.startPath), end = RC.locate(got.rec, got.endPath);
      const pk = (p) => JSON.stringify(p);
      const timeKeys = new Set([pk(got.startPath), pk(got.endPath)]);
      const baseTree = C.analyzeTemplate(base, {});
      const have = new Set(baseTree.leaves.map((l) => (l.path[0] === "q" ? "q:" + baseTree.tree.q[l.path[1]].k + ":" + pk(l.path.slice(3)) : "b:" + pk(l.path.slice(1)))));
      const recTree = C.analyzeTemplate(got.rec, {});
      const skip = SKIP_EXTRA;
      const extras = [];
      for (const l of recTree.leaves) {
        if (timeKeys.has(pk(l.path))) continue;
        const id = l.path[0] === "q" ? "q:" + recTree.tree.q[l.path[1]].k + ":" + pk(l.path.slice(3)) : "b:" + pk(l.path.slice(1));
        if (have.has(id) || skip.test(String(l.key))) continue;
        extras.push(RC.locate(got.rec, l.path));
      }
      return { start, end, extras, keys: got.keys, unit: got.unit, endpoint: new URL(got.rec.url, location.href).pathname };
    }, { base, got, skipSrc: SKIP_EXTRA.source });
    return learned;
  }
  throw new CrawlError("5 分钟内没看到带评价时间的查询：请在页面上选日期范围后点「查询」");
}

/** 页面所在时区的「今天 − n 天」 */
export async function pageDay(page, offsetDays) {
  return page.evaluate((n) => {
    const d = new Date(); d.setDate(d.getDate() + n);
    const p = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }, offsetDays);
}

// 翻页节奏（1211，负责人选「少触发滑动验证」）：每页等 delayMs × 随机 1～(1+jitter) 倍；每翻 restEvery 页再随机歇 restSec 秒。
// 只放慢、加随机，不做任何绕过验证的处理；遇到验证仍按原逻辑判失败并发飞书。
const jittered = (ms, jitter) => Math.round(ms * (1 + Math.random() * Math.max(0, jitter)));
const between = ([a, b]) => Math.round((a + Math.random() * Math.max(0, b - a)) * 1000);

/**
 * 采集 [from, to]（页面时区的 YYYY-MM-DD，含两端）内的全部评价。
 * 返回 { rows, complete, info }；complete=false 时不要入库（入库会整段替换该日期段）。
 */
export async function crawlRange(page, { url, from, to, pageSize = 100, delayMs = 800, jitter = 1, restEvery = 25, restSec = [8, 20], reloadEvery = 50, learned = {}, log = console.log }) {
  await nav(page, url, log);
  await inject(page);
  let template = await waitTemplate(page, log);
  await inject(page);
  const describe = (t) => page.evaluate((t) => window.TKCore.describeTemplate(t, { activePage: t.activePage }), t);
  let probe = await describe(template);
  const lt = learned[probe.endpoint];
  const extras = (lt?.extras || []).filter((e) => !SKIP_EXTRA.test(String(e.key ?? e.sub.at(-1) ?? "")) && !SKIP_EXTRA.test(String(e.sub.at(-1) ?? "")));
  if (!probe.timeRange && lt) {
    await page.evaluate(PAGE_FNS);
    template = await page.evaluate(({ t, items }) => window.__RC__.apply(t, items), { t: template, items: [lt.start, lt.end, ...extras] });
    probe = await describe(template);
    log(`页面默认请求没有评价时间，已套用学到的时间字段（${lt.keys}${extras.length ? `，另加筛选键 ${extras.map((e) => [e.key, ...e.sub].filter((x) => x !== undefined).join(".")).join("、")}` : ""}）`);
  }
  log(`评论接口 ${probe.endpoint}｜分页 ${probe.pagination.kind || "未识别"}｜时间字段 ${probe.timeRange ? `${probe.timeRange.keys}（${probe.timeRange.unit}）` : "未识别"}`);
  if (!probe.pagination.kind || probe.pagination.kind === "cursor") throw new CrawlError(`没识别出页码参数（${probe.pagination.kind || "无"}），不支持`);

  const rows = new Map();
  let pages = 0;
  let variant = null; // { stripSign, pageSize }
  const variants = [{ stripSign: false, pageSize }, { stripSign: true, pageSize }, { stripSign: false, pageSize: 0 }, { stripSign: true, pageSize: 0 }];

  const reloadIfNeeded = async () => {
    if (!reloadEvery || pages % reloadEvery !== 0) return;
    log(`已翻 ${pages} 页，刷新评价页释放内存`);
    await nav(page, null, log);
    await inject(page);
    await waitTemplate(page, log).catch(() => {}); // 模板沿用第一次的，刷新只为页面内存与签名状态
    await inject(page);
  };

  const get = async (p, range) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const tries = variant ? [variant] : variants;
      let last = "";
      for (const v of tries) {
        const r = await fetchPage(page, template, { page: p, pageSize: v.pageSize, stripSign: v.stripSign, range });
        if (!r.error) {
          if (!variant) { variant = v; log(`接口直连可用（${v.stripSign ? "去除签名参数" : "保留签名参数"}，每页 ${v.pageSize || r.sizeKnown || "页面默认"} 条）`); }
          pages++;
          await sleep(jittered(delayMs, jitter));
          if (restEvery && pages % restEvery === 0) {
            const ms = between(restSec);
            log(`已翻 ${pages} 页，歇 ${Math.round(ms / 1000)} 秒（放慢节奏，减少触发滑动验证）`);
            await sleep(ms);
          }
          await reloadIfNeeded();
          return r;
        }
        last = r.error;
      }
      if (/登录|login|permission|权限/i.test(last)) throw new CrawlError(`第 ${p} 页：${last}`);
      const wait = [5000, 15000, 30000, 60000][attempt];
      log(`第 ${p} 页失败（${last}），${wait / 1000} 秒后刷新页面重试`);
      await sleep(wait);
      await nav(page, null, log);
      await inject(page);
      await waitTemplate(page, log).catch(() => {});
      await inject(page);
    }
    throw new CrawlError(`第 ${p} 页多次重试仍失败`);
  };
  const add = (list) => { let n = 0; for (const r of list) { const k = r.main_review_id || `${r.order_id}|${r.sku_id}|${r.create_time}`; if (!rows.has(k)) { rows.set(k, r); n++; } } return n; };
  const size = () => variant?.pageSize || probe.pagination.pageSize || 50;

  // ── A：请求里有评价时间字段 → 按日期段取，超过 1 万条对半拆 ──
  if (probe.timeRange) {
    // 按整天切段（日期字符串与时区无关；每段首尾由页面按页面时区换算成请求里的时间值，与插件一致）
    const addDays = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
    const span = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);
    const segs = [{ from, to }];
    while (segs.length) {
      const seg = segs.shift();
      const range = { from: seg.from, to: seg.to };
      const first = await get(1, range);
      const total = first.total ?? first.rows.length;
      if (total > WINDOW_LIMIT - 2 * size()) {
        if (seg.from === seg.to) throw new CrawlError(`${seg.from} 一天超过 1 万条评价，无法再拆分`);
        const mid = addDays(seg.from, Math.floor(span(seg.from, seg.to) / 2));
        log(`时间段 ${seg.from} ~ ${seg.to} 有 ${total} 条，对半拆分`);
        segs.unshift({ from: addDays(mid, 1), to: seg.to }, { from: seg.from, to: mid });
        continue;
      }
      add(first.rows);
      const totalPages = Math.ceil(Math.min(total, WINDOW_LIMIT) / size());
      let prevSig = first.rows.map((r) => r.main_review_id).join(",");
      for (let p = 2; p <= totalPages; p++) {
        const r = await get(p, range);
        const sig = r.rows.map((x) => x.main_review_id).join(",");
        if (!r.rows.length || sig === prevSig) break; // 总数含已隐藏评论，最后几页可能为空
        prevSig = sig;
        add(r.rows);
        if (p % 10 === 0) log(`第 ${p}/${totalPages} 页，已采 ${rows.size} 条`);
      }
      log(`时间段完成：接口总数 ${total}，累计采到 ${rows.size} 条`);
    }
    return { rows: [...rows.values()], complete: true, info: { ...probe, pages, mode: "time-range" } };
  }

  // ── B：请求里没有时间字段 → 从第 1 页翻；总数 ≤ 1 万条可翻完；否则只有确认按时间倒序时，翻过 from 即停 ──
  const first = await get(1, null);
  const total = first.total ?? 0;
  add(first.rows);
  const totalPages = Math.ceil(Math.min(total, WINDOW_LIMIT) / size());
  let desc = true, lastT = "~", prevSig = "", reachedOld = false;
  const scan = (list) => { for (const r of list) { if (r.create_time > lastT) desc = false; lastT = r.create_time; } return list.length && list.every((r) => r.create_time.slice(0, 10) < from); };
  reachedOld = scan(first.rows);
  for (let p = 2; p <= totalPages && !(desc && reachedOld); p++) {
    const r = await get(p, null);
    const sig = r.rows.map((x) => x.main_review_id).join(",");
    if (!r.rows.length || sig === prevSig) break;
    prevSig = sig;
    add(r.rows);
    reachedOld = scan(r.rows);
    if (p % 10 === 0) log(`第 ${p}/${totalPages} 页，已采 ${rows.size} 条${desc ? "（按时间倒序）" : ""}`);
  }
  const complete = total <= WINDOW_LIMIT || (desc && reachedOld);
  if (!complete) log(`⚠️ 接口总数 ${total} 超过 1 万条、请求里没有时间字段、结果也不是按时间倒序 → 采不全，本次不入库。先运行一次：node crawl.mjs --site <站点> --learn-time`);
  return { rows: [...rows.values()], complete, info: { ...probe, pages, mode: desc && reachedOld ? "desc-stop" : "full-scan", total } };
}
