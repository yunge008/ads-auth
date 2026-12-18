// 申样快过期·推荐批准飞书通知（1218.691，负责人 12-18：群里只报各站点数量，明细写飞书表）。
// 纯函数（无 IO），由 src/routes/api/public/hooks/sample-digest-cron.ts 调用；单测 sample-digest.test.ts。
//   跑法：node --experimental-strip-types src/lib/sample-digest.test.ts

/** 一行明细 = 一个申样单（一个 SKU） */
export type DigestItem = {
  site: string;
  shop: string;
  username: string;
  nickname: string;
  deadlineTs: number; // 秒
  gmvUsd: number | null;
  fulfill: number | null;
  sku: string;
};

export const SHEET_TOKEN = "ZWA7s1iqTh63j1t6PJfcuPnunBe"; // 达人建联登记表
export const SHEET_ID = "ZEdQiY"; // 负责人 12-18 给的 sheet，只写这一个
export const SHEET_URL = `https://lnihysziqd.feishu.cn/sheets/${SHEET_TOKEN}?sheet=${SHEET_ID}`;

/** 新加坡时间 MM-DD HH:mm */
export const sgt = (ts: number) => new Date((ts + 8 * 3600) * 1000).toISOString().slice(5, 16).replace("T", " ");
/** 新加坡时间 YYYY-MM-DD HH:mm */
const sgtFull = (ts: number) => new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 16).replace("T", " ");
export const leftHours = (deadlineTs: number, now: number) => Math.max(1, Math.round((deadlineTs - now) / 3600));

/** 表头（表为空时写这一行）。字段 key → 可认的列名（表里已有表头时按列名对齐，认第一个对上的） */
export const FIELDS = [
  { key: "site", names: ["站点"] },
  { key: "shop", names: ["店铺", "店铺名"] },
  { key: "username", names: ["达人用户名", "达人账号", "用户名", "达人"] },
  { key: "nickname", names: ["达人昵称", "昵称"] },
  { key: "deadline", names: ["审核截止(新加坡)", "截止时间", "审核截止", "截止"] },
  { key: "left", names: ["剩余小时", "剩余(小时)", "剩余"] },
  { key: "gmv", names: ["达人GMV(USD)", "GMV", "达人GMV"] },
  { key: "fulfill", names: ["履约率(%)", "履约率", "履约"] },
  { key: "sku", names: ["SKU", "商家SKU", "申样SKU"] },
  { key: "round", names: ["本轮时间(新加坡)", "本轮时间", "更新时间"] },
] as const;
export type FieldKey = (typeof FIELDS)[number]["key"];
export const DEFAULT_HEADER = FIELDS.map((f) => f.names[0]);

/** 排序：截止最早（最急）在上 → 站点 → 达人 */
export function sortItems(items: DigestItem[]): DigestItem[] {
  return [...items].sort((a, b) => a.deadlineTs - b.deadlineTs || a.site.localeCompare(b.site) || a.username.localeCompare(b.username));
}

/** 各站点数量，按站点名排序：[["JP",2],["MX-AR",7],…] */
export function countBySite(items: DigestItem[]): [string, number][] {
  const m = new Map<string, number>();
  for (const x of items) m.set(x.site, (m.get(x.site) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function fieldValue(k: FieldKey, x: DigestItem, now: number): string | number {
  switch (k) {
    case "site": return x.site;
    case "shop": return x.shop;
    case "username": return x.username ? `@${x.username}` : "";
    case "nickname": return x.nickname;
    case "deadline": return sgtFull(x.deadlineTs);
    case "left": return leftHours(x.deadlineTs, now);
    case "gmv": return x.gmvUsd !== null ? Math.round(x.gmvUsd) : "";
    case "fulfill": return x.fulfill ?? "无";
    case "sku": return x.sku;
    case "round": return sgtFull(now);
  }
}

const norm = (s: unknown) => String(s ?? "").replace(/（/g, "(").replace(/）/g, ")").replace(/\s+/g, "").toLowerCase();

/**
 * 按表里现有表头决定每个字段写在哪一列。
 * 表头整行为空 → 用 DEFAULT_HEADER（需要写表头）。
 * 有表头 → 按列名对齐；对上的字段少于 3 个视为不是这张表，报错不写（不覆盖别人的内容）。
 * 返回 cols[i] = 第 i 列写哪个字段（null = 该列本轮留空）。
 */
export function planColumns(existingHeader: unknown[]): { header: string[]; cols: (FieldKey | null)[]; writeHeader: boolean } {
  const hdr = existingHeader.map((c) => String(c ?? "").trim());
  while (hdr.length && !hdr[hdr.length - 1]) hdr.pop();
  if (!hdr.length) return { header: DEFAULT_HEADER, cols: FIELDS.map((f) => f.key), writeHeader: true };
  const cols: (FieldKey | null)[] = hdr.map(() => null);
  const used = new Set<FieldKey>();
  for (const f of FIELDS) {
    for (const name of f.names) {
      const i = hdr.findIndex((h, j) => cols[j] === null && norm(h) === norm(name));
      if (i >= 0) { cols[i] = f.key; used.add(f.key); break; }
    }
  }
  if (used.size < 3) throw new Error(`飞书表现有表头对不上（${hdr.slice(0, 6).join("、")}…），没写明细`);
  return { header: hdr, cols, writeHeader: false };
}

/** 明细数据行（不含表头），已按最急在上排好 */
export function sheetRows(items: DigestItem[], cols: (FieldKey | null)[], now: number): (string | number)[][] {
  return sortItems(items).map((x) => cols.map((k) => (k ? fieldValue(k, x, now) : "")));
}

/** 旧格式的逐达人明细（写表失败时兜底发群里，信息不丢） */
export function legacyLines(items: DigestItem[], now: number): string[] {
  const by = new Map<string, DigestItem[]>();
  for (const x of items) {
    const k = `${x.site}\u0000${x.shop}\u0000${x.username}`;
    by.set(k, [...(by.get(k) ?? []), x]);
  }
  const groups = [...by.values()].sort((a, b) => a[0].site.localeCompare(b[0].site) || a[0].shop.localeCompare(b[0].shop));
  const out: string[] = [];
  let head = "";
  for (const g of groups) {
    const h = `【${g[0].site} · ${g[0].shop}】${items.filter((x) => x.site === g[0].site && x.shop === g[0].shop).length} 个`;
    if (h !== head) { out.push("", h); head = h; }
    const dl = Math.min(...g.map((x) => x.deadlineTs));
    const r = g[0];
    out.push(
      `· @${r.username}${r.nickname ? `（${r.nickname}）` : ""}｜截止 ${sgt(dl)}（剩 ${leftHours(dl, now)} 小时）｜GMV ${r.gmvUsd !== null ? `$${Math.round(r.gmvUsd).toLocaleString()}` : "—"}｜履约 ${r.fulfill ?? "无"}%｜${g.map((x) => x.sku).join("、")}`,
    );
  }
  return out;
}

/** 群通知正文 */
export function digestText(p: {
  items: DigestItem[];
  withinHours: number;
  now: number;
  errors: string[];
  sheetError: string | null; // null = 明细已写表
  pageUrl: string;
}): string {
  const { items, withinHours, now, errors, sheetError, pageUrl } = p;
  const total = items.length;
  const lines: string[] = [
    total
      ? `📦 申样快过期·推荐批准：${total} 个 SKU（${withinHours} 小时内到期，按默认规则）`
      : `📦 申样快过期·推荐批准：今天没有 ${withinHours} 小时内到期的`,
  ];
  if (total) {
    lines.push(countBySite(items).map(([s, n]) => `${s} ${n}`).join("｜"));
    if (sheetError === null) lines.push(`明细（最急在上）：${SHEET_URL}`);
    else lines.push(`⚠️ 明细写飞书表失败：${sheetError.slice(0, 160)}`, ...legacyLines(items, now));
  }
  if (errors.length) lines.push("", `⚠️ 读取失败 ${errors.length} 处：`, ...errors.slice(0, 8).map((e) => `· ${e.slice(0, 160)}`));
  lines.push("", `审核：${pageUrl}（达人建联 → 申样审核）`);
  return lines.join("\n");
}
