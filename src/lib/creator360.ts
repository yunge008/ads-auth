// 360 达人导出表解析。支持两种表头（xlsx / xls / csv 均可）：
//   ① 我的达人：一行 = 达人 × 店铺，列 达人ID / 归属店铺 / 归属负责人 / 标签/类目 / 最近更新
//   ② 达人360（12-14 起的全量导出）：一行 = 达人，店铺、负责人用「 | 」并列 → 这里拆成一行一个店铺

export type Row360 = { handle: string; shop: string; owner: string; tag: string; updated: string };
export type Parsed360 = {
  source: number;        // 源文件数据行
  rows: Row360[];
  badHandles: string[];  // 用户名不是 TikTok 用户名格式（如「[姓名加载失败]」），未导入
  ownerUnknown: number;  // 负责人数少于店铺数、无法确定归谁的 达人×店铺，负责人留空导入
};

type Field = keyof Row360;
const COLS_MINE: Record<string, Field> = { 达人ID: "handle", 归属店铺: "shop", 归属负责人: "owner", "标签/类目": "tag", 最近更新: "updated" };
const COLS_FULL: Record<string, Field> = { 平台账号: "handle", 店铺: "shop", 负责人姓名: "owner", 标签: "tag", 平台资料更新时间: "updated" };

/** CSV 字节 → 文本：UTF-8（含 BOM）；不是合法 UTF-8 时按 GB18030（中文 Excel 另存的 CSV） */
export function decodeCsv(buf: ArrayBuffer | Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("gb18030").decode(buf);
  }
}

/** 按 RFC 4180 拆 CSV（引号内可含逗号、换行）。单元格全部保留原文字，不把「0.78935」「07.072022」这类用户名转成数字或日期 */
export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    let cell = "";
    if (text[i] === '"') {
      i++;
      for (;;) {
        const q = text.indexOf('"', i);
        if (q < 0) throw new Error("CSV 引号未闭合，文件可能不完整");
        cell += text.slice(i, q);
        i = q + 1;
        if (text[i] !== '"') break;
        cell += '"';
        i++;
      }
    }
    const start = i;
    while (i < n && text[i] !== "," && text[i] !== "\n" && text[i] !== "\r") i++;
    row.push(cell + text.slice(start, i));
    if (text[i] === ",") {
      i++;
      if (i < n) continue;
      row.push("");
    }
    if (text[i] === "\r") i++;
    if (text[i] === "\n") i++;
    out.push(row);
    row = [];
  }
  return out;
}

const split = (s: string) => s.split("|").map((x) => x.trim()).filter(Boolean);

/** 二维表（首行表头）→ 导入行 */
export function parse360(table: unknown[][]): Parsed360 {
  const head = (table[0] ?? []).map((h) => String(h ?? "").trim());
  const full = head.includes("平台账号");
  const cols = full ? COLS_FULL : COLS_MINE;
  const missing = Object.keys(cols).filter((k) => !head.includes(k));
  if (missing.length) throw new Error(`缺少列：${missing.join("、")}`);
  const at = Object.fromEntries(Object.entries(cols).map(([k, f]) => [f, head.indexOf(k)])) as Record<Field, number>;

  const res: Parsed360 = { source: 0, rows: [], badHandles: [], ownerUnknown: 0 };
  for (let i = 1; i < table.length; i++) {
    const r = table[i];
    if (!r.some((c) => String(c ?? "").trim())) continue;
    // 列数对不上 = 错位，继续读会把别的列当成店铺 / 负责人
    if (r.length > head.length && r.slice(head.length).some((c) => String(c ?? "").trim())) throw new Error(`第 ${i + 1} 行列数多于表头，内容错位`);
    res.source++;
    const get = (f: Field) => String(r[at[f]] ?? "").trim();
    const base: Row360 = { handle: get("handle"), shop: get("shop"), owner: get("owner"), tag: get("tag"), updated: get("updated") };
    if (!full) { res.rows.push(base); continue; }

    if (!/^@?[a-z0-9_.]+$/i.test(base.handle)) { res.badHandles.push(base.handle); continue; }
    const shops = split(base.shop), owners = split(base.owner);
    // 店铺、负责人各自去重后按同一顺序并列：
    //   「ARTPHRO.PH | ARTPHRO.Chic」+「阿木 | 何莎莎」→ PH 阿木、Chic 何莎莎
    //   「ARTPHRO.PH | ARTPHRO.Chic」+「阿木」          → 两店都是阿木
    //   「ARTPHRO.MX | Suerte Joyera | NECLI」+「林乐欣 | 黄垚琳」→ 只能确定 MX 是林乐欣，另两店负责人留空
    (shops.length ? shops : [""]).forEach((shop, k) => {
      const known = owners.length <= 1 || owners.length === shops.length || k === 0;
      if (!known) res.ownerUnknown++;
      res.rows.push({ ...base, shop, owner: known ? (owners.length === 1 ? owners[0] : owners[k] ?? "") : "", tag: split(base.tag).join(" | ") });
    });
  }
  if (!res.rows.length) throw new Error("文件里没有可导入的行");
  return res;
}
