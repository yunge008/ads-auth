// Shopee 概览原型（1230.850，负责人 12-30）：Shopee Open Platform Go Live 申请要交界面截图，
// 先用示例数据展示 订单 / 结算 / 广告 三类接口汇总成的财务订单表；不读库、不调接口。英文界面方便审核。
import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AdsTab, NotesTab, OrdersTab, OverviewTab, SettlementTab } from "@/components/sp-overview/Views";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DATA_AS_OF, monthRow, MONTHS, orders, SITES, sumRows, type MonthRow, type Site } from "@/lib/sp-api-demo";

export const Route = createFileRoute("/sp-overview")({
  head: () => ({ meta: [{ title: "AR看板 - Shopee" }] }),
  component: SpOverviewPage,
});

const ALL = "All";
const LAST6 = "last6";

function SpOverviewPage() {
  const [tab, setTab] = React.useState("overview");
  const [site, setSite] = React.useState<string>(ALL);
  const [period, setPeriod] = React.useState<string>(LAST6);
  const sites = React.useMemo<Site[]>(() => (site === ALL ? [...SITES] : [site as Site]), [site]);
  const months = React.useMemo<string[]>(() => (period === LAST6 ? [...MONTHS] : [period]), [period]);
  /** 明细 TAB 只看一个月：选「近 6 个月」时看最新月 */
  const detailYm = months[months.length - 1];

  const data = React.useMemo(() => {
    const perSite = months.flatMap((ym) => sites.map((s) => monthRow(s, ym)));
    const byMonth = months.map((ym) => sumRows(perSite.filter((r) => r.ym === ym), ALL as Site, ym));
    // 汇总表：新月份在上；两个站点时每月加一行合计
    const table: MonthRow[] = [...months].reverse().flatMap((ym) => {
      const own = perSite.filter((r) => r.ym === ym);
      return sites.length > 1 ? [...own, byMonth.find((m) => m.ym === ym)!] : own;
    });
    const total = sumRows(perSite, ALL as Site, months.length > 1 ? `${months[0]} – ${detailYm}` : detailYm);
    const monthTotal = sumRows(perSite.filter((r) => r.ym === detailYm), ALL as Site, detailYm);
    const list = sites.flatMap((s) => orders(s, detailYm)).sort((a, b) => b.created.localeCompare(a.created));
    return { perSite, byMonth, table, total, monthTotal, list };
  }, [sites, months, detailYm]);

  return (
    <TooltipProvider delayDuration={150}>
      <div lang="en" className="p-6">
        <Tabs value={tab} onValueChange={setTab}>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <TabsList className="w-fit">
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="orders">Orders</TabsTrigger>
              <TabsTrigger value="settlement">Settlement</TabsTrigger>
              <TabsTrigger value="ads">Advertising</TabsTrigger>
              <TabsTrigger value="notes">Data sources</TabsTrigger>
            </TabsList>
            <div role="group" aria-label="Filters" className="ml-auto flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground tabular-nums" title="Data up to (shop local date)">As of {DATA_AS_OF}</span>
              <div role="radiogroup" aria-label="Shop" className="inline-flex h-8 items-center rounded-md border p-0.5">
                {[ALL, ...SITES].map((s) => (
                  <button key={s} type="button" role="radio" aria-checked={site === s} onClick={() => setSite(s)}
                    className={`h-full rounded px-3 text-xs font-medium ${site === s ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                    {s === ALL ? "All shops" : `Shopee ${s}`}
                  </button>
                ))}
              </div>
              <Select value={period} onValueChange={setPeriod}>
                <SelectTrigger className="h-8 w-[160px] text-xs" aria-label="Period"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={LAST6}>Last 6 months</SelectItem>
                  {[...MONTHS].reverse().map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                </SelectContent>
              </Select>
              <span className="rounded border border-dashed px-1.5 py-0.5 text-[10px] text-muted-foreground">Sample data</span>
            </div>
          </div>
          <TabsContent value="overview" className="mt-0"><OverviewTab total={data.total} rows={data.table} months={months} byMonth={data.byMonth} /></TabsContent>
          <TabsContent value="orders" className="mt-0"><OrdersTab rows={data.table} list={data.list} ym={detailYm} /></TabsContent>
          <TabsContent value="settlement" className="mt-0"><SettlementTab list={data.list} ym={detailYm} /></TabsContent>
          <TabsContent value="ads" className="mt-0"><AdsTab sites={sites} ym={detailYm} total={data.monthTotal} /></TabsContent>
          <TabsContent value="notes" className="mt-0"><NotesTab /></TabsContent>
        </Tabs>
      </div>
    </TooltipProvider>
  );
}
