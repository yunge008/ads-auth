// SPU 匹配核心逻辑：逐字取自 finance-order src/lib/spu-match.ts（1222.062），两边改口径必须同步；差异只有表头查找（本文件内 findCol）与派生索引缓存（indexOf，结果不变）
// 输入：商家SKU（可能含 "+"），商品信息表
// 输出：匹配到的 SPU 列表 + 备注
const normHeader = (v: unknown) => String(v ?? "").replace(/[\s_]/g, "").toLowerCase();
/** 表头精确匹配（忽略空格、下划线、大小写），按别名先后取第一列 */
export function findCol(header: unknown[], aliases: readonly string[]): number {
  const h = header.map(normHeader);
  for (const a of aliases) {
    const i = h.indexOf(normHeader(a));
    if (i >= 0) return i;
  }
  return -1;
}
const SKU_COLS = {
  country: ["国家"], productId: ["商品ID"], productName: ["商品名称", "SKU NAME", "Product Name"], skuId: ["SKU ID"],
  skuName: ["销售变体选项"], merchantSku: ["商家SKU"], note: ["备注"],
};

export type ProductInfo = {
  spu: string;
  cost: number;
  weight: number;
  note: string;
};

export type SkuMapRow = {
  country: string;
  productId: string;
  productName: string;
  skuId: string;
  skuName: string;
  merchantSku: string;
  note: string;
};

export type SkuMapComputed = SkuMapRow & {
  spus: string[];
  cost: number;
  weight: number;
  matchNote: string; // "" | "模糊匹配" | "待确认"
  manualSpus: boolean;
};

// 解析 SPU 结构。例：
//   AR3125-17-K   → { prefix:"AR", body:"3125", segs:["17","K"] }
//   AR213-B6      → { prefix:"AR", body:"213", segs:["B6"] }
//   AR303-A19     → { prefix:"AR", body:"303", segs:["A19"] }
//   AR138-A-1     → { prefix:"AR", body:"138", segs:["A","1"] }
type Parsed = { prefix: string; body: string; segs: string[]; raw: string };

function parseSpu(s: string): Parsed | null {
  const m = /^([A-Za-z]{1,4})(\d+)(?:-(.+))?$/.exec(s.trim());
  if (!m) return null;
  return {
    prefix: m[1].toUpperCase(),
    body: m[2],
    segs: m[3] ? m[3].toUpperCase().split("-") : [],
    raw: s.trim().toUpperCase(),
  };
}

/** 同一张商品表的派生索引只建一次（原逻辑每次匹配都重建，结果相同） */
type TableIndex = { bodies: Set<string>; combos: { p: ProductInfo; parts: Parsed[] }[]; parsed: { p: ProductInfo; parsed: Parsed | null }[]; upper: Map<string, string> };
const indexCache = new WeakMap<ProductInfo[], TableIndex>();
function indexOf(table1: ProductInfo[]): TableIndex {
  let x = indexCache.get(table1);
  if (!x) {
    const parts = table1.map((p) => ({ p, parts: comboParts(p.spu) }));
    x = {
      bodies: new Set(parts.flatMap((y) => y.parts.map((q) => q.body))),
      combos: parts.filter((y) => y.parts.length >= 2),
      parsed: table1.map((p) => ({ p, parsed: parseSpu(p.spu) })),
      upper: new Map(table1.map((p) => [p.spu.toUpperCase(), p.spu])),
    };
    indexCache.set(table1, x);
  }
  return x;
}

function comboParts(spu: string): Parsed[] {
  return spu
    .split("+")
    .map((part) => parseSpu(part))
    .filter((p): p is Parsed => Boolean(p));
}

function extractBodyTokens(sku: string, validBodies: Set<string>): { body: string; seg: string }[] {
  const out: { body: string; seg: string }[] = [];
  for (const m of sku.toUpperCase().matchAll(/(?:AR|NE)?(\d{2,5})(?:-([A-Z0-9-]+))?/g)) {
    const body = m[1];
    if (!validBodies.has(body)) continue;
    out.push({ body, seg: (m[2] ?? "").split(/[^A-Z0-9-]/)[0] });
  }
  return out;
}

function sameBodySequence(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function pickWholeCombo(
  sku: string,
  table1: ProductInfo[],
): { spu: string; note: "" | "模糊匹配" } | null {
  const index = indexOf(table1);
  const tokens = extractBodyTokens(sku, index.bodies);
  if (tokens.length < 2) return null;
  const inputBodies = tokens.map((t) => t.body);

  const candidates = index.combos
    .filter((x) => sameBodySequence(x.parts.map((part) => part.body), inputBodies));

  if (candidates.length === 0) return null;

  const scored = candidates.map((x) => {
    let score = 0;
    x.parts.forEach((part, i) => {
      const tokenSeg = tokens[i]?.seg ?? "";
      const firstSeg = part.segs[0] ?? "";
      if (!tokenSeg) score += 3;
      else if (tokenSeg === firstSeg) score += 0;
      else score += 10;
    });
    return { ...x, score };
  }).sort((a, b) => a.score - b.score || a.p.spu.localeCompare(b.p.spu));

  const best = scored[0];
  if (!best) return null;
  return { spu: best.p.spu, note: best.score === 0 ? "" : "模糊匹配" };
}

// 将 segs 拆出 (letter, number) 部分，方便比较
function splitSeg(seg: string): { letter: string; num: string } {
  const m = /^([A-Z]*)(\d*)$/.exec(seg);
  return { letter: m?.[1] ?? "", num: m?.[2] ?? "" };
}

const PREFIX_SWAP: Record<string, string> = { AR: "NE", NE: "AR" };

export function fuzzyMatch(
  tokenRaw: string,
  table1: ProductInfo[],
): { spu: string; note: "" | "模糊匹配" | "待确认" } {
  const token = tokenRaw.trim();
  if (!token) return { spu: "", note: "待确认" };

  const index = indexOf(table1);
  const upperMap = index.upper; // upper → original

  const has = (s: string) => upperMap.get(s.toUpperCase());

  // 1. 0000/000 → AR000
  if (/^0+$/.test(token)) {
    const hit = has("AR000");
    if (hit) return { spu: hit, note: "" };
  }

  // 2. AR-123 → AR123
  const dashStrip = token.replace(/^([A-Za-z]+)-(\d)/, "$1$2");

  // 3. 纯数字 → 加 AR 前缀
  let candidate = dashStrip;
  if (/^\d/.test(candidate)) candidate = "AR" + candidate;

  // 4 + 5. 精确（含大小写不敏感）
  let hit = has(candidate);
  if (hit) return { spu: hit, note: "" };

  // 6. AR ↔ NE 前缀互换
  const parsed = parseSpu(candidate);
  if (parsed && PREFIX_SWAP[parsed.prefix]) {
    const swapped =
      PREFIX_SWAP[parsed.prefix] +
      parsed.body +
      (parsed.segs.length ? "-" + parsed.segs.join("-") : "");
    hit = has(swapped);
    if (hit) return { spu: hit, note: "模糊匹配" };
  }

  // 7. 模糊匹配（body 必须一致，禁止跨产品号）
  if (!parsed) return { spu: "", note: "待确认" };

  const sameBody = index.parsed
    .filter(
      (x) =>
        x.parsed &&
        x.parsed.prefix === parsed.prefix &&
        x.parsed.body === parsed.body,
    ) as { p: ProductInfo; parsed: Parsed }[];

  if (sameBody.length === 0) {
    // 也尝试 prefix swap 的 body 匹配
    const swap = PREFIX_SWAP[parsed.prefix];
    if (swap) {
      const sameBodySwap = index.parsed
        .filter(
          (x) =>
            x.parsed &&
            x.parsed.prefix === swap &&
            x.parsed.body === parsed.body,
        ) as { p: ProductInfo; parsed: Parsed }[];
      if (sameBodySwap.length > 0) {
        // 走相同逻辑，但视作模糊
        const best = pickBest(parsed, sameBodySwap);
        if (best) return { spu: best.p.spu, note: "模糊匹配" };
      }
    }
    return { spu: "", note: "待确认" };
  }

  // 7a. 逐段剥离尾部 -xxx 后重新精确匹配
  for (let i = parsed.segs.length - 1; i >= 0; i--) {
    const stripped =
      parsed.prefix +
      parsed.body +
      (i > 0 ? "-" + parsed.segs.slice(0, i).join("-") : "");
    const direct = has(stripped);
    if (direct) {
      return { spu: direct, note: i === parsed.segs.length ? "" : "模糊匹配" };
    }
  }

  // 7b. 颜色字母优先级 A>B>C，尾数最近值
  const best = pickBest(parsed, sameBody);
  if (best) return { spu: best.p.spu, note: "模糊匹配" };

  // 7c. body 回退
  const bodyOnly = has(parsed.prefix + parsed.body);
  if (bodyOnly) return { spu: bodyOnly, note: "模糊匹配" };
  if (sameBody[0]) return { spu: sameBody[0].p.spu, note: "模糊匹配" };

  return { spu: "", note: "待确认" };
}

function pickBest(
  target: Parsed,
  pool: { p: ProductInfo; parsed: Parsed }[],
): { p: ProductInfo; parsed: Parsed } | null {
  if (pool.length === 0) return null;
  const targetSeg = target.segs[0] ?? "";
  const t = splitSeg(targetSeg);
  const targetNum = t.num ? parseInt(t.num, 10) : NaN;

  const scored = pool.map((x) => {
    const xSeg = x.parsed.segs[0] ?? "";
    const s = splitSeg(xSeg);
    const xNum = s.num ? parseInt(s.num, 10) : NaN;
    // 字母距离：A=0,B=1,C=2... 优先 A
    const letterScore = s.letter
      ? s.letter.charCodeAt(0) - 65
      : 99;
    const letterMatch = t.letter && s.letter === t.letter ? 0 : 10;
    const numDist =
      !isNaN(targetNum) && !isNaN(xNum) ? Math.abs(targetNum - xNum) : 50;
    const segCountDiff = Math.abs(x.parsed.segs.length - target.segs.length);
    return {
      x,
      score: letterMatch * 1000 + numDist * 10 + letterScore + segCountDiff,
    };
  });
  scored.sort((a, b) => a.score - b.score);
  return scored[0]?.x ?? null;
}

// 商家SKU标准化：去除所有空格 (AR 108 → AR108)，& 统一为 +
export function normalizeMerchantSku(raw: string): string {
  return (raw ?? "").trim().replace(/\s+/g, "").replace(/&/g, "+");
}

export function matchMerchantSku(
  merchantSku: string,
  table1: ProductInfo[],
): { spus: string[]; note: "" | "模糊匹配" | "待确认" } {
  const sku = normalizeMerchantSku(merchantSku);
  if (!sku) return { spus: [], note: "待确认" };

  // Step 0: 整体精确匹配
  const exactWhole = table1.find(
    (p) => p.spu.toUpperCase() === sku.toUpperCase(),
  );
  if (exactWhole) return { spus: [exactWhole.spu], note: "" };

  // 文本或带额外描述的组合品优先按整体 SPU 命中。
  // 例：Couplebracelets(334+3127-B),Giftboxx1 → AR334-A+AR3127-A。
  const wholeCombo = pickWholeCombo(sku, table1);
  if (wholeCombo) return { spus: [wholeCombo.spu], note: wholeCombo.note };

  // Step 1: 按 + 拆分
  const tokens = sku.split("+").map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0) return { spus: [], note: "待确认" };

  const spus: string[] = [];
  let hasFuzzy = false;
  let hasMissing = false;

  for (const tk of tokens) {
    const r = fuzzyMatch(tk, table1);
    if (!r.spu) {
      hasMissing = true;
      spus.push("");
    } else {
      spus.push(r.spu);
      if (r.note === "模糊匹配") hasFuzzy = true;
    }
  }

  let note: "" | "模糊匹配" | "待确认" = "";
  if (hasMissing) note = "待确认";
  else if (hasFuzzy) note = "模糊匹配";
  return { spus, note };
}

export function computeAllRows(
  rows: SkuMapRow[],
  table1: ProductInfo[],
): SkuMapComputed[] {
  const table1BySpu = new Map(table1.map((p) => [p.spu, p]));
  const matchCache = new Map<string, ReturnType<typeof matchMerchantSku>>();
  return rows.map((row) => {
    const cacheKey = normalizeMerchantSku(row.merchantSku);
    let matched = matchCache.get(cacheKey);
    if (!matched) {
      matched = matchMerchantSku(row.merchantSku, table1);
      matchCache.set(cacheKey, matched);
    }
    let cost = 0;
    let weight = 0;
    for (const s of matched.spus) {
      const hit = table1BySpu.get(s);
      if (hit) {
        cost += hit.cost;
        weight += hit.weight;
      }
    }
    const finalNote = row.note && row.note.trim() ? row.note : matched.note;
    return {
      ...row,
      spus: matched.spus,
      cost,
      weight,
      matchNote: finalNote,
      manualSpus: false,
    };
  });
}

// 由 SKU 名称（如 "AR 303-B, ブレスレット21 cm" / "イヤリング207" /
// "331B, Ukiran" / "gelang311A" / "Gelang tangan 306, 19cm"）按规则
// 提取候选商家 SKU。要求 body 必须存在于 table1，否则返回 ""。
export function extractMerchantSkuFromName(
  skuName: string,
  table1: ProductInfo[],
): string {
  if (!skuName || skuName.trim().length < 2) return "";

  // 构建 body 索引（纯数字 → 是否存在于 table1）
  const bodySet = new Set<string>();
  for (const p of table1) {
    const m = /^[A-Za-z]+(\d+)/.exec(p.spu);
    if (m) bodySet.add(m[1]);
  }
  if (bodySet.size === 0) return "";

  const upper = skuName.toUpperCase();

  // 规则1：直接含 AR/NE 代码
  const direct = /(AR|NE)\s*(\d+)\s*(-[A-Z0-9-]+)?/.exec(upper);
  if (direct) {
    const body = direct[2];
    if (bodySet.has(body)) {
      const suffix = (direct[3] ?? "").replace(/\s+/g, "");
      return `${direct[1]}${body}${suffix}`;
    }
  }

  // 规则2：扫描所有 3-5 位数字，取第一个 body 存在于 table1 的
  //  - 数字后紧邻或经过分隔符的单个色号字母 A-K 视为色号
  //  - 名称中任意 "Ncm" 视为尺寸
  const sizeMatch = /(\d{1,3})\s*CM/.exec(upper);
  const size = sizeMatch ? sizeMatch[1] : "";

  for (const m of upper.matchAll(/(\d{3,5})/g)) {
    const body = m[1];
    if (!bodySet.has(body)) continue;
    const idx = (m.index ?? 0) + body.length;
    const tail = upper.slice(idx);
    // 色号：紧邻或经分隔符 (空格/逗号/连字符) 后的单个字母 A-K，且字母后必须是
    // 非字母（边界），避免把 "Gelang" 的 "G" 误认成色号
    const colorMatch = /^[\s,_/-]{0,3}([A-K])(?![A-Z])/.exec(tail);
    const letter = colorMatch ? colorMatch[1] : "";

    let suffix = "";
    if (letter && size) suffix = `-${letter}${size}`;
    else if (letter) suffix = `-${letter}`;
    else if (size) suffix = `-${size}`;
    return `AR${body}${suffix}`;
  }

  return "";
}

// ====== 飞书原始数据解析 ======

// 成本格为空（null / 空串）的行视为商品信息表没有这个 SPU：不参与匹配，等同未登记。
// 例：ads-auth 每晚把缺成本的新 SKU 追加到 A 列（B 列待补），补上成本前不按 0 元算。
// skipped 传入时收集被跳过的 SPU，供页面提示。
export function parseTable1(raw: unknown[][], skipped?: string[]): ProductInfo[] {
  // 第1行表头
  const data = raw.slice(1);
  const out: ProductInfo[] = [];
  for (const r of data) {
    const spu = r[0] != null ? String(r[0]).trim() : "";
    if (!spu) continue;
    if (r[1] == null || String(r[1]).trim() === "") {
      skipped?.push(spu);
      continue;
    }
    const cost = toNum(r[1]);
    const weight = toNum(r[2]);
    const note = r[3] != null ? String(r[3]) : "";
    out.push({ spu, cost, weight, note });
  }
  return out;
}

export function parseTable2(raw: unknown[][]): SkuMapRow[] {
  const header = raw[0] ?? [];
  const cols = SKU_COLS;

  const cCountry = findCol(header, cols.country);
  const cPid = findCol(header, cols.productId);
  const cPName = findCol(header, cols.productName);
  const cSkuId = findCol(header, cols.skuId);
  const cVar = findCol(header, cols.skuName);
  const cSeller = findCol(header, cols.merchantSku);
  const cNote = findCol(header, cols.note);

  const data = raw.slice(1);
  const out: SkuMapRow[] = [];
  for (const r of data) {
    const get = (i: number) => (i >= 0 && r[i] != null ? String(r[i]) : "");
    const skuId = get(cSkuId).trim();
    if (!skuId) continue;
    out.push({
      country: get(cCountry),
      productId: get(cPid),
      productName: get(cPName),
      skuId,
      skuName: get(cVar),
      merchantSku: get(cSeller),
      note: get(cNote),
    });
  }
  return out;
}

function toNum(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const n = parseFloat(v.replace(/,/g, ""));
    return isNaN(n) ? 0 : n;
  }
  return 0;
}
