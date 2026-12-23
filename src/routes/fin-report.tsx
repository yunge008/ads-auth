// TK 财务订单（docs/FIN_PANEL.md）：接口入库数据按店铺×订单创建月汇总，成本 / 汇率 / 广告费等实时读飞书，口径同 finance-order 主汇总
import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Download, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MultiSelect } from "@/components/MultiSelect";
import { ABOVE_MASK, PageLoading } from "@/components/Loading";
import { ChecksTable } from "@/components/fin-report/ChecksTable";
import { exportPanel } from "@/components/fin-report/export";
import { LogicTable } from "@/components/fin-report/LogicTable";
import { SummaryTable } from "@/components/fin-report/SummaryTable";
import { TkTable } from "@/components/fin-report/TkTable";
import { WritebackButton } from "@/components/fin-report/WritebackButton";
import { WritebackTable } from "@/components/fin-report/WritebackTable";
import { loadFinDays, loadFinPanel } from "@/lib/finPanelApi";
import { computePanel, sortCountry } from "@/lib/fin-panel/compute";
import { panelLines, TOTAL } from "@/lib/fin-panel/total";
import { DEFAULT_LAYOUT, parseLayout } from "@/lib/fin-panel/writeback";
import type { PanelPayload } from "@/lib/fin-panel.server";

export const Route = createFileRoute("/fin-report")({
  head: () => ({ meta: [{ title: "AR看板 - 店铺" }] }),
  component: FinReportPage,
});

const sgTime = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(5, 16).replace("T", " ");

function FinReportPage() {
  const [tab, setTab] = React.useState("summary");
  const [months, setMonths] = React.useState<string[]>([]);
  const [sites, setSites] = React.useState<string[]>([]);
  const [data, setData] = React.useState<PanelPayload | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [ver, setVer] = React.useState(0);

  // 月份全不选 = 最近 3 个月（服务端默认）
  const want = months.join(",");
  React.useEffect(() => {
    let stale = false;
    setLoading(true);
    setErr("");
    loadFinPanel(want ? want.split(",") : [])
      .then((d) => { if (!stale) setData(d); })
      .catch((e) => { if (!stale) setErr((e as Error).message); })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [want, ver]);

  const computed = React.useMemo(() => {
    if (!data) return null;
    try {
      const r = computePanel(data.facts, data.tables, data.adBc);
      let layout = DEFAULT_LAYOUT, layoutError = "";
      try { layout = parseLayout(data.tables.layoutRows); } catch (e) { layoutError = (e as Error).message; }
      const refRows = !data.refYm ? [] : (data.refFacts.length ? computePanel(data.refFacts, data.tables, data.adBc).rows : r.rows).filter((x) => x.ym === data.refYm);
      return { ...r, refRows, layout, layoutError };
    } catch (e) {
      return (e as Error).message;
    }
  }, [data]);

  /** 展开月份行时才读；广告费用 BC 每日花费，标不标「预估」跟当月一致 */
  const loadDays = React.useCallback(async (ym: string) => {
    if (!data || !computed || typeof computed === "string") return [];
    const d = await loadFinDays(ym);
    const est = new Map(computed.rows.filter((r) => r.ym === ym).map((r) => [r.country, r.adEst]));
    return computePanel(d.facts, data.tables, d.adBc).rows.map((r) => ({ ...r, adEst: est.get(r.country) }));
  }, [data, computed]);

  const calc = typeof computed === "string" ? null : computed;
  const calcError = typeof computed === "string" ? computed : "";
  const allSites = React.useMemo(() => (data?.shops ?? []).filter((s) => s.enabled).map((s) => s.site).sort(sortCountry), [data]);
  const lines = React.useMemo(() => panelLines(calc?.rows ?? [], sites), [calc, sites]);
  /** 显示着的站点行；只选「总计」时为空 */
  const rows = React.useMemo(() => lines.filter((l) => !l.total).flatMap((l) => l.rows), [lines]);
  const pickedSites = React.useMemo(() => sites.filter((s) => s !== TOTAL), [sites]);
  const checkRows = React.useMemo(() => (calc?.rows ?? []).filter((r) => !pickedSites.length || pickedSites.includes(r.country)), [calc, pickedSites]);
  const shown = React.useMemo(() => [...new Set((data?.facts ?? []).map((f) => f.ym))].sort(), [data]);
  const at = data?.facts.map((f) => f.refreshed_at).sort()[0];

  return (
    <TooltipProvider delayDuration={150}>
      <div className="p-6">
        <PageLoading show={loading} error={err || calcError} onRetry={() => setVer((v) => v + 1)} />
        <Tabs value={tab} onValueChange={setTab}>
          <div className={`mb-3 flex flex-wrap items-center gap-2 ${ABOVE_MASK}`}>
            <TabsList className="w-fit">
              <TabsTrigger value="summary">主汇总</TabsTrigger>
              <TabsTrigger value="writeback">分月回写表</TabsTrigger>
              <TabsTrigger value="tk">全站点汇总</TabsTrigger>
              <TabsTrigger value="checks">待核对</TabsTrigger>
              <TabsTrigger value="logic">说明</TabsTrigger>
            </TabsList>
            <div role="group" aria-label="筛选" className="ml-auto flex flex-wrap items-center gap-2">
              {at && <span className="text-xs text-muted-foreground tabular-nums" title="接口数据汇总时间（新加坡）">{sgTime(at)}</span>}
              <MultiSelect label="月份" hideLabel options={data?.months ?? []} value={months.length ? months : shown} onChange={(v) => setMonths([...v].sort())} />
              <MultiSelect label="站点" hideLabel options={[TOTAL, ...allSites]} value={sites} onChange={setSites} />
              <Button size="sm" variant="outline" className="h-8" disabled={loading} onClick={() => setVer((v) => v + 1)} aria-label="重新读取">
                <RotateCw className="h-4 w-4" />
              </Button>
              <Button
                size="sm" className="h-8" disabled={loading || !lines.length}
                onClick={() => { try { if (calc) exportPanel(lines, calc.layout, calc.config.params); } catch (e) { toast.error(`导出失败：${(e as Error).message}`); } }}
              >
                <Download className="mr-1 h-4 w-4" />导出
              </Button>
              <WritebackButton months={[...new Set(rows.map((r) => r.ym))]} sites={[...new Set(rows.map((r) => r.country))]} disabled={loading} />
            </div>
          </div>
          {calc && data && (
            <>
              <TabsContent value="summary" className="mt-0"><SummaryTable lines={lines} refRows={calc.refRows} loadDays={loadDays} /></TabsContent>
              <TabsContent value="writeback" className="mt-0"><WritebackTable lines={lines} layout={calc.layout} params={calc.config.params} /></TabsContent>
              <TabsContent value="tk" className="mt-0"><TkTable lines={lines} /></TabsContent>
              <TabsContent value="checks" className="mt-0">
                <ChecksTable
                  rows={checkRows} sites={pickedSites} issues={calc.issues} pending={data.pending} layout={calc.layout} layoutError={calc.layoutError} params={calc.config.params}
                />
              </TabsContent>
            </>
          )}
          <TabsContent value="logic" className="mt-0"><LogicTable /></TabsContent>
        </Tabs>
      </div>
    </TooltipProvider>
  );
}
