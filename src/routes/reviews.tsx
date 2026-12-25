import * as React from "react";
import { SITE_ORDER, bySiteOrder } from "@/lib/sites";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { RotateCw } from "lucide-react";
import { DateRangePicker } from "@/components/DateRangePicker";
import { lastDays, type DateRange } from "@/lib/date-range";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AlertsPanel } from "@/components/reviews/AlertsPanel";
import { DataPanel } from "@/components/reviews/DataPanel";
import { CommentsView } from "@/components/reviews/CommentsView";
import { EditsView } from "@/components/reviews/EditsView";
import { JudgemeView } from "@/components/reviews/JudgemeView";
import { LinksTable } from "@/components/reviews/LinksTable";
import { TrendView } from "@/components/reviews/TrendView";
import { addDays, daysBetween, ListingLabel, yesterday } from "@/components/reviews/shared";
import { reviewsApi, type Meta, type ReviewText, type Series, type TableRow } from "@/lib/reviewsApi";
import { ABOVE_MASK, PageLoading } from "@/components/Loading";

export const Route = createFileRoute("/reviews")({
  head: () => ({ meta: [{ title: "AR看板 - 店铺" }] }),
  component: ReviewsPage,
});

// Listing 评价监控（docs/LISTING_REVIEWS_PLAN.md）
const SITES: string[] = SITE_ORDER.filter((c) => c !== "BR");
const chip = (on: boolean) =>
  `h-7 rounded-full border px-3 text-xs transition-colors ${on ? "bg-foreground text-background border-foreground" : "bg-background hover:bg-muted"}`;

function ReviewsPage() {
  const [tab, setTab] = React.useState("trend");
  const [meta, setMeta] = React.useState<Meta | null>(null);
  const [sites, setSites] = React.useState<Set<string>>(() => new Set(SITES));
  const [to, setTo] = React.useState(yesterday());
  const [from, setFrom] = React.useState(addDays(yesterday(), -29));
  const [q, setQ] = React.useState("");
  const [qDeb, setQDeb] = React.useState("");
  // 修改记录另搜订单号 / 评论内容 / 买家，关键字单独一份
  const [eq, setEq] = React.useState("");
  const [eqDeb, setEqDeb] = React.useState("");
  const [series, setSeries] = React.useState<Series | null>(null);
  const [rows, setRows] = React.useState<TableRow[] | null>(null);
  const [texts, setTexts] = React.useState<ReviewText[] | null>(null);
  const [stars, setStars] = React.useState<number[]>([]);

  // 数据版本：上传 / 同步 / 点刷新后 +1，清掉各处查询缓存
  const [ver, setVer] = React.useState(0);
  const loadMeta = React.useCallback(() => {
    reviewsApi.meta().then(setMeta).catch((e) => toast.error(`读取失败：${(e as Error).message}`));
  }, []);
  React.useEffect(loadMeta, [loadMeta]);
  React.useEffect(() => { const t = setTimeout(() => setQDeb(q.trim()), 300); return () => clearTimeout(t); }, [q]);
  React.useEffect(() => { const t = setTimeout(() => setEqDeb(eq.trim()), 300); return () => clearTimeout(t); }, [eq]);

  // 全选时传空数组（= 全部站点，查询更快）；一个都没选时不查
  const allOn = sites.size === SITES.length;
  const siteList = React.useMemo(() => (sites.size === SITES.length ? [] : sites.size === 0 ? ["-"] : SITES.filter((s) => sites.has(s))), [sites]);
  const noSite = sites.size === 0;
  // 查询结果按条件缓存：切回之前看过的站点/日期/筛选直接显示，不重新请求（数据每晚才更新；刷新页面即清空）
  const cache = React.useRef(new Map<string, { series: Series; rows: TableRow[] }>());
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState("");
  React.useEffect(() => {
    if (from > to) return;
    setErr("");
    if (noSite) { setSeries({ base: [0, 0, 0, 0, 0], days: [], products: 0 }); setRows([]); setLoading(false); return; }
    const key = JSON.stringify([ver, siteList, from, to, qDeb]);
    const hit = cache.current.get(key);
    if (hit) { setSeries(hit.series); setRows(hit.rows); setLoading(false); return; }
    let stale = false;
    const span = daysBetween(from, to) + 1;
    setLoading(true); // 新数据回来前保留旧数据，不清空页面
    Promise.all([
      // 趋势多取一个同长度的上期，用于「较上期」
      reviewsApi.series({ sites: siteList, from: addDays(from, -span), to, q: qDeb }),
      reviewsApi.table({ sites: siteList, from, to, q: qDeb }),
    ]).then(([se, tb]) => {
      cache.current.set(key, { series: se, rows: tb.rows });
      if (!stale) { setSeries(se); setRows(tb.rows); }
    }).catch((e) => { if (!stale) setErr((e as Error).message); }).finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [siteList, from, to, qDeb, noSite, ver]);

  // 筛选框只匹配到一个 listing 时显示它的评价内容
  const single = rows && qDeb && rows.length === 1 ? rows[0] : null;
  React.useEffect(() => {
    if (!single) { setTexts(null); return; }
    let stale = false;
    reviewsApi.texts(single.pid, from, to, stars).then((r) => { if (!stale) setTexts(r.rows); }).catch((e) => toast.error((e as Error).message));
    return () => { stale = true; };
  }, [single?.pid, from, to, stars, ver]);

  // 跳转到某个链接时站点重置为全部，避免当前站点筛选把它筛掉
  const pickListing = (pid: string) => { setSites(new Set(SITES)); setQ(pid); setQDeb(pid); setTab("trend"); window.scrollTo({ top: 0 }); };
  // 「全部」= 最早有数据的日期（各店抓取起点 / 出单起点的最小值）→ 昨天
  const allFrom = React.useMemo(() => {
    const ds = (meta?.shops ?? []).flatMap((s) => [s.crawl_from, s.orders_from]).filter((d): d is string => !!d).sort();
    return ds[0] ?? "2024-01-01";
  }, [meta]);
  const extraPresets = React.useMemo(() => [lastDays(90), lastDays(180), { k: "all", label: "全部", range: (max: string): DateRange => [allFrom, max] }], [allFrom]);
  const skus = rows && qDeb ? rows.slice(0, 3) : [];

  return (
    <TooltipProvider delayDuration={150}>
      <Tabs value={tab} onValueChange={setTab} className="grid gap-3">
        <TabsList className={`w-fit ${ABOVE_MASK}`}>
          <TabsTrigger value="trend">趋势</TabsTrigger>
          <TabsTrigger value="links">链接</TabsTrigger>
          <TabsTrigger value="comments">评论内容</TabsTrigger>
          <TabsTrigger value="edits">修改记录</TabsTrigger>
          <TabsTrigger value="alerts">低分链接</TabsTrigger>
          <TabsTrigger value="judgeme">导出 Judge.me</TabsTrigger>
          <TabsTrigger value="data">同步记录</TabsTrigger>
        </TabsList>

        {tab !== "data" && tab !== "judgeme" && (
          <div className={`grid gap-2 ${ABOVE_MASK}`} role="group" aria-label="筛选">
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-8 shrink-0 text-xs text-muted-foreground" id="rv-lab-site">站点</span>
              <div className="flex flex-wrap gap-1" role="group" aria-labelledby="rv-lab-site">
                <button type="button" className={chip(allOn)} aria-pressed={allOn} onClick={() => setSites(allOn ? new Set() : new Set(SITES))}>全部</button>
                {SITES.map((s) => (
                  <button key={s} type="button" className={chip(sites.has(s))} aria-pressed={sites.has(s)}
                    onClick={() => setSites((old) => { const n = new Set(old); if (n.has(s)) n.delete(s); else n.add(s); return n; })}>{s}</button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {tab !== "alerts" && <>
                <span className="w-8 shrink-0 text-xs text-muted-foreground" id="rv-lab-date">日期</span>
                <DateRangePicker start={from} end={to} max={yesterday()} extra={extraPresets} onChange={(s, e) => { setFrom(s); setTo(e); }} />
              </>}
              <label htmlFor="rv-q" className={`shrink-0 text-xs text-muted-foreground ${tab === "alerts" ? "w-8" : "ml-2"}`}>筛选</label>
              {tab === "edits"
                ? <Input id="rv-q" key="edits" type="search" placeholder="SPU ID / SKU ID / seller SKU / 订单号 / 内容 / 买家" value={eq} onChange={(e) => setEq(e.target.value)} className="h-8 w-96" autoComplete="off" />
                : <Input id="rv-q" key="main" type="search" placeholder="SPU ID / SKU ID / seller SKU / 名称" value={q} onChange={(e) => setQ(e.target.value)} className="h-8 w-72" autoComplete="off" />}
              <button type="button" aria-label="刷新数据" title="刷新数据" onClick={() => { setVer((v) => v + 1); loadMeta(); }}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md border text-muted-foreground hover:bg-muted hover:text-foreground">
                <RotateCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
              {tab !== "edits" && tab !== "alerts" && <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground" aria-live="polite">
                {noSite && <span>未选站点</span>}
                {qDeb && !noSite && rows?.length === 0 && <span>无匹配</span>}
                {skus.map((r) => (
                  <span key={r.pid} className="max-w-[260px] rounded bg-muted px-1.5 py-0.5 text-foreground">
                    <ListingLabel sku={r.sku} title={r.title} pid={r.pid} showPid={false} />
                  </span>
                ))}
                {qDeb && (rows?.length ?? 0) > skus.length && <span>等 {rows!.length} 个</span>}
              </div>}
            </div>
          </div>
        )}

        {(tab === "trend" || tab === "links") && <PageLoading show={loading} error={err} onRetry={() => setVer((v) => v + 1)} />}

        <TabsContent value="trend" forceMount className="mt-0 data-[state=inactive]:hidden">
          <TrendView series={series} from={from} to={to} texts={single ? texts : null} stars={stars} onStars={setStars} />
        </TabsContent>
        <TabsContent value="links" forceMount className="mt-0 data-[state=inactive]:hidden">
          <LinksTable rows={rows} q={qDeb} from={from} to={to} />
        </TabsContent>
        <TabsContent value="comments" forceMount className="mt-0 data-[state=inactive]:hidden">
          <CommentsView ver={ver} active={tab === "comments"} sites={siteList} from={from} to={to} q={qDeb} onPick={pickListing} />
        </TabsContent>
        <TabsContent value="edits" forceMount className="mt-0 data-[state=inactive]:hidden">
          <EditsView ver={ver} active={tab === "edits"} sites={siteList} from={from} to={to} q={eqDeb} onPick={pickListing} />
        </TabsContent>
        <TabsContent value="alerts" forceMount className="mt-0 data-[state=inactive]:hidden">
          <AlertsPanel ver={ver} active={tab === "alerts"} sites={siteList} q={qDeb} meta={meta} onSaved={loadMeta} onPick={pickListing} />
        </TabsContent>
        <TabsContent value="judgeme" forceMount className="mt-0 data-[state=inactive]:hidden">
          <JudgemeView active={tab === "judgeme"} />
        </TabsContent>
        <TabsContent value="data" forceMount className="mt-0 data-[state=inactive]:hidden">
          <DataPanel meta={meta} onChanged={() => { loadMeta(); setVer((v) => v + 1); }} />
        </TabsContent>
      </Tabs>
    </TooltipProvider>
  );
}
