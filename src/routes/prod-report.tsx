// 店铺「商品表现」（docs/PRODUCT_REPORT.md）：上图 listing、下图 SKU；取消退货率 / 毛利率两个 TAB
import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { RotateCw } from "lucide-react";
import { DateRangePicker } from "@/components/DateRangePicker";
import { ABOVE_MASK, PageLoading } from "@/components/Loading";
import { OptionPicker } from "@/components/prod-report/OptionPicker";
import { int, RateChart, type LineDef } from "@/components/prod-report/RateChart";
import { Help } from "@/components/reviews/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useIsAdmin } from "@/lib/account";
import { lastDays, sgToday, shiftDay } from "@/lib/date-range";
import type { FeishuTables } from "@/lib/fin-panel/types";
import {
  costSkus, buckets, cancelSeries, listingOptions, marginModel, marginSeries, marginWindow, MARGIN_FROM, PROD_FROM, skuOptions,
  type CancelPoint, type MarginPoint, type Option, type Pick, type ProdPayload,
} from "@/lib/prod-report";
import { loadProd, loadProdTables } from "@/lib/prodReportApi";
import { bySiteOrder } from "@/lib/sites";

export const Route = createFileRoute("/prod-report")({
  head: () => ({ meta: [{ title: "AR看板 - 店铺" }] }),
  component: ProdReportPage,
});

type Tab = "cancel" | "margin";
/** 折线每点往前多含几天 */
const TRAIL = 6;
const TRAIL_HELP = "按天的折线 = 近 7 天合计比率（例：7 天取消 3 单 ÷ 7 天 70 单 = 4.3%）；柱 = 当天";
const HELP: Record<Tab, string[]> = {
  cancel: [
    "按下单日（站点当地）；不含样品单、没付款的单",
    "发货前取消 = 已取消且没揽收",
    "发货后取消和退款 = 已取消且已揽收 + 有退货退款申请",
    "退款 = 有退货退款申请的单，已含在上一条里",
    "listing、全站：一单只计一次；SKU：单内每个 SKU 各计一次",
    TRAIL_HELP,
    "未定型 = 近 14 天，退款还没发生完，比率偏低",
  ],
  margin: [
    "毛利 = 结算额 − 商品成本 − 广告费（扣 4.5% 返点）− 样品 − 仓储费、税筹",
    "毛利率 = 毛利 ÷ 销售 GMV",
    TRAIL_HELP,
    "预估 = 当天结算不到 99%：按往前 45～15 天的留存、退款、费率推算",
    "广告费只到 listing：按近 30 天各 SKU 的 GMV 占比分；30 天没成交 → 现有 SKU 均分",
    "下拉里订单量 0 = 这段只有广告费或样品",
    "仓储费、税筹：当月金额 ÷ 当月订单；没登记用最近登记的月份",
    "商品成本用飞书当前成本；数据从 2026-09-02 起",
  ],
};
const CANCEL: LineDef<CancelPoint>[] = [
  { key: "b", name: "发货前取消", color: "#257de0", of: (p) => (p.n ? p.b / p.n : null) },
  { key: "ar", name: "发货后取消和退款", color: "#f47230", of: (p) => (p.n ? (p.a + p.r) / p.n : null) },
  { key: "r", name: "退款", color: "#00a888", of: (p) => (p.n ? p.r / p.n : null) },
];
const MARGIN: LineDef<MarginPoint>[] = [{ key: "m", name: "毛利率", color: "#257de0", of: (p) => (p.gmv > 0 ? p.profit / p.gmv : null) }];
const money = (p: MarginPoint): [string, string][] => [
  ["销售 GMV", int(p.gmv)], ["结算额 − 商品成本", int(p.goods)], ["广告费", int(-p.ad)], ["样品", int(-p.sample)], ["仓储费、税筹", int(-p.fees)],
];
const SITE_KEY = "prod-report-site";
const sgTime = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(5, 16).replace("T", " ");

type Got = { key: string; tab: Tab; site: string; from: string; to: string; last: string; d: ProdPayload; tables: FeishuTables | null };

function ProdReportPage() {
  const admin = useIsAdmin(), yday = shiftDay(sgToday(), -1);
  const [tab, setTab] = React.useState<Tab>("cancel");
  const [site, setSite] = React.useState(() => localStorage.getItem(SITE_KEY) || "PH");
  const [range, setRange] = React.useState<[string, string]>(() => lastDays(30).range(yday, sgToday()));
  const [weekly, setWeekly] = React.useState(false);
  /** 上图选的 listing；下图选的 SKU（null = 跟着上图取单量最高的） */
  const [pid, setPid] = React.useState<string | null>(null);
  const [sku, setSku] = React.useState<string | null>(null);
  const [hidden, setHidden] = React.useState<Record<string, string[]>>({ cancel0: ["r"], cancel1: ["r"], margin0: [], margin1: [] });
  const [ver, setVer] = React.useState(0);
  const [got, setGot] = React.useState<Got | null>(null);
  const [err, setErr] = React.useState("");
  const [sites, setSites] = React.useState<string[]>([]);
  const seen = React.useRef(0);

  const min = tab === "margin" ? MARGIN_FROM : PROD_FROM;
  const from = range[0] < min ? min : range[0], to = range[1] < from ? from : range[1];
  const key = [tab, site, from, to, ver].join("|");
  React.useEffect(() => {
    let stale = false;
    const fresh = seen.current !== ver;
    seen.current = ver;
    setErr("");
    const [lo, hi] = tab === "margin" ? marginWindow(from, to, yday) : [[shiftDay(from, -TRAIL), PROD_FROM].sort()[1], to];
    Promise.all([loadProd(site, lo, hi, tab === "margin", fresh), tab === "margin" ? loadProdTables() : null]).then(([d, tables]) => {
      if (stale) return;
      setSites([...d.sites].sort(bySiteOrder));
      setGot({ key, tab, site, from, to, last: d.max && d.max < yday ? d.max : yday, d, tables });
    }).catch((e: Error) => { if (!stale) setErr(e.message); });
    return () => { stale = true; };
  }, [key]);
  const masked = !err && got?.key !== key;

  const listings = React.useMemo(() => (got ? listingOptions(got.d.rows, got.d.titles, got.from, got.to, got.d.skus) : []), [got]);
  const model = React.useMemo(() => {
    if (!got?.tables || !got.d.rows.length) return null;
    try { return marginModel(got.site, got.d, got.tables, got.last); } catch (e) { return (e as Error).message; }
  }, [got]);
  const skus = React.useMemo(() => (got ? skuOptions(got.d.rows, got.d.titles, got.from, got.to, model && typeof model !== "string" ? costSkus(model, got.from, got.to) : undefined) : []), [got, model]);
  const listing = listings.find((o) => o.pid === pid) ?? null;
  const picked = skus.find((o) => o.key === sku) ?? skus.find((o) => sku != null && o.sku === sku) ?? skus.find((o) => !listing || o.pid === listing.pid) ?? null;
  const calc = React.useMemo(() => {
    if (!got || !got.d.rows.length) return null;
    if (typeof model === "string") return model;
    const end = got.to > got.last ? got.last : got.to;
    if (end < got.from) return null;
    const bs = buckets(got.from, end, weekly), all = [{ from: got.from, to: end, label: "" }];
    const floor = got.tab === "margin" ? MARGIN_FROM : PROD_FROM;
    const week = weekly ? null : bs.map((b) => { const f = shiftDay(b.from, -TRAIL); return { ...b, from: f < floor ? floor : f }; });
    const cancel = (p: Pick) => ({ points: cancelSeries(got.d.rows, p, bs, got.last), trail: week ? cancelSeries(got.d.rows, p, week, got.last) : undefined, total: cancelSeries(got.d.rows, p, all, got.last)[0] });
    const margin = (p: Pick) => ({ points: marginSeries(model!, p, bs), trail: week ? marginSeries(model!, p, week) : undefined, total: marginSeries(model!, p, all)[0] });
    return { cancel, margin };
  }, [got, model, weekly]);
  const ready = calc && typeof calc !== "string" ? calc : null;

  const pickListing = (o: Option | null) => { setPid(o?.pid ?? null); setSku(null); };
  // 选 SKU → 上图切到它所在的 listing；多条链接合计时切到单量最高的那条
  const pickSku = (o: Option | null) => {
    if (!o) return;
    setSku(o.key);
    setPid(o.pid ?? skus.find((x) => x.sku === o.sku && x.pid)?.pid ?? null);
  };

  const chart = (i: 0 | 1, p: Pick) => {
    if (!ready || !got) return null;
    const k = `${got.tab}${i}`, props = { label: i ? "SKU" : "Listing", hidden: hidden[k], onHidden: (h: string[]) => setHidden((x) => ({ ...x, [k]: h })) };
    if (got.tab === "margin") return <RateChart {...props} {...ready.margin(p)} lines={MARGIN} bar={{ name: "毛利额 USD", of: (x) => x.profit }} soft={{ label: "预估", is: (x) => x.est }} extra={money} />;
    return <RateChart {...props} {...ready.cancel(p)} lines={CANCEL} bar={{ name: "订单量", of: (x) => x.n }} soft={{ label: "未定型", is: (x) => x.soft }} />;
  };

  return (
    <TooltipProvider delayDuration={150}>
      <div className="grid gap-3">
        <PageLoading show={masked} error={err || (typeof calc === "string" ? calc : "")} onRetry={() => setVer((v) => v + 1)} />
        <div className={`grid gap-2 ${ABOVE_MASK}`}>
          <div className="flex items-center gap-2">
            <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
              <TabsList>
                <TabsTrigger value="cancel">取消退货率</TabsTrigger>
                {admin && <TabsTrigger value="margin">毛利率</TabsTrigger>}
              </TabsList>
            </Tabs>
            <Help label="口径" text={HELP[tab]} />
          </div>
          <div role="group" aria-label="筛选" className="flex flex-wrap items-center gap-2">
            <Select value={site} onValueChange={(v) => { localStorage.setItem(SITE_KEY, v); setSite(v); setPid(null); setSku(null); }}>
              <SelectTrigger aria-label="站点" className="h-8 w-28"><SelectValue /></SelectTrigger>
              <SelectContent>{(sites.length ? sites : [site]).map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
            </Select>
            <DateRangePicker start={from} end={to} max={yday} onChange={(a, b) => setRange([a, b])} />
            <ToggleGroup type="single" size="sm" variant="outline" value={weekly ? "w" : "d"} onValueChange={(v) => v && setWeekly(v === "w")} aria-label="粒度">
              <ToggleGroupItem value="d">按天</ToggleGroupItem>
              <ToggleGroupItem value="w">按周</ToggleGroupItem>
            </ToggleGroup>
            <Button size="sm" variant="outline" className="h-8" disabled={masked} onClick={() => setVer((v) => v + 1)} aria-label="重新读取"><RotateCw className="h-4 w-4" /></Button>
            {got && got.d.at && <span role="status" className="text-xs text-muted-foreground tabular-nums" title="订单、结算汇总时间（新加坡）">{sgTime(got.d.at)}</span>}
          </div>
        </div>
        {ready ? (
          <>
            <Card><CardContent className="grid gap-1 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="w-14 text-sm font-semibold">Listing</h2>
                <OptionPicker label="Listing" value={listing} options={listings} onChange={pickListing} all={`全部 ${listings.filter((o) => o.n > 0).length} 个 listing`} />
              </div>
              {chart(0, { pid: listing?.pid ?? null, sku: null })}
            </CardContent></Card>
            <Card><CardContent className="grid gap-1 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="w-14 text-sm font-semibold">SKU</h2>
                <OptionPicker label="SKU" value={picked} options={skus} onChange={pickSku}
                  first={listing ? { label: "当前 listing", rest: "其他", has: (o) => o.pid === listing.pid } : undefined} />
              </div>
              {picked && chart(1, { pid: picked.pid, sku: picked.sku })}
            </CardContent></Card>
          </>
        ) : got && !masked && !err && calc == null && <p className="py-16 text-center text-sm text-muted-foreground">这段日期没有订单数据</p>}
      </div>
    </TooltipProvider>
  );
}
