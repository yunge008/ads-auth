import * as React from "react";
import { onStaff } from "../../supabase/functions/_shared/onStaff.ts";
import { PageNav } from "@/components/PageNav";
import { createFileRoute } from "@tanstack/react-router";
import { DateRangePicker } from "@/components/DateRangePicker";
import { lastDays, sgToday, shiftDay } from "@/lib/date-range";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { RotateCw, ArrowUp, ArrowDown, ArrowUpDown } from "lucide-react";
import { HelpTip, Bullets } from "@/components/gmv-max/HelpTip";
import { toast } from "sonner";
import { invokeFn } from "@/lib/api";
import { ADMIN_ONLY_TIP, useIsAdmin } from "@/lib/account";
import { ABOVE_MASK, PageLoading } from "@/components/Loading";

export const Route = createFileRoute("/connection-stats")({
  head: () => ({ meta: [{ title: "AR看板 - 达人" }] }),
  component: ConnectionStatsPage,
});

// ---------- types ----------
type GroupedRow = {
  staff_name: string; role: "BD" | "EDITOR"; country: string; sku: string;
  samples: number | null; pieces: number | null; recovered: number; rate: number | null; piece_rate: number | null;
};
type CountryPieItem = { country: string; count: number };
type TierPieItem = { tier: string; count: number };
type DailyPoint = {
  date: string; sample: number; recover: number; editor_recover: number; rate: number | null;
  by_staff: Record<string, { sample: number; recover: number }>;
};
/** left = 离职同事 + 离职日（1227.813；旧函数不返回） */
type StaffLists = { bd: string[]; editor: string[]; left?: { name: string; role: string; left_date: string | null }[] };
type QueryResp = {
  countries: string[] | null;
  staff: StaffLists | null;
  summary: {
    bd_sample_total: number; bd_sample_pieces: number; bd_recover_total: number;
    bd_recover_rate: number | null; bd_piece_recover_rate: number | null;
    bd_daily_avg_recover: number | null; editor_output_total: number; editor_daily_avg_output: number | null;
    equivalent_days: number;
  };
  grouped_rows: GroupedRow[];
  country_pie: { sample: CountryPieItem[]; sample_total: number; recover: CountryPieItem[]; recover_total: number };
  fan_tier_pie: {
    sample: TierPieItem[]; sample_total: number; sample_by_country: Record<string, TierPieItem[]>;
    recover: TierPieItem[]; recover_total: number; recover_by_country: Record<string, TierPieItem[]>;
    thresholds: Record<string, { 其他: string; MX: string }>;
  };
  daily_series: DailyPoint[];
  last_synced_at: string | null;
};

const TIER_COLOR: Record<string, string> = {
  大: "oklch(0.42 0.13 250)", 中: "oklch(0.53 0.12 250)", 中小: "oklch(0.65 0.10 250)",
  小: "oklch(0.76 0.07 250)", 特小: "oklch(0.86 0.04 250)",
};
const TIERS = ["大", "中", "中小", "小", "特小"];
// Golden-angle hue steps: never repeats or clusters two nearby indices on a similar hue,
// unlike a short fixed palette that wraps (and collides) once the item count exceeds it.
const paletteColor = (i: number) => `oklch(0.62 0.13 ${(((i * 137.508) % 360) + 360) % 360})`;
function hashIndex(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 997;
}
const C_SEND = "oklch(0.80 0.075 245)";
const C_REC = "oklch(0.42 0.115 253)";
const C_EDIT = "oklch(0.62 0.19 25)";
const C_LINE = "oklch(0.66 0.16 55)";
const PERSON_LINE = "oklch(0.80 0.11 62)";
const EXTRA_PRESETS = [lastDays(60)];

const fmtNum = (n: number) => (n ?? 0).toLocaleString("en-US", { maximumFractionDigits: 1 });
const fmtPct = (n: number | null) => (n == null ? "—" : (n * 100).toFixed(1) + "%");

function donutSlices(items: { value: number; color: string }[], total: number, r = 46, sw = 50) {
  const C = 2 * Math.PI * r;
  let acc = 0;
  return items.map((it) => {
    const frac = total ? it.value / total : 0;
    const len = Math.max(0, frac * C - (frac > 0.015 ? 1.6 : 0));
    const s = { r, sw, color: it.color, dash: `${len} ${C - len}`, offset: -acc * C };
    acc += frac;
    return s;
  });
}


// Flex-row "table" column layout, shared by header/body/footer so widths stay in sync.
// 指标列口径（负责人 2026-12-03 确认）
const METRIC_COLS: { key: "samples" | "pieces" | "recovered" | "rate" | "piece_rate"; label: string; flex: number; align: "right"; help: string[] }[] = [
  { key: "samples", label: "发样次数", flex: 0.85, align: "right", help: [
    "按发样日期落区间",
    "达人 + 国家 + SKU 去重",
    "SKU 忽略大小写 · 空格 · + 两侧顺序",
    "AR108+AR311 一行 = 1 次；分两行 = 2 次",
  ] },
  { key: "pieces", label: "发样件数", flex: 0.85, align: "right", help: [
    "每次发样的 SKU 按 + 拆分，含数字的段 = 1 件",
    "AR108+AR311-B = 2 件；AR108 = 1 件",
    "分两行登记 = 1 + 1 = 2 件",
  ] },
  { key: "recovered", label: "回收素材", flex: 0.85, align: "right", help: [
    "VID（7 开头 19 位）去重，与 SKU 件数无关",
    "BD 按视频登记日期落区间 · 剪辑按发布日期",
    "同一 VID 登在多行只算 1，归第一行的人员 / SKU",
  ] },
  { key: "rate", label: "发样履约率", flex: 1, align: "right", help: [
    "回收素材 ÷ 发样次数",
    "分子 · 分母日期各自落区间 → 可 >100%",
  ] },
  { key: "piece_rate", label: "素材回收率", flex: 1, align: "right", help: [
    "回收素材 ÷ 发样件数",
    "分子 · 分母日期各自落区间 → 可 >100%",
  ] },
];

// 国家 / SKU 两个分组维度各自独立勾选，都不勾 = 只按人员汇总。
function buildCols(groupCountry: boolean, groupSku: boolean) {
  const any = groupCountry || groupSku;
  const cols: { key: string; label: string; flex: number; align: "left" | "right"; help?: string[] }[] = [
    { key: "staff_name", label: "人员", flex: any ? 1.15 : 1.3, align: "left" },
  ];
  if (groupCountry) cols.push({ key: "country", label: "国家", flex: 0.8, align: "left" });
  if (groupSku) cols.push({ key: "sku", label: "SKU", flex: 1.4, align: "left" });
  cols.push(
    ...METRIC_COLS,
  );
  return cols;
}

function SortTH({
  k, label, align, sortKey, sortDir, onSort,
}: {
  k: string; label: string; align: "left" | "right";
  sortKey: string | null; sortDir: "asc" | "desc"; onSort: (k: string) => void;
}) {
  const active = sortKey === k;
  const Icon = !active ? ArrowUpDown : sortDir === "asc" ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => onSort(k)}
      className={`inline-flex items-center gap-1 hover:text-foreground w-full ${active ? "text-foreground font-medium" : "text-muted-foreground"} ${align === "right" ? "flex-row-reverse" : ""}`}
    >
      <span>{label}</span>
      <Icon className={`h-3 w-3 flex-none ${active ? "opacity-100" : "opacity-40"}`} />
    </button>
  );
}

function Pill({ on, color, onClick, children, strong }: { on: boolean; color?: string; onClick: () => void; children: React.ReactNode; strong?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-xs px-2.5 py-1 rounded-md border whitespace-nowrap transition-colors flex-none"
      style={{
        border: `${strong ? 2 : 1}px solid ${on ? "transparent" : strong ? "#000" : "rgba(0,0,0,.14)"}`,
        background: on ? (color ?? "#1b1a18") : "transparent",
        color: on ? "#fff" : strong ? "#000" : "rgba(0,0,0,.7)",
        fontWeight: strong ? 700 : 400,
      }}
    >
      {children}
    </button>
  );
}

/** 离职同事的筛选按钮：灰色，仍可点选看历史 */
function LeftPill({ name, on, onClick }: { name: string; on: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} title="离职" onClick={onClick}
      className={`flex-none whitespace-nowrap rounded-md border px-2.5 py-1 text-xs ${on ? "bg-muted-foreground text-background" : "border-dashed text-muted-foreground"}`}>
      {name}
    </button>
  );
}

function ConnectionStatsPage() {
  const [from, setFrom] = React.useState(() => shiftDay(sgToday(), -29));
  const [to, setTo] = React.useState(() => sgToday());
  const [selStaff, setSelStaff] = React.useState<string[]>([]);
  const [selCountry, setSelCountry] = React.useState<string[]>([]);
  const [groupCountry, setGroupCountry] = React.useState(false);
  const [groupSku, setGroupSku] = React.useState(false);
  const [skuInput, setSkuInput] = React.useState("");
  const [skuTokens, setSkuTokens] = React.useState<string[]>([]);
  React.useEffect(() => {
    const t = setTimeout(() => {
      setSkuTokens(skuInput.split(/[&\s,，]+/).map((s) => s.trim()).filter(Boolean));
    }, 400);
    return () => clearTimeout(t);
  }, [skuInput]);
  const [metric, setMetric] = React.useState<"发样达人" | "回收素材">("发样达人");
  const [pieCountryDrill, setPieCountryDrill] = React.useState<string | null>(null);
  const [highlightStaff, setHighlightStaff] = React.useState<string | null>(null);
  const [showSend, setShowSend] = React.useState(true);
  const [showBD, setShowBD] = React.useState(true);
  const [showEditor, setShowEditor] = React.useState(true);
  const [sortKey, setSortKey] = React.useState<string>("recovered");
  const [sortDir, setSortDir] = React.useState<"asc" | "desc">("desc");
  const [hover, setHover] = React.useState<{ i: number; px: number; py: number; flip: boolean } | null>(null);

  const [data, setData] = React.useState<QueryResp | null>(null);
  // Stable filter-option lists (country/staff dropdown), fetched once and kept across later
  // filter-change queries — the query function skips re-scanning them when include_meta=false,
  // which is most of the perceived "click a filter -> feels slow" cost at this row count.
  const [meta, setMeta] = React.useState<{ countries: string[]; staff: StaffLists } | null>(null);
  const metaLoadedRef = React.useRef(false);
  const abortRef = React.useRef<AbortController | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [syncing, setSyncing] = React.useState(false);

  const runQuery = React.useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setErr("");
    try {
      const r = await invokeFn<QueryResp>("connection-stats-query", {
        start_date: from, end_date: to,
        countries: selCountry.length ? selCountry : undefined,
        staff_names: selStaff.length ? selStaff : undefined,
        skus: skuTokens.length ? skuTokens : undefined,
        group_country: groupCountry,
        group_sku: groupSku,
        include_meta: !metaLoadedRef.current,
      }, { signal: controller.signal });
      setData(r);
      if (r.countries && r.staff) {
        metaLoadedRef.current = true;
        setMeta({ countries: r.countries, staff: r.staff });
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      setErr((e as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [from, to, selCountry, selStaff, skuTokens, groupCountry, groupSku]);

  React.useEffect(() => { runQuery(); }, [runQuery]);

  const isAdmin = useIsAdmin();
  const doSync = async () => {
    setSyncing(true);
    try {
      const r = await invokeFn<{ inserted: number; sheets_synced: number; missing_sheets: string[] }>("feishu-read-connection-stats", {});
      toast.success(`同步完成：写入 ${r.inserted} 行 / ${r.sheets_synced} 张表${r.missing_sheets?.length ? `（缺失：${r.missing_sheets.join("、")}）` : ""}`);
      metaLoadedRef.current = false; // pull fresh country/staff lists once after a real re-sync
      await runQuery();
    } catch (e) {
      toast.error(`同步失败：${(e as Error).message}`);
    } finally { setSyncing(false); }
  };

  const toggleOne = (name: string) => setSelStaff((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]));
  const toggleGroup = (names: string[]) => setSelStaff((prev) => {
    const allIn = names.length > 0 && names.every((n) => prev.includes(n));
    if (allIn) return prev.filter((n) => !names.includes(n));
    return Array.from(new Set([...prev, ...names]));
  });
  const toggleCountry = (c: string) => setSelCountry((prev) => (prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]));

  // 离职同事（1227.813 负责人定）：日期起点所在月还在职 → 和在职一样显示；已离职 → 置灰收进「离职」
  const duty = React.useMemo(() => {
    const st = meta?.staff, left = st?.left ?? [];
    const pick = (role: string, on: boolean) => left.filter((x) => x.role === role && onStaff({ active: false, left_date: x.left_date }, from) === on).map((x) => x.name);
    const bd = [...(st?.bd ?? []), ...pick("BD", true)], editor = [...(st?.editor ?? []), ...pick("EDITOR", true)];
    return { bd, editor, offBd: pick("BD", false), offEditor: pick("EDITOR", false), known: !!st?.left, on: new Set([...bd.map((n) => `BD|${n}`), ...editor.map((n) => `EDITOR|${n}`)]) };
  }, [meta, from]);
  const leftCount = duty.offBd.length + duty.offEditor.filter((n) => !duty.bd.includes(n)).length;
  const [showLeft, setShowLeft] = React.useState(false);
  const leftOpen = showLeft || [...duty.offBd, ...duty.offEditor].some((n) => selStaff.includes(n) && !duty.bd.includes(n) && !duty.editor.includes(n));
  const staffOrder = React.useMemo(() => [...(meta?.staff.bd ?? []), ...(meta?.staff.editor ?? []), ...(meta?.staff.left ?? []).map((x) => x.name)], [meta]);
  const staffColor = React.useCallback((name: string) => {
    const idx = staffOrder.indexOf(name);
    return paletteColor(idx >= 0 ? idx : hashIndex(name));
  }, [staffOrder]);
  const countryOrder = React.useMemo(() => meta?.countries ?? [], [meta]);
  const countryColor = React.useCallback((c: string) => {
    const idx = countryOrder.indexOf(c);
    return paletteColor(idx >= 0 ? idx : hashIndex(c));
  }, [countryOrder]);

  const onSort = (k: string) => {
    if (sortKey === k) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(k); setSortDir("desc"); }
  };

  const sortedRows = React.useMemo(() => {
    const rows = data?.grouped_rows ?? [];
    const arr = [...rows];
    const dir = sortDir === "asc" ? 1 : -1;
    arr.sort((a, b) => {
      const av = a[sortKey as keyof GroupedRow], bv = b[sortKey as keyof GroupedRow];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
      return String(av).localeCompare(String(bv), "zh") * dir;
    });
    return arr;
  }, [data, sortKey, sortDir]);

  // 分页：每页行数 = 表体高度 ÷ 行高(32px)，表格不出滚动条，整页一屏放下
  const bodyRef = React.useRef<HTMLDivElement | null>(null);
  const [pageSize, setPageSize] = React.useState(20);
  const [page, setPage] = React.useState(0);
  React.useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const h = el.clientHeight;
      if (h > 0) setPageSize(Math.max(5, Math.floor(h / 32)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // 离职同事的行排在最后、默认折叠，中间一行是开关；合计不变
  const [showLeftRows, setShowLeftRows] = React.useState(false);
  const viewRows = React.useMemo((): (GroupedRow | { fold: number })[] => {
    const isOn = (r: GroupedRow) => !duty.known || duty.on.has(`${r.role}|${r.staff_name}`);
    const off = sortedRows.filter((r) => !isOn(r));
    return off.length ? [...sortedRows.filter(isOn), { fold: off.length }, ...(showLeftRows ? off : [])] : sortedRows;
  }, [sortedRows, duty, showLeftRows]);
  const pageCount = Math.max(1, Math.ceil(viewRows.length / pageSize));
  React.useEffect(() => { setPage(0); }, [data, sortKey, sortDir]);
  React.useEffect(() => { setPage((p) => Math.min(p, pageCount - 1)); }, [pageCount]);
  const foldAt = viewRows.findIndex((r) => "fold" in r);
  const pageRows = viewRows.slice(page * pageSize, page * pageSize + pageSize);

  const totals = React.useMemo(() => {
    const rows = data?.grouped_rows ?? [];
    const samples = rows.reduce((a, r) => a + (r.samples ?? 0), 0);
    const pieces = rows.reduce((a, r) => a + (r.pieces ?? 0), 0);
    const recovered = rows.reduce((a, r) => a + r.recovered, 0);
    return { samples, pieces, recovered };
  }, [data]);

  // ---- 国家占比 ----
  const countryPieItems = metric === "发样达人" ? data?.country_pie.sample ?? [] : data?.country_pie.recover ?? [];
  const countryPieTotal = metric === "发样达人" ? data?.country_pie.sample_total ?? 0 : data?.country_pie.recover_total ?? 0;
  const countrySlices = donutSlices(
    countryPieItems.map((it) => ({ value: it.count, color: pieCountryDrill && pieCountryDrill !== it.country ? "rgba(0,0,0,.10)" : countryColor(it.country) })),
    countryPieTotal,
  );

  // ---- 粉丝分层 ----
  const tierSource = pieCountryDrill
    ? (metric === "发样达人" ? data?.fan_tier_pie.sample_by_country[pieCountryDrill] : data?.fan_tier_pie.recover_by_country[pieCountryDrill]) ?? TIERS.map((t) => ({ tier: t, count: 0 }))
    : (metric === "发样达人" ? data?.fan_tier_pie.sample ?? [] : data?.fan_tier_pie.recover ?? []);
  const tierTotal = tierSource.reduce((a, b) => a + b.count, 0);
  const tierSlices = donutSlices(tierSource.map((it) => ({ value: it.count, color: TIER_COLOR[it.tier] })), tierTotal);

  // ---- 每日发样/回收 ----
  const days = React.useMemo(() => data?.daily_series ?? [], [data]);
  const showRate = showSend || showBD;
  const chart = React.useMemo(() => {
    if (!days.length) return null;
    const maxCnt = Math.max(
      1,
      ...days.map((d) => Math.max(
        showSend ? d.sample : 0,
        (showBD ? d.recover : 0) + (showEditor ? d.editor_recover : 0),
      )),
    );
    const rateVals = days.map((d) => d.rate);
    const maxRate = Math.max(0.2, Math.ceil(Math.max(0, ...rateVals.map((v) => v ?? 0)) * 5) / 5);
    const axisCnt = Math.ceil(maxCnt / 0.7 / 4) * 4;
    const W = 1120, padL = 58, padR = 58, y0 = 356, yTop = 40;
    const plotW = W - padL - padR, plotH = y0 - yTop;
    const gw = plotW / days.length, bw = gw / 3, rateBase = y0 - 0.75 * plotH;
    const every = Math.max(1, Math.ceil(days.length / 15));
    const bars: { x: number; y: number; w: number; h: number; fill: string; opacity: number }[] = [];
    const lineNodes: { x: number; y: number }[] = [];
    const personNodes: { x: number; y: number }[] = [];
    const xTicks: { x: number; label: string }[] = [];
    days.forEach((d, i) => {
      const gx = padL + i * gw;
      const hi = highlightStaff;
      if (showSend) {
        const hS = (d.sample / axisCnt) * plotH;
        bars.push({ x: gx, y: y0 - hS, w: bw, h: hS, fill: C_SEND, opacity: hi ? 0.35 : 1 });
      }
      let cursor = y0;
      if (showBD) {
        const hM = (d.recover / axisCnt) * plotH;
        bars.push({ x: gx + bw, y: cursor - hM, w: bw, h: hM, fill: C_REC, opacity: hi ? 0.25 : 1 });
        cursor -= hM;
      }
      if (showEditor) {
        const hE = (d.editor_recover / axisCnt) * plotH;
        bars.push({ x: gx + bw, y: cursor - hE, w: bw, h: hE, fill: C_EDIT, opacity: hi ? 0.25 : 1 });
        cursor -= hE;
      }
      if (hi && d.by_staff[hi]) {
        const pS = d.by_staff[hi].sample, pM = d.by_staff[hi].recover;
        if (showSend) {
          const a = (pS / axisCnt) * plotH;
          if (a) bars.push({ x: gx, y: y0 - a, w: bw, h: a, fill: C_SEND, opacity: 1 });
        }
        if (showBD) {
          const b = (pM / axisCnt) * plotH;
          if (b) bars.push({ x: gx + bw, y: y0 - b, w: bw, h: b, fill: C_REC, opacity: 1 });
        }
      }
      if (showRate) {
        if (d.rate != null) lineNodes.push({ x: gx + bw, y: rateBase - Math.min(d.rate / maxRate, 1) * (rateBase - yTop) });
        if (hi && d.by_staff[hi]?.sample) {
          const pr = d.by_staff[hi].recover / d.by_staff[hi].sample;
          personNodes.push({ x: gx + bw, y: rateBase - Math.min(pr / maxRate, 1) * (rateBase - yTop) });
        }
      }
      if (i % every === 0) xTicks.push({ x: gx + bw, label: d.date.slice(5) });
    });
    const gridLines = [1, 2, 3, 4].map((t) => ({ y: y0 - (plotH * t) / 4 }));
    const yLeft = [0, 1, 2, 3, 4].map((t) => ({ y: y0 - (plotH * t) / 4, label: Math.round((axisCnt * t) / 4) }));
    const yRight = [0, 1, 2].map((t) => ({ y: rateBase - ((rateBase - yTop) * t) / 2, label: Math.round(((maxRate * t) / 2) * 100) + "%" }));
    return { W, H: 400, padL, padR, y0, yTop, plotW, plotH, gw, bw, rateBase, bars, lineNodes, personNodes, xTicks, gridLines, yLeft, yRight };
  }, [days, highlightStaff, showSend, showBD, showEditor, showRate]);

  const onChartMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!chart) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const fx = ((e.clientX - rect.left) / rect.width) * chart.W;
    const i = Math.max(0, Math.min(days.length - 1, Math.round((fx - chart.padL - chart.bw) / chart.gw)));
    setHover({ i, px: e.clientX - rect.left, py: e.clientY - rect.top, flip: (e.clientX - rect.left) > rect.width * 0.72 });
  };

  // 高亮按钮：同事筛选外、或当前范围内无发样/回收的同事置灰不可点
  const staffWithData = React.useMemo(() => {
    const set = new Set<string>();
    for (const d of days) for (const [n, v] of Object.entries(d.by_staff)) if (v.sample || v.recover) set.add(n);
    return set;
  }, [days]);
  const canHighlight = React.useCallback(
    (n: string) => (selStaff.length === 0 || selStaff.includes(n)) && staffWithData.has(n),
    [selStaff, staffWithData],
  );
  React.useEffect(() => {
    if (highlightStaff && !loading && !canHighlight(highlightStaff)) setHighlightStaff(null);
  }, [highlightStaff, canHighlight, loading]);

  const hv = hover ? days[hover.i] : null;
  const s = data?.summary;
  const cols = React.useMemo(() => buildCols(groupCountry, groupSku), [groupCountry, groupSku]);
  const groupLabel = groupCountry && groupSku ? "人员 / 国家 / SKU" : groupCountry ? "人员 / 国家" : groupSku ? "人员 / SKU" : "按人员汇总";

  return (
    <div className="xl:h-[calc(100dvh-3rem)] xl:min-h-[620px] flex flex-col gap-2.5">
      <PageLoading show={loading || syncing} text={syncing ? "正在同步飞书数据，请稍后…" : undefined} error={err} onRetry={() => void runQuery()} />
      {/* Header */}
      <div className="flex-none flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-1.5">
          <h2 className="text-lg font-semibold tracking-tight">发样及素材统计</h2>
          <HelpTip label="发样及素材统计">
            <Bullets items={[
              "来源：BD 建联表（发样 / 回收）+ 剪辑登记表（产出）",
              "每晚北京 23:00 自动同步飞书",
              "要即时数据 → 「同步飞书数据」",
              "发样履约率 = 回收素材 ÷ 发样次数",
              "素材回收率 = 回收素材 ÷ 发样件数",
            ]} />
          </HelpTip>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={syncing || !isAdmin} title={isAdmin ? undefined : ADMIN_ONLY_TIP} onClick={doSync}>
            <RotateCw className={`h-4 w-4 mr-1.5 ${syncing ? "animate-spin" : ""}`} />同步飞书数据
          </Button>
          <span className="text-xs text-muted-foreground tabular-nums inline-flex items-center gap-1.5">
            最近同步：{data?.last_synced_at ? new Date(data.last_synced_at).toLocaleString() : "—"}
          </span>
        </div>
      </div>

      {/* KPI cards — single row, label left / value right */}
      <div className="flex-none grid grid-cols-4 xl:grid-cols-8 gap-2">
        {[
          { label: "BD发样次数", value: s ? fmtNum(s.bd_sample_total) : "—" },
          { label: "BD发样件数", value: s?.bd_sample_pieces != null ? fmtNum(s.bd_sample_pieces) : "—" },
          { label: "BD回收素材", value: s ? fmtNum(s.bd_recover_total) : "—" },
          { label: "发样履约率", value: s ? fmtPct(s.bd_recover_rate) : "—", accent: true },
          { label: "素材回收率", value: s ? fmtPct(s.bd_piece_recover_rate ?? null) : "—", accent: true },
          { label: "BD日均回收素材", value: s && s.bd_daily_avg_recover != null ? s.bd_daily_avg_recover.toFixed(1) : "—" },
          { label: "剪辑总素材产出", value: s ? fmtNum(s.editor_output_total) : "—" },
          { label: "剪辑日均素材产出", value: s && s.editor_daily_avg_output != null ? s.editor_daily_avg_output.toFixed(1) : "—" },
        ].map((k) => (
          <Card key={k.label}>
            <CardContent className="px-3 py-2 flex items-center justify-between gap-2">
              <div className="text-[10.5px] text-muted-foreground whitespace-nowrap">{k.label}</div>
              <div className={`font-mono text-base font-semibold whitespace-nowrap ${k.accent ? "text-primary" : ""}`}>{k.value}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Filters — 同事 as its own left half (2 rows: BD / 剪辑), 国家+日期 as a right half
          that always starts at the horizontal middle of the card (grid-cols-2, not flex-1),
          so its position doesn't drift with how many names happen to be in the other half. */}
      <Card className={`flex-none ${ABOVE_MASK}`}>
        <CardContent className="p-2.5 grid grid-cols-2 gap-6">
          <div className="flex flex-col gap-1 min-w-0">
            {/* 全部 stays pinned as its own flex item; only the chip list wraps, so a
                wrapped line starts at the chip list's own left edge (right after 全部),
                not all the way back at the card's left margin. */}
            <div className="flex items-start gap-1.5">
              <span className="text-xs font-bold text-foreground flex-none w-9 pt-1">国家</span>
              <Pill strong on={selCountry.length === 0} onClick={() => setSelCountry([])}>全部</Pill>
              <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                {countryOrder.map((c) => (
                  <Pill key={c} on={selCountry.includes(c)} color={countryColor(c)} onClick={() => toggleCountry(c)}>{c}</Pill>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-bold text-foreground flex-none w-9">日期</span>
              <DateRangePicker start={from} end={to} extra={EXTRA_PRESETS} onChange={(s, e) => { setFrom(s); setTo(e); }} />
              <div className="ml-2 flex items-center gap-1.5 min-w-[220px] flex-1 max-w-[360px]">
                <span className="text-xs font-bold text-foreground flex-none">SKU</span>
                <Input
                  value={skuInput}
                  onChange={(e) => setSkuInput(e.target.value)}
                  placeholder="如 807-1"
                  aria-label="SKU 搜索"
                  className="h-7 flex-1 min-w-0 text-xs"
                />
                <HelpTip label="SKU 搜索">
                  <Bullets items={[
                    "只输款号：333 → 333-A、AR333 ✓ · 3331 ✗",
                    "款号带规格：807-1 → 807-1、807-1-K、807-1-2K ✓ · 807-2-K ✗",
                    "组合 SKU 含该段即命中：807-1-K+369-1 ✓",
                    "只输字母：B → 所有含 B 的 SKU",
                    "& = 任一命中：333&807-1",
                  ]} />
                </HelpTip>
              </div>
            </div>
          </div>
          <div className="flex flex-col gap-1 min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-bold text-foreground flex-none w-9">同事</span>
              <Pill strong on={duty.bd.length > 0 && duty.bd.every((n) => selStaff.includes(n))} onClick={() => toggleGroup(duty.bd)}>BD</Pill>
              {duty.bd.map((n) => (
                <Pill key={n} on={selStaff.includes(n)} color={staffColor(n)} onClick={() => toggleOne(n)}>{n}</Pill>
              ))}
              {leftOpen && duty.offBd.map((n) => <LeftPill key={n} name={n} on={selStaff.includes(n)} onClick={() => toggleOne(n)} />)}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs text-foreground flex-none w-9" />
              <Pill strong on={duty.editor.length > 0 && duty.editor.every((n) => selStaff.includes(n))} onClick={() => toggleGroup(duty.editor)}>剪辑</Pill>
              {duty.editor.map((n) => (
                <Pill key={n} on={selStaff.includes(n)} color={staffColor(n)} onClick={() => toggleOne(n)}>{n}</Pill>
              ))}
              {/* 同名的另一角色还在职（如阿南）→ 上一行已有，筛选按姓名，不重复列 */}
              {leftOpen && duty.offEditor.filter((n) => !duty.bd.includes(n)).map((n) => <LeftPill key={n} name={n} on={selStaff.includes(n)} onClick={() => toggleOne(n)} />)}
              {leftCount > 0 && (
                <button type="button" aria-expanded={leftOpen} onClick={() => setShowLeft((v) => !v)} className="px-1 text-xs text-muted-foreground hover:text-foreground">
                  {leftOpen ? "▾" : "▸"} 离职 {leftCount} 人
                </button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Main grid — fixed rows so panels never resize with data, and 回收明细's bottom
          always lines up with the daily-chart card's bottom (both track the same grid rows). */}
      <div className={`flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] xl:grid-rows-[minmax(0,0.78fr)_minmax(0,1fr)] gap-2.5 transition-opacity ${loading ? "opacity-60" : ""}`}>
        {/* 回收明细表 */}
        <Card className="xl:row-span-2 flex flex-col min-h-0 overflow-hidden">
          <CardHeader className="pb-2 flex-none">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-baseline gap-2">
                <CardTitle className="text-base">回收明细</CardTitle>
                <span className="text-xs text-muted-foreground">{sortedRows.length} 行 · {groupLabel}</span>
              </div>
              <div className="flex items-center gap-3 flex-none">
                <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                  <input type="checkbox" checked={groupCountry} onChange={(e) => setGroupCountry(e.target.checked)} className="h-3.5 w-3.5" />
                  按国家分组
                </label>
                <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                  <input type="checkbox" checked={groupSku} onChange={(e) => setGroupSku(e.target.checked)} className="h-3.5 w-3.5" />
                  按SKU分组
                </label>
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-0 flex-1 min-h-0 flex flex-col">
            <div className="flex-none flex items-center gap-2 px-3 py-1.5 bg-muted/50 border-y text-xs">
              {cols.map((c) => (
                <div key={c.key} style={{ flex: `${c.flex} 1 0`, textAlign: c.align }} className="flex items-center gap-0.5 min-w-0">
                  <SortTH k={c.key} label={c.label} align={c.align} sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                  {c.help && <HelpTip label={c.label}><Bullets items={c.help} /></HelpTip>}
                </div>
              ))}
            </div>
            <div ref={bodyRef} className="flex-1 min-h-0 overflow-hidden">
              {pageRows.map((r, i) => "fold" in r ? (
                <button key="fold" type="button" aria-expanded={showLeftRows} onClick={() => setShowLeftRows((v) => !v)}
                  className="flex h-8 w-full items-center border-b bg-muted/40 px-3 text-xs text-muted-foreground hover:text-foreground">
                  {showLeftRows ? "▾" : "▸"} 离职 {r.fold} 行
                </button>
              ) : (
                <div
                  key={`${r.role}|${r.staff_name}|${r.country}|${r.sku}|${i}`}
                  className={`flex items-center gap-2 px-3 h-8 border-b text-sm ${foldAt >= 0 && page * pageSize + i > foldAt ? "text-muted-foreground" : ""}`}
                  style={{ background: i % 2 ? "rgba(0,0,0,.015)" : "transparent", opacity: highlightStaff && highlightStaff !== r.staff_name ? 0.4 : 1 }}
                >
                  <div style={{ flex: `${cols[0].flex} 1 0` }} className="min-w-0 overflow-hidden">
                    <span className="inline-flex items-center gap-1.5 max-w-full">
                      <span className="w-1.5 h-1.5 rounded-full flex-none" style={{ background: staffColor(r.staff_name) }} />
                      <span className="truncate">{r.staff_name}</span>
                      <span className="text-[10px] text-muted-foreground flex-none">{r.role === "BD" ? "BD" : "剪辑"}</span>
                    </span>
                  </div>
                  {groupCountry && <div style={{ flex: "0.8 1 0" }} className="text-muted-foreground truncate">{r.country}</div>}
                  {groupSku && <div style={{ flex: "1.4 1 0" }} className="font-mono text-xs text-muted-foreground/90 truncate">{r.sku}</div>}
                  {METRIC_COLS.map((c) => {
                    const v = r[c.key];
                    const isRate = c.key === "rate" || c.key === "piece_rate";
                    return (
                      <div key={c.key} style={{ flex: `${c.flex} 1 0`, textAlign: "right" }} className="font-mono">
                        {isRate
                          ? <span className={`text-xs whitespace-nowrap ${v != null && v >= 0.5 ? "text-primary font-semibold" : ""}`}>{fmtPct(v)}</span>
                          : v == null ? "—" : fmtNum(v)}
                      </div>
                    );
                  })}
                </div>
              ))}
              {!sortedRows.length && (
                <div className="h-8 flex items-center justify-center border-b text-xs text-muted-foreground">{loading ? "" : err ? "读取失败" : "暂无数据"}</div>
              )}
              {/* 不满一页用空行占位（负责人 2026-12-24） */}
              {Array.from({ length: Math.max(0, pageSize - Math.max(1, pageRows.length)) }, (_, i) => (
                <div key={`pad${i}`} aria-hidden="true" className="h-8 border-b" />
              ))}
            </div>
            <div className="flex-none flex items-center gap-2 px-3 py-2 bg-muted/50 border-t text-sm font-semibold">
              <div style={{ flex: `${cols[0].flex} 1 0` }}>合计</div>
              {groupCountry && <div style={{ flex: "0.8 1 0" }} />}
              {groupSku && <div style={{ flex: "1.4 1 0" }} />}
              {METRIC_COLS.map((c) => (
                <div key={c.key} style={{ flex: `${c.flex} 1 0`, textAlign: "right" }} className="font-mono">
                  {c.key === "samples" ? fmtNum(totals.samples)
                    : c.key === "pieces" ? fmtNum(totals.pieces)
                    : c.key === "recovered" ? fmtNum(totals.recovered)
                    : c.key === "rate" ? (s ? fmtPct(s.bd_recover_rate) : "—")
                    : (s ? fmtPct(s.bd_piece_recover_rate) : "—")}
                </div>
              ))}
            </div>
            <div className="flex-none flex items-center justify-end px-3 py-1 border-t">
              <PageNav compact label="回收明细分页" page={page} pages={pageCount} onPage={setPage} />
            </div>
          </CardContent>
        </Card>

        {/* 国家占比 */}
        <Card className="@container flex flex-col min-h-0 overflow-hidden">
          <CardHeader className="pb-1.5 flex-none">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <CardTitle className="text-sm">国家占比（BD）</CardTitle>
                <HelpTip label="国家占比">
                  <Bullets items={["点切片 / 图例 → 下钻该国，右侧粉丝分层同步", "再点一次 → 取消下钻"]} />
                </HelpTip>
              </div>
              <div className="flex gap-0.5 p-0.5 bg-muted rounded-md flex-none">
                {(["发样达人", "回收素材"] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => setMetric(m)}
                    className={`text-[10.5px] px-2 py-1 rounded whitespace-nowrap ${metric === m ? "bg-background shadow-sm font-medium" : "text-muted-foreground"}`}
                  >{m}</button>
                ))}
              </div>
            </div>
          </CardHeader>
          <CardContent className="flex-1 min-h-0 flex items-center gap-2 overflow-hidden pt-0 @max-xl:px-3 @max-xl:pb-2">
            <div className="relative min-w-0 shrink h-full aspect-square" style={{ maxWidth: "48%" }}>
              <svg viewBox="0 0 150 150" className="w-full h-full block">
                {countrySlices.map((sl, i) => (
                  <circle key={i} cx={75} cy={75} r={sl.r} fill="none" stroke={sl.color} strokeWidth={sl.sw}
                    strokeDasharray={sl.dash} strokeDashoffset={sl.offset} transform="rotate(-90 75 75)"
                    style={{ cursor: "pointer" }}
                    onClick={() => setPieCountryDrill((p) => (p === countryPieItems[i]?.country ? null : countryPieItems[i]?.country ?? null))} />
                ))}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <div className="font-mono text-lg @max-xl:text-sm @max-md:text-[10px] font-semibold">{fmtNum(countryPieTotal)}</div>
              </div>
            </div>
            {/* 图例按内容宽度占位不收缩，空间不够时缩饼图 → 不会压到图例；卡片窄时图例收紧，再窄隐藏数量（悬停可见） */}
            <div
              className="grid gap-x-3 gap-y-1 @max-xl:gap-x-1.5 @max-xl:gap-y-0 grow shrink-0 basis-auto content-center justify-center text-[12.5px] @max-xl:text-[11px]"
              style={{ gridTemplateColumns: `repeat(${countryPieItems.length > 6 ? 2 : 1}, 10px auto auto auto)` }}
            >
              {countryPieItems.map((it) => (
                <button type="button" key={it.country}
                  aria-pressed={pieCountryDrill === it.country}
                  title={`${it.country} · ${fmtNum(it.count)}`}
                  className="grid items-center px-1 @max-xl:px-0 py-0.5 @max-xl:py-0 rounded cursor-pointer text-left"
                  style={{
                    gridColumn: "span 4",
                    gridTemplateColumns: "subgrid",
                    background: pieCountryDrill === it.country ? "rgba(0,0,0,.06)" : "transparent",
                    fontWeight: pieCountryDrill === it.country ? 600 : 400,
                  }}
                  onClick={() => setPieCountryDrill((p) => (p === it.country ? null : it.country))}
                >
                  <span className="w-2.5 h-2.5 rounded-sm" style={{ background: countryColor(it.country) }} />
                  <span className="whitespace-nowrap">{it.country}</span>
                  <span className="text-right font-mono tabular-nums">{fmtPct(countryPieTotal ? it.count / countryPieTotal : null)}</span>
                  <span className="text-right font-mono tabular-nums text-muted-foreground @max-md:hidden">{fmtNum(it.count)}</span>
                </button>
              ))}
              {!countryPieItems.length && <div className="col-span-full text-xs text-muted-foreground">{loading ? "" : err ? "读取失败" : "暂无数据"}</div>}
            </div>
          </CardContent>
        </Card>

        {/* 粉丝分层 */}
        <Card className="@container flex flex-col min-h-0 overflow-hidden">
          <CardHeader className="pb-1.5 flex-none">
            <div className="flex items-center gap-1">
              <CardTitle className="text-sm">粉丝量分布（BD{pieCountryDrill ? ` · ${pieCountryDrill}` : " · 全部国家"}）</CardTitle>
              <HelpTip label="粉丝量分布">
                <Bullets items={["各达人按所在国家门槛定档 → 合并统计", "门槛：其他国家 · MX 分开"]} />
              </HelpTip>
            </div>
          </CardHeader>
          <CardContent className="flex-1 min-h-0 flex items-center gap-2 overflow-hidden pt-0 @max-xl:px-3 @max-xl:pb-2">
            <div className="relative min-w-0 shrink h-full aspect-square" style={{ maxWidth: "48%" }}>
              <svg viewBox="0 0 150 150" className="w-full h-full block">
                {tierSlices.map((sl, i) => (
                  <circle key={i} cx={75} cy={75} r={sl.r} fill="none" stroke={sl.color} strokeWidth={sl.sw}
                    strokeDasharray={sl.dash} strokeDashoffset={sl.offset} transform="rotate(-90 75 75)" />
                ))}
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <div className="font-mono text-lg @max-xl:text-sm @max-md:text-[10px] font-semibold">{fmtNum(tierTotal)}</div>
              </div>
            </div>
            <div className="grid grid-cols-[10px_repeat(5,auto)] @max-md:grid-cols-[10px_repeat(4,auto)] gap-x-3 gap-y-1 @max-xl:gap-x-1.5 @max-xl:gap-y-0.5 grow shrink-0 basis-auto content-center justify-center items-center text-[12.5px] @max-xl:text-[11px]">
              <span /><span />
              <span className="text-right text-[11px] text-muted-foreground whitespace-nowrap">其他</span>
              <span className="text-right text-[11px] text-muted-foreground">MX</span>
              <span /><span className="@max-md:hidden" />
              {tierSource.map((it) => {
                const th = data?.fan_tier_pie.thresholds[it.tier];
                return (
                  <React.Fragment key={it.tier}>
                    <span className="w-2.5 h-2.5 rounded-sm" style={{ background: TIER_COLOR[it.tier] }} />
                    <span className="font-semibold whitespace-nowrap">{it.tier}</span>
                    <span className="text-right font-mono tabular-nums text-[11.5px] @max-xl:text-[10px] text-muted-foreground whitespace-nowrap">{th?.其他 ?? ""}</span>
                    <span className="text-right font-mono tabular-nums text-[11.5px] @max-xl:text-[10px] text-muted-foreground whitespace-nowrap">{th?.MX ?? ""}</span>
                    <span title={fmtNum(it.count)} className="text-right font-mono tabular-nums">{fmtPct(tierTotal ? it.count / tierTotal : null)}</span>
                    <span className="text-right font-mono tabular-nums text-muted-foreground whitespace-nowrap @max-md:hidden">{fmtNum(it.count)}</span>
                  </React.Fragment>
                );
              })}
            </div>
          </CardContent>
        </Card>

        {/* 每日发样/回收 */}
        <Card className="xl:col-span-2 flex flex-col min-h-0 overflow-hidden">
          <CardHeader className="pb-1.5 flex-none">
            <div className="flex items-baseline justify-between gap-3 flex-wrap">
              <CardTitle className="text-sm">发样数量 / 回收素材数量</CardTitle>
              <div className="flex items-center gap-3 text-[10.5px] text-muted-foreground flex-wrap">
                <button
                  type="button"
                  onClick={() => setShowSend((v) => !v)}
                  className="inline-flex items-center gap-1"
                  style={{ opacity: showSend ? 1 : 0.35 }}
                >
                  <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: C_SEND }} />发样
                </button>
                <button
                  type="button"
                  onClick={() => setShowBD((v) => !v)}
                  className="inline-flex items-center gap-1"
                  style={{ opacity: showBD ? 1 : 0.35 }}
                >
                  <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: C_REC }} />BD素材
                </button>
                <button
                  type="button"
                  onClick={() => setShowEditor((v) => !v)}
                  className="inline-flex items-center gap-1"
                  style={{ opacity: showEditor ? 1 : 0.35 }}
                >
                  <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: C_EDIT }} />剪辑素材
                </button>
                {showRate && (
                  <span className="inline-flex items-center gap-1"><span className="w-3 h-0.5 inline-block" style={{ background: C_LINE }} />履约率（右轴）</span>
                )}
                <HelpTip label="发样数量 / 回收素材数量">
                  <Bullets items={[
                    "点图例 → 显示 / 隐藏该系列",
                    "点下方同事 → 深色柱 = 其数量，浅橙虚线 = 其履约率",
                    "灰色同事：不在同事筛选内，或当前范围无数据",
                  ]} />
                </HelpTip>
              </div>
            </div>
          </CardHeader>
          <CardContent className="flex-1 min-h-0 flex flex-col pt-0">
            <div className="relative flex-1 min-h-0">
              {chart ? (
                <>
                  <svg viewBox={`0 0 ${chart.W} ${chart.H}`} preserveAspectRatio="none" width="100%" height="100%" style={{ display: "block" }}>
                    {chart.gridLines.map((g, i) => (
                      <line key={i} x1={chart.padL} y1={g.y} x2={chart.W - chart.padR} y2={g.y} stroke="rgba(0,0,0,.08)" strokeWidth={1} />
                    ))}
                    {chart.bars.map((b, i) => <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} fill={b.fill} opacity={b.opacity} />)}
                    {showRate && (
                      <>
                        <line x1={chart.padL} y1={chart.rateBase} x2={chart.W - chart.padR} y2={chart.rateBase} stroke={C_LINE} strokeWidth={1} strokeDasharray="3 4" opacity={0.45} />
                        <polyline points={chart.lineNodes.map((n) => `${n.x.toFixed(1)},${n.y.toFixed(1)}`).join(" ")} fill="none" stroke={C_LINE} strokeWidth={2} strokeLinejoin="round" />
                        {highlightStaff && (
                          <polyline points={chart.personNodes.map((n) => `${n.x.toFixed(1)},${n.y.toFixed(1)}`).join(" ")} fill="none" stroke={PERSON_LINE} strokeWidth={2} strokeDasharray="5 4" strokeLinejoin="round" />
                        )}
                        {chart.lineNodes.map((n, i) => <circle key={i} cx={n.x} cy={n.y} r={3} fill="#fff" stroke={C_LINE} strokeWidth={2} />)}
                      </>
                    )}
                    {chart.xTicks.map((t, i) => <line key={i} x1={t.x} y1={356} x2={t.x} y2={361} stroke="rgba(0,0,0,.25)" strokeWidth={1} />)}
                    <line x1={chart.padL} y1={chart.y0} x2={chart.W - chart.padR} y2={chart.y0} stroke="rgba(0,0,0,.2)" strokeWidth={1} />
                    <line x1={chart.padL} y1={chart.yTop} x2={chart.padL} y2={chart.y0} stroke="rgba(0,0,0,.2)" strokeWidth={1} />
                    <line x1={chart.W - chart.padR} y1={chart.yTop} x2={chart.W - chart.padR} y2={chart.y0} stroke="rgba(0,0,0,.2)" strokeWidth={1} />
                  </svg>
                  <div className="absolute inset-0 pointer-events-none">
                    {chart.yLeft.map((t, i) => (
                      <div key={`l${i}`} className="absolute text-[10.5px] font-mono text-muted-foreground" style={{ top: `${(t.y / chart.H) * 100}%`, right: `${100 - (50 / chart.W) * 100}%`, transform: "translateY(-50%)" }}>{t.label}</div>
                    ))}
                    {showRate && chart.yRight.map((t, i) => (
                      <div key={`r${i}`} className="absolute text-[10.5px] font-mono" style={{ color: C_LINE, top: `${(t.y / chart.H) * 100}%`, left: `${(1070 / chart.W) * 100}%`, transform: "translateY(-50%)" }}>{t.label}</div>
                    ))}
                    {chart.xTicks.map((t, i) => (
                      <div key={`x${i}`} className="absolute text-[10.5px] font-mono text-muted-foreground/70" style={{ top: `${(372 / chart.H) * 100}%`, left: `${(t.x / chart.W) * 100}%`, transform: "translate(-50%,-50%)" }}>{t.label}</div>
                    ))}
                  </div>
                  <div onMouseMove={onChartMove} onMouseLeave={() => setHover(null)} className="absolute inset-0" style={{ cursor: "crosshair" }} />
                  {hv && hover && (
                    <div
                      className="absolute rounded-md px-2.5 py-2 text-xs pointer-events-none z-10"
                      style={{
                        left: hover.px, top: hover.py,
                        transform: hover.flip ? "translate(-108%,-50%)" : "translate(12px,-50%)",
                        background: "rgba(27,26,24,.93)", color: "#fff", boxShadow: "0 4px 14px rgba(0,0,0,.22)", lineHeight: 1.55,
                      }}
                    >
                      <div className="font-semibold mb-0.5">{hv.date}</div>
                      {showSend && <div className="flex justify-between gap-4"><span className="opacity-70">发样</span><span className="font-mono">{hv.sample}</span></div>}
                      {showBD && <div className="flex justify-between gap-4"><span className="opacity-70">BD素材</span><span className="font-mono">{hv.recover}</span></div>}
                      {showEditor && <div className="flex justify-between gap-4"><span className="opacity-70">剪辑素材</span><span className="font-mono">{hv.editor_recover}</span></div>}
                      {showRate && <div className="flex justify-between gap-4"><span className="opacity-70">履约率</span><span className="font-mono">{fmtPct(hv.rate)}</span></div>}
                      {highlightStaff && (showSend || showBD) && (
                        <>
                          {showSend && <div className="mt-1 pt-1 border-t border-white/20 flex justify-between gap-4"><span className="opacity-70">{highlightStaff} 发样</span><span className="font-mono">{hv.by_staff[highlightStaff]?.sample ?? 0}</span></div>}
                          {showBD && <div className={`flex justify-between gap-4 ${showSend ? "" : "mt-1 pt-1 border-t border-white/20"}`}><span className="opacity-70">{highlightStaff} BD素材</span><span className="font-mono">{hv.by_staff[highlightStaff]?.recover ?? 0}</span></div>}
                          {showRate && <div className="flex justify-between gap-4"><span className="opacity-70">{highlightStaff} 履约率</span><span className="font-mono">{hv.by_staff[highlightStaff]?.sample ? fmtPct(hv.by_staff[highlightStaff].recover / hv.by_staff[highlightStaff].sample) : "—"}</span></div>}
                        </>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="flex items-center justify-center h-full text-xs text-muted-foreground">{loading ? "" : err ? "读取失败" : "暂无数据"}</div>
              )}
            </div>
            <div role="group" aria-label="高亮同事" className="flex-none flex flex-wrap items-center justify-center gap-1.5 pt-1.5">
              {[...duty.bd, ...duty.offBd.filter((n) => staffWithData.has(n))].map((n) => {
                const ok = canHighlight(n);
                const on = ok && highlightStaff === n;
                return (
                  <button
                    key={n}
                    type="button"
                    disabled={!ok}
                    aria-pressed={on}
                    onClick={() => setHighlightStaff((p) => (p === n ? null : n))}
                    className="text-[10.5px] px-2.5 py-1 rounded-full border inline-flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-35"
                    style={{ border: `1px solid ${on ? "transparent" : "rgba(0,0,0,.13)"}`, background: on ? staffColor(n) : "transparent", color: on ? "#fff" : "rgba(0,0,0,.65)" }}
                  >
                    <span className="w-2 h-2 rounded-full flex-none" style={{ background: on ? "#fff" : ok ? staffColor(n) : "rgba(0,0,0,.3)" }} />
                    {n}
                  </button>
                );
              })}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
