// 申样快过期·推荐批准飞书通知。纯函数（无 IO），由 src/routes/api/public/hooks/sample-digest-cron.ts 调用；
// 单测 sample-digest.test.ts（跑法：node --experimental-strip-types src/lib/sample-digest.test.ts）。
//   1218.691（负责人 12-18）：群里只报各站点数量，明细写飞书表。
//   1218.692（负责人 12-18）：群消息改卡片表格——一个站点一行，列 = 24小时内 / 24–48小时 / 总数（按 SKU 计，
//     按每个 SKU 自己的审核截止剩余时间分段：剩 ≤24 小时进「24小时内」，24–48 小时进「24–48小时」）；
//     最下方「去批样」「飞书明细表」两个文字链接。飞书表改一行一个达人，SKU 合并一格：
//     「已通过：AR101,AR111」换行「待审批：AR108,AR333」（已通过 = 该达人同店 3 天内批过的申样单）。

/** 一个待审批的申样单（一个 SKU），进群里的数量 */
export type DigestItem = {
  site: string;
  shopId: string;
  shop: string;
  creatorKey: string; // creator_open_id，缺时用户名（与 sampleRules.groupByCreator 同一键）
  username: string;
  nickname: string;
  deadlineTs: number; // 秒
  gmvUsd: number | null;
  fulfill: number | null;
  sku: string;
};
/** 同一达人同店近 3 天已批的申样单 */
export type ApprovedSku = { shopId: string; creatorKey: string; sku: string };

/** 飞书表一行 = 一个达人 */
export type CreatorRow = {
  site: string;
  shop: string;
  username: string;
  nickname: string;
  deadlineTs: number; // 待审批里最早的截止
  gmvUsd: number | null;
  fulfill: number | null;
  approved: string[];
  pending: string[];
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
  { key: "deadline", names: ["最早截止(新加坡)", "审核截止(新加坡)", "截止时间", "审核截止", "截止"] },
  { key: "left", names: ["剩余小时", "剩余(小时)", "剩余"] },
  { key: "gmv", names: ["达人GMV(USD)", "GMV", "达人GMV"] },
  { key: "fulfill", names: ["履约率(%)", "履约率", "履约"] },
  { key: "sku", names: ["SKU", "申样SKU", "商家SKU"] },
  { key: "round", names: ["本轮时间(新加坡)", "本轮时间", "更新时间"] },
] as const;
export type FieldKey = (typeof FIELDS)[number]["key"];
export const DEFAULT_HEADER = FIELDS.map((f) => f.names[0]);

const uniq = (a: string[]) => [...new Set(a.filter(Boolean))];

/** 待审批 SKU 按达人合并；已通过 SKU 按 店铺 + 达人 挂上（与待审批重复的不算）。最急（最早截止）在上 */
export function creatorRows(items: DigestItem[], approved: ApprovedSku[]): CreatorRow[] {
  const by = new Map<string, { row: CreatorRow; items: DigestItem[] }>();
  for (const x of items) {
    const k = `${x.shopId}\u0000${x.creatorKey}`;
    const cur = by.get(k);
    if (cur) { cur.items.push(x); continue; }
    by.set(k, {
      items: [x],
      row: { site: x.site, shop: x.shop, username: x.username, nickname: x.nickname, deadlineTs: x.deadlineTs, gmvUsd: x.gmvUsd, fulfill: x.fulfill, approved: [], pending: [] },
    });
  }
  const appr = new Map<string, string[]>();
  for (const a of approved) {
    const k = `${a.shopId}\u0000${a.creatorKey}`;
    appr.set(k, [...(appr.get(k) ?? []), a.sku]);
  }
  const out: CreatorRow[] = [];
  for (const [k, g] of by) {
    const its = [...g.items].sort((a, b) => a.deadlineTs - b.deadlineTs || a.sku.localeCompare(b.sku));
    g.row.deadlineTs = its[0].deadlineTs;
    g.row.pending = uniq(its.map((x) => x.sku));
    g.row.approved = uniq(appr.get(k) ?? []).filter((s) => !g.row.pending.includes(s)).sort();
    out.push(g.row);
  }
  return out.sort((a, b) => a.deadlineTs - b.deadlineTs || a.site.localeCompare(b.site) || a.username.localeCompare(b.username));
}

/** SKU 单元格：有已通过时两行，否则只一行「待审批：…」 */
export const skuCell = (r: Pick<CreatorRow, "approved" | "pending">) =>
  [r.approved.length ? `已通过：${r.approved.join(",")}` : "", `待审批：${r.pending.join(",")}`].filter(Boolean).join("\n");

/** 各站点按剩余时间分段（按 SKU 计）：剩 ≤24 小时 / 24–48 小时 */
export type SiteCount = { site: string; h24: number; h48: number; total: number };
export function siteCounts(items: DigestItem[], now: number): SiteCount[] {
  const m = new Map<string, SiteCount>();
  for (const x of items) {
    const c = m.get(x.site) ?? { site: x.site, h24: 0, h48: 0, total: 0 };
    if (x.deadlineTs - now <= 24 * 3600) c.h24++;
    else c.h48++;
    c.total++;
    m.set(x.site, c);
  }
  return [...m.values()].sort((a, b) => a.site.localeCompare(b.site));
}

function fieldValue(k: FieldKey, x: CreatorRow, now: number): string | number {
  switch (k) {
    case "site": return x.site;
    case "shop": return x.shop;
    case "username": return x.username ? `@${x.username}` : "";
    case "nickname": return x.nickname;
    case "deadline": return sgtFull(x.deadlineTs);
    case "left": return leftHours(x.deadlineTs, now);
    case "gmv": return x.gmvUsd !== null ? Math.round(x.gmvUsd) : "";
    case "fulfill": return x.fulfill ?? "无";
    case "sku": return skuCell(x);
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

/** 明细数据行（不含表头），一行一个达人，最急在上 */
export function sheetRows(rows: CreatorRow[], cols: (FieldKey | null)[], now: number): (string | number)[][] {
  return rows.map((x) => cols.map((k) => (k ? fieldValue(k, x, now) : "")));
}

/** 写表失败时群里兜底的逐达人明细（信息不丢） */
export function legacyLines(rows: CreatorRow[], now: number): string[] {
  return rows.map((r) =>
    `${r.site}｜@${r.username}${r.nickname ? `（${r.nickname}）` : ""}｜截止 ${sgt(r.deadlineTs)}（剩 ${leftHours(r.deadlineTs, now)} 小时）｜GMV ${r.gmvUsd !== null ? `$${Math.round(r.gmvUsd).toLocaleString()}` : "—"}｜${skuCell(r).replace("\n", "；")}`,
  );
}

export type DigestInput = {
  items: DigestItem[];
  rows: CreatorRow[];
  withinHours: number;
  now: number;
  errors: string[];
  sheetError: string | null; // null = 明细已写表
  pageUrl: string;
  noAuth?: string[]; // 应用没开申样接口权限的站点（负责人 12-19：不算读取失败，一行小字带过）
  quietSites?: string[]; // 读到了、48 小时内没有到期推荐的站点
};

/** TikTok 105005 = 应用没授权该接口 scope（如 US 应用缺联盟权限）：不当读取失败报 */
export const isNoScopeError = (msg: string) => /105005|not been granted any access scope/i.test(msg);

/** 卡片底部小字：哪些站点没授权 / 哪些站点读到了但没有到期的 */
export function siteNote(p: Pick<DigestInput, "noAuth" | "quietSites">): string {
  const parts: string[] = [];
  if (p.noAuth?.length) parts.push(`未授权申样接口：${p.noAuth.join("、")}`);
  if (p.quietSites?.length) parts.push(`无到期：${p.quietSites.join("、")}`);
  return parts.join("　·　");
}

export function digestTitle(p: Pick<DigestInput, "items" | "rows" | "withinHours">): string {
  return p.items.length
    ? `申样快过期·推荐批准：${p.items.length} 个 SKU · ${p.rows.length} 位达人`
    : `申样快过期·推荐批准：今天没有 ${p.withinHours} 小时内到期的`;
}

/** 每日日报里的一条（0102.897，原来单独发一张卡片）。写表失败时附逐达人明细，信息不丢 */
export function digestNotices(p: DigestInput) {
  const counts = siteCounts(p.items, p.now);
  const h24 = counts.reduce((s, c) => s + c.h24, 0);
  const note = siteNote(p);
  const bad = [...(p.sheetError !== null && p.rows.length ? [`明细写飞书表失败：${p.sheetError.slice(0, 160)}`] : []), ...p.errors.slice(0, 8).map((e) => e.slice(0, 160))];
  const main = {
    level: (p.items.length ? "warn" : "ok") as "warn" | "ok",
    title: digestTitle(p) + (h24 ? `，其中 ${h24} 个 24 小时内到期` : ""),
    lines: [
      ...(counts.length ? [counts.map((c) => `${c.site} ${c.total}${c.h24 ? `（急 ${c.h24}）` : ""}`).join(" · ")] : []),
      ...(note ? [note] : []),
      ...(p.sheetError !== null ? legacyLines(p.rows, p.now) : []),
    ],
    links: [{ text: "去批样", url: p.pageUrl }, ...(p.rows.length && p.sheetError === null ? [{ text: "明细表", url: SHEET_URL }] : [])],
  };
  return bad.length ? [main, { level: "fail" as const, title: `申样到期提醒：${bad.length} 处读写失败，上面的数量可能不全`, lines: bad, links: [] }] : [main];
}
