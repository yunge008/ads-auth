// SP（Shopee PH / TH）营收利润表服务端：上传暂存 → 核对 → 确认生效；页面取数；飞书只读（回款、广告费、商品成本、月度汇总）。规则见 docs/SP_FIN.md
import type { SupabaseClient } from "@supabase/supabase-js";
import { cellText } from "./fin-panel/config";
import { FIN_FIELDS, SP_SITES, type AdDay, type Cells, type FinBatch, type OrdFact, type RateRange, type SpFeishu, type SpLock, type SpSite } from "./sp-fin/types";
import { feishuToken, fs } from "./sample-digest-sheet.server";

/** SP 经营数据表：SP财务回款、SP广告费实际消耗、月度汇总 */
const SS_SP = "CB2bsBhbSh4Y9gt536kczRi8nLf", SHEET = { payback: "2yGUbJ", ads: "gB125x", month: "3TyKOc" };
/** 商品信息表 */
const SS_PRODUCT = "MW6GsCj6UhAjWxtGigTcCZpDnSe", PRODUCT_SHEET = "aj8Zyn";

const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => {
  if (r.error) throw new Error(/sp_\w+.*(does not exist|schema cache)|schema cache.*sp_|could not find.*sp_/i.test(r.error.message) ? "SP 数据表未建，先执行 migration 20261229020000" : r.error.message);
  return r.data as T;
};
const bad = (m: string): never => { throw new Error(m); };
const isSite = (s: unknown): s is SpSite => SP_SITES.includes(s as SpSite);
const YM = /^20\d{2}-(0[1-9]|1[0-2])$/, YMD = /^20\d{2}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/;
const site = (s: unknown) => (isSite(s) ? s : bad("站点只能是 PH / TH"));
const ym = (s: unknown) => (typeof s === "string" && YM.test(s) ? s : bad("月份格式不对"));
const day = (s: unknown) => (typeof s === "string" && YMD.test(s) ? s : bad("日期格式不对"));
const int = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : bad("行号或标志不对"));
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : bad("金额不是数字"));
const nn = (v: unknown) => (v == null ? null : n(v));
const text = (v: unknown, max: number) => String(v ?? "").slice(0, max);
const ids = (v: unknown) => (Array.isArray(v) ? v.map(int).slice(0, 200) : []);

// ── 飞书（只读） ──
async function read(tok: string, ss: string, range: string): Promise<unknown[][]> {
  const d = await fs<{ valueRange: { values: unknown[][] | null } }>(tok, "GET", `/sheets/v2/spreadsheets/${ss}/values/${encodeURIComponent(range)}?valueRenderOption=UnformattedValue`);
  return (d.valueRange.values ?? []).map((r) => r ?? []);
}
const numOrNull = (v: unknown): number | null => { if (typeof v === "number") return v; const t = cellText(v).replace(/,/g, ""); return t && Number.isFinite(Number(t)) ? Number(t) : null; };
const dateText = (v: unknown): string => {
  if (typeof v === "number") return new Date(Math.round((v - 25569) * 86400_000)).toISOString().slice(0, 10);
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(cellText(v));
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "";
};
export function parseSpFeishu(payback: unknown[][], ads: unknown[][]): SpFeishu {
  return {
    payback: payback.slice(2).filter((r) => isSite(cellText(r[0]))).map((r) => [cellText(r[0]), dateText(r[1]), numOrNull(r[5]), cellText(r[7])]),
    ads: ads.slice(1).flatMap((r) => { const m = /^(20\d{2})-?(\d{2})$/.exec(cellText(r[0])); return m ? [[`${m[1]}-${m[2]}`, numOrNull(r[1]), numOrNull(r[2]), cellText(r[3])] as SpFeishu["ads"][number]] : []; }),
  };
}
type Snap = { feishu: SpFeishu; products: unknown[][] };
export type SpTables = Snap & { syncedAt: string };
/** 现读飞书并存一份；products 给了就不再读商品信息表 */
export async function syncSpTables(db: SupabaseClient, products?: unknown[][]): Promise<SpTables> {
  const syncedAt = new Date().toISOString(), tok = await feishuToken();
  const [pb, ads, prod] = await Promise.all([
    read(tok, SS_SP, `${SHEET.payback}!A1:I1000`), read(tok, SS_SP, `${SHEET.ads}!A1:D200`), products ?? read(tok, SS_PRODUCT, `${PRODUCT_SHEET}!A1:B5000`),
  ]);
  const feishu = parseSpFeishu(pb, ads), list = prod.filter((r) => cellText(r[0])).map((r) => [cellText(r[0]), r[1] ?? null]);
  if (!feishu.payback.length || !feishu.ads.length || list.length < 100) throw new Error("飞书 SP 表读到的内容不完整，沿用上一份");
  const data: Snap = { feishu, products: list };
  must(await db.from("sp_feishu_snapshot").upsert({ id: 1, data, synced_at: syncedAt }));
  return { ...data, syncedAt };
}

// ── 页面取数 ──
export type SpPayload = { batches: FinBatch[]; orders: OrdFact[]; dirty: [SpSite, string][]; rates: RateRange[]; adDays: AdDay[]; locks: SpLock[] } & SpTables;
export async function loadSp(db: SupabaseClient, live: boolean): Promise<SpPayload> {
  const [panel, snap] = await Promise.all([db.rpc("sp_panel"), live ? null : db.from("sp_feishu_snapshot").select("data,synced_at").eq("id", 1).maybeSingle()]);
  const p = must(panel) as Omit<SpPayload, keyof SpTables>, s = snap && (must(snap) as { data: Snap; synced_at: string } | null);
  return { ...p, ...(s ? { ...s.data, syncedAt: s.synced_at } : await syncSpTables(db)) };
}

// ── 上传 ──
export type BatchHead = { id: number; site: SpSite; kind: "fin" | "ord"; key: string; source: string; status: string; file: string; lines: number; off_chain: boolean; meta: Record<string, unknown>; created_by: string; created_at: string; activated_at: string | null; replaced_at: string | null; pruned_at: string | null };
const HEAD = "id,site,kind,key,source,status,file,lines,off_chain,meta,created_by,created_at,activated_at,replaced_at,pruned_at";
export async function listBatches(db: SupabaseClient): Promise<{ batches: BatchHead[] }> {
  return { batches: must(await db.from("sp_batches").select(HEAD).in("status", ["active", "replaced"]).order("id", { ascending: false }).limit(1000)) as BatchHead[] };
}

export type StageResult = { id: number; old: BatchHead | null; overlap: { id: number; key: string; file: string; orders: number; lines: number }[] };
type Body = Record<string, unknown>;

/** 登记一份上传；内容和现用版本完全相同 → same，不用传明细 */
export async function begin(db: SupabaseClient, b: Body, by: string): Promise<{ id?: number; same?: boolean }> {
  const s = site(b.site), kind = b.kind === "fin" || b.kind === "ord" ? b.kind : bad("文件类型不对"), key = kind === "fin" ? day(b.key) : ym(b.key), hash = text(b.hash, 64);
  if (!/^[0-9a-f]{64}$/.test(hash)) bad("文件指纹不对");
  const old = must(await db.from("sp_batches").select("hash").eq("site", s).eq("kind", kind).eq("key", key).eq("status", "active").maybeSingle()) as { hash: string } | null;
  if (old?.hash === hash) return { same: true };
  must(await db.from("sp_batches").delete().in("status", ["staging", "ready"]).lt("created_at", new Date(Date.now() - 86400_000).toISOString()));
  const lines = int(b.lines), meta = b.meta && typeof b.meta === "object" ? b.meta : {};
  if (JSON.stringify(meta).length > 20_000) bad("文件信息过长");
  const r = must(await db.from("sp_batches").insert({ site: s, kind, key, file: text(b.file, 200), hash, lines, meta, created_by: by, source: "upload" }).select("id").single()) as { id: number };
  return { id: r.id };
}

/** 明细分批写入暂存；重发同一批不会重复 */
export async function stage(db: SupabaseClient, b: Body): Promise<{ ok: true }> {
  const id = int(b.id), rows = Array.isArray(b.rows) ? (b.rows as unknown[][]) : [];
  if (!rows.length || rows.length > 2500) bad("一次 1～2500 行");
  const head = must(await db.from("sp_batches").select("kind,status").eq("id", id).maybeSingle()) as { kind: string; status: string } | null;
  if (head?.status !== "staging") bad("这份上传已失效，重新上传");
  const put = async (table: string, data: object[]) => { must(await db.from(table).upsert(data, { onConflict: "batch_id,line", ignoreDuplicates: true })); };
  if (b.part === "adjust") {
    await put("sp_adjustments", rows.map((r) => ({ batch_id: id, line: int(r[0]), dim: text(r[1], 60), order_id: text(r[2], 60), fee_type: text(r[3], 200), scene: text(r[4], 300), amount: n(r[5]), note: text(r[6], 300) })));
  } else if (head!.kind === "ord") {
    await put("sp_order_lines", rows.map((r) => ({ batch_id: id, line: int(r[0]), order_id: text(r[1], 40), d: day(r[2]), sku: text(r[3], 200), qty: n(r[4]), flags: int(r[5]), v: nn(r[6]), sub: nn(r[7]), act: nn(r[8]), est: nn(r[9]) })));
  } else {
    await put("sp_income_lines", rows.map((r) => {
      const o: Record<string, unknown> = { batch_id: id, line: int(r[0]), order_id: text(r[1], 40), d: day(r[2]) };
      // 0 存空值，省空间
      for (let i = 0; i < FIN_FIELDS.length; i++) o[`f${i}`] = nn(r[3 + i]) || null;
      return o;
    }));
  }
  return { ok: true };
}
export const stageDone = async (db: SupabaseClient, b: Body) => must(await db.rpc("sp_stage_done", { p_batch: int(b.id) })) as StageResult;
/** 恢复旧版本前看会和哪些现用文件重复 */
export const overlapOf = async (db: SupabaseClient, b: Body) => ({ overlap: must(await db.rpc("sp_overlap", { p_batch: int(b.id) })) as StageResult["overlap"] });
export const activate = async (db: SupabaseClient, b: Body, by: string) => must(await db.rpc("sp_activate", { p_new: ids(b.ids), p_replace: ids(b.replace), p_off: ids(b.off), p_by: by })) as { dirty: [SpSite, string][] };
export async function refreshMonth(db: SupabaseClient, b: Body) { must(await db.rpc("sp_refresh_month", { p_site: site(b.site), p_ym: ym(b.ym) })); return { ok: true }; }
export async function discard(db: SupabaseClient, b: Body) { must(await db.from("sp_batches").delete().in("id", ids(b.ids)).in("status", ["staging", "ready"])); return { ok: true }; }
export async function setChain(db: SupabaseClient, b: Body) { must(await db.from("sp_batches").update({ off_chain: b.off === true }).eq("id", int(b.id)).eq("kind", "fin")); return { ok: true }; }

// ── 广告费（按日）、估算汇率 ──
export async function saveAds(db: SupabaseClient, b: Body, by: string) {
  const rows = (Array.isArray(b.rows) ? (b.rows as unknown[][]) : []).map((r) => ({ site: site(r[0]), day: day(r[1]), usd: n(r[2]) >= 0 ? (r[2] as number) : bad("广告费不能是负数"), file: text(b.file, 200), updated_by: by, updated_at: new Date().toISOString() }));
  if (!rows.length || rows.length > 2000) bad("一次 1～2000 天");
  must(await db.from("sp_ad_days").upsert(rows, { onConflict: "site,day" }));
  return { ok: true };
}
export async function clearAds(db: SupabaseClient, b: Body) {
  const m = ym(b.ym), next = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 1)).toISOString().slice(0, 10);
  must(await db.from("sp_ad_days").delete().eq("site", site(b.site)).gte("day", `${m}-01`).lt("day", next));
  return { ok: true };
}
/** 整组替换一个站点的估算汇率区间；区间不能重叠 */
export async function saveRates(db: SupabaseClient, b: Body) {
  const s = site(b.site), rows = (Array.isArray(b.rows) ? (b.rows as unknown[][]) : []).map((r) => ({ site: s as string, from_day: day(r[0]), to_day: r[1] ? day(r[1]) : null, rate: n(r[2]) > 0 ? (r[2] as number) : bad("汇率要大于 0") })).sort((x, y) => x.from_day.localeCompare(y.from_day));
  rows.forEach((r, i) => {
    if (r.to_day && r.to_day < r.from_day) bad(`${r.from_day} 的结束日期早于开始`);
    if (i && (!rows[i - 1].to_day || rows[i - 1].to_day! >= r.from_day)) bad(`${rows[i - 1].from_day} 和 ${r.from_day} 两段重叠`);
  });
  if (rows.length) must(await db.from("sp_rates").upsert(rows, { onConflict: "site,from_day" }));
  let q = db.from("sp_rates").delete().eq("site", s);
  if (rows.length) q = q.not("from_day", "in", `(${rows.map((r) => r.from_day).join(",")})`);
  must(await q);
  return { ok: true };
}

// ── 锁定 ──
const cells = (v: unknown): Cells => {
  const out: Cells = {};
  for (const [k, x] of Object.entries((v ?? {}) as Record<string, unknown>)) if (/^[A-Z]{1,2}$/.test(k)) out[k] = typeof x === "number" && Number.isFinite(x) ? x : null;
  return out;
};
const letter = (i: number) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : "") + String.fromCharCode(65 + (i % 26));
/** 飞书「月度汇总」现值：站点月主行 + 下一行副行 */
export function parseMonthSheet(rows: unknown[][]): Map<string, { m: Cells; s: Cells }> {
  const out = new Map<string, { m: Cells; s: Cells }>();
  const toCells = (r: unknown[] = []) => Object.fromEntries(Array.from({ length: 89 }, (_, i) => [letter(i + 2), typeof r[i + 2] === "number" ? (r[i + 2] as number) : null])) as Cells;
  rows.forEach((r, i) => { const s = cellText(r[0]), m = cellText(r[1]).slice(0, 7); if (isSite(s) && YM.test(m)) out.set(`${s}|${m}`, { m: toCells(r), s: toCells(rows[i + 1]) }); });
  return out;
}
export async function lockMonths(db: SupabaseClient, b: Body, by: string) {
  const items = (Array.isArray(b.items) ? (b.items as Body[]) : []).slice(0, 60);
  if (!items.length) bad("没有选月份");
  const locked_at = new Date().toISOString();
  let rows: object[];
  if (b.source === "feishu") {
    const cur = parseMonthSheet(await read(await feishuToken(), SS_SP, `${SHEET.month}!A1:CM400`));
    const lack = items.filter((x) => !cur.has(`${site(x.site)}|${ym(x.ym)}`));
    if (lack.length) bad(`飞书「月度汇总」没有：${lack.map((x) => `${x.site} ${x.ym}`).join("、")}`);
    rows = items.map((x) => ({ site: x.site, ym: x.ym, source: "feishu", result: cur.get(`${x.site}|${x.ym}`), costs: null, locked_at, locked_by: by }));
  } else {
    rows = items.map((x) => {
      const r = (x.result ?? {}) as Body, costs = Object.fromEntries(Object.entries((x.costs ?? {}) as Body).map(([k, v]) => [text(k, 100), n(v)]));
      const m = cells(r.m);
      if (m.C == null || m.BG == null) bad(`${x.site} ${x.ym} 没有结果可锁`);
      return { site: site(x.site), ym: ym(x.ym), source: "calc", result: { m, s: cells(r.s) }, costs, locked_at, locked_by: by };
    });
  }
  must(await db.from("sp_locks").upsert(rows, { onConflict: "site,ym" }));
  return { ok: true };
}
export async function unlockMonth(db: SupabaseClient, b: Body) { must(await db.from("sp_locks").delete().eq("site", site(b.site)).eq("ym", ym(b.ym))); return { ok: true }; }
