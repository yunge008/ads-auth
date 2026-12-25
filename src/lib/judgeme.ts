// 评论 → Shopify（Judge.me）导入文件的出文件规则（口径同 skill tk-reviews-to-judgeme 模式 B）。
// 评论内容筛选、英译、标题、回复、选图都在入库审核时做完（tools/review-judgeme），这里只做归商品、取舍、排序、拆分和格式校验。

/** 网店公开商品清单里的一个商品；codes = 款号数字，按变体顺序 */
export type JmProduct = { id: string; handle: string; title: string; codes: string[]; img: string | null };
export type JmRow = {
  review_id: string; code: string; star: number; at: string; name: string | null; lang: string | null;
  body_en: string; title_en: string | null; reply_en: string | null;
  body_lo: string | null; title_lo: string | null; reply_lo: string | null; imgs: string[] | null;
};
export type JmFile = { csv: string; ids: string[]; handles: string[]; n: number };
export type JmBuild = {
  files: JmFile[];
  n: number; withImg: number; avg: number;
  langs: Record<string, number>;
  /** 本次没进文件的（仍留在「可导」），按原因计数 */
  left: Record<string, number>;
};

/** 保留原文的比例上限；其余一律用英文（英语 ≥80%） */
const LANG_CAP: Record<string, number> = { es: 0.15, th: 0.03, ja: 0.02 };
const MIN_AVG = 4.5;
const MAX_ROWS = 2500;
const SAME_TEXT = 3;
const COLS = ["title", "body", "rating", "review_date", "reviewer_name", "reviewer_email", "product_id", "product_handle", "reply", "picture_urls"];

/** 商家 SKU → 款号数字；和库里 jm_code 单个货号的口径一致（303 = 3136，AR063 = 1063） */
export function skuCode(sku: string): string | null {
  const m = /^(AR|NE)?[\s_-]*(\d{3,4})(?!\d)/.exec(sku.trim().toUpperCase());
  if (!m) return null;
  const d = m[1] === "AR" && m[2] === "063" ? "1063" : m[2] === "303" ? "3136" : m[2];
  return /^[1-8]/.test(d) ? d : null;
}

/** 款号 → 商品。同一款号在多个商品里时，归「首个变体就是它」的商品，再取款号更少的那个：
 *  333 → 333 自己的页面（不是 Family）；108 → 项链，439 → 戒指 */
export function codeMap(products: JmProduct[]): Map<string, JmProduct> {
  const best = new Map<string, JmProduct>();
  const rank = (p: JmProduct, c: string) => (p.codes[0] === c ? 0 : 100) + p.codes.length;
  for (const p of products) for (const c of p.codes) {
    const old = best.get(c);
    if (!old || rank(p, c) < rank(old, c)) best.set(c, p);
  }
  return best;
}

const byBest = (a: JmRow, b: JmRow) =>
  Number(!!b.imgs?.length) - Number(!!a.imgs?.length) || b.star - a.star
  || Math.min(b.body_en.length, 300) - Math.min(a.body_en.length, 300)
  || b.at.localeCompare(a.at) || a.review_id.localeCompare(b.review_id);
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const mean = (rows: JmRow[]) => rows.reduce((s, r) => s + r.star, 0) / (rows.length || 1);

/** 按商品拆文件：同一商品不跨文件，每个文件 ≤ max 行，条数尽量平均（单个商品超过 max 时只能自成一个） */
function splitGroups<T extends { rows: JmRow[] }>(groups: T[], max: number): T[][] {
  const total = groups.reduce((s, g) => s + g.rows.length, 0);
  for (let parts = Math.max(1, Math.ceil(total / max)); ; parts++) {
    const bins: T[][] = Array.from({ length: parts }, () => []);
    const size = bins.map(() => 0);
    for (const g of [...groups].sort((a, b) => b.rows.length - a.rows.length)) {
      const i = size.indexOf(Math.min(...size));
      bins[i].push(g);
      size[i] += g.rows.length;
    }
    if (Math.max(...size) <= max || parts >= groups.length) return bins.filter((b) => b.length);
  }
}

const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function buildJudgeme(rows: JmRow[], products: JmProduct[], perProduct?: number): JmBuild {
  const map = codeMap(products);
  const left: Record<string, number> = {};
  const skip = (why: string, n = 1) => { if (n) left[why] = (left[why] ?? 0) + n; };

  const by = new Map<string, { p: JmProduct; rows: JmRow[] }>();
  for (const r of rows) {
    const p = map.get(r.code);
    if (!p) { skip("网店没有对应商品"); continue; }
    const g = by.get(p.id) ?? { p, rows: [] };
    g.rows.push(r);
    by.set(p.id, g);
  }
  const groups = [...by.values()].map(({ p, rows: all }) => {
    const seen = new Set<string>();
    const same = new Map<string, number>();
    let keep: JmRow[] = [];
    for (const r of [...all].sort(byBest)) {
      const t = norm(r.body_en);
      const who = `${r.name ?? ""}|${t}`;
      if (r.name && seen.has(who)) { skip("同一买家相同内容"); continue; }
      if ((same.get(t) ?? 0) >= SAME_TEXT) { skip(`相同内容超过 ${SAME_TEXT} 条`); continue; }
      seen.add(who);
      same.set(t, (same.get(t) ?? 0) + 1);
      keep.push(r);
    }
    if (perProduct && keep.length > perProduct) { skip("超过每个商品上限", keep.length - perProduct); keep = keep.slice(0, perProduct); }
    // 均分不够时从排序最后的 4★ 开始去掉
    for (let i = keep.length - 1; i >= 0 && mean(keep) < MIN_AVG; i--) {
      if (keep[i].star === 4) { keep.splice(i, 1); skip(`为保商品均分 ≥${MIN_AVG}`); }
    }
    return { p, rows: keep };
  }).filter((g) => g.rows.length).sort((a, b) => a.p.handle.localeCompare(b.p.handle));

  const langs: Record<string, number> = {};
  const files = splitGroups(groups, MAX_ROWS).map((part) => {
    part.sort((a, b) => a.p.handle.localeCompare(b.p.handle));
    const list = part.flatMap((g) => g.rows.map((r) => ({ r, p: g.p })));
    // 保留原文的：带图、正文长的优先
    const orig = new Set<string>();
    for (const [lg, cap] of Object.entries(LANG_CAP)) {
      list.filter(({ r }) => r.lang === lg && r.body_lo).map(({ r }) => r)
        .sort((a, b) => Number(!!b.imgs?.length) - Number(!!a.imgs?.length) || b.body_lo!.length - a.body_lo!.length || a.review_id.localeCompare(b.review_id))
        .slice(0, Math.floor(list.length * cap)).forEach((r) => orig.add(r.review_id));
    }
    const lines = list.map(({ r, p }) => {
      const lo = orig.has(r.review_id);
      const lg = lo ? r.lang! : "en";
      langs[lg] = (langs[lg] ?? 0) + 1;
      const [body, title, reply] = lo ? [r.body_lo!, r.title_lo, r.reply_lo] : [r.body_en, r.title_en, r.reply_en];
      const [y, m, d] = r.at.split("-");
      return [title && norm(title) !== norm(body) ? title : "", body, String(r.star), `${d}/${m}/${y}`, r.name || "Anonymous", "", p.id, p.handle, reply ?? "", (r.imgs ?? []).slice(0, 5).join(",")];
    });
    for (const l of lines) {
      const bad = !l[1].trim() ? "正文为空" : !/^[45]$/.test(l[2]) ? "星级不是 4～5" : !/^\d{2}\/\d{2}\/\d{4}$/.test(l[3]) ? "日期格式不对"
        : /[\u{10000}-\u{10FFFF}]/u.test(l[1] + l[8]) ? "正文或回复含 Judge.me 不支持的字符" : !/^\d+$/.test(l[6]) || !l[7] ? "缺商品 ID" : "";
      if (bad) throw new Error(`${bad}：${l[7]} · ${l[1].slice(0, 40)}`);
    }
    return {
      csv: [COLS, ...lines].map((l) => l.map(cell).join(",")).join("\n") + "\n",
      ids: list.map(({ r }) => r.review_id), handles: part.map((g) => g.p.handle), n: list.length,
    };
  });
  const kept = groups.flatMap((g) => g.rows);
  return { files, n: kept.length, withImg: kept.filter((r) => r.imgs?.length).length, avg: kept.length ? mean(kept) : 0, langs, left };
}
