// 归因体系与飞书的双向同步（5 个 sheet 均在 FEISHU_SPREADSHEET_TOKEN 主表格内，需人工先建）：
//   「归因进度」 A回写时间 B月份 C姓名/桶 D角色 E归因GMV F消耗 G订单 H目标USD I进度% J VID匹配GMV K 昵称/别名GMV L 未归因参考 M 备注
//   「归因审查」 A审查ID B类型 C主体 D候选BD E默认处理 F证据摘要 G首次发现 H最近发现 I状态 J人工判定BD(人工填) K人工备注(人工填) L采纳标记(系统)
//   「GMV目标」  A月份 B姓名 C角色(BD/剪辑) D目标USD E备注 —— 人工维护，系统只读
//   「站点交接」 A国家 B原BD C新BD D交接日期 E备注 —— 人工维护，系统只读
//   「达人归因表」A类型 B名称 C归一化键 D国家 E当前BD F最后登记日期 G转移/证据 H交接提示 —— 系统覆盖写
// Body: { action: 'write-progress'|'write-reviews'|'read-judgments'|'submit-judgment'|'sync-targets'|'sync-handovers'|'write-ownership'|'list-reviews', month? }
//   list-reviews 仅读数据库（前端审查面板用），不访问飞书。
//   sync-targets / sync-handovers 每晚由 pg_cron 经 /api/public/hooks/feishu-sync-cron 自动各跑一次（带 x-cron-key 免口令）；
//     其余 action 只能带管理口令人工触发。
//   bulk-judgment { rows: [...], dry_run? } → Excel 批量回填（导出审查表 → 线下填 → 传回来）。
//     每行的 decision_type 决定写进哪张表，这是「人工判定」与「人工覆盖」的分界：
//       · JUDGE            普通人工判定：写 attribution_review.manual_bd（昵称类顺带写 creator_alias MANUAL），
//                          仍然在归因瀑布的原位置生效，会被更高优先级的规则盖掉
//       · OVERRIDE_VID     人工覆盖（VID 级）：写 attribution_manual_rules，**优先级最高**，永久有效可停用
//       · OVERRIDE_CREATOR 人工覆盖（达人级）：写 attribution_manual_decisions，从 effective_from 起建立一个归属阶段
//       · IGNORE           只把审查项标成已处理，不改任何归属
//     批量动作不回写飞书（几百行逐行写必然超时），判定结果以数据库为准。
//   submit-judgment { review_key, manual_bd, manual_note? } → 网页端直接判定：立即写 attribution_review（+ 昵称类型顺带写
//     creator_alias source=MANUAL），并尽力把同一条判定同步进飞书「归因审查」表对应行（J/K/L，找不到该行则连同判定一起补一行）；
//     飞书同步失败不影响数据库判定已生效，只在返回里带 mirror_warning。
import { isAuthOnlyStaff } from "../_shared/authOnly.ts";
import {
  corsHeaders,
  getSpreadsheetToken,
  getTenantAccessToken,
  listSheets,
  readRange,
  writeValues,
} from "../_shared/feishu.ts";
import { admin, verifyPasscode } from "../_shared/auth.ts";
import { cronAuthed } from "../_shared/cron.ts";
import { cellText, parseDate } from "../_shared/cells.ts";
import { configuredSheetName, loadSheetConfig, makeSheetResolver, normTitle, staffSheetName } from "../_shared/sheetConfig.ts";
import { type SheetRename, renameSourceSheets } from "../_shared/sheetRename.ts";
import { normalizeName, splitIdentityKey, whitelistKey, type WhitelistDim } from "../_shared/attribution.ts";
import { buildMonthlyReport, previewWhitelistRule } from "../_shared/attribution-report.ts";
import { naturalKey, parseWlSheet, toSheetCells, WL_HEADER, type WlRow } from "../_shared/whitelist-sheet.ts";

/** cron 身份只放行这两个动作：纯读飞书配置表 + 写自己库，任何回写飞书的 action 仍必须带管理口令。 */
const CRON_ACTIONS = new Set(["sync-targets", "sync-handovers", "sync-whitelist"]);
const SHEET_WHITELIST = "\u4eba\u5de5\u5f52\u56e0\u610f\u89c1"; // 人工归因意见

/**
 * 站点交接表「原BD」列里表示「没有前任」的写法。命中这些值的行是初始分配而非交接，
 * 不入 site_handovers（V3 计划 §7.2），站点归属统一由 staff_site_permissions 维护。
 * normalizeName 已把 '-' / 'N/A' / 'none' 之类归一成空串，所以这里只需要再补汉字写法。
 */
const NO_FROM_BD = new Set(["", "\u65e0", "\u7121"]);

const SHEET_PROGRESS = "\u7ee9\u6548\u7edf\u8ba1\u8bb0\u5f55";
const SHEET_REVIEWS = "\u5f52\u56e0\u5ba1\u67e5";
const SHEET_CONFIG = "\u7ee9\u6548\u914d\u7f6e\u8868";

/**
 * 「绩效配置表」（GMV 目标 A:F / 站点交接 H:L）在**另一个**飞书表格里，不是主表格。
 * 可用 secret FEISHU_PERF_SPREADSHEET_TOKEN 覆盖（填 token 或整条 sheets 链接都行）。
 */
// 2026-12-01 起绩效配置表迁到「BD剪辑奖金表测算」表格（与「人工归因意见」同表格）。
// 旧 wiki 表格（WOVdw1… / obj MW6Gs…）的 secret 值直接忽略，免得 secret 没改时静默读旧表。
const PERF_SPREADSHEET_DEFAULT = "WBFEsGC5PhM1e8tggr6crXy0nXb";
const PERF_SPREADSHEET_RETIRED = ["WOVdw1QOSiW4iVk1bYoclPEDnRe", "MW6GsCj6UhAjWxtGigTcCZpDnSe"];
function perfSpreadsheetToken(): string {
  const raw = (Deno.env.get("FEISHU_PERF_SPREADSHEET_TOKEN") ?? "").trim();
  if (PERF_SPREADSHEET_RETIRED.some((t) => raw.includes(t))) return PERF_SPREADSHEET_DEFAULT;
  const m = raw.match(/\/sheets\/([A-Za-z0-9]+)/);
  return (m?.[1] ?? raw) || PERF_SPREADSHEET_DEFAULT;
}
const SHEET_OWNERSHIP = "\u5f52\u56e0\u8bb0\u5f55";
const PERF_SPREADSHEET_LABEL = "BD\u526a\u8f91\u5956\u91d1\u8868\u6d4b\u7b97"; // BD剪辑奖金表测算
/** 达人归因表表头（A:K），每次更新覆盖第 1 行 */
const OWNERSHIP_HEADER = ["类型", "名称", "归一化键", "站点", "当前BD", "首次登记", "当前BD最后登记", "保护期至", "结论", "判定过程（90 天保护期，按登记日期）", "站点交接"];
/** 归因审查表头（A:L），sheet 新建为空时写入第 1 行 */
const REVIEWS_HEADER = ["审查ID", "类型", "主体", "候选同事", "默认处理", "证据摘要", "首次发现", "最近发现", "状态", "人工判定BD", "人工备注", "采纳标记"];
/** 归档 sheet 的默认名，与 attribution-sync-creators 一致；实际用哪个名字由配置表 ARCHIVE 行决定。 */
const SHEET_ARCHIVE_DEFAULT = "\u6388\u6743\u8bb0\u5f55";

const TYPE_LABELS: Record<string, string> = {
  VID_DUAL_SOURCE: "VID双登记",
  ALIAS_VOTE_CONFLICT: "别名冲突",
  PROTECTION_GRAB: "保护期抢注",
  KEYTYPE_CONFLICT: "昵称/用户名冲突",
  HANDOVER_BOUNDARY: "交接边界提示",
  WHITELIST_CONFLICT: "白名单冲突",
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Excel 批量回填的一行（列名与导出模板一一对应）。 */
type BulkRow = {
  row_no?: number;
  review_key?: string;
  decision_type?: string;
  staff_name?: string;
  reason?: string;
  note?: string;
  vid?: string;
  country?: string;
  creator_key?: string;
  effective_from?: string;
};

/** 从 ReviewItem.detail 里提炼「候选人」摘要文本，write-reviews 与 submit-judgment 共用。 */
const ROLE_CN: Record<string, string> = { BD: "BD", EDITOR: "剪辑" };
const tagBd = (name: unknown, role = "BD") => `${String(name ?? "")}【${ROLE_CN[role] ?? role}】`;
/** YY-MM-DD：证据常跨年，只写月日会看不出先后 */
const mmdd = (d: unknown) => (typeof d === "string" && d.length >= 10 ? d.slice(2, 10) : "无日期");
const uniq = (xs: string[]) => Array.from(new Set(xs.filter((x) => x && !x.startsWith("【"))));

/** 候选同事：姓名【BD】、姓名【剪辑】 */
function candidatesSummary(detail: unknown): string {
  const d = (detail ?? {}) as Record<string, unknown>;
  if (Array.isArray(d.candidates)) {
    return uniq((d.candidates as Array<{ staff?: string; role?: string }>).map((c) => tagBd(c.staff, c.role ?? "BD"))).join("、");
  }
  if (Array.isArray(d.votes)) {
    return uniq((d.votes as Array<{ bd?: string }>).map((v) => tagBd(v.bd))).join("、");
  }
  if (Array.isArray(d.grabs)) {
    return uniq([tagBd(d.owner), ...(d.grabs as Array<{ bd?: string }>).map((g) => tagBd(g.bd))]).join("、");
  }
  if (d.nicknameOwner || d.handleOwner) return uniq([tagBd(d.nicknameOwner), tagBd(d.handleOwner)]).join("、");
  if (d.vidEvidence || d.registryOwner) {
    return uniq([tagBd((d.vidEvidence as { bd?: string } | undefined)?.bd), tagBd(d.registryOwner)]).join("、");
  }
  if (d.newVote || d.existingBd) {
    return uniq([tagBd((d.newVote as { bd?: string } | undefined)?.bd), tagBd(d.existingBd)]).join("、");
  }
  return "";
}

type VoteEv = { bd?: string; count?: number; eligible?: boolean; evidence?: Array<{ date?: string | null; siteOwner?: boolean }> };
/** 一方的 VID 证据：「湘红 8 条 VID（10-13～11-20，非站点负责人）」 */
function voteText(v: VoteEv | undefined): string {
  if (!v?.bd) return "";
  const ds = (v.evidence ?? []).map((e) => e.date).filter((x): x is string => !!x).sort();
  const range = ds.length ? (ds[0] === ds[ds.length - 1] ? mmdd(ds[0]) : `${mmdd(ds[0])}～${mmdd(ds[ds.length - 1])}`) : "";
  const own = v.eligible === undefined ? "" : v.eligible ? "站点负责人" : "非站点负责人";
  const tail = [range, own].filter(Boolean).join("，");
  return `${v.bd} ${v.count ?? 0} 条 VID${tail ? `（${tail}）` : ""}`;
}

/** 证据摘要：一句话说清「谁、哪天、凭什么、规则怎么判」，取代原 JSON */
function evidenceSummary(type: string, detail: unknown): string {
  const d = (detail ?? {}) as Record<string, unknown>;
  const site = String(d.site ?? d.country ?? "");
  const pre = site ? `${site} · ` : "";
  const chosen = d.chosen ? String(d.chosen) : "";
  if (type === "VID_DUAL_SOURCE") {
    const cands = (d.candidates as Array<{ staff?: string; role?: string; registerDate?: string | null }> | undefined) ?? [];
    type Ev = { staff?: string; siteOwner?: boolean; actions?: number; firstAction?: string | null; lastAction?: string | null };
    const at = new Map(((d.atRegistration as Ev[] | undefined) ?? []).map((x) => [x.staff, x]));
    const who = cands.map((c) => {
      const e = at.get(c.staff);
      const so = e?.siteOwner;
      // 1204 起带该同事对这个达人的历史动作（发样/登记）次数与首末日期，辅助人工判
      const hist = e?.actions === undefined ? "" : e.actions ? `，历史动作 ${e.actions} 次 ${mmdd(e.firstAction ?? "")}~${mmdd(e.lastAction ?? "")}` : "，无历史动作";
      return `${tagBd(c.staff, c.role ?? "BD")} ${c.registerDate ? `${mmdd(c.registerDate)} 登记` : "登记无日期"}${so === undefined ? "" : so ? "（当天站点负责人" : "（当天非站点负责人"}${so === undefined ? "" : `${hist}）`}`;
    }).join("、");
    const owners = Array.isArray(d.siteOwners) && (d.siteOwners as string[]).length ? `站点负责人：${(d.siteOwners as string[]).join("、")}` : "";
    const rule = d.rule === "OWNER_AT_REGISTRATION" ? `按规则归 ${chosen}（登记当天是站点负责人）`
      : d.rule === "NEWEST_IS_SITE_OWNER" ? `按规则归 ${chosen}（最新登记且为站点负责人）`
      : d.rule === "ONE_SITE_OWNER" ? `按规则归 ${chosen}（登记时只有他负责该站点）`
      : d.rule === "EARLIEST_SITE_OWNER" ? `按规则归 ${chosen}（都是站点负责人，按最早登记）`
      : d.rule === "EARLIEST" ? `按规则归 ${chosen}（都不是站点负责人，按最早登记）`
      : d.rule === "EDITORS_ONLY" ? "都是剪辑登记，按默认（走达人路径）"
      : d.rule === "MANUAL_IGNORED" ? "人工已判忽略（走达人路径）"
      : d.rule === "MANUAL_REQUIRED" ? "规则判不了（同日登记 / 没有登记日期 / BD 与剪辑混合），人工判"
      : d.rule === "UNRESOLVED" ? (cands.every((c) => c.role === "EDITOR") ? "都是剪辑、无站点负责人可依，规则无法判定" : "规则无法判定")
      : chosen ? `归 ${chosen}` : "";
    return `${pre}同一 VID：${who}${owners ? ` · ${owners}` : ""}${rule ? ` → ${rule}` : ""}`;
  }
  if (type === "ALIAS_VOTE_CONFLICT") {
    if (d.kind === "multi_bd") {
      const votes = ((d.votes as VoteEv[] | undefined) ?? []).map(voteText).filter(Boolean).join("、");
      const reg = d.registryOwner ? ` · 建联表归 ${d.registryOwner}` : "";
      const rule = d.rule === "REGISTRY" ? `按建联表归 ${d.registryOwner}`
        : d.rule === "OWNER_TIMELINE" ? `${((d.segments as Array<{ bd: string; from: string }> | undefined) ?? []).map((x) => (x.from ? `${mmdd(x.from)} 起 ${x.bd}` : x.bd)).join(" → ") || `归 ${chosen}`}（先登记者 90 天保护期，离职或不再负责即失效）`
        : d.rule === "MULTI_SITE_OWNER" ? "多人登记时都是站点负责人，规则无法判定"
        : chosen ? `归 ${chosen}` : "";
      return `${pre}该昵称的素材分别登记在：${votes}${reg}${rule ? ` → ${rule}` : ""}`;
    }
    if (d.kind === "vs_registry") {
      return `${pre}素材证据：${voteText(d.vidEvidence as VoteEv)} · 建联表归 ${d.registryOwner ?? ""} → 以建联表为准`;
    }
    if (d.kind === "vs_existing_alias") {
      return `${pre}新证据：${voteText(d.newVote as VoteEv)} · 已有别名归 ${d.existingBd ?? ""} → 维持已有`;
    }
  }
  if (type === "PROTECTION_GRAB") {
    const last = typeof d.ownerLastDate === "string" ? d.ownerLastDate : "";
    const until = last ? new Date(Date.parse(`${last}T00:00:00Z`) + 89 * 86400000).toISOString().slice(2, 10) : "";
    const by = new Map<string, string[]>();
    for (const g of (d.grabs as Array<{ bd?: string; date?: string | null }> | undefined) ?? []) {
      const k = g.bd ?? "";
      by.set(k, [...(by.get(k) ?? []), mmdd(g.date)]);
    }
    const grabs = Array.from(by).map(([bd, ds]) => `${bd} ${Array.from(new Set(ds)).join("、")} 登记 ${ds.length} 行`).join("；");
    return `归属 ${d.owner ?? ""}（最后登记 ${mmdd(last)}，保护至 ${until || "—"}） · ${grabs} → 保护期内无效，维持 ${d.owner ?? ""}`;
  }
  if (type === "KEYTYPE_CONFLICT") {
    const span = (a: unknown, b: unknown) => (a && b && a !== b ? `${mmdd(a)}～${mmdd(b)}` : mmdd(a ?? b));
    return `${pre}昵称归 ${d.nicknameOwner ?? ""}（${span(d.nicknameFirstDate, d.nicknameLastDate)}） · 用户名归 ${d.handleOwner ?? ""}（${span(d.handleFirstDate, d.handleLastDate)}）`;
  }
  return JSON.stringify(detail ?? {}).slice(0, 300);
}

const NICKNAME_REVIEW_TYPES = new Set(["ALIAS_VOTE_CONFLICT", "PROTECTION_GRAB", "KEYTYPE_CONFLICT"]);

/**
 * 落地一条人工判定：昵称类审查项（ALIAS:{country}{norm} 形式的 review_key）额外写一条
 * creator_alias(source=MANUAL) 记录，永久生效且不会被自动推断覆盖；随后更新 attribution_review。
 * 注：PROTECTION_GRAB 的 review_key（GRAB:{keyType}:{matchKey}）不含国家，暂无法反解出 country，
 * 这种情况下只记录判定到 attribution_review，不写 creator_alias（与此前 Feishu 回填逻辑行为一致）。
 */
async function applyJudgment(
  db: ReturnType<typeof admin>,
  review: { review_key: string; review_type: string; subject: string },
  bd: string,
  note: string,
  decidedBy: string,
  actor: { name: string; isAdmin: boolean },
): Promise<{ warning?: string; skipped?: boolean }> {
  const ignore = bd === "忽略" || bd === "不处理" || !bd;
  let warning: string | undefined;
  // 非管理员不能把达人判给自己（防止自判抢业绩）；跳过不落库，交给管理员判定。
  if (!ignore && !actor.isAdmin && normalizeName(bd) === normalizeName(actor.name)) {
    return { warning: `「${review.subject}」判给了操作人本人（${bd}），非管理员不能自判，已跳过`, skipped: true };
  }
  if (!ignore) {
    const { data: staffRows } = await db.from("staff_sheets").select("name").eq("name", bd).limit(1);
    if (!staffRows?.length) warning = `人工判定「${bd}」不在人员表中（仍已生效，请确认姓名拼写）`;
  }
  if (!ignore && NICKNAME_REVIEW_TYPES.has(review.review_type)) {
    const aliasNorm = normalizeName(review.subject);
    const scoped = review.review_key.startsWith("ALIAS:") ? review.review_key.slice("ALIAS:".length) : "";
    const { country } = splitIdentityKey(scoped);
    if (aliasNorm && country) {
      const { error } = await db.from("creator_alias").upsert(
        {
          alias_norm: aliasNorm,
          alias_display: review.subject,
          country,
          bd_name: bd,
          source: "MANUAL",
          decided_by: decidedBy,
          evidence: { review_key: review.review_key, note },
        },
        { onConflict: "country,alias_norm,source" },
      );
      if (error) throw new Error(error.message);
    }
  }
  const { error } = await db
    .from("attribution_review")
    .update({ manual_bd: ignore ? null : bd, manual_note: note || null, status: "RESOLVED" })
    .eq("review_key", review.review_key);
  if (error) throw new Error(error.message);
  return { warning };
}

function nowCn(): string {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 16);
}

function normMonth(raw: string): string | null {
  const s = raw.trim();
  let m = s.match(/^(\d{4})[-/.年]?(\d{1,2})月?$/);
  if (!m) {
    m = s.match(/^(\d{4})(\d{2})$/);
  }
  if (!m) return null;
  const mo = parseInt(m[2], 10);
  if (mo < 1 || mo > 12) return null;
  return `${m[1]}-${String(mo).padStart(2, "0")}`;
}

/** sheet 第 1 行为空（新建的 sheet）时写入表头；已有表头不动 */
async function ensureHeader(token: string, ss: string, sid: string, header: string[]) {
  const first = await readRange(token, ss, `${sid}!A1:A1`);
  if (cellText((first[0] ?? [])[0])) return;
  const end = String.fromCharCode(64 + header.length);
  await writeValues(token, ss, [{ range: `${sid}!A1:${end}1`, values: [header] }]);
}

async function nextRow(token: string, ss: string, sid: string): Promise<number> {
  const col = await readRange(token, ss, `${sid}!A1:A`);
  return col.length + 1;
}

async function writeRowsAt(
  token: string,
  ss: string,
  sid: string,
  startRow: number,
  endColLetter: string,
  rows: unknown[][],
  chunk = 300,
) {
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const from = startRow + i;
    const to = from + part.length - 1;
    await writeValues(token, ss, [{ range: `${sid}!A${from}:${endColLetter}${to}`, values: part }]);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    // cron 免口令：pg_cron 经服务端路由 /api/public/hooks/feishu-sync-cron 带上 x-cron-key（vault secret）。
    // 只放行 CRON_ACTIONS 里的两个同步动作；回写飞书 / 人工判定类 action 一律仍走口令校验。
    const isCron = await cronAuthed(req);
    const body = (await req.json()) as {
      action?: string;
      month?: string;
      review_key?: string;
      manual_bd?: string;
      manual_note?: string;
      rows?: BulkRow[];
      dry_run?: boolean;
      configs?: Array<Record<string, unknown>>;
      /** whitelist-save：要改/删的原行自然键（新增不传）与新值（删除传 null） */
      wl_key?: string;
      wl_row?: Partial<WlRow> | null;
      allow_empty?: boolean;
    };
    const action = (body.action ?? "").trim();
    if (isCron && !CRON_ACTIONS.has(action)) throw new Error("cron 只允许调用 sync-targets / sync-handovers / sync-whitelist");
    const account = isCron
      ? { id: "cron", name: "cron", isAdmin: true, tabs: [] }
      : await verifyPasscode(req, "gmv-attribution-admin");
    const db = admin();

    // 仅查库的 action 不访问飞书
    if (action === "whitelist-list") {
      const { data, error } = await db
        .from("attribution_whitelist")
        .select("id, dim, match_value, match_key, country, action, staff_name, month_from, month_to, enabled, reason, created_by, updated_by, updated_at")
        .order("updated_at", { ascending: false });
      if (error) throw new Error(error.message);
      const { data: st } = await db.from("gmv_max_sync_state").select("note, last_synced_at").eq("id", "attribution_whitelist").maybeSingle();
      return json({ rows: data ?? [], last_sync: st ?? null, sheet_url: `https://lnihysziqd.feishu.cn/sheets/${perfSpreadsheetToken()}` });
    }

    // 白名单预览命中（1204）：按当前填写的一条规则（可未保存）扫最近 3 个月已入库广告数据，只读库
    if (action === "whitelist-preview") {
      const w = body.wl_row ?? {};
      const dim = (w.dim ?? "VID") as WhitelistDim;
      const key = whitelistKey(dim, String(w.match_value ?? ""));
      if (!key) throw new Error("值为空");
      const preview = await previewWhitelistRule(db, {
        dim,
        match_key: key,
        country: String(w.country ?? "").trim().toUpperCase(),
        action: String(w.action ?? "EXCLUDE"),
        staff_name: String(w.staff_name ?? "") || "任何人",
      });
      return json(preview);
    }

    // 月度进度「数据就绪度」的圆点：每晚 23:00 飞书同步的最近一次结果 + 该月最近一次回写飞书进度（1203.539）
    if (action === "sync-status") {
      const month = (body.month ?? "").trim();
      const ids = ["feishu_nightly_sync", ...(/^\d{4}-\d{2}$/.test(month) ? [`attribution_progress:${month}`] : [])];
      const { data, error } = await db.from("gmv_max_sync_state").select("id, note, last_synced_at").in("id", ids);
      if (error) throw new Error(error.message);
      const get = (id: string) => (data ?? []).find((r) => r.id === id) ?? null;
      return json({ nightly: get("feishu_nightly_sync"), progress: month ? get(`attribution_progress:${month}`) : null });
    }

    if (action === "list-reviews") {
      // 不设上限：审查项常年几百上千条，截断会让人以为「只有这些」而漏判。
      // 分页在前端做（每页 10 条），这里一次把全量取回。
      const PAGE = 1000;
      const reviews: unknown[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db
          .from("attribution_review")
          .select("review_key, review_type, subject, detail, default_resolution, manual_bd, manual_note, status, first_seen_at, last_seen_at, updated_at")
          .order("status", { ascending: true }) // OPEN 在前（字母序 OPEN < RESOLVED）
          .order("last_seen_at", { ascending: false })
          .order("review_key") // 翻页稳定：前两个排序键都可能有大量并列值
          .range(from, from + PAGE - 1);
        if (error) throw new Error(error.message);
        const page = data ?? [];
        reviews.push(...page);
        if (page.length < PAGE) break;
      }
      return json({ reviews });
    }

    // ---------- 飞书表名配置（设置 → 飞书表名称）----------
    // 纯读写自己库，不碰飞书，所以放在取飞书 token 之前。
    if (action === "list-sheet-config") {
      const { data, error } = await db
        .from("feishu_sheet_config")
        .select("id, config_key, spreadsheet_label, spreadsheet_env, sheet_name, read_range, access, note, column_map, enabled, sort_order, updated_at, updated_by")
        // 按飞书表格名分组、组内按 sort_order：同一个表格的 sheet 要挨在一起，
        // 否则「这个表格到底被读了几处」得靠人在列表里自己挑。留空名称（还没提供的表）排最后。
        .order("spreadsheet_label", { ascending: true })
        .order("sort_order", { ascending: true })
        .order("config_key", { ascending: true });
      if (error) throw new Error(error.message);
      return json({ configs: data ?? [] });
    }

    if (action === "save-sheet-config") {
      const rows = Array.isArray(body.configs) ? body.configs : [];
      if (!rows.length) throw new Error("没有要保存的配置");

      // 改 sheet 名之前，先把改动前每个同事实际读的是哪张 sheet 记下来：
      // 改完模板就算不出旧名字了，而库里那批数据还挂在旧名字下面。
      // 不迁移的话旧行会和新行并存，归属解析当成两次独立建联去算保护期 —— 数字照出、不报错。
      const cfgBefore = await loadSheetConfig(db);
      const { data: staffBefore } = await db
        .from("staff_sheets")
        .select("id, name, sheet_name, role");
      const staffList = (staffBefore ?? []) as Array<{ id: string; name: string; sheet_name: string | null; role: string | null }>;
      const effective = (cfg: typeof cfgBefore, r: { name: string; sheet_name: string | null; role: string | null }) =>
        staffSheetName(cfg, (r.role ?? "BD") === "EDITOR" ? "EDITOR" : "JIANLIAN", r.name, r.sheet_name ?? "").name;
      const archiveBefore = configuredSheetName(cfgBefore, "ARCHIVE", SHEET_ARCHIVE_DEFAULT);
      const staffSheetBefore = new Map(staffList.map((r) => [r.id, effective(cfgBefore, r)]));

      let saved = 0;
      for (const raw of rows as Array<Record<string, unknown>>) {
        const key = String(raw.config_key ?? "").trim();
        if (!key) throw new Error("config_key 必填");
        // sheet 名允许留空 = 这张表还没提供给系统。留空的行强制停用：
        // 空名字去精确匹配只会匹配到「没有这张 sheet」然后报错，不如根本不参与。
        const sheetName = String(raw.sheet_name ?? "").trim();
        const label = String(raw.spreadsheet_label ?? "").trim();
        const enabled = !!sheetName && !!label && raw.enabled !== false;
        const { error } = await db
          .from("feishu_sheet_config")
          .update({
            spreadsheet_label: label,
            sheet_name: sheetName,
            // read_range 不在可改字段里：读取范围写死在解析代码里，
            // 改这里不会改变实际读取行为，只会让配置表说的和系统做的不一致。
            note: String(raw.note ?? "").trim(),
            enabled,
            updated_by: account.name,
          })
          .eq("config_key", key);
        if (error) throw new Error(`${key}: ${error.message}`);
        saved++;
      }

      // 保存之后重新算一遍实际 sheet 名，变了的就把库里的数据一起改名（不删、不留孤儿）。
      const cfgAfter = await loadSheetConfig(db);
      const renames: SheetRename[] = [];
      const archiveAfter = configuredSheetName(cfgAfter, "ARCHIVE", SHEET_ARCHIVE_DEFAULT);
      if (archiveBefore && archiveAfter && archiveBefore !== archiveAfter) {
        renames.push({ from: archiveBefore, to: archiveAfter });
      }
      for (const r of staffList) {
        const from = staffSheetBefore.get(r.id) ?? "";
        const to = effective(cfgAfter, r);
        if (from && to && from !== to) renames.push({ from, to });
      }
      const renamed = renames.length ? await renameSourceSheets(db, renames) : [];

      return json({ saved, renamed });
    }

    // 判定下拉要用的人员名单（含离职：历史冲突可能要判给已离职的同事）
    if (action === "list-staff") {
      const { data, error } = await db
        .from("staff_sheets")
        .select("name, role, active")
        .order("sort_order", { ascending: true })
        .order("name", { ascending: true });
      if (error) throw new Error(error.message);
      const seen = new Set<string>();
      const staff: Array<{ name: string; role: string; active: boolean }> = [];
      for (const r of (data ?? []) as Array<{ name: string; role: string; active: boolean }>) {
        // 同一个人可能有 BD 与 EDITOR 两行（阿南），下拉里只出现一次
        if (seen.has(r.name) || isAuthOnlyStaff(r.name)) continue;
        seen.add(r.name);
        staff.push({ name: r.name, role: r.role, active: !!r.active });
      }
      return json({ staff });
    }

    // ---------- Excel 批量回填判定 / 覆盖 ----------
    // 放在取飞书 token 之前：这个动作只写数据库，不该因为飞书挂了就判不了，也不该白等一次鉴权往返。
    if (action === "bulk-judgment") {
      const rows = Array.isArray(body.rows) ? (body.rows as BulkRow[]) : [];
      const dryRun = !!body.dry_run;
      if (!rows.length) throw new Error("没有可提交的行");
      if (rows.length > 2000) throw new Error(`一次最多提交 2000 行，本次 ${rows.length} 行，请拆分`);

      // 人员表只读一次：姓名写错是最常见的填表错误，必须当场拦下，
      // 否则会写进一条永远匹配不上任何同事的归属规则。
      const { data: staffRows, error: staffErr } = await db.from("staff_sheets").select("name, role");
      if (staffErr) throw new Error(staffErr.message);
      const staffByName = new Map(
        ((staffRows ?? []) as Array<{ name: string; role: string }>).map((s) => [s.name.trim(), s.role]),
      );

      const errors: Array<{ row: number; review_key: string; message: string }> = [];
      const ok: Array<{ idx: number; r: BulkRow; type: string }> = [];
      rows.forEach((raw, i) => {
        const rowNo = Number(raw.row_no ?? i + 2);
        const key = (raw.review_key ?? "").trim();
        const type = (raw.decision_type ?? "").trim().toUpperCase();
        const staff = (raw.staff_name ?? "").trim();
        const fail = (m: string) => errors.push({ row: rowNo, review_key: key, message: m });
        if (!key) return fail("缺 review_key");
        if (!["JUDGE", "OVERRIDE_VID", "OVERRIDE_CREATOR", "IGNORE"].includes(type)) {
          return fail(`判定类型「${raw.decision_type ?? ""}」无法识别，只能是 JUDGE / OVERRIDE_VID / OVERRIDE_CREATOR / IGNORE`);
        }
        if (type !== "IGNORE") {
          if (!staff) return fail("归因同事必填");
          if (!staffByName.has(staff)) return fail(`「${staff}」不在人员表中，请检查姓名拼写`);
        }
        if (type === "OVERRIDE_VID" && !/^\d{15,20}$/.test((raw.vid ?? "").trim())) {
          return fail("VID 级覆盖必须填写 15–20 位的 VID");
        }
        if (type === "OVERRIDE_CREATOR" && (!(raw.country ?? "").trim() || !(raw.creator_key ?? "").trim())) {
          return fail("达人级覆盖必须同时填写站点与达人昵称");
        }
        if (!(raw.reason ?? "").trim()) return fail("原因必填（便于以后复核这条人工决定）");
        ok.push({ idx: i, r: raw, type });
      });

      if (dryRun || errors.length) {
        return json({
          dry_run: true,
          applied: 0,
          checked: rows.length,
          valid: ok.length,
          errors,
          // 有错就整批不写：填表错误往往成片出现，写一半更难收拾
          note: errors.length ? "存在无法识别的行，本次未写入任何数据，请修正后重新上传" : "校验通过，可以提交",
        });
      }

      let judged = 0;
      let overrideVid = 0;
      let overrideCreator = 0;
      let ignored = 0;
      const warnings: string[] = [];

      for (const item of ok) {
        const raw = item.r;
        const key = (raw.review_key ?? "").trim();
        const staff = (raw.staff_name ?? "").trim();
        const reason = (raw.reason ?? "").trim();
        const note = [reason, (raw.note ?? "").trim()].filter(Boolean).join(" | ");

        const { data: rv } = await db
          .from("attribution_review")
          .select("review_key, review_type, subject")
          .eq("review_key", key)
          .maybeSingle();
        if (!rv) {
          warnings.push(`审查项 ${key} 不存在（可能已被重跑覆盖），该行跳过`);
          continue;
        }
        const review = rv as { review_key: string; review_type: string; subject: string };

        if (item.type === "JUDGE") {
          const res = await applyJudgment(db, review, staff, note, account.name, account);
          if (res.warning) warnings.push(res.warning);
          if (!res.skipped) judged++;
        } else if (item.type === "IGNORE") {
          const { error } = await db
            .from("attribution_review")
            .update({ manual_bd: null, manual_note: note || null, status: "RESOLVED" })
            .eq("review_key", key);
          if (error) throw new Error(error.message);
          ignored++;
        } else if (item.type === "OVERRIDE_VID") {
          const { error } = await db.from("attribution_manual_rules").upsert(
            {
              vid: (raw.vid ?? "").trim(),
              staff_name: staff,
              role: staffByName.get(staff) === "EDITOR" ? "EDITOR" : "BD",
              enabled: true,
              reason,
              created_by: account.name,
            },
            { onConflict: "vid" },
          );
          if (error) throw new Error(`写入 VID 覆盖规则失败：${error.message}`);
          const { error: e2 } = await db
            .from("attribution_review")
            .update({ manual_bd: staff, manual_note: `[VID覆盖] ${note}`, status: "RESOLVED" })
            .eq("review_key", key);
          if (e2) throw new Error(e2.message);
          overrideVid++;
        } else {
          const from = (raw.effective_from ?? "").trim() || "2000-01-01";
          const { error } = await db.from("attribution_manual_decisions").upsert(
            {
              country: (raw.country ?? "").trim().toUpperCase(),
              creator_key: (raw.creator_key ?? "").trim(),
              decision: "ASSIGN",
              staff_name: staff,
              effective_from: from,
              scope: "CREATOR",
              enabled: true,
              reason,
              created_by: account.name,
            },
            { onConflict: "country,creator_key,effective_from,decision" },
          );
          if (error) throw new Error(`写入达人覆盖判定失败：${error.message}`);
          const { error: e2 } = await db
            .from("attribution_review")
            .update({ manual_bd: staff, manual_note: `[达人覆盖] ${note}`, status: "RESOLVED" })
            .eq("review_key", key);
          if (e2) throw new Error(e2.message);
          overrideCreator++;
        }
      }

      return json({
        applied: judged + overrideVid + overrideCreator + ignored,
        judged,
        override_vid: overrideVid,
        override_creator: overrideCreator,
        ignored,
        warnings,
        note: "批量判定只写数据库、不回写飞书。人工覆盖要等阶段 3 引擎接入后才会在归因中生效；人工判定立即生效。",
      });
    }

    const token = await getTenantAccessToken();
    const ss = getSpreadsheetToken();

    // sheet 名来自配置表 feishu_sheet_config（设置 → 飞书表名称可改），**不做别名猜测**：
    // 猜对一次的代价是真改名时静默读到另一张表、或者读空还以为「本期没数据」。
    // 只归一空白后精确匹配；对不上就报错，并把该表格现有的 sheet 列出来，让人去设置页改。
    // 解析逻辑统一在 _shared/sheetConfig.ts（sync-creators、connection-stats 用的是同一份），
    // 免得同一件事「飞书改了表名」在不同函数里报出三种不同的表现。
    const sheetCfg = await loadSheetConfig(db);
    const SHEET_PROGRESS_NAME = configuredSheetName(sheetCfg, "PROGRESS", SHEET_PROGRESS);
    const SHEET_REVIEWS_NAME = configuredSheetName(sheetCfg, "REVIEWS", SHEET_REVIEWS);
    const SHEET_CONFIG_NAME = configuredSheetName(sheetCfg, "CONFIG", SHEET_CONFIG);
    const SHEET_OWNERSHIP_NAME = configuredSheetName(sheetCfg, "OWNERSHIP", SHEET_OWNERSHIP);

    const mainSheets = await listSheets(token, ss);
    const sheetId = makeSheetResolver(mainSheets, "飞书主表格");

    /** 绩效配置表在另一个表格里，用到时才去查 sheet 列表。 */
    let perfCache: { ss: string; sheetId: (t: string) => string } | null = null;
    const perfSheet = async () => {
      if (!perfCache) {
        const pss = perfSpreadsheetToken();
        const sheets = await listSheets(token, pss);
        perfCache = { ss: pss, sheetId: makeSheetResolver(sheets, `飞书绩效配置表格（${pss}）`) };
      }
      return perfCache;
    };

    /**
     * 归因进度 / 归因审查 / 达人归因表 在哪个表格：配置表该行 spreadsheet_env = FEISHU_PERF_SPREADSHEET_TOKEN
     * 或「飞书表格名称」填「BD剪辑奖金表测算」→ 绩效表格；否则主表格（原行为）。
     * 1203.535 起「达人归因表（归因记录）」移到 BD剪辑奖金表测算（负责人 2026-12-03）。
     */
    const sheetOf = async (key: string, name: string): Promise<{ ss: string; sid: string }> => {
      const row = sheetCfg.get(key);
      const usePerf = (row?.spreadsheet_env ?? "").trim() === "FEISHU_PERF_SPREADSHEET_TOKEN" ||
        normTitle(row?.spreadsheet_label ?? "") === PERF_SPREADSHEET_LABEL;
      if (usePerf) {
        const p = await perfSheet();
        return { ss: p.ss, sid: p.sheetId(name) };
      }
      return { ss, sid: sheetId(name) };
    };

    // ---------- 归因进度快照 ----------
    if (action === "write-progress") {
      const month = (body.month ?? "").trim();
      if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("month 必填（YYYY-MM）");
      const { ss, sid } = await sheetOf("PROGRESS", SHEET_PROGRESS_NAME);
      const { report } = await buildMonthlyReport(db, month);
      const ts = nowCn();
      const rows: unknown[][] = [];
      for (const s of report.staff) {
        const vidGmv = (s.by_match.VID ?? 0) + (s.by_match.MANUAL_VID ?? 0); // 含白名单按 VID 指定
        // K 列含白名单按达人指定（MANUAL），保证 J + K = 归因 GMV
        const nickGmv = (s.by_match.REGISTRY ?? 0) + (s.by_match.REGISTRY_NOVID ?? 0) + (s.by_match.ALIAS_VID ?? 0) + (s.by_match.ALIAS_MANUAL ?? 0) + (s.by_match.MANUAL ?? 0);
        for (const cell of s.by_country) {
          rows.push([
            ts, month, cell.country, s.staff_name, s.role === "BD" ? "BD" : "\u526a\u8f91",
            round2(cell.gmv), round2(cell.cost), cell.orders,
            s.target_usd ?? "", s.progress != null ? `${(s.progress * 100).toFixed(1)}%` : "",
            round2(vidGmv), round2(nickGmv), 0, 0, "", "", "", "", s.active ? "" : "\u5df2\u79bb\u804c",
          ]);
        }
      }
      rows.push([ts, month, "", "\u5546\u54c1\u5361", "-", round2(report.product_card.gmv), round2(report.product_card.cost), report.product_card.orders, "", "", "", "", round2(report.product_card.gmv), "", "", "", "", "", ""]);
      rows.push([ts, month, "", "\u672a\u5f52\u56e0", "-", round2(report.unmatched.gmv), round2(report.unmatched.cost), report.unmatched.orders, "", "", "", "", "", round2(report.unmatched.gmv), "", "", "", "", ""]);
      const start = await nextRow(token, ss, sid);
      await writeRowsAt(token, ss, sid, start, "S", rows);
      // 记最近一次回写（按月），供「数据就绪度」显示（1203.539）
      await db.from("gmv_max_sync_state").upsert(
        { id: `attribution_progress:${month}`, last_synced_at: new Date().toISOString(), note: `回写 ${rows.length} 行 · ${account.name}` },
        { onConflict: "id" },
      );
      return json({ appended: rows.length, month });
    }

    // ---------- 审查项追加 ----------
    if (action === "write-reviews") {
      // 1203.537：写「待处理 + 人工判定」两类（按规则 AUTO / 已过时 STALE 不写，数量上千且无需人看）。
      // 已在表里的行：DB 已人工判定而表里状态不是「已裁决」→ 更新 I:L；不在表里的追加。
      const { ss, sid } = await sheetOf("REVIEWS", SHEET_REVIEWS_NAME);
      // 系统列（表头、B:H）每次按最新口径重写；人工列 J/K 只在 DB 已判定时覆盖
      await writeValues(token, ss, [{ range: `${sid}!A1:L1`, values: [REVIEWS_HEADER] }]);
      const existing = await readRange(token, ss, `${sid}!A2:L`);
      const rowOf = new Map<string, { idx: number; status: string; bd: string }>();
      existing.forEach((r, i) => {
        const k = cellText((r ?? [])[0]);
        if (k) rowOf.set(k, { idx: i + 2, status: cellText((r ?? [])[8]), bd: cellText((r ?? [])[9]) });
      });

      type Rv = {
        review_key: string;
        review_type: string;
        subject: string;
        detail: unknown;
        default_resolution: string | null;
        manual_bd: string | null;
        manual_note: string | null;
        status: string;
        first_seen_at: string;
        last_seen_at: string;
      };
      const all: Rv[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await db
          .from("attribution_review")
          .select("review_key, review_type, subject, detail, default_resolution, manual_bd, manual_note, status, first_seen_at, last_seen_at")
          .in("status", ["OPEN", "RESOLVED"])
          .order("id")
          .range(from, from + 999);
        if (error) throw new Error(error.message);
        const rows = (data ?? []) as Rv[];
        all.push(...rows);
        if (rows.length < 1000) break;
      }
      // detail.auto = 规则已定（AUTO 状态未建时仍是 OPEN），不写
      const pending = all.filter((r) => r.status === "OPEN" && !(r.detail as { auto?: boolean } | null)?.auto);
      const manual = all.filter((r) => r.status === "RESOLVED");
      const ijkl = (r: Rv) => r.status === "RESOLVED"
        ? ["已裁决", r.manual_bd || "忽略", r.manual_note ?? "", "已采纳"]
        : ["待处理", "", "", ""];

      const appendRows: unknown[][] = [];
      const updates: Array<{ range: string; values: unknown[][] }> = [];
      for (const r of [...pending, ...manual]) {
        const hit = rowOf.get(r.review_key);
        if (!hit) {
          appendRows.push([
            r.review_key,
            TYPE_LABELS[r.review_type] ?? r.review_type,
            r.subject,
            candidatesSummary(r.detail),
            r.default_resolution ?? "",
            evidenceSummary(r.review_type, r.detail),
            (r.first_seen_at ?? "").slice(0, 10),
            (r.last_seen_at ?? "").slice(0, 10),
            ...ijkl(r),
          ]);
        } else {
          updates.push({ range: `${sid}!B${hit.idx}:H${hit.idx}`, values: [[
            TYPE_LABELS[r.review_type] ?? r.review_type,
            r.subject,
            candidatesSummary(r.detail),
            r.default_resolution ?? "",
            evidenceSummary(r.review_type, r.detail),
            (r.first_seen_at ?? "").slice(0, 10),
            (r.last_seen_at ?? "").slice(0, 10),
          ]] });
          if (r.status === "RESOLVED" && (hit.status !== "已裁决" || hit.bd !== (r.manual_bd || "忽略"))) {
            updates.push({ range: `${sid}!I${hit.idx}:L${hit.idx}`, values: [ijkl(r)] });
          }
        }
      }
      for (let i = 0; i < updates.length; i += 100) await writeValues(token, ss, updates.slice(i, i + 100));
      if (appendRows.length) await writeRowsAt(token, ss, sid, existing.length + 2, "L", appendRows);
      return json({
        appended: appendRows.length,
        updated: updates.filter((u) => u.range.includes("!I")).length,
        pending: pending.length,
        manual: manual.length,
        spreadsheet: ss,
      });
    }

    // ---------- 读回人工判定 ----------
    if (action === "read-judgments") {
      const { ss, sid } = await sheetOf("REVIEWS", SHEET_REVIEWS_NAME);
      // 列布局：A审查ID...I状态 J人工判定BD K人工备注 L采纳标记 —— 必须读到 L，此前只读到 I 导致 J/K 从未被读到过
      const rows = await readRange(token, ss, `${sid}!A2:L`, 400);

      type Judgment = { rowIdx: number; key: string; bd: string; note: string };
      const judgments: Judgment[] = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i] ?? [];
        const key = cellText(r[0]);
        const bd = cellText(r[9]); // J
        if (!key || !bd) continue;
        judgments.push({ rowIdx: i + 2, key, bd, note: cellText(r[10]) }); // K
      }
      if (!judgments.length) return json({ applied: 0, warnings: [] });

      // 拉取对应审查项
      const reviewByKey = new Map<string, { review_key: string; review_type: string; subject: string }>();
      const keys = judgments.map((j) => j.key);
      for (let i = 0; i < keys.length; i += 200) {
        const { data, error } = await db
          .from("attribution_review")
          .select("review_key, review_type, subject")
          .in("review_key", keys.slice(i, i + 200));
        if (error) throw new Error(error.message);
        for (const r of (data ?? []) as Array<{ review_key: string; review_type: string; subject: string }>) {
          reviewByKey.set(r.review_key, r);
        }
      }

      const warnings: string[] = [];
      let applied = 0;
      const adopted: number[] = [];
      for (const j of judgments) {
        const review = reviewByKey.get(j.key);
        if (!review) {
          warnings.push(`第 ${j.rowIdx} 行：审查ID ${j.key} 在数据库中不存在，已跳过`);
          continue;
        }
        const { warning, skipped } = await applyJudgment(db, review, j.bd, j.note, `feishu:${account.name}`, account);
        if (warning) warnings.push(`第 ${j.rowIdx} 行：${warning}`);
        if (skipped) continue;
        applied++;
        adopted.push(j.rowIdx);
      }

      // 回写 L=已采纳
      if (adopted.length) {
        const ranges = adopted.map((rowIdx) => ({ range: `${sid}!L${rowIdx}:L${rowIdx}`, values: [["已采纳"]] }));
        for (let i = 0; i < ranges.length; i += 100) {
          await writeValues(token, ss, ranges.slice(i, i + 100));
        }
      }
      return json({ applied, warnings });
    }

    // ---------- 网页端直接判定：DB 立即生效 + 尽力同步回飞书「归因审查」表对应行 ----------
    if (action === "submit-judgment") {
      const reviewKey = (body.review_key ?? "").trim();
      const manualBd = (body.manual_bd ?? "").trim();
      const manualNote = (body.manual_note ?? "").trim();
      if (!reviewKey) throw new Error("review_key 必填");

      const { data: reviewData, error: reviewErr } = await db
        .from("attribution_review")
        .select("review_key, review_type, subject, detail, default_resolution, first_seen_at, last_seen_at")
        .eq("review_key", reviewKey)
        .maybeSingle();
      if (reviewErr) throw new Error(reviewErr.message);
      if (!reviewData) throw new Error("审查项不存在");
      const review = reviewData as {
        review_key: string;
        review_type: string;
        subject: string;
        detail: unknown;
        default_resolution: string | null;
        first_seen_at: string;
        last_seen_at: string;
      };

      // DB 先落地：即使下面同步飞书失败，判定依然生效（下次归因计算立即读到）
      const { warning, skipped } = await applyJudgment(db, review, manualBd, manualNote, account.name, account);
      if (skipped) {
        return new Response(JSON.stringify({ error: "非管理员不能把达人判给自己，请让管理员判定" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      let mirrored = false;
      let mirrorWarning: string | undefined;
      try {
        const { ss, sid } = await sheetOf("REVIEWS", SHEET_REVIEWS_NAME);
        const col = await readRange(token, ss, `${sid}!A2:A`);
        const idx = col.findIndex((r) => cellText((r ?? [])[0]) === reviewKey);
        const ignore = !manualBd || manualBd === "忽略" || manualBd === "不处理";
        const jkl = [ignore ? "忽略" : manualBd, manualNote, "已采纳"];
        if (idx >= 0) {
          const rowIdx = idx + 2;
          await writeValues(token, ss, [{ range: `${sid}!I${rowIdx}:L${rowIdx}`, values: [["已裁决", ...jkl]] }]);
        } else {
          // 该审查项还没被「回写新审查项」推送过，连同判定一起补一行，避免飞书那边完全看不到
          const start = col.length + 2;
          await writeRowsAt(token, ss, sid, start, "L", [[
            review.review_key,
            TYPE_LABELS[review.review_type] ?? review.review_type,
            review.subject,
            candidatesSummary(review.detail),
            review.default_resolution ?? "",
            evidenceSummary(review.review_type, review.detail),
            (review.first_seen_at ?? "").slice(0, 10),
            (review.last_seen_at ?? "").slice(0, 10),
            "已裁决",
            ...jkl,
          ]]);
        }
        mirrored = true;
      } catch (e) {
        mirrorWarning = `已写入数据库，但同步到飞书「归因审查」表失败：${(e as Error).message}`;
      }

      return json({ applied: true, warning, mirrored, mirror_warning: mirrorWarning });
    }

    // ---------- 人工白名单（飞书为主，双向） ----------
    if (action === "sync-whitelist" || action === "whitelist-save") {
      const perf = await perfSheet();
      const name = configuredSheetName(sheetCfg, "MANUAL_OVERRIDE", SHEET_WHITELIST) || SHEET_WHITELIST;
      const sid = perf.sheetId(name);
      const { data: staffRows } = await db.from("staff_sheets").select("name");
      const staff = new Set(((staffRows ?? []) as Array<{ name: string }>).map((r) => r.name));
      // 1) 读飞书（A2:K）
      const raw = (await readRange(token, perf.ss, `${sid}!A2:K`)) as unknown[][];
      const sheetRows: unknown[][] = raw.map((r) => (r ?? []).slice(0, 10));
      const origLen = raw.length;
      // 2) 网页改动：在飞书行上改
      if (action === "whitelist-save") {
        const editor = account.name ?? "";
        const idx = body.wl_key
          ? sheetRows.findIndex((cells) => {
              const p = parseWlSheet([cells], staff).valid[0];
              return p ? naturalKey(p) === body.wl_key : false;
            })
          : -1;
        if (body.wl_key && idx < 0) throw new Error("飞书里找不到这一行（可能已在飞书改过），请先点「从飞书同步」再改");
        if (body.wl_row === null) {
          sheetRows.splice(idx, 1);
        } else {
          const w = body.wl_row ?? {};
          const cells = toSheetCells({
            dim: (w.dim ?? "VID") as WlRow["dim"],
            match_value: String(w.match_value ?? "").trim(),
            match_key: "",
            country: String(w.country ?? "").trim().toUpperCase(),
            action: (w.action ?? "ASSIGN") as WlRow["action"],
            staff_name: String(w.staff_name ?? "").trim(),
            month_from: w.month_from || null,
            month_to: w.month_to || null,
            enabled: w.enabled !== false,
            reason: w.reason ? String(w.reason) : null,
            created_by: (w.created_by ? String(w.created_by) : "") || editor || null,
          });
          const check = parseWlSheet([cells], staff);
          if (check.errors.length) throw new Error(check.errors[0].error);
          if (idx >= 0) sheetRows[idx] = cells;
          else sheetRows.push(cells);
        }
      }
      const parsed = parseWlSheet(sheetRows, staff);
      // 防误清空：飞书读到 0 条有效行而库里有规则 → 不动库（读表异常或误删整表时保护）
      const { count: dbCount } = await db.from("attribution_whitelist").select("id", { count: "exact", head: true });
      if (!parsed.valid.length && (dbCount ?? 0) > 0 && !body.allow_empty) {
        throw new Error(`飞书「${name}」没有有效行，但系统里有 ${dbCount} 条规则；疑似读表异常或误删，未同步。确认要清空请在网页逐条删除`);
      }
      // 3) 写回飞书：网页改动整表写回；手动同步只写 K 列校验结果；cron 不写飞书
      if (!isCron) {
        const writeLen = Math.max(origLen, sheetRows.length);
        const values: string[][] = [];
        for (let i = 0; i < writeLen; i++) {
          if (i >= sheetRows.length) values.push(Array(11).fill(""));
          else if (action === "whitelist-save") values.push([...Array.from({ length: 10 }, (_, j) => cellText((sheetRows[i] ?? [])[j])), parsed.notes[i] ?? ""]);
        }
        if (action === "whitelist-save") {
          await writeValues(token, perf.ss, [
            { range: `${sid}!A1:K1`, values: [WL_HEADER] },
            ...(values.length ? [{ range: `${sid}!A2:K${writeLen + 1}`, values }] : []),
          ]);
        } else if (parsed.notes.length) {
          await writeValues(token, perf.ss, [
            { range: `${sid}!A1:K1`, values: [WL_HEADER] },
            { range: `${sid}!K2:K${parsed.notes.length + 1}`, values: parsed.notes.map((n) => [n]) },
          ]);
        }
      }
      // 4) 按飞书重建数据库：upsert 有效行，删掉飞书里已没有的
      const now = new Date().toISOString();
      const payload = parsed.valid.map((r) => ({ ...r, updated_by: isCron ? "cron" : account.name ?? null, updated_at: now }));
      if (payload.length) {
        const { error } = await db.from("attribution_whitelist").upsert(payload, { onConflict: "dim,match_key,country,action,staff_name" });
        if (error) throw new Error(`写入白名单失败：${error.message}`);
      }
      const keep = new Set(parsed.valid.map(naturalKey));
      const { data: existing } = await db.from("attribution_whitelist").select("id, dim, match_key, country, action, staff_name");
      const stale = ((existing ?? []) as Array<WlRow & { id: string }>).filter((r) => !keep.has(naturalKey(r))).map((r) => r.id);
      if (stale.length) {
        const { error } = await db.from("attribution_whitelist").delete().in("id", stale);
        if (error) throw new Error(`删除已移除规则失败：${error.message}`);
      }
      const note = `有效 ${parsed.valid.length} 条（启用 ${parsed.valid.filter((r) => r.enabled).length}）· 删除 ${stale.length} · 有误 ${parsed.errors.length}` +
        (parsed.errors.length ? `：${parsed.errors.slice(0, 5).map((e) => `第${e.line}行 ${e.error}`).join("；")}` : "");
      await db.from("gmv_max_sync_state").upsert({ id: "attribution_whitelist", last_synced_at: now, note }, { onConflict: "id" });
      return json({ valid: parsed.valid.length, removed: stale.length, errors: parsed.errors, note, spreadsheet: perf.ss, sheet: name });
    }

    // ---------- 目标同步 ----------
    if (action === "sync-targets") {
      const perf = await perfSheet();
      const sid = perf.sheetId(SHEET_CONFIG_NAME);
      const rows = await readRange(token, perf.ss, `${sid}!A2:F`);
      const payload: Array<{ month: string; staff_name: string; role: string; target_usd: number; material_target: number; sites: string[]; target_group_id: string; note: string | null }> = [];
      const skipped: string[] = [];
      // 2026-12 起表格左侧是「姓名 | 角色 | 国家/站点 | 在职 | GMV目标 | 素材目标」（无月份列）：
      // 读成 month='*'（每月沿用；某月单独填了按月的行时以按月为准），国家/站点 = 负责站点（「ALL」= 全部）。
      const standing = rows.some((r) => cellText((r ?? [])[0]) === "\u59d3\u540d"); // 姓名
      if (standing) {
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i] ?? [];
          const name = cellText(r[0]);
          if (!name || name === "\u59d3\u540d") continue;
          const roleRaw = cellText(r[1]);
          const role = roleRaw.includes("\u526a") || roleRaw.toUpperCase().includes("EDITOR") ? "EDITOR" : "BD";
          const sites = cellText(r[2]).split(/[,，、\s]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
          const target = Number(cellText(r[4]).replace(/,/g, "")) || 0;
          const material = Math.round(Number(cellText(r[5]).replace(/,/g, "")) || 0);
          payload.push({ month: "*", staff_name: name, role, target_usd: target, material_target: material, sites, target_group_id: "", note: cellText(r[3]) ? `在职：${cellText(r[3])}` : null });
        }
      }
      for (let i = 0; !standing && i < rows.length; i++) {
        const r = rows[i] ?? [];
        const monthRaw = cellText(r[0]);
        const name = cellText(r[1]);
        const roleRaw = cellText(r[2]);
        const target = Number(cellText(r[3]).replace(/,/g, ""));
        if (!monthRaw && !name) continue;
        const month = normMonth(monthRaw);
        if (!month || !name || !isFinite(target)) {
          skipped.push(`第 ${i + 2} 行（${monthRaw}/${name}）`);
          continue;
        }
        const role = roleRaw.includes("剪") || roleRaw.toUpperCase().includes("EDITOR") ? "EDITOR" : "BD";
        payload.push({ month, staff_name: name, role, target_usd: target, material_target: 0, sites: [], target_group_id: "", note: cellText(r[4]) || null });
      }
      // 同键去重（末条胜出）
      const dedup = new Map(payload.map((p) => [`${p.month}|${p.staff_name}|${p.role}|${p.target_group_id}`, p]));
      const finalRows = Array.from(dedup.values());
      for (let i = 0; i < finalRows.length; i += 500) {
        const { error } = await db.from("gmv_targets").upsert(finalRows.slice(i, i + 500), { onConflict: "month,staff_name,role,target_group_id" });
        if (error) throw new Error(error.message);
      }
      return json({ upserted: finalRows.length, skipped, spreadsheet: perf.ss });
    }

    // ---------- 站点交接 + 站点权限同步 ----------
    // 飞书「绩效配置表」H:M = 国家/站点 · 原BD · 新BD · 开始日期 · 结束日期（「至今」= 空）· 备注。
    // ①原BD 不是「无」的行 → site_handovers（交接，handover_date = 开始日期），全量重建；
    // ②每一行 → staff_site_permissions（新BD × 站点 × [开始, 结束]），全量重建（1203.502，负责人 2026-12-03 定：
    //   飞书为唯一来源，原来该表是 11 月一次性导入、无人维护）。交接行的原BD 若在本表另有一行且写「至今」，
    //   结束日补为 交接开始日 − 1 天（飞书 US 李汝华 写「至今」、但 2026-11-30 已交接给黄汝桦）。
    if (action === "sync-handovers") {
      const perf = await perfSheet();
      const sid = perf.sheetId(SHEET_CONFIG_NAME);
      const rows = await readRange(token, perf.ss, `${sid}!H2:M`);
      const payload: Array<{ country: string; from_bd: string; to_bd: string; handover_date: string; note: string | null }> = [];
      const perms: Array<{ staff_name: string; country: string; start_date: string; end_date: string | null; note: string | null }> = [];
      const skipped: string[] = [];
      /** 「原BD=无」的行不是交接，是「这个站点从这天起有人负责」的初始分配（V3 计划 §7.2），只进站点权限 */
      const initialAssignments: string[] = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i] ?? [];
        const country = cellText(r[0]);
        const fromBd = cellText(r[1]);
        const toBd = cellText(r[2]);
        const date = parseDate(r[3]);
        const end = parseDate(r[4]); // 「至今」/ 空 → null
        const note = cellText(r[5]) || null;
        if (!country && !fromBd && !toBd) continue;
        if (!country || !toBd || !date || (cellText(r[4]) && cellText(r[4]) !== "至今" && !end)) {
          skipped.push(`第 ${i + 2} 行（${country}/${fromBd}→${toBd}/${cellText(r[3])}–${cellText(r[4])}）`);
          continue;
        }
        perms.push({ staff_name: toBd, country, start_date: date, end_date: end, note });
        // 初始分配不入交接表：灌进去会让引擎去找一个名叫「无」的 BD 名下的达人
        if (NO_FROM_BD.has(normalizeName(fromBd))) {
          initialAssignments.push(`第 ${i + 2} 行（${country} → ${toBd} ${cellText(r[3])}）`);
          continue;
        }
        payload.push({ country, from_bd: fromBd, to_bd: toBd, handover_date: date, note });
      }
      const dedup = new Map(payload.map((p) => [`${p.country}|${p.handover_date}|${p.from_bd}|${p.to_bd}`, p]));
      const finalRows = Array.from(dedup.values());
      // 交接后原BD 仍写「至今」→ 结束日 = 交接开始日 − 1 天
      const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10);
      for (const h of finalRows) {
        for (const p of perms) {
          if (p.staff_name === h.from_bd && p.country === h.country && p.end_date === null && p.start_date < h.handover_date) {
            p.end_date = dayBefore(h.handover_date);
          }
        }
      }
      // 同一人同一站点的区间有重叠（如飞书同时有 VN 阿南 2026/1/31 起、2026/2/1 起两行）→ 合并成一段，
      // 否则撞 staff_site_permissions_no_overlap（1205.554）
      const permRows: typeof perms = [];
      const mergedNotes: string[] = [];
      {
        const groups = new Map<string, typeof perms>();
        for (const p of perms) {
          const k = `${p.staff_name}|${p.country}`;
          (groups.get(k) ?? groups.set(k, []).get(k)!).push(p);
        }
        for (const list of groups.values()) {
          list.sort((a, b) => a.start_date.localeCompare(b.start_date));
          let cur = { ...list[0] };
          for (const p of list.slice(1)) {
            if (cur.end_date === null || p.start_date <= cur.end_date) {
              mergedNotes.push(`${p.country} ${p.staff_name}：${cur.start_date}–${cur.end_date ?? "至今"} 与 ${p.start_date}–${p.end_date ?? "至今"} 重叠，已合并`);
              if (cur.end_date !== null && (p.end_date === null || p.end_date > cur.end_date)) cur.end_date = p.end_date;
            } else {
              permRows.push(cur);
              cur = { ...p };
            }
          }
          permRows.push(cur);
        }
      }
      // 全量重建（交接）
      {
        const { error } = await db.from("site_handovers").delete().gte("handover_date", "1900-01-01");
        if (error) throw new Error(error.message);
      }
      if (finalRows.length) {
        const { error } = await db.from("site_handovers").insert(finalRows);
        if (error) throw new Error(error.message);
      }
      // 全量重建（站点权限）：飞书一行都读不到时不清空，免得读表故障把权限表清掉
      if (permRows.length) {
        // 写入失败时把旧行写回，不让权限表被清空（1205.554：之前先删后插，插入失败后表为空，所有登记失去保护期）
        const { data: oldPerms, error: re } = await db
          .from("staff_site_permissions")
          .select("staff_name, country, start_date, end_date, note");
        if (re) throw new Error(re.message);
        const { error: de } = await db.from("staff_site_permissions").delete().gte("start_date", "1900-01-01");
        if (de) throw new Error(de.message);
        const { error: ie } = await db.from("staff_site_permissions").insert(permRows);
        if (ie) {
          if (oldPerms?.length) await db.from("staff_site_permissions").insert(oldPerms);
          throw new Error(`站点权限：${ie.message}（已恢复原有 ${oldPerms?.length ?? 0} 行）`);
        }
      }
      return json({ synced: finalRows.length, permissions: permRows.length, merged: mergedNotes, skipped, initial_assignments: initialAssignments, spreadsheet: perf.ss });
    }

    // ---------- 达人归因表镜像（覆盖写） ----------
    if (action === "write-ownership") {
      // 1203.537：每行给出「结论 + 判定过程」，按登记时间线重放 90 天保护期（与 resolveOwnership 同口径）
      const { ss, sid } = await sheetOf("OWNERSHIP", SHEET_OWNERSHIP_NAME);
      type Ev = { bd: string; date: string | null; sheet?: string; row?: number | null };
      const [ownRows, aliasRows, hRows] = await Promise.all([
        pageAll<{ key_type: string; match_key: string; display_name: string | null; country: string; owner_bd: string; first_register_date: string | null; owner_last_register_date: string | null; transfer_count: number; evidence: { timeline?: Ev[]; grabs?: Ev[]; skippedNoDate?: Ev[]; ownerRecovered?: boolean; steps?: string[] } | null }>(
          (f, t) => db.from("creator_ownership").select("key_type, match_key, display_name, country, owner_bd, first_register_date, owner_last_register_date, transfer_count, evidence").order("id").range(f, t),
        ),
        pageAll<{ alias_norm: string; alias_display: string | null; country: string; bd_name: string; source: string; evidence_vids: number; evidence: { vids?: string[]; review_key?: string; note?: string } | null; decided_by: string | null }>(
          (f, t) => db.from("creator_alias").select("alias_norm, alias_display, country, bd_name, source, evidence_vids, evidence, decided_by").order("id").range(f, t),
        ),
        pageAll<{ country: string; from_bd: string; to_bd: string; handover_date: string }>(
          (f, t) => db.from("site_handovers").select("country, from_bd, to_bd, handover_date").range(f, t),
        ),
      ]);
      const handoverNote = (country: string, bd: string) =>
        hRows
          .filter((h) => h.country === country && (h.from_bd === bd || h.to_bd === bd))
          .map((h) => `${h.handover_date} ${h.from_bd}→${h.to_bd}`)
          .join(" | ");
      const DAYS = 90;
      const addD = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
      const diffD = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
      const md = (d: string) => d.slice(5);

      /** 重放：返回 [结论, 判定过程] */
      const explain = (ev: { timeline?: Ev[]; grabs?: Ev[]; skippedNoDate?: Ev[]; ownerRecovered?: boolean; steps?: string[] } | null): [string, string] => {
        // 1204.551 起同步时已按新口径（站点负责人才有保护期）写好判定过程，直接用
        if (ev?.steps?.length) {
          const transfers = ev.steps.filter((x) => x.includes("→ 转给")).length;
          const grabs = ev.grabs?.length ?? 0;
          const extra = [
            ev.skippedNoDate?.length ? `无日期登记 ${ev.skippedNoDate.length} 行不参与` : "",
            ev.ownerRecovered === false ? "未回收素材 → 归因记「BD-账号（无素材）」" : "",
          ].filter(Boolean);
          const verdict = [transfers ? `转移 ${transfers} 次` : "首登即归属", grabs ? `负责人保护期内被登记 ${grabs} 次（无效）` : ""].filter(Boolean).join("；");
          return [verdict, [...ev.steps, ...extra].join("\n").slice(0, 2000)];
        }
        const tl = (ev?.timeline ?? []).filter((e) => !!e.date).sort((a, b) => a.date!.localeCompare(b.date!));
        if (!tl.length) return ["无登记证据", ""];
        const steps: string[] = [];
        let owner = tl[0].bd;
        let last = tl[0].date!;
        let runCount = 1; // 当前归属人的连续续登次数
        let transfers = 0;
        let grabs = 0;
        const flushRun = () => {
          if (runCount > 1) steps.push(`${owner} 续登 ${runCount - 1} 次，最后 ${last}`);
          runCount = 0;
        };
        steps.push(`${tl[0].date} ${owner} 首次登记（${tl[0].sheet ?? ""}）`);
        for (const e of tl.slice(1)) {
          if (e.bd === owner) {
            runCount++;
            if (e.date! > last) last = e.date!;
            continue;
          }
          const d = diffD(last, e.date!);
          if (d >= DAYS) {
            flushRun();
            steps.push(`${e.date} ${e.bd} 登记：距 ${owner} 最后 ${md(last)} 已 ${d} 天 ≥${DAYS} → 转移给 ${e.bd}`);
            owner = e.bd;
            last = e.date!;
            runCount = 1;
            transfers++;
          } else {
            grabs++;
            steps.push(`${e.date} ${e.bd} 登记：距 ${owner} 最后 ${md(last)} 仅 ${d} 天，保护至 ${addD(last, DAYS - 1)} → 不转移`);
          }
        }
        flushRun();
        const skipped = ev?.skippedNoDate?.length ?? 0;
        if (skipped) steps.push(`无日期登记 ${skipped} 行不参与`);
        if (ev?.ownerRecovered === false) steps.push(`${owner} 未回收素材 → 归因记「BD-账号（无素材）」`);
        const verdict = [
          transfers ? `转移 ${transfers} 次` : "首登即归属",
          grabs ? `保护期内被抢登 ${grabs} 次（无效）` : "",
        ].filter(Boolean).join("；");
        return [verdict, steps.join("\n").slice(0, 2000)];
      };

      const rows: unknown[][] = [];
      for (const o of ownRows) {
        const [verdict, process] = explain(o.evidence);
        rows.push([
          o.key_type === "NICKNAME" ? "昵称" : "用户名",
          o.display_name ?? o.match_key,
          o.match_key,
          o.country,
          o.owner_bd,
          o.first_register_date ?? "",
          o.owner_last_register_date ?? "",
          o.owner_last_register_date ? addD(o.owner_last_register_date, DAYS - 1) : "",
          verdict,
          process,
          handoverNote(o.country, o.owner_bd),
        ]);
      }
      for (const a of aliasRows) {
        const manual = a.source === "MANUAL";
        const vids = a.evidence?.vids ?? [];
        const badName = /^\d*$/.test((a.bd_name ?? "").trim());
        rows.push([
          manual ? "别名-人工" : "别名-推断",
          a.alias_display ?? a.alias_norm,
          a.alias_norm,
          a.country,
          a.bd_name,
          "",
          "",
          "",
          manual ? "人工判定" : `VID 推断${badName ? "（⚠ BD 名无效，旧数据）" : ""}`,
          manual
            ? `审查 ${a.evidence?.review_key ?? ""} 人工判给 ${a.bd_name}${a.decided_by ? `（${a.decided_by}）` : ""}${a.evidence?.note ? `：${a.evidence.note}` : ""}`
            : `该达人的 ${a.evidence_vids} 条素材 VID 登记在 ${a.bd_name} 名下：${vids.slice(0, 5).join("、")}${vids.length > 5 ? " 等" : ""}`,
          handoverNote(a.country, a.bd_name),
        ]);
      }
      rows.sort((x, y) => String(x[4]).localeCompare(String(y[4])) || String(x[1]).localeCompare(String(y[1])));

      // 表头每次覆盖（系统表，列会随版本调整）
      await writeValues(token, ss, [{ range: `${sid}!A1:K1`, values: [OWNERSHIP_HEADER] }]);
      await writeRowsAt(token, ss, sid, 2, "K", rows);
      // 清掉上次残留的多余行（旧版只到 H/J 列，统一清到 K）
      const old = await readRange(token, ss, `${sid}!A2:A`);
      const leftover = old.length - rows.length;
      if (leftover > 0) {
        const blanks = Array.from({ length: leftover }, () => Array(11).fill(""));
        await writeRowsAt(token, ss, sid, 2 + rows.length, "K", blanks);
      }
      return json({ rows: rows.length, spreadsheet: ss });
    }

    throw new Error(`未知 action: ${action}`);
  } catch (e) {
    const status = (e as Error & { status?: number }).status ?? 400;
    console.error("attribution-feishu", e);
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

function json(data: unknown) {
  return new Response(JSON.stringify(data), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function pageAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  const PAGE = 1000;
  let from = 0;
  for (;;) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) break;
    from += PAGE;
  }
  return out;
}
