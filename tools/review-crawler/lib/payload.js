// 把采集行（插件导出列，见 vendor/tiktok_core.js flattenReview）转成「评论查看 → 数据 → 上传抓取表」同样的入库数据。
// 口径与 src/lib/reviewCrawl.ts parseCrawlFile 逐项一致：
//   逐日星级 = 评论时间在 [from, to] 内的全部行；SKU 星级同；评价内容 = 有评论或回复的行；
//   SKU 规格取出现次数最多的写法；商品名称覆盖写入；评价图 [缩略图, 原图]。

export function buildUpload(rows, { shop_key, from, to, file }) {
  const seen = new Set();
  const daily = new Map(), skuDaily = new Map(), titles = new Map(), specCount = new Map();
  const texts = [];
  let inRange = 0, out = 0, dup = 0, bad = 0;
  for (const r of rows) {
    const id = String(r.main_review_id || ""), pid = String(r.product_id || ""), star = Number(r.star_level);
    const t = String(r.create_time || "").replace("T", " ").replace(/\//g, "-").slice(0, 19);
    const d = t.slice(0, 10);
    if (!id || !pid || !(star >= 1 && star <= 5) || !/^\d{4}-\d{2}-\d{2}$/.test(d)) { bad++; continue; }
    if (seen.has(id)) { dup++; continue; }
    seen.add(id);
    if (d < from || d > to) { out++; continue; }
    inRange++;
    const k = `${pid}|${d}`;
    const s = daily.get(k) ?? [0, 0, 0, 0, 0];
    s[star - 1]++;
    daily.set(k, s);
    if (String(r.product_name || "").trim()) titles.set(pid, String(r.product_name).trim());
    const sku = String(r.sku_id || "");
    if (sku) {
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
