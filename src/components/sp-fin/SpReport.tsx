// SP 营收利润表（docs/SP_FIN.md）：上传的财务表、订单表按 站点×订单创建月 汇总；成本、回款、广告费读飞书
import * as React from "react";
import { Download, Lock, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { ABOVE_MASK, PageLoading } from "@/components/Loading";
import { MultiSelect } from "@/components/MultiSelect";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ADMIN_ONLY_TIP, useIsAdmin } from "@/lib/account";
import { GROUPS, viewRows } from "@/lib/sp-fin/columns";
import { computeSp } from "@/lib/sp-fin/compute";
import { costMap, type CostMap } from "@/lib/sp-fin/skumap";
import { SP_SITES } from "@/lib/sp-fin/types";
import { refreshDirty, useSpPanel } from "@/lib/spFinApi";
import { AdPanel } from "./AdPanel";
import { CopyTable } from "./CopyTable";
import { exportSp } from "./export";
import { FilesTable } from "./FilesTable";
import { HistoryTable } from "./HistoryTable";
import { LockDialog, LockedDialog } from "./LockDialogs";
import { MonthTable } from "./MonthTable";
import { SpChecks, SpLogic } from "./SpTables";
import { UploadPanel } from "./UploadPanel";

const sgTime = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(5, 16).replace("T", " ");

export function SpReport({ platform }: { platform: React.ReactNode }) {
  const isAdmin = useIsAdmin();
  const [tab, setTab] = React.useState("month");
  const [ver, setVer] = React.useState(0);
  const [months, setMonths] = React.useState<string[]>([]);
  const [sites, setSites] = React.useState<string[]>([]);
  const [groups, setGroups] = React.useState<string[]>([]);
  const [lock, setLock] = React.useState<"new" | string | null>(null);
  const [step, setStep] = React.useState("");
  const { data, masked, err, reload } = useSpPanel(ver, true);

  // 上次重算中断留下的月份，管理员打开页面时接着算
  const tried = React.useRef("");
  React.useEffect(() => {
    const k = JSON.stringify(data?.dirty ?? []);
    if (!isAdmin || !data?.dirty.length || masked || tried.current === k) return;
    tried.current = k;
    refreshDirty(data.dirty, (i, n) => setStep(`重算 ${i + 1} / ${n} 个月`)).then(reload, (e: Error) => toast.error(`重算失败：${e.message}`)).finally(() => setStep(""));
  }, [data, isAdmin, masked, reload]);

  const calc = React.useMemo(() => {
    if (!data) return null;
    const cost = costMap(data.products);
    // 锁定月重算用锁定时的成本；锁定后新出现的 SKU 用最新成本
    const frozen = new Map<string, CostMap>(data.locks.filter((l) => l.costs).map((l) => [`${l.site}|${l.ym}`, new Map([...cost, ...Object.entries(l.costs!)])]));
    const panel = computeSp({ ...data, cost, frozen });
    return { cost, panel, rows: viewRows(panel, data.locks) };
  }, [data]);
  const rows = React.useMemo(() => (calc?.rows ?? []).filter((r) => (!months.length || months.includes(r.ym)) && (!sites.length || sites.includes(r.site))), [calc, months, sites]);
  const files = React.useMemo(() => (calc?.panel.files ?? []).filter((f) => !sites.length || sites.includes(f.b.site)), [calc, sites]);
  const allMonths = React.useMemo(() => [...new Set((calc?.rows ?? []).map((r) => r.ym))].sort(), [calc]);
  const feishuOld = !!data && Date.now() - Date.parse(data.syncedAt) > 30 * 3600_000;
  const locked = lock && lock !== "new" ? calc?.rows.find((r) => `${r.site}|${r.ym}` === lock) : undefined;
  const monthly = tab === "month" || tab === "copy" || tab === "checks";
  return (
    <>
      <PageLoading show={masked} error={err} onRetry={reload} />
      <Tabs value={tab} onValueChange={setTab}>
        <div className={`mb-3 flex flex-wrap items-center gap-2 ${ABOVE_MASK}`}>
          {platform}
          <TabsList className="w-fit">
            <TabsTrigger value="month">月度汇总</TabsTrigger>
            <TabsTrigger value="copy">复制用汇总</TabsTrigger>
            <TabsTrigger value="files">结算文件</TabsTrigger>
            <TabsTrigger value="ads">广告费</TabsTrigger>
            <TabsTrigger value="upload" disabled={!isAdmin} title={isAdmin ? undefined : ADMIN_ONLY_TIP}>上传</TabsTrigger>
            <TabsTrigger value="history" disabled={!isAdmin} title={isAdmin ? undefined : ADMIN_ONLY_TIP}>上传记录</TabsTrigger>
            <TabsTrigger value="checks">待核对</TabsTrigger>
            <TabsTrigger value="logic">说明</TabsTrigger>
          </TabsList>
          <div role="group" aria-label="筛选" className="ml-auto flex flex-wrap items-center gap-2">
            <span role="status" className="text-xs tabular-nums text-muted-foreground">{step || (data && <span className={feishuOld ? "text-destructive" : undefined} title="飞书成本、回款、广告费的读取时间（新加坡）">飞书 {sgTime(data.syncedAt)}</span>)}</span>
            {tab === "month" && <MultiSelect label="列组" hideLabel options={GROUPS} value={groups.length ? groups : GROUPS} onChange={(v) => setGroups(v.length === GROUPS.length ? [] : v)} />}
            {monthly && <MultiSelect label="月份" hideLabel options={allMonths} value={months.length ? months : allMonths} onChange={(v) => setMonths(v.length === allMonths.length ? [] : [...v].sort())} />}
            {(monthly || tab === "files") && <MultiSelect label="站点" hideLabel options={SP_SITES} value={sites.length ? sites : SP_SITES} onChange={(v) => setSites(v.length === SP_SITES.length ? [] : v)} />}
            <Button size="sm" variant="outline" className="h-8" disabled={masked} onClick={() => setVer((v) => v + 1)} aria-label="重新读取"><RotateCw className="h-4 w-4" /></Button>
            {monthly && <>
              <Button size="sm" variant="outline" className="h-8" disabled={!isAdmin || !calc || masked || !!data?.dirty.length} title={isAdmin ? undefined : ADMIN_ONLY_TIP} onClick={() => setLock("new")}><Lock className="mr-1 h-4 w-4" />锁定</Button>
              <Button size="sm" className="h-8" disabled={masked || !rows.length} onClick={() => exportSp(rows, files).catch((e: Error) => toast.error(`导出失败：${e.message}`))}><Download className="mr-1 h-4 w-4" />导出</Button>
            </>}
          </div>
        </div>
        {calc && data && <>
          <TabsContent value="month" className="mt-0"><MonthTable rows={rows} groups={groups} onLock={(r) => setLock(`${r.site}|${r.ym}`)} /></TabsContent>
          <TabsContent value="copy" className="mt-0"><CopyTable rows={rows} /></TabsContent>
          <TabsContent value="files" className="mt-0"><FilesTable files={files} rates={data.rates} onChanged={reload} /></TabsContent>
          <TabsContent value="ads" className="mt-0"><AdPanel data={data} onChanged={reload} /></TabsContent>
          {/* 切走时文件还在传，不能卸载 */}
          <TabsContent value="upload" forceMount hidden={tab !== "upload"} className="mt-0">{isAdmin && <UploadPanel onDone={reload} />}</TabsContent>
          <TabsContent value="history" className="mt-0"><HistoryTable onDone={reload} /></TabsContent>
          <TabsContent value="checks" className="mt-0"><SpChecks rows={rows} panel={calc.panel} data={data} sites={sites} months={months} /></TabsContent>
        </>}
        <TabsContent value="logic" className="mt-0"><SpLogic /></TabsContent>
      </Tabs>
      {lock === "new" && calc && <LockDialog rows={calc.rows} panel={calc.panel} cost={calc.cost} onClose={() => setLock(null)} onDone={reload} />}
      {locked?.lock && calc && <LockedDialog r={locked} panel={calc.panel} cost={calc.cost} onClose={() => setLock(null)} onDone={reload} />}
    </>
  );
}
