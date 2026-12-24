// 视频发布：前后端共用的规则（纯函数，单测 video-post.test.ts）。时间一律新加坡时间。

import { skuMatchesAny } from "../../supabase/functions/_shared/skuSearch.ts";

export const VP_TAB = "video-post";
/** 达人授权链接的 state 前缀：回调页靠它和店铺授权区分 */
export const VP_STATE_PREFIX = "vp_";

export type JobStatus =
  | "prechecking" | "blocked" | "ready" | "scheduled" | "publishing" | "processing"
  | "published" | "failed" | "unknown" | "missed" | "cancelled";

export const STATUS_LABEL: Record<JobStatus, string> = {
  prechecking: "预审中", blocked: "预审未过", ready: "待发布", scheduled: "已排程", publishing: "提交中", processing: "发布中",
  published: "已发布", failed: "失败", unknown: "待核对", missed: "错过时间", cancelled: "已取消",
};
/** 列表筛选：一个按钮 = 一组状态（「全部」不含已取消，在列表里另外处理） */
export const STATUS_GROUPS = [
  { k: "todo", label: "待发布", s: ["prechecking", "ready", "scheduled", "publishing", "processing"] },
  { k: "alert", label: "需处理", s: ["blocked", "failed", "unknown", "missed"] },
  { k: "done", label: "已发布", s: ["published"] },
  { k: "cancelled", label: "已取消", s: ["cancelled"] },
] as const satisfies readonly { k: string; label: string; s: readonly JobStatus[] }[];

/** 还没提交给 TikTok、可以改 / 取消 / 发布的状态 */
export const EDITABLE: JobStatus[] = ["prechecking", "ready", "scheduled", "missed"];
/** 视频还没用掉、预审已过，可以马上发 */
export const PUBLISHABLE: JobStatus[] = ["ready", "scheduled", "missed"];
/** 服务器上还会变的状态：页面开着时定时刷新 */
export const LIVE: JobStatus[] = ["prechecking", "publishing", "processing"];
/** 占当日名额的状态 */
export const USES_QUOTA: JobStatus[] = ["publishing", "processing", "published", "unknown"];

export const MISS_MINUTES = 30;
export const STUCK_MINUTES = 10;

// ---------- 时间段 ----------
/** 可选时间：06:00–08:45 每 5 分钟 + 23:00（定时任务到 08:55 / 23:10，留 10 分钟补发） */
export const SLOTS: string[] = [
  ...Array.from({ length: 34 }, (_, i) => {
    const m = 360 + i * 5;
    return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  }),
  "23:00",
];
export const slotIso = (date: string, slot: string) => new Date(`${date}T${slot}:00+08:00`).toISOString();
export const sgStamp = (iso: string | null | undefined) =>
  iso ? new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ") : "";
/** 新加坡自然日 [起, 止) 的 UTC ISO */
export function sgDayRange(date: string): [string, string] {
  const a = Date.parse(`${date}T00:00:00+08:00`);
  return [new Date(a).toISOString(), new Date(a + 86400_000).toISOString()];
}
/** 排程时间校验：必须是固定时段、至少晚于现在 2 分钟、60 天以内 */
export function scheduleError(iso: string, now = Date.now()): string | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "时间无效";
  if (!SLOTS.includes(sgStamp(iso).slice(11)) || t % 60_000 !== 0) return "只能选 06:00–08:45（每 5 分钟）或 23:00";
  if (t < now + 2 * 60_000) return "时间已过，换一个时段";
  if (t > now + 60 * 86400_000) return "最多提前 60 天";
  return null;
}
/** 从现在起第一个可选时段 */
export function nextSlot(now = Date.now()): { date: string; slot: string } {
  for (let d = 0; d < 3; d++) {
    const date = new Date(now + 8 * 3600_000 + d * 86400_000).toISOString().slice(0, 10);
    const slot = SLOTS.find((s) => !scheduleError(slotIso(date, s), now));
    if (slot) return { date, slot };
  }
  throw new Error("没有可选时段");
}

// ---------- 文案 ----------
export const CAPTION_MAX = 4000;
export const ANCHOR_MAX = 30;
/** 官方要求非空 */
export const captionError = (s: string) => (!s.trim() ? "文案必填" : s.length > CAPTION_MAX ? `文案 ${s.length} 字，上限 ${CAPTION_MAX}` : null);
/** 挂车文案：≤30 字，只能有文字、数字、空格（官方：不能有标点和表情） */
export function anchorError(s: string): string | null {
  const t = s.trim();
  if (!t) return "挂车文案必填";
  if ([...t].length > ANCHOR_MAX || t.length > ANCHOR_MAX) return `挂车文案 ${t.length} 字，上限 ${ANCHOR_MAX}`;
  if (!/^[\p{L}\p{M}\p{N} ]+$/u.test(t)) return "挂车文案不能有标点和表情";
  return null;
}
/** 默认挂车文案 =「Click to buy」的当地语言；没列的站点用英文 */
const ANCHOR_LOCAL: Record<string, string> = { TH: "คลิกเพื่อซื้อ", VN: "Nhấn để mua", MY: "Klik untuk beli", ID: "Klik untuk beli", JP: "クリックして購入", MX: "Haz clic para comprar" };
export const anchorDefault = (region: string | null | undefined) => ANCHOR_LOCAL[(region ?? "").slice(0, 2)] ?? "Click to buy";
export const isAnchorDefault = (s: string) => s === "Click to buy" || Object.values(ANCHOR_LOCAL).includes(s);
/** 「#a b，#c」→ ["a","b","c"]，去重（不分大小写） */
export function parseTags(s: string): string[] {
  const out: string[] = [], seen = new Set<string>();
  for (const x of s.split(/[\s,，、#＃]+/)) {
    const t = x.replace(/[^\p{L}\p{M}\p{N}_]/gu, "");
    if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
  }
  return out;
}
/** 把标签接到文案末尾，已有的不重复加 */
export function addTags(caption: string, tags: string[]): string {
  const has = new Set([...caption.matchAll(/[#＃]([\p{L}\p{M}\p{N}_]+)/gu)].map((m) => m[1].toLowerCase()));
  const add = tags.filter((t) => !has.has(t.toLowerCase())).map((t) => `#${t}`);
  return add.length ? `${caption.trimEnd()}${caption.trim() ? " " : ""}${add.join(" ")}` : caption;
}

// ---------- 上传 ----------
export const MB = 1024 * 1024;
export const DIRECT_MAX = 10 * MB;
export const VIDEO_MAX = 500 * MB;
export const COVER_MAX = 10 * MB;
export const CHUNK = 10 * MB;
export const VIDEO_MIMES = ["video/mp4", "video/quicktime", "video/webm"];
/** 分片区间 [起, 止)；≤10MB 一次传完；最后一片不足 5MB 并入前一片（官方要求每片 5–30MB） */
export function chunkRanges(size: number): [number, number][] {
  if (size <= DIRECT_MAX) return [[0, size]];
  const out: [number, number][] = [];
  for (let a = 0; a < size; a += CHUNK) out.push([a, Math.min(size, a + CHUNK)]);
  if (out.length > 1 && out[out.length - 1][1] - out[out.length - 1][0] < 5 * MB) {
    out.pop();
    out[out.length - 1][1] = size;
  }
  return out;
}

// ---------- 名额 ----------
/** 「3/day」→ 3；其他周期不当每日上限 */
export function parseQuota(q: string | null | undefined): number | null {
  const m = /^\s*(\d+)\s*\/\s*(?:1\s*)?day/i.exec(q ?? "");
  return m ? Number(m[1]) : null;
}
export const effectiveLimit = (a: { daily_limit: number | null; last_quota: string | null }) => a.daily_limit ?? parseQuota(a.last_quota);

// ---------- 选商品 ----------
export type ProductSort = "sales" | "new";
/** SKU 开头的款号：AR303-A17+B4 → 303 */
const skuNo = (sku: string) => /^[A-Za-z]*-?(\d{3,4})(?!\d)/.exec(sku.trim())?.[1] ?? "";
/**
 * 搜索：款号（303、AR303）只认整个款号，不出 3031；带规格（807-1）同「发样与素材」的规则；≥5 位数字 = 商品 ID；其余按标题。
 * SKU 只看第一个（代表这条 listing）；没有以它开头的，才列出其他 SKU 里含它的。
 */
export function findProducts(all: Product[], query: string, sort: ProductSort): Product[] {
  const q = query.trim();
  const m = /^(?:[a-z]{1,4}-?)?(\d{3,4})(-?[a-z0-9][a-z0-9-]{0,9})?$/i.exec(/^\d{5,}$/.test(q) ? "" : q);
  let out = all;
  if (m) {
    out = all.filter((p) => { const s = p.skus[0] ?? ""; return m[2] ? skuMatchesAny(s.split("+")[0], [q]) : skuNo(s) === m[1]; });
    if (!out.length) out = all.filter((p) => p.skus.some((s) => skuMatchesAny(s, [m[2] ? q : m[1]])));
  } else if (/^\d{5,}$/.test(q)) out = all.filter((p) => p.id.startsWith(q));
  else if (q) out = all.filter((p) => p.title.toLowerCase().includes(q.toLowerCase()));
  // 商品 ID 按创建先后递增（都是 19 位），当上架时间用
  const newer = (a: Product, b: Product) => b.id.length - a.id.length || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  return [...out].sort((a, b) => (sort === "sales" ? (b.sales ?? 0) - (a.sales ?? 0) : 0) || newer(a, b));
}
/** 推荐：接口没有榜单，只能按关键词搜（name = 按钮，q = 搜索词） */
export const MUSIC_PICKS = [
  { name: "流行", q: "pop" }, { name: "浪漫", q: "romantic" }, { name: "轻快", q: "happy" }, { name: "舒缓", q: "chill" },
  { name: "钢琴", q: "piano" }, { name: "原声吉他", q: "acoustic" }, { name: "时尚", q: "fashion" }, { name: "圣诞", q: "christmas" },
];

// ---------- 成效 ----------
/** 发布后成效：发布日起累计（最多近 180 天），数据到 asOf 那天为止。金额是店铺当地币种 */
export type Stat = { views: number; likes: number; comments: number; shares: number; followers: number; impressions: number; clicks: number; items: number; gmv: number; currency: string; asOf: string };
/** 接口一次最多查 60 天、最早 180 天前 → 切成几段（新→旧，[起, 止)）；from / today = YYYY-MM-DD */
export function statWindows(from: string, today: string): [string, string][] {
  const day = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
  const first = [from, day(today, -179)].sort()[1];
  const out: [string, string][] = [];
  for (let end = today; first < end;) {
    const a = [first, day(end, -59)].sort()[1];
    out.push([a, end]);
    end = a;
  }
  return out;
}

// ---------- 报错 ----------
const ERR: Record<number, string> = {
  105001: "授权无效，重新授权该账号", 105002: "授权已过期，重新授权该账号", 105005: "授权缺少接口权限，在 Partner Center 开通后重新授权",
  170001002: "账号没有 TikTok Shop 带货权限", 170001003: "账号带货权限被临时封禁", 170001004: "账号带货权限被永久封禁",
  170001005: "账号未签达人协议", 170001006: "账号未签 GKA 协议", 170001007: "账号未同意欧盟数据协议", 170001008: "账号未完成年龄验证",
  170001009: "商品类目不支持", 170001010: "佣金计划失败或被拒", 170001011: "商品不存在", 170001012: "商品不可用", 170001013: "橱窗商品数超上限",
  170001014: "被反垃圾规则拦截", 170001015: "被 TikTok Shop 风控拦截", 170001018: "账号收款信息未验证", 16011007: "挂车文案超过 30 字", 16011009: "挂车文案有违规词", 16011069: "挂车文案有标点或表情", 170001019: "今天的预审次数已用完",
  170001020: "发布太频繁，过一段时间再发",
  170001024: "封面时间无效", 170001025: "封面时间超过视频时长", 170001030: "账号被封", 170001031: "账号被禁止发布",
  170001040: "视频文件已失效，要重新上传", 170001060: "名额已满：账号违规，名额被降低", 170001061: "名额已满：新手期",
  170001062: "名额已满：平台上限", 170001063: "该商品只支持拍卖，不能挂视频",
};
export const errText = (code: number, message: string) => (ERR[code] ? `${ERR[code]}（${code}）` : `${message || "TikTok 返回错误"}（${code}）`);
/** 只有已知的明确拒绝（授权 / 签名 / 账号商品名额 / 挂车文案）才算没发出；其余错误码可能已发出 → 待核对，不自动重发 */
export const isDefiniteReject = (code: number) => code !== 170001050 && /^(1700010\d\d|160110\d\d|10[56]\d{3})$/.test(String(code));

// ---------- 接口数据 ----------
export type Account = {
  id: string; app_code: string; username: string; avatar_url: string | null; user_type: string | null; region: string | null;
  granted_scopes: string[]; access_expires_at: string | null; refresh_expires_at: string | null; last_error: string | null;
  daily_limit: number | null; last_quota: string | null; authorized_by: string; created_at: string;
  posted_today: number; open_jobs: number;
};
export type Issue = { risk?: string; code?: string; suggestions: string[] };
export type Precheck = { violation: { status: string; issues: Issue[] }; quality: { status: string; issues: Issue[] } | null };
export type Job = {
  id: string; account_id: string | null; username: string; file_name: string; duration_ms: number | null; mode: "now" | "schedule"; status: JobStatus;
  scheduled_at: string | null; caption: string; product_id: string; product_title: string; product_image: string | null; anchor_title: string;
  thumb: string | null; music_id: string | null; music_title: string | null; is_ai: boolean; precheck: Precheck | null; video_id: string | null; error: string | null;
  publish_started_at: string | null; published_at: string | null; published_by: string | null; created_by: string; created_at: string;
};
export type Product = { id: string; title: string; price: string; image: string | null; sales: number | null; /** 商家 SKU，按店铺后台顺序；第一个代表这条 listing */ skus: string[] };
export type Music = { id: string; title: string; author: string; cover: string | null; duration: number; play: string | null; /** 直连放不了时走服务器中转 */ relay: string | null };
export type TagGroup = { id: string; name: string; tags: string[] };

export const USER_TYPE: Record<string, string> = {
  TIKTOK_SHOP_OFFICIAL_ACCOUNT: "官号", TIKTOK_MARKETING_ACCOUNT: "渠道号", TIKTOK_SHOP_CREATOR: "达人",
};
/** 要重新授权：续期失败且手上的令牌也过期了（还没过期就照常能用） */
export const needsAuth = (a: Pick<Account, "last_error" | "access_expires_at" | "refresh_expires_at">, now = Date.now()) =>
  (!!a.refresh_expires_at && Date.parse(a.refresh_expires_at) < now) || (!!a.last_error && !(a.access_expires_at && Date.parse(a.access_expires_at) > now));
/** 页面开着时还要继续查的：预审 / 提交 / 发布中，以及预审刚过、等着自动发的「立即发布」 */
export const isLive = (j: Pick<Job, "status" | "mode" | "error" | "created_at">, now = Date.now()) =>
  LIVE.includes(j.status) || (j.status === "ready" && j.mode === "now" && !j.error && now - Date.parse(j.created_at) < MISS_MINUTES * 60_000);
/** 发布必需的权限 */
export const NEED_SCOPES = ["creator.video.write"];
