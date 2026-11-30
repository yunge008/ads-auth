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

/** 新页面加载前注册监听（document_start，与插件 manifest 相同） */
export async function prepareContext(context) {
  await context.addInitScript({ content: HOOK });
}

async function inject(page) {
  // evaluate 走 CDP，不受页面 CSP 限制；监听已装则跳过（版本判断在 hook 内）
  await page.evaluate(HOOK);
  await page.evaluate(CORE);
}

/** 等页面自己发出第一条评论请求，作为模板 */
async function waitTemplate(page, log, timeoutMs = 45000) {
  const t0 = Date.now();
  let resubmitted = false;
  while (Date.now() - t0 < timeoutMs) {
    const href = page.url();
    if (/login|account\/register|passport/i.test(href)) throw new CrawlError(`评价页跳到了登录页（${href.split("?")[0]}）：请在紫鸟里手动登录一次该店铺 Seller Center`);
    const rec = await page.evaluate(() => (window.__TKR__ ? window.__TKR__.latest(false) : null)).catch(() => null);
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
    const payload = json ? C.findReviewPayload(json) : null;
    return {
      status: res.status, error: err || (payload ? "" : (res.text ? "响应中没有评论列表" : "空响应")),
      total: payload ? payload.total : null, hasMore: payload ? payload.hasMore : null,
      rows: payload ? payload.list.map(C.flattenReview) : [],
      sizeKnown: pagination.pageSize, hasSize: !!pagination.sizePath, pageKind: pagination.kind,
    };
  }, { template, opts });
}

/** 页面所在时区的「今天 − n 天」 */
export async function pageDay(page, offsetDays) {
  return page.evaluate((n) => {
    const d = new Date(); d.setDate(d.getDate() + n);
    const p = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }, offsetDays);
}

/**
 * 采集 [from, to]（页面时区的 YYYY-MM-DD，含两端）内的全部评价。
 * 返回 { rows, complete, info }；complete=false 时不要入库（入库会整段替换该日期段）。
 */
export async function crawlRange(page, { url, from, to, pageSize = 100, delayMs = 800, reloadEvery = 50, log = console.log }) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
  await inject(page);
  let template = await waitTemplate(page, log);
  await inject(page);
  const probe = await page.evaluate((t) => window.TKCore.describeTemplate(t, { activePage: t.activePage }), template);
  log(`评论接口 ${probe.endpoint}｜分页 ${probe.pagination.kind || "未识别"}｜时间字段 ${probe.timeRange ? `${probe.timeRange.keys}（${probe.timeRange.unit}）` : "未识别"}`);
  if (!probe.pagination.kind || probe.pagination.kind === "cursor") throw new CrawlError(`没识别出页码参数（${probe.pagination.kind || "无"}），不支持`);

  const rows = new Map();
  let pages = 0;
  let variant = null; // { stripSign, pageSize }
  const variants = [{ stripSign: false, pageSize }, { stripSign: true, pageSize }, { stripSign: false, pageSize: 0 }, { stripSign: true, pageSize: 0 }];

  const reloadIfNeeded = async () => {
    if (!reloadEvery || pages % reloadEvery !== 0) return;
    log(`已翻 ${pages} 页，刷新评价页释放内存`);
    await page.reload({ waitUntil: "domcontentloaded", timeout: 90000 });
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
          await sleep(delayMs);
          await reloadIfNeeded();
          return r;
        }
        last = r.error;
      }
      if (/登录|login|permission|权限/i.test(last)) throw new CrawlError(`第 ${p} 页：${last}`);
      const wait = [5000, 15000, 30000, 60000][attempt];
      log(`第 ${p} 页失败（${last}），${wait / 1000} 秒后刷新页面重试`);
      await sleep(wait);
      await page.reload({ waitUntil: "domcontentloaded", timeout: 90000 });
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
  if (!complete) log(`⚠️ 接口总数 ${total} 超过 1 万条、请求里没有时间字段、结果也不是按时间倒序 → 采不全，本次不入库`);
  return { rows: [...rows.values()], complete, info: { ...probe, pages, mode: desc && reachedOld ? "desc-stop" : "full-scan", total } };
}
