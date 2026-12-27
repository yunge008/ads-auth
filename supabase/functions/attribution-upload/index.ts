// Excel 广告表上传 + 归因。文件名约定「站点 MAX yyyymm.xlsx」→ 每文件一个批次。
//
// 【口径：上传与归因彻底解耦】
//   上传阶段只做两件事：把原始行落库（ad_upload_rows），再按 (VID, 达人昵称, 商品ID, 内容类型, 币种)
//   在数据库里归并成 ad_upload_agg，并**在归并那一刻就按后台汇率折成 USD 存下来**（gmv_usd/cost_usd/usd_rate）。
//   **不计算、不存储任何归因结果。** 汇率改了跑 RPC attribution_rebuild_agg_usd(month) 就地重算，不用重传。
//   归因一律在出报表的那一刻现算：重新 loadAttrContext() 读当下的 creator_registry / creator_ownership /
//   creator_alias / site_handovers / attribution_review，再跑引擎。所以「同步达人登记」之后不需要重传、
//   不需要重跑批次，刷新报表就是新结果。ad_upload_rows.attr_* 四列已废弃，只留历史痕迹，不再读写。
//
// Body: { action, ... }
//   create   { file_name, country, month:'YYYY-MM', note?, force?, replace_existing? } → { upload_id }
//            站点必须是英文简写（PH / TH / VN / US / MX-AR…），含汉字直接拒收（force=true 可强制）
//   append   { upload_id, rows: ParsedRow[] } （≤2000 行/批，幂等键 (upload_id,row_no)）
//   finalize { upload_id } → 数据库内原子完成归并、汇率校验、金额汇总与置 READY；不读回归并明细
//   list     { month? } → { uploads }
//   get      { upload_id, detail_for? } 或 { month, merged:true } → { summary, uploads?, last_synced_at?, detail_rows? }
//   delete   { upload_id } 或 { upload_ids: [...] } 或 { all: true }
//   diagnose { month } → 归因口径自查：逐批次统计商品卡/VID命中/昵称同站点命中/昵称异站点/从未登记 + 站点写法对照
//   site_mismatch { month } → { rows }：现算后仍归 UNMATCHED、但名字在建联/别名表里（登记在别站点）的行
//   list_exchange_rates {} / save_exchange_rate { currency, usd_rate, enabled? }（usd_rate=1 美元兑多少本币）
//   export_vid_summary { month } → 按 (国家,VID,商品ID) 聚合的唯一 VID 汇总（14 列口径）
//   unmatched_trend    { month } → 以 month 为最近一个月往前 12 个月，逐月现算 UNMATCHED 桶并按 (国家,昵称) 聚合；
//                      1206.589：用户名↔昵称合并（co_vid）+ daily = 近 30 天日 GMV（co_daily）
//
// 【两层存储】第一层 = ad_upload_agg（达人昵称/VID 维度的原始数据）；第二层 = attribution_runs +
//   attribution_run_rows（一次「全站点全人员」归因的结果快照，带历史）。前台默认读最新快照，秒开；
//   每晚 cron 刷新一次，也可以手动「立即重算」。
//   refresh       { month | months[], source?, keep? } → 生成新快照（cron 走 x-cron-key 免口令）
//   report        { month } → { run, summary }：该月最新一次 READY 快照；没有则 run=null
//   report_detail { run_id, detail_for } → 从快照明细表下钻，不重算
//   runs          { month, limit? } → 快照历史
//   registry_matrix {} / targets { month? } / handovers {} → 「数据准备」面板：达人登记矩阵、GMV 目标、站点交接
//   reconcile { month } → 金额对账：归并层 vs 快照层按内容类型/桶并排，定位数据丢在哪一步
import { loadStaffStatus, restampActive } from "../_shared/onStaff.ts";
import { corsHeaders } from "../_shared/feishu.ts";
import { admin, requireAdmin, sameName, seesAll, verifyPasscode } from "../_shared/auth.ts";
import {
  type AttrInputRow,
  type AttrRowResult,
  type AttrRunResult,
  attributeRows,
  pairResults,
  splitRanges,
  hasCjk,
  identityKey,
  isHeaderLikeSite,
  normalizeCreativeType,
  normalizeName,
  splitIdentityKey,
} from "../_shared/attribution.ts";
import {
  type AttrContextScope,
  type CompactRow,
  type DistinctRow,
  aggregateResults,
  buildReportFromCompact,
  findMissingCurrencies,
  loadAttrContext,
  loadExchangeRates,
  loadStaffMeta,
  type StaffMeta,
  loadTargets,
  monthRange,
  persistRunArtifacts,
} from "../_shared/attribution-report.ts";

const PAGE = 1000;
const DETAIL_CAP = 5000;

/** 归并行：一行 = 一个 (批次, VID, 达人昵称, 商品ID, 内容类型, 币种) 组。归因的输入单位。 */
type AggRow = {
  id: string;
  upload_id: string;
  country: string;
  month: string;
  vid: string;
  account_name: string;
  product_id: string;
  creative_type: string;
  currency: string;
  posted_at: string | null;
  rows_count: number;
  cost: number;
  gross_revenue: number;
  orders: number;
  impressions: number;
  clicks: number;
  /** 归并时按后台汇率折好的美元金额（usd_rate 为 null = 当时缺该币种汇率） */
  usd_rate: number | null;
  gmv_usd: number;
  cost_usd: number;
};

const AGG_COLUMNS =
  "id, upload_id, country, month, vid, account_name, product_id, creative_type, currency, posted_at, rows_count, cost, gross_revenue, orders, impressions, clicks, usd_rate, gmv_usd, cost_usd";

type UploadRec = {
  id: string;
  file_name: string;
  country: string;
  month: string;
  period_start: string | null;
  period_end: string | null;
  status: string;
};

function num(v: unknown): number {
  const n = Number(String(v ?? "").replace(/,/g, ""));
  return isFinite(n) ? n : 0;
}
function str(v: unknown): string {
  return String(v ?? "").trim();
}

/** 携带结构化 payload 的错误（前端可读 error.payload 拿到额外字段，如 missing_currencies）。 */
function errWithPayload(message: string, payload: Record<string, unknown>): Error & { payload: Record<string, unknown> } {
  const e = new Error(message) as Error & { payload: Record<string, unknown> };
  e.payload = payload;
  return e;
}

// ---------- 归并行 → 归因输入 ----------

function aggToInput(r: AggRow): AttrInputRow {
  // A7（2026-09-18）：发布时间只认 GMV MAX 导出表的「发布时间」列。
  // 没有就留空，由引擎退到飞书建联表的素材登记日期；**禁止 VID 高 32 位反推** ——
  // 那算出来是 UTC，当站点当地日期用，MX（UTC-6）与东南亚（UTC+7/8）必然跨日误判。
  const postedAt: string | null = r.posted_at ?? null;
  const postedAtSource: AttrInputRow["postedAtSource"] = r.posted_at ? "sheet" : null;
  return {
    key: `g:${r.id}`,
    creativeType: normalizeCreativeType(r.creative_type),
    vid: r.vid ?? "",
    accountName: r.account_name ?? "",
    country: r.country ?? "",
    postedAt,
    postedAtSource,
    currency: r.currency || "USD",
    cost: num(r.cost),
    grossRevenue: num(r.gross_revenue),
    orders: Math.round(num(r.orders)),
    month: r.month || undefined,
  };
}

async function fetchAgg(db: ReturnType<typeof admin>, uploadIds: string[]): Promise<AggRow[]> {
  const out: AggRow[] = [];
  for (let i = 0; i < uploadIds.length; i += 50) {
    const ids = uploadIds.slice(i, i + 50);
    let from = 0;
    for (;;) {
      const { data, error } = await db
        .from("ad_upload_agg")
        .select(AGG_COLUMNS)
        .in("upload_id", ids)
        .order("id", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as AggRow[];
      out.push(...rows);
      if (rows.length < PAGE) break;
      from += PAGE;
    }
  }
  return out;
}

/** 从某次快照里取「无建联」明细（已按 GMV 降序，取前 cap 行足够做诊断）。 */
async function fetchRunUnmatched(
  db: ReturnType<typeof admin>,
  runId: string,
  cap = 20000,
): Promise<Array<{ country: string; account_name: string; gmv_usd: number; rows_count: number }>> {
  const out: Array<{ country: string; account_name: string; gmv_usd: number; rows_count: number }> = [];
  for (let from = 0; from < cap; from += PAGE) {
    const { data, error } = await db
      .from("attribution_run_rows")
      .select("country, account_name, gmv_usd, rows_count")
      .eq("run_id", runId)
      .eq("bucket", "UNMATCHED")
      .order("gmv_usd", { ascending: false })
      .range(from, Math.min(from + PAGE, cap) - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as typeof out;
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

type LivePair = { input: AttrInputRow; result: AttrRowResult; agg: AggRow };

/**
 * 现算归因。每次都重新加载归因上下文（当下的飞书同步结果），不读任何固化的 attr_* 列。
 * persist=true 时把本次推断出的别名与审查项落库（只在「生成报表 / finalize」这种显式动作里做）。
 */
async function attributeNow(
  db: ReturnType<typeof admin>,
  aggRows: AggRow[],
  opts?: { persist?: boolean },
): Promise<{ pairs: LivePair[]; run: AttrRunResult }> {
  const inputs = aggRows.map(aggToInput);
  const ctx = await loadAttrContext(db);
  const run = attributeRows(inputs, ctx);
  if (opts?.persist) await persistRunArtifacts(db, run);
  // 一行可能按天拆给多人（share）：金额按比例拆开
  const aggByKey = new Map(inputs.map((input, i) => [input.key, aggRows[i]]));
  const pairs: LivePair[] = pairResults(inputs, run.rows).map((p) => ({ ...p, agg: aggByKey.get(p.input.key)! }));
  return { pairs, run };
}

async function getUpload(db: ReturnType<typeof admin>, uploadId: string): Promise<UploadRec> {
  const { data, error } = await db
    .from("ad_uploads")
    .select("id, file_name, country, month, period_start, period_end, status")
    .eq("id", uploadId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("上传批次不存在");
  return data as UploadRec;
}

/** 某月全部已完成归并的批次。 */
async function readyUploads(db: ReturnType<typeof admin>, month: string) {
  const { data, error } = await db
    .from("ad_uploads")
    .select("id, file_name, country, month, period_start, period_end, status, row_count, total_revenue, attributed_at")
    .eq("month", month)
    .eq("status", "READY");
  if (error) throw new Error(error.message);
  return (data ?? []) as Array<UploadRec & { row_count: number; total_revenue: number; attributed_at: string | null }>;
}

/**
 * 自愈：把「已 READY 但归并表里没有数据」的批次补跑一次归并。
 * 解耦改造之前 finalize 过的历史批次没有 ad_upload_agg 行，直接算会得到全 0 的报表；
 * 与其让用户挨个去点「重新归并」，不如在生成快照 / 自查时自动补上。
 */
async function ensureAgg(
  db: ReturnType<typeof admin>,
  uploads: Array<{ id: string; file_name: string }>,
): Promise<{ built: number; details: string[] }> {
  let built = 0;
  const details: string[] = [];
  for (const u of uploads) {
    const { count, error } = await db
      .from("ad_upload_agg")
      .select("id", { count: "exact", head: true })
      .eq("upload_id", u.id);
    if (error) throw new Error(error.message);
    if ((count ?? 0) > 0) continue;
    const t = Date.now();
    const { data, error: rpcErr } = await db.rpc("attribution_build_upload_agg", { _upload_id: u.id });
    if (rpcErr) {
      details.push(`${u.file_name}：补归并失败 ${rpcErr.message}`);
      console.error(`ensureAgg ${u.id} 失败`, rpcErr);
      continue;
    }
    const info = (Array.isArray(data) ? data[0] : data) as { agg_rows: number; raw_rows: number } | null;
    built++;
    details.push(`${u.file_name}：${Number(info?.raw_rows ?? 0)} 原始行 → ${Number(info?.agg_rows ?? 0)} 归并组（${Date.now() - t}ms）`);
    console.log(`ensureAgg ${u.file_name}: ${details[details.length - 1]}`);
  }
  return { built, details };
}

/**
 * 这个月要不要重跑快照。cron 默认带上这个判断，没有新数据就跳过，避免每晚白跑一遍。
 * 判定依据：该月有新完成的广告表批次，或达人登记有更新（两者都会改变归因结果）。
 */
async function monthNeedsRefresh(
  db: ReturnType<typeof admin>,
  month: string,
  run: RunMeta | null,
): Promise<{ needed: boolean; reason: string }> {
  if (!run) return { needed: true, reason: "该月还没有快照" };
  const since = run.started_at;

  const { data: ups, error: upErr } = await db
    .from("ad_uploads")
    .select("id")
    .eq("month", month)
    .eq("status", "READY")
    .gt("attributed_at", since)
    .limit(1);
  if (upErr) throw new Error(upErr.message);
  if (ups?.length) return { needed: true, reason: "该月有新完成的广告表批次" };

  const { data: own, error: ownErr } = await db
    .from("creator_ownership")
    .select("resolved_at")
    .gt("resolved_at", since)
    .limit(1);
  if (ownErr) throw new Error(ownErr.message);
  if (own?.length) return { needed: true, reason: "达人登记有更新" };

  return { needed: false, reason: "广告表和达人登记都没有变化" };
}

function detailFromPairs(pairs: LivePair[], f: { staff?: string; role?: string; bucket?: string }) {
  return pairs
    .filter(({ result }) => {
      if (f.bucket) return result.bucket === f.bucket;
      if (f.staff) {
        return result.bucket === "STAFF" && result.staff === f.staff && (!f.role || result.source === f.role);
      }
      return false;
    })
    .sort((a, b) => b.input.grossRevenue - a.input.grossRevenue)
    .slice(0, DETAIL_CAP)
    .map(({ input, result, agg }) => ({
      vid: input.vid,
      account_name: input.accountName,
      product_id: agg.product_id ?? null,
      creative_type: input.creativeType,
      country: result.country,
      gmv: input.grossRevenue,
      cost: input.cost,
      orders: input.orders,
      currency: input.currency,
      rows_count: agg.rows_count,
      bucket: result.bucket,
      staff: result.staff ?? null,
      source: result.source ?? null,
      match_type: result.matchType ?? null,
      posted_at: input.postedAt,
      posted_at_source: input.postedAtSource,
      handover_applied: result.handoverApplied ?? false,
    }));
}

/** 通用整表分页读取（诊断用的小表：creator_ownership / creator_alias）。 */
/** 分页读全表。必须显式排序：LIMIT/OFFSET 不带 ORDER BY 时行序没有保证，翻页之间会重复也会漏行。 */
async function pageAllRows<T>(
  db: ReturnType<typeof admin>,
  table: string,
  columns: string,
  orderBy = "id",
): Promise<T[]> {
  const out: T[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await db.from(table).select(columns).order(orderBy).range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) break;
    from += PAGE;
  }
  return out;
}

// ---------- 第二层：归因结果快照 ----------

type RunMeta = {
  id: string;
  month: string;
  source: string;
  triggered_by: string | null;
  status: string;
  upload_count: number;
  agg_rows: number;
  raw_rows: number;
  staff_count: number;
  total_gmv: number;
  total_cost: number;
  total_orders: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
};

const RUN_META_COLUMNS =
  "id, month, source, triggered_by, status, upload_count, agg_rows, raw_rows, staff_count, total_gmv, total_cost, total_orders, error, started_at, finished_at";

/**
 * 跑一次某月的「全站点全人员」归因并落成快照。
 * 归因本身仍然是按当下的飞书登记数据现算的，只是把结果固化下来供前台秒开；
 * 想要最新口径就再刷一次快照，不需要碰上传数据。
 */
/**
 * PostgREST 的服务端返回行数上限（Supabase 默认 1000 行）对 RPC 同样生效：
 * 传 `_limit: 5000` 实际也只会回 1000 行。旧代码用「本页行数 < 请求的页大小」判断翻页结束，
 * 第一页拿到 1000 行就被当成「已经读完了」——整月十几万个判定键只判了前 1000 个，
 * 其余的键在 `attribution_apply_run` 的 LEFT JOIN 里被 `coalesce(k.bucket,'UNMATCHED')`
 * 兜成无建联，表现就是「除了排序最靠前的那个站点，其它站点全部归不上」。
 *
 * 所以这里：页大小对齐服务端上限、按**实际返回行数**推进 offset、读到空页才结束，
 * 最后与 `attribution_month_key_count` 对账——数量对不上直接报错，
 * 绝不允许再生成一份静默缺数的快照。
 */
/**
 * 同一个服务端行数上限也压在这些「一次返回汇总」的 RPC 上。它们正常只有几百行，
 * 一旦真的顶到上限，返回的就是一份**少算了钱**的汇总——那种错比直接报错危险得多，
 * 所以这里宁可失败：真撞上了就把对应 RPC 也改成分页读。
 */
function assertNotCapped(label: string, rows: unknown[]): void {
  if (rows.length >= KEY_PAGE) {
    throw new Error(`${label} 返回 ${rows.length} 行，已顶到服务端单次返回上限，结果可能不完整，已中止`);
  }
}

/**
 * 归并分片阈值。10 万行的归并在一次 HTTP 请求里做不完（网关 upstream request timeout），
 * 而整个归并是一个事务，超时即回滚，重试多少次都一样。超过阈值就拆片，由客户端逐片驱动。
 */
const FINALIZE_CHUNK_THRESHOLD = 20000;
// 每片承载的行数调小：单次请求只有 150 秒 idle 预算，片越小越不容易撞上网关超时
const FINALIZE_ROWS_PER_PART = 10000;
const FINALIZE_MAX_PARTS = 48;


const KEY_PAGE = 1000;

type MonthKeyRow = {
  country: string;
  vid: string;
  account_name: string;
  creative_type: string;
  posted_at: string | null;
};

/**
 * 一次拉两万个判定键。
 *
 * `attribution_month_keys_json` 把整页打成**一个 JSON（也就是一行）**返回，
 * 所以不受 PostgREST 单次 1000 行上限的约束。16 万个键原本要来回 168 次 HTTP，
 * 现在 9 次——往返次数才是快照重算超时的大头，不是 SQL 本身慢。
 */
const KEY_PAGE_JSON = 20000;

/** 只拉候选键（可能归到人的那部分）；非候选键已经由 attribution_seed_run_keys 在库内定好桶。 */
async function fetchCandidateKeys(db: ReturnType<typeof admin>, runId: string): Promise<MonthKeyRow[]> {
  const keys: MonthKeyRow[] = [];
  for (let offset = 0; ; ) {
    const { data, error } = await db.rpc("attribution_candidate_keys_json", {
      _run_id: runId,
      _limit: KEY_PAGE_JSON,
      _offset: offset,
    });
    if (error) throw new Error(`读取候选判定键失败：${error.message}`);
    const page = (data ?? []) as MonthKeyRow[];
    if (!page.length) break;
    keys.push(...page);
    offset += page.length;
    if (page.length < KEY_PAGE_JSON) break;
  }
  return keys;
}

async function fetchMonthKeys(db: ReturnType<typeof admin>, month: string): Promise<MonthKeyRow[]> {
  const keys: MonthKeyRow[] = [];
  for (let offset = 0; ; ) {
    const { data, error } = await db.rpc("attribution_month_keys_json", {
      _month: month,
      _limit: KEY_PAGE_JSON,
      _offset: offset,
    });
    if (error) throw new Error(`读取判定键失败：${error.message}`);
    const page = (data ?? []) as MonthKeyRow[];
    if (!page.length) break;
    keys.push(...page);
    offset += page.length;
    if (page.length < KEY_PAGE_JSON) break;
  }
  const { data: cnt, error: cntErr } = await db.rpc("attribution_month_key_count", { _month: month });
  if (cntErr) throw new Error(`判定键计数失败：${cntErr.message}`);
  const expected = Number(cnt ?? 0);
  if (expected !== keys.length) {
    throw new Error(`判定键读取不完整：数据库里有 ${expected} 个，实际只读到 ${keys.length} 个，已中止以免生成缺数的快照`);
  }
  return keys;
}

/** 单片判定的键数上限。一片只判这么多，保证单次调用的 CPU 稳稳在配额内。 */
const JUDGE_CHUNK = 15000;

/**
 * 判定下一片。
 *
 * 分片是按 (站点, 归一化昵称) 切的——别名投票只在同一个 (站点, 昵称) 内部产生和消费，
 * 所以同组不拆开就等价于一次性判定。上下文也按站点收窄，再补上「VID 登记在别站点」的那部分，
 * 否则每片都要解析六万行登记表，CPU 照样不够。
 *
 * 判完就把这一片从候选表删掉，剩余行数即进度；中途失败重跑只会重做没删掉的部分。
 */
async function snapshotJudgeNext(
  db: ReturnType<typeof admin>,
  runId: string,
): Promise<{ done: boolean; remaining: number; judged: number; country?: string }> {
  const t0 = Date.now();
  // 心跳（2026-11-23）：分片判定可能整体超过 10 分钟，收尸 RPC 按 heartbeat_at 判断「多久没动静」而不是开始时间。
  // migration 20261123150000 未执行时该列不存在，更新失败不影响判定。
  await db.from("attribution_runs").update({ heartbeat_at: new Date().toISOString() }).eq("id", runId).then(() => undefined, () => undefined);
  const { data, error } = await db.rpc("attribution_next_chunk_json", { _run_id: runId });
  if (error) throw new Error(`读取待判定分片失败：${error.message}`);
  const chunk = (data ?? {}) as {
    done?: boolean;
    country?: string;
    chunk_no?: number;
    remaining?: number;
    keys?: MonthKeyRow[];
  };
  if (chunk.done) return { done: true, remaining: 0, judged: 0 };

  const country = str(chunk.country);
  const chunkNo = Math.round(num(chunk.chunk_no));
  const keys = (chunk.keys ?? []) as MonthKeyRow[];

  const { data: extra, error: extraErr } = await db.rpc("attribution_vid_regs_for_country", {
    _run_id: runId,
    _country: country,
  });
  if (extraErr) throw new Error(`读取跨站点 VID 登记失败：${extraErr.message}`);

  // 白名单按月生效：分片属于哪个月由快照决定
  const { data: runRow } = await db.from("attribution_runs").select("month").eq("id", runId).maybeSingle();
  const ctx = await loadAttrContext(db, {
    country,
    month: (runRow as { month?: string } | null)?.month ?? undefined,
    extraVidRegs: extra as AttrContextScope["extraVidRegs"],
  });

  const inputs: AttrInputRow[] = keys.map((k, i) => {
    // A7：同上，只认导出表的「发布时间」列，不做 VID 反推
    const postedAt: string | null = k.posted_at ?? null;
    const postedAtSource: AttrInputRow["postedAtSource"] = k.posted_at ? "sheet" : null;
    return {
      key: `k:${i}`,
      creativeType: normalizeCreativeType(k.creative_type),
      vid: k.vid ?? "",
      accountName: k.account_name ?? "",
      country: k.country ?? "",
      postedAt,
      postedAtSource,
      // 判定与金额无关，这里给 0 即可；金额在数据库里 JOIN 回去
      currency: "USD",
      cost: 0,
      grossRevenue: 0,
      orders: 0,
    };
  });

  const engineRun = attributeRows(inputs, ctx);
  await persistRunArtifacts(db, engineRun);
  // 一个键可能按天拆给多人：每段一行（part 0、1…），share_from/share_to 是累计比例，库内按比例拆金额
  // （依赖 migration 20261204200000_attr_run_keys_split；没跑时多段键会撞主键报错）
  const ranges = splitRanges(engineRun.rows);
  const rows = keys.flatMap((k, i) => {
    const parts = ranges.get(`k:${i}`) ?? [{ result: undefined as AttrRowResult | undefined, from: 0, to: 1, part: 0 }];
    return parts.map(({ result: res, from, to, part }) => ({
      country: k.country ?? "",
      vid: k.vid ?? "",
      account_name: k.account_name ?? "",
      creative_type: k.creative_type ?? "",
      bucket: res?.bucket ?? "UNMATCHED",
      staff: res?.staff ?? null,
      role: res?.source ?? null,
      match_type: res?.matchType ?? null,
      handover_applied: res?.handoverApplied ?? false,
      ...(parts.length > 1 ? { part, share_from: from, share_to: to } : {}),
    }));
  });
  // 1206.585：写结果 + 删分片一个事务完成，重复调用安全（原来写完、删之前被打断，重试撞 attribution_run_keys_pkey）。
  // migration 20261206150000 未执行时退回旧的两步写法。
  let left: unknown;
  const { data: committed, error: cErr } = await db.rpc("attribution_commit_chunk", {
    _run_id: runId,
    _country: country,
    _chunk: chunkNo,
    _rows: rows,
  });
  if (!cErr) {
    left = committed;
  } else if (cErr.code === "PGRST202" || /Could not find the function/i.test(cErr.message ?? "")) {
    if (rows.length) {
      const { error: wErr } = await db.rpc("attribution_write_run_keys", { _run_id: runId, _rows: rows });
      if (wErr) throw new Error(`写入判定结果失败：${wErr.message}`);
    }
    const { data: dropped, error: dErr } = await db.rpc("attribution_drop_chunk", {
      _run_id: runId,
      _country: country,
      _chunk: chunkNo,
    });
    if (dErr) throw new Error(`标记分片完成失败：${dErr.message}`);
    left = dropped;
  } else {
    throw new Error(`写入判定结果失败：${cErr.message}`);
  }
  const remaining = Number(left ?? 0);
  console.log(
    `judge ${runId}: ${country} 第 ${chunkNo + 1} 片 ${rows.length} 个键判完，剩 ${remaining}，耗时 ${Date.now() - t0}ms`,
  );
  return { done: remaining === 0, remaining, judged: rows.length, country };
}

/**
 * 建快照第 1 步：建 run 行、补归并、按最新汇率重算美元、库内定桶 + 切分判定分片。
 * 判定本身不在这里做——整月二十几万个键进 JS 会撞 Edge Function 的 CPU 配额，
 * 由调用方反复调 snapshotJudgeNext 逐片判完，再调 snapshotFinish 收尾。
 */
async function snapshotStart(
  db: ReturnType<typeof admin>,
  month: string,
  source: string,
  triggeredBy: string,
): Promise<{ runId: string; remaining: number }> {
  const { data: created, error: insErr } = await db
    .from("attribution_runs")
    .insert({ month, source, triggered_by: triggeredBy, status: "RUNNING" })
    .select(RUN_META_COLUMNS)
    .single();
  if (insErr) throw new Error(insErr.message);
  const runId = (created as RunMeta).id;

  try {
    const t0 = Date.now();
    const uploads = await readyUploads(db, month);
    // 历史批次可能还没归并过（解耦改造之前 finalize 的），先补上，否则会算出一张全 0 的报表
    if (uploads.length) {
      const healed = await ensureAgg(db, uploads);
      if (healed.built) console.log(`buildSnapshot ${month}: 补归并 ${healed.built} 个批次`);
    }

    // 汇率是在归并时折算并存下来的；如果之后改过汇率，这里就地重算该月的美元金额（只更新汇率变了的行）
    {
      const { data: fixed, error } = await db.rpc("attribution_rebuild_agg_usd", { _month: month });
      if (error) throw new Error(`按最新汇率重算美元金额失败：${error.message}`);
      if (Number(fixed ?? 0) > 0) console.log(`buildSnapshot ${month}: 汇率变更，重算了 ${fixed} 行的美元金额`);
    }

    const { start, end } = monthRange(month);
    const [targets, exchangeRates, staffMeta] = await Promise.all([
      loadTargets(db, month),
      loadExchangeRates(db),
      loadStaffMeta(db),
    ]);

    // ---- 1) 库内定桶 + 切分判定分片 ----
    // 判定不在这里做：整月二十几万个判定键进 JS 会撞 Edge Function 的 CPU 配额
    //（日志表现为 `CPU Time exceeded`），所以只 seed 出分片计划，判定交给 snapshotJudgeNext 逐片跑。
    if (uploads.length) {
      const { data, error } = await db.rpc("attribution_seed_run_keys", {
        _run_id: runId,
        _month: month,
        _chunk_size: JUDGE_CHUNK,
      });
      if (error) throw new Error(`预判定键落库失败：${error.message}`);
      const info = (data ?? {}) as { seeded?: number; candidates?: number; plan?: unknown[] };
      console.log(
        `buildSnapshot ${month}: 库内直接定桶 ${Number(info.seeded ?? 0)} 个键，` +
          `候选 ${Number(info.candidates ?? 0)} 个，分 ${(info.plan ?? []).length} 片判定，` +
          `耗时 ${Date.now() - t0}ms`,
      );
    }

    const { count: remaining } = await db
      .from("attribution_run_candidates")
      .select("seq", { count: "exact", head: true })
      .eq("run_id", runId);
    return { runId, remaining: Number(remaining ?? 0) };
  } catch (e) {
    await db
      .from("attribution_runs")
      .update({ status: "FAILED", error: (e as Error).message, finished_at: new Date().toISOString() })
      .eq("id", runId);
    throw e;
  }
}

/**
 * 落明细 + 取紧凑汇总。1205.553 起按站点分段调 `attribution_apply_run_country`，
 * 一次写整月（09 月约 19 万行）要 110～170 秒，会被网关以 upstream request timeout 掐断；
 * 分段后单次最大的 PH 约占四成。新函数不存在（SQL 未执行）时退回旧的整月 `attribution_apply_run`。
 */
async function applyRunRows(db: ReturnType<typeof admin>, runId: string, month: string): Promise<CompactRow[]> {
  const missingFn = (e: { code?: string; message?: string } | null) =>
    !!e && (e.code === "PGRST202" || /Could not find the function/i.test(e.message ?? ""));
  const { data: countries, error: cErr } = await db.rpc("attribution_apply_run_countries", { _month: month });
  if (missingFn(cErr)) {
    const { data, error } = await db.rpc("attribution_apply_run", { _run_id: runId, _month: month });
    if (error) throw new Error(`聚合失败：${error.message}`);
    return (data ?? []) as CompactRow[];
  }
  if (cErr) throw new Error(`聚合失败（取站点）：${cErr.message}`);
  for (const c of (countries ?? []) as string[]) {
    const t = Date.now();
    let { data: n, error } = await db.rpc("attribution_apply_run_country", { _run_id: runId, _month: month, _country: c });
    if (error && /timeout|50[234]/i.test(error.message)) {
      // 该站点先删后写，重跑无副作用；网关偶发超时重试一次
      console.warn(`聚合 ${month} ${c} 重试一次：${error.message}`);
      ({ data: n, error } = await db.rpc("attribution_apply_run_country", { _run_id: runId, _month: month, _country: c }));
    }
    if (error) throw new Error(`聚合失败（${c}）：${error.message}`);
    console.log(`buildSnapshot ${month}: 聚合 ${c} ${Number(n ?? 0)} 行 ${Date.now() - t}ms`);
  }
  const { data, error } = await db.rpc("attribution_run_compact", { _run_id: runId });
  if (error) throw new Error(`聚合失败（汇总）：${error.message}`);
  return (data ?? []) as CompactRow[];
}

/** 建快照最后一步：所有分片判完之后，在库内聚合成明细与汇总，写进快照行。 */
async function snapshotFinish(
  db: ReturnType<typeof admin>,
  runId: string,
  month: string,
  keep: number,
): Promise<{ run: RunMeta; summary: unknown }> {
  const t0 = Date.now();
  const tWrite = t0;
  try {
    const uploads = await readyUploads(db, month);
    const { start, end } = monthRange(month);
    const [targets, exchangeRates, staffMeta] = await Promise.all([
      loadTargets(db, month),
      loadExchangeRates(db),
      loadStaffMeta(db),
    ]);

    // ---- 4) 数据库内聚合：落明细 + 返回紧凑汇总 ----
    const compact = await applyRunRows(db, runId, month);
    assertNotCapped("attribution_apply_run 紧凑汇总", compact);
    console.log(`buildSnapshot ${month}: 聚合耗时 ${Date.now() - tWrite}ms，紧凑汇总 ${compact.length} 行`);

    const { data: topData, error: topErr } = await db.rpc("attribution_run_unmatched_top", {
      _run_id: runId,
      _limit: 200,
    });
    if (topErr) throw new Error(topErr.message);
    const unmatchedTop = ((topData ?? []) as Array<{ country?: string; account_name: string; gmv: number; rows_count: number }>).map((r) => ({
      country: str(r.country),
      account_name: r.account_name,
      gmv: num(r.gmv),
      rows: num(r.rows_count),
    }));

    // 去重计数：口径固定为「只按 (同事, 国家)」，由数据库一次算出三个粒度，前端不做任何相加估算
    const { data: distinctData, error: distinctErr } = await db.rpc("attribution_run_distinct", { _run_id: runId });
    if (distinctErr) throw new Error(`去重计数失败：${distinctErr.message}`);
    const distinct = (distinctData ?? []) as DistinctRow[];
    assertNotCapped("attribution_run_distinct 去重计数", distinct);

    // 内容类型占比（商品卡 / 直播 / 视频 / 其他 × 站点），所有行都入库，这里只是分类汇总
    const { data: byTypeData, error: byTypeErr } = await db.rpc("attribution_run_by_type", { _run_id: runId });
    if (byTypeErr) throw new Error(`内容类型汇总失败：${byTypeErr.message}`);
    assertNotCapped("attribution_run_by_type 内容类型汇总", (byTypeData ?? []) as unknown[]);
    const byType = ((byTypeData ?? []) as Array<Record<string, unknown>>).map((r) => ({
      country: str(r.country),
      creative_type: str(r.creative_type),
      bucket: str(r.bucket),
      gmv: num(r.gmv_usd),
      cost: num(r.cost_usd),
      orders: Math.round(num(r.orders)),
      rows: Math.round(num(r.rows_count)),
      vids: Math.round(num(r.vids)),
      creators: Math.round(num(r.creators)),
    }));

    const { data: keyCount } = await db.rpc("attribution_month_key_count", { _month: month });

    const summary = buildReportFromCompact(compact, {
      period: { start, end },
      month,
      targets,
      staffMeta,
      exchangeRates,
      unmatchedTop,
      distinct,
    });
    // 内容类型占比挂在报表里一起存进快照，前端不用再单独查
    (summary as unknown as { by_type: typeof byType }).by_type = byType;

    const rawRows = uploads.reduce((acc, u) => acc + (u.row_count ?? 0), 0);
    const { data: done, error: updErr } = await db
      .from("attribution_runs")
      .update({
        status: "READY",
        // 若判定期间被误判超时标过 FAILED，这里完成后一并清掉那条错误
        error: null,
        upload_count: uploads.length,
        agg_rows: Number(keyCount ?? 0),
        raw_rows: rawRows,
        staff_count: summary.staff.length,
        total_gmv: summary.totals.gmv,
        total_cost: summary.totals.cost,
        total_orders: summary.totals.orders,
        summary,
        finished_at: new Date().toISOString(),
      })
      .eq("id", runId)
      .select(RUN_META_COLUMNS)
      .single();
    if (updErr) throw new Error(updErr.message);

    await db.rpc("attribution_runs_prune", { _month: month, _keep: keep });
    // 快照完成即预算「未归因达人」本月结果（1203.470）：白天打开归因结果页直接读缓存，不再现算。
    // 失败不影响快照（已 READY），页面打开时会再算。
    try {
      const { error: fillErr } = await db.rpc("attr_unmatched_fill", { _run_id: runId });
      if (fillErr) throw new Error(fillErr.message);
    } catch (e) {
      console.warn(`buildSnapshot ${month}: 预算未归因达人失败`, (e as Error).message);
    }
    console.log(`buildSnapshot ${month}: 总耗时 ${Date.now() - t0}ms`);
    return { run: done as RunMeta, summary };
  } catch (e) {
    await db
      .from("attribution_runs")
      .update({ status: "FAILED", error: (e as Error).message, finished_at: new Date().toISOString() })
      .eq("id", runId);
    throw e;
  }
}

/** 某月最新一次成功的快照。 */
/** 页面结果缓存（attr_view_cache，migration 20261202120000）；表未建时读写都静默跳过 */
async function viewCacheGet(db: ReturnType<typeof admin>, key: string, sig: string): Promise<unknown | null> {
  const { data, error } = await db.from("attr_view_cache").select("sig, payload").eq("key", key).maybeSingle();
  if (error || !data || (data as { sig: string }).sig !== sig) return null;
  return (data as { payload: unknown }).payload;
}
async function viewCacheSet(db: ReturnType<typeof admin>, key: string, sig: string, payload: unknown) {
  const { error } = await db.from("attr_view_cache").upsert({ key, sig, payload, built_at: new Date().toISOString() }, { onConflict: "key" });
  if (error && !/does not exist|schema cache|PGRST205/i.test(error.message)) console.warn("[attr_view_cache]", error.message);
}

async function latestRun(db: ReturnType<typeof admin>, month: string): Promise<RunMeta | null> {
  const { data, error } = await db
    .from("attribution_runs")
    .select(RUN_META_COLUMNS)
    .eq("month", month)
    .eq("status", "READY")
    .order("finished_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as RunMeta[];
  return rows[0] ?? null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    // cron 免口令：pg_cron 经服务端路由带上 x-cron-key（vault secret），只允许用于 refresh
    // 及快照完成后预算右侧达人列表的缓存（1222.725）
    const cronKey = req.headers.get("x-cron-key") ?? "";
    let cronAuthed = false;
    if (cronKey) {
      const { data: ok } = await admin().rpc("verify_gmv_cron_key", { _key: cronKey });
      if (ok === true) cronAuthed = true;
    }
    const body = (await req.json()) as Record<string, unknown>;
    const action = str(body.action);
    if (cronAuthed && !["refresh", "unmatched_trend", "novid_creators"].includes(action)) throw new Error("cron 只允许调用 refresh / unmatched_trend / novid_creators");
    // 1221.712 / 1221.713（负责人 12-21）：「归因结果」页的读取，有「GMV 归因」或「归因管理」任一权限即可；
    // 重新计算（refresh）只给管理员（定时任务另走 cron key）；上传 / 删除 / 明细 / 汇率等其余 action 仍只给「归因管理」。
    const RESULT_ACTIONS = new Set(["report", "reports", "unmatched_trend", "novid_creators", "targets"]);
    const account = cronAuthed
      ? { name: "cron" }
      : action === "refresh"
        ? await requireAdmin(req)
        : await verifyPasscode(req, RESULT_ACTIONS.has(action) ? ["gmv-attribution", "gmv-attribution-admin"] : "gmv-attribution-admin");
    // 一般用户（非管理员、非站长）：同事明细只留自己（站点合计、未归因达人照常）
    const ownOnly = !cronAuthed && "isAdmin" in account && !seesAll(account) ? account.name : null;
    const json = (data: unknown) => baseJson(ownOnly && RESULT_ACTIONS.has(action) ? scopeToStaff(data, ownOnly) : data);
    const db = admin();

    if (action === "create") {
      const fileName = str(body.file_name);
      const country = str(body.country);
      const month = str(body.month);
      if (!fileName) throw new Error("file_name 必填");
      if (!country) throw new Error("country 必填（从文件名「站点 MAX yyyymm.xlsx」解析或手动指定）");
      if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("month 格式应为 YYYY-MM");
      // 站点写法全系统统一用英文简写；含汉字的站点永远匹配不上飞书登记表，直接在入口拦掉
      if (!body.force && hasCjk(country)) {
        throw new Error(
          `站点「${country}」含汉字。站点写法统一用英文简写（PH / TH / VN / MY / SG / MX-AR / US / JP…），` +
            `请把文件名改成「PH MAX ${month.replace("-", "")}.xlsx」这种形式后重新上传。`,
        );
      }
      if (!body.force) {
        const { data: ac } = await db.from("advertiser_countries").select("country");
        const known = new Set(((ac ?? []) as { country: string }[]).map((r) => r.country.trim()));
        if (known.size && !known.has(country)) {
          throw new Error(`站点「${country}」不在 advertiser_countries 中（已知：${Array.from(known).join("、")}）。确认无误可 force=true 强制创建`);
        }
      }
      // 只挡「同名文件重复上传」，不挡同站点同月的多份分文件（如 JP MAX 202508.1/.2.xlsx 属正常分卷，需按月合并求和）
      if (!body.replace_existing) {
        const { data: dup, error: dupErr } = await db
          .from("ad_uploads")
          .select("file_name, status")
          .eq("country", country)
          .eq("month", month)
          .eq("file_name", fileName)
          .in("status", ["UPLOADING", "READY"]);
        if (dupErr) throw new Error(dupErr.message);
        if (dup && dup.length) {
          const desc = dup.map((d: { file_name: string; status: string }) => `${d.file_name}（${d.status}）`).join("、");
          throw errWithPayload(
            `该文件名已上传过（${desc}），请先在列表里删除旧记录，或勾选替换后重试`,
            { duplicate: true },
          );
        }
      } else {
        const { error: delErr } = await db
          .from("ad_uploads")
          .delete()
          .eq("country", country)
          .eq("month", month)
          .eq("file_name", fileName);
        if (delErr) throw new Error(delErr.message);
      }

      const { start, end } = monthRange(month);
      const { data, error } = await db
        .from("ad_uploads")
        .insert({
          file_name: fileName,
          country,
          month,
          uploaded_by: account.name,
          period_start: start,
          period_end: end,
          note: str(body.note) || null,
          status: "UPLOADING",
        })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      return json({ upload_id: (data as { id: string }).id });
    }

    if (action === "append") {
      const uploadId = str(body.upload_id);
      if (!uploadId) throw new Error("upload_id 必填");
      const rows = (body.rows ?? []) as Record<string, unknown>[];
      if (!Array.isArray(rows) || !rows.length) throw new Error("rows 不能为空");
      if (rows.length > 2000) throw new Error("单批最多 2000 行");
      const payload = rows.map((r) => ({
        upload_id: uploadId,
        row_no: Math.round(num(r.row_no)),
        campaign_name: str(r.campaign_name) || null,
        campaign_id: str(r.campaign_id),
        product_id: str(r.product_id),
        creative_type: str(r.creative_type),
        video_title: str(r.video_title).slice(0, 2000) || null,
        vid: str(r.vid),
        tt_account_name: str(r.tt_account_name),
        posted_at: str(r.posted_at) || null,
        status: str(r.status) || null,
        authorization_type: str(r.authorization_type) || null,
        cost: num(r.cost),
        orders: Math.round(num(r.orders)),
        gross_revenue: num(r.gross_revenue),
        roi: str(r.roi) === "" ? null : num(r.roi),
        impressions: str(r.impressions) === "" ? null : Math.round(num(r.impressions)),
        clicks: str(r.clicks) === "" ? null : Math.round(num(r.clicks)),
        currency: str(r.currency) || null,
      }));
      const { error } = await db.from("ad_upload_rows").upsert(payload, { onConflict: "upload_id,row_no" });
      if (error) throw new Error(error.message);
      return json({ inserted: payload.length });
    }

    // 归并 + 置 READY。整个过程留在数据库内，避免把 10 万行级归并结果读回 Worker。
    if (action === "finalize") {
      const uploadId = str(body.upload_id);
      const upload = await getUpload(db, uploadId);
      const t0 = Date.now();

      type FinalizeInfo = {
        agg_rows: number;
        raw_rows: number;
        missing_currencies: string[] | null;
      };
      const first = <T>(v: unknown) => (Array.isArray(v) ? v[0] : v) as T | null;
      const rejectMissingRates = (missing: string[] | null | undefined) => {
        if (!missing?.length) return;
        throw errWithPayload(
          `缺少汇率配置：${missing.join("、")}，请先在设置页维护汇率后重试`,
          { missing_currencies: missing },
        );
      };

      // 归并完成后不再在线保存原始行（容量治理，2026-10-13）；归并层与快照层保留，原始 Excel 由上传人本地留存。
      // 清理失败不影响本次归并结果，只记日志、原始行留着下次再清。
      const purgeRaw = async (): Promise<number> => {
        const { data, error } = await db.rpc("attribution_purge_upload_rows", { _upload_id: uploadId });
        if (error) {
          console.error(`finalize ${uploadId}: 清理原始行失败`, error);
          return 0;
        }
        return Number(data ?? 0);
      };

      // ---- 分片模式：大批次单次请求做不完，由客户端按片驱动 ----
      // stage=part 归并一片；stage=mark 收尾。每一片都是独立事务，超时也只丢那一片。
      const stage = str(body.stage);
      if (stage === "part") {
        const parts = Math.max(1, Math.round(num(body.parts)));
        const part = Math.max(0, Math.round(num(body.part)));
        const { data, error } = await db.rpc("attribution_build_upload_agg_part", {
          _upload_id: uploadId,
          _parts: parts,
          _part: part,
        });
        if (error) throw new Error(`归并第 ${part + 1}/${parts} 片失败：${error.message}`);
        const info = first<FinalizeInfo>(data);
        console.log(`finalize ${uploadId}: 第 ${part + 1}/${parts} 片 → ${info?.agg_rows ?? 0} 组，耗时 ${Date.now() - t0}ms`);
        return json({ stage: "part", part, parts, agg_rows: Number(info?.agg_rows ?? 0) });
      }
      if (stage === "mark") {
        const { data, error } = await db.rpc("attribution_finalize_mark", { _upload_id: uploadId });
        if (error) throw new Error(`归并收尾失败：${error.message}`);
        const info = first<FinalizeInfo>(data);
        rejectMissingRates(info?.missing_currencies);
        const rawRows = Number(info?.raw_rows ?? 0);
        if (!rawRows) throw new Error("该批次没有数据行");
        const purged = await purgeRaw();
        console.log(`finalize ${uploadId}: 收尾完成，${rawRows} 原始行 → ${info?.agg_rows ?? 0} 归并行，已清理原始行 ${purged}`);
        return json({ row_count: rawRows, agg_rows: Number(info?.agg_rows ?? 0), raw_purged: purged });
      }

      // ---- 起始调用：行数超过阈值就改走分片，并告诉客户端要分几片 ----
      const { count: rawCount, error: cntErr } = await db
        .from("ad_upload_rows")
        .select("id", { count: "exact", head: true })
        .eq("upload_id", uploadId);
      if (cntErr) throw new Error(`读取行数失败：${cntErr.message}`);
      const rawRows0 = Number(rawCount ?? 0);
      if (!rawRows0) {
        throw new Error(upload.status === "READY"
          ? "该批次已归并完成，原始行已按容量策略清理（归并结果和报表不受影响）；如需按新口径重新归并，请删除该批次后重新上传原文件"
          : "该批次没有数据行");
      }

      if (rawRows0 > FINALIZE_CHUNK_THRESHOLD) {
        const parts = Math.min(FINALIZE_MAX_PARTS, Math.ceil(rawRows0 / FINALIZE_ROWS_PER_PART));
        const { error } = await db.rpc("attribution_clear_upload_agg", { _upload_id: uploadId });
        if (error) throw new Error(`清理上一轮归并结果失败：${error.message}`);
        console.log(`finalize ${uploadId}: ${rawRows0} 行，改走分片归并，共 ${parts} 片`);
        return json({ staged: true, parts, raw_rows: rawRows0 });
      }

      const { data: finalizeInfo, error: finalizeErr } = await db.rpc("attribution_finalize_upload", { _upload_id: uploadId });
      if (finalizeErr) throw new Error(`归并失败：${finalizeErr.message}`);
      const info = first<FinalizeInfo>(finalizeInfo);
      const rawRows = Number(info?.raw_rows ?? 0);
      if (!rawRows) throw new Error("该批次没有数据行");
      console.log(`finalize ${uploadId}: ${rawRows} 原始行 → ${info?.agg_rows ?? 0} 归并行，耗时 ${Date.now() - t0}ms`);
      rejectMissingRates(info?.missing_currencies);
      const purged = await purgeRaw();

      return json({ row_count: rawRows, agg_rows: Number(info?.agg_rows ?? 0), raw_purged: purged });
    }

    if (action === "list") {
      // 上限放大到 2000：站点数×月份数量级很小，但前端「上传状态矩阵」需要看到全部历史，不能只取最近 100 条
      let q = db
        .from("ad_uploads")
        .select("id, file_name, country, month, uploaded_by, period_start, period_end, row_count, total_cost, total_revenue, status, attributed_at, note, created_at")
        .order("created_at", { ascending: false })
        .limit(2000);
      const month = str(body.month);
      if (month) q = q.eq("month", month);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return json({ uploads: data ?? [] });
    }

    if (action === "get") {
      const detailFor = (body.detail_for ?? null) as { staff?: string; role?: string; bucket?: string } | null;

      // merged 视图等价于「读该月最新快照」：整月几十万归并行不可能在一个请求里现算，
      // 这里直接复用快照，口径与 report 完全一致。
      if (body.merged) {
        const month = str(body.month);
        if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("merged 视图需要 month（YYYY-MM）");
        const uploads = await readyUploads(db, month);
        const run = await latestRun(db, month);
        if (!run) {
          const { start, end } = monthRange(month);
          const [targets, exchangeRates, staffMeta] = await Promise.all([
            loadTargets(db, month),
            loadExchangeRates(db),
            loadStaffMeta(db),
          ]);
          return json({
            summary: aggregateResults([], { period: { start, end }, month, targets, exchangeRates, staffMeta }),
            uploads,
            last_synced_at: null,
            detail_rows: detailFor ? [] : undefined,
          });
        }
        const { data: runRow, error: runErr } = await db
          .from("attribution_runs")
          .select("summary")
          .eq("id", run.id)
          .single();
        if (runErr) throw new Error(runErr.message);
        return json({
          summary: restampSummary((runRow as { summary: unknown }).summary, month, await loadStaffMeta(db)),
          uploads,
          last_synced_at: run.finished_at,
          run,
          detail_rows: detailFor ? [] : undefined,
        });
      }

      const uploadId = str(body.upload_id);
      const upload = await getUpload(db, uploadId);
      const aggRows = await fetchAgg(db, [uploadId]);
      const { pairs } = await attributeNow(db, aggRows);
      const [targets, exchangeRates, staffMeta] = await Promise.all([
        loadTargets(db, upload.month),
        loadExchangeRates(db),
        loadStaffMeta(db),
      ]);
      const summary = aggregateResults(pairs, {
        period: { start: upload.period_start ?? "", end: upload.period_end ?? "" },
        month: upload.month,
        targets,
        exchangeRates,
        staffMeta,
      });
      return json({
        summary,
        upload,
        detail_rows: detailFor ? detailFromPairs(pairs, detailFor) : undefined,
      });
    }

    // ---------- 第二层：快照 ----------

    // 生成新快照。cron 每晚跑一次全部近月；页面上「立即重算」跑当前月。
    if (action === "refresh") {
      const keep = Math.max(1, Math.min(50, Math.round(num(body.keep)) || 10));
      const source = str(body.source) || (cronAuthed ? "CRON" : "MANUAL");
      let months: string[] = Array.isArray(body.months)
        ? (body.months as unknown[]).map(str).filter((m) => /^\d{4}-\d{2}$/.test(m))
        : [];
      const single = str(body.month);
      if (single) {
        if (!/^\d{4}-\d{2}$/.test(single)) throw new Error("month 格式应为 YYYY-MM");
        months = [single];
      }
      if (!months.length) {
        // 不指定月份 = 刷新「有已完成批次的最近 N 个月」，cron 走这条路
        const lookback = Math.max(1, Math.min(24, Math.round(num(body.lookback_months)) || 3));
        const { data, error } = await db
          .from("ad_uploads")
          .select("month")
          .eq("status", "READY")
          .order("month", { ascending: false })
          .limit(2000);
        if (error) throw new Error(error.message);
        const seen: string[] = [];
        for (const r of (data ?? []) as { month: string }[]) {
          if (r.month && !seen.includes(r.month)) seen.push(r.month);
        }
        months = seen.slice(0, lookback);
      }

      // 上一轮后台任务被墙钟掐断时，快照行会永远停在 RUNNING，前端只能干等到超时。
      // 每次重算前先把这种死行标成 FAILED，让历史和轮询都能看到真实结论。
      await db.rpc("attribution_runs_fail_stale", { _minutes: 10 });

      // cron 默认只在「有新数据」时才跑；页面上手动点「重新计算」永远强制重算
      const skipIfUnchanged = body.skip_if_unchanged === undefined ? cronAuthed : !!body.skip_if_unchanged;

      // 快照重算由调用方分步驱动，一次请求只做一件事：
      //   stage 省略 → 建 run + 库内定桶 + 切分判定分片，返回 run_id 与待判片数
      //   stage=judge → 判掉下一片（一片 15000 个键），返回剩余
      //   stage=finish → 全部判完后在库内聚合、写快照
      // 这样每次请求的 CPU 都稳稳在 Edge Function 的配额内；整月一次性跑必然 `CPU Time exceeded`。
      const stage = str(body.stage);
      if (stage === "judge") {
        const runId = str(body.run_id);
        if (!runId) throw new Error("judge 需要 run_id");
        const r = await snapshotJudgeNext(db, runId);
        return json({ run_id: runId, ...r });
      }
      if (stage === "finish") {
        const runId = str(body.run_id);
        const m = months[0];
        if (!runId || !m) throw new Error("finish 需要 run_id 与 month");
        const { run, summary } = await snapshotFinish(db, runId, m, keep);
        return json({ months, results: [{ month: m, ok: true, run }], run, summary });
      }

      const plans: Array<{ month: string; run_id?: string; remaining?: number; skipped?: boolean; reason?: string; run?: RunMeta; error?: string }> = [];
      for (const m of months) {
        try {
          if (skipIfUnchanged) {
            const prev = await latestRun(db, m);
            const { needed, reason } = await monthNeedsRefresh(db, m, prev);
            if (!needed) {
              plans.push({ month: m, skipped: true, reason, run: prev ?? undefined });
              console.log(`refresh ${m}: 跳过（${reason}）`);
              continue;
            }
          }
          const { runId, remaining } = await snapshotStart(db, m, source, account.name);
          plans.push({ month: m, run_id: runId, remaining });
        } catch (e) {
          plans.push({ month: m, error: (e as Error).message });
          console.error(`refresh ${m} 启动失败`, e);
        }
      }
      return json({ months, staged: true, plans, results: plans.map((p) => ({ month: p.month, ok: !p.error, skipped: p.skipped, reason: p.reason, run: p.run, error: p.error })) });
    }

    // 前台默认入口：读该月最新快照，不重算。run=null 表示还没跑过，前端提示「立即重算」。
    if (action === "report") {
      const month = str(body.month);
      if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("month 格式应为 YYYY-MM");
      const run = await latestRun(db, month);
      if (!run) return json({ run: null, summary: null });
      const { data, error } = await db.from("attribution_runs").select("summary").eq("id", run.id).single();
      if (error) throw new Error(error.message);
      return json({ run, summary: restampSummary((data as { summary: unknown }).summary, month, await loadStaffMeta(db)) });
    }

    // 多月快照一次取（1202.453：归因结果页原来 12 个月各发一个请求，并发过多时浏览器报 Failed to send a request）
    if (action === "reports") {
      const months = (Array.isArray(body.months) ? body.months : []).map(String).filter((m) => /^\d{4}-\d{2}$/.test(m)).slice(0, 24);
      const out: Record<string, { run: unknown; summary: unknown }> = {};
      const staffMeta = await loadStaffMeta(db);
      await Promise.all(months.map(async (m) => {
        const run = await latestRun(db, m);
        if (!run) { out[m] = { run: null, summary: null }; return; }
        const { data } = await db.from("attribution_runs").select("summary").eq("id", run.id).single();
        out[m] = { run, summary: restampSummary((data as { summary: unknown } | null)?.summary ?? null, m, staffMeta) };
      }));
      return json({ reports: out });
    }

    // 快照明细下钻：直接查快照明细表，不重算
    if (action === "report_detail") {
      const f = (body.detail_for ?? {}) as { staff?: string; role?: string; bucket?: string };
      let runId = str(body.run_id);
      if (!runId) {
        const month = str(body.month);
        if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("run_id 或 month 必填");
        const run = await latestRun(db, month);
        if (!run) return json({ detail_rows: [] });
        runId = run.id;
      }
      let q = db
        .from("attribution_run_rows")
        .select("vid, account_name, product_id, creative_type, country, currency, rows_count, cost, gross_revenue, orders, gmv_usd, cost_usd, bucket, staff, role, match_type, handover_applied, posted_at, posted_at_source")
        .eq("run_id", runId)
        .order("gmv_usd", { ascending: false })
        .limit(DETAIL_CAP);
      if (f.bucket) {
        q = q.eq("bucket", f.bucket);
      } else if (f.staff) {
        q = q.eq("bucket", "STAFF").eq("staff", f.staff);
        if (f.role) q = q.eq("role", f.role);
      } else {
        return json({ detail_rows: [] });
      }
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      // 明细里的金额统一按快照生成时的汇率折美元，和进度板口径一致
      const rows = ((data ?? []) as Record<string, unknown>[]).map((r) => ({
        vid: r.vid,
        account_name: r.account_name,
        product_id: r.product_id,
        creative_type: r.creative_type,
        country: r.country,
        currency: r.currency,
        rows_count: r.rows_count,
        gmv: num(r.gmv_usd),
        cost: num(r.cost_usd),
        orders: Math.round(num(r.orders)),
        bucket: r.bucket,
        staff: r.staff,
        source: r.role,
        match_type: r.match_type,
        handover_applied: r.handover_applied,
        posted_at: r.posted_at,
        posted_at_source: r.posted_at_source,
      }));
      return json({ detail_rows: rows, run_id: runId });
    }

    // 快照历史
    if (action === "runs") {
      const month = str(body.month);
      const limit = Math.max(1, Math.min(50, Math.round(num(body.limit)) || 20));
      // 轮询也顺手收尸：后台任务被掐断留下的 RUNNING 行标成 FAILED，
      // 前端就能在几分钟内看到「后台重算进程已中断」，而不是干等满 20 分钟才报超时。
      await db.rpc("attribution_runs_fail_stale", { _minutes: 10 });
      let q = db.from("attribution_runs").select(RUN_META_COLUMNS).order("started_at", { ascending: false }).limit(limit);
      if (month) q = q.eq("month", month);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return json({ runs: data ?? [] });
    }

    // ---------- 数据准备进度（前台「数据准备」面板） ----------

    // 达人登记矩阵：一人一行 × 站点列，格子 = 归因 VID 数 / 达人数（都去重）
    if (action === "registry_matrix") {
      const { data, error } = await db.rpc("attribution_registry_matrix");
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as Array<{
        staff_name: string;
        role: string;
        country: string;
        vids: number;
        creators: number;
      }>;
      return json({
        rows,
        staff: await loadStaffStatus(db),
      });
    }

    // GMV 目标（按月）
    if (action === "targets") {
      const month = str(body.month);
      let q = db
        .from("gmv_targets")
        .select("month, staff_name, role, target_usd, note, sites, material_target")
        .order("staff_name", { ascending: true })
        .limit(1000);
      if (month) q = q.in("month", [month, "*"]);
      // duties = 站点负责时段（飞书「绩效配置表」H:M，每晚重建）：归因结果页「未归因达人」按同事筛选用（1225.796）
      const [{ data, error }, duty] = await Promise.all([q, db.from("staff_site_permissions").select("staff_name, country, start_date, end_date")]);
      if (error) throw new Error(error.message);
      if (duty.error) throw new Error(duty.error.message);
      return json({ targets: data ?? [], duties: duty.data ?? [] });
    }

    // 站点交接
    if (action === "handovers") {
      const { data, error } = await db
        .from("site_handovers")
        .select("country, from_bd, to_bd, handover_date, note")
        .order("country", { ascending: true })
        .order("handover_date", { ascending: true })
        .limit(1000);
      if (error) throw new Error(error.message);
      return json({ handovers: data ?? [] });
    }

    // 归因查询：一个 VID 或达人名字 → 每月归给了谁 + 登记依据 + 当前归属。
    // 走 RPC 返回单个 JSON：RETURNS TABLE 会被 PostgREST 的 1000 行上限静默截断（项目里踩过两次）。
    if (action === "lookup") {
      const q = str(body.q);
      if (!q) throw new Error("请输入 VID 或达人昵称");
      const { data, error } = await db.rpc("attribution_lookup", {
        _q: q,
        _limit: Number(body.limit) || 10,
        _offset: Number(body.offset) || 0,
      });
      if (error) throw new Error(error.message);
      return json(data ?? { query: q, total: 0, rows: [], registry: [], ownership: [] });
    }

    if (action === "list_exchange_rates") {
      const { data, error } = await db
        .from("gmv_exchange_rates")
        .select("currency, usd_rate, enabled, updated_at, updated_by")
        .order("currency", { ascending: true });
      if (error) throw new Error(error.message);
      return json({ rates: data ?? [] });
    }

    if (action === "save_exchange_rate") {
      // 汇率影响所有财务金额：只许管理员改（1202.448 安全扫描修；原来有归因管理页权限即可改）
      if (!("isAdmin" in account && account.isAdmin)) {
        throw Object.assign(new Error("仅管理员可修改汇率"), { status: 403 });
      }
      const currency = str(body.currency).toUpperCase();
      const usdRate = Number(body.usd_rate);
      if (!currency) throw new Error("currency 必填");
      if (!isFinite(usdRate) || usdRate <= 0) throw new Error("usd_rate 必须为正数（1 美元 = 多少本币）");
      const enabled = body.enabled === undefined ? true : !!body.enabled;
      const { data, error } = await db
        .from("gmv_exchange_rates")
        .upsert(
          { currency, usd_rate: usdRate, enabled, updated_by: account.name, updated_at: new Date().toISOString() },
          { onConflict: "currency" },
        )
        .select("currency, usd_rate, enabled, updated_at, updated_by")
        .single();
      if (error) throw new Error(error.message);
      return json({ rate: data });
    }

    // 唯一 VID 汇总：归并表本身就是按 (VID, 昵称, 商品ID) 分组的，这里只需跨批次再合一次
    if (action === "export_vid_summary") {
      const month = str(body.month);
      if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("month 格式应为 YYYY-MM");
      const uploads = await readyUploads(db, month);
      if (!uploads.length) throw new Error(`没有 ${month} 已完成上传的批次`);

      // 聚合全部在数据库里做。以前是把整月归并行（25 万组）分页拉进来再用 JS 聚合——
      // 250 多次往返加上 25 万行 JS 聚合，会被超时/CPU 掐断，前端只看到
      // 「Failed to send a request to the Edge Function」。
      const run = await latestRun(db, month);
      // 不再在导出流程里算总行数。它只是进度条的分母，却要整月扫一遍 GROUP BY，
      // 放在第一页请求里等于平白多一次全月聚合，反而更容易把第一次请求拖超时。
      // 导出的完整性不靠它：翻页只在「本页行数 < 页大小」时结束，中途任何一页出错都会抛，
      // 所以循环正常走完就说明取全了。（attribution_vid_summary_count 保留，需要时单独查。）

      // 一次只回一页，由客户端翻页拼装。
      // 翻页用游标（上一页最后一行的 站点/VID/商品ID），不用 OFFSET：
      // OFFSET 每翻一页都要把整月重新 GROUP BY 一遍再丢掉前面的行，越翻越慢，
      // 后面几页必然顶到网关的 upstream request timeout。游标分页每页都能走索引直接取。
      const limit = Math.max(1, Math.min(20000, Math.round(num(body.limit)) || 5000));
      const afterCountry = str(body.after_country) || null;
      const { data, error } = await db.rpc("attribution_vid_summary_page", {
        _month: month,
        _run_id: run?.id ?? null,
        _limit: limit,
        _after_country: afterCountry,
        _after_vid: afterCountry ? str(body.after_vid) : null,
        _after_product: afterCountry ? str(body.after_product) : null,
      });
      if (error) throw new Error(`导出汇总失败：${error.message}`);
      const page = (data ?? []) as Array<Record<string, unknown>>;
      const last = page[page.length - 1];
      console.log(`export_vid_summary ${month}: 本页 ${page.length} 行（after=${afterCountry ?? "-"}）`);
      return json({
        rows: page,
        run_id: run?.id ?? null,
        month,
        next_cursor: last
          ? { country: String(last.country ?? ""), vid: String(last.vid ?? ""), product_id: String(last.product_id ?? "") }
          : null,
      });

    }

    // 12 个月无建联趋势：逐月现算（归并后每月只有几千行，够快），不再依赖已废弃的 attr_bucket
    // 12 个月无建联趋势：逐月读该月最新快照的明细，不重算（没有快照的月份留空）
    // 达人归因（无素材）明细：归属 BD 对该达人只发样没回收素材（match_type=REGISTRY_NOVID），按 站点×达人×同事 汇总（1201.439）
    if (action === "novid_creators") {
      const months = (Array.isArray(body.months) ? body.months : [str(body.month)]).map(String).filter((m) => /^\d{4}-\d{2}$/.test(m));
      if (!months.length) throw new Error("months 必填（YYYY-MM）");
      const nvSig = (await Promise.all(months.map(async (m) => (await latestRun(db, m))?.id ?? "-"))).join(",");
      const nvKey = `novid:${[...months].sort().join(",")}`;
      const nvHit = await viewCacheGet(db, nvKey, nvSig);
      if (nvHit) return json(nvHit);
      const agg = new Map<string, { country: string; account_name: string; staff: string; gmv: number; cost: number; orders: number }>();
      for (const m of months) {
        const run = await latestRun(db, m);
        if (!run) continue;
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await db
            .from("attribution_run_rows")
            .select("country, account_name, staff, gmv_usd, cost_usd, orders")
            .eq("run_id", run.id)
            .eq("match_type", "REGISTRY_NOVID")
            .order("id")
            .range(from, from + PAGE - 1);
          if (error) throw new Error(error.message);
          const rows = (data ?? []) as Array<{ country: string; account_name: string; staff: string; gmv_usd: number; cost_usd: number; orders: number }>;
          for (const r of rows) {
            const k = `${r.country}|${normalizeName(r.account_name)}|${r.staff}`;
            const e = agg.get(k) ?? { country: r.country, account_name: (r.account_name ?? "").trim(), staff: r.staff, gmv: 0, cost: 0, orders: 0 };
            e.gmv += num(r.gmv_usd); e.cost += num(r.cost_usd); e.orders += num(r.orders);
            agg.set(k, e);
          }
          if (rows.length < PAGE) break;
        }
      }
      const nvOut = { rows: [...agg.values()].filter((r) => r.gmv > 0).sort((a, b) => b.gmv - a.gmv) };
      await viewCacheSet(db, nvKey, nvSig, nvOut);
      return json(nvOut);
    }

    if (action === "unmatched_trend") {
      const anchorMonth = str(body.month);
      if (!/^\d{4}-\d{2}$/.test(anchorMonth)) throw new Error("month 格式应为 YYYY-MM");
      const months: string[] = [];
      {
        const [y, m] = anchorMonth.split("-").map(Number);
        for (let i = 0; i < 12; i++) {
          const d = new Date(Date.UTC(y, m - 1 - i, 1));
          months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
        }
      }
      // 结果缓存（1202.462）：按 12 个月各自最新快照 id 作签名，快照没变就直接返回上次算好的结果
      // ——快照只在每晚 23:30 / 手动重算时变，白天打开页面不再现算（原来每次 1 分钟+）
      // 近 30 天日 GMV 的窗口（1206.589）：截至 min(昨天, 所选月月末)，新加坡日期；今天的 co_daily 还在每小时累加，不画
      const dayStr = (d: Date) => d.toISOString().slice(0, 10);
      const sgYesterday = new Date(Date.now() + 8 * 3600_000 - 86400_000);
      const [ay, am] = anchorMonth.split("-").map(Number);
      const monthEnd = new Date(Date.UTC(ay, am, 0));
      const dayEnd = monthEnd < sgYesterday ? monthEnd : new Date(Date.UTC(sgYesterday.getUTCFullYear(), sgYesterday.getUTCMonth(), sgYesterday.getUTCDate()));
      const days: string[] = [];
      for (let i = 29; i >= 0; i--) days.push(dayStr(new Date(dayEnd.getTime() - i * 86400_000)));
      // 1225.799（负责人 12-25，**变更**，取代 12-06 的隐藏）：白名单「不归给 · 任何人」的达人（win 系）也是未归因，照常列出，列表合计 = 环形图「未归因达人」
      const runIds = await Promise.all(months.map(async (m) => (await latestRun(db, m))?.id ?? null));
      const sig = runIds.map((id) => id ?? "-").join(",") + `|${days[29]}`;
      const cacheKey = `unmatched_trend:v3:${anchorMonth}`; // v2 = 1206.591 按用户名串月份；v3 = 1225.799 含白名单达人
      const hit = await viewCacheGet(db, cacheKey, sig);
      if (hit) return json(hit);
      type Agg = { country: string; account_name: string; names: string[]; byMonth: Map<string, number>; allMonth: Map<string, number> };
      const aggMap = new Map<string, Agg>();
      const missingSnapshots: string[] = [];
      // 自有账号不算「未归因达人」（2026-12-01 起单列为「未归因自有素材」）；旧快照里它们还在 UNMATCHED，这里统一剔除
      const ownSet = new Set<string>();
      {
        const { data: own } = await db.from("co_own_accounts").select("country, nickname, nk, handle, hk");
        for (const r of (own ?? []) as Array<{ country: string; nickname: string | null; nk: string | null; handle: string | null; hk: string | null }>) {
          for (const v of [r.nickname, r.nk, r.handle, r.hk]) {
            const k = normalizeName(v).replace(/^@+/, "");
            if (k) ownSet.add(`${r.country}|${k}`);
          }
        }
      }
      // 1203.471：汇总改在库里做（attr_unmatched_month 预汇总小表 + attr_unmatched_trend），
      // 原来在函数里拉 12 个月几万行逐行汇总 → 超时 / HTTP 546 计算资源不足。
      // 缺预汇总的快照这里逐个补（每次请求限时 90 秒，没补完返回 pending，页面续调）。
      const deadline = Date.now() + 90_000;
      const trendRpc = async () => {
        const { data, error } = await db.rpc("attr_unmatched_trend", { _months: months });
        if (error) throw new Error(/attr_unmatched_trend|schema cache|does not exist/i.test(error.message) ? "库函数 attr_unmatched_trend 未创建（需执行 migration 20261203120000）" : error.message);
        return data as { months_ready: string[]; runs_unfilled: Array<{ month: string; id: string }>; rows: Array<{ country: string; name_norm: string; account_name: string | null; names?: string[] | null; by_month: Record<string, number>; all_month?: Record<string, number> | null }> };
      };
      let tr = await trendRpc();
      for (const u of tr.runs_unfilled ?? []) {
        if (Date.now() > deadline) break;
        const { error } = await db.rpc("attr_unmatched_fill", { _run_id: u.id });
        if (error) throw new Error(`未归因达人预汇总失败（${u.month}）：${error.message}`);
      }
      if (tr.runs_unfilled?.length) tr = await trendRpc();
      if (tr.runs_unfilled?.length) return json({ months, rows: [], pending: tr.runs_unfilled.map((x) => x.month), missing_snapshots: [] });
      for (const m of months) if (!tr.months_ready.includes(m)) missingSnapshots.push(m);
      const named = new Map<string, number>(); // `${站点}|${月份}` → 有达人名的未归因 GMV（含下面剔除的自有账号）
      for (const r of tr.rows ?? []) {
        for (const [m, v] of Object.entries(r.by_month ?? {})) named.set(`${r.country}|${m}`, (named.get(`${r.country}|${m}`) ?? 0) + num(v));
        const norm = r.name_norm;
        if (!norm || ownSet.has(`${r.country}|${norm.replace(/^@+/, "")}`)) continue;
        aggMap.set(`${r.country}|${norm}`, { country: r.country, account_name: (r.account_name ?? "").trim(), names: (r.names ?? [r.account_name ?? ""]).map((x) => (x ?? "").trim()).filter(Boolean), byMonth: new Map(Object.entries(r.by_month ?? {}).map(([k, v]) => [k, num(v)])), allMonth: new Map(Object.entries(r.all_month ?? r.by_month ?? {}).map(([k, v]) => [k, num(v)])) });
      }
      // 用户名 ↔ 昵称合并（1206.589）：11 月起接口来源存用户名、之前 Excel 存昵称 → 同一达人断成两行。
      // co_vid 同一 VID 有用户名+昵称 → 一对；昵称只对应 1 个用户名才合并（例：「win family (mookda)」对
      // winfamily_mookda01 和 _02 两个号 → 不合并，免得 4–10 月历史被算两遍）。一个用户名对多个昵称（改过名）照常合并。
      const target = new Map<string, string>(); // `${站点}|${昵称}` → `${站点}|${用户名}`
      {
        const { data: al, error: alErr } = await db.rpc("attr_unmatched_aliases");
        if (alErr && !/attr_unmatched_aliases|schema cache|does not exist/i.test(alErr.message)) throw new Error(alErr.message);
        const nickHandles = new Map<string, Set<string>>();
        for (const r of (al ?? []) as Array<{ country: string; handle_norm: string; nickname_norm: string }>) {
          const nk = `${r.country}|${r.nickname_norm}`;
          const set = nickHandles.get(nk) ?? new Set<string>();
          set.add(`${r.country}|${r.handle_norm}`);
          nickHandles.set(nk, set);
        }
        for (const [nk, hs] of nickHandles) if (hs.size === 1) target.set(nk, [...hs][0]);
      }
      type Merged = { country: string; key: string; names: Array<{ name: string; last: string; gmv: number }>; byMonth: Map<string, number>; allMonth: Map<string, number>; daily: Map<string, number> };
      const merged = new Map<string, Merged>();
      const keyOf = (k: string) => target.get(k) ?? k;
      for (const [k, a] of aggMap) {
        const mk = keyOf(k);
        const m: Merged = merged.get(mk) ?? { country: a.country, key: mk.slice(mk.indexOf("|") + 1), names: [], byMonth: new Map(), allMonth: new Map(), daily: new Map() };
        let last = "";
        let gmv = 0;
        for (const [mo, v] of a.byMonth) {
          m.byMonth.set(mo, (m.byMonth.get(mo) ?? 0) + v);
          if (v > 0 && mo > last) last = mo;
          gmv += v;
        }
        for (const [mo, v] of a.allMonth) m.allMonth.set(mo, (m.allMonth.get(mo) ?? 0) + v);
        for (const nm of a.names.length ? a.names : [a.account_name]) m.names.push({ name: nm, last, gmv });
        merged.set(mk, m);
      }
      // 近 30 天日 GMV（co_daily；达人全部 GMV，VID → 达人取各月快照）
      let coverage: Record<string, string> = {};
      {
        const { data: dd, error: dErr } = await db.rpc("attr_unmatched_daily", { _start: days[0], _end: days[29] });
        if (dErr && !/attr_unmatched_daily|schema cache|does not exist/i.test(dErr.message)) throw new Error(dErr.message);
        const d = (dd ?? {}) as { coverage?: Record<string, string>; rows?: Array<{ country: string; name_norm: string; days: Record<string, number> }> };
        coverage = d.coverage ?? {};
        for (const r of d.rows ?? []) {
          const m = merged.get(keyOf(`${r.country}|${r.name_norm}`));
          if (!m) continue;
          for (const [day, v] of Object.entries(r.days ?? {})) m.daily.set(day, (m.daily.get(day) ?? 0) + num(v));
        }
      }
      // 显示昵称（1206.591，负责人：昵称为主、用户名默认不显示）：键是用户名时，取最近出现过的昵称；
      // 只在接口月份出现过（名字就是用户名）的，用 co_vid 里的昵称
      const bare = (x: string) => normalizeName(x).replace(/^@+/, "");
      const covNick = new Map<string, string>();
      {
        const need = [...new Set([...merged.values()].filter((m) => m.names.every((n) => bare(n.name) === m.key)).map((m) => m.key))];
        for (let i = 0; i < need.length; i += 150) {
          const part = need.slice(i, i + 150);
          const { data: cv } = await db.from("co_vid").select("handle, nickname").in("handle", [...part, ...part.map((h) => `@${h}`)]).not("nickname", "is", null);
          for (const r of (cv ?? []) as Array<{ handle: string; nickname: string | null }>) {
            const nk = (r.nickname ?? "").trim();
            if (nk && !covNick.has(bare(r.handle))) covNick.set(bare(r.handle), nk);
          }
        }
      }
      const rowsOut = Array.from(merged.values())
        .map((a) => {
          const byMonth: Record<string, number> = {};
          const allMonth: Record<string, number> = {}; // 每月全部 GMV（不分是否归因），悬停里非所选月份用
          let total = 0;
          for (const m of months) {
            const v = Math.round((a.byMonth.get(m) ?? 0) * 100) / 100;
            byMonth[m] = v;
            allMonth[m] = Math.round((a.allMonth.get(m) ?? 0) * 100) / 100;
            total += v;
          }
          const names = [...a.names].sort((x, y) => (y.last.localeCompare(x.last)) || (y.gmv - x.gmv));
          const nick = names.find((n) => bare(n.name) !== a.key)?.name ?? covNick.get(a.key) ?? names[0].name;
          const handle = bare(nick) !== a.key ? a.key : null;
          const aliases = [...new Set(names.map((n) => n.name))].filter((n) => n !== nick && bare(n) !== a.key && bare(n) !== bare(nick));
          const cov = coverage[a.country] ?? "";
          // 站点日报还没开始的日子给 null（不是 0），折线从有数据那天画起
          const daily = days.map((day) => (cov && day >= cov ? Math.round((a.daily.get(day) ?? 0) * 100) / 100 : null));
          return { country: a.country, account_name: nick, handle, aliases, total, by_month: byMonth, all_month: allMonth, daily };
        })
        .filter((r) => r.total > 0);
      // 导出 / 接口没给达人名的未归因 GMV：每站点一行，= 快照「未归因达人」− 有名字的合计，免得列表比环形图少一截
      {
        const { data: sums, error: sErr } = await db.from("attribution_runs").select("month, by_type:summary->by_type").in("id", runIds.filter((x): x is string => !!x));
        if (sErr) throw new Error(sErr.message);
        const noName = new Map<string, Record<string, number>>();
        for (const run of (sums ?? []) as unknown as Array<{ month: string; by_type: Array<{ country: string; bucket: string; gmv: number }> | null }>) {
          const bySite = new Map<string, number>();
          for (const t of run.by_type ?? []) if (t.bucket === "UNMATCHED") bySite.set(t.country, (bySite.get(t.country) ?? 0) + num(t.gmv));
          for (const [c, g] of bySite) {
            const rest = Math.round((g - (named.get(`${c}|${run.month}`) ?? 0)) * 100) / 100;
            if (rest >= 1) noName.set(c, { ...(noName.get(c) ?? {}), [run.month]: rest }); // <1 是逐达人四舍五入的零头
          }
        }
        for (const [country, g] of noName) {
          const byMonth = Object.fromEntries(months.map((m) => [m, g[m] ?? 0]));
          rowsOut.push({ country, account_name: "（无达人名）", handle: null, aliases: [], total: Object.values(byMonth).reduce((a, v) => a + v, 0), by_month: byMonth, all_month: byMonth, daily: days.map(() => null) });
        }
      }
      rowsOut.sort((a, b) => b.total - a.total);
      const outTrend = { months, days, rows: rowsOut, missing_snapshots: missingSnapshots };
      await viewCacheSet(db, cacheKey, sig, outTrend);
      return json(outTrend);
    }

    if (action === "delete") {
      // ad_upload_rows / ad_upload_agg 的 upload_id 都是 ON DELETE CASCADE，删批次会连行一起删
      if (body.all === true) {
        // 全量清空走 TRUNCATE RPC：级联 DELETE 几十万行会触发 statement timeout
        const { data, error } = await db.rpc("attribution_uploads_delete_all");
        if (error) throw new Error(error.message);
        return json({ deleted: typeof data === "number" ? data : 0 });
      }
      const ids = Array.isArray(body.upload_ids)
        ? (body.upload_ids as unknown[]).map(str).filter(Boolean)
        : [str(body.upload_id)].filter(Boolean);
      if (!ids.length) throw new Error("upload_id / upload_ids 必填");
      let deleted = 0;
      for (let i = 0; i < ids.length; i += 100) {
        const { count, error } = await db
          .from("ad_uploads")
          .delete({ count: "exact" })
          .in("id", ids.slice(i, i + 100));
        if (error) throw new Error(error.message);
        deleted += count ?? 0;
      }
      return json({ deleted });
    }

    // 「为什么一个人都归不上」的自查：把归因瀑布每一层的命中量摊开，直接指出是哪一层断了。
    // 「为什么一个人都归不上」的自查：把归因瀑布每一层的命中量摊开，直接指出是哪一层断了。
    // 统计单位是「判定键」（站点 × VID × 达人昵称 × 内容类型 去重后），和归因引擎的输入完全一致；
    // 整月几十万归并行不在这里拉，只拉去重后的判定键。
    if (action === "diagnose") {
      const month = str(body.month);
      if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("month 格式应为 YYYY-MM");
      const uploads = await readyUploads(db, month);
      // 和生成快照一样先自愈：没归并过的历史批次先补上，否则自查每一格都是 0
      const healed = uploads.length ? await ensureAgg(db, uploads) : { built: 0, details: [] as string[] };
      const ctx = await loadAttrContext(db);

      // 名字（不分站点）→ 已登记站点集合，用于区分「名字没登记过」和「名字登记在别的站点」
      const sitesByName = new Map<string, Set<string>>();
      const addName = (key: string) => {
        const { country, normalizedName } = splitIdentityKey(key);
        if (!normalizedName) return;
        const set = sitesByName.get(normalizedName) ?? new Set<string>();
        set.add(country || "（空）");
        sitesByName.set(normalizedName, set);
      };
      for (const k of ctx.ownership.keys()) addName(k);
      for (const k of ctx.manualAlias.keys()) addName(k);
      for (const k of ctx.vidAlias.keys()) addName(k);

      const registryCountries = new Map<string, number>();
      for (const k of ctx.ownership.keys()) {
        const c = splitIdentityKey(k).country || "（空）";
        registryCountries.set(c, (registryCountries.get(c) ?? 0) + 1);
      }
      const vidCountries = new Map<string, number>();
      for (const regs of ctx.vidRegs.values()) {
        for (const r of regs) {
          const c = (r.country || "（空）").toUpperCase();
          vidCountries.set(c, (vidCountries.get(c) ?? 0) + 1);
        }
      }

      type Layer = {
        keys: number;
        product_card: number;
        /** 无法识别的创意类型（不归人，但金额已入库） */
        other_type: number;
        vid_keys: number;
        vid_hit: number;
        no_name: number;
        name_hit_same_site: number;
        /** 名字登记过、但登记站点和上传站点不一致 → 按现行口径判 UNMATCHED */
        name_hit_other_site: number;
        name_never_registered: number;
        other_site_samples: Array<{ account_name: string; registered_sites: string[] }>;
      };
      const emptyLayer = (): Layer => ({
        keys: 0, product_card: 0, other_type: 0, vid_keys: 0, vid_hit: 0, no_name: 0,
        name_hit_same_site: 0, name_hit_other_site: 0, name_never_registered: 0, other_site_samples: [],
      });
      const total = emptyLayer();
      const bySite = new Map<string, Layer>();

      if (uploads.length) {
        {
          const page = await fetchMonthKeys(db, month);
          for (const r of page) {
            const site = r.country || "（空）";
            const layer = bySite.get(site) ?? emptyLayer();
            bySite.set(site, layer);
            const bump = (f: keyof Layer) => {
              (layer[f] as number)++;
              (total[f] as number)++;
            };
            bump("keys");
            const ctype = normalizeCreativeType(r.creative_type);
            if (ctype === "product_card") {
              bump("product_card");
              continue;
            }
            if (ctype === "other") {
              bump("other_type");
              continue;
            }
            // 2026-12-01 起任何类型都先过 VID（含直播、图片）
            if (r.vid) {
              bump("vid_keys");
              if (ctx.vidRegs.has(r.vid)) {
                bump("vid_hit");
                continue;
              }
            }
            const norm = normalizeName(r.account_name);
            if (!norm) {
              bump("no_name");
              continue;
            }
            const scoped = identityKey(site, norm);
            if (ctx.manualAlias.has(scoped) || ctx.ownership.has(scoped) || ctx.vidAlias.has(scoped)) {
              bump("name_hit_same_site");
              continue;
            }
            const sites = sitesByName.get(norm);
            if (sites?.size) {
              bump("name_hit_other_site");
              if (layer.other_site_samples.length < 10) {
                layer.other_site_samples.push({
                  account_name: (r.account_name ?? "").trim(),
                  registered_sites: Array.from(sites).slice(0, 5),
                });
              }
            } else {
              bump("name_never_registered");
            }
          }
        }
      }

      // 每个站点的原始行数（从批次表拿，不用扫明细）
      const rawBySite = new Map<string, number>();
      for (const u of uploads) {
        rawBySite.set(u.country, (rawBySite.get(u.country) ?? 0) + (u.row_count ?? 0));
      }
      const perSite = Array.from(bySite.entries())
        .map(([country, l]) => ({ country, raw_rows: rawBySite.get(country) ?? 0, ...l }))
        .sort((a, b) => b.keys - a.keys);

      // 结论：按归因瀑布从上往下，第一条断掉的就是主因
      const hints: string[] = [];
      if (!uploads.length) hints.push(`${month} 没有任何已完成上传的批次，先上传广告表。`);
      if (!ctx.vidRegs.size && !ctx.ownership.size) {
        hints.push("VID 登记表和建联归属表都是空的 —— 说明「同步达人登记」从来没成功跑过（或跑完被清空了）。先点「同步达人登记」，看返回的登记行数是否 > 0。");
      } else {
        if (!ctx.vidRegs.size) hints.push("VID 登记为空：staff_vid_map 与 creator_registry 都没有带 VID 的记录，VID 强匹配这一层完全失效。");
        if (!ctx.ownership.size) hints.push("建联归属为空：creator_ownership 没有记录，昵称匹配这一层完全失效。");
      }
      if (total.vid_keys > 0 && total.vid_hit === 0 && ctx.vidRegs.size > 0) {
        hints.push(`广告表里有 ${total.vid_keys} 个带 VID 的判定键，但没有一个 VID 出现在登记表（登记表共 ${ctx.vidRegs.size} 个 VID）。检查飞书建联表 P 列 / 授权记录 Q 列 / 剪辑表 G 列的 VID 是否真的填了、是否 19 位且以 7 开头。`);
      }
      const cjkSites = Array.from(registryCountries.keys()).filter((c) => hasCjk(c) && !isHeaderLikeSite(c));
      if (cjkSites.length) {
        hints.push(`建联表里有 ${cjkSites.length} 种汉字站点写法（${cjkSites.slice(0, 10).join("、")}）。站点统一用英文简写，含汉字的行永远匹配不上，请到飞书把这些改成 PH / TH / VN / US / MX-AR 这类代码后重新同步。`);
      }
      if (total.name_hit_other_site > 0 && total.name_hit_other_site >= total.name_hit_same_site) {
        const upSites = Array.from(new Set(uploads.map((u) => u.country))).join("、");
        const regSites = Array.from(registryCountries.keys()).slice(0, 15).join("、");
        hints.push(`有 ${total.name_hit_other_site} 个判定键的达人名字在登记表里存在，但登记站点和上传站点对不上，按现行口径一律判「无建联」。上传站点写法：${upSites}；登记表站点写法：${regSites}。两边必须逐字一致。`);
      }
      if (total.name_never_registered > 0 && total.name_hit_same_site === 0 && total.vid_hit === 0) {
        hints.push(`还有 ${total.name_never_registered} 个判定键的达人名字在建联/别名表里完全查不到，这部分是真正的「无建联达人」。`);
      }
      if (healed.built) {
        hints.push(`本次自查顺带补跑了 ${healed.built} 个批次的归并：${healed.details.slice(0, 5).join("；")}`);
      }
      if (!hints.length) hints.push("各层都有命中，归因口径本身没有断点。");

      return json({
        month,
        context: {
          vid_count: ctx.vidRegs.size,
          ownership_keys: ctx.ownership.size,
          manual_alias: ctx.manualAlias.size,
          vid_alias: ctx.vidAlias.size,
          handover_countries: ctx.handovers.size,
          review_overrides: ctx.reviewOverrides.size,
        },
        upload_countries: Array.from(new Set(uploads.map((u) => u.country))).sort(),
        registry_countries: Array.from(registryCountries.entries())
          .map(([country, keys]) => ({ country, keys }))
          .sort((a, b) => b.keys - a.keys),
        vid_countries: Array.from(vidCountries.entries())
          .map(([country, rows]) => ({ country, rows }))
          .sort((a, b) => b.rows - a.rows),
        sites: perSite,
        totals: total,
        healed: healed.built,
        hints,
      });
    }

    // 金额对账：归并层 vs 快照层，定位「数据丢到哪了」
    if (action === "reconcile") {
      const month = str(body.month);
      if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("month 格式应为 YYYY-MM");
      const run = await latestRun(db, month);
      const { data, error } = await db.rpc("attribution_month_reconcile", {
        _month: month,
        _run_id: run?.id ?? null,
      });
      if (error) throw new Error(error.message);
      const rows = ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
        scope: str(r.scope),
        creative_type: str(r.creative_type),
        bucket: str(r.bucket),
        rows: Math.round(num(r.rows_count)),
        keys: Math.round(num(r.keys_count)),
        gmv_usd: num(r.gmv_usd),
        gmv_native: num(r.gmv_native),
        no_rate_rows: Math.round(num(r.no_rate_rows)),
      }));
      // 批次层的原始行数与金额（上传时算好的），用来确认「上传本身有没有少」
      const uploads = await readyUploads(db, month);
      return json({
        month,
        run,
        rows,
        uploads: uploads.map((u) => ({
          file_name: u.file_name,
          country: u.country,
          row_count: u.row_count,
          total_revenue: u.total_revenue,
        })),
      });
    }

    if (action === "site_mismatch") {
      const month = str(body.month);
      if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("month 格式应为 YYYY-MM");
      const run = await latestRun(db, month);
      if (!run) throw new Error(`${month} 还没有归因快照，请先点「重新计算」`);

      // 建联归属 + 别名，按「归一化名字」建索引（不含站点），只用于诊断、不参与归因
      type Owner = { bd: string; country: string; source: string };
      const byName = new Map<string, Owner[]>();
      const addOwner = (name: string, o: Owner) => {
        const norm = normalizeName(name);
        if (!norm) return;
        const arr = byName.get(norm) ?? [];
        if (!arr.some((x) => x.bd === o.bd && x.country === o.country && x.source === o.source)) arr.push(o);
        byName.set(norm, arr);
      };
      {
        const rows = await pageAllRows<{ key_type: string; match_key: string; owner_bd: string; country: string }>(
          db, "creator_ownership", "key_type, match_key, owner_bd, country",
        );
        for (const r of rows) {
          addOwner(r.match_key, { bd: r.owner_bd, country: r.country ?? "", source: r.key_type === "HANDLE" ? "建联-用户名" : "建联-昵称" });
        }
        const aliases = await pageAllRows<{ alias_norm: string; bd_name: string; country: string; source: string }>(
          db, "creator_alias", "alias_norm, bd_name, country, source",
        );
        for (const r of aliases) {
          addOwner(r.alias_norm, { bd: r.bd_name, country: r.country ?? "", source: r.source === "MANUAL" ? "人工判定别名" : "VID推断别名" });
        }
      }

      // 直接读快照里的「无建联」明细，不重算
      const unmatchedRows = await fetchRunUnmatched(db, run.id);
      type Miss = {
        upload_country: string;
        account_name: string;
        rows: number;
        gmv_usd: number;
        registered: Owner[];
      };
      const missMap = new Map<string, Miss>();
      for (const r of unmatchedRows) {
        const raw = (r.account_name ?? "").trim();
        const norm = normalizeName(raw);
        if (!norm) continue;
        const owners = byName.get(norm);
        if (!owners?.length) continue; // 名字压根没登记过 → 是真的无建联，不进这张表
        const key = `${r.country}|${norm}`;
        let m = missMap.get(key);
        if (!m) {
          m = { upload_country: r.country, account_name: raw, rows: 0, gmv_usd: 0, registered: owners };
          missMap.set(key, m);
        }
        m.rows += num(r.rows_count) || 1;
        m.gmv_usd += num(r.gmv_usd);
      }
      const rowsOut = Array.from(missMap.values()).sort((a, b) => b.gmv_usd - a.gmv_usd);
      return json({ month, run_id: run.id, rows: rowsOut });
    }

    throw new Error(`未知 action: ${action}`);
  } catch (e) {
    const err = e as Error & { status?: number; payload?: Record<string, unknown> };
    const status = err.status ?? 400;
    console.error("attribution-upload", e);
    return new Response(JSON.stringify({ error: err.message, ...(err.payload ?? {}) }), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

/** 快照里的在职状态按所看月份重判（1227.813）；其他字段原样 */
function restampSummary(summary: unknown, month: string, meta: StaffMeta): unknown {
  const s = summary as { staff?: Array<{ staff_name: string; role: string; active: boolean }> } | null;
  return s && Array.isArray(s.staff) ? { ...s, staff: restampActive(s.staff, month, meta) } : summary;
}

/** 一般用户只看自己：summary.staff / reports[m].summary.staff / targets / duties / novid rows 只留本人；其他字段（合计、站点、未归因达人）不动。 */
function scopeToStaff(data: unknown, me: string): unknown {
  if (!data || typeof data !== "object") return data;
  const d = data as Record<string, unknown>;
  const sum = (x: unknown) => {
    if (!x || typeof x !== "object") return x;
    const s = x as Record<string, unknown>;
    return Array.isArray(s.staff) ? { ...s, staff: (s.staff as { staff_name?: string }[]).filter((r) => sameName(r.staff_name, me)) } : s;
  };
  const out: Record<string, unknown> = { ...d };
  if ("summary" in d) out.summary = sum(d.summary);
  if (d.reports && typeof d.reports === "object") {
    out.reports = Object.fromEntries(Object.entries(d.reports as Record<string, Record<string, unknown>>)
      .map(([m, r]) => [m, r && typeof r === "object" ? { ...r, summary: sum(r.summary) } : r]));
  }
  if (Array.isArray(d.targets)) out.targets = (d.targets as { staff_name?: string }[]).filter((r) => sameName(r.staff_name, me));
  if (Array.isArray(d.duties)) out.duties = (d.duties as { staff_name?: string }[]).filter((r) => sameName(r.staff_name, me));
  if (Array.isArray(d.rows) && (d.rows as Record<string, unknown>[]).every((r) => "staff" in r)) {
    out.rows = (d.rows as { staff?: string }[]).filter((r) => sameName(r.staff, me));
  }
  return out;
}

function baseJson(data: unknown) {
  return new Response(JSON.stringify(data), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
