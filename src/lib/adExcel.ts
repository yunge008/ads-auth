// TikTok「creative data for product campaigns」导出表解析（中英文表头，26 列；另兼容 2026-09 起的中文新版表头 28 列）。
// 文件名约定「站点 MAX yyyymm.xlsx」→ 解析出站点（国家）+ 月份。
import * as XLSX from "xlsx";

export type ParsedRow = {
  row_no: number; // Excel 行号（表头为第 1 行）
  campaign_name: string;
  campaign_id: string;
  product_id: string;
  creative_type: string; // 归一化: video | product_card | live | 原文
  video_title: string;
  vid: string; // 'N/A' → ''
  tt_account_name: string; // '-' → ''
  posted_at: string; // '' 或 'YYYY-MM-DD HH:mm'
  status: string;
  authorization_type: string;
  cost: number;
  orders: number;
  gross_revenue: number;
  roi: number | null;
  impressions: number | null;
  clicks: number | null;
  currency: string;
};

/** 单币种小计（gmv/cost 都是该币种原值，未折美元）。 */
export type CurrencyTotal = { currency: string; gmv: number; cost: number; rows: number };

export type ParsedFile = {
  fileName: string;
  country: string | null; // 文件名解析
  month: string | null; // 'YYYY-MM'，文件名解析
  headerLang: "cn" | "en";
  rows: ParsedRow[];
  totals: {
    gmv: number; // 各行 gross_revenue 直接相加；多币种时这个数没有意义，看 byCurrency
    cost: number;
    rows: number;
    productCardRows: number;
    gmvRows: number; // gross_revenue != 0 的行数
    byCurrency: CurrencyTotal[]; // 按行内「货币」列分组，GMV 降序
  };
  /** 解析诊断：这些情况会让 GMV 静默算错，必须显式暴露给用户。（缺「货币」列直接 throw 阻断上传，不在这里） */
  diagnostics: {
    /** 金额单元格原文非空但转不成数字（币种符号、不换行空格、括号负数…），旧逻辑会静默记 0 */
    badNumberCells: number;
    /** 前几个解析失败的原文样本，便于定位 */
    badNumberSamples: string[];
    /** 「货币」列存在但该行为空的行数 —— 这些行按 USD 计算，非美元站点会算错 */
    blankCurrencyRows: number;
    /** 出现了 EXPECTED_CURRENCIES 之外的币种（目前业务上只应有 USD / THB） */
    unexpectedCurrencies: string[];
    /** 表头里没被识别的列（原文），用于发现 TikTok 改了列名 */
    unmappedHeaders: string[];
    /** 没被识别、列名像金额/订单、且有非 0 数值的列 —— 新增的钱不许悄悄丢掉（例：2026-10 起的 Cost (affiliate)） */
    unmappedMoney?: { header: string; nonZeroRows: number; sum: number }[];
    /** 表头没有「发布时间」列（只有 POSTED_AT_OPTIONAL_BEFORE 之前的月份放行） */
    noPostedAtColumn?: boolean;
  };
};

/**
 * 早于此月（YYYY-MM）的文件缺「发布时间」列照样放行（负责人 2026-12-03 定）：
 * 2025 年 TikTok 导出没有该列，库内 2025-04～10 已入库的 33 个文件发布时间全为空，补传 2025 月份按同一口径（延续）。
 * 2026-01 起仍按 2026-11-23 规则阻断。
 */
export const POSTED_AT_OPTIONAL_BEFORE = "2026-01";

const FILE_RE = /^(.+?)\s*MAX\s*(\d{6})(?:\D[^.]*)?\.xlsx?$/i;

/** 文件名「站点 MAX yyyymm.xlsx」→ { country, month }；不合规返回 null。 */
export function parseFileName(name: string): { country: string; month: string } | null {
  const m = name.trim().match(FILE_RE);
  if (!m) return null;
  const country = m[1].trim();
  const yyyymm = m[2];
  const mo = parseInt(yyyymm.slice(4, 6), 10);
  if (!country || mo < 1 || mo > 12) return null;
  return { country, month: `${yyyymm.slice(0, 4)}-${yyyymm.slice(4, 6)}` };
}

// 表头归一化：去所有空白 + 小写（兼容「广告计划 ID」带空格等写法）
function normHeader(h: unknown): string {
  return String(h ?? "").replace(/\s+/g, "").toLowerCase();
}

const HEADER_MAP: Record<string, keyof ParsedRow> = {
  // 中文
  "广告计划名称": "campaign_name",
  "广告计划id": "campaign_id",
  "商品id": "product_id",
  "创意作品类型": "creative_type",
  "视频标题": "video_title",
  "视频id": "vid",
  "tiktok账号": "tt_account_name",
  "发布时间": "posted_at",
  "状态": "status",
  "授权类型": "authorization_type",
  "成本": "cost",
  "sku订单数": "orders",
  "总收入": "gross_revenue",
  "roi": "roi",
  "商品广告曝光数": "impressions",
  "商品广告点击数": "clicks",
  "货币": "currency",
  // 中文新版导出（2026-09 起出现，如「MX-NE MAX 202609 V2.xlsx」）：同一字段换了列名。
  // 已用库里 2026-08 旧格式数据核对：作品 ID = 视频 ID、SPU ID = 商品 ID 取值一致。
  "作品id": "vid",
  "推广系列id": "campaign_id",
  "spuid": "product_id",
  "创意素材": "video_title",
  // 英文
  "campaignname": "campaign_name",
  "campaignid": "campaign_id",
  "productid": "product_id",
  "creativetype": "creative_type",
  "videotitle": "video_title",
  "videoid": "vid",
  "tiktokaccount": "tt_account_name",
  "timeposted": "posted_at",
  "status": "status",
  "authorizationtype": "authorization_type",
  "cost": "cost",
  "skuorders": "orders",
  // 2025 年英文导出叫「Orders (SKU)」（1203.541 补传 2025-08 时发现，此前未识别 → 订单数全记 0）
  "orders(sku)": "orders",
  "grossrevenue": "gross_revenue",
  "productadimpressions": "impressions",
  "productadclicks": "clicks",
  "currency": "currency",
  // 英文新版导出（2026-10 起出现，如「MY / MX-NE / MX-SJ MAX 202610.xlsx」）：视频 ID 改叫 Post ID、标题改叫 Creative。
  // 已核验：Post ID 取值与库内 2026-08 上传表的视频 ID 逐值一致、达人账号相同（例 7586886812505869576 → nervia988）。
  "postid": "vid",
  "creative": "video_title",
};

const REQUIRED: Array<keyof ParsedRow> = [
  "campaign_id", "product_id", "creative_type", "vid", "tt_account_name", "cost", "gross_revenue",
  // 「货币」必须有：缺了会让每一行默认按 USD 计算，非美元站点的 GMV 直接放大几十倍且全程无提示
  "currency",
  // 「发布时间」必须有（V3 阶段 3①，负责人 2026-11-23 定）：缺了整月每行发布时间为空，交接切分退到登记日期，
  // GMV 可能归错人且无任何提示。只要求表头存在；直播 / 商品卡行本来就没有发布时间，单元格为空照常接受。
  "posted_at",
];

/** 缺失列在报错信息里的中文名（否则只报内部字段名，用户看不懂要去 Excel 里补哪一列）。 */
const REQUIRED_LABELS: Partial<Record<keyof ParsedRow, string>> = {
  campaign_id: "广告计划ID / Campaign ID",
  product_id: "商品ID / Product ID",
  creative_type: "创意作品类型 / Creative type",
  vid: "视频ID / Video ID",
  tt_account_name: "TikTok账号 / TikTok account",
  cost: "成本 / Cost",
  gross_revenue: "总收入 / Gross revenue",
  currency: "货币 / Currency",
  posted_at: "发布时间 / Time posted",
};

/** 业务上目前只应出现这两种结算币种；其余值仅告警，不阻断（新站点可能引入新币种）。 */
export const EXPECTED_CURRENCIES = ["USD", "THB"];

/**
 * 内容类型归一化：**只做精确匹配**。
 *
 * 不做包含式兜底是有意的 —— 内容类型是 TikTok 导出的受控取值，模糊匹配的代价是
 * 「直播带货」这种不存在的写法被猜中一次，换来的是真出现新类型时被静默吞掉、
 * 当成已知类型混进统计。认不出来的一律保留原文，由归因引擎归入「其他」桶并暴露出来。
 */
function normCreativeType(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (s === "视频" || s === "video") return "video";
  if (s === "商品卡片" || s === "product card" || s === "商品卡") return "product_card";
  if (s === "直播" || s === "live") return "live";
  if (s === "图片" || s === "image" || s === "images") return "image";
  return raw.trim();
}

/**
 * 金额/计数解析。返回 NaN 表示「原文非空但不是数字」，由调用方决定是记 0 还是计入诊断——
 * 旧实现把这种情况直接吞成 0，一列 GMV 全部解析失败时表面上看不出任何异常。
 * 处理：千分位、常见币种符号、普通/不换行/窄空格、全角数字、百分号、括号负数。
 */
function parseNumeric(v: unknown): number {
  if (typeof v === "number") return isFinite(v) ? v : NaN;
  let s = String(v ?? "")
    .normalize("NFKC") // 全角数字/符号 → 半角
    .replace(/[\s\u00a0\u202f\u2007]/g, "") // 空格、不换行空格、窄空格
    .replace(/,/g, "");
  if (!s || s === "-" || s === "—" || s.toUpperCase() === "N/A" || s.toUpperCase() === "NA") return NaN;
  let neg = false;
  const paren = s.match(/^\((.*)\)$/); // (123.45) = -123.45
  if (paren) {
    neg = true;
    s = paren[1];
  }
  s = s.replace(/[^\d.\-+eE]/g, ""); // 去掉 $ ₱ ฿ ¥ % 等
  if (!s || !/\d/.test(s)) return NaN;
  const n = Number(s);
  if (!isFinite(n)) return NaN;
  return neg ? -n : n;
}

/** 数值列：解析失败记 0（与历史行为一致），失败与否由调用方通过 parseNumeric 另行统计。 */
function toNum(v: unknown): number {
  const n = parseNumeric(v);
  return isFinite(n) ? n : 0;
}

/** 可空数值列（ROI / 曝光 / 点击）：空或解析失败都记 null。 */
function toNumOrNull(v: unknown): number | null {
  const n = parseNumeric(v);
  return isFinite(n) ? n : null;
}

function toPostedAt(v: unknown): string {
  if (v == null || v === "") return "";
  // Excel 日期序列号
  if (typeof v === "number" && isFinite(v) && v > 1 && v < 100000) {
    const ms = Math.round((v - 25569) * 86400 * 1000);
    const d = new Date(ms);
    if (!isNaN(d.getTime())) return d.toISOString().slice(0, 16).replace("T", " ");
  }
  const s = String(v).trim();
  if (!s || s === "-" || s.toUpperCase() === "N/A") return "";
  return s;
}

/** 解析一份导出 Excel。表头不符合会 throw，消息里带缺失列名。 */
export async function parseAdExcel(file: File): Promise<ParsedFile> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: "array" });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) throw new Error(`${file.name}: 找不到工作表`);
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: "" });
  if (!grid.length) throw new Error(`${file.name}: 空表`);

  const headerRow = grid[0] as unknown[];
  const colIdx = new Map<keyof ParsedRow, number>();
  let cnHits = 0;
  let enHits = 0;
  headerRow.forEach((h, i) => {
    const key = HEADER_MAP[normHeader(h)];
    if (key && !colIdx.has(key)) {
      colIdx.set(key, i);
      if (/[一-龥]/.test(String(h))) cnHits++;
      else enHits++;
    }
  });
  const fromName = parseFileName(file.name);
  const postedAtOptional = !!fromName && fromName.month < POSTED_AT_OPTIONAL_BEFORE;
  const missing = REQUIRED.filter((k) => !colIdx.has(k) && !(k === "posted_at" && postedAtOptional));
  if (missing.length) {
    const labels = missing.map((k) => REQUIRED_LABELS[k] ?? k).join("、");
    const extra = missing.includes("currency")
      ? "\n「货币 / Currency」列缺失会让所有行默认按 USD 计算，非美元站点 GMV 会被放大几十倍，因此这里直接阻断上传。请重新导出带货币列的报表。"
      : missing.includes("posted_at")
      ? "\n「发布时间 / Time posted」列缺失会让整月每行都没有发布时间，站点交接无法按发布日期切分，GMV 可能算给错误的人，因此这里直接阻断上传。表头必须正好叫「发布时间」或「Time posted」（大小写、空格不限），请检查是否被改名后重新导出或改回表头。"
      : "";
    throw new Error(`${file.name}: 表头不符合 TikTok 广告导出格式，缺少列：${labels}${extra}`);
  }

  const cell = (row: unknown[], key: keyof ParsedRow): unknown => {
    const i = colIdx.get(key);
    return i == null ? "" : row[i];
  };
  const cellStr = (row: unknown[], key: keyof ParsedRow): string => String(cell(row, key) ?? "").trim();

  // 表头里没被 HEADER_MAP 认出来的列：TikTok 改列名时这里会暴露出来
  const unmappedHeaders = headerRow
    .map((h) => String(h ?? "").trim())
    .filter((h) => h && !HEADER_MAP[normHeader(h)])
    .slice(0, 12);
  const MONEY_LIKE = /cost|revenue|gmv|order|成本|花费|收入|订单/i;
  const moneyCols = headerRow
    .map((h, i) => ({ header: String(h ?? "").trim(), i }))
    .filter(
      (x) =>
        x.header &&
        !HEADER_MAP[normHeader(x.header)] &&
        MONEY_LIKE.test(x.header) &&
        !/per|rate|ratio|率|平均|单均|每/i.test(x.header), // 比例/均值列天然非 0，不算新增金额
    )
    .map((x) => ({ ...x, nonZeroRows: 0, sum: 0 }));
  const rows: ParsedRow[] = [];
  const totals = { gmv: 0, cost: 0, rows: 0, productCardRows: 0, gmvRows: 0 };
  const curMap = new Map<string, CurrencyTotal>();
  let badNumberCells = 0;
  let blankCurrencyRows = 0;
  const badNumberSamples: string[] = [];
  const noteBad = (raw: unknown) => {
    badNumberCells++;
    if (badNumberSamples.length < 5) badNumberSamples.push(String(raw));
  };
  for (let i = 1; i < grid.length; i++) {
    const r = grid[i] as unknown[];
    if (!r || r.every((c) => c == null || String(c).trim() === "")) continue;
    const vidRaw = cellStr(r, "vid");
    const vid = /^\d{15,20}$/.test(vidRaw) ? vidRaw : "";
    const acctRaw = cellStr(r, "tt_account_name");
    const creativeType = normCreativeType(cellStr(r, "creative_type"));
    // 金额两列单独走一遍，统计「原文非空但解析不出数字」的单元格
    for (const k of ["cost", "gross_revenue"] as const) {
      const raw = cell(r, k);
      if (String(raw ?? "").trim() !== "" && !isFinite(parseNumeric(raw))) noteBad(raw);
    }
    const row: ParsedRow = {
      row_no: i + 1,
      campaign_name: cellStr(r, "campaign_name"),
      campaign_id: cellStr(r, "campaign_id"),
      product_id: cellStr(r, "product_id"),
      creative_type: creativeType,
      video_title: cellStr(r, "video_title").slice(0, 2000),
      vid,
      tt_account_name: acctRaw === "-" ? "" : acctRaw,
      posted_at: toPostedAt(cell(r, "posted_at")),
      status: cellStr(r, "status"),
      authorization_type: cellStr(r, "authorization_type"),
      cost: toNum(cell(r, "cost")),
      orders: Math.round(toNum(cell(r, "orders"))),
      gross_revenue: toNum(cell(r, "gross_revenue")),
      roi: toNumOrNull(cell(r, "roi")),
      impressions: toNumOrNull(cell(r, "impressions")),
      clicks: toNumOrNull(cell(r, "clicks")),
      currency: cellStr(r, "currency").toUpperCase() || "USD",
    };
    if (!cellStr(r, "currency")) blankCurrencyRows++;
    for (const m of moneyCols) {
      const v = parseNumeric(r[m.i]);
      if (isFinite(v) && v !== 0) {
        m.nonZeroRows++;
        m.sum += v;
      }
    }
    rows.push(row);
    totals.gmv += row.gross_revenue;
    totals.cost += row.cost;
    totals.rows++;
    if (row.gross_revenue !== 0) totals.gmvRows++;
    if (creativeType === "product_card") totals.productCardRows++;
    const cur = row.currency;
    const ct = curMap.get(cur) ?? { currency: cur, gmv: 0, cost: 0, rows: 0 };
    ct.gmv += row.gross_revenue;
    ct.cost += row.cost;
    ct.rows++;
    curMap.set(cur, ct);
  }

  return {
    fileName: file.name,
    country: fromName?.country ?? null,
    month: fromName?.month ?? null,
    headerLang: cnHits >= enHits ? "cn" : "en",
    rows,
    totals: { ...totals, byCurrency: Array.from(curMap.values()).sort((a, b) => b.gmv - a.gmv) },
    diagnostics: {
      badNumberCells,
      badNumberSamples,
      blankCurrencyRows,
      unexpectedCurrencies: Array.from(curMap.keys()).filter((c) => !EXPECTED_CURRENCIES.includes(c)).sort(),
      unmappedHeaders,
      unmappedMoney: moneyCols
        .filter((m) => m.nonZeroRows > 0)
        .map((m) => ({ header: m.header, nonZeroRows: m.nonZeroRows, sum: Math.round(m.sum * 100) / 100 })),
      noPostedAtColumn: !colIdx.has("posted_at"),
    },
  };
}
