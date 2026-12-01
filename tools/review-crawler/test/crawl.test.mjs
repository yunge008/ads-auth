// 用模拟的 Seller Center 评价页验证 crawlRange + buildUpload（不需要紫鸟）。
// 模拟页参照 webscraper/tests/tiktok_e2e.test.cjs：XHR 被「安全 SDK」追加 X-Bogus 签名、19 位数字 ID、接口按页码最多 1 万条。
// 运行：npm test（CHROME_PATH 指定 Chromium；默认 /opt/pw-browsers/chromium）
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { crawlRange, learnTime, prepareContext } from "../lib/crawl.js";
import { buildUpload } from "../lib/payload.js";

const SELLER = "https://seller-us.tiktokshop.com";
const BASE = Date.UTC(2026, 9, 31, 16, 0, 0) / 1000; // 页面时区 = TZ（测试固定 UTC）
let REVIEWS = [];
function make(n, days = 30) {
  REVIEWS = Array.from({ length: n }, (_, i) => ({
    id: (7400000000000000000n + BigInt(i)).toString(), product: i % 2 ? "1731892023085009910" : "1731892023085009911",
    sku: (1729000000000000000n + BigInt(i % 3)).toString(), t: BASE + Math.floor((i * days * 86400) / n) + 3600, img: i % 4 === 0 ? 2 : 0,
  }));
}
const reviewJson = (r) => `{"main_review_id":${r.id},"star_level":${1 + (Number(BigInt(r.id) % 5n))},"review_text":"${Number(BigInt(r.id) % 3n) ? "评价 " + r.id : ""}","create_time":${r.t},"order_id":"${r.id}1","product_info":{"product_id":"${r.product}","product_name":"商品 ${r.product.slice(-2)}","sku_id":"${r.sku}","sku_specification":"AR402+AR406"},"review_images":${JSON.stringify(Array.from({ length: r.img }, (_, k) => ({ thumb_url_list: [`https://p16-img.example.com/${r.id}-${k}~thumb.jpeg`], url_list: [`https://p16-img.example.com/${r.id}-${k}~origin.jpeg`] })))},"reply_count":0}`;

const pageHtml = (withTime) => `<!doctype html><html><body><div id="list"></div><script>
(function(){ const open = XMLHttpRequest.prototype.open; let n = 0;
  XMLHttpRequest.prototype.open = function(m, url){ const u = new URL(url, location.href); u.searchParams.append("X-Bogus", "sig" + (++n)); arguments[1] = u.href; return open.apply(this, arguments); }; })();
function load(filter) {
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/v1/product/rating/list?locale=zh-CN");
  xhr.setRequestHeader("Content-Type", "application/json");
  xhr.onload = () => { document.getElementById("list").textContent = xhr.responseText.length; };
  xhr.send(JSON.stringify({ page: 1, page_size: 20, filter }));
}
window.userPicksDates = () => load({ rating: [1, 2, 3, 4, 5], time_type: 1, review_time_range: { start: ${BASE}, end: ${BASE + 3 * 86400} } });
load(${withTime ? `{ review_time_start: ${BASE}, review_time_end: ${BASE + 7 * 86400} }` : "{ rating: [1, 2, 3, 4, 5] }"});
</script></body></html>`;

let mode = {};
let abortNav = 0;
async function api(route) {
  const url = new URL(route.request().url());
  const body = JSON.parse(route.request().postData() || "{}");
  if (mode.strictSign && url.searchParams.getAll("X-Bogus").length !== 1) return route.fulfill({ status: 200, contentType: "application/json", body: '{"code":40001,"message":"invalid signature"}' });
  const f = body.filter || {};
  const st = f.review_time_start ?? f.review_time_range?.start, en = f.review_time_end ?? f.review_time_range?.end;
  if (f.review_time_range && f.time_type !== 1) return route.fulfill({ status: 200, contentType: "application/json", body: '{"code":1,"message":"time_type required"}' });
  const all = REVIEWS.filter((r) => (!st || r.t >= st) && (!en || r.t <= en))
    .sort((a, b) => (mode.asc ? a.t - b.t : b.t - a.t));
  const size = Math.min(Number(body.page_size) || 20, 100);
  const page = Math.min(Number(body.page) || 1, Math.ceil(10000 / size));
  const list = all.slice((page - 1) * size, page * size);
  if (!all.length && mode.zeroNoList) return route.fulfill({ status: 200, contentType: "application/json", body: '{"code":0,"message":"success","data":{"total":0}}' });
  if (mode.noTotalNoList) return route.fulfill({ status: 200, contentType: "application/json", body: '{"code":0,"message":"success","data":{}}' });
  return route.fulfill({ status: 200, contentType: "application/json", body: `{"code":0,"data":{"list":[${list.map(reviewJson).join(",")}],"total":${all.length}}}` });
}

const expectIn = (from, to) => REVIEWS.filter((r) => { const d = new Date(r.t * 1000).toISOString().slice(0, 10); return d >= from && d <= to; });

test("crawlRange", async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/opt/pw-browsers/chromium" });
  const context = await browser.newContext({ timezoneId: "UTC" });
  await prepareContext(context);
  let withTime = true;
  await context.route(`${SELLER}/**`, (route) => {
    const u = new URL(route.request().url());
    if (u.pathname.startsWith("/api/")) return api(route);
    if (abortNav > 0) { abortNav--; return route.abort("aborted"); }
    return route.fulfill({ status: 200, contentType: "text/html", body: pageHtml(withTime) });
  });
  const page = await context.newPage();
  const run = (from, to) => crawlRange(page, { url: `${SELLER}/product/rating?shop_region=US`, from, to, delayMs: 0, reloadEvery: 7, log: () => {} });

  await t.test("请求有时间字段：只取日期段，19 位 ID 不丢精度，翻页中途刷新页面", async () => {
    make(3000); mode = {}; withTime = true;
    const r = await run("2026-11-10", "2026-11-20");
    const exp = expectIn("2026-11-10", "2026-11-20");
    assert.equal(r.complete, true);
    assert.equal(r.info.mode, "time-range");
    assert.deepEqual(r.rows.map((x) => x.main_review_id).sort(), exp.map((x) => x.id).sort());
    const p = buildUpload(r.rows, { shop_key: "US", from: "2026-11-10", to: "2026-11-20", file: "x" });
    assert.equal(p.rows_in_range, exp.length);
    assert.equal(p.out_of_range, 0);
    assert.equal(p.daily.reduce((n, x) => n + x.s.reduce((a, b) => a + b, 0), 0), exp.length);
    assert.equal(p.texts.length, exp.filter((r) => Number(BigInt(r.id) % 3n)).length);
    const withImg = p.texts.find((x) => x.imgs);
    assert.match(withImg.imgs[0][0], /thumb/); assert.match(withImg.imgs[0][1], /origin/);
    assert.equal(p.skuSpecs[0].spec, "AR402+AR406");
  });

  await t.test("打开评价页被中断（net::ERR_ABORTED）→ 重试后继续", async () => {
    make(300); mode = {}; withTime = true; abortNav = 2;
    const r = await run("2026-11-01", "2026-11-30");
    assert.equal(abortNav, 0);
    assert.equal(r.complete, true);
    assert.equal(r.rows.length, expectIn("2026-11-01", "2026-11-30").length);
  });

  await t.test("日期段内 0 条、接口不带列表只给 total=0 → 正常完成（0 条）", async () => {
    make(50, 5); mode = { zeroNoList: true }; withTime = true;
    const r = await run("2026-11-20", "2026-11-25");
    assert.equal(r.complete, true);
    assert.equal(r.rows.length, 0);
  });

  await t.test("签名参数重复会被拒 → 自动改为去除签名参数重放", async () => {
    make(500); mode = { strictSign: true }; withTime = true;
    const r = await run("2026-11-01", "2026-11-30");
    assert.equal(r.complete, true);
    assert.equal(r.rows.length, expectIn("2026-11-01", "2026-11-30").length);
  });

  await t.test("日期段超过 1 万条 → 按天对半拆分，全部取到", async () => {
    make(14000, 20); mode = {}; withTime = true;
    const r = await run("2026-11-01", "2026-11-20");
    assert.equal(r.complete, true);
    assert.equal(r.rows.length, expectIn("2026-11-01", "2026-11-20").length);
  });

  await t.test("请求没有时间字段、总数 ≤ 1 万：翻完全部再按日期筛", async () => {
    make(800); mode = { asc: true }; withTime = false;
    const r = await run("2026-11-05", "2026-11-06");
    assert.equal(r.complete, true);
    assert.equal(r.info.mode, "full-scan");
    const p = buildUpload(r.rows, { shop_key: "US", from: "2026-11-05", to: "2026-11-06", file: "x" });
    assert.equal(p.rows_in_range, expectIn("2026-11-05", "2026-11-06").length);
  });

  await t.test("没有时间字段、总数 > 1 万、按时间倒序：翻过起始日即停", async () => {
    make(20000); mode = {}; withTime = false;
    const r = await run("2026-11-28", "2026-11-29");
    assert.equal(r.complete, true);
    assert.equal(r.info.mode, "desc-stop");
    assert.ok(r.info.pages < 40);
  });

  await t.test("没有时间字段、总数 > 1 万、不是倒序：标记不完整（不入库）", async () => {
    make(12000); mode = { asc: true }; withTime = false;
    const r = await run("2026-11-28", "2026-11-29");
    assert.equal(r.complete, false);
  });

  await t.test("学时间字段：页面默认无时间 → 手动选日期一次 → 之后自动套用（含新增筛选键），1 万条以上也采全", async () => {
    make(12000); mode = { asc: true }; withTime = false;
    const url = `${SELLER}/product/rating?shop_region=US`;
    const p = learnTime(page, { url, log: () => {}, timeoutMs: 30000 });
    setTimeout(() => page.evaluate(() => window.userPicksDates()).catch(() => {}), 3000);
    const lt = await p;
    assert.equal(lt.keys, "start / end");
    assert.deepEqual(lt.extras.map((e) => e.sub.join(".")), ["filter.time_type"]);
    const r = await crawlRange(page, { url, from: "2026-11-28", to: "2026-11-29", delayMs: 0, reloadEvery: 0, learned: { [lt.endpoint]: lt }, log: () => {} });
    assert.equal(r.complete, true);
    assert.equal(r.info.mode, "time-range");
    const p2 = buildUpload(r.rows, { shop_key: "US", from: "2026-11-28", to: "2026-11-29", file: "x" });
    assert.equal(p2.rows_in_range, expectIn("2026-11-28", "2026-11-29").length);
    assert.equal(p2.out_of_range, 0);
  });

  await browser.close();
});
