import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { ABOVE_MASK } from "@/components/Loading";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AccountsPanel } from "@/components/video-post/AccountsPanel";
import { toast } from "sonner";
import { ComposePanel, type Tracked } from "@/components/video-post/ComposePanel";
import { JobsPanel } from "@/components/video-post/JobsPanel";
import { bySite } from "@/components/video-post/shared";
import { isLive, STATUS_LABEL, type Account, type Job } from "@/lib/video-post";
import { vpApi } from "@/lib/videoPostApi";

export const Route = createFileRoute("/video-post")({
  head: () => ({ meta: [{ title: "AR看板 - 视频发布" }] }),
  component: VideoPostPage,
});

// 视频发布（1223.741，负责人 2026-12-23）：自有号（官号 / 渠道号）挂车视频。排程（含发布记录）/ 新建 / 账号
function VideoPostPage() {
  const [tab, setTab] = React.useState("jobs");
  // 访问过的 TAB 保持挂载：填了一半的表单、正在上传的视频切走不丢
  const [seen, setSeen] = React.useState<Set<string>>(() => new Set(["jobs"]));
  const [accounts, setAccounts] = React.useState<Account[] | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [version, setVersion] = React.useState(0);
  const [reuse, setReuse] = React.useState<{ job: Job; n: number } | null>(null);
  const load = React.useCallback(async () => {
    setBusy(true); setErr("");
    try { setAccounts((await vpApi.accounts()).accounts.sort(bySite)); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  const go = React.useCallback((v: string) => { setTab(v); setSeen((x) => new Set(x).add(v)); }, []);
  const changed = React.useCallback(() => setVersion((v) => v + 1), []);
  // 刚提交的几条在整页层面跟到有结果：表单清空、切 TAB、去别的页面都不停（「立即发布」靠它在预审过后发出）
  const [tracked, setTracked] = React.useState<Tracked[]>([]);
  const created = React.useCallback((j: Tracked) => { setTracked((x) => [...x.slice(-19), j]); changed(); }, [changed]);
  const watching = tracked.filter((j) => isLive(j)).map((j) => j.id).join(",");
  React.useEffect(() => {
    if (!watching) return;
    const end = Date.now() + 30 * 60_000;
    let running = false, stop = false;
    const t = setInterval(async () => {
      if (Date.now() > end) return clearInterval(t);
      if (running) return;
      running = true;
      try {
        const { jobs } = await vpApi.syncJobs(watching.split(","));
        if (stop) return;
        const m = new Map(jobs.map((j) => [j.id, j]));
        setTracked((x) => x.map((j) => m.get(j.id) ?? j));
        for (const j of jobs) {
          if (isLive(j)) continue;
          if (j.status === "published") toast.success(`@${j.username} 已发布`);
          else if (j.status !== "scheduled" && j.status !== "cancelled") toast.error(`@${j.username} ${STATUS_LABEL[j.status]}${j.error ? `：${j.error}` : ""}`);
        }
        if (jobs.some((j) => !isLive(j))) changed();
      } catch { /* 下一轮再查 */ } finally { running = false; }
    }, 5000);
    return () => { stop = true; clearInterval(t); };
  }, [watching, changed]);
  const keep = "mt-3 data-[state=inactive]:hidden";
  return (
    <TooltipProvider delayDuration={150}>
      <h2 className="sr-only">视频发布</h2>
      <Tabs value={tab} onValueChange={(v) => { go(v); if (v === "accounts") void load(); }}>
        <TabsList className={ABOVE_MASK}>
          <TabsTrigger value="jobs">排程</TabsTrigger>
          <TabsTrigger value="new">新建</TabsTrigger>
          <TabsTrigger value="accounts">账号</TabsTrigger>
        </TabsList>
        {seen.has("jobs") && <TabsContent value="jobs" forceMount className={keep}><JobsPanel active={tab === "jobs"} accounts={accounts ?? []} version={version} onReuse={(job) => { setReuse((r) => ({ job, n: (r?.n ?? 0) + 1 })); go("new"); }} /></TabsContent>}
        {seen.has("new") && <TabsContent value="new" forceMount className={keep}><ComposePanel accounts={accounts} error={err} onRetry={() => void load()} reuse={reuse} tracked={tracked} onCreated={created} onGoAccounts={() => go("accounts")} onGoJobs={() => go("jobs")} /></TabsContent>}
        {seen.has("accounts") && <TabsContent value="accounts" forceMount className={keep}><AccountsPanel accounts={accounts} busy={busy && tab === "accounts"} error={err} reload={() => { void load(); changed(); }} /></TabsContent>}
      </Tabs>
    </TooltipProvider>
  );
}
