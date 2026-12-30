// FastMoss 达人导出表解析（1230.854）。不写死列名：只认「达人ID」「达人昵称」「国家/地区」，其余列原样入库、都能筛。
// 数字列自动识别：12.5K / 3.2万 / ₱1,234.50 / 4.5% → 数字；一列里九成以上能转成数字才算数字列。

export type FmCol = { name: string; type: "n" | "t" };
export type FmParsed = {
  source: number;
  cols: FmCol[];
  rows: [handle: string, nickname: string, vals: Record<string, string | number>][];
  badHandles: string[];
  otherRegion: number;   // 国家列写的是别的地区，未导入
  duplicate: number;     // 表内重复的达人，取最后一行
  region: string | null; // 从国家列认出的地区（多数）
};

const HANDLE = ["达人ID", "达人id", "达人用户名", "用户名", "Creator ID", "Creator Username", "Username", "Handle", "TikTok ID"];
const NICK = ["达人昵称", "昵称", "达人名称", "Creator Name", "Creator", "Nickname", "Name"];
const COUNTRY = ["国家/地区", "国家地区", "国家", "地区", "Country/Region", "Country", "Region"];
const REGION: Record<string, string> = {
  菲律宾: "PH", philippines: "PH", ph: "PH", 泰国: "TH", thailand: "TH", th: "TH", 越南: "VN", vietnam: "VN", "viet nam": "VN", vn: "VN",
  马来西亚: "MY", malaysia: "MY", my: "MY", 新加坡: "SG", singapore: "SG", sg: "SG", 日本: "JP", japan: "JP", jp: "JP",
  美国: "US", "united states": "US", us: "US", usa: "US", 墨西哥: "MX", mexico: "MX", méxico: "MX", mx: "MX",
};

const title = (h: unknown) => String(h ?? "").split(/\r?\n/)[0].trim();
const find = (head: string[], names: string[]) => {
  const low = head.map((h) => h.replace(/\s+/g, "").toLowerCase());
  for (const n of names) { const i = low.indexOf(n.replace(/\s+/g, "").toLowerCase()); if (i >= 0) return i; }
  return -1;
};

const UNIT: Record<string, number> = { 万: 1e4, 亿: 1e8, 千: 1e3, k: 1e3, w: 1e4, m: 1e6, b: 1e9 };
/** 单元格 → 数字；认不出返回 null。超过 15 位的整数（ID、电话）按文字 */
export function toNum(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v ?? "").trim().replace(/,/g, "").replace(/^(US|RM|S|MX|R)?\s*[$₱฿₫¥￥€£]\s*/i, "").replace(/^(USD|PHP|THB|VND|MYR|SGD|JPY|MXN|CNY|RM)\s*/i, "").replace(/\s*[₫฿₱%]$/, "").trim();
  const m = /^([+-]?\d+(?:\.\d+)?)\s*([万亿千kwmb])?\+?$/i.exec(s);
  if (!m || m[1].replace(/\D/g, "").length > 15) return null;
  return Number((Number(m[1]) * (m[2] ? UNIT[m[2].toLowerCase()] : 1)).toPrecision(15));
}
const blank = (v: unknown) => { const s = String(v ?? "").trim(); return !s || s === "-" || s === "--" || s === "—" || s.toUpperCase() === "N/A"; };

export function parseFastmoss(table: unknown[][], region: string | null): FmParsed {
  // 有的导出首行是标题 / 说明：前 10 行里找含「达人ID」的那行当表头
  const at = table.slice(0, 10).findIndex((r) => find((r ?? []).map(title), HANDLE) >= 0);
  if (at < 0) throw new Error(`找不到达人ID列（可用列名：${HANDLE.slice(0, 5).join("、")}）`);
  const head = table[at].map(title);
  const h = find(head, HANDLE), n = find(head, NICK), c = find(head, COUNTRY);
  const body = table.slice(at + 1).filter((r) => (r ?? []).some((x) => !blank(x)));

  const seen: Record<string, number> = {};
  if (c >= 0) for (const r of body) { const x = REGION[String(r[c] ?? "").trim().toLowerCase()]; if (x) seen[x] = (seen[x] ?? 0) + 1; }
  const top = Object.entries(seen).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const want = region ?? top;

  const res: FmParsed = { source: body.length, cols: [], rows: [], badHandles: [], otherRegion: 0, duplicate: 0, region: top };
  const keep: { i: number; type: "n" | "t" }[] = [];
  const names = new Set<string>();
  head.forEach((name, i) => {
    if (!name || i === h || i === n || names.has(name)) return;
    const vals = body.map((r) => r[i]).filter((v) => !blank(v));
    if (!vals.length || vals.every((v) => /^https?:\/\//i.test(String(v)))) return; // 空列、链接列不存
    names.add(name);
    keep.push({ i, type: vals.filter((v) => toNum(v) !== null).length >= vals.length * 0.9 ? "n" : "t" });
    res.cols.push({ name, type: keep[keep.length - 1].type });
  });

  const out = new Map<string, FmParsed["rows"][number]>();
  for (const r of body) {
    const handle = String(r[h] ?? "").trim().replace(/^@+/, "").toLowerCase();
    if (!/^[a-z0-9_.]+$/.test(handle)) { res.badHandles.push(String(r[h] ?? "")); continue; }
    if (c >= 0 && want) { const x = REGION[String(r[c] ?? "").trim().toLowerCase()]; if (x && x !== want) { res.otherRegion++; continue; } }
    const vals: Record<string, string | number> = {};
    keep.forEach(({ i, type }, k) => {
      if (blank(r[i])) return;
      if (type === "n") { const v = toNum(r[i]); if (v !== null) vals[k] = v; } else vals[k] = String(r[i]).trim().slice(0, 200);
    });
    if (out.has(handle)) res.duplicate++;
    out.set(handle, [handle, n >= 0 && !blank(r[n]) ? String(r[n]).trim() : "", vals]);
  }
  res.rows = [...out.values()];
  if (res.rows.filter(([x]) => /^\d{12,}$/.test(x)).length > res.rows.length / 2) throw new Error(`「${head[h]}」列是数字编号，不是用户名，插件搜不到人`);
  if (!res.rows.length) throw new Error(res.otherRegion ? `表里都是其他地区（${top ?? "?"}）的达人` : "没有可导入的达人");
  return res;
}
