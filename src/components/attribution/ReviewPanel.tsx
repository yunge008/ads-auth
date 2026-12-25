// 审查面板：把每条冲突拆成「冲突在哪个维度 / 各候选人凭什么 / 各自什么时候在哪个站点登记的」，
// 人才判得动。判定结果立即写数据库，并尽力同步回飞书「归因审查」表。
//
// 设计要点（都是被实际用坏过才改的）：
//   · 冲突维度必须写在明面上 —— 同样是「两个人抢一个达人」，VID 双登记和昵称/用户名冲突
//     要看的证据完全不同，混在一起人只能去读 JSON；
//   · 每个候选人都要带**站点 + 日期**，否则「归谁」这个问题在页面上没有可判的依据；
//   · 判定下拉必须有内容，且冲突双方 + 忽略排最前 —— 九成的判定就是在这三项里选一个；
//   · 1201.441 起改为表格：主行 = 谁和谁冲突、冲突在 VID 还是达人；点开看候选明细与判定。每页 25 条。
import * as React from "react";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Help } from "@/components/reviews/shared";
import { Badge } from "@/components/ui/badge";
import { RotateCw, Upload, Download, BookUser, Check, ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { type ReviewRec, REVIEW_TYPE_LABELS, feishuAction } from "@/lib/attributionApi";
import { ReviewExcelPanel } from "./ReviewExcelPanel";
import { PageLoading } from "@/components/Loading";


/** 一个候选归属：谁、凭什么、哪个站点、什么时候。表格里一行。 */
type ConflictRow = {
  staff: string;
  basis: string;
  country: string;
  firstDate: string;
  lastDate: string;
  note: string;
  isDefault: boolean;
};

type VidDualDetail = {
  candidates: Array<{ staff: string; role: string; registerDate: string | null; country: string }>;
  chosen: string;
  overridden: boolean;
  atRegistration?: Array<{ staff: string; date: string | null; siteOwner: boolean; ownerNow?: boolean; actions?: number; firstAction?: string | null; lastAction?: string | null }>;
};
/** 1203.525 起每条 VID 证据带登记日期与当天是否站点负责人；旧审查项只有 vids */
type VidEvidence = { vid: string; date: string | null; siteOwner: boolean };
type Vote = { bd: string; vids: string[]; count: number; eligible?: boolean; evidence?: VidEvidence[] };
type AliasVoteDetail =
  | { kind: "multi_bd"; votes: Vote[]; chosen?: string | null; registryOwner?: string | null }
  | { kind: "vs_registry"; vidEvidence: Vote; registryOwner: string }
  | { kind: "vs_existing_alias"; newVote: Vote; existingBd: string };

/** 飞书动作结果 → 一句话；未知字段退回 JSON */
function summarize(action: string, r: Record<string, unknown>): string {
  const n = (k: string) => Number(r[k] ?? 0);
  if (action === "write-reviews") {
    if (!n("appended") && !n("updated")) return `飞书已是最新（待处理 ${n("pending")} · 人工判定 ${n("manual")}）`;
    return `新增 ${n("appended")} 行 · 更新 ${n("updated")} 行（待处理 ${n("pending")} · 人工判定 ${n("manual")}）`;
  }
  if (action === "write-ownership") return `写入 ${n("rows")} 行`;
  const { warnings: _w, ...rest } = r;
  return JSON.stringify(rest);
}

/** 状态筛选：人工判定 = status RESOLVED（只有网页判定 / 读回飞书 / 导入判定会写 RESOLVED；manual_bd 空 = 人工选了按默认） */
type StatusFilter = "PENDING" | "MANUAL" | "AUTO" | "STALE" | "ALL";
const STATUS_FILTER_LABELS: Record<StatusFilter, string> = {
  PENDING: "待处理",
  MANUAL: "人工判定",
  AUTO: "按规则",
  STALE: "已过时",
  ALL: "全部状态",
};
function matchStatus(r: { status: string; detail?: unknown }, f: StatusFilter): boolean {
  if (f === "ALL") return true;
  if (f === "PENDING") return isPending(r);
  if (f === "MANUAL") return r.status === "RESOLVED";
  if (f === "STALE") return r.status === "STALE";
  return !isPending(r) && r.status !== "RESOLVED" && r.status !== "STALE";
}

/** 规则已定（AUTO）、重算后不再出现（STALE）都不算待处理；库还没加 AUTO 状态时按 detail.auto 认 */
export const isPending = (r: { status: string; detail?: unknown }) =>
  r.status === "OPEN" && !(r.detail as { auto?: boolean } | null)?.auto;

/** VID 证据 → 候选表一行的日期与「来源/证据」列：按登记日期排，标出当天是否站点负责人 */
function voteCells(v: Vote): Pick<ConflictRow, "firstDate" | "lastDate" | "note"> {
  const ev = v.evidence;
  if (!ev?.length) return { firstDate: "", lastDate: "", note: v.vids.slice(0, 3).join("、") };
  const dates = ev.map((e) => e.date).filter(Boolean) as string[];
  return {
    firstDate: dates[0] ?? "",
    lastDate: dates[dates.length - 1] ?? "",
    note: ev.map((e) => `${e.date ?? "无日期"} ${e.vid}${e.siteOwner ? " ✓" : ""}`).join("；"),
  };
}
const voteBasis = (v: Vote, label: string) =>
  `${label} ×${v.count}${v.eligible === undefined ? "" : v.eligible ? " · 登记时负责站点" : " · 登记时不负责站点"}`;
type GrabDetail = {
  keyType: "NICKNAME" | "HANDLE";
  owner: string;
  ownerLastDate: string | null;
  grabs: Array<{ bd: string; date: string | null; sheet: string; row: number | null }>;
};
type KeyTypeDetail = {
  country?: string;
  matchKey?: string;
  nicknameOwner?: string;
  nicknameFirstDate?: string | null;
  nicknameLastDate?: string | null;
  handleOwner?: string;
  handleFirstDate?: string | null;
  handleLastDate?: string | null;
};
type HandoverDetail = { country: string; transferDate?: string; handoverDate?: string; date?: string; count: number; samples: string[] };

const dash = (v: unknown) => (v == null || v === "" ? "—" : String(v));

/** review_key 里带的站点：ALIAS:<站点>\u001f<名> / KEYTYPE:<站点>\u001f<名> / GRAB:<类型>:<站点>\u001f<名>。 */
function countryOf(r: ReviewRec): string {
  const d = (r.detail ?? {}) as Record<string, unknown>;
  if (typeof d.country === "string" && d.country) return d.country;
  const withSite = (raw: string) => {
    const at = raw.indexOf("\u001f");
    return at < 0 ? "" : raw.slice(0, at);
  };
  if (r.review_key.startsWith("ALIAS:")) return withSite(r.review_key.slice("ALIAS:".length));
  if (r.review_key.startsWith("KEYTYPE:")) return withSite(r.review_key.slice("KEYTYPE:".length));
  if (r.review_key.startsWith("GRAB:")) return withSite(r.review_key.split(":").slice(2).join(":"));
  return "";
}

/** 这条冲突到底冲在哪个维度上 —— 卡片最顶上那句话。 */
function dimensionOf(r: ReviewRec): string {
  const d = (r.detail ?? {}) as Record<string, unknown>;
  switch (r.review_type) {
    case "VID_DUAL_SOURCE":
      return `冲突维度：VID —— 同一条素材 ${r.subject} 被多个同事登记`;
    case "KEYTYPE_CONFLICT":
      return `冲突维度：昵称 ↔ 用户名 —— 同一个字符串「${r.subject}」既是一个人的昵称、又是另一个人的用户名，两边归属不同`;
    case "PROTECTION_GRAB":
      return `冲突维度：${(d as GrabDetail).keyType === "HANDLE" ? "用户名" : "昵称"} —— 保护期（90 自然天）内有别的同事又登记了这个达人`;
    case "ALIAS_VOTE_CONFLICT":
      return `冲突维度：达人昵称 —— 「${r.subject}」的 VID 证据与现有归属对不上`;
    case "HANDOVER_BOUNDARY":
      return "提示类：发布时间由 VID 反推、又正好落在交接日附近，可能误归（判不判都不影响自动归因结果）";
    default:
      return "";
  }
}

/** 把各种 detail 拍平成统一的候选表。判定下拉的前几项也从这里取。 */
function conflictRows(r: ReviewRec): ConflictRow[] {
  const d = (r.detail ?? {}) as Record<string, unknown>;
  const country = countryOf(r);
  const row = (p: Partial<ConflictRow> & { staff: string; basis: string }): ConflictRow => ({
    country,
    firstDate: "",
    lastDate: "",
    note: "",
    isDefault: false,
    ...p,
  });

  if (r.review_type === "VID_DUAL_SOURCE") {
    const dd = d as unknown as VidDualDetail;
    return (dd.candidates ?? []).map((c) => {
      const a = dd.atRegistration?.find((x) => x.staff === c.staff);
      return row({
        staff: c.staff,
        basis: `VID 登记（${c.role === "EDITOR" ? "剪辑" : "BD"}）`,
        country: c.country || country,
        // 两列口径不同（表头见 ConflictTable）：登记这条 VID 的日期 / 首次接触这个达人的日期。
        // atRegistration 的动作只按广告表昵称匹配，会漏掉换过昵称的行；登记这条 VID 本身就是一次接触，所以取较早者。
        firstDate: c.registerDate ?? "",
        lastDate: a?.actions === undefined ? "" : ([a.firstAction, c.registerDate].filter(Boolean) as string[]).sort()[0] ?? "",
        note: !a ? "" : [
          a.siteOwner ? "登记时负责站点" : "登记时不负责站点",
          a.ownerNow === undefined ? "" : a.ownerNow ? "现负责" : "现不负责",
        ].filter(Boolean).join(" · "),
        isDefault: c.staff === dd.chosen,
      });
    });
  }

  if (r.review_type === "KEYTYPE_CONFLICT") {
    const dd = d as KeyTypeDetail;
    const out: ConflictRow[] = [];
    if (dd.nicknameOwner) {
      out.push(row({
        staff: dd.nicknameOwner,
        basis: "按昵称匹配到的归属",
        firstDate: dd.nicknameFirstDate ?? "",
        lastDate: dd.nicknameLastDate ?? "",
        isDefault: true, // 匹配时昵称优先，所以昵称侧是系统默认
      }));
    }
    if (dd.handleOwner) {
      out.push(row({
        staff: dd.handleOwner,
        basis: "按用户名匹配到的归属",
        firstDate: dd.handleFirstDate ?? "",
        lastDate: dd.handleLastDate ?? "",
      }));
    }
    return out;
  }

  if (r.review_type === "PROTECTION_GRAB") {
    const dd = d as unknown as GrabDetail;
    const out: ConflictRow[] = [
      row({
        staff: dd.owner,
        basis: "当前归属（最早建联）",
        lastDate: dd.ownerLastDate ?? "",
        isDefault: true,
      }),
    ];
    for (const g of dd.grabs ?? []) {
      out.push(row({
        staff: g.bd,
        basis: "保护期内又登记（抢注）",
        lastDate: g.date ?? "",
        note: `${g.sheet}${g.row ? ` 第${g.row}行` : ""}`,
      }));
    }
    return out;
  }

  if (r.review_type === "ALIAS_VOTE_CONFLICT") {
    const dd = d as unknown as AliasVoteDetail;
    if (dd.kind === "multi_bd") {
      const out = dd.votes.map((v) => row({ staff: v.bd, basis: voteBasis(v, "VID 证据"), ...voteCells(v), isDefault: v.bd === dd.chosen }));
      if (dd.registryOwner) out.push(row({ staff: dd.registryOwner, basis: "建联表归属", isDefault: true }));
      return out;
    }
    if (dd.kind === "vs_registry") {
      return [
        row({ staff: dd.vidEvidence.bd, basis: voteBasis(dd.vidEvidence, "VID 证据"), ...voteCells(dd.vidEvidence) }),
        row({ staff: dd.registryOwner, basis: "建联表归属", isDefault: true }),
      ];
    }
    return [
      row({ staff: dd.newVote.bd, basis: voteBasis(dd.newVote, "本次新证据"), ...voteCells(dd.newVote) }),
      row({ staff: dd.existingBd, basis: "已有别名", isDefault: true }),
    ];
  }

  return [];
}

function ConflictTable({ r }: { r: ReviewRec }) {
  const rows = conflictRows(r);
  if (r.review_type === "HANDOVER_BOUNDARY") {
    const dd = (r.detail ?? {}) as unknown as HandoverDetail;
    return (
      <div className="text-xs space-y-0.5">
        <div>站点 {dash(dd.country)} · 实际转移日 {dash(dd.transferDate ?? dd.date)} · 涉及 {dd.count} 行</div>
        <div className="text-muted-foreground">示例：{(dd.samples ?? []).slice(0, 8).join("、") || "—"}</div>
      </div>
    );
  }
  if (!rows.length) {
    return <pre className="text-xs whitespace-pre-wrap text-muted-foreground">{JSON.stringify(r.detail, null, 2).slice(0, 600)}</pre>;
  }
  // VID 证据类冲突（别名冲突）本身没有登记日期 → 整列都空时不显示日期列
  const hasDates = rows.some((c) => c.firstDate || c.lastDate);
  const vidDual = r.review_type === "VID_DUAL_SOURCE";
  return (
    <div className="overflow-x-auto">
      <table className="text-xs w-full">
        <thead>
          <tr className="text-muted-foreground border-b">
            <th className="text-left font-normal py-1 pr-3 w-40">候选归属</th>
            <th className="text-left font-normal pr-3 w-36">依据</th>
            <th className="text-left font-normal pr-3 w-16">站点</th>
            {hasDates && <th className="text-left font-normal pr-3 w-24 whitespace-nowrap">{vidDual ? "登记此 VID" : "首次登记"}</th>}
            {hasDates && (
              <th className="text-left font-normal pr-3 w-24 whitespace-nowrap">
                {vidDual ? (
                  <span className="inline-flex items-center gap-1">
                    首次接触达人
                    <Help label="首次接触达人说明" text={["该同事对这个达人最早一次发样 / 登记", "按广告表昵称匹配，用其他昵称登记的可能漏"]} />
                  </span>
                ) : "最近登记"}
              </th>
            )}
            <th className="text-left font-normal">来源 / 证据</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c, i) => (
            <tr key={`${c.staff}|${c.basis}|${i}`} className="border-b last:border-0">
              <td className="py-1 pr-3 font-medium whitespace-nowrap">
                {c.staff}
                {c.isDefault ? <Badge variant="outline" className="ml-1 h-4 px-1 text-[10px]">系统默认</Badge> : null}
              </td>
              <td className="pr-3 whitespace-nowrap">{c.basis}</td>
              <td className="pr-3 whitespace-nowrap">{dash(c.country)}</td>
              {hasDates && <td className="pr-3 tabular-nums whitespace-nowrap">{dash(c.firstDate)}</td>}
              {hasDates && <td className="pr-3 tabular-nums whitespace-nowrap">{dash(c.lastDate)}</td>}
              <td className="text-muted-foreground">{dash(c.note)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ReviewRow({ r, staff, onSubmitted, open, onToggle }: { r: ReviewRec; staff: string[]; onSubmitted: () => void; open: boolean; onToggle: () => void }) {
  const rows = React.useMemo(() => conflictRows(r), [r]);
  const [bd, setBd] = React.useState(r.manual_bd ?? "");
  const [note, setNote] = React.useState(r.manual_note ?? "");
  const [busy, setBusy] = React.useState(false);
  // 交接边界是提示类：有默认结论、判不判都不改数字，所以不给判定下拉，只给「标记已复核」
  const noPicker = r.review_type === "HANDOVER_BOUNDARY";

  /** 冲突双方 + 忽略排最前（九成判定就在这三项里），其余同事按人员表顺序排后面 */
  const { top, rest } = React.useMemo(() => {
    const seen = new Set<string>();
    const top: string[] = [];
    for (const c of rows) {
      if (c.staff && !seen.has(c.staff)) {
        seen.add(c.staff);
        top.push(c.staff);
      }
    }
    const rest = staff.filter((n) => !seen.has(n));
    return { top, rest };
  }, [rows, staff]);

  const submit = async (value: string) => {
    setBusy(true);
    try {
      const r2 = await feishuAction<{ warning?: string; mirrored: boolean; mirror_warning?: string }>("submit-judgment", {
        review_key: r.review_key,
        manual_bd: value,
        manual_note: note,
      });
      toast.success(`已提交：${r.subject} → ${value}`);
      if (r2.warning) toast.warning(r2.warning);
      if (r2.mirror_warning) toast.warning(r2.mirror_warning);
      onSubmitted();
    } catch (e) {
      toast.error(`提交判定失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const sides = top.slice(0, 3);
  const def = rows.find((c) => c.isDefault)?.staff;
  return (
    <>
      <tr data-row className={`border-t cursor-pointer hover:bg-muted/40 [&>td]:px-2 [&>td]:py-1.5 ${open ? "bg-muted/30" : ""}`} onClick={onToggle}>
        <td className="w-6">
          <button type="button" aria-expanded={open} aria-label={`${open ? "收起" : "展开"} ${r.subject}`} onClick={(e) => { e.stopPropagation(); onToggle(); }} className="text-muted-foreground hover:text-foreground">
            {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
        </td>
        <td className="whitespace-nowrap"><Badge variant="secondary" className="font-normal">{REVIEW_TYPE_LABELS[r.review_type] ?? r.review_type}</Badge></td>
        <td className="whitespace-nowrap text-xs text-muted-foreground">{dimShort(r)}</td>
        <td className="max-w-[16rem] truncate font-medium" title={r.subject}>{r.subject}</td>
        <td className="whitespace-nowrap">{countryOf(r) || "—"}</td>
        <td className="whitespace-nowrap">
          {sides.length ? sides.map((n, x) => (
            <React.Fragment key={n}>
              {x > 0 && <span className="mx-1 text-muted-foreground">⇄</span>}
              <span className={n === def ? "font-medium" : ""} title={n === def ? "系统默认" : undefined}>{n}</span>
            </React.Fragment>
          )) : "—"}
          {top.length > 3 && <span className="ml-1 text-xs text-muted-foreground">+{top.length - 3}</span>}
        </td>
        <td className="max-w-[14rem] truncate text-xs text-muted-foreground" title={r.default_resolution ?? ""}>{r.default_resolution || "—"}</td>
        <td className="whitespace-nowrap tabular-nums text-xs text-muted-foreground">{(r.first_seen_at ?? "").slice(0, 10) || "—"}</td>
        <td className="whitespace-nowrap tabular-nums text-xs text-muted-foreground">{(r.last_seen_at ?? "").slice(0, 10) || "—"}</td>
        <td className="whitespace-nowrap">
          {r.manual_bd ? <span className="text-xs">→ {r.manual_bd}</span> : <Badge variant={isPending(r) ? "destructive" : "outline"} className="font-normal">{isPending(r) ? "待处理" : r.status === "RESOLVED" ? "人工：按默认" : r.status === "STALE" ? "已过时" : "按规则"}</Badge>}
        </td>
      </tr>
      {open && (
        <tr className="bg-muted/20">
          <td />
          <td colSpan={9} className="px-2 pb-3 pt-1">
            <div className="space-y-2">
              <div className="text-xs text-muted-foreground">{dimensionOf(r)}</div>
              <ConflictTable r={r} />
              <div className="flex flex-wrap items-center gap-2 border-t pt-2">
                {!noPicker ? (
                  <select
                    aria-label="判定归属"
                    value={bd}
                    onChange={(e) => setBd(e.target.value)}
                    className="h-8 w-56 rounded-md border border-input bg-background px-2 text-sm"
                  >
                    <option value="">判定归属…</option>
                    {top.map((n) => <option key={`t-${n}`} value={n}>{n}（本条冲突方）</option>)}
                    <option value="忽略">忽略（不归任何人）</option>
                    {rest.length ? (
                      <optgroup label="其他同事">
                        {rest.map((n) => <option key={`r-${n}`} value={n}>{n}</option>)}
                      </optgroup>
                    ) : null}
                  </select>
                ) : null}
                <Input aria-label="备注" value={note} onChange={(e) => setNote(e.target.value)} className="h-8 w-56" placeholder="备注（可选）" />
                {noPicker ? (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => submit("忽略")}>
                    <Check className="h-4 w-4 mr-1.5" />标记已复核
                  </Button>
                ) : (
                  <Button size="sm" disabled={busy || !bd.trim()} onClick={() => submit(bd.trim())}>
                    <Check className="h-4 w-4 mr-1.5" />提交判定
                  </Button>
                )}
                {r.manual_bd ? <span className="text-xs text-muted-foreground">当前判定：{r.manual_bd}{r.manual_note ? `（${r.manual_note}）` : ""}</span> : null}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

/** 主行用的短维度名 */
function dimShort(r: ReviewRec): string {
  const d = (r.detail ?? {}) as Record<string, unknown>;
  switch (r.review_type) {
    case "VID_DUAL_SOURCE": return "VID";
    case "KEYTYPE_CONFLICT": return "昵称↔用户名";
    case "PROTECTION_GRAB": return (d as GrabDetail).keyType === "HANDLE" ? "用户名" : "昵称";
    case "ALIAS_VOTE_CONFLICT": return "达人昵称";
    case "HANDOVER_BOUNDARY": return "交接日";
    default: return "—";
  }
}

export function ReviewPanel({ staffNames = [] }: { staffNames?: string[] }) {
  const [reviews, setReviews] = React.useState<ReviewRec[]>([]);
  const [staff, setStaff] = React.useState<string[]>(staffNames);
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [busy, setBusy] = React.useState<{ action: string; label: string } | null>(null);
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("PENDING");
  const [typeFilter, setTypeFilter] = React.useState("");
  const [expanded, setExpanded] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const r = await feishuAction<{ reviews: ReviewRec[] }>("list-reviews");
      setReviews(r.reviews ?? []);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  React.useEffect(() => { load(); }, [load]);

  // 判定下拉的人员名单从人员表取（含离职：历史冲突可能要判给已离职的同事）。
  // 拿不到就退回调用方传进来的名单，至少冲突双方还在。
  React.useEffect(() => {
    let alive = true;
    feishuAction<{ staff: Array<{ name: string }> }>("list-staff")
      .then((r) => {
        if (alive && r.staff?.length) setStaff(r.staff.map((s) => s.name));
      })
      .catch(() => { /* 下拉里仍有冲突双方与忽略，不打断判定 */ });
    return () => { alive = false; };
  }, []);

  const run = async (action: string, label: string) => {
    setBusy({ action, label });
    try {
      const r = await feishuAction<Record<string, unknown>>(action);
      const warnings = (r.warnings as string[] | undefined) ?? [];
      toast.success(`${label}：${summarize(action, r)}`);
      for (const w of warnings) toast.warning(w);
      await load();
    } catch (e) {
      toast.error(`${label}失败：${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const open = reviews.filter(isPending);
  const types = React.useMemo(
    () => Array.from(new Set(reviews.map((r) => r.review_type))).sort(),
    [reviews],
  );
  const visible = React.useMemo(() => {
    let base = reviews.filter((r) => matchStatus(r, statusFilter));
    if (typeFilter) base = base.filter((r) => r.review_type === typeFilter);
    // 人工判定按判定时间倒序看历史（updated_at 旧版函数不返回时退回最近发现）
    if (statusFilter === "MANUAL") {
      base = [...base].sort((a, b) => (b.updated_at ?? b.last_seen_at ?? "").localeCompare(a.updated_at ?? a.last_seen_at ?? ""));
    }
    return base;
  }, [reviews, statusFilter, typeFilter]);
  const filtered = statusFilter !== "PENDING" || !!typeFilter;

  // 换筛选条件后停在第 7 页会看到空白，统一回第一页
  const pg = usePagedRows(visible, { fallbackRow: 37, reset: [statusFilter, typeFilter] });
  const pageRows = pg.rows;

  return (
    <TooltipProvider delayDuration={120}>
      <PageLoading show={loading || !!busy} text={busy && !loading ? `正在${busy.label}，请稍后…` : undefined} error={err} onRetry={load} />
      <div className="rounded-lg border">
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <span className="text-sm font-medium">归因审查</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            待处理 {open.length} / 共 {reviews.length}{filtered ? ` · 筛选 ${visible.length}` : ""}
          </span>
          <Help label="归因审查说明" text={[
            "一行 = 一条冲突；点行展开看候选归属与依据，再提交判定",
            "判定立即写库，并同步飞书「归因审查」表；人工判定优先级最高、不被自动覆盖",
            "也可在飞书「归因审查」J/K 列填写 → 「读回审查表判定」",
            "回写审查表 = 待处理 + 人工判定；按规则 / 已过时不写",
            "「按规则」= 规则已判，不计待处理：建联表优先 · 保护期 90 天 · 昵称优先 · 只认登记当天是站点负责人的人",
            "证据：登记日期 + VID，✓ = 登记当天是该站点负责人（没填登记日期按 VID 发布日）",
          ]} />
          <select
            aria-label="类型"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="h-8 rounded-md border border-input bg-background px-2 text-sm"
          >
            <option value="">全部类型</option>
            {types.map((t) => (
              <option key={t} value={t}>{REVIEW_TYPE_LABELS[t] ?? t}</option>
            ))}
          </select>
          <select
            aria-label="状态"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            className="h-8 rounded-md border border-input bg-background px-2 text-sm"
          >
            {(Object.keys(STATUS_FILTER_LABELS) as StatusFilter[]).map((k) => (
              <option key={k} value={k}>{STATUS_FILTER_LABELS[k]}（{reviews.filter((r) => matchStatus(r, k)).length}）</option>
            ))}
          </select>
          <Button size="sm" variant="outline" onClick={load} disabled={loading} aria-label="刷新">
            <RotateCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </Button>
          <span className="ml-auto inline-flex flex-wrap items-center gap-2">
            <ReviewExcelPanel reviews={visible} staffNames={staff} onApplied={load} />
            <Button size="sm" variant="outline" onClick={() => run("write-reviews", "回写审查表")} disabled={!!busy}>
              <Upload className="h-4 w-4 mr-1.5" />回写审查表
            </Button>
            <Button size="sm" variant="outline" onClick={() => run("read-judgments", "读回人工判定")} disabled={!!busy}>
              <Download className="h-4 w-4 mr-1.5" />读回审查表判定
            </Button>
            <Button size="sm" variant="outline" onClick={() => run("write-ownership", "更新达人归因表")} disabled={!!busy}>
              <BookUser className="h-4 w-4 mr-1.5" />更新「达人归因表」
            </Button>
          </span>
        </div>
        <div ref={pg.wrapRef} className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr className="[&>th]:px-2 [&>th]:py-1.5 [&>th]:text-left [&>th]:font-medium [&>th]:whitespace-nowrap">
                <th aria-label="展开" />
                <th>类型</th>
                <th>冲突维度</th>
                <th>对象</th>
                <th>站点</th>
                <th>冲突方</th>
                <th>系统默认</th>
                <th>首次发现</th>
                <th>最近发现</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={10} className="py-16 text-center text-sm text-muted-foreground"></td></tr>
              ) : pageRows.length === 0 ? (
                <tr><td colSpan={10} className="py-16 text-center text-sm text-muted-foreground">{err ? "读取失败" : filtered ? "当前筛选下没有审查项" : "没有待处理的审查项"}</td></tr>
              ) : (
                pageRows.map((r) => (
                  <ReviewRow key={r.review_key} r={r} staff={staff} onSubmitted={load}
                    open={expanded === r.review_key} onToggle={() => setExpanded(expanded === r.review_key ? null : r.review_key)} />
                ))
              )}
              {!expanded && <PadRows n={pg.pad} cols={10} h={pg.padH} />}
            </tbody>
          </table>
        </div>
        <PagerBar
          {...pg.nav}
          className="border-t px-3 pb-1.5 pt-1.5"
          info={`${pg.offset + (pageRows.length ? 1 : 0)}–${pg.offset + pageRows.length} / ${visible.length}`}
        />
      </div>
    </TooltipProvider>
  );
}
