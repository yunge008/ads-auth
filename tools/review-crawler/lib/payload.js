// 把采集行（插件导出列，见 vendor/tiktok_core.js flattenReview）转成「评论查看 → 数据 → 上传抓取表」同样的入库数据。
// 口径与 src/lib/reviewCrawl.ts parseCrawlFile 逐项一致：
//   逐日星级 = 评论时间在 [from, to] 内的全部行；SKU 星级同；评价内容 = 有评论或回复的行；
//   SKU 规格取出现次数最多的写法；商品名称覆盖写入；评价图 [缩略图, 原图]。

// tzMin：评价页（紫鸟店铺浏览器）的时区偏移（分钟，东正西负），评论时间 create_time 就是这个时区的时间。
// 每日星级按新加坡时间（UTC+8）归日（1203.487，负责人：页面统一新加坡时间；评论内容 review_at 仍存店铺当地时间）。
// 日期段 [from, to] 是页面当地日；换到新加坡后首尾两天可能只覆盖一部分：首日不完整就去掉（入库整段替换，否则会把前一晚完整的那天冲掉），
// 末日是最新的一天，不完整也保留（之后几晚会重抓补齐）。
const SGT_MIN = 480;
const toSgtDate = (t, tzMin) => new Date(Date.parse(`${t.replace(" ", "T")}Z`) + (SGT_MIN - tzMin) * 60000).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export function sgtRange(from, to, tzMin) {
  if (tzMin == null || tzMin === SGT_MIN) return { from, to };
  const shift = (SGT_MIN - tzMin) * 60000;
  const start = Date.parse(`${from}T00:00:00Z`) + shift;            // 当地 from 00:00 对应的新加坡时刻（按 UTC 数字表示）
  const end = Date.parse(`${to}T00:00:00Z`) + 86400000 + shift - 1;  // 当地 to 24:00 前 1 毫秒
  const startDay = new Date(start).toISOString().slice(0, 10);
  const full = new Date(start).toISOString().slice(11, 19) === "00:00:00";
  return { from: full ? startDay : addDays(startDay, 1), to: new Date(end).toISOString().slice(0, 10) };
}

export function buildUpload(rows, { shop_key, from, to, file, tzMin = SGT_MIN }) {
  const local = { from, to };
  ({ from, to } = sgtRange(from, to, tzMin));
  const seen = new Set();
  const daily = new Map(), skuDaily = new Map(), titles = new Map(), specCount = new Map();
  const texts = [];
  let inRange = 0, out = 0, dup = 0, bad = 0;
  for (const r of rows) {
    const id = String(r.main_review_id || ""), pid = String(r.product_id || ""), star = Number(r.star_level);
    const t = String(r.create_time || "").replace("T", " ").replace(/\//g, "-").slice(0, 19);
    if (!id || !pid || !(star >= 1 && star <= 5) || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(t)) { bad++; continue; }
    const d = toSgtDate(t.length >= 19 ? t : `${t.slice(0, 16)}:00`, tzMin); // 新加坡日期
    if (seen.has(id)) { dup++; continue; }
    seen.add(id);
    const dl = t.slice(0, 10); // 当地日期：判断是否在采集日期段内
    if (dl < local.from || dl > local.to) { out++; continue; }
    // 换到新加坡后首日不完整的评价：留言照存，不计逐日星级
    const inSgt = d >= from && d <= to;
    inRange++;
    if (inSgt) {
      const k = `${pid}|${d}`;
      const s = daily.get(k) ?? [0, 0, 0, 0, 0];
      s[star - 1]++;
      daily.set(k, s);
    }
    if (String(r.product_name || "").trim()) titles.set(pid, String(r.product_name).trim());
    const sku = String(r.sku_id || "");
    if (sku && inSgt) {
      const kk = `${pid}|${sku}|${d}`;
      const ss = skuDaily.get(kk) ?? [0, 0, 0, 0, 0];
      ss[star - 1]++;
      skuDaily.set(kk, ss);
      const spec = String(r.sku_specification || "").trim();
      if (spec) {
        const m = specCount.get(`${pid}|${sku}`) ?? new Map();
        m.set(spec, (m.get(spec) ?? 0) + 1);
        specCount.set(`${pid}|${sku}`, m);
      }
    }
    const content = String(r.review_text || "").trim() || null, reply = String(r.reply_text || "").trim() || null;
    if (content || reply) {
      const imgs = (r.review_images || []).filter((x) => /^https:\/\//.test(x.url)).map((x) => [/^https:\/\//.test(x.thumbnail || "") ? x.thumbnail : x.url, x.url]);
      texts.push({
        review_id: id, product_id: pid, sku_id: sku || null, seller_sku: String(r.sku_specification || "").trim() || null, star, review_at: t,
        order_id: String(r.order_id || "") || null, content, reply, content_zh: null, reply_zh: null,
        user_name: String(r.user_name || "").trim() || null,
        img_count: Number(r.review_image_count) || 0, imgs: imgs.length ? imgs : null,
      });
    }
  }
  const dailyRows = [...daily.entries()].map(([k, s]) => { const [p, d] = k.split("|"); return { p, d, s }; });
  return {
    file, shop_key, range_from: from, range_to: to,
    rows_total: inRange + out + dup + bad, rows_in_range: inRange, out_of_range: out, dup, bad,
    daily: dailyRows, texts, products: new Set(dailyRows.map((x) => x.p)).size,
    titles: [...titles.entries()].map(([p, title]) => ({ p, title })),
    skuDaily: [...skuDaily.entries()].map(([k, s]) => { const [p, kk, d] = k.split("|"); return { p, k: kk, d, s }; }),
    skuSpecs: [...specCount.entries()].map(([k, m]) => { const [p, kk] = k.split("|"); return { p, k: kk, spec: [...m.entries()].sort((a, b) => b[1] - a[1])[0][0] }; }),
  };
}
