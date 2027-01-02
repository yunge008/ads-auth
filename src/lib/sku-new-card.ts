// SKU匹配表新 PID 提醒（1222.718；0102.897 起进每日飞书日报，一行一个 PID）。纯函数，路由 feishu-sync-cron 调用。

export type NewProduct = { country: string; product_id: string; title: string; skus: string[]; no_cost: string[] };


/** 商家 SKU → 款号（AR808-1-K → AR808；AR402+AR406 → AR402、AR406）；取不到就原样。 */
export function styleCodes(skus: string[]): string[] {
  const out = new Set<string>();
  for (const s of skus) for (const part of s.split("+")) {
    const m = part.trim().toUpperCase().match(/^[A-Z]+\d+/);
    if (m) out.add(m[0]); else if (part.trim()) out.add(part.trim());
  }
  return [...out];
}

export function newProductsTitle(news: NewProduct[]): string {
  const skuN = news.reduce((s, p) => s + p.skus.length, 0);
  return `SKU匹配表新增 ${news.length} 个商品 · ${skuN} 个 SKU`;
}

export type InfoAppend = { appended: number; url?: string; error?: string };

export function newProductsNotice(news: NewProduct[], sheetUrl: string, info: InfoAppend = { appended: 0 }) {
  const missing = news.filter((p) => p.no_cost.length);
  const level: "warn" | "ok" = missing.length || info.error ? "warn" : "ok";
  return {
    level,
    title: newProductsTitle(news) + (missing.length ? ` · ${missing.length} 个缺成本` : ""),
    lines: [
      ...(info.error ? [`写商品信息表失败：${info.error.slice(0, 120)}`] : []),
      // 缺成本的排前面
      ...[...missing, ...news.filter((p) => !p.no_cost.length)].map((p) => {
        const miss = styleCodes(p.no_cost);
        return `${p.country} · ${p.product_id} · ${p.skus.length} 个 SKU · ${miss.length ? `缺成本 ${miss.join("、")}` : "成本已有"}`;
      }),
    ],
    links: [
      ...(info.appended && info.url ? [{ text: `补成本（已追加 ${info.appended} 个 SKU）`, url: info.url }] : []),
      { text: "比对表", url: sheetUrl },
    ],
  };
}
