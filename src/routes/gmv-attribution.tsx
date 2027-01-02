// GMV 归因 · 归因结果（2026-12-01 改版，原型 https://claude.ai/artifact/KvsctV87ymYF3akLjY1ZTy 第 4 版）
// 两栏：左 KPI → 同事表 → 同事月度图（近 12 个月）；右 环形图 → 未归因达人（拉到底，块内滚动）。
// 数据全部来自归因快照（每天 07:00 算当月（1 号算上月），2、5 号 08:20 上月有变化才重算）（attribution-upload report），不在前端重算归因。
import * as React from "react";
import { PageNav } from "@/components/PageNav";
import { PadRows } from "@/components/PagedTable";
import { createFileRoute } from "@tanstack/react-router";
import { ChevronDown, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Help } from "@/components/reviews/shared";
import { Donut, GREYS, SITE_COLOR, Sparkline, TrendChart, siteShades, type Slice, type StackSeg } from "@/components/attribution/ResultCharts";
import { type AttributionReport, type DutyRow, type RunMeta, type StaffAgg, type UnmatchedTrendRow, dataPrepApi, lastMonth, novidCreators, snapshotApi, unmatchedTrend } from "@/lib/attributionApi";
import { attributionView } from "@/lib/attributionView";
import { invokeFn } from "@/lib/api";
import { ADMIN_ONLY_TIP, useIsAdmin } from "@/lib/account";
import { bySiteOrder } from "@/lib/sites";
import { fmtInt, fmtMoney, fmtRoi } from "@/lib/format";
import { MarginCells } from "@/components/attribution/MarginCells";
import { addMargin, covers, emptyMargin, restOf, sumMargins, type MarginSum } from "@/lib/attr-margin-view";
import { readMargins, recalcMargins } from "@/lib/attrMarginApi";
import type { MarginItem, MarginPayload } from "@/lib/attr-margin.server";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BlockLoading, PageLoading } from "@/components/Loading";

export const Route = createFileRoute("/gmv-attribution")({
  head: () => ({ meta: [{ title: "AR看板 - 业绩" }] }),
  component: GmvAttributionPage,
});

// ---------- 数据 ----------

/** 月度图下拉里的两个非同事选项 */
const PICK_ALL = "__all__", PICK_CARD = "__product_card__";

type Rep = { run: RunMeta | null; summary: AttributionReport | null };
const reportCache = new Map<string, Rep>();
/** 网络层失败（Failed to send a request）重试 1 次 */
async function retry<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (!/Failed to send|fetch/i.test((e as Error).message)) throw e;
    await new Promise((r) => setTimeout(r, 800));
    return f();
  }
}
/** 多个月一次请求（1202.453，原每月一个请求、12 个并发）；新函数未部署时退回逐月 */
async function getReports(ms: string[], force = false): Promise<Record<string, Rep>> {
  const need = [...new Set(ms)].filter((m) => force || !reportCache.has(m));
  if (need.length) {
    try {
      const r = await retry(() => invokeFn<{ reports?: Record<string, Rep> }>("attribution-upload", { action: "reports", months: need }, { timeout: 60000 }));
      if (!r.reports) throw new Error("no reports");
      for (const m of need) reportCache.set(m, r.reports[m] ?? { run: null, summary: null });
    } catch {
      for (const m of need) reportCache.set(m, await retry(() => snapshotApi.report(m)));
    }
  }
  return Object.fromEntries(ms.map((m) => [m, reportCache.get(m) ?? { run: null, summary: null }]));
}
function shiftMonth(m: string, d: number) {
  const [y, mo] = m.split("-").map(Number);
  const t = new Date(Date.UTC(y, mo - 1 + d, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}`;
}
const recentMonths = (anchor: string, n: number) => Array.from({ length: n }, (_, i) => shiftMonth(anchor, i - n + 1));

type Merged = {
  staff: Array<StaffAgg & { key: string }>;
  totals: { gmv: number; cost: number; orders: number };
  productCard: number;
  other: number;
  unmatched: number;
  own: number;
  ownSplit: boolean; // 所选月份的快照是否都已拆出自有素材
  byType: Array<{ country: string; bucket: string; gmv: number; cost: number; orders: number }>;
};
function merge(reps: AttributionReport[]): Merged {
  const staff = new Map<string, StaffAgg & { key: string }>();
  const out: Merged = { staff: [], totals: { gmv: 0, cost: 0, orders: 0 }, productCard: 0, other: 0, unmatched: 0, own: 0, ownSplit: true, byType: [] };
  for (const r of reps) {
    out.totals.gmv += r.totals.gmv; out.totals.cost += r.totals.cost; out.totals.orders += r.totals.orders;
    out.productCard += r.product_card.gmv; out.other += r.other?.gmv ?? 0; out.unmatched += r.unmatched.gmv;
    if (r.own) out.own += r.own.gmv; else out.ownSplit = false;
    for (const t of r.by_type ?? []) out.byType.push(t);
    for (const s of r.staff) {
      const key = `${s.staff_name}|${s.role}`;
      const e = staff.get(key) ?? { ...s, key, gmv: 0, cost: 0, orders: 0, by_match: {}, by_country: [] };
      e.active = e.active || s.active; // 多选月份时，任一所选月份在职就按在职显示（1227.813）
      e.gmv += s.gmv; e.cost += s.cost; e.orders += s.orders;
      for (const [k, v] of Object.entries(s.by_match)) e.by_match[k as keyof typeof e.by_match] = (e.by_match[k as keyof typeof e.by_match] ?? 0) + (v ?? 0);
      for (const c of s.by_country) {
        const x = e.by_country.find((y) => y.country === c.country);
        if (x) { x.gmv += c.gmv; x.cost += c.cost; x.orders += c.orders; } else e.by_country.push({ ...c });
      }
      staff.set(key, e);
    }
  }
  out.staff = [...staff.values()];
  return out;
}
const vidGmv = (s: StaffAgg) => (s.by_match.VID ?? 0) + (s.by_match.ALIAS_VID ?? 0) + (s.by_match.MANUAL_VID ?? 0);
const regGmv = (s: StaffAgg) => (s.by_match.REGISTRY ?? 0) + (s.by_match.ALIAS_MANUAL ?? 0) + (s.by_match.MANUAL ?? 0);
/** 达人归因（无素材）：建联归属 BD 只发样、没回收过素材（1201.439 单列） */
const novidGmv = (s: StaffAgg) => s.by_match.REGISTRY_NOVID ?? 0;

// ---------- 小部件 ----------

function MonthPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  const opts = recentMonths(lastMonth(), 12).concat(shiftMonth(lastMonth(), 1)).reverse();
  const label = value.length === 1 ? value[0] : `${[...value].sort()[0]} 等 ${value.length} 个月`;
  return (
    <div ref={ref} className="relative">
      <Button size="sm" variant="outline" className="h-8" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {label}<ChevronDown className="ml-1 h-3.5 w-3.5" />
      </Button>
      {open && (
        <div role="listbox" aria-multiselectable="true" className="absolute z-20 mt-1 grid w-40 gap-0.5 rounded-md border bg-popover p-2 text-sm shadow-md">
          {opts.map((m) => (
            <label key={m} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-muted">
              <input type="checkbox" checked={value.includes(m)} onChange={(e) => {
                const next = e.target.checked ? [...value, m] : value.filter((x) => x !== m);
                if (next.length) onChange(next.sort());
              }} />
              {m}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function Kpi({ label, value, help }: { label: string; value: string; help?: string[] }) {
  return (
    <div className="grid gap-0.5 px-4 py-3">
      <div className="flex items-center gap-1 text-xs text-muted-foreground">{label}{help && <Help label={`${label}说明`} text={help} />}</div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function SiteBar({ s, site, main }: { s: StaffAgg; site: string; main: string[] | "ALL" }) {
  const isMain = (c: string) => main === "ALL" || main.includes(c);
  const ent = s.by_country.filter((c) => c.gmv > 0 && (!site || c.country === site));
  const total = ent.reduce((a, c) => a + c.gmv, 0) || 1;
  // 配色与下方月度图共用 siteShades（负责站点深浅绿、其他深浅灰）
  const { order, color } = siteShades(ent, isMain);
  const ord = order.map((k) => ent.find((c) => c.country === k)!);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-label={`${s.staff_name} 站点分布`} data-sitebar className="flex h-2.5 w-32 overflow-hidden rounded bg-muted">
          {ord.map((c) => <span key={c.country} style={{ width: `${(c.gmv / total) * 100}%`, background: color[c.country] }} />)}
        </button>
      </TooltipTrigger>
      <TooltipContent className="text-xs">
        <div className="grid grid-cols-[auto_auto_auto] gap-x-3 tabular-nums">
          {ord.map((c) => (
            <React.Fragment key={c.country}>
              <span className={isMain(c.country) ? "font-semibold" : "text-muted-foreground"}><span style={{ color: color[c.country] }}>■</span> {c.country}</span>
              <span className="text-right">{fmtMoney(c.gmv)}</span>
              <span className="text-right text-muted-foreground">{((c.gmv / total) * 100).toFixed(1)}%</span>
            </React.Fragment>
          ))}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function ListError({ msg, onRetry }: { msg: string; onRetry: () => void }) {
  return (
    <span role="alert" className="inline-flex flex-col items-center gap-2">
      <span className="text-destructive">读取失败：{msg}</span>
      <Button size="sm" variant="outline" className="h-7" onClick={onRetry}>重试</Button>
    </span>
  );
}

// ---------- 页面 ----------

function GmvAttributionPage() {
  const views = React.useSyncExternalStore(attributionView.subscribe, attributionView.getSnapshot, attributionView.getServerSnapshot);
  const view = views.user;
  const [months, setMonths] = React.useState<string[]>([view.month]);
  const [site, setSite] = React.useState("");
  const [reps, setReps] = React.useState<Array<{ month: string; run: RunMeta | null; summary: AttributionReport | null }>>([]);
  const [trendReps, setTrendReps] = React.useState<Record<string, AttributionReport | null>>({});
  const [mainSites, setMainSites] = React.useState<Record<string, string[] | "ALL">>({});
  const [unmatched, setUnmatched] = React.useState<{ months: string[]; rows: UnmatchedTrendRow[] } | null>(null);
  const [picked, setPicked] = React.useState<string>("");
  const [panel, setPanel] = React.useState<"unmatched" | "novid">("unmatched");
  const [duties, setDuties] = React.useState<DutyRow[] | null>(null);
  const [listSite, setListSite] = React.useState("");
  const [listStaff, setListStaff] = React.useState("");
  const [novid, setNovid] = React.useState<Awaited<ReturnType<typeof novidCreators>>["rows"] | null>(null);
  const [listErr, setListErr] = React.useState<{ unmatched?: string; novid?: string }>({});
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [showOthers, setShowOthers] = React.useState(false);
  const [listPage, setListPage] = React.useState(0);
  const [listSize, setListSize] = React.useState(12);
  const listRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // 表头约 28px，每行固定 26px
    const ro = new ResizeObserver(([e]) => setListSize(Math.max(5, Math.floor((e.contentRect.height - 28) / 26))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  React.useEffect(() => { setListPage(0); }, [panel, site, months, listSite, listStaff]);
  const [chartSpan, setChartSpan] = React.useState<6 | 12 | 24>(12);
  const [chartReps, setChartReps] = React.useState<Record<string, AttributionReport | null>>({});
  const [chartState, setChartState] = React.useState<{ loading: boolean; err: string }>({ loading: true, err: "" });
  const [chartTry, setChartTry] = React.useState(0);
  React.useEffect(() => {
    let live = true;
    setChartState({ loading: true, err: "" });
    const ms = recentMonths(shiftMonth(lastMonth(), 1), chartSpan);
    getReports(ms)
      .then((got) => { if (live) { setChartReps(Object.fromEntries(ms.map((m) => [m, got[m]?.summary ?? null]))); setChartState({ loading: false, err: "" }); } })
      .catch((e) => { if (live) setChartState({ loading: false, err: (e as Error).message }); });
    return () => { live = false; };
  }, [chartSpan, chartTry]);
  // 图表按容器实际宽度画（1:1 不缩放，字不再被压小）
  const chartRef = React.useRef<HTMLDivElement>(null);
  const [chartW, setChartW] = React.useState(900);
  React.useEffect(() => {
    const el = chartRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setChartW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  });
  const anchor = [...months].sort().at(-1)!;
  const trendMonths = recentMonths(anchor, 12);

  // 快速切月份时只认最后一次请求：先发后到的旧月份结果全部丢弃（1222.724）
  const reqId = React.useRef(0);
  // 右侧两个列表单独读（失败可单独重试，1222.725）；live 判断同上
  const unmatchedMonth = React.useRef("");
  const loadUnmatched = React.useCallback((a: string) => {
    const id = reqId.current;
    const live = () => id === reqId.current;
    setListErr((e) => ({ ...e, unmatched: undefined }));
    if (unmatchedMonth.current !== a) setUnmatched(null);
    unmatchedMonth.current = a;
    unmatchedTrend(a).then((r) => { if (live()) setUnmatched(r); })
      .catch((e) => { if (live()) { setUnmatched(null); setListErr((x) => ({ ...x, unmatched: (e as Error).message })); } });
  }, []);
  const loadNovid = React.useCallback((ms: string[]) => {
    const id = reqId.current;
    const live = () => id === reqId.current;
    setListErr((e) => ({ ...e, novid: undefined }));
    setNovid(null);
    novidCreators(ms).then((r) => { if (live()) setNovid(r.rows); })
      .catch((e) => { if (live()) setListErr((x) => ({ ...x, novid: (e as Error).message })); });
  }, []);
  // 重算只给管理员（1221.713，后端同样校验）
  const canRefresh = useIsAdmin();
  // 样品成本 / 预估毛利（仅管理员，1227.808）：和归因数据同时读、一起显示（1228.842）；过期的站点再逐个重算，算完一个补一个
  const [margins, setMargins] = React.useState<{ items: MarginItem[]; pending: string; errs: string[] }>({ items: [], pending: "", errs: [] });
  const showMargins = React.useCallback(async (read: MarginPayload | Promise<MarginPayload>) => {
    const id = reqId.current;
    const live = () => id === reqId.current;
    if (read instanceof Promise) setMargins({ items: [], pending: "读取中", errs: [] });
    try {
      const got = read instanceof Promise ? await read : read;
      if (!live()) return;
      const put = (items: MarginItem[], left: number) => setMargins({ items, pending: left ? "计算中" : "", errs: [] });
      put(got.items, got.stale.length);
      const errs = await recalcMargins(got, put, live);
      if (live() && errs.length) setMargins((x) => ({ ...x, pending: "", errs }));
    } catch (e) {
      if (live()) setMargins((x) => ({ ...x, pending: "", errs: [(e as Error).message] }));
    }
  }, []);
  const load = React.useCallback(async (ms: string[], force = false) => {
    const id = ++reqId.current;
    const live = () => id === reqId.current;
    setLoading(true);
    setErr("");
    try {
      const a = [...ms].sort().at(-1)!;
      const tms = recentMonths(a, 12);
      const read = canRefresh ? readMargins(ms, force) : null;
      read?.catch(() => undefined); // 失败由 showMargins 显示，不影响归因数据
      const got = await getReports([...ms, ...tms], force);
      // 最多多等 5 秒，毛利读得慢时不挡住归因数据
      const margin = read && (await Promise.race([read.catch(() => null), new Promise<null>((ok) => setTimeout(() => ok(null), 5000))]));
      if (!live()) return;
      setReps(ms.map((m) => ({ month: m, ...got[m] })));
      attributionView.patch("user", { month: a });
      setTrendReps(Object.fromEntries(tms.map((m) => [m, got[m]?.summary ?? null])));
      if (read) void showMargins(margin ?? read);
      loadUnmatched(a);
      loadNovid(ms);
      dataPrepApi.targets(a).then((r) => {
        if (!live()) return;
        const m: Record<string, string[] | "ALL"> = {};
        // 按 姓名+角色：同一个人可有 BD 与剪辑两行（如阿南），负责站点不能互相覆盖
        for (const t of r.targets) {
          const sites = (t.sites ?? []).map((x) => x.toUpperCase());
          const k = `${t.staff_name}|${t.role}`;
          if (t.month !== "*" || !m[k]) m[k] = sites.includes("ALL") ? "ALL" : sites;
        }
        setMainSites(m);
        setDuties(r.duties ?? null);
      }).catch(() => undefined);
    } catch (e) {
      if (live()) setErr((e as Error).message);
    } finally {
      if (live()) setLoading(false);
    }
  }, [loadUnmatched, loadNovid, showMargins, canRefresh]);
  React.useEffect(() => { load(months); }, [load, months]);
  // 默认月份（上月）还没数据时自动往前退，最多 3 个月；用户自己选过月份后不再自动改
  const autoBack = React.useRef(0);
  const [userPicked, setUserPicked] = React.useState(false);
  React.useEffect(() => {
    if (userPicked || loading || months.length !== 1 || !reps.length || autoBack.current >= 3) return;
    const r = reps[0];
    if (r.month === months[0] && (!r.summary || !r.summary.totals.gmv)) {
      autoBack.current++;
      setMonths([shiftMonth(months[0], -1)]);
    }
  }, [reps, loading, months, userPicked]);

  const refresh = async () => {
    attributionView.patch("user", { refreshing: true, refreshStartedAt: Date.now(), refreshSecs: 0, refreshProgress: null });
    try {
      await snapshotApi.refreshAsync(anchor, "MANUAL", (s, progress) => attributionView.patch("user", { refreshSecs: s, refreshProgress: progress ?? null }));
      toast.success(`${anchor} 归因快照已更新`);
    } catch (e) {
      toast.error(`重新计算失败：${(e as Error).message}`);
    } finally {
      attributionView.patch("user", { refreshing: false, refreshProgress: null });
      await load(months, true);
    }
  };

  const summaries = reps.map((r) => r.summary).filter((x): x is AttributionReport => !!x);
  const missing = reps.filter((r) => !r.summary).map((r) => r.month);
  const M = merge(summaries);
  const sitesWithData = [...new Set(M.byType.filter((t) => t.gmv > 0).map((t) => t.country).filter(Boolean))].sort(bySiteOrder);

  // 站点筛选：KPI 与类别按 by_type（站点 × 桶）汇总；同事按 by_country
  const bt = site ? M.byType.filter((t) => t.country === site) : M.byType;
  const sumB = (b: string[]) => bt.filter((t) => b.includes(t.bucket)).reduce((a, t) => a + t.gmv, 0);
  const tot = site ? { gmv: bt.reduce((a, t) => a + t.gmv, 0), cost: bt.reduce((a, t) => a + t.cost, 0), orders: bt.reduce((a, t) => a + t.orders, 0) } : M.totals;
  // 负责人 12-30：在职同事全部列出，没有归因 GMV 的也列（如 US 黄汝桦：没投 GMV Max，只有发样成本）
  // 选了单个站点时，只补负责该站或在该站有发样的同事
  const mg = sumMargins(margins.items, reps.map((r) => r.month), site);
  const selMonths = summaries.length ? reps.filter((r) => r.summary).map((r) => r.month) : [];
  const dutyIn = (name: string, c: string) => (duties ?? []).some((d) => d.staff_name === name && (!c || d.country === c)
    && selMonths.some((m) => d.start_date.slice(0, 7) <= m && (!d.end_date || d.end_date.slice(0, 7) >= m)));
  // 快照生成后才登记的同事（所选月份已负责站点、快照里还没有这个人）也补上，资料取自其他月份快照
  const lateStaff = new Map<string, StaffAgg & { key: string }>();
  for (const rep of [...Object.values(trendReps), ...Object.values(chartReps)]) for (const s of rep?.staff ?? []) {
    const key = `${s.staff_name}|${s.role}`;
    if (s.active && s.role === "BD" && !M.staff.some((x) => x.staff_name === s.staff_name) && dutyIn(s.staff_name, "")) lateStaff.set(key, { ...s, key, gmv: 0, cost: 0, orders: 0, by_match: {}, by_country: [] });
  }
  const listed = (s: StaffAgg & { key: string }) => s.active && (!site || (s.role === "BD" && dutyIn(s.staff_name, site)) || (mg.get(s.key)?.sample_orders ?? 0) > 0);
  const staffRows = [...M.staff, ...lateStaff.values()]
    .map((s) => {
      const c = site ? s.by_country.find((x) => x.country === site) : null;
      return { s, gmv: site ? c?.gmv ?? 0 : s.gmv, cost: site ? c?.cost ?? 0 : s.cost, orders: site ? c?.orders ?? 0 : s.orders };
    })
    .filter((r) => r.gmv > 0 || listed(r.s))
    .sort((a, b) => b.gmv - a.gmv);
  // 离职同事收进「其他」，点开后列在「其他」各分类行下方（1203.471、1225.791 负责人定）
  const activeRows = staffRows.filter((r) => r.s.active);
  const otherRows = staffRows.filter((r) => !r.s.active);
  // 「其他」= 离职同事 + 没归到人的各桶，使同事表合计 = 全部广告 GMV（1203.472 负责人定）
  const bucketRow = (label: string, b: string) => {
    const xs = bt.filter((t) => t.bucket === b);
    return { label, bucket: b, gmv: xs.reduce((a, t) => a + t.gmv, 0), cost: xs.reduce((a, t) => a + t.cost, 0), orders: xs.reduce((a, t) => a + t.orders, 0) };
  };
  const bucketRows = [bucketRow("未归因达人", "UNMATCHED"), bucketRow("未归因自有素材", "OWN"), bucketRow("商品卡", "PRODUCT_CARD"), bucketRow("图片/直播", "OTHER")].filter((x) => x.gmv || x.cost);
  const otherSum = [...otherRows, ...bucketRows].reduce((a, r) => ({ gmv: a.gmv + r.gmv, cost: a.cost + r.cost, orders: a.orders + r.orders }), { gmv: 0, cost: 0, orders: 0 });
  // 预估毛利：每行按订单数核对，对不上（站点没算完 / 2026-08 前）显示「—」
  const mgOf = (key: string, orders: number): MarginSum | null => { const m = mg.get(key); return covers(m, orders) ? m : null; };
  const mgAll = [...mg.values()].reduce(addMargin, emptyMargin());
  const mgTotal = covers(mgAll, tot.orders) ? mgAll : null;
  const mgOther = mgTotal ? restOf(mg, activeRows.map((r) => r.s.key)) : null;
  const mgRest = mgTotal ? restOf(mg, [...staffRows.map((r) => r.s.key), ...bucketRows.map((b) => b.bucket)]) : null;
  const mgItems = margins.items.filter((x) => reps.some((r) => r.month === x.month) && (!site || x.site === site)).sort((a, b) => a.month.localeCompare(b.month) || bySiteOrder(a.site, b.site));
  const mgStatus = reps.map((r) => r.month).sort().flatMap((m) => {
    const xs = mgItems.filter((x) => x.month === m), est = xs.filter((x) => !x.actual), fee = xs.filter((x) => x.storage_est || x.tax_est);
    return xs.length ? [
      est.length ? `${m} 预估，结算率 ${est.map((x) => `${x.site} ${Math.floor(x.settled * 100)}%`).join(" · ")}` : `${m} 已按实际结算`,
      ...(fee.length ? [`${m} 仓储费 / 税筹没登记，用最近登记月：${fee.map((x) => x.site).join("、")}`] : []),
    ] : [];
  });
  const vidAll = M.staff.reduce((a, s) => a + vidGmv(s), 0);
  const regAll = M.staff.reduce((a, s) => a + regGmv(s), 0);
  const novidAll = M.staff.reduce((a, s) => a + novidGmv(s), 0);
  const slices: Slice[] = site
    ? [
        { label: "归到同事", value: sumB(["STAFF"]), color: "#16675a" },
        { label: "未归因达人", value: sumB(["UNMATCHED"]), color: "#b7791f" },
        { label: "未归因自有素材", value: sumB(["OWN"]), color: "#8d9692" },
        { label: "商品卡", value: sumB(["PRODUCT_CARD"]), color: "#2f5fd0" },
        { label: "图片/直播", value: sumB(["OTHER"]), color: "#8aa6e8" },
      ]
    : [
        { label: "VID 直接归因", value: vidAll, color: "#16675a" },
        { label: "达人归因", value: regAll, color: "#4aa596" },
        { label: "只发样达人", value: novidAll, color: "#9dd1c6" },
        { label: "未归因达人", value: M.unmatched, color: "#b7791f" },
        { label: "未归因自有素材", value: M.own, color: "#8d9692" },
        { label: "商品卡", value: M.productCard, color: "#2f5fd0" },
        { label: "图片/直播", value: M.other, color: "#8aa6e8" },
      ];
  const sliceHelp: Record<string, string> = {
    "VID 直接归因": "视频 ID 命中同事登记 / 剪辑表（含 VID 推断别名、白名单按 VID 指定）",
    "达人归因": "按登记的达人昵称/用户名命中，归属 BD 回收过该达人素材；含白名单按达人指定",
    "只发样达人": "按建联归属归到 BD（含交接后的新 BD），但该 BD 本人截至当月月末对这个达人没登记过 VID（之后回收不改以前月份）；右侧「只发样达人」看明细",
    "归到同事": "按站点筛选时不拆 VID / 达人",
    "未归因达人": "未建联达人：达人视频没命中 VID 和达人登记（含白名单「不归给 · 任何人」，如 win 系），可建联",
    "未归因自有素材": M.ownSplit ? "剪辑表「发布账号表」里的账号（主号/小号/渠道号/橱窗号）的视频，剪辑没登记 VID；BD 登记的 VID、达人登记都不算" : "12-01 前生成的快照未拆出，仍在「未归因达人」里；重算后拆出",
    "商品卡": "创意类型 = 商品卡片，不归人",
    "图片/直播": "图片、直播素材没命中 VID 和达人用户名（含认不出的创意类型）",
  };
  const people = slices.slice(0, site ? 1 : 3).reduce((a, x) => a + x.value, 0);

  // 同事月度走势
  const trendOf = (name: string, role: string) => trendMonths.map((m) => {
    const st = trendReps[m]?.staff.find((x) => x.staff_name === name && x.role === role);
    const c = site ? st?.by_country.find((x) => x.country === site) : null;
    return { gmv: site ? c?.gmv ?? 0 : st?.gmv ?? 0, cost: site ? c?.cost ?? 0 : st?.cost ?? 0 };
  });
  // 图表对象：全部 / 商品卡按 by_type 汇总（与上表「合计」「商品卡」同口径），其余为同事（1230.852）
  const pickedGroup = picked === PICK_ALL || picked === PICK_CARD ? picked : "";
  const pickedKey = pickedGroup || (staffRows.some((r) => r.s.key === picked) ? picked : staffRows[0]?.s.key ?? PICK_ALL);
  const pickedRow = staffRows.find((r) => r.s.key === pickedKey);
  // 大图：自己的时间范围（不跟上方月份筛选），只画有快照的月份（1202.462）
  const chartAll = recentMonths(shiftMonth(lastMonth(), 1), chartSpan);
  const chartMonths = chartAll.filter((m) => !!chartReps[m]);
  const pickedTrend = !pickedRow
    ? chartMonths.map((m) => {
        const by = new Map<string, { country: string; gmv: number; cost: number }>();
        for (const t of chartReps[m]?.by_type ?? []) {
          if ((site && t.country !== site) || (pickedKey === PICK_CARD && t.bucket !== "PRODUCT_CARD")) continue;
          const c = by.get(t.country) ?? { country: t.country, gmv: 0, cost: 0 };
          c.gmv += t.gmv; c.cost += t.cost;
          by.set(t.country, c);
        }
        const xs = [...by.values()].sort((a, b) => b.gmv - a.gmv);
        return { gmv: xs.reduce((a, x) => a + x.gmv, 0), cost: xs.reduce((a, x) => a + x.cost, 0), by: xs };
      })
    : chartMonths.map((m) => {
        const st = chartReps[m]?.staff.find((x) => x.staff_name === pickedRow.s.staff_name && x.role === pickedRow.s.role);
        const c = site ? st?.by_country.find((x) => x.country === site) : null;
        return { gmv: site ? c?.gmv ?? 0 : st?.gmv ?? 0, cost: site ? c?.cost ?? 0 : st?.cost ?? 0, by: (st?.by_country ?? []).filter((x) => !site || x.country === site) };
      });
  // 月度柱按站点堆叠：颜色取自同事表该行「站点分布」条（同一 siteShades），只在图里出现的站点接在后面
  const pickedStacks: StackSeg[][] = (() => {
    const main = !pickedRow ? "ALL" : mainSites[`${pickedRow.s.staff_name}|${pickedRow.s.role}`] ?? (pickedRow.s.role === "EDITOR" ? "ALL" : []);
    const isMain = (c: string) => main === "ALL" || main.includes(c);
    const ent = (pickedRow?.s.by_country ?? []).filter((c) => c.gmv > 0 && (!site || c.country === site));
    // 只有消耗没有 GMV 的站点也进浮层（柱子不画），颜色同样接在后面
    const extra = [...new Set(pickedTrend.flatMap((t) => t.by.filter((x) => x.gmv > 0 || x.cost > 0).map((x) => x.country)))];
    const { order, color } = siteShades(ent, isMain, extra);
    return pickedTrend.map((t) => order
      .map((k) => t.by.find((x) => x.country === k))
      .filter((x): x is NonNullable<typeof x> => !!x && (x.gmv > 0 || x.cost > 0))
      .map((x) => ({ key: x.country, gmv: x.gmv, cost: x.cost, color: color[x.country] })));
  })();

  // 未归因达人：所选月份 GMV + 近 30 天日走势（悬停近 12 个月）；右栏拉到底，块内滚动
  const unAll = (unmatched?.rows ?? [])
    .map((r) => {
      // 折线 = 近 30 天日 GMV（站点日报开始前的 null 不画）；函数未部署新版时退回 12 个月
      const firstDay = r.daily ? r.daily.findIndex((v) => v != null) : -1;
      const spark = !r.daily ? trendMonths.map((m) => r.by_month[m] ?? 0) : firstDay >= 0 ? r.daily.slice(firstDay).map((v) => v ?? 0) : [];
      return { ...r, cur: months.reduce((a, m) => a + (r.by_month[m] ?? 0), 0), series: trendMonths.map((m) => r.by_month[m] ?? 0), spark };
    })
    .filter((r) => r.cur > 0)
    .sort((a, b) => b.cur - a.cur);
  // 右栏筛选（1225.796 负责人定）：站点 × 同事，先筛后分页。顶部选了站点时站点框跟随并锁定，两处不会矛盾。
  // 同事：只发样达人 = 归属同事；未归因达人没有归属 → 所选月份里负责过该站点的人（起止日都含当天）
  const dutyStaffOf = (c: string): string[] => duties
    ? duties.filter((d) => d.country === c && months.some((m) => d.start_date <= `${m}-31` && (!d.end_date || d.end_date >= `${m}-01`))).map((d) => d.staff_name)
    // attribution-upload 未部署新版时没有时段，退回「绩效配置表」左侧负责站点里在职的 BD
    : Object.entries(mainSites).filter(([k, v]) => Array.isArray(v) && v.includes(c) && M.staff.some((s) => s.key === k && s.active)).map(([k]) => k.split("|")[0]);
  const panelSource = (panel === "unmatched" ? unAll : novid ?? []) as Array<{ country: string }>;
  const listSites = [...new Set(panelSource.map((r) => r.country))].sort(bySiteOrder);
  const curSite = site || (listSites.includes(listSite) ? listSite : "");
  const listStaffs = [...new Set(panel === "novid"
    ? (novid ?? []).filter((r) => !curSite || r.country === curSite).map((r) => r.staff)
    : (curSite ? [curSite] : listSites).flatMap(dutyStaffOf))].sort((a, b) => a.localeCompare(b, "zh"));
  const curStaff = listStaffs.includes(listStaff) ? listStaff : "";
  const goneStaff = (n: string) => panel === "novid" && M.staff.some((s) => s.staff_name === n) && !M.staff.some((s) => s.staff_name === n && s.active);
  const unRows = unAll.filter((r) => (!curSite || r.country === curSite) && (!curStaff || dutyStaffOf(r.country).includes(curStaff)));
  // 右栏分页：每页行数按容器实际高度算（与左栏等高、不出滚动条，1203.472）
  const nvAll = (novid ?? []).filter((r) => (!curSite || r.country === curSite) && (!curStaff || r.staff === curStaff));
  const listTotal = panel === "unmatched" ? unRows.length : nvAll.length;
  const listPages = Math.max(1, Math.ceil(listTotal / listSize));
  const listCur = Math.min(listPage, listPages - 1);
  const unShow = unRows.slice(listCur * listSize, (listCur + 1) * listSize);
  const nvShow = nvAll.slice(listCur * listSize, (listCur + 1) * listSize);
  const run = reps.find((r) => r.month === anchor)?.run ?? null;
  const refreshing = view.refreshing;

  // 同一人另一角色还在职（如阿南：剪辑停用、BD 在职）→ 是转岗，不是离职
  const offTag = (name: string) => (M.staff.some((x) => x.staff_name === name && x.active) ? "转岗" : "离职");
  const pickOption = ({ s }: (typeof staffRows)[number]) => (
    <SelectItem key={s.key} value={s.key}>
      {s.staff_name}
      {staffRows.some((r) => r.s.staff_name === s.staff_name && r.s.key !== s.key) && <span className="ml-1 text-xs text-muted-foreground">{s.role === "EDITOR" ? "剪辑" : "BD"}</span>}
      {!s.active && <span className="ml-1 rounded bg-muted px-1 text-[11px] font-normal text-muted-foreground">{offTag(s.staff_name)}</span>}
    </SelectItem>
  );
  const staffRow = ({ s, gmv, cost, orders }: (typeof staffRows)[number]) => {
    // 只取有快照的月份（没快照的月份不当 0 画，1202.462）
    const series = trendOf(s.staff_name, s.role).filter((_, i) => !!trendReps[trendMonths[i]]).map((x) => x.gmv);
    return (
      <tr key={s.key} className={`border-t [&>td]:px-2 [&>td]:py-1.5 ${s.active ? "" : "text-muted-foreground"} ${s.key === pickedKey ? "bg-muted/40" : ""}`}>
        <td className={`whitespace-nowrap ${s.active ? "" : "!pl-8"}`}>{s.staff_name}<span className="ml-1.5 rounded bg-muted px-1.5 text-[11px] text-muted-foreground">{s.role === "EDITOR" ? "剪辑" : "BD"}</span>{!s.active && <span className="ml-1 rounded bg-muted px-1.5 text-[11px]">{offTag(s.staff_name)}</span>}</td>
        <td className="text-right font-semibold">{fmtMoney(gmv)}</td>
        <td className="text-right">{fmtMoney(cost)}</td>
        <td className="text-right">{fmtRoi(gmv, cost)}</td>
        <td className="text-right">{fmtInt(orders)}</td>
        {canRefresh && <MarginCells m={mgOf(s.key, orders)} gmv={gmv} name={s.staff_name} pending={margins.pending} />}
        <td className="text-right">{site ? "—" : fmtMoney(vidGmv(s))}</td>
        <td className="text-right">{site ? "—" : fmtMoney(regGmv(s))}</td>
        <td className={`text-right ${s.active && novidGmv(s) > 0 ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}`}>{site ? "—" : fmtMoney(novidGmv(s))}</td>
        <td><SiteBar s={s} site={site} main={mainSites[`${s.staff_name}|${s.role}`] ?? (s.role === "EDITOR" ? "ALL" : [])} /></td>
        <td>
          <button type="button" aria-label={`${s.staff_name} 月度走势`} className={`rounded border px-1 ${s.key === pickedKey ? "border-primary" : ""}`} onClick={() => setPicked(s.key)}>
            <Sparkline values={series} color={s.active ? "#16675a" : "#8d9692"} />
          </button>
        </td>
      </tr>
    );
  };

  return (
    <TooltipProvider delayDuration={120}>
      <div className="space-y-3">
        <PageLoading show={loading} error={err} onRetry={() => void load(months, true)} />
        <div className="flex flex-wrap items-center gap-2">
          <MonthPicker value={months} onChange={(v) => { setUserPicked(true); setMonths(v); }} />
          <div className="flex flex-wrap gap-1" role="group" aria-label="站点">
            <Button size="sm" variant={site ? "outline" : "secondary"} className="h-8 px-2.5" onClick={() => setSite("")}>全部站点</Button>
            {sitesWithData.map((c) => (
              <Button key={c} size="sm" variant={site === c ? "secondary" : "outline"} className="h-8 px-2.5" onClick={() => setSite(c)}>{c}</Button>
            ))}
          </div>
          <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
            <span className={`inline-block h-2 w-2 rounded-full ${run?.status === "READY" ? "bg-emerald-500" : "bg-amber-500"}`} />
            {run?.finished_at ? `上次刷新 ${new Date(run.finished_at).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}` : "尚未刷新"}
            <Help label="刷新说明" text={["来源：归因快照，每天 07:00 只算当月，1 号算上月；2、5 号 08:20 上月数据有变化才重算", "输入：上传的 GMV MAX 导出表 + 飞书建联/剪辑登记 + 人工白名单", "「重新计算」只算所选月份里最近的一个月", ...(missing.length ? [`${missing.join("、")} 没有快照`] : [])]} />
          </span>
          <Button size="sm" variant="outline" className="h-8" onClick={refresh} disabled={loading || refreshing || !canRefresh} title={canRefresh ? undefined : ADMIN_ONLY_TIP}>
            <RefreshCw className={`mr-1 h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />{refreshing ? `计算中 ${view.refreshProgress?.total ? `${Math.round(((view.refreshProgress.total - view.refreshProgress.remaining) / view.refreshProgress.total) * 100)}%` : ""}` : "重算"}
          </Button>
        </div>

        <div className="grid items-stretch gap-3 xl:grid-cols-[minmax(0,1fr)_420px]">
          <div className="flex min-w-0 flex-col gap-3">
            <div className="grid grid-cols-2 divide-x divide-y rounded-lg border sm:grid-cols-4 sm:divide-y-0">
              <Kpi label="广告 GMV" value={fmtMoney(tot.gmv)} help={["来源：上传的 GMV MAX 导出表（每月）", "阶段 B 切换后 = BC-GMV MAX /gmv_max/report/get/", "只含 GMV Max 归因订单 ≠ 店铺 GMV"]} />
              <Kpi label="花费" value={fmtMoney(tot.cost)} help={["来源：导出表 Cost 列", "不含 Cost (affiliate)"]} />
              <Kpi label="ROI" value={fmtRoi(tot.gmv, tot.cost)} help={["广告 GMV ÷ 花费"]} />
              <Kpi label="订单" value={fmtInt(tot.orders)} />
            </div>
            <div className="overflow-x-auto rounded-lg border">
              <table className={`w-full tabular-nums ${canRefresh ? "text-[13px] [&_td]:!pr-1 [&_th]:!pr-1 [&_[data-sitebar]]:w-20" : "text-sm"}`}>
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr className="[&>th]:whitespace-nowrap [&>th]:px-2 [&>th]:py-2 [&>th]:font-medium">
                    <th className="text-left">同事</th>
                    <th className="text-right">广告 GMV</th>
                    <th className="text-right">花费</th>
                    <th className="text-right">ROI</th>
                    <th className="text-right">订单</th>
                    {canRefresh && <>
                      <th className="text-right"><span className="inline-flex items-center gap-1">样品成本<Help label="样品成本说明" text={["样品货本 + 运费等", "归发样 BD：样品单 → 达人 → 最近一次登记的 BD", "对不上人的 → 按该站当月各 BD 登记发样件数分"]} /></span></th>
                      <th className="text-right">占 GMV</th>
                      <th className="text-right"><span className="inline-flex items-center gap-1">预估毛利<Help label="预估毛利说明" text={["商品毛利 − 广告费 − 样品成本 − 仓储费 − 税筹", "商品毛利：已扣取消、退款、平台费、佣金、运费、货本", "佣金按店铺平均摊到每单", "仓储费、税筹 = 当月金额 ÷ 店铺全部非样品订单（含商品卡、自然流）", "没结算完 → 取消、退款、费率用 15～45 天前的订单估", "结算率 ≥ 99% → 换成实际结算", "2026-08 起才有", ...mgStatus]} />{margins.errs.length > 0 && <button type="button" className="text-destructive underline" title={margins.errs.join("\n")} onClick={() => void showMargins(readMargins(months, true))}>读取失败 · 重试</button>}</span></th>
                    </>}
                    <th className="text-right"><span className="inline-flex items-center gap-1">VID 归因<Help label="VID 归因说明" text={["视频 ID 直接命中（含 VID 推断别名、白名单按 VID 指定）", "按站点筛选时不拆"]} /></span></th>
                    <th className="text-right"><span className="inline-flex items-center gap-1">达人归因<Help label="达人归因说明" text={["按登记的昵称/用户名命中（含白名单按达人指定）", "按站点筛选时不拆"]} /></span></th>
                    <th className="text-right"><span className="inline-flex items-center gap-1">只发样达人<Help label="只发样达人说明" text={["达人归因中，归属 BD 只发样、没回收过该达人素材的部分", "已含在广告 GMV 内，不含在左边两列", "按站点筛选时不拆"]} /></span></th>
                    <th className="text-left"><span className="inline-flex items-center gap-1">站点分布<Help label="站点分布说明" text={["负责站点在前、亮色；其他站点灰色", "负责站点 = 飞书「绩效配置表」左侧；剪辑 = 全部", "悬停按行看各站点金额"]} /></span></th>
                    <th className="text-left"><span className="inline-flex items-center gap-1">走势<Help label="走势说明" text={["近 12 个月广告 GMV，点开看下方大图", "来源：各月最新快照"]} /></span></th>
                  </tr>
                </thead>
                <tbody>
                  {activeRows.map(staffRow)}
                  {(otherRows.length > 0 || bucketRows.length > 0) && (
                    <tr className="cursor-pointer border-t bg-muted/30 text-muted-foreground hover:bg-muted/50 [&>td]:px-2 [&>td]:py-1.5" onClick={() => setShowOthers((v) => !v)}>
                      <td className="whitespace-nowrap">
                        <button type="button" aria-expanded={showOthers} className="mr-1 align-middle" onClick={(e) => { e.stopPropagation(); setShowOthers((v) => !v); }}>{showOthers ? "▾" : "▸"}</button>
                        其他<span className="ml-1.5 text-[11px]">未归到人 · 离职 / 转岗 {otherRows.length} 人</span>
                      </td>
                      <td className="text-right font-semibold">{fmtMoney(otherSum.gmv)}</td>
                      <td className="text-right">{fmtMoney(otherSum.cost)}</td>
                      <td className="text-right">{fmtRoi(otherSum.gmv, otherSum.cost)}</td>
                      <td className="text-right">{fmtInt(otherSum.orders)}</td>
                      {canRefresh && <MarginCells m={mgOther} gmv={otherSum.gmv} name="其他" pending={margins.pending} />}
                      <td colSpan={5} />
                    </tr>
                  )}
                  {showOthers && bucketRows.map((b) => (
                    <tr key={b.label} className="border-t text-muted-foreground [&>td]:px-2 [&>td]:py-1.5">
                      <td className="whitespace-nowrap !pl-8">{b.label}</td>
                      <td className="text-right font-semibold">{fmtMoney(b.gmv)}</td>
                      <td className="text-right">{fmtMoney(b.cost)}</td>
                      <td className="text-right">{fmtRoi(b.gmv, b.cost)}</td>
                      <td className="text-right">{fmtInt(b.orders)}</td>
                      {canRefresh && <MarginCells m={mgOf(b.bucket, b.orders)} gmv={b.gmv} name={b.label} pending={margins.pending} />}
                      <td colSpan={5} />
                    </tr>
                  ))}
                  {showOthers && canRefresh && mgRest && mgRest.sample >= 0.5 && (
                    <tr className="border-t text-muted-foreground [&>td]:px-2 [&>td]:py-1.5">
                      <td className="whitespace-nowrap !pl-8"><span className="inline-flex items-center gap-1">其余样品<Help label="其余样品说明" text={["当月没人登记发样、分不到人的样品", "加上没有归因 GMV 的离职同事的发样", "在职同事的发样都在各自行里"]} /></span></td>
                      <td colSpan={4} />
                      <MarginCells m={mgRest} gmv={0} name="其余样品" />
                      <td colSpan={5} />
                    </tr>
                  )}
                  {showOthers && otherRows.map(staffRow)}
                  {staffRows.length > 0 && (
                    <tr className="border-t-2 font-semibold [&>td]:px-2 [&>td]:py-1.5">
                      <td>合计</td>
                      <td className="text-right">{fmtMoney(tot.gmv)}</td>
                      <td className="text-right">{fmtMoney(tot.cost)}</td>
                      <td className="text-right">{fmtRoi(tot.gmv, tot.cost)}</td>
                      <td className="text-right">{fmtInt(tot.orders)}</td>
                      {canRefresh && <MarginCells m={mgTotal} gmv={tot.gmv} name="合计" pending={margins.pending} />}
                      <td colSpan={5} />
                    </tr>
                  )}
                  {!staffRows.length && (
                    <tr><td colSpan={canRefresh ? 13 : 10} className="py-10 text-center text-muted-foreground">{loading ? "" : err ? "读取失败" : "暂无归因数据"}</td></tr>
                  )}
                </tbody>
              </table>
            </div>

          {(staffRows.length > 0 || tot.gmv > 0) && (
            <div className="rounded-lg border px-4 py-2">
              <div className="flex items-center gap-1 text-sm font-medium">
                <Select value={pickedKey} onValueChange={setPicked}>
                  <SelectTrigger aria-label="图表对象" className="h-7 w-auto gap-1 px-2 text-sm font-medium"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={PICK_ALL}>全部</SelectItem>
                    {[...activeRows, ...otherRows].map(pickOption)}
                    <SelectItem value={PICK_CARD}>商品卡</SelectItem>
                  </SelectContent>
                </Select>
                {site ? ` · ${site}` : ""} 月度 GMV / 消耗 / ROI
                <Help label="月度图说明" text={["全部 = 上表合计，含未归因", "时间范围独立于上方月份筛选", "左轴 GMV、消耗；右轴 ROI，刻度按数据范围不从 0 起", "GMV 柱按站点堆叠，颜色 = 上表站点分布（负责站点绿、其他灰）", "悬停 / 点按柱子看各站点 GMV、消耗、ROI（按 GMV 降序）", "只画有快照的月份"]} />
                <div className="ml-auto inline-flex overflow-hidden rounded-md border text-xs font-normal" role="group" aria-label="图表时间范围">
                  {([6, 12, 24] as const).map((n) => (
                    <button key={n} type="button" aria-pressed={chartSpan === n} className={`px-2 py-0.5 ${chartSpan === n ? "bg-secondary font-medium" : "hover:bg-muted"}`} onClick={() => setChartSpan(n)}>近 {n} 个月</button>
                  ))}
                </div>
              </div>
              <div ref={chartRef} className="relative">
                <BlockLoading show={chartState.loading && !loading} error={chartState.err} onRetry={() => setChartTry((n) => n + 1)} />
                {chartMonths.length ? (
                  <TrendChart months={chartMonths} gmv={pickedTrend.map((x) => x.gmv)} cost={pickedTrend.map((x) => x.cost)} stacks={pickedStacks} width={Math.max(480, chartW)} height={280} fontScale={1.25} />
                ) : (
                  <div className="py-16 text-center text-sm text-muted-foreground">{chartState.loading || chartState.err ? "" : "暂无快照"}</div>
                )}
              </div>
            </div>
          )}
          </div>
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex items-center gap-4 rounded-lg border px-4 py-2">
              <Donut slices={slices} centerLabel="归到人" centerValue={tot.gmv ? `${((people / tot.gmv) * 100).toFixed(1)}%` : "—"} />
              <div className="grid flex-1 grid-cols-[1fr_auto_auto] items-center gap-x-3 gap-y-1 text-xs tabular-nums">
                {slices.filter((x) => x.value > 0).map((x) => (
                  <React.Fragment key={x.label}>
                    <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: x.color }} />{x.label}<Help label={x.label} text={[sliceHelp[x.label]]} /></span>
                    <span className="text-right">{fmtMoney(x.value)}</span>
                    <span className="text-right text-muted-foreground">{tot.gmv ? `${((x.value / tot.gmv) * 100).toFixed(1)}%` : ""}</span>
                  </React.Fragment>
                ))}
              </div>
            </div>
            <div className="flex min-h-[320px] flex-1 flex-col rounded-lg border">
              <div className="flex items-center gap-2 px-3 pt-2 text-sm font-medium">
                <div className="inline-flex overflow-hidden rounded-md border text-xs font-normal" role="tablist" aria-label="达人列表">
                  <button type="button" role="tab" aria-selected={panel === "unmatched"} className={`px-2 py-0.5 ${panel === "unmatched" ? "bg-secondary font-medium" : ""}`} onClick={() => setPanel("unmatched")}>未归因达人</button>
                  <button type="button" role="tab" aria-selected={panel === "novid"} className={`px-2 py-0.5 ${panel === "novid" ? "bg-secondary font-medium" : ""}`} onClick={() => setPanel("novid")}>只发样达人</button>
                </div>
                <Help label="达人列表说明" text={panel === "unmatched"
                  ? ["达人账号不在任何同事登记里（可建联）", "含白名单「不归给 · 任何人」（如 win 系）；白名单「归给」某同事的算在该同事", "已去掉自有主号/小号/渠道号", "GMV = 所选月份合计", "同事 = 所选月份负责该站点的人（飞书「绩效配置表」），不代表归属"]
                  : ["已按建联归属归给 BD，但该 BD 对这个达人只发样、没回收过素材", "GMV = 所选月份合计，已计入该同事"]} />
                <div className="ml-auto flex gap-1.5 text-xs font-normal">
                  <select aria-label="达人列表站点" className="h-6 rounded-md border bg-background px-1 disabled:opacity-60" value={curSite} disabled={!!site} title={site ? "跟随顶部站点" : undefined} onChange={(e) => setListSite(e.target.value)}>
                    <option value="">全部站点</option>
                    {(site ? [site] : listSites).map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <select aria-label="达人列表同事" className="h-6 max-w-[6rem] rounded-md border bg-background px-1" value={curStaff} onChange={(e) => setListStaff(e.target.value)}>
                    <option value="">全部同事</option>
                    {listStaffs.filter((n) => !goneStaff(n)).map((n) => <option key={n} value={n}>{n}</option>)}
                    {listStaffs.some(goneStaff) && <optgroup label="离职">{listStaffs.filter(goneStaff).map((n) => <option key={n} value={n}>{n}</option>)}</optgroup>}
                  </select>
                </div>
              </div>
              <div ref={listRef} className="relative flex-1">
              <BlockLoading show={!loading && !err && (panel === "novid" ? !novid && !listErr.novid : !unmatched && !listErr.unmatched)} />
              <div className="absolute inset-0 overflow-hidden">
              {panel === "novid" ? (
                <table className="w-full text-xs tabular-nums">
                  <thead className="bg-muted text-muted-foreground">
                    <tr className="h-7 [&>th]:px-3 [&>th]:py-0 [&>th]:font-medium"><th className="text-left">站点</th><th className="text-left">达人昵称</th><th className="text-left">同事</th><th className="text-right">GMV</th></tr>
                  </thead>
                  <tbody>
                    {nvShow.map((r) => (
                      <tr key={`${r.country}|${r.account_name}|${r.staff}`} className="h-[26px] border-t [&>td]:px-3 [&>td]:py-0">
                        <td>{r.country}</td>
                        <td className="max-w-[9rem] truncate" title={r.account_name}>{r.account_name}</td>
                        <td>{r.staff}</td>
                        <td className="text-right">{fmtMoney(r.gmv)}</td>
                      </tr>
                    ))}
                    {!nvAll.length && <tr><td colSpan={4} className="py-8 text-center text-muted-foreground">{novid?.length ? "无" : novid ? "无（12-01 前生成的快照未拆出，重算后显示）" : listErr.novid ? <ListError msg={listErr.novid} onRetry={() => loadNovid(months)} /> : ""}</td></tr>}
                    <PadRows n={listSize - Math.max(1, nvShow.length)} cols={4} h={26} className="border-t" />
                  </tbody>
                </table>
              ) : (
              <table className="w-full text-xs tabular-nums">
                <thead className="bg-muted text-muted-foreground">
                  <tr className="h-7 [&>th]:px-3 [&>th]:py-0 [&>th]:font-medium"><th className="text-left">站点</th><th className="text-left">达人昵称</th><th className="text-right">GMV</th><th className="text-left"><span className="inline-flex items-center gap-1">走势<Help label="未归因达人走势说明" text={["折线 = 近 30 天每日广告 GMV（达人全部，不分是否归因），截至昨天；选往月 = 该月最后 30 天", "悬停 = 近 12 个月：所选月份（加粗）= 未归因 GMV，其他月份 = 全部 GMV", "日数据 = GMV Max 日报；站点开始同步前不画", "按视频对应的用户名串起各月（昵称改过也算同一人）；悬停名字或折线看用户名"]} /></span></th></tr>
                </thead>
                <tbody>
                  {unShow.map((r) => (
                    <tr key={`${r.country}|${r.handle ?? r.account_name}`} className="h-[26px] border-t [&>td]:px-3 [&>td]:py-0">
                      <td>{r.country}</td>
                      <td className="max-w-[9rem] truncate" title={r.handle ? `${r.account_name} · @${r.handle}` : r.account_name}>{r.account_name}</td>
                      <td className="text-right">{fmtMoney(r.cur)}</td>
                      <td>
                        <Tooltip>
                          <TooltipTrigger asChild><button type="button" aria-label={`${r.account_name} 近 30 天走势，展开近 12 个月`}><Sparkline values={r.spark} width={64} height={16} color="#b7791f" /></button></TooltipTrigger>
                          <TooltipContent className="text-xs tabular-nums">{r.handle || r.aliases?.length ? <div className="mb-1 max-w-[14rem] truncate text-muted-foreground" title={[r.handle ? `@${r.handle}` : "", ...(r.aliases ?? [])].filter(Boolean).join(" · ")}>{[r.handle ? `@${r.handle}` : "", ...(r.aliases ?? [])].filter(Boolean).join(" · ")}</div> : null}{trendMonths.map((m) => {
                            // 所选月份 = 未归因 GMV（与 GMV 列一致）；其他月份 = 达人全部 GMV（负责人 12-06）
                            const sel = months.includes(m);
                            const v = sel ? r.by_month[m] ?? 0 : r.all_month?.[m] ?? r.by_month[m] ?? 0;
                            return <div key={m} className={`flex justify-between gap-4 ${sel ? "font-medium" : ""}`}><span>{m}</span><span>{fmtMoney(v)}</span></div>;
                          })}</TooltipContent>
                        </Tooltip>
                      </td>
                    </tr>
                  ))}
                  {!unShow.length && <tr><td colSpan={4} className="py-8 text-center text-muted-foreground">{unmatched ? "无" : listErr.unmatched ? <ListError msg={listErr.unmatched} onRetry={() => loadUnmatched(anchor)} /> : ""}</td></tr>}
                  <PadRows n={listSize - Math.max(1, unShow.length)} cols={4} h={26} className="border-t" />
                </tbody>
              </table>
              )}
              </div>
              </div>
              <div className="flex items-center gap-2 border-t px-3 py-1.5 text-xs text-muted-foreground tabular-nums">
                <span>
                  {panel === "unmatched"
                    ? `共 ${fmtInt(unRows.length)} 个 · ${fmtMoney(unRows.reduce((a, r) => a + r.cur, 0))}`
                    : `共 ${fmtInt(nvAll.length)} 个 · ${fmtMoney(nvAll.reduce((a, r) => a + r.gmv, 0))}`}
                </span>
                <PageNav compact className="ml-auto" page={listCur} pages={listPages} onPage={setListPage} />
              </div>
            </div>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
