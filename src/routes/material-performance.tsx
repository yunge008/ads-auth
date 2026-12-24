// GMV Max 日报（2026-12-01 起取代「素材成效」与「数据查阅 · GMV Max」，tab key 沿用 material-performance）。
// 数据：co_daily（达人出单同步，BC-GMV MAX /gmv_max/report/get/ 素材 × 商品 × 天，USD）→ Edge Function gmv-max-daily → RPC gmv_daily_view。
// 1201.439 改版：站点 / 素材 / 商品 三个 TAB；站点行展开下钻 广告组 / 达人 / 素材；商品行展开到 VID。
import * as React from "react";
import { PageNav } from "@/components/PageNav";
import { PadRows } from "@/components/PagedTable";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { createFileRoute } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, Download, RefreshCw } from "lucide-react";
import { DateRangePicker } from "@/components/DateRangePicker";
import { sgToday, shiftDay, type DateRange } from "@/lib/date-range";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Help } from "@/components/reviews/shared";
import { Sparkline, TrendChart } from "@/components/attribution/ResultCharts";
import { ListingTitle } from "@/components/ListingTitle";
import { invokeFn } from "@/lib/api";
import { SITE_ORDER, bySiteOrder } from "@/lib/sites";
import { fmtInt, fmtMoney } from "@/lib/format";
import { exportName } from "@/lib/exportName";
import { ABOVE_MASK, LoadingText, PageLoading } from "@/components/Loading";

export const Route = createFileRoute("/material-performance")({
  head: () => ({ meta: [{ title: "AR看板 - 投放" }] }),
  component: GmvMaxDailyPage,
});

type Tab = "country" | "vid" | "spu";
type View = "country" | "campaign" | "creator" | "vid" | "spu";
type Metrics = { gmv: number; cost: number; orders: number; imps: number; clicks: number; vids: number };
type CountryRow = Metrics & { k: string };
type CountryResp = {
  rows: CountryRow[];
  days: Array<{ d: string; gmv: number; cost: number; orders: number }>;
  total: Metrics;
  sites: string[];
  coverage: { min: string | null; max: string | null };
  synced_at: string | null;
};
type CampaignRow = Metrics & { k: string; country: string; spus: number; name: string | null; status: string | null; adv_name: string | null };
type CreatorRow = Metrics & { k: string; country: string; name: string | null };
type ItemRow = Metrics & {
  k: string; country: string; sites: number; n_other: number; spu: string | null; title: string | null; sku: string | null;
  handle: string | null; nickname: string | null; series: Array<[string, number]> | null;
};
type ListResp<R> = { rows: R[]; row_count: number; series_start?: string; error?: string };

const TAB_LABEL: Record<Tab, string> = { country: "站点", vid: "素材", spu: "商品" };
const PAGE = 20;

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(2)}%` : "—");
const roiOf = (m: Metrics) => (m.cost > 0 ? m.gmv / m.cost : null);

/** 结果缓存：同一组参数只请求一次（刷新按钮清空） */
const cache = new Map<string, Promise<unknown>>();
function fetchView<T>(body: Record<string, unknown>): Promise<T> {
  const key = JSON.stringify(body);
  let p = cache.get(key) as Promise<T> | undefined;
  if (!p) {
    p = invokeFn<T>("gmv-max-daily", body, { timeout: 90000 });
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return p;
}
function useView<T>(body: Record<string, unknown> | null, nonce: number) {
  const [state, setState] = React.useState<{ data: T | null; loading: boolean; error: string | null }>({ data: null, loading: !!body, error: null });
  const key = body ? JSON.stringify(body) : "";
  React.useEffect(() => {
    if (!body) { setState((s) => (s.loading ? { ...s, loading: false } : s)); return; } // 切走时停掉读取状态，否则蒙版不消失
    let live = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    fetchView<T>(body).then(
      (d) => live && setState({ data: d, loading: false, error: null }),
      (e) => live && setState({ data: null, loading: false, error: (e as Error).message }),
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nonce]);
  return state;
}

function csv(name: string, head: string[], lines: unknown[][]) {
  const esc = (v: unknown) => { const s = String(v ?? ""); return /^[=+\-@]/.test(s) ? `'${s}` : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const blob = new Blob(["﻿" + [head, ...lines].map((l) => l.map(esc).join(",")).join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = exportName(name);
  a.click();
  URL.revokeObjectURL(a.href);
}
const metricCsv = (m: Metrics) => [m.gmv.toFixed(2), m.cost.toFixed(2), m.cost ? (m.gmv / m.cost).toFixed(2) : "", m.orders, m.imps ? (m.clicks / m.imps).toFixed(4) : "", m.clicks ? (m.orders / m.clicks).toFixed(4) : ""];
const METRIC_HEAD = ["广告GMV", "消耗", "ROI", "订单", "CTR", "CVR"];

function GmvMaxDailyPage() {
  const [range, setRange] = React.useState<DateRange>(() => { const t = sgToday(); return [shiftDay(t, -6), t]; });
  const [tab, setTab] = React.useState<Tab>("country");
  const [sites, setSites] = React.useState<string[]>([]);
  const [nonce, setNonce] = React.useState(0);
  const base = React.useMemo(() => ({ start: range[0], end: range[1], countries: sites }), [range, sites]);
  const top = useView<CountryResp>({ ...base, view: "country" }, nonce);
  const list = useView<ListResp<ItemRow>>(tab === "country" ? null : { ...base, view: tab }, nonce);
  const data = top.data;
  const t = data?.total;
  const loading = top.loading || list.loading;
  const error = top.error ?? (tab === "country" ? null : list.error);
  const refresh = () => { cache.clear(); setNonce((n) => n + 1); };
  const fileBase = `GMV_Max日报_${TAB_LABEL[tab]}_${range[0]}_${range[1]}.csv`;
  const exportCsv = () => {
    if (tab === "country") {
      csv(fileBase, ["站点", ...METRIC_HEAD, "有消耗素材"], (data?.rows ?? []).map((r) => [r.k, ...metricCsv(r), r.vids]));
    } else {
      const rows = list.data?.rows ?? [];
      csv(fileBase,
        tab === "vid" ? ["VID", "达人昵称", "用户名", "站点", "SKU", "PID", "listing", ...METRIC_HEAD] : ["PID", "listing", "SKU", "站点", ...METRIC_HEAD, "有消耗素材"],
        rows.map((r) => tab === "vid"
          ? [r.k === "-1" ? "商品卡" : r.k, r.nickname, r.handle, r.sites > 1 ? `${r.sites} 个站点` : r.country, r.sku, r.spu, r.title, ...metricCsv(r)]
          : [r.k, r.title, r.sku, r.sites > 1 ? `${r.sites} 个站点` : r.country, ...metricCsv(r), r.vids]));
    }
  };
  const { boxRef, box } = useChartBox(tab === "country" ? (data?.rows.length ?? 0) : null);
  const canExport = tab === "country" ? !!data?.rows.length : !!list.data?.rows.length;

  return (
    <TooltipProvider delayDuration={120}>
      <div className="space-y-3">
        <PageLoading show={loading} error={error} onRetry={refresh} />
        <div className={`flex flex-wrap items-center gap-2 ${ABOVE_MASK}`}>
          <DateRangePicker start={range[0]} end={range[1]} onChange={(s, e) => setRange([s, e])} />
          <div className="inline-flex overflow-hidden rounded-md border" role="tablist" aria-label="维度">
            {(Object.keys(TAB_LABEL) as Tab[]).map((d) => (
              <button key={d} type="button" role="tab" aria-selected={tab === d} className={`px-3 py-1 text-sm ${tab === d ? "bg-secondary font-medium" : "hover:bg-muted"}`} onClick={() => setTab(d)}>{TAB_LABEL[d]}</button>
            ))}
          </div>
          <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
            {data?.synced_at ? `同步至 ${new Date(data.synced_at).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}` : ""}
            <Help label="数据说明" text={[
              "来源：BC-GMV MAX /gmv_max/report/get/（素材 × 商品 × 天，USD）",
              "同步：今天每小时、昨天每 6 小时、前天每天 2 次；只含当天启用的广告户",
              `数据起点 ${data?.coverage.min ?? "—"}；更早的历史待回补`,
              "广告 GMV 只含 GMV Max 归因订单 ≠ 店铺 GMV",
              "日期 = 广告户时区自然日",
              "CTR = 点击 ÷ 曝光 · CVR = 订单 ÷ 点击",
            ]} />
          </span>
          <Button size="sm" variant="outline" className="h-8" onClick={refresh} disabled={loading}><RefreshCw className={`mr-1 h-4 w-4 ${loading ? "animate-spin" : ""}`} />刷新</Button>
          <Button size="sm" variant="outline" className="h-8" onClick={exportCsv} disabled={!canExport}><Download className="mr-1 h-4 w-4" />导出</Button>
        </div>

        <div className={`flex flex-wrap gap-1 ${ABOVE_MASK}`} role="group" aria-label="站点">
          <Button size="sm" variant={sites.length ? "outline" : "secondary"} className="h-7 px-2.5" onClick={() => setSites([])}>全部站点</Button>
          {SITE_ORDER.map((c) => {
            const has = (data?.sites ?? []).includes(c);
            const on = sites.includes(c);
            return (
              <Button key={c} size="sm" variant={on ? "secondary" : "outline"} className="h-7 px-2.5" disabled={!has && !on}
                onClick={() => setSites(on ? sites.filter((x) => x !== c) : [...sites, c].sort(bySiteOrder))}>{c}</Button>
            );
          })}
        </div>

        <div className="grid grid-cols-2 divide-x divide-y rounded-lg border sm:grid-cols-4 lg:grid-cols-8 lg:divide-y-0">
          {([
            ["广告 GMV", fmtMoney(t?.gmv), ["来源：BC-GMV MAX gross_revenue"]],
            ["花费", fmtMoney(t?.cost), ["来源：BC-GMV MAX cost"]],
            ["ROI", t && t.cost ? (t.gmv / t.cost).toFixed(2) : "—", ["广告 GMV ÷ 花费"]],
            ["订单", fmtInt(t?.orders), ["来源：BC-GMV MAX orders"]],
            ["CTR", t ? pct(t.clicks, t.imps) : "—", ["点击 ÷ 曝光"]],
            ["CVR", t ? pct(t.orders, t.clicks) : "—", ["订单 ÷ 点击"]],
            ["有消耗素材", fmtInt(t?.vids), ["花费 > 0 的 VID 去重"]],
            ["客单价", t && t.orders ? fmtMoney(t.gmv / t.orders) : "—", ["广告 GMV ÷ 订单"]],
          ] as Array<[string, string, string[]]>).map(([l, v, h]) => (
            <div key={l} className="grid gap-0.5 px-4 py-3">
              <div className="flex items-center gap-1 text-xs text-muted-foreground">{l}<Help label={`${l}说明`} text={h} /></div>
              <div className="text-xl font-semibold tabular-nums">{v}</div>
            </div>
          ))}
        </div>

        <div ref={boxRef} className="overflow-hidden rounded-lg border px-3 py-1">
          {data?.days.length ? (
            <TrendChart roomy months={data.days.map((d) => d.d.slice(5))} gmv={data.days.map((d) => d.gmv)} cost={data.days.map((d) => d.cost)} width={box.w} height={box.h} fontScale={1.15} />
          ) : (
            <div className="py-16 text-center text-sm text-muted-foreground">{top.loading ? "" : top.error ? "读取失败" : "所选日期没有数据"}</div>
          )}
        </div>

        {tab === "country" ? (
          <CountryTable rows={data?.rows ?? []} total={t} loading={top.loading} base={base} nonce={nonce} />
        ) : (
          <ItemTable kind={tab} resp={list.data} loading={list.loading} end={range[1]} base={base} nonce={nonce} />
        )}
      </div>
    </TooltipProvider>
  );
}

/* ---------------- 通用小件 ---------------- */

/** 图表尺寸（1225.777 负责人：图太小，宽高都有富裕）：宽 = 容器实际宽度（1:1 不缩放）；
 *  高 = 站点 TAB 下把一屏剩余高度用满（站点表仍一屏放下），200–520；素材 / 商品 TAB 表很长，固定 260。展开下钻不改变图高。 */
function useChartBox(siteRows: number | null) {
  const boxRef = React.useRef<HTMLDivElement>(null);
  const [box, setBox] = React.useState({ w: 1240, h: 260 });
  React.useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      if (!el.clientWidth) return; // 页面保活隐藏时宽度为 0，不更新
      let top = el.getBoundingClientRect().top + window.scrollY;
      for (let p = el.parentElement; p; p = p.parentElement) top += p.scrollTop;
      // 图下方：站点表（表头 32 + 每行约 33）+ 间距与边框 28 + 页面下边距 24
      const h = siteRows == null ? 260 : Math.max(200, Math.min(520, Math.floor(window.innerHeight - top - 32 - siteRows * 33 - 28 - 24)));
      const w = Math.max(480, el.clientWidth - 24);
      setBox((b) => (b.w === w && b.h === h ? b : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    return () => { ro.disconnect(); window.removeEventListener("resize", measure); };
  }, [siteRows]);
  return { boxRef, box };
}

const TH = "sticky top-0 z-10 bg-muted px-3 py-2 font-medium";
function MetricHeads({ vids = false }: { vids?: boolean }) {
  return (
    <>
      <th className={`${TH} text-right`}>广告 GMV</th>
      <th className={`${TH} text-right`}>消耗</th>
      <th className={`${TH} text-right`}>ROI</th>
      <th className={`${TH} text-right`}>订单</th>
      <th className={`${TH} text-right`}>CTR</th>
      <th className={`${TH} text-right`}>CVR</th>
      {vids && <th className={`${TH} text-right`}>素材</th>}
    </>
  );
}
function MetricCells({ m, vids = false }: { m: Metrics; vids?: boolean }) {
  const roi = roiOf(m);
  return (
    <>
      <td className="text-right font-semibold">{fmtMoney(m.gmv)}</td>
      <td className="text-right">{fmtMoney(m.cost)}</td>
      <td className={`text-right ${roi != null && roi < 3 ? "text-amber-600 dark:text-amber-400" : ""}`}>{roi == null ? "—" : roi.toFixed(2)}</td>
      <td className="text-right">{fmtInt(m.orders)}</td>
      <td className="text-right">{pct(m.clicks, m.imps)}</td>
      <td className="text-right">{pct(m.orders, m.clicks)}</td>
      {vids && <td className="text-right">{fmtInt(m.vids)}</td>}
    </>
  );
}
function Pager({ page, total, setPage, size = PAGE }: { page: number; total: number; setPage: (p: number) => void; size?: number }) {
  // 固定在表格下方右侧，只有 1 页也显示（负责人 2026-12-24）
  const pages = Math.max(1, Math.ceil(total / size));
  return (
    <div className="flex items-center justify-end gap-2 px-3 py-1.5 text-xs text-muted-foreground">
      <span>{total ? page * size + 1 : 0}–{Math.min(total, (page + 1) * size)} / {fmtInt(total)}</span>
      <PageNav compact page={page} pages={pages} onPage={setPage} />
    </div>
  );
}
function Truncated({ shown, total }: { shown: number; total: number }) {
  return total > shown ? <div className="px-3 py-1 text-xs text-muted-foreground">共 {fmtInt(total)} 行，按 GMV 取前 {fmtInt(shown)}（导出同样）</div> : null;
}
function Expander({ open, onClick, label }: { open: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onClick(); }} aria-expanded={open} aria-label={label} className="mr-1 inline-flex align-middle text-muted-foreground hover:text-foreground">
      {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
    </button>
  );
}

/* ---------------- 站点 TAB ---------------- */

/** 下钻每页行数：让「站点行 + 展开的下钻行」在一屏内放下（1203.474 负责人定）；按窗口高度估算 */
function useFitSize(siteRows: number) {
  const calc = () => (typeof window === "undefined" ? PAGE : Math.max(5, Math.min(40, Math.floor((window.innerHeight - 140 - siteRows * 30 - 90) / 34))));
  const [n, setN] = React.useState(calc);
  React.useEffect(() => {
    const h = () => setN(calc());
    h();
    window.addEventListener("resize", h);
    return () => window.removeEventListener("resize", h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteRows]);
  return n;
}

function CountryTable({ rows, total, loading, base, nonce }: { rows: CountryRow[]; total?: Metrics; loading: boolean; base: Record<string, unknown>; nonce: number }) {
  const [open, setOpen] = React.useState<string | null>(null);
  const fit = useFitSize(rows.length);
  return (
    <div className="rounded-lg border">
      {/* table-fixed：10 列等宽均匀分布（1202.453）；展开行用 colSpan 不受影响 */}
      <table className="w-full table-fixed text-sm tabular-nums">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className={`${TH} text-left`}>站点</th>
            <MetricHeads vids />
            <th className={`${TH} text-right`}>GMV 占比</th>
            <th className={`${TH} text-right`}>客单价</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <React.Fragment key={r.k}>
              <tr className="cursor-pointer border-t hover:bg-muted/40 [&>td]:px-3 [&>td]:py-1.5" onClick={() => setOpen(open === r.k ? null : r.k)}>
                <td className="font-medium"><Expander open={open === r.k} onClick={() => setOpen(open === r.k ? null : r.k)} label={`展开 ${r.k}`} />{r.k}</td>
                <MetricCells m={r} vids />
                <td className="text-right">{total?.gmv ? `${((r.gmv / total.gmv) * 100).toFixed(1)}%` : "—"}</td>
                <td className="text-right">{r.orders ? fmtMoney(r.gmv / r.orders) : "—"}</td>
              </tr>
              {open === r.k && (
                <tr className="border-t bg-muted/20"><td colSpan={10} className="p-2"><SiteDrill site={r.k} base={base} nonce={nonce} size={fit} /></td></tr>
              )}
            </React.Fragment>
          ))}
          {!rows.length && <tr><td colSpan={10} className="py-10 text-center text-muted-foreground">{loading ? "" : "没有数据"}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

type Drill = "campaign" | "creator" | "vid";
const DRILL_LABEL: Record<Drill, string> = { campaign: "广告组", creator: "达人", vid: "素材" };
function SiteDrill({ site, base, nonce, size }: { site: string; base: Record<string, unknown>; nonce: number; size: number }) {
  const [d, setD] = React.useState<Drill>("campaign");
  const body = { ...base, countries: [site], view: d };
  const res = useView<ListResp<CampaignRow & CreatorRow & ItemRow>>(body, nonce);
  return (
    <div className="overflow-x-auto rounded-md border bg-background [&_th]:static">
      <div className="flex items-center gap-1 border-b px-2 py-1" role="tablist" aria-label={`${site} 下钻`}>
        {(Object.keys(DRILL_LABEL) as Drill[]).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={d === k} className={`rounded px-2.5 py-0.5 text-xs ${d === k ? "bg-secondary font-medium" : "text-muted-foreground hover:bg-muted"}`} onClick={() => setD(k)}>{DRILL_LABEL[k]}</button>
        ))}
        {d === "campaign" && <Help label="广告组说明" text={["全部组（含已关闭），状态 = 最近一次同步时的启用 / 停用", "所选日期没数据的组也列出（数值 0）", "组归属：达人出单同步时记下；一个素材×商品落在多个组 → 归花费最大的组", "12-25 前同步的日期没有组 id → 「未记录组」"]} />}
      </div>
      {res.error ? (
        <div className="px-3 py-4 text-xs text-destructive">{res.error}</div>
      ) : res.data?.error ? (
        <div className="px-3 py-4 text-xs text-destructive">{res.data.error}</div>
      ) : d === "campaign" ? (
        <CampaignTable resp={res.data} loading={res.loading} size={size} site={site} base={base} nonce={nonce} />
      ) : d === "creator" ? (
        <CreatorTable resp={res.data} loading={res.loading} size={size} site={site} base={base} nonce={nonce} />
      ) : (
        <ItemTable kind="vid" resp={res.data} loading={res.loading} end={String(base.end)} base={base} nonce={nonce} nested size={size} />
      )}
    </div>
  );
}

function CampaignTable({ resp, loading, size, site, base, nonce }: { resp: ListResp<CampaignRow> | null; loading: boolean; size: number; site: string; base: Record<string, unknown>; nonce: number }) {
  const [page, setPage] = React.useState(0);
  const [open, setOpen] = React.useState<string | null>(null);
  const rows = resp?.rows ?? [];
  return (
    <>
      <table className="w-full text-sm tabular-nums">
        <thead className="text-xs text-muted-foreground">
          <tr><th className={`${TH} text-left`}>广告组</th><th className={`${TH} text-left`}>状态</th><MetricHeads vids /><th className={`${TH} text-right`}>商品</th></tr>
        </thead>
        <tbody>
          {rows.slice(page * size, (page + 1) * size).map((r) => (
            <React.Fragment key={r.k}>
              <tr className="cursor-pointer border-t hover:bg-muted/40 [&>td]:px-3 [&>td]:py-1.5" onClick={() => setOpen(open === r.k ? null : r.k)}>
                <td className="max-w-[26rem]">
                  <div className="flex items-start">
                    <Expander open={open === r.k} onClick={() => setOpen(open === r.k ? null : r.k)} label={`展开 ${r.name || r.k}`} />
                    <div className="min-w-0">
                      <div className="truncate font-medium" title={r.name ?? ""}>{r.k === "none" ? "未记录组" : r.name || r.k}</div>
                      {r.k !== "none" && <div className="truncate text-[11px] text-muted-foreground">{r.adv_name ?? ""} · <span className="font-mono">{r.k}</span></div>}
                    </div>
                  </div>
                </td>
                <td className="whitespace-nowrap">
                  {r.k === "none" ? "—" : r.status === "ENABLE"
                    ? <span className="rounded bg-emerald-100 px-1.5 text-[11px] text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">启用</span>
                    : <span className="rounded bg-muted px-1.5 text-[11px] text-muted-foreground" title={r.status ?? ""}>{r.status ? "停用" : "未知"}</span>}
                </td>
                <MetricCells m={r} vids />
                <td className="text-right">{fmtInt(r.spus)}</td>
              </tr>
              {open === r.k && (
                <tr className="border-t bg-muted/20"><td colSpan={10} className="p-2"><GroupDrill site={site} base={{ ...base, campaign: r.k }} nonce={nonce} size={size} /></td></tr>
              )}
            </React.Fragment>
          ))}
          {!rows.length && <tr><td colSpan={10} className="py-6 text-center text-xs text-muted-foreground">{loading ? <LoadingText className="text-xs" /> : "没有数据"}</td></tr>}
          {rows.length > size && !open && <PadRows n={size - rows.slice(page * size, (page + 1) * size).length} cols={10} h={34} />}
        </tbody>
      </table>
      <Pager page={page} total={rows.length} setPage={setPage} size={size} />
    </>
  );
}

/** 广告组 → PID / 达人 / 素材（gmv_daily_view 带 campaign 过滤） */
type GDrill = "spu" | "creator" | "vid";
const GDRILL_LABEL: Record<GDrill, string> = { spu: "PID", creator: "达人", vid: "素材" };
function GroupDrill({ site, base, nonce, size }: { site: string; base: Record<string, unknown>; nonce: number; size: number }) {
  const [d, setD] = React.useState<GDrill>("spu");
  const res = useView<ListResp<CreatorRow & ItemRow>>({ ...base, countries: [site], view: d }, nonce);
  return (
    <div className="overflow-x-auto rounded-md border bg-background [&_th]:static">
      <div className="flex items-center gap-1 border-b px-2 py-1" role="tablist" aria-label="广告组下钻">
        {(Object.keys(GDRILL_LABEL) as GDrill[]).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={d === k} className={`rounded px-2.5 py-0.5 text-xs ${d === k ? "bg-secondary font-medium" : "text-muted-foreground hover:bg-muted"}`} onClick={() => setD(k)}>{GDRILL_LABEL[k]}</button>
        ))}
      </div>
      {res.error ? <div className="px-3 py-4 text-xs text-destructive">{res.error}</div>
        : d === "creator" ? <CreatorTable resp={res.data} loading={res.loading} size={size} site={site} base={{ ...base, countries: [site] }} nonce={nonce} />
        : <ItemTable kind={d} resp={res.data} loading={res.loading} end={String(base.end)} base={{ ...base, countries: [site] }} nonce={nonce} nested size={size} />}
    </div>
  );
}

function CreatorTable({ resp, loading, size, site, base, nonce }: { resp: ListResp<CreatorRow> | null; loading: boolean; size: number; site: string; base: Record<string, unknown>; nonce: number }) {
  const [page, setPage] = React.useState(0);
  const [open, setOpen] = React.useState<string | null>(null);
  const rows = resp?.rows ?? [];
  return (
    <>
      <table className="w-full text-sm tabular-nums">
        <thead className="text-xs text-muted-foreground">
          <tr><th className={`${TH} text-left`}>达人</th><MetricHeads vids /></tr>
        </thead>
        <tbody>
          {rows.slice(page * size, (page + 1) * size).map((r) => (
            <React.Fragment key={r.k}>
              <tr className="cursor-pointer border-t hover:bg-muted/40 [&>td]:px-3 [&>td]:py-1.5" onClick={() => setOpen(open === r.k ? null : r.k)}>
                <td className="max-w-[22rem]">
                  <div className="flex items-start">
                    <Expander open={open === r.k} onClick={() => setOpen(open === r.k ? null : r.k)} label={`展开 ${r.name || r.k} 的素材`} />
                    <div className="min-w-0">
                      <div className="truncate font-medium">{r.k === "#card" ? "商品卡" : r.k === "#unknown" ? "未识别达人" : r.name || r.k}</div>
                      {!r.k.startsWith("#") && <div className="truncate text-[11px] text-muted-foreground">@{r.k}</div>}
                    </div>
                  </div>
                </td>
                <MetricCells m={r} vids />
              </tr>
              {open === r.k && (
                <tr className="border-t bg-muted/20"><td colSpan={8} className="p-2"><CreatorVids creator={r.k} site={site} base={base} nonce={nonce} /></td></tr>
              )}
            </React.Fragment>
          ))}
          {!rows.length && <tr><td colSpan={8} className="py-6 text-center text-xs text-muted-foreground">{loading ? <LoadingText className="text-xs" /> : "没有数据"}</td></tr>}
          {rows.length > size && !open && <PadRows n={size - rows.slice(page * size, (page + 1) * size).length} cols={8} h={34} />}
        </tbody>
      </table>
      <Pager page={page} total={rows.length} setPage={setPage} size={size} />
      {resp && <Truncated shown={rows.length} total={resp.row_count} />}
    </>
  );
}

/** 达人 → 素材：1222.728 起由后端按达人取（原来只在站点 GMV 前 500 个素材里找，长尾达人展开为空）；
 *  前端仍按用户名过滤一次：后台函数 / SQL 还没更新时回的是站点前 500，不能混进别的达人 */
function CreatorVids({ creator, site, base, nonce }: { creator: string; site: string; base: Record<string, unknown>; nonce: number }) {
  const res = useView<ListResp<ItemRow>>({ ...base, countries: [site], view: "vid", creator }, nonce);
  const rows = (res.data?.rows ?? []).filter((r) => (creator === "#card" ? r.k === "-1" : creator === "#unknown" ? r.k !== "-1" && !r.handle : r.handle === creator));
  const resp = res.data ? { ...res.data, rows, row_count: rows.length === res.data.rows.length ? res.data.row_count : rows.length } : null;
  return (
    <div className="overflow-x-auto rounded-md border bg-background [&_th]:static">
      {res.error ? <div className="px-3 py-4 text-xs text-destructive">{res.error}</div>
        : <ItemTable kind="vid" resp={resp} loading={res.loading} end={String(base.end)} base={base} nonce={nonce} nested />}
    </div>
  );
}

/* ---------------- 素材 / 商品 TAB ---------------- */

function Trend({ series, start, end }: { series: Array<[string, number]> | null; start?: string; end: string }) {
  const values = React.useMemo(() => {
    if (!start) return [];
    const m = new Map((series ?? []).map(([d, v]) => [d, v]));
    const out: number[] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) out.push(m.get(d) ?? 0);
    return out;
  }, [series, start, end]);
  return <Sparkline values={values} width={88} color="#16675a" />;
}
function PidCell({ r }: { r: ItemRow }) {
  if (!r.spu) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="min-w-0 max-w-[22rem]">
      <div className="font-mono text-xs">{r.spu}{r.n_other > 1 && <span className="ml-1 text-muted-foreground">+{r.n_other - 1}</span>}</div>
      <div className="truncate text-[11px] text-muted-foreground" title={r.title ?? ""}><ListingTitle title={r.title} fallback="—" /></div>
    </div>
  );
}

function ItemTable({ kind, resp, loading, end, base, nonce, nested = false, size: sizeProp }: {
  kind: "vid" | "spu"; resp: ListResp<ItemRow> | null; loading: boolean; end: string; base: Record<string, unknown>; nonce: number; nested?: boolean; size?: number;
}) {
  const [page, setPage] = React.useState(0);
  const [open, setOpen] = React.useState<string | null>(null);
  const rows = resp?.rows ?? [];
  React.useEffect(() => { setPage(0); setOpen(null); }, [resp]);
  // 顶层素材 / 商品表：每页行数按整屏算；下钻内的表沿用传入行数
  const fit = useFitPageSize({ fallbackRow: 50, max: 100, pager: 72 });
  const size = sizeProp ?? (nested ? PAGE : fit.pageSize);
  const cols = 13;
  const site = (r: ItemRow) => (r.sites > 1 ? `${r.sites} 个站点` : r.country);
  return (
    <div ref={nested ? undefined : fit.wrapRef} className={nested ? "" : "flex flex-col rounded-lg border"}>
      {/* 外框固定占满可用高度，表格区撑开，翻页条贴底不随行数上下跳 */}
      <div className={nested ? "" : "flex-1"}>
      <table className="w-full text-sm tabular-nums">
        <thead className="text-xs text-muted-foreground">
          {kind === "vid" ? (
            <tr>
              <th className={`${TH} text-left`}>VID</th>
              <th className={`${TH} text-left`}>达人</th>
              <th className={`${TH} text-left`}>站点</th>
              <th className={`${TH} text-left`}>SKU</th>
              <th className={`${TH} text-left`}>PID</th>
              <MetricHeads />
              <th className={`${TH} text-left`}>走势</th>
            </tr>
          ) : (
            <tr>
              <th className={`${TH} text-left`}>PID</th>
              <th className={`${TH} text-left`}>SKU</th>
              <th className={`${TH} text-left`}>站点</th>
              <MetricHeads vids />
              <th className={`${TH} text-left`}>走势</th>
            </tr>
          )}
        </thead>
        <tbody>
          {rows.slice(page * size, (page + 1) * size).map((r) => kind === "vid" ? (
            <tr key={r.k} className="border-t [&>td]:px-3 [&>td]:py-1.5">
              <td className="font-mono text-xs">{r.k === "-1" ? <span className="font-sans text-sm font-medium">商品卡</span> : r.k}</td>
              <td className="max-w-[14rem]">
                <div className="truncate font-medium">{r.nickname || (r.k === "-1" ? "—" : r.handle || "未识别")}</div>
                {r.handle && <div className="truncate text-[11px] text-muted-foreground">@{r.handle}</div>}
              </td>
              <td>{site(r)}</td>
              <td className="max-w-[10rem] truncate text-xs" title={r.sku ?? ""}>{r.sku ?? "—"}</td>
              <td><PidCell r={r} /></td>
              <MetricCells m={r} />
              <td><Trend series={r.series} start={resp?.series_start} end={end} /></td>
            </tr>
          ) : (
            <React.Fragment key={r.k}>
              <tr className="cursor-pointer border-t hover:bg-muted/40 [&>td]:px-3 [&>td]:py-1.5" onClick={() => setOpen(open === r.k ? null : r.k)}>
                <td><div className="flex"><Expander open={open === r.k} onClick={() => setOpen(open === r.k ? null : r.k)} label={`展开 ${r.k} 的素材`} /><PidCell r={{ ...r, n_other: 0 }} /></div></td>
                <td className="max-w-[10rem] truncate text-xs" title={r.sku ?? ""}>{r.sku ?? "—"}</td>
                <td>{site(r)}</td>
                <MetricCells m={r} vids />
                <td><Trend series={r.series} start={resp?.series_start} end={end} /></td>
              </tr>
              {open === r.k && (
                <tr className="border-t bg-muted/20"><td colSpan={cols} className="p-2"><SpuVids spu={r.k} base={base} nonce={nonce} end={end} /></td></tr>
              )}
            </React.Fragment>
          ))}
          {!rows.length && <tr><td colSpan={cols} className="py-10 text-center text-muted-foreground">{loading ? <LoadingText className="text-xs" /> : "没有数据"}</td></tr>}
          {(!nested || rows.length > size) && !open && <PadRows n={size - Math.max(1, rows.slice(page * size, (page + 1) * size).length)} cols={cols} h={nested ? 34 : fit.rowHeight} />}
        </tbody>
      </table>
      </div>
      <Pager page={page} total={rows.length} setPage={setPage} size={size} />
      {resp && <Truncated shown={rows.length} total={resp.row_count} />}
    </div>
  );
}

function SpuVids({ spu, base, nonce, end }: { spu: string; base: Record<string, unknown>; nonce: number; end: string }) {
  const res = useView<ListResp<ItemRow>>({ ...base, view: "vid", spu }, nonce);
  return (
    <div className="overflow-x-auto rounded-md border bg-background [&_th]:static">
      {res.error ? <div className="px-3 py-4 text-xs text-destructive">{res.error}</div>
        : <ItemTable kind="vid" resp={res.data} loading={res.loading} end={end} base={base} nonce={nonce} nested />}
    </div>
  );
}
