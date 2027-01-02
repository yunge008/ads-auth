// 营收利润表：全部（TK + SP 一张表，fin-merge.ts）/ TK / SP。SP 见 components/sp-fin、docs/SP_FIN.md；以下是 TK（docs/FIN_PANEL.md）：接口入库数据按店铺×订单创建月汇总，成本 / 汇率 / 广告费等读飞书（缓存规则见 finPanelStore.ts），口径同 finance-order 主汇总
import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Download, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MultiSelect } from "@/components/MultiSelect";
import { ABOVE_MASK, PageLoading } from "@/components/Loading";
import { AllReport } from "@/components/fin-report/AllReport";
import { ChecksTable } from "@/components/fin-report/ChecksTable";
import { DayTable } from "@/components/fin-report/DayTable";
import { exportPanel } from "@/components/fin-report/export";
import { LogicTable } from "@/components/fin-report/LogicTable";
import { SummaryTable } from "@/components/fin-report/SummaryTable";
import { TkTable } from "@/components/fin-report/TkTable";
import { WritebackButton } from "@/components/fin-report/WritebackButton";
import { WritebackTable } from "@/components/fin-report/WritebackTable";
import { SpReport } from "@/components/sp-fin/SpReport";
import { useFinPanel } from "@/lib/finPanelStore";
import { computePanel, sortCountry } from "@/lib/fin-panel/compute";
import { panelLines, TOTAL } from "@/lib/fin-panel/total";
import { DEFAULT_LAYOUT, parseLayout } from "@/lib/fin-panel/writeback";

export const Route = createFileRoute("/fin-report")({
  head: () => ({ meta: [{ title: "AR看板 - 店铺" }] }),
  component: FinReportPage,
});

const sgTime = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(5, 16).replace("T", " ");

const PLATFORMS = ["全部", "TK", "SP"] as const;

function FinReportPage() {
  const [platform, setPlatform] = React.useState<(typeof PLATFORMS)[number]>("全部");
  const pick = (
    <div role="radiogroup" aria-label="平台" className="inline-flex h-9 items-center rounded-md border p-0.5">
      {PLATFORMS.map((p) => (
        <button key={p} type="button" role="radio" aria-checked={platform === p} onClick={() => setPlatform(p)} className={`h-full rounded px-3 text-sm font-medium ${platform === p ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>{p}</button>
      ))}
    </div>
  );
  return (
    <TooltipProvider delayDuration={150}>
      <div className="p-6">{platform === "全部" ? <AllReport platform={pick} /> : platform === "TK" ? <TkReport platform={pick} /> : <SpReport platform={pick} />}</div>
    </TooltipProvider>
  );
}

function TkReport({ platform }: { platform: React.ReactNode }) {
  const [tab, setTab] = React.useState("summary");
  const [months, setMonths] = React.useState<string[]>([]);
  const [sites, setSites] = React.useState<string[]>([]);
  const [ver, setVer] = React.useState(0);
  const { data, masked, updating, err } = useFinPanel(months, ver);
  const busy = masked || updating;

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
  /** 每天 06:40 同步；超过 30 小时 = 今天没同步成 */
  const feishuOld = !!data && Date.now() - Date.parse(data.syncedAt) > 30 * 3600_000;

  return (
    <>
        <PageLoading show={masked} error={err || calcError} onRetry={() => setVer((v) => v + 1)} />
        <Tabs value={tab} onValueChange={setTab}>
          <div className={`mb-3 flex flex-wrap items-center gap-2 ${ABOVE_MASK}`}>
            {platform}
            <TabsList className="w-fit">
              <TabsTrigger value="summary">主汇总</TabsTrigger>
              <TabsTrigger value="days">近 30 天</TabsTrigger>
              <TabsTrigger value="writeback">分月回写表</TabsTrigger>
              <TabsTrigger value="tk">全站点汇总</TabsTrigger>
              <TabsTrigger value="checks">待核对</TabsTrigger>
              <TabsTrigger value="logic">说明</TabsTrigger>
            </TabsList>
            <div role="group" aria-label="筛选" className="ml-auto flex flex-wrap items-center gap-2">
              <span role="status" className="flex gap-3 text-xs text-muted-foreground tabular-nums">
                {updating ? "更新中…" : at && data && <>
                  <span title="订单、结算汇总时间（新加坡）">订单 {sgTime(at)}</span>
                  <span className={feishuOld ? "text-destructive" : undefined} title="飞书成本、汇率、费用的读取时间（新加坡）">飞书 {sgTime(data.syncedAt)}</span>
                </>}
              </span>
              {tab !== "days" && <MultiSelect label="月份" hideLabel options={data?.months ?? []} value={months.length ? months : shown} onChange={(v) => setMonths([...v].sort())} />}
              <MultiSelect label="站点" hideLabel options={[TOTAL, ...allSites]} value={sites} onChange={setSites} />
              <Button size="sm" variant="outline" className="h-8" disabled={masked} onClick={() => setVer((v) => v + 1)} aria-label="重新读取">
                <RotateCw className={`h-4 w-4 ${updating ? "animate-spin motion-reduce:animate-none" : ""}`} />
              </Button>
              {tab !== "days" && <><Button
                size="sm" className="h-8" disabled={busy || !!err || !lines.length}
                onClick={() => { if (calc) exportPanel(lines, calc.layout, calc.config.params).catch((e: Error) => toast.error(`导出失败：${e.message}`)); }}
              >
                <Download className="mr-1 h-4 w-4" />导出
              </Button>
              <WritebackButton months={[...new Set(rows.map((r) => r.ym))]} sites={[...new Set(rows.map((r) => r.country))]} disabled={busy} onOpen={() => setVer((v) => v + 1)} /></>}
            </div>
          </div>
          {calc && data && (
            <>
              <TabsContent value="summary" className="mt-0"><SummaryTable lines={lines} refRows={calc.refRows} /></TabsContent>
              <TabsContent value="days" className="mt-0"><DayTable ver={ver} sites={sites} tables={data.tables} /></TabsContent>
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
    </>
  );
}
