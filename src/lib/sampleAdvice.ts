// 申样审核意见：从 tts-export(kind=samples) 读一次原始数据，在浏览器里按负责人勾选的条件分类。
// 改条件只重新分类，不重新调 API；同一店铺 30 分钟内的数据直接复用，存本浏览器（刷新页面也不重读），手动「重新读取」随时可用（负责人 12-16）。
// 1218.679（负责人 12-18）：缓存改 1 天 + 服务器缓存：打开先取服务器那份（每天新加坡 07:10 起预拉，或任何人手动重新读取后的那份），
// 比本浏览器的新就替换；都超过 1 天才自动现读。手动「重新读取」边读边写服务器缓存，其他人打开即看到。
//
// 判定（2026-11-17 负责人要求：多选框勾选才生效，条件之间为「且」）：
//   ① 任一勾选的「不批准条件」命中 → 不批准
//   ② 否则：勾选的「推荐条件」全部满足 → 推荐批准（一个都没勾 → 待审核）
//   ③ 其余 → 待审核
import * as XLSX from "xlsx";
import { getAdminName, invokeFn } from "@/lib/api";

export * from "@/lib/sampleRules";
import { CACHE_HOURS, classifySample, parse, type Chunk, type SampleCreatorRow, type SampleRaw, type SampleRules } from "@/lib/sampleRules";
import { exportName } from "@/lib/exportName";

// 同一店铺的原始数据缓存（页面内切换 TAB 不丢）
type CacheEntry = {
  raws: SampleRaw[]; errors: string[]; fetchedAt: number; complete: boolean;
  /** 诊断：后台未部署新版（没有 USD 列）/ 汇率设置缺少的币种 */
  staleBackend: boolean; missingCurrencies: string[];
  /** 1218.682 / 1218.685：审核记录 申样单 ID → [APPROVED/REJECTED/EXPIRED/WITHDRAWN/CANCELLED, 操作人（TikTok 后台审的 =「TikTok后台」）, ISO 时间] */
  reviews?: Record<string, Review>;
  /** 1218.690：申样备注 申样单 ID → [原文（空 = 已清空）, 修改账号, ISO 时间] */
  notes?: Record<string, Note>;
};
export type Review = [string, string, string];
export type Note = [string, string, string];
const cache = new Map<string, CacheEntry>();
const LS_PREFIX = "sample-advice-cache:";
/** 读完整的一份才存本浏览器；超出容量就只留内存（不影响使用） */
function persist(shopId: string, e: CacheEntry) {
  try { localStorage.setItem(LS_PREFIX + shopId, JSON.stringify(e)); } catch {
    try { localStorage.removeItem(LS_PREFIX + shopId); } catch { /* 忽略 */ }
  }
}
export function cached(shopId: string): CacheEntry | undefined {
  const m = cache.get(shopId);
  if (m) return m;
  try {
    const s = localStorage.getItem(LS_PREFIX + shopId);
    if (!s) return undefined;
    const e = JSON.parse(s) as CacheEntry;
    if (!e?.complete || !Array.isArray(e.raws)) return undefined;
    cache.set(shopId, e);
    return e;
  } catch { return undefined; }
}
export function isFresh(e?: CacheEntry): boolean { return !!e && e.complete && Date.now() - e.fetchedAt < CACHE_HOURS * 3600_000; }

/** 取服务器缓存：比本浏览器的新才回传数据并替换；返回是否替换了 */
type ServerCache = { fetched_at: string | null; unchanged?: boolean; columns?: string[]; rows?: Chunk["rows"]; errors?: string[]; missing_currencies?: string[]; reviews?: Record<string, Review>; notes?: Record<string, Note> };
/** force：现读完后取服务器那份（含已审核带过来的单），不比时间 */
export async function pullServerCache(shopId: string, force = false): Promise<boolean> {
  const local = cached(shopId);
  const since = local?.complete && !force ? local.fetchedAt : 0;
  const r = await invokeFn<ServerCache>("tts-export", { kind: "samples_cache_get", shop_id: shopId, since }, { timeout: 60000 });
  const reviews = r.reviews ?? {};
  const notes = r.notes ?? {};
  if (!r.fetched_at || r.unchanged || !r.columns || !r.rows || Date.parse(r.fetched_at) <= since) {
    // 数据没变也更新审核记录、备注（别人刚批过 / 刚写过）
    if (local && (Object.keys(reviews).length || Object.keys(notes).length)) {
      local.reviews = { ...local.reviews, ...reviews }; local.notes = mergeNotes(local.notes, notes);
      if (local.complete) persist(shopId, local);
      return true;
    }
    return false;
  }
  const e: CacheEntry = {
    raws: parse(r.columns, r.rows), errors: r.errors ?? [], fetchedAt: Date.parse(r.fetched_at), complete: true,
    staleBackend: !r.columns.includes("达人GMV(USD)"), missingCurrencies: r.missing_currencies ?? [], reviews: { ...local?.reviews, ...reviews },
    notes: mergeNotes(local?.notes, notes),
  };
  cache.set(shopId, e);
  persist(shopId, e);
  return true;
}

/** 备注合并：同一张申样单取修改时间较新的那份（服务器那份可能比本机刚存的旧） */
function mergeNotes(a: Record<string, Note> | undefined, b: Record<string, Note>): Record<string, Note> {
  const out = { ...a };
  for (const [id, n] of Object.entries(b)) if (!out[id] || out[id][2] <= n[2]) out[id] = n;
  return out;
}

/** 写申样备注：1222.727 起按 SKU（= 一张申样单）存；成功后更新本机缓存并通知两个页面 */
export const SAMPLE_NOTE_EVENT = "sample-note-saved";
export type SampleNoteEvent = { shopId: string; ids: string[]; note: Note };
export async function saveNote(shopId: string, appId: string, text: string): Promise<Note> {
  const r = await invokeFn<{ note: string; by: string; at: string }>("outreach-sample-review", { action: "note", shop_id: shopId, ids: [appId], note: text }, { timeout: 30000 });
  const n: Note = [r.note, r.by, r.at];
  const e = cached(shopId);
  if (e) { e.notes = { ...e.notes, [appId]: n }; if (e.complete) persist(shopId, e); }
  // 1219.708：申样审核 / 寄样跟踪两处共用备注，改一处另一处即时同步（负责人 12-19）
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<SampleNoteEvent>(SAMPLE_NOTE_EVENT, { detail: { shopId, ids: [appId], note: n } }));
  return n;
}

/** 批样成功后在缓存里标记「已通过 · 操作人 · 时间」（1218.682：负责人要求留着显示，不再删掉）；库里的状态列由 outreach-sample-review 改 */
export function markReviewed(shopId: string, appIds: string[], result: "APPROVED" | "REJECTED") {
  const e = cached(shopId);
  if (!e || !appIds.length) return;
  const at = new Date().toISOString(), by = getAdminName();
  e.reviews = { ...e.reviews, ...Object.fromEntries(appIds.map((id) => [id, [result, by, at] as Review])) };
  if (e.complete) persist(shopId, e);
}

/** 分片读取，每片读完回调一次（边读边显示） */
export async function fetchSamples(shopId: string, onChunk: (all: SampleRaw[], p: { done: number; total: number | null }, errors: string[]) => void): Promise<CacheEntry> {
  const prev = cached(shopId);
  const entry: CacheEntry = { raws: [], errors: [], fetchedAt: Date.now(), complete: false, staleBackend: false, missingCurrencies: [], reviews: prev?.reviews, notes: prev?.notes };
  cache.set(shopId, entry);
  let cursor: Record<string, unknown> | null = null;
  let lastKey = "";
  const cacheRun = `manual:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  do {
    const c: Chunk = await invokeFn<Chunk>("tts-export", { kind: "samples", shop_id: shopId, cursor, cache_run: cacheRun }, { timeout: 150000 });
    entry.raws.push(...parse(c.columns, c.rows));
    if (!c.columns.includes("达人GMV(USD)")) entry.staleBackend = true;
    for (const m of c.meta?.missing_currencies ?? []) if (!entry.missingCurrencies.includes(m)) entry.missingCurrencies.push(m);
    entry.errors.push(...c.errors);
    onChunk(entry.raws, c.progress, entry.errors);
    cursor = c.next_cursor;
    const key = JSON.stringify(cursor);
    if (cursor && key === lastKey) throw new Error("分片没有推进，已停止");
    lastKey = key;
  } while (cursor);
  entry.complete = true;
  entry.fetchedAt = Date.now();
  persist(shopId, entry);
  // 1218.685：服务器那份 = 库表 sample_applications 的待审 + 3 天内离开待审的单；取不到就用这次读到的
  try { await pullServerCache(shopId, true); } catch { /* 忽略 */ }
  return cached(shopId) ?? entry;
}

/** 用当前条件把已读取的数据导出 xlsx（不调 API） */
export function downloadSampleXlsx(raws: SampleRaw[], k: SampleRules, region: string) {
  const head = ["审核建议", "建议理由", "申样单 ID", "申请状态", "达人用户名", "达人昵称", "TikTok用户ID", "粉丝数", "达人GMV(USD)", "达人GMV(本币)", "币种",
    "达人销量(件)", "平台履约率(%)", "电商视频平均播放", "建联表发样次数", "建联表有VID次数", "建联表未出素材次数", "最近发样日", "建联同事",
    "商家SKU", "SKU 名称", "SKU ID", "商品 ID", "商品名称", "申请佣金率", "平台可审批", "不可审批原因", "服务商", "审核截止时间", "creator_open_id",
    "归因BD", "最近互动日", "最近互动", "接口发样未登记"];
  const body = raws.map((r) => {
    const c = classifySample(r, k);
    return [c.advice, c.reasons, r.appId, r.status, r.username, r.nickname, r.ttUid, r.followers ?? "", r.gmvUsd ?? "", r.gmvLocal ?? "", r.currency,
      r.units ?? "", r.fulfill ?? "", r.plays ?? "", r.regSamples, r.regVid, r.regOpen, r.regLast, r.regStaff,
      r.merchantSku, r.sku, r.skuId, r.productId, r.product, r.commission, r.approvable === null ? "" : r.approvable ? "是" : "否",
      r.disReasons, r.partner, r.deadline, r.openId, r.ownerBd, r.actDate, r.actType, r.apiOnly];
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...body]), "审核建议");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["条件", "值"], ...Object.entries(k).map(([a, b]) => [a, JSON.stringify(b)])]), "规则");
  XLSX.writeFile(wb, exportName(`${region}_申样审核建议_${new Date().toISOString().slice(0, 10)}.xlsx`));
}

// ── 批样通过（1215.629）：调 outreach-sample-review，通过后登记到「建联-自动」sheet（1215.630）──
export type ReviewResult = { application_id: string; ok: boolean; error?: string; row?: number };
export type ApproveResponse = { site: string; results: ReviewResult[]; sheet: string | null; register_error: string | null; style_error: string | null };
/** 可批的申样单：平台未标不可审批 */
export const approvableApps = (r: SampleCreatorRow) => r.apps.filter((a) => a.approvable !== false);
/** 本账号能否批这家店的样品（1222.727）；后台还是旧版时按可批处理（旧版后端也不限站点） */
export async function fetchApproveDuty(shopId: string): Promise<{ site: string; allowed: boolean; staff: string[] }> {
  try {
    return await invokeFn("outreach-sample-review", { action: "can_approve", shop_id: shopId }, { timeout: 30000 });
  } catch (e) {
    if (/action 只能是/.test((e as Error).message)) return { site: "", allowed: true, staff: [] };
    throw e;
  }
}
export async function approveSamples(shopId: string, apps: SampleRaw[]) {
  const items = apps.map((a) => ({
    application_id: a.appId, username: a.username, nickname: a.nickname, followers: a.followers, fulfill: a.fulfill,
    gmv_local: a.gmvLocal, merchant_sku: a.merchantSku, sku_name: a.sku,
  }));
  return invokeFn<ApproveResponse>("outreach-sample-review", { action: "approve", shop_id: shopId, items }, { timeout: 150000 });
}

// ── 出单 7/30 天（1218.680）：按用户名读达人出单数据（co_daily），所有站点，USD ──
/** [g7 分, g30 分, 订单7, 订单30, 前三站点 [站点, g30分, g7分], 前三 SKU [SKU, g30分, g7分], 站点数, SKU 数] */
export type CreatorGmv = [number, number, number, number, [string, number, number][], [string, number, number][], number, number];
export const normHandle = (h: string) => String(h ?? "").trim().replace(/^@+/, "").replace(/\s+/g, "").toLowerCase();
export async function fetchCreatorGmv(handles: string[]): Promise<Record<string, CreatorGmv>> {
  if (!handles.length) return {};
  const r = await invokeFn<{ gmv: Record<string, CreatorGmv> }>("tts-export", { kind: "samples_creator_gmv", handles }, { timeout: 60000 });
  return r.gmv ?? {};
}
/** 跳到达人出单「达人」视图并搜索该达人（页面保活组件不在路由匹配内，用 sessionStorage + 事件传参） */
export const CO_JUMP_KEY = "co-jump";
export function jumpToCreatorOrders(q: string) {
  try { sessionStorage.setItem(CO_JUMP_KEY, JSON.stringify({ q, span: "30", t: Date.now() })); } catch { /* 忽略 */ }
  window.dispatchEvent(new Event(CO_JUMP_KEY));
}
