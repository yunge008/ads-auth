// 投放分析（0102.864，负责人 2027-01-02：取代 GMV Max 日报；监控规则页保留）。tab key、权限键、网址沿用 material-performance。
// 数据：co_daily（达人出单同步，BC-GMV MAX 素材 × 商品 × 天，USD）→ RPC ad_analysis → /api/public/hooks/ad-analysis。
// 一个日期范围只查一次库，站点 / 分组 / 门槛 / 搜索 / 排序都在页面里算。规则见 src/lib/ad-analysis.ts、docs/AD_ANALYSIS.md。
import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Download, RefreshCw, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Sparkline, TrendChart } from "@/components/attribution/ResultCharts";
import { DateRangePicker } from "@/components/DateRangePicker";
import { ListingTitle, shortSku } from "@/components/ListingTitle";
import { ABOVE_MASK, PageLoading } from "@/components/Loading";
import { MultiSelect } from "@/components/MultiSelect";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { Help } from "@/components/reviews/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DeliveryTag, useMedia, type MediaResp } from "@/components/VideoMedia";
import {
  cleanLimits, DEFAULT_LIMITS, matchGroup, matchMat, roiOf, RULES, topShare,
  type Data, type Group, type GroupKind, type Kind, type Limits, type Mat, type MatKind, type Num,
} from "@/lib/ad-analysis";
import { adApi, loadAnalysis } from "@/lib/adAnalysisApi";
import { AUTH_SHEET } from "@/lib/auth-sheet";
import { sgToday, shiftDay, type DateRange } from "@/lib/date-range";
import { DELIVERY_ORDER } from "@/lib/delivery-status";
import { exportName } from "@/lib/exportName";
import { fmtInt, fmtMoney } from "@/lib/format";
import { bySiteOrder, SITE_ORDER } from "@/lib/sites";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/material-performance")({
  head: () => ({ meta: [{ title: "AR看板 - 投放" }] }),
  component: AdAnalysisPage,
});

type Tab = "site" | "group" | "mat";
const TABS: [Tab, string][] = [["site", "概览"], ["group", "广告组"], ["mat", "素材表现"]];
const MAT_KINDS: [MatKind, string][] = [["all", "全部素材"], ["auth", RULES.auth.label], ["heat", RULES.heat.label], ["low", RULES.low.label]];
const GROUP_KINDS: [GroupKind, string][] = [["all", "全部组"], ["glow", RULES.glow.label], ["split", RULES.split.label]];
/** 素材状态占比条的颜色（只用于条和图例；状态标签用 DeliveryTag） */
const ST_COLOR: Record<string, string> = {
  投放中: "#15803d", 学习中: "#0284c7", 排队中: "#ca8a04", 未投放: "#94a3b8", 不活跃: "#64748b", 需要授权: "#ea580c", 不可用: "#be123c", 已拒绝: "#7f1d1d", 已排除: "#475569", 未知: "#cbd5e1",
};

const pct = (a: number, b: number, n = 2) => (b > 0 ? `${((a / b) * 100).toFixed(n)}%` : "—");
const r2 = (x: { c: number; g: number }) => { const r = roiOf(x); return r == null ? "—" : r.toFixed(2); };
type SortKey = "c" | "g" | "r" | "o";
type Sort = { k: SortKey; d: 1 | -1 };
const sortBy = <T extends Num>(rows: T[], s: Sort) => {
  const v = (x: T) => (s.k === "r" ? roiOf(x) ?? -1 : x[s.k]);
  return [...rows].sort((a, b) => s.d * (v(a) - v(b)) || b.g - a.g || b.c - a.c);
};

function csv(name: string, head: string[], lines: unknown[][]) {
  const esc = (v: unknown) => { const s = String(v ?? ""); return /^[=+\-@]/.test(s) ? `'${s}` : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  // VID / PID 超过 15 位，Excel 直接打开会丢精度 → 写成文本
  const id = (v: unknown) => (/^\d{15,}$/.test(String(v ?? "")) ? `"=""${v}"""` : esc(v));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff" + [head, ...lines].map((l) => l.map(id).join(",")).join("\n")], { type: "text/csv;charset=utf-8" }));
  a.download = exportName(name);
  a.click();
  URL.revokeObjectURL(a.href);
}
const METRIC_HEAD = ["GMV", "花费", "ROI", "订单", "CTR", "CVR"];
const metricCsv = (m: Num) => [m.g.toFixed(2), m.c.toFixed(2), r2(m).replace("—", ""), m.o, m.i ? (m.k / m.i).toFixed(4) : "", m.k ? (m.o / m.k).toFixed(4) : ""];

/** 本账号的门槛：打开时读一次，改动停 0.8 秒后存库 */
function useLimits() {
  const [limits, setLimits] = React.useState<Limits>(DEFAULT_LIMITS);
  const touched = React.useRef(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => {
    adApi<{ limits: unknown }>({ action: "prefs" }).then((r) => { if (r.limits && !touched.current) setLimits(cleanLimits(r.limits)); }).catch(() => undefined);
  }, []);
  const change = (next: Limits) => {
    touched.current = true;
    setLimits(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => adApi({ action: "save_prefs", limits: next }).catch((e) => toast.error(`门槛没存上：${(e as Error).message}`)), 800);
  };
  return [limits, change] as const;
}

function AdAnalysisPage() {
  const yday = shiftDay(sgToday(), -1);
  const [range, setRange] = React.useState<DateRange>(() => [shiftDay(yday, -6), yday]);
  const [tab, setTab] = React.useState<Tab>("site");
  const [sites, setSites] = React.useState<string[]>([]);
  const [matKind, setMatKind] = React.useState<MatKind>("all");
  const [groupKind, setGroupKind] = React.useState<GroupKind>("all");
  const [matQ, setMatQ] = React.useState("");
  const [groupQ, setGroupQ] = React.useState("");
  const [status, setStatus] = React.useState<string[]>([]);
  const [limits, setLimits] = useLimits();
  const [st, setSt] = React.useState<{ data: Data | null; loading: boolean; error: string | null }>({ data: null, loading: true, error: null });
  const req = React.useRef(0);
  const load = React.useCallback((fresh: boolean) => {
    const id = ++req.current;
    setSt((s) => ({ ...s, loading: true, error: null }));
    loadAnalysis(range[0], range[1], fresh).then(
      (data) => id === req.current && setSt({ data, loading: false, error: null }),
      (e) => id === req.current && setSt({ data: null, loading: false, error: (e as Error).message }),
    );
  }, [range]);
  React.useEffect(() => load(false), [load]);

  const data = st.data;
  const inSite = React.useCallback((s: string) => !sites.length || sites.includes(s), [sites]);
  const mats = React.useMemo(() => (data?.mats ?? []).filter((m) => inSite(m.site)), [data, inSite]);
  const groups = React.useMemo(() => (data?.groups ?? []).filter((g) => inSite(g.site)), [data, inSite]);
  const matHits = React.useMemo(() => Object.fromEntries(MAT_KINDS.map(([k]) => [k, mats.filter((m) => matchMat(k, m, limits))])) as Record<MatKind, Mat[]>, [mats, limits]);
  const groupHits = React.useMemo(() => Object.fromEntries(GROUP_KINDS.map(([k]) => [k, groups.filter((g) => matchGroup(k, g, limits))])) as Record<GroupKind, Group[]>, [groups, limits]);

  // 搜索：空格分开的词都要命中；素材搜 VID / 达人 / 状态 / SKU / 商品 ID，组搜组名 / SKU / 商品 ID
  const matRows = React.useMemo(() => {
    const ws = matQ.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return matHits[matKind].filter((m) => (!status.length || status.includes(m.status))
      && ws.every((w) => `${m.vid} ${m.nick ?? ""} ${m.handle ?? ""} ${m.status} ${m.pid.pid} ${m.pid.sku ?? ""}`.toLowerCase().includes(w.replace(/^@/, ""))));
  }, [matHits, matKind, matQ, status]);
  const groupRows = React.useMemo(() => {
    const ws = groupQ.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return groupHits[groupKind].filter((g) => ws.every((w) => `${g.name} ${g.id} ${g.pids.map((p) => `${p.pid} ${p.sku ?? ""}`).join(" ")}`.toLowerCase().includes(w)));
  }, [groupHits, groupKind, groupQ]);
  const statusCount = React.useMemo(() => {
    const n: Record<string, number> = {};
    for (const m of matHits[matKind]) n[m.status] = (n[m.status] ?? 0) + 1;
    return n;
  }, [matHits, matKind]);

  const kind: Kind | null = tab === "mat" ? (matKind === "all" ? null : matKind) : tab === "group" ? (groupKind === "all" ? null : groupKind) : null;
  const jump = (site: string | null, k: Kind) => {
    if (site) setSites([site]);
    if (k === "glow" || k === "split") { setGroupKind(k); setGroupQ(""); setTab("group"); } else { setMatKind(k); setMatQ(""); setStatus([]); setTab("mat"); }
  };
  const span = `${range[0]}_${range[1]}`;
  const exportCsv = () => {
    if (tab === "mat") {
      const label = MAT_KINDS.find(([k]) => k === matKind)![1];
      csv(`投放分析_${label}_${span}.csv`, ["站点", "VID", "达人昵称", "用户名", "发布时间", "状态", "广告组", "商品ID", "SKU", "商品名", ...METRIC_HEAD],
        matRows.map((m) => [m.site, m.vid, m.nick, m.handle, m.posted, m.status, m.group.name, m.pid.pid, shortSku(m.pid.sku?.split(",")[0]), m.pid.title, ...metricCsv(m)]));
    } else if (tab === "group") {
      csv(`投放分析_广告组_${span}.csv`, ["站点", "广告组", "组ID", "组状态", "商品ID", "SKU", "商品名", "GMV", "花费", "ROI", "订单", "花费占比", "GMV占比"],
        groupRows.flatMap((g) => g.pids.map((p) => [g.site, g.name, g.id, g.on ? "启用" : g.known ? "停用" : "未知", p.pid, shortSku(p.sku?.split(",")[0]), p.title, p.g.toFixed(2), p.c.toFixed(2), r2(p).replace("—", ""), p.o, pct(p.c, g.c, 1), pct(p.g, g.g, 1)])));
    } else {
      csv(`投放分析_站点日报_${span}.csv`, ["日期", "站点", "GMV", "花费", "ROI", "订单"],
        (data?.days ?? []).filter((d) => inSite(d.site)).map((d) => [d.d, d.site, d.g.toFixed(2), d.c.toFixed(2), r2(d).replace("—", ""), d.o]));
    }
  };

  return (
    <TooltipProvider delayDuration={120}>
      {/* 宽屏不铺满：列按内容宽，免得同一行的数隔得太远 */}
      <div className={cn("space-y-3", tab === "group" ? "max-w-[1240px]" : "max-w-[1500px]")}>
        <PageLoading show={st.loading} error={st.error} onRetry={() => load(true)} />
        <div className={`flex flex-wrap items-center gap-2 ${ABOVE_MASK}`}>
          <div className="inline-flex h-8 overflow-hidden rounded-md border" role="tablist" aria-label="投放分析">
            {TABS.map(([k, l]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={cn("whitespace-nowrap px-3 text-sm", tab === k ? "bg-secondary font-medium" : "hover:bg-muted")} onClick={() => setTab(k)}>{l}</button>
            ))}
          </div>
          <DateRangePicker start={range[0]} end={range[1]} max={yday} onChange={(s, e) => setRange([s, e])} />
          <MultiSelect label="站点" hideLabel options={[...SITE_ORDER].filter((s) => s !== "BR" && s !== "PHL")} value={sites} onChange={(v) => setSites([...v].sort(bySiteOrder))} />
          {tab === "mat" && <>
            <KindSelect label="素材分组" value={matKind} onChange={setMatKind} items={MAT_KINDS.map(([k, l]) => [k, l, matHits[k].length])} />
            <Input type="search" value={matQ} onChange={(e) => setMatQ(e.target.value)} placeholder="VID / 达人 / 状态 / SKU" aria-label="搜索素材" className="h-8 w-56 2xl:w-72" />
            <MultiSelect label="状态" hideLabel options={DELIVERY_ORDER.filter((s) => statusCount[s] || status.includes(s))} counts={statusCount} value={status} onChange={setStatus} />
          </>}
          {tab === "group" && <KindSelect label="广告组分组" value={groupKind} onChange={setGroupKind} items={GROUP_KINDS.map(([k, l]) => [k, l, groupHits[k].length])} />}
          <span className="ml-auto flex items-center gap-1">
            <Help label="数据说明" text={[
              "来源：BC-GMV MAX 报表（素材 × 商品 × 天，USD），每天早晨 06:00–07:00（新加坡）更新",
              `更新至 ${data?.synced ? new Date(data.synced).toLocaleString("zh-CN", { timeZone: "Asia/Singapore", hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—"} · 数据起点 ${data?.min ?? "—"} · 一次最多 93 天`,
              "GMV、订单含自然流量",
              "日期 = 广告户时区自然日；MX 三站的昨天在新加坡早晨还没结束，数偏低",
              "素材状态 = 最近一次有数据那天的状态；未知 = 没记到",
              "环比 = 与前面同样天数比，超过 31 天不算",
            ]} />
            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="导出" title="导出" onClick={exportCsv} disabled={!data}><Download className="h-4 w-4" /></Button>
            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="刷新" title="刷新" onClick={() => load(true)} disabled={st.loading}><RefreshCw className={cn("h-4 w-4", st.loading && "animate-spin")} /></Button>
          </span>
        </div>
        {(tab === "group" || kind) && (
          <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
            {tab === "group" && <Input type="search" value={groupQ} onChange={(e) => setGroupQ(e.target.value)} placeholder="组 / SKU / 商品ID" aria-label="搜索广告组" className={cn("h-8", kind ? "w-36 2xl:w-56" : "w-64 2xl:w-72")} />}
            {kind && <LimitBar key={kind} kind={kind} limits={limits} onChange={setLimits} />}
            {tab === "group" && <Legend mats={mats} />}
          </div>
        )}

        {tab === "site" ? <Overview data={data} sites={sites} range={range} limits={limits} jump={jump} />
          : tab === "group" ? <GroupTable rows={groupRows} mats={data?.mats} kind={groupKind} ready={!!data} resetKey={`${span}|${sites}|${groupKind}|${groupQ}`} />
          : <MatTable rows={matRows} ready={!!data} resetKey={`${span}|${sites}|${matKind}|${matQ}|${status}`} />}
      </div>
    </TooltipProvider>
  );
}

/* ---------------- 顶部小件 ---------------- */

function KindSelect<T extends string>({ label, value, onChange, items }: { label: string; value: T; onChange: (v: T) => void; items: [T, string, number][] }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as T)}>
      <SelectTrigger className="h-8 w-auto min-w-36 gap-2" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        {items.map(([k, l, n]) => <SelectItem key={k} value={k}>{l} <span className="ml-1 tabular-nums text-muted-foreground">{fmtInt(n)}</span></SelectItem>)}
      </SelectContent>
    </Select>
  );
}

function LimitBar({ kind, limits, onChange }: { kind: Kind; limits: Limits; onChange: (l: Limits) => void }) {
  const rule = RULES[kind];
  const cur = limits[kind];
  const set = (k: string, v: number) => onChange({ ...limits, [kind]: { ...cur, [k]: v } });
  const isDef = rule.fields.every((f) => cur[f.k] === f.def);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2" role="group" aria-label={`${rule.label}门槛`}>
      {rule.fields.map((f) => <NumField key={f.k} f={f} value={cur[f.k]} onChange={(v) => set(f.k, v)} />)}
      <Help label={`${rule.label}说明`} text={[...rule.help, "门槛按登录账号保存"]} />
      {kind === "auth" && <a href={AUTH_SHEET.url} target="_blank" rel="noreferrer" className="text-sm text-primary underline-offset-4 hover:underline">飞书表</a>}
      {!isDef && <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="恢复默认门槛" title="恢复默认门槛" onClick={() => onChange({ ...limits, [kind]: { ...DEFAULT_LIMITS[kind] } })}><RotateCcw className="h-3.5 w-3.5" /></Button>}
    </div>
  );
}
function NumField({ f, value, onChange }: { f: (typeof RULES)[Kind]["fields"][number]; value: number; onChange: (v: number) => void }) {
  const [text, setText] = React.useState(String(value));
  React.useEffect(() => setText((t) => (Number(t) === value && t !== "" ? t : String(value))), [value]);
  return (
    <label className="inline-flex items-center gap-1.5 text-sm">
      <span>{f.label} {f.op}</span>
      {f.unit === "$" && <span className="-mr-0.5 text-muted-foreground">$</span>}
      <input type="number" min={0} step="any" inputMode="decimal" value={text}
        onChange={(e) => { setText(e.target.value); const v = Number(e.target.value); if (e.target.value !== "" && Number.isFinite(v) && v >= 0) onChange(v); }}
        onBlur={() => setText(String(value))}
        className="h-7 w-12 rounded-md border bg-background px-2 text-right tabular-nums [appearance:textfield] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-inner-spin-button]:appearance-none" />
      {f.unit === "%" && <span className="-ml-0.5 text-muted-foreground">%</span>}
    </label>
  );
}
function Legend({ mats }: { mats: Mat[] }) {
  const has = React.useMemo(() => new Set(mats.map((m) => m.status)), [mats]);
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground" aria-label="素材状态图例">
      {DELIVERY_ORDER.filter((s) => has.has(s)).map((s) => <span key={s} className="inline-flex items-center gap-1"><i aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: ST_COLOR[s] }} />{s}</span>)}
    </div>
  );
}

const TH = "whitespace-nowrap bg-muted px-2.5 py-2 font-medium";
const TD = "[&>td]:px-2.5 [&>td]:py-1.5";
function SortTh({ k, label, sort, set }: { k: SortKey; label: string; sort: Sort; set: (s: Sort) => void }) {
  const on = sort.k === k;
  const Icon = sort.d < 0 ? ArrowDown : ArrowUp;
  return (
    <th className={`${TH} text-right`} aria-sort={on ? (sort.d < 0 ? "descending" : "ascending") : "none"}>
      <button type="button" className={cn("inline-flex items-center gap-0.5 hover:text-foreground", on && "text-foreground")} onClick={() => set({ k, d: on && sort.d < 0 ? 1 : -1 })}>{label}{on && <Icon className="h-3 w-3" />}</button>
    </th>
  );
}
function NumCells({ m }: { m: Num }) {
  return (
    <>
      <td className="text-right font-medium">{fmtMoney(m.g)}</td>
      <td className="text-right">{fmtMoney(m.c)}</td>
      <td className="text-right">{r2(m)}</td>
      <td className="text-right">{fmtInt(m.o)}</td>
      <td className="text-right">{pct(m.k, m.i)}</td>
      <td className="text-right">{pct(m.o, m.k)}</td>
    </>
  );
}

/* ---------------- 概览 ---------------- */

const COUNT_COLS: [Kind, string][] = [["auth", "需要授权"], ["heat", "待加热"], ["low", "素材 ROI 过低"], ["glow", "组 ROI 过低"], ["split", "建议拆分"]];

function Delta({ now, prev }: { now: number; prev?: number | null }) {
  if (!prev) return <span className="text-muted-foreground">—</span>;
  const d = ((now - prev) / prev) * 100;
  return <span className={d >= 0 ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}>{d >= 0 ? "+" : ""}{d.toFixed(0)}%</span>;
}

function Overview({ data, sites, range, limits, jump }: { data: Data | null; sites: string[]; range: DateRange; limits: Limits; jump: (site: string | null, k: Kind) => void }) {
  const [metric, setMetric] = React.useState<"c" | "g">("c");
  const boxRef = React.useRef<HTMLDivElement>(null);
  const [w, setW] = React.useState(1100);
  React.useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { if (el.clientWidth) setW(Math.max(480, el.clientWidth - 24)); }); // 页面保活隐藏时宽度为 0，不更新
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const v = React.useMemo(() => {
    const dates: string[] = [];
    for (let d = range[0]; d <= range[1]; d = shiftDay(d, 1)) dates.push(d);
    const at = new Map(dates.map((d, i) => [d, i]));
    const line = () => dates.map(() => ({ c: 0, g: 0 }));
    const total = { site: "合计", c: 0, g: 0, o: 0, pc: 0, pg: 0, hasPrev: true, days: line(), n: {} as Record<Kind, number> };
    const rows = new Map<string, typeof total>();
    for (const x of data?.days ?? []) {
      if (sites.length && !sites.includes(x.site)) continue;
      const r = rows.get(x.site) ?? rows.set(x.site, { ...total, site: x.site, c: 0, g: 0, o: 0, days: line(), n: {} as Record<Kind, number> }).get(x.site)!;
      for (const t of [r, total]) { t.c += x.c; t.g += x.g; t.o += x.o; const d = t.days[at.get(x.d) ?? -1]; if (d) { d.c += x.c; d.g += x.g; } }
    }
    for (const r of rows.values()) {
      const p = data?.prev.get(r.site);
      r.hasPrev = !!p && p.n >= dates.length; // 前一段缺天就不比，免得出现虚高
      if (r.hasPrev) { r.pc = p!.c; r.pg = p!.g; }
      total.pc += r.pc; total.pg += r.pg;
      total.hasPrev &&= r.hasPrev;
    }
    const count = (k: Kind) => {
      const hits = k === "glow" || k === "split" ? (data?.groups ?? []).filter((g) => matchGroup(k, g, limits)) : (data?.mats ?? []).filter((m) => matchMat(k, m, limits));
      for (const h of hits) { const r = rows.get(h.site); if (r) { r.n[k] = (r.n[k] ?? 0) + 1; total.n[k] = (total.n[k] ?? 0) + 1; } }
    };
    COUNT_COLS.forEach(([k]) => count(k));
    return { dates, total, rows: [...rows.values()] };
  }, [data, sites, range, limits]);
  const rows = [...v.rows].sort((a, b) => b[metric] - a[metric]);
  const Row = ({ r, sum }: { r: typeof v.total; sum?: boolean }) => (
    <tr className={cn("border-t hover:bg-muted/40 [&>td]:px-3 [&>td]:py-[5px]", sum && "bg-muted/30 font-medium")}>
      <td className="font-medium">{r.site}</td>
      <td className="text-right font-medium">{fmtMoney(r[metric])}</td>
      <td className="text-right">{pct(r[metric], v.total[metric], 1)}</td>
      <td className="text-right"><Delta now={r[metric]} prev={r.hasPrev ? (metric === "c" ? r.pc : r.pg) : null} /></td>
      <td className="text-right font-medium">{r2(r)}</td>
      <td className="text-right text-muted-foreground">{r.hasPrev ? r2({ c: r.pc, g: r.pg }) : "—"}</td>
      <td className="text-right">{fmtInt(r.o)}</td>
      {COUNT_COLS.map(([k, l]) => (
        <td key={k} className="text-right">{r.n[k] ? <button type="button" className="underline decoration-dotted underline-offset-4 hover:text-primary" aria-label={`${r.site} ${l} ${r.n[k]} 条，查看`} onClick={() => jump(sum ? null : r.site, k)}>{fmtInt(r.n[k])}</button> : <span className="text-muted-foreground">—</span>}</td>
      ))}
      <td className="text-right"><span className="inline-block align-middle" role="img" aria-label={`${r.site} 每日 GMV：${r.days.map((d, i) => `${v.dates[i].slice(5)} ${fmtMoney(d.g)}`).join("，")}`} title={r.days.length <= 31 ? r.days.map((d, i) => `${v.dates[i].slice(5)}　${fmtMoney(d.g)}`).join("\n") : undefined}><Sparkline values={r.days.map((d) => d.g)} width={120} color="#16675a" /></span></td>
    </tr>
  );
  return (
    <>
      <div ref={boxRef} className="h-[236px] overflow-hidden rounded-lg border px-3 py-1">
        {v.rows.length > 0 && <TrendChart roomy months={v.dates.map((d) => d.slice(5))} gmv={v.total.days.map((d) => d.g)} cost={v.total.days.map((d) => d.c)} width={w} height={222} />}
      </div>
      {/* 图要 1500 宽，30 天的柱子才能每天都标金额；表只要 1240 */}
      <div className="max-w-[1240px] overflow-x-auto rounded-lg border">
        <table className="w-full text-sm tabular-nums">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className={`${TH} text-left`}>站点</th>
              <th className={`${TH} py-1 text-right`}>
                <span className="inline-flex overflow-hidden rounded border bg-background" role="group" aria-label="显示指标">
                  {([["c", "花费"], ["g", "GMV"]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={metric === k} className={cn("px-2 py-0.5", metric === k ? "bg-foreground text-background" : "hover:bg-muted")} onClick={() => setMetric(k)}>{l}</button>)}
                </span>
              </th>
              <th className={`${TH} text-right`}>占比</th>
              <th className={`${TH} text-right`}>环比</th>
              <th className={`${TH} text-right`}>ROI</th>
              <th className={`${TH} text-right`}>上期 ROI</th>
              <th className={`${TH} text-right`}>订单</th>
              {COUNT_COLS.map(([k, l]) => <th key={k} className={`${TH} text-right`}>{l}</th>)}
              <th className={`${TH} text-right`}>GMV 走势</th>
            </tr>
          </thead>
          <tbody>
            {rows.length > 1 && <Row r={v.total} sum />}
            {rows.map((r) => <Row key={r.site} r={r} />)}
            {!rows.length && <tr><td colSpan={13} className="py-10 text-center text-muted-foreground">{data ? "没有数据" : ""}</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ---------------- 广告组 ---------------- */

function StatusBar({ n }: { n?: Record<string, number> }) {
  const parts = DELIVERY_ORDER.filter((s) => n?.[s]);
  if (!n || !parts.length) return <span className="text-muted-foreground">—</span>;
  const text = parts.map((s) => `${s} ${n[s]}`);
  return (
    <span className="ml-auto flex h-3.5 w-36 overflow-hidden rounded-sm" role="img" aria-label={text.join("，")} title={text.join("\n")}>
      {parts.map((s) => <i key={s} style={{ flex: n[s], background: ST_COLOR[s] }} />)}
    </span>
  );
}

function GroupTable({ rows, mats, kind, ready, resetKey }: { rows: Group[]; mats?: Mat[]; kind: GroupKind; ready: boolean; resetKey: string }) {
  const [sort, setSort] = React.useState<Sort>({ k: "c", d: -1 });
  const [open, setOpen] = React.useState<number | null>(null);
  const sorted = React.useMemo(() => sortBy(rows, sort), [rows, sort]);
  const byGroup = React.useMemo(() => {
    const out = new Map<number, Record<string, number>>();
    for (const m of mats ?? []) { const n = out.get(m.group.idx) ?? out.set(m.group.idx, {}).get(m.group.idx)!; n[m.status] = (n[m.status] ?? 0) + 1; }
    return out;
  }, [mats]);
  const pg = usePagedRows(sorted, { fallbackRow: 37, reset: [resetKey, sort.k, sort.d] });
  React.useEffect(() => setOpen(null), [resetKey, pg.page]);
  return (
    <div>
      <div ref={pg.wrapRef} className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm tabular-nums">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className={`${TH} text-left`}>广告组</th><th className={`${TH} text-left`}>站点</th>
              <SortTh k="g" label="GMV" sort={sort} set={setSort} /><SortTh k="c" label="花费" sort={sort} set={setSort} /><SortTh k="r" label="ROI" sort={sort} set={setSort} /><SortTh k="o" label="订单" sort={sort} set={setSort} />
              <th className={`${TH} text-right`}>CTR</th><th className={`${TH} text-right`}>CVR</th>
              <th className={`${TH} text-right`}>品数</th><th className={`${TH} text-left`}>最大单品占比</th><th className={`${TH} text-right`}>素材状态</th>
            </tr>
          </thead>
          <tbody>
            {pg.rows.map((g) => {
              const top = topShare(g), isOpen = open === g.idx;
              return (
                <React.Fragment key={g.idx}>
                  <tr data-row className={`cursor-pointer border-t hover:bg-muted/40 ${TD}`} onClick={() => setOpen(isOpen ? null : g.idx)}>
                    <td>
                      <span className="flex max-w-72 items-center gap-1 2xl:max-w-sm">
                        <button type="button" aria-expanded={isOpen} aria-label={`展开 ${g.name}`} onClick={(e) => { e.stopPropagation(); setOpen(isOpen ? null : g.idx); }} className="text-muted-foreground">{isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</button>
                        <span className="truncate font-medium" title={g.name}>{g.name}</span>
                        {!g.on && g.known && <span className="shrink-0 rounded bg-muted px-1 text-[11px] text-muted-foreground">停用</span>}
                      </span>
                    </td>
                    <td>{g.site}</td>
                    <NumCells m={g} />
                    <td className="text-right">{g.pids.length}</td>
                    <td className="whitespace-nowrap">{top && <><span className={cn("inline-block w-12 text-right", kind === "split" && "font-medium")}>{(top.share * 100).toFixed(0)}%</span> <span className="text-xs text-muted-foreground">{shortSku(top.p.sku?.split(",")[0]) || top.p.pid}</span></>}</td>
                    <td className="text-right"><StatusBar n={byGroup.get(g.idx)} /></td>
                  </tr>
                  {isOpen && <GroupPids g={g} />}
                </React.Fragment>
              );
            })}
            {!pg.rows.length && <tr><td colSpan={11} className="py-10 text-center text-muted-foreground">{ready ? "没有符合的广告组" : ""}</td></tr>}
            {open == null && <PadRows n={pg.pad} cols={11} h={pg.padH} />}
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} info={`共 ${fmtInt(sorted.length)} 个组`} />
    </div>
  );
}

/** 展开的商品行：直接用总表的列，数据列才能对齐；接口没有商品级的展示、点击，CTR / CVR 留「—」 */
function GroupPids({ g }: { g: Group }) {
  const pg = usePagedRows(g.pids, { size: 10, padSingle: false });
  return (
    <>
      {pg.rows.map((p) => {
        const gs = g.g > 0 ? p.g / g.g : 0, cs = g.c > 0 ? p.c / g.c : 0;
        return (
          <tr key={p.pid} className={`border-t bg-muted/40 ${TD}`}>
            <td colSpan={2} className="max-w-0">
              <span className="block truncate pl-5" title={`${p.pid}\n${p.title ?? ""}`}>
                {shortSku(p.sku?.split(",")[0]) || <span className="font-mono text-xs">{p.pid}</span>}
                <small className="ml-2 text-xs text-muted-foreground"><ListingTitle title={p.title} fallback={p.pid} /></small>
              </span>
            </td>
            <td className="text-right font-medium">{fmtMoney(p.g)}</td><td className="text-right">{fmtMoney(p.c)}</td>
            <td className="text-right">{r2(p)}</td><td className="text-right">{fmtInt(p.o)}</td>
            <td className="text-right text-muted-foreground">—</td><td className="text-right text-muted-foreground">—</td><td />
            <td><span className="inline-block w-12 text-right">{(Math.max(gs, cs) * 100).toFixed(0)}%</span></td>
            <td className="whitespace-nowrap text-right text-xs text-muted-foreground">GMV {(gs * 100).toFixed(1)}% · 花费 {(cs * 100).toFixed(1)}%</td>
          </tr>
        );
      })}
      <PadRows n={pg.pad} cols={11} h={33} />
      {pg.pages > 1 && <tr className="border-t bg-muted/40"><td colSpan={11} className="px-2 pb-2"><PagerBar {...pg.nav} /></td></tr>}
    </>
  );
}

/* ---------------- 素材表现 ---------------- */

function PidCell({ p, n = 1 }: { p: { pid: string; title: string | null; sku: string | null }; n?: number }) {
  return (
    <span className={"flex max-w-40 flex-col leading-tight min-[110rem]:max-w-52"}>
      <span className="truncate">{shortSku(p.sku?.split(",")[0]) || <span className="font-mono text-xs">{p.pid}</span>}{n > 1 && <span className="ml-1 text-xs text-muted-foreground">+{n - 1}</span>}</span>
      <small className="truncate text-[11.5px] text-muted-foreground" title={`${p.pid}\n${p.title ?? ""}`}><ListingTitle title={p.title} fallback={p.pid} /></small>
    </span>
  );
}

function MatTable({ rows, ready, resetKey }: { rows: Mat[]; ready: boolean; resetKey: string }) {
  const [sort, setSort] = React.useState<Sort>({ k: "g", d: -1 });
  const sorted = React.useMemo(() => sortBy(rows, sort), [rows, sort]);
  const pg = usePagedRows(sorted, { fallbackRow: 49, reset: [resetKey, sort.k, sort.d] });
  const vm = useMedia(({ vids }) => adApi<MediaResp>({ action: "media", vids }));
  return (
    <div>
      <div ref={pg.wrapRef} className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm tabular-nums">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className={`${TH} text-left`}>素材</th><th className={`${TH} text-left`}>达人</th><th className={`${TH} text-left`}>状态</th><th className={`${TH} text-left`}>站点</th>
              <th className={`${TH} text-left`}>SKU / 商品</th><th className={`${TH} text-left`}>广告组</th>
              <SortTh k="g" label="GMV" sort={sort} set={setSort} /><SortTh k="c" label="花费" sort={sort} set={setSort} /><SortTh k="r" label="ROI" sort={sort} set={setSort} /><SortTh k="o" label="订单" sort={sort} set={setSort} />
              <th className={`${TH} text-right`}>CTR</th><th className={`${TH} text-right`}>CVR</th>
            </tr>
          </thead>
          <tbody>
            {pg.rows.map((m) => (
              <tr key={`${m.site}${m.vid}`} data-row className={`border-t hover:bg-muted/40 ${TD}`}>
                <td>
                  <span className="flex items-center gap-2">
                    {vm.cover(m.site, m.vid)}
                    <span className="flex flex-col leading-tight"><span className="font-mono text-[12.5px]">{m.vid}</span><small className="text-[11.5px] text-muted-foreground">{m.posted ?? "—"}</small></span>
                  </span>
                </td>
                <td>
                  <span className="flex max-w-32 flex-col leading-tight 2xl:max-w-40 min-[110rem]:max-w-56">
                    <span className="truncate" title={m.nick ?? undefined}>{m.nick || m.handle || <span className="text-amber-600">未识别</span>}</span>
                    <small className="truncate text-[11.5px] text-muted-foreground">{m.nick ? m.handle : ""}</small>
                  </span>
                </td>
                <td><DeliveryTag s={m.raw} /></td>
                <td>{m.site}</td>
                <td><PidCell p={m.pid} n={m.nPid} /></td>
                <td><span className="block max-w-32 truncate 2xl:max-w-44 min-[110rem]:max-w-72" title={m.group.name}>{m.group.name}</span></td>
                <NumCells m={m} />
              </tr>
            ))}
            {!pg.rows.length && <tr><td colSpan={12} className="py-10 text-center text-muted-foreground">{ready ? "没有符合的素材" : ""}</td></tr>}
            <PadRows n={pg.pad} cols={12} h={pg.padH} />
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} info={`共 ${fmtInt(sorted.length)} 条`} />
      {vm.dialog}
    </div>
  );
}
