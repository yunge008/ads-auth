// 批样通过后登记到飞书「建联-{BD}」表（1215.629，负责人 12-15 要求「和其他 BD 列格式登记一致」）。
// 纯函数，Deno / Node 通用，便于单测。写表编排在 supabase/functions/outreach-sample-review。
//
// 1215.630 负责人改：网页批样一律登记到单独的「建联-自动」sheet（A 列负责同事 = 自动，备注记批样人），不写各 BD 自己的表。
// 建联表格式（12-15 读 8 张 BD 表核对，「建联-自动」与之同列）：第 2 行表头、第 3 行起数据，新行追加在最后一个「用户名」非空行之后；
// 多数表预留了带公式的空行（H 30天GMV USD、L 件数、T 视频URL、X 是否新达人等），只写数据列、不动公式；
// 预留行用完时补行，并把上一行的公式按行号平移复制过去（等同手动下拉）。
// 列按第 2 行表头文字定位，不写死列号（各 BD 表列数不同：阿南多一列「是否为新达人」）。
//
// 例：湘红 JP 最后数据行 1810 → 新申样写 1811：A 湘红 · B 2026/12/16（日期序列号 46372）· C JP · D 用户名 · E 昵称 ·
//     F 粉丝 k（1,138 → 1.138）· I 履约率 0.9733 · J 佣金沿用本表同站点上一行（15-5）· K 商家SKU AR451 · L 1 · S 本币 GMV · 联系渠道「已通过样品中心申请」

export type RegisterItem = {
  application_id: string;
  username: string;
  nickname: string;
  followers: number | null;
  fulfill: number | null; // 百分数，如 97.33
  gmv_local: number | null;
  merchant_sku: string;
  sku_name: string;
};

/** 逻辑列 → 表头匹配（第 2 行，去空白后包含即可） */
const HEADERS: Array<[string, (h: string) => boolean]> = [
  ["staff", (h) => h.includes("负责同事")],
  ["date", (h) => h.includes("发样日期")],
  ["site", (h) => h.includes("地区") || h.includes("店铺")],
  ["username", (h) => h === "用户名"],
  ["nickname", (h) => h.startsWith("昵称")],
  ["followers", (h) => h.startsWith("粉丝数")],
  ["fulfill", (h) => h === "履约率"],
  ["commission", (h) => h.startsWith("佣金")],
  ["sku", (h) => h.startsWith("样品寄送")],
  ["qty", (h) => h.startsWith("寄送样品数量")],
  ["gmvLocal", (h) => h.includes("30天GMV") && h.includes("本币")],
  ["channel", (h) => h === "联系渠道"],
  ["note", (h) => h === "备注"],
];
export type ColMap = Partial<Record<string, number>>;
export function headerMap(row2: unknown[]): ColMap {
  const out: ColMap = {};
  row2.forEach((v, i) => {
    const h = String(v ?? "").replace(/\s+/g, "");
    for (const [k, f] of HEADERS) if (out[k] === undefined && f(h)) out[k] = i;
  });
  return out;
}
export const REQUIRED_COLS = ["staff", "date", "site", "username", "sku"];

/** 0 → A，26 → AA */
export function colLetter(i: number): string {
  let s = "", n = i + 1;
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/** 飞书/Excel 日期序列号（1899-12-30 起的天数）：2026-12-15 → 46371 */
export function dateSerial(ymd: string): number {
  return Math.round((Date.parse(`${ymd}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400_000);
}

/** 公式按行平移（等同把整行公式往下拖 delta 行）：相对行号 +delta，$ 锁定的行与引号里的文字不动 */
export function shiftFormula(f: string, delta: number): string {
  return f.split('"').map((seg, i) => i % 2 === 1 ? seg : seg.replace(
    /(?<![A-Za-z0-9_.])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(A-Za-z_])/g,
    (_m, c$, col, r$, row) => `${c$}${col}${r$}${r$ ? row : Number(row) + delta}`,
  )).join('"');
}

/** D 列（用户名）取值 → 最后一个非空的表格行号（第 3 行起；全空返回 2） */
export function lastDataRow(dCol: unknown[][], startRow = 3): number {
  let last = startRow - 1;
  dCol.forEach((r, i) => { if (String((r ?? [])[0] ?? "").trim()) last = startRow + i; });
  return last;
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
export type Cell = string | number | { type: "formula"; text: string } | null;

/**
 * 生成要写的单元格（逐格，未列出的格一律不碰）。
 * template = 最后数据行（Formula 取值，用来复制公式、沿用佣金）；targets = 目标行现有内容（Formula 取值）。
 */
export type CellWrite = { row: number; col: number; v: Cell };
export function buildWrites(opts: {
  cols: ColMap; staff: string; site: string; ymd: string; items: RegisterItem[]; note?: string;
  firstRow: number; templateRow: number; template: unknown[]; targets: unknown[][];
}): CellWrite[] {
  const { cols, items, firstRow, templateRow, template, targets } = opts;
  const out: CellWrite[] = [];
  const empty = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");
  const sameSite = String(template[cols.site ?? -1] ?? "").trim().toUpperCase() === opts.site.toUpperCase();
  const width = Math.max(template.length, ...targets.map((r) => (r ?? []).length));
  items.forEach((it, i) => {
    const row = firstRow + i;
    const cur = targets[i] ?? [];
    const done = new Set<number>();
    const put = (col: number | undefined, v: Cell) => {
      if (col === undefined || done.has(col)) return;
      done.add(col);
      out.push({ row, col, v });
    };
    put(cols.staff, opts.staff);
    put(cols.date, dateSerial(opts.ymd));
    put(cols.site, opts.site);
    put(cols.username, it.username);
    put(cols.nickname, it.nickname || null);
    put(cols.followers, it.followers === null ? null : round(it.followers / 1000, 3));
    put(cols.fulfill, it.fulfill === null ? null : round(it.fulfill / 100, 4));
    put(cols.sku, it.merchant_sku || it.sku_name);
    put(cols.gmvLocal, it.gmv_local);
    put(cols.channel, "已通过样品中心申请");
    if (opts.note && empty(cur[cols.note ?? -1])) put(cols.note, opts.note);
    // 佣金：目标格空时沿用本表同站点上一行（如 15-5 / 17-6）；目标格已预填就不动
    if (cols.commission !== undefined) {
      if (empty(cur[cols.commission]) && sameSite && !empty(template[cols.commission])) put(cols.commission, String(template[cols.commission]));
      else done.add(cols.commission);
    }
    // 其余列：目标格空、上一行是公式 → 平移复制；件数列上一行不是公式 → 写 1
    for (let c = 0; c < width; c++) {
      if (done.has(c) || !empty(cur[c])) continue;
      const tv = template[c];
      // ARRAYFORMULA 是整列溢出公式（如「建联-自动」X3 是否新达人），不能逐行复制，否则溢出冲突
      if (typeof tv === "string" && tv.startsWith("=") && !/ARRAYFORMULA\s*\(/i.test(tv)) put(c, { type: "formula", text: shiftFormula(tv, row - templateRow) });
      else if (c === cols.qty) put(c, 1);
    }
  });
  return out;
}
