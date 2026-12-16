// 申样审核意见：从 tts-export(kind=samples) 读一次原始数据，在浏览器里按负责人勾选的条件分类。
// 改条件只重新分类，不重新调 API；同一店铺 30 分钟内的数据直接复用，存本浏览器（刷新页面也不重读），手动「重新读取」随时可用（负责人 12-16）。
//
// 判定（2026-11-17 负责人要求：多选框勾选才生效，条件之间为「且」）：
//   ① 任一勾选的「不批准条件」命中 → 不批准
//   ② 否则：勾选的「推荐条件」全部满足 → 推荐批准（一个都没勾 → 待审核）
//   ③ 其余 → 待审核
import * as XLSX from "xlsx";
import { invokeFn } from "@/lib/api";

export * from "@/lib/sampleRules";
import { CACHE_MINUTES, classifySample, parse, type Chunk, type SampleCreatorRow, type SampleRaw, type SampleRules } from "@/lib/sampleRules";

// 同一店铺的原始数据缓存（页面内切换 TAB 不丢）
type CacheEntry = {
  raws: SampleRaw[]; errors: string[]; fetchedAt: number; complete: boolean;
  /** 诊断：后台未部署新版（没有 USD 列）/ 汇率设置缺少的币种 */
  staleBackend: boolean; missingCurrencies: string[];
};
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
export function isFresh(e?: CacheEntry): boolean { return !!e && e.complete && Date.now() - e.fetchedAt < CACHE_MINUTES * 60_000; }

/** 批样成功后从缓存去掉这些申样单：刷新页面用缓存时不再显示为待审（本次会话里按钮仍显示 ✓） */
export function dropFromCache(shopId: string, appIds: string[]) {
  const e = cached(shopId);
  if (!e || !appIds.length) return;
  const gone = new Set(appIds);
  e.raws = e.raws.filter((r) => !gone.has(r.appId));
  if (e.complete) persist(shopId, e);
}

/** 分片读取，每片读完回调一次（边读边显示） */
export async function fetchSamples(shopId: string, onChunk: (all: SampleRaw[], p: { done: number; total: number | null }, errors: string[]) => void): Promise<CacheEntry> {
  const entry: CacheEntry = { raws: [], errors: [], fetchedAt: Date.now(), complete: false, staleBackend: false, missingCurrencies: [] };
  cache.set(shopId, entry);
  let cursor: Record<string, unknown> | null = null;
  let lastKey = "";
  do {
    const c: Chunk = await invokeFn<Chunk>("tts-export", { kind: "samples", shop_id: shopId, cursor }, { timeout: 150000 });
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
  return entry;
}

/** 用当前条件把已读取的数据导出 xlsx（不调 API） */
export function downloadSampleXlsx(raws: SampleRaw[], k: SampleRules, region: string) {
  const head = ["审核建议", "建议理由", "申样单 ID", "申请状态", "达人用户名", "达人昵称", "TikTok用户ID", "粉丝数", "达人GMV(USD)", "达人GMV(本币)", "币种",
    "达人销量(件)", "平台履约率(%)", "带货率", "电商视频平均播放", "建联表发样次数", "建联表有VID次数", "建联表未出素材次数", "最近发样日", "建联同事",
    "商家SKU", "SKU 名称", "SKU ID", "商品 ID", "商品名称", "申请佣金率", "平台可审批", "不可审批原因", "服务商", "审核截止时间", "creator_open_id",
    "归因BD", "最近互动日", "最近互动", "接口发样未登记"];
  const body = raws.map((r) => {
    const c = classifySample(r, k);
    return [c.advice, c.reasons, r.appId, r.status, r.username, r.nickname, r.ttUid, r.followers ?? "", r.gmvUsd ?? "", r.gmvLocal ?? "", r.currency,
      r.units ?? "", r.fulfill ?? "", r.postRate ?? "", r.plays ?? "", r.regSamples, r.regVid, r.regOpen, r.regLast, r.regStaff,
      r.merchantSku, r.sku, r.skuId, r.productId, r.product, r.commission, r.approvable === null ? "" : r.approvable ? "是" : "否",
      r.disReasons, r.partner, r.deadline, r.openId, r.ownerBd, r.actDate, r.actType, r.apiOnly];
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...body]), "审核建议");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["条件", "值"], ...Object.entries(k).map(([a, b]) => [a, JSON.stringify(b)])]), "规则");
  XLSX.writeFile(wb, `${region}_申样审核建议_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

// ── 批样通过（1215.629）：调 outreach-sample-review，通过后登记到「建联-自动」sheet（1215.630）──
export type ReviewResult = { application_id: string; ok: boolean; error?: string; row?: number };
export type ApproveResponse = { site: string; results: ReviewResult[]; sheet: string | null; register_error: string | null; style_error: string | null };
/** 可批的申样单：平台未标不可审批 */
export const approvableApps = (r: SampleCreatorRow) => r.apps.filter((a) => a.approvable !== false);
export async function approveSamples(shopId: string, apps: SampleRaw[]) {
  const items = apps.map((a) => ({
    application_id: a.appId, username: a.username, nickname: a.nickname, followers: a.followers, fulfill: a.fulfill,
    gmv_local: a.gmvLocal, merchant_sku: a.merchantSku, sku_name: a.sku,
  }));
  return invokeFn<ApproveResponse>("outreach-sample-review", { action: "approve", shop_id: shopId, items }, { timeout: 150000 });
}
