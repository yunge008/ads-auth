// SKU 主表（sku_catalog）与飞书「SKU匹配表-TK」比对的纯逻辑（1215.621，负责人 2026-12-14 批准计划，先平行跑）。
// 计划：https://claude.ai/artifact/1H63J3MKo7LQqPC6m3uBxr
// 接口负责 A–F（国家 / 商品 ID / 名称 / SKU ID / 变体 / 商家 SKU）+ 状态；飞书负责 G–M（成本、净重、备注、SPU1–4）与 N 商家SKU修正。
// Q1（负责人定）：商家 SKU 以后台为准。Q3：接口查不到的行不删，只有 SKU ID 重复的行才建议删除。

/** 店铺 → 飞书表「国家」列代码。MX 三店按应用区分，ARTPHRO.Chic（应用 ph2）= PH2，其余用 region。 */
export function siteCode(region: string | null | undefined, appCode: string | null | undefined): string {
  const app = String(appCode ?? "").toLowerCase();
  if (/^mx-/.test(app)) return app.toUpperCase();
  if (app === "ph2") return "PH2";
  return String(region ?? "").toUpperCase();
}

export const STATUS_ZH: Record<string, string> = {
  ACTIVATE: "在售",
  SELLER_DEACTIVATED: "已下架",
  PLATFORM_DEACTIVATED: "平台下架",
  DRAFT: "草稿",
  PENDING: "审核中",
  FAILED: "审核失败",
  FREEZE: "冻结",
  DELETED: "已删除",
};
export const statusZh = (s: string | null | undefined) => (s ? STATUS_ZH[s] ?? s : "");

const norm = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();

export type ApiSku = {
  country: string;
  sku_id: string;
  product_id: string;
  product_name: string | null;
  seller_sku: string;
  variant: string | null; // null = 还没取过商品详情
  product_status: string | null;
  first_seen: string | null; // YYYY-MM-DD
};

/** 飞书源表一行（A–N，行号从 2 起）。 */
export type SheetRow = {
  row: number;
  country: string;
  product_id: string;
  product_name: string;
  sku_id: string;
  variant: string;
  seller_sku: string;
  manual: string[]; // G–M 七列原样
  override: string; // N 商家SKU修正
};

export function parseSheetRow(row: number, cells: unknown[]): SheetRow | null {
  const c = (i: number) => norm(cells[i]);
  const r: SheetRow = {
    row,
    country: c(0).toUpperCase(),
    product_id: c(1),
    product_name: c(2),
    sku_id: c(3),
    variant: c(4),
    seller_sku: c(5),
    manual: [6, 7, 8, 9, 10, 11, 12].map(c),
    override: c(13),
  };
  if (!r.product_id && !r.sku_id) return null;
  return r;
}

export type Verdict =
  | { kind: "same" }
  | { kind: "diff"; fields: string[] } // 商家SKU / 名称 / 变体 / 商品ID
  | { kind: "api_only" } // 新增
  | { kind: "sheet_only"; why: "接口无" | "已删除" | "无授权店" | "国家不同" }
  | { kind: "dup" }; // 源表同一 国家+SKU ID 第 2 次及以后出现

export function verdictLabel(v: Verdict): string {
  switch (v.kind) {
    case "same": return "一致";
    case "diff": return v.fields.map((f) => `${f}不同`).join("、");
    case "api_only": return "新增";
    case "sheet_only": return v.why;
    case "dup": return "重复";
  }
}

/** 同一 国家+SKU ID：接口值 vs 飞书值。变体只在接口取到过详情时比。 */
export function compareRow(api: ApiSku, sheet: SheetRow): Verdict {
  if (api.product_status === "DELETED") return { kind: "sheet_only", why: "已删除" };
  const fields: string[] = [];
  if (norm(api.product_id) !== sheet.product_id) fields.push("商品ID");
  if (norm(api.seller_sku) !== sheet.seller_sku) fields.push("商家SKU");
  if (norm(api.product_name) !== sheet.product_name) fields.push("名称");
  if (api.variant != null && norm(api.variant) !== sheet.variant) fields.push("变体");
  return fields.length ? { kind: "diff", fields } : { kind: "same" };
}

export type CompareOut = {
  key: string; // country|sku_id
  verdict: Verdict;
  api: ApiSku | null;
  sheet: SheetRow | null;
};

/**
 * 逐行比对。输出顺序 = 源表行序，接口新增的行按 国家、商品 ID、SKU 顺序追加在后。
 * authorizedSites：有授权店的站点（没有的站点如 PHL 标「无授权店」，不当成接口无）。
 */
export function compareAll(apiSkus: ApiSku[], sheetRows: SheetRow[], authorizedSites: Set<string>): CompareOut[] {
  const apiBy = new Map<string, ApiSku>();
  const apiSkuSite = new Map<string, string>();
  for (const a of apiSkus) {
    apiBy.set(`${a.country}|${a.sku_id}`, a);
    apiSkuSite.set(a.sku_id, a.country);
  }
  const seen = new Set<string>();
  const out: CompareOut[] = [];
  for (const s of sheetRows) {
    const key = `${s.country}|${s.sku_id}`;
    if (seen.has(key)) {
      out.push({ key, verdict: { kind: "dup" }, api: apiBy.get(key) ?? null, sheet: s });
      continue;
    }
    seen.add(key);
    const a = apiBy.get(key);
    if (a) {
      out.push({ key, verdict: compareRow(a, s), api: a, sheet: s });
    } else if (!authorizedSites.has(s.country)) {
      out.push({ key, verdict: { kind: "sheet_only", why: "无授权店" }, api: null, sheet: s });
    } else if (apiSkuSite.has(s.sku_id)) {
      out.push({ key, verdict: { kind: "sheet_only", why: "国家不同" }, api: null, sheet: s });
    } else {
      out.push({ key, verdict: { kind: "sheet_only", why: "接口无" }, api: null, sheet: s });
    }
  }
  const extra = apiSkus
    .filter((a) => !seen.has(`${a.country}|${a.sku_id}`) && a.product_status !== "DELETED")
    .sort((x, y) => x.country.localeCompare(y.country) || x.product_id.localeCompare(y.product_id) || x.sku_id.localeCompare(y.sku_id));
  for (const a of extra) out.push({ key: `${a.country}|${a.sku_id}`, verdict: { kind: "api_only" }, api: a, sheet: null });
  return out;
}

/** 各类计数（「商家SKU不同、名称不同」这类多字段差异按每个字段各计一次，另计 diff_rows 行数）。 */
export function summarize(rows: CompareOut[]): Record<string, number> {
  const c: Record<string, number> = { total: rows.length, diff_rows: 0 };
  for (const r of rows) {
    if (r.verdict.kind === "diff") {
      c.diff_rows++;
      for (const f of r.verdict.fields) c[`${f}不同`] = (c[`${f}不同`] ?? 0) + 1;
    } else {
      const k = verdictLabel(r.verdict);
      c[k] = (c[k] ?? 0) + 1;
    }
  }
  return c;
}

// ── 比对 sheet 输出（A–T）──────────────────────────────────────────────────
export const COMPARE_HEADER = [
  "国家", "商品 ID", "商品名称", "SKU ID", "销售变体选项", "商家 SKU", "成本¥", "净重 g", "备注", "SPU1", "SPU2", "SPU3", "SPU4",
  "商家SKU修正", "状态", "首次出现", "最后核对", "比对结果", "处理", "飞书原值",
];

/** S 列「处理」可填：用接口值 / 保留飞书值 / 删除此行（空 = 按默认：重复行删除，其余用接口值）。 */
export const DECISIONS = ["用接口值", "保留飞书值", "删除此行"] as const;

export function compareSheetRow(
  r: CompareOut,
  today: string,
  keep: { override?: string; decision?: string } | undefined,
): string[] {
  const a = r.api, s = r.sheet;
  const v = r.verdict;
  const old: string[] = [];
  if (a && s && v.kind === "diff") {
    if (v.fields.includes("商品ID")) old.push(`B: ${s.product_id}`);
    if (v.fields.includes("名称")) old.push(`C: ${s.product_name}`);
    if (v.fields.includes("变体")) old.push(`E: ${s.variant}`);
    if (v.fields.includes("商家SKU")) old.push(`F: ${s.seller_sku}`);
  }
  const useApi = !!a && v.kind !== "dup";
  const decision = keep?.decision ?? "";
  return [
    useApi ? a!.country : s!.country,
    useApi ? a!.product_id : s!.product_id,
    useApi ? norm(a!.product_name) : s!.product_name,
    useApi ? a!.sku_id : s!.sku_id,
    useApi ? (a!.variant != null ? norm(a!.variant) : s?.variant ?? "") : s!.variant,
    useApi ? norm(a!.seller_sku) : s!.seller_sku,
    ...(s ? s.manual : ["", "", "", "", "", "", ""]),
    keep?.override ?? s?.override ?? "",
    a ? statusZh(a.product_status) : (v.kind === "sheet_only" ? v.why : ""),
    a?.first_seen ?? "",
    today,
    verdictLabel(v),
    decision || (v.kind === "dup" ? "删除此行" : ""),
    old.join("；"),
  ];
}

// ── 新 PID 提示：商品信息表里有没有这个款号 ─────────────────────────────────
// 与 sp-finance-order-summary 的 skumap.py 同口径的简化：逐个 + 片段，包装/卡片码（B4、Bc8、C1…）不查；
// 精确命中，或同款号（AR/NE + 3–4 位数字）在商品信息表里存在任一行即算「有成本」（skumap 最后一级退化 = 同款号任意）。
const COMP = /^(AR|NE)-?(\d{3,4})/;
const PKG = /^(B|BC|C)\d+/;
export function costCoverage(sellerSku: string, costKeys: Set<string>, stylePrefixes: Set<string>): string[] {
  const missing: string[] = [];
  for (const raw of sellerSku.split("+")) {
    const t = raw.trim().toUpperCase();
    if (!t || PKG.test(t)) continue;
    if (costKeys.has(t)) continue;
    const m = COMP.exec(t);
    if (m && stylePrefixes.has(m[1] + m[2])) continue;
    missing.push(t);
  }
  return missing;
}

export function stylePrefixesOf(costKeys: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const k of costKeys) {
    if (k.includes("+")) continue;
    const m = COMP.exec(k);
    if (m) out.add(m[1] + m[2]);
  }
  return out;
}
