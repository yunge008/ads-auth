// GMV 归因前端类型与 API 封装（对应 attribution-run / attribution-upload / attribution-feishu）。
import { invokeFn } from "@/lib/api";
import type { ParsedRow } from "@/lib/adExcel";

export type Role = "BD" | "EDITOR";
export type MatchType = "VID" | "ALIAS_MANUAL" | "REGISTRY" | "REGISTRY_NOVID" | "ALIAS_VID" | "MANUAL" | "MANUAL_VID";
export type BucketKey = "PRODUCT_CARD" | "OTHER" | "UNMATCHED" | "OWN";

/** vids / creators = 去重后的归因 VID 数与归因达人昵称数，和 GMV 并列。 */
export type StaffCell = {
  country: string;
  gmv: number;
  cost: number;
  orders: number;
  vids: number;
  creators: number;
  counted: boolean;
};
export type StaffAgg = {
  staff_name: string;
  role: Role;
  active: boolean;
  gmv: number;
  cost: number;
  orders: number;
  counted_gmv: number;
  target_usd: number | null;
  progress: number | null;
  by_match: Partial<Record<MatchType, number>>;
  by_country: StaffCell[];
  vids: number;
  creators: number;
};
export type BucketAgg = { gmv: number; cost: number; orders: number; rows: number; vids?: number; creators?: number };
export type AttributionReport = {
  period: { start: string; end: string };
  month?: string;
  kpi_threshold: number;
  staff: StaffAgg[];
  product_card: BucketAgg;
  /** 无法识别的创意类型（不归人，但金额照样统计） */
  other?: BucketAgg;
  /** 内容类型占比：站点 × 内容类型 × 桶。所有行都入库，这里是分类汇总 */
  by_type?: TypeMixRow[];
  unmatched: BucketAgg & { top: Array<{ country?: string; account_name: string; gmv: number; rows: number }> };
  /** 未归因自有素材（2026-12-01 起；之前的快照没有，自有账号仍在 unmatched 里） */
  own?: BucketAgg;
  // usd_rate=null → 缺汇率、未计入任何汇总；有值 → 已折美元计入，gmv_usd 是折算结果
  non_usd: Array<{ currency: string; gmv: number; cost: number; rows: number; usd_rate: number | null; gmv_usd: number }>;
  totals: { gmv: number; cost: number; orders: number; rows: number; vids: number; creators: number };
};

/** 明细行 = 一个归并组（VID × 达人昵称 × 商品ID × 内容类型 × 币种），rows_count 是它合并了多少条 Excel 原始行。 */
export type DetailRow = {
  vid: string;
  account_name: string;
  product_id?: string | null;
  rows_count?: number;
  country: string;
  creative_type: string;
  gmv: number;
  cost: number;
  orders: number;
  currency: string;
  active_days?: number;
  bucket: string;
  staff: string | null;
  source: Role | null;
  match_type: MatchType | null;
  posted_at: string | null;
  posted_at_source?: string | null;
  handover_applied?: boolean;
};

export type DrillFilter = { staff?: string; role?: Role; bucket?: BucketKey };

/** 内容类型占比的一行（站点 × 内容类型 × 归因桶）。 */
export type TypeMixRow = {
  country: string;
  creative_type: string;
  bucket: string;
  gmv: number;
  cost: number;
  orders: number;
  rows: number;
  vids: number;
  creators: number;
};

export type ExchangeRateRec = {
  currency: string;
  usd_rate: number;
  enabled: boolean;
  updated_at: string;
  updated_by: string | null;
};

export type VidSummaryRow = {
  country: string;
  month: string;
  vid: string;
  account_name: string;
  /** 归属（取该月最新快照里这个 VID 金额最大的那条判定）；没有快照时为空 */
  staff: string;
  role: string;
  bucket: string;
  match_type: string;
  product_id: string;
  sku: string;
  gmv: number;
  cost: number;
  orders: number;
  roi: number | null;
  pv: number;
  clicks: number;
  ctr: number | null;
  cvr: number | null;
};

export type UploadRec = {
  id: string;
  file_name: string;
  country: string;
  month: string;
  uploaded_by: string | null;
  period_start: string | null;
  period_end: string | null;
  row_count: number;
  total_cost: number;
  total_revenue: number;
  status: "UPLOADING" | "READY" | "FAILED" | "STANDBY";
  attributed_at: string | null;
  note: string | null;
  created_at: string;
};

export type ReviewRec = {
  review_key: string;
  review_type: string;
  subject: string;
  detail: unknown;
  default_resolution: string | null;
  manual_bd: string | null;
  manual_note: string | null;
  status: "OPEN" | "RESOLVED" | "AUTO" | "STALE";
  first_seen_at: string;
  last_seen_at: string;
  /** 1203.535 起 list-reviews 返回；人工判定历史按它排序 */
  updated_at?: string;
};

export const MATCH_LABELS: Record<MatchType, string> = {
  VID: "VID匹配",
  REGISTRY: "建联昵称",
  REGISTRY_NOVID: "建联昵称（无素材）",
  ALIAS_VID: "别名推断",
  ALIAS_MANUAL: "人工判定",
  MANUAL: "人工白名单（达人）",
  MANUAL_VID: "人工白名单（VID）",
};

export const REVIEW_TYPE_LABELS: Record<string, string> = {
  VID_DUAL_SOURCE: "VID双登记",
  ALIAS_VOTE_CONFLICT: "别名冲突",
  PROTECTION_GRAB: "保护期抢注",
  KEYTYPE_CONFLICT: "昵称/用户名冲突",
  HANDOVER_BOUNDARY: "交接边界提示",
  WHITELIST_CONFLICT: "白名单冲突",
};

// ---------- API ----------

export function runAttribution(month: string, view: "admin" | "user", detailFor?: DrillFilter) {
  return invokeFn<{
    report: AttributionReport;
    detail_rows?: DetailRow[];
    persisted?: { aliases: number; reviews: number };
    last_synced_at: string | null;
  }>("attribution-run", { month, view, detail_for: detailFor }, { timeout: 120000 });
}

export type SyncCreatorsResult = {
  /** false = 还没跑完，要带着 next 再调一次 */
  done?: boolean;
  phase?: "READ" | "RESOLVE";
  processed?: string[];
  remaining?: string[];
  next?: { sheets?: string[]; resolve_only?: boolean };
  registry_rows: number;
  /** 其中带有效 VID 的行数：为 0 说明 VID 强匹配这一层必然全落空 */
  registry_vid_rows?: number;
  registry_rows_written?: number;
  ownership_keys: number;
  reviews_open: number;
  missing_sheets: string[];
  /** 飞书把 VID 列当数字返回、超出 2^53 丢精度而被丢弃的单元格数（读取已统一 ToString，正常应为 0） */
  vid_precision_lost?: number;
  /** 含汉字的站点写法（站点统一用英文简写，这些行永远匹配不上） */
  cjk_sites?: Array<{ site: string; rows: number }>;
  /** 读到粉丝量的登记行数（数据先存下来，前台暂不展示） */
  follower_rows?: number;
};

/**
 * 同步达人登记。
 *
 * **必须循环调用**：Edge Function 有 150 秒墙钟上限，超了会被平台直接掐断（连错误体都没有，
 * 前端只看到「非 2XX」）。登记数据涨到六万行后一次做不完，所以函数按 sheet 分片，
 * 用完时间预算就返回 `done:false` + `next`，这里带着 `next` 继续调，直到 `done:true`。
 *
 * `onProgress` 用来把「正在读第几批 sheet」透出去，否则用户面对一个转两分钟的按钮无从判断死活。
 */
export async function syncCreators(
  onProgress?: (p: { processed: string[]; remaining: string[]; round: number }) => void,
  /** 只读这几个 sheet（如只手动读的「达人建联表（旧）」），读完照常解析归属 */
  sheets?: string[],
) {
  let next: { sheets?: string[]; resolve_only?: boolean } | undefined = sheets?.length ? { sheets } : undefined;
  const processedAll: string[] = [];
  let missingAll: string[] = [];
  let vidPrecisionLost = 0;
  let followerRows = 0;
  let vidRows = 0;
  const cjk = new Map<string, number>();
  // 每片留足 5 分钟客户端超时；轮数上限防死循环（sheet 数远小于这个数）
  for (let round = 1; round <= 40; round++) {
    const r = await invokeFn<SyncCreatorsResult>(
      "attribution-sync-creators",
      next ?? {},
      { timeout: 300000 },
    );
    processedAll.push(...(r.processed ?? []));
    missingAll = missingAll.concat(r.missing_sheets ?? []);
    vidPrecisionLost += r.vid_precision_lost ?? 0;
    followerRows += r.follower_rows ?? 0;
    vidRows += r.registry_vid_rows ?? 0;
    for (const c of r.cjk_sites ?? []) cjk.set(c.site, (cjk.get(c.site) ?? 0) + c.rows);
    onProgress?.({ processed: processedAll, remaining: r.remaining ?? [], round });
    // 旧版本函数没有 done 字段：一次就是全部，直接返回
    if (r.done === undefined || r.done) {
      return {
        ...r,
        processed: processedAll,
        missing_sheets: Array.from(new Set(missingAll)),
        vid_precision_lost: vidPrecisionLost,
        follower_rows: followerRows,
        registry_vid_rows: vidRows,
        cjk_sites: Array.from(cjk.entries()).map(([site, rows]) => ({ site, rows })).sort((a, b) => b.rows - a.rows),
      } as SyncCreatorsResult;
    }
    next = r.next ?? { resolve_only: true };
  }
  throw new Error("同步达人登记：分片轮数超过上限仍未完成，请查看 Edge Function 日志");
}

export type BulkJudgmentRow = {
  row_no: number;
  review_key: string;
  /** JUDGE | OVERRIDE_VID | OVERRIDE_CREATOR | IGNORE */
  decision_type: string;
  staff_name: string;
  reason: string;
  note?: string;
  vid?: string;
  country?: string;
  creator_key?: string;
  effective_from?: string;
};

export type BulkJudgmentResult = {
  applied?: number;
  judged?: number;
  override_vid?: number;
  override_creator?: number;
  ignored?: number;
  warnings?: string[];
  /** dry_run 或校验不通过时返回；有值就表示这一批一行都没写 */
  errors?: Array<{ row: number; review_key: string; message: string }>;
  valid?: number;
  checked?: number;
  note?: string;
};

/**
 * Excel 批量回填审查判定。
 * `dryRun=true` 只校验不写 —— 导入前必跑一次：填表错误往往成片出现，写一半比不写更难收拾。
 */
export function bulkJudgment(rows: BulkJudgmentRow[], dryRun = false) {
  return invokeFn<BulkJudgmentResult>(
    "attribution-feishu",
    { action: "bulk-judgment", rows, dry_run: dryRun },
    { timeout: 300000 },
  );
}

export type AttributionLookup = {
  query: string;
  is_vid: boolean;
  total: number;
  limit: number;
  offset: number;
  rows: Array<{
    month: string;
    country: string;
    vid: string;
    account_name: string;
    creative_type: string;
    bucket: string;
    staff: string | null;
    role: string | null;
    match_type: string | null;
    handover_applied: boolean;
    posted_at: string | null;
    rows_count: number;
    gmv_usd: number;
  }>;
  registry: Array<{
    country: string;
    staff_name: string;
    role: string;
    register_date: string | null;
    sample_date: string | null;
    nickname_raw: string;
    handle_raw: string | null;
    vid: string;
    source: string;
    source_sheet: string;
    row_number: number | null;
  }>;
  ownership: Array<{
    country: string;
    key_type: string;
    match_key: string;
    display_name: string | null;
    owner_bd: string;
    first_register_date: string | null;
    owner_last_register_date: string | null;
    transfer_count: number;
  }>;
};

/**
 * 归因查询：一个 VID 或达人名字 → 它每个月归给了谁 + 登记依据 + 当前归属。
 * 走 RPC 返回单个 JSON —— PostgREST 的 1000 行上限对 RETURNS TABLE 会静默截断，这个坑踩过两次。
 */
export function attributionLookup(q: string, limit = 10, offset = 0) {
  return invokeFn<AttributionLookup>(
    "attribution-upload",
    { action: "lookup", q, limit, offset },
    { timeout: 120000 },
  );
}

export type FeishuSheetConfig = {
  id: string;
  config_key: string;
  spreadsheet_label: string;
  spreadsheet_env: string;
  sheet_name: string;
  read_range: string;
  access: "READ" | "READWRITE";
  note: string;
  column_map: Array<{ col: string; field: string; note: string }>;
  enabled: boolean;
  sort_order: number;
  updated_at: string;
  updated_by: string | null;
};

export function feishuAction<T = Record<string, unknown>>(action: string, extra?: Record<string, unknown>) {
  return invokeFn<T>("attribution-feishu", { action, ...(extra ?? {}) }, { timeout: 300000 });
}

/** 重算进度：已判片数 / 待判总键数 / 剩余键数 / 刚判完的站点。 */
export type RefreshProgress = {
  chunks: number;
  total: number;
  remaining: number;
  country: string | null;
};

export const uploadApi = {
  create: (p: { file_name: string; country: string; month: string; note?: string; force?: boolean; replace_existing?: boolean }) =>
    invokeFn<{ upload_id: string }>("attribution-upload", { action: "create", ...p }),
  append: (upload_id: string, rows: ParsedRow[]) =>
    invokeFn<{ inserted: number }>("attribution-upload", { action: "append", upload_id, rows }, { timeout: 120000 }),
  /**
   * 归并入库。大批次（万行级以上）后端会改成分片返回 `{ staged: true, parts }`，
   * 这里接着逐片调用，每一片都是独立的一次请求、独立事务——
   * 单次请求不会再顶到网关超时，中途失败也只丢一片，重来一次即可。
   * 调用方拿到的仍然是 `{ row_count, agg_rows }`，不用关心是不是分了片。
   */
  finalize: async (upload_id: string, onPart?: (done: number, total: number) => void) => {
    type Res = { row_count?: number; agg_rows?: number; staged?: boolean; parts?: number };
    // 网关 150 秒 idle timeout / 502 / 网络瞬断都可能打断某一片。
    // 三步都是幂等的（清理→按片 ON CONFLICT DO NOTHING→收尾重算合计），失败重发同一请求是安全的。
    const call = async <T>(body: Record<string, unknown>): Promise<T> => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await invokeFn<T>("attribution-upload", body, { timeout: 300000 });
        } catch (e) {
          lastErr = e;
          const msg = (e as Error).message ?? "";
          // 汇率缺失、批次不存在这类业务错误立即抛出，不要白等
          const retryable = /504|502|503|timeout|IDLE_TIMEOUT|Failed to fetch|network/i.test(msg);
          if (!retryable || attempt === 2) break;
          await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    };

    const start = await call<Res>({ action: "finalize", upload_id });
    if (!start.staged) return start as { row_count: number; agg_rows?: number };

    const parts = Math.max(1, Number(start.parts ?? 1));
    for (let part = 0; part < parts; part++) {
      onPart?.(part, parts);
      await call<Res>({ action: "finalize", upload_id, stage: "part", parts, part });
    }
    onPart?.(parts, parts);
    return await call<{ row_count: number; agg_rows?: number }>({
      action: "finalize",
      upload_id,
      stage: "mark",
    });
  },

  list: (month?: string) => invokeFn<{ uploads: UploadRec[] }>("attribution-upload", { action: "list", month }),
  get: (p: { upload_id?: string; month?: string; merged?: boolean; detail_for?: DrillFilter }) =>
    invokeFn<{
      summary: AttributionReport;
      uploads?: UploadRec[];
      upload?: UploadRec;
      detail_rows?: DetailRow[];
      last_synced_at?: string | null;
    }>("attribution-upload", { action: "get", ...p }, { timeout: 120000 }),
  remove: (upload_id: string) => invokeFn<{ deleted: number }>("attribution-upload", { action: "delete", upload_id }),
  removeMany: (upload_ids: string[]) =>
    invokeFn<{ deleted: number }>("attribution-upload", { action: "delete", upload_ids }, { timeout: 120000 }),
  removeAll: () =>
    invokeFn<{ deleted: number }>("attribution-upload", { action: "delete", all: true }, { timeout: 120000 }),
};

export const exchangeRateApi = {
  list: () => invokeFn<{ rates: ExchangeRateRec[] }>("attribution-upload", { action: "list_exchange_rates" }),
  save: (p: { currency: string; usd_rate: number; enabled?: boolean }) =>
    invokeFn<{ rate: ExchangeRateRec }>("attribution-upload", { action: "save_exchange_rate", ...p }),
};

export const exportApi = {
  /**
   * 唯一VID汇总。整月二十几万行，服务端一次只回一页（两万行），这里翻页拼完整。
   * 以前是服务端把整月归并行拉进 Edge Function 用 JS 聚合，会被超时/CPU 掐断，
   * 前端只看到「Failed to send a request to the Edge Function」。
   */
  /**
   * 流式读取：每取到一页就交给 onPage 处理，本函数**不累积**。
   * 25 万行如果先攒成对象数组再转表格，等于在浏览器里存两份，后半程会明显卡顿。
   */
  vidSummaryStream: async (month: string, onPage: (page: VidSummaryRow[], got: number) => void) => {
    const PAGE = 20000; // 页大一些，50 次请求降到 13 次；函数返回的是单行 JSON，不受 1000 行上限约束
    type Cursor = { country: string; vid: string; product_id: string } | null;
    type Page = { rows: VidSummaryRow[]; next_cursor: Cursor };
    let cursor: Cursor = null;
    let got = 0;
    for (;;) {
      const r: Page = await invokeFn<Page>(
        "attribution-upload",
        {
          action: "export_vid_summary",
          month,
          limit: PAGE,
          after_country: cursor?.country,
          after_vid: cursor?.vid,
          after_product: cursor?.product_id,
        },
        { timeout: 300000 },
      );
      const page = r.rows ?? [];
      got += page.length;
      onPage(page, got);
      if (page.length < PAGE || !r.next_cursor) break;
      cursor = r.next_cursor;
      // 让出主线程，否则整段下载期间页面完全无响应
      await new Promise((res) => setTimeout(res, 0));
    }
    return got;
  },

  vidSummary: async (month: string, onPage?: (got: number) => void) => {
    const PAGE = 5000;
    type Cursor = { country: string; vid: string; product_id: string } | null;
    type Page = { rows: VidSummaryRow[]; next_cursor: Cursor };
    const rows: VidSummaryRow[] = [];
    let cursor: Cursor = null;
    for (;;) {
      const r: Page = await invokeFn<Page>(
        "attribution-upload",
        {
          action: "export_vid_summary",
          month,
          limit: PAGE,
          after_country: cursor?.country,
          after_vid: cursor?.vid,
          after_product: cursor?.product_id,
        },
        { timeout: 300000 },
      );
      const page = r.rows ?? [];
      rows.push(...page);
      onPage?.(rows.length);
      if (page.length < PAGE || !r.next_cursor) break;
      cursor = r.next_cursor;
    }
    return { rows };
  },

};

/** daily：近 30 天日 GMV（与响应里 days 对齐；站点日报开始前为 null）；account_name = 昵称；handle = 用户名（默认不显示，1206.591）；aliases：其他曾用名；by_month = 未归因 GMV，all_month = 全部 GMV */
export type UnmatchedTrendRow = { country: string; account_name: string; handle?: string | null; aliases?: string[]; total: number; by_month: Record<string, number>; all_month?: Record<string, number>; daily?: Array<number | null> };

/** 站点精确匹配后仍未归因、但名字在建联/别名表里登记过（登记在别的站点）的一行。 */
export type SiteMismatchRow = {
  upload_country: string;
  account_name: string;
  rows: number;
  gmv_usd: number;
  registered: Array<{ bd: string; country: string; source: string }>;
};

export function siteMismatch(month: string) {
  return invokeFn<{ month: string; rows: SiteMismatchRow[] }>(
    "attribution-upload",
    { action: "site_mismatch", month },
    { timeout: 120000 },
  );
}

// ---------- 第二层：归因结果快照 ----------

/** 一次「全站点全人员」归因快照的元数据。 */
export type RunMeta = {
  id: string;
  month: string;
  /** CRON=每晚自动刷新 · MANUAL=页面上手动重算 · UPLOAD=上传完成后刷新 */
  source: string;
  triggered_by: string | null;
  status: "RUNNING" | "READY" | "FAILED";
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

export const snapshotApi = {
  /** 读该月最新快照（秒开）。run=null 表示该月还没跑过快照。 */
  report: (month: string) =>
    invokeFn<{ run: RunMeta | null; summary: AttributionReport | null }>(
      "attribution-upload",
      { action: "report", month },
      { timeout: 60000 },
    ),
  /** 重新计算并生成一条新快照（会比较慢，页面上要给等待提示）。 */
  refresh: (month: string, source = "MANUAL") =>
    invokeFn<{
      months: string[];
      // skipped=true 表示该月没有新数据、直接沿用上一版快照（cron 才会跳过，手动重算永远强制重跑）
      results: Array<{ month: string; ok: boolean; skipped?: boolean; reason?: string; run?: RunMeta; error?: string }>;
    }>("attribution-upload", { action: "refresh", month, source }, { timeout: 600000 }),
  /**
   * 分步驱动整月重算。
   *
   * 服务端一次请求只做一件事（建分片 → 判一片 → 收尾），由这里循环调用。
   * 之所以不能让服务端一口气跑完：Edge Function 有 CPU 配额，整月二十几万个判定键
   * 在一次调用里判完必然 `CPU Time exceeded`，进程被掐断、快照永远停在 RUNNING。
   * 分片是按 (站点, 达人昵称) 切的，同一个达人不会被拆开，所以结果与一次性判定等价。
   *
   * onTick 收到的是「已判片数 / 总键数 / 剩余键数 / 当前站点」，用来在页面上显示真实进度。
   */
  refreshAsync: async (
    month: string,
    source = "MANUAL",
    onTick?: (secs: number, progress?: RefreshProgress) => void,
  ) => {
    const t0 = Date.now();
    const started = await invokeFn<{
      staged?: boolean;
      plans?: Array<{ month: string; run_id?: string; remaining?: number; skipped?: boolean; run?: RunMeta; error?: string }>;
    }>("attribution-upload", { action: "refresh", month, source }, { timeout: 300000 });

    const plan = started.plans?.[0];
    if (plan?.error) throw new Error(plan.error);
    if (plan?.skipped && plan.run) return plan.run;
    const runId = plan?.run_id;
    if (!runId) throw new Error("重算未能启动（没有拿到 run_id）");

    let chunks = 0;
    const total = Number(plan.remaining ?? 0);
    let remaining = total;
    onTick?.(Math.round((Date.now() - t0) / 1000), { chunks: 0, total, remaining, country: null });
    // 上限只是兜底，正常情况下每片必然会让 remaining 下降
    for (let i = 0; i < 500; i++) {
      // 1206.585：单片偶发被网关 / 资源上限打断，等几秒重试（服务端已改成重复提交安全），连续 3 次失败才放弃
      let r: { done?: boolean; remaining?: number; country?: string } = {};
      for (let attempt = 1; ; attempt++) {
        try {
          r = await invokeFn<{ done?: boolean; remaining?: number; country?: string }>(
            "attribution-upload",
            { action: "refresh", month, source, stage: "judge", run_id: runId },
            { timeout: 300000 },
          );
          break;
        } catch (e) {
          if (attempt >= 3) throw new Error(`判定第 ${chunks + 1} 片连续 ${attempt} 次失败：${(e as Error).message}`);
          await new Promise((res) => setTimeout(res, 10000 * attempt));
        }
      }
      chunks++;
      remaining = Number(r.remaining ?? 0);
      onTick?.(Math.round((Date.now() - t0) / 1000), { chunks, total, remaining, country: r.country ?? null });
      if (r.done || remaining === 0) break;
    }

    // 收尾这一步是纯数据库聚合，大月份可能跑上百秒，会撞网关的连接超时——
    // 但服务端通常还在继续跑并把快照写完。所以请求失败不直接判死，改为轮询快照状态，
    // 真的出现了新的 READY 快照就当成功（否则整月白算一遍，用户还看不到结果）。
    const waitForRun = async (limitMs: number): Promise<RunMeta | null> => {
      const until = Date.now() + limitMs;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 5000));
        onTick?.(Math.round((Date.now() - t0) / 1000), { chunks, total, remaining: 0, country: null });
        const { runs } = await snapshotApi.runs(month, 1).catch(() => ({ runs: [] as RunMeta[] }));
        const run = runs?.[0];
        if (run?.id === runId && run.status === "READY") return run;
        if (run?.id === runId && run.status === "FAILED") throw new Error(run.error ?? "重算收尾失败");
      }
      return null;
    };

    try {
      const fin = await invokeFn<{ run?: RunMeta }>(
        "attribution-upload",
        { action: "refresh", month, source, stage: "finish", run_id: runId },
        { timeout: 300000 },
      );
      if (fin.run) return fin.run;
    } catch (e) {
      const late = await waitForRun(5 * 60 * 1000);
      if (late) return late;
      throw e;
    }
    const late = await waitForRun(5 * 60 * 1000);
    if (late) return late;
    throw new Error("重算收尾失败：没有返回快照");
  },
  /** 从快照明细表下钻，不重算。 */
  detail: (p: { run_id?: string; month?: string; detail_for: DrillFilter }) =>
    invokeFn<{ detail_rows: DetailRow[]; run_id?: string }>(
      "attribution-upload",
      { action: "report_detail", ...p },
      { timeout: 120000 },
    ),
  /** 快照历史。 */
  runs: (month?: string, limit = 20) =>
    invokeFn<{ runs: RunMeta[] }>("attribution-upload", { action: "runs", month, limit }, { timeout: 60000 }),
};

// ---------- 数据准备进度面板 ----------

export type RegistryMatrixRow = { staff_name: string; role: string; country: string; vids: number; creators: number };
export type StaffRow = { name: string; role: string; active: boolean; left_date?: string | null };
export type TargetRow = { month: string; staff_name: string; role: string; target_usd: number; note: string | null; sites?: string[] | null; material_target?: number | null };
/** 站点负责时段（起止日都含当天，end_date 空 = 至今） */
export type DutyRow = { staff_name: string; country: string; start_date: string; end_date: string | null };
export type HandoverRow = { country: string; from_bd: string; to_bd: string; handover_date: string; note: string | null };

export const dataPrepApi = {
  registryMatrix: () =>
    invokeFn<{ rows: RegistryMatrixRow[]; staff: StaffRow[] }>(
      "attribution-upload",
      { action: "registry_matrix" },
      { timeout: 120000 },
    ),
  targets: (month?: string) =>
    invokeFn<{ targets: TargetRow[]; duties?: DutyRow[] }>("attribution-upload", { action: "targets", month }, { timeout: 60000 }),
  handovers: () => invokeFn<{ handovers: HandoverRow[] }>("attribution-upload", { action: "handovers" }, { timeout: 60000 }),
};

/** 归因口径自查（attribution-upload → action=diagnose）。 */
export type DiagnoseLayer = {
  /** 判定键数 = 站点 × VID × 达人昵称 × 内容类型 去重后的条数（归因引擎的输入单位） */
  keys: number;
  product_card: number;
  other_type: number;
  vid_keys: number;
  vid_hit: number;
  no_name: number;
  name_hit_same_site: number;
  name_hit_other_site: number;
  name_never_registered: number;
  other_site_samples: Array<{ account_name: string; registered_sites: string[] }>;
};

export type DiagnoseResult = {
  month: string;
  context: {
    vid_count: number;
    ownership_keys: number;
    manual_alias: number;
    vid_alias: number;
    handover_countries: number;
    review_overrides: number;
  };
  upload_countries: string[];
  registry_countries: Array<{ country: string; keys: number }>;
  vid_countries: Array<{ country: string; rows: number }>;
  /** 按站点分组的逐层命中量 */
  sites: Array<{ country: string; raw_rows: number } & DiagnoseLayer>;
  totals: DiagnoseLayer;
  healed?: number;
  hints: string[];
};

/** 金额对账的一行：scope=AGG 归并层 / RUN 快照层。 */
export type ReconcileRow = {
  scope: "AGG" | "RUN";
  creative_type: string;
  bucket: string;
  rows: number;
  keys: number;
  gmv_usd: number;
  gmv_native: number;
  no_rate_rows: number;
};

export type ReconcileResult = {
  month: string;
  run: RunMeta | null;
  rows: ReconcileRow[];
  uploads: Array<{ file_name: string; country: string; row_count: number; total_revenue: number }>;
};

export function reconcileAttribution(month: string) {
  return invokeFn<ReconcileResult>("attribution-upload", { action: "reconcile", month }, { timeout: 120000 });
}

export function diagnoseAttribution(month: string) {
  return invokeFn<DiagnoseResult>("attribution-upload", { action: "diagnose", month }, { timeout: 300000 });
}

/** 达人归因（无素材）明细：所选月份按 站点×达人×同事 汇总 */
export function novidCreators(months: string[]) {
  return invokeFn<{ rows: Array<{ country: string; account_name: string; staff: string; gmv: number; cost: number; orders: number }> }>(
    "attribution-upload",
    { action: "novid_creators", months },
    { timeout: 120000 },
  );
}

/** 服务端每次最多算 90 秒，没算完返回 pending（已算月份已缓存），这里接着调，最多 14 轮（1202.465；1203.471 改 14：首次要逐月预汇总） */
type UnmatchedTrend = { months: string[]; days?: string[]; rows: UnmatchedTrendRow[]; pending?: string[] };
const unmatchedInflight = new Map<string, Promise<UnmatchedTrend>>();
/** 同一月份正在读就共用那一次（1222.725）：多选月份 11 → 11+12 → 12 会连发几次同一个重计算，互相拖慢到全部超时 */
export function unmatchedTrend(month: string): Promise<UnmatchedTrend> {
  const cur = unmatchedInflight.get(month);
  if (cur) return cur;
  const p = fetchUnmatchedTrend(month).finally(() => unmatchedInflight.delete(month));
  unmatchedInflight.set(month, p);
  return p;
}
async function fetchUnmatchedTrend(month: string): Promise<UnmatchedTrend> {
  let noReply = 0;
  for (let round = 0; round < 14; round++) {
    try {
      const r = await invokeFn<UnmatchedTrend>("attribution-upload", { action: "unmatched_trend", month }, { timeout: 120000 });
      if (!r.pending?.length) return r;
    } catch (e) {
      // 前端等满 120 秒断开后，服务端仍会算完并写缓存；隔 15 秒再读多半直接命中（1222.725）
      if (!/Failed to send/i.test((e as Error).message)) throw e;
      if (++noReply > 2) throw new Error("计算超时，稍后重试");
      await new Promise((res) => setTimeout(res, 15000));
    }
  }
  throw new Error("仍在计算，稍后重试");
}

// ---------- 身份层 / 归属区间预演（attribution-identity-build） ----------

export type IdentityMergeSample = {
  site: string;
  current_nickname: string | null;
  current_username: string | null;
  names: string[];
};
export type IdentityDiffSample = {
  country: string;
  creator_key: string;
  display_name: string | null;
  current_owner_bd: string | null;
  stage_owner_bd: string | null;
  diff_kind: string;
};
export type IdentityBuildResult = {
  components?: number;
  components_multi_name?: number;
  components_linked_via_gmv_nickname?: number;
  stages?: number;
  creators_with_multiple_stages?: number;
  identity_conflicts?: number;
  unusable_vids?: number;
  diff_by_kind?: Record<string, number>;
  identity_merge_sample?: IdentityMergeSample[];
  diff_sample?: IdentityDiffSample[];
  note?: string;
};

export function identityBuild(action: "build" | "report", opts?: { country?: string }) {
  return invokeFn<IdentityBuildResult>(
    "attribution-identity-build",
    { action, country: opts?.country },
    { timeout: 300000 },
  );
}


// ---------- 格式化 ----------

/** 金额：取整；|n| < 1 且非 0 时保留 2 位（负责人 2026-12-01 全站规则） */
export const fmtUsd = (n: number | null | undefined) => {
  if (n == null || !isFinite(n)) return "—";
  const a = Math.abs(n);
  return a > 0 && a < 1 ? n.toFixed(2) : Math.round(n).toLocaleString("en-US");
};
export const fmtUsd2 = (n: number | null | undefined) =>
  n == null ? "—" : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
export const fmtPct = (n: number | null | undefined) => (n == null ? "—" : `${(n * 100).toFixed(1)}%`);

export function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

// 上个月（默认查询月份：当月数据通常尚未上传归因）
export function lastMonth(): string {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}

