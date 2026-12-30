// SKU匹配表新 PID 飞书卡片（1222.718，负责人 12-22：提醒太乱 → 表格、一行一个 PID、颜色区分）。
// 纯函数，路由 feishu-sync-cron 调用；卡片被拒时退回 newProductsText 的富文本。

export type NewProduct = { country: string; product_id: string; title: string; skus: string[]; no_cost: string[] };

const MAX_ROWS = 30;
const COL_PX = ["44px", "170px", "", "56px", "120px"]; // 站点 / 商品ID / 商品名（weighted）/ SKU数 / 成本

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

export function newProductsCard(news: NewProduct[], sheetUrl: string, info: InfoAppend = { appended: 0 }): Record<string, unknown> {
  const row = (cells: string[], header = false) => ({
    tag: "column_set",
    flex_mode: "none",
    background_style: header ? "grey" : "default",
    horizontal_spacing: "medium",
    // 固定列宽（表头与各行同宽才对齐）：19 位商品 ID 给 170px 一行显示完（负责人 12-30）；商品名吃掉剩余宽度。
    columns: cells.map((content, i) => ({
      tag: "column",
      ...(i === 2 ? { width: "weighted", weight: 1 } : { width: COL_PX[i] }),
      vertical_align: "center",
      elements: [{ tag: "markdown", content, text_align: i === 3 ? "center" : "left" }],
    })),
  });
  const missing = news.filter((p) => p.no_cost.length).length;
  const elements: Record<string, unknown>[] = [
    row(["**站点**", "**商品ID**", "**商品名**", "**SKU数**", "**成本**"], true),
    ...news.slice(0, MAX_ROWS).map((p) => {
      const miss = styleCodes(p.no_cost);
      return row([
        p.country,
        p.product_id,
        p.title.length > 18 ? `${p.title.slice(0, 18)}…` : p.title,
        String(p.skus.length),
        miss.length ? `<font color='orange'>缺 ${miss.join("、")}</font>` : "<font color='green'>✓</font>",
      ]);
    }),
  ];
  if (news.length > MAX_ROWS) elements.push({ tag: "note", elements: [{ tag: "plain_text", content: `另 ${news.length - MAX_ROWS} 个见比对 sheet「新增」` }] });
  if (info.error) elements.push({ tag: "markdown", content: `<font color='red'>⚠ 写商品信息表失败：${info.error.slice(0, 120)}</font>` });
  const links = [`[比对 sheet](${sheetUrl})`];
  if (info.appended && info.url) links.unshift(`[去商品信息表补成本（已追加 ${info.appended} 个 SKU）](${info.url})`);
  elements.push({ tag: "hr" }, { tag: "markdown", content: links.join("　　") });
  return {
    config: { wide_screen_mode: true },
    header: {
      template: missing ? "orange" : "green",
      title: { tag: "plain_text", content: newProductsTitle(news) + (missing ? ` · ${missing} 个缺成本` : "") },
    },
    elements,
  };
}

/** 兜底富文本：一行一个 PID。 */
export function newProductsText(news: NewProduct[], sheetUrl: string, info: InfoAppend = { appended: 0 }): string[] {
  return [
    ...news.slice(0, MAX_ROWS).map((p) => {
      const miss = styleCodes(p.no_cost);
      return `${p.country}　${p.product_id}　${p.skus.length} 个 SKU　${miss.length ? `缺成本：${miss.join("、")}` : "成本 ✓"}`;
    }),
    ...(news.length > MAX_ROWS ? [`另 ${news.length - MAX_ROWS} 个见比对 sheet「新增」`] : []),
    ...(info.appended && info.url ? [`已追加 ${info.appended} 个 SKU 到商品信息表最下方：${info.url}`] : []),
    ...(info.error ? [`写商品信息表失败：${info.error.slice(0, 120)}`] : []),
    `比对 sheet：${sheetUrl}`,
  ];
}
