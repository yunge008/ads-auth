import * as React from "react";
import { RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { BlockLoading, PageLoading } from "@/components/Loading";
import { PagerBar, usePagedRows } from "@/components/PagedTable";
import { Help, HubTable, Select, Two, type Col } from "@/components/outreach/HubParts";
import { useCurrentAccount } from "@/lib/account";
import { pk, sgTime, type Pkg, type PkgItem, type PkgState } from "@/lib/packages";

const STATE: Record<PkgState, [string, string]> = {
  open: ["未使用", "text-amber-700"], claimed: ["进行中", "text-sky-700"], done: ["已完成", "text-emerald-700"], expired: ["已过期", "text-muted-foreground"], cancelled: ["已取消", "text-muted-foreground"],
};
const RESULT = { sent: "已发", blocked: "跳过", failed: "失败" } as const;

/** 任务包列表与进度（负责人 12-30） */
export function PackagesPanel({ at }: { at: number }) {
  const acc = useCurrentAccount();
  const [rows, setRows] = React.useState<Pkg[] | null>(null);
  const [warn, setWarn] = React.useState("");
  const [state, setState] = React.useState("");
  const [bd, setBd] = React.useState("");
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const load = React.useCallback(async () => {
    setBusy(true); setErr("");
    try { const r = await pk<{ rows: Pkg[]; warn: string | null }>("pkg_list"); setRows(r.rows); setWarn(r.warn ?? ""); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, []);
  React.useEffect(() => { void load(); }, [load, at]);
  async function cancel(p: Pkg) {
    if (!confirm(`取消「${p.name}」？没发的 ${p.total - p.sent - p.blocked - p.failed} 人会放开。`)) return;
    setBusy(true);
    try { await pk("pkg_cancel", { id: p.id }); toast.success("已取消"); } catch (e) { toast.error((e as Error).message); }
    await load();
  }
  const list = React.useMemo(() => (rows ?? []).filter((r) => (!state || STATE[r.state][0] === state) && (!bd || r.bd === bd)), [rows, state, bd]);
  const until = (p: Pkg) => p.state === "open" ? p.expires_at : p.state === "claimed" ? new Date(Math.max(Date.parse(p.claimed_at!), p.last_at ? Date.parse(p.last_at) : 0) + 864e5).toISOString() : null;
  const cols: Col<Pkg>[] = [
    { k: "name", title: "任务包", cell: (r) => <Two a={r.name} b={r.created_by !== r.bd ? `${r.created_by} 建` : undefined} title={r.name} /> },
    { k: "site", title: "站点", w: "5rem", sort: (r) => r.site, cell: (r) => r.site },
    { k: "bd", title: "BD", w: "5.5rem", sort: (r) => r.bd, cell: (r) => r.bd },
    { k: "state", title: "状态", w: "5rem", sort: (r) => r.state, cell: (r) => <span className={STATE[r.state][1]}>{STATE[r.state][0]}</span> },
    { k: "sent", title: "已发", w: "4rem", right: true, sort: (r) => r.sent, cell: (r) => r.sent },
    { k: "blocked", title: "跳过", w: "4rem", right: true, sort: (r) => r.blocked, cell: (r) => r.blocked },
    { k: "failed", title: "失败", w: "4rem", right: true, sort: (r) => r.failed, cell: (r) => r.failed },
    { k: "left", title: "剩余", w: "4rem", right: true, sort: (r) => r.total - r.sent - r.blocked - r.failed, cell: (r) => r.total - r.sent - r.blocked - r.failed },
    { k: "total", title: "总数", w: "4rem", right: true, sort: (r) => r.total, cell: (r) => r.total },
    { k: "at", title: "创建", w: "7rem", sort: (r) => r.created_at, cell: (r) => sgTime(r.created_at) },
    { k: "until", title: "放开时间", w: "7.5rem", help: ["没领取：创建后 24 小时", "已领取：最近一次发送后 24 小时", "到时间后没发的达人放开，别的 BD 可以再选"], cell: (r) => { const u = until(r); return u ? sgTime(u) : "—"; } },
    { k: "op", title: "", w: "5rem", cell: (r) => (r.state === "open" || r.state === "claimed") && <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => void cancel(r)}>取消</Button> },
  ];
  return (
    <div className="space-y-3">
      <PageLoading show={busy} error={err} onRetry={() => void load()} />
      <div className="flex flex-wrap items-center gap-2">
        <Select label="状态" value={state} onChange={setState} options={Object.values(STATE).map((x) => x[0])} all="全部状态" />
        {(acc?.isAdmin || new Set(rows?.map((r) => r.bd)).size > 1) && <Select label="BD" value={bd} onChange={setBd} options={[...new Set((rows ?? []).map((r) => r.bd))].sort()} all="全部 BD" />}
        <Button size="sm" variant="outline" className="h-9" aria-label="刷新" onClick={() => void load()}><RotateCw className="h-4 w-4" /></Button>
        <Help text={[
          "插件登录同一账号 → 达人广场页面板选任务包 → 可改话术 → 开始",
          "进度随插件上传更新，点刷新看最新",
          "话术全文次日新加坡 07:40 进「群发记录」",
          "一般用户只看自己的 · 站长 / 管理员看全部 · 显示最近 300 个",
        ]} />
        {warn && <span role="alert" className="text-sm text-destructive">进度可能不是最新：{warn}</span>}
      </div>
      {rows && <HubTable cols={cols} rows={list} rowKey={(r) => r.id} initSort="at" empty="还没有任务包" expand={(r) => <PkgDetail p={r} />} />}
    </div>
  );
}

function PkgDetail({ p }: { p: Pkg }) {
  const [rows, setRows] = React.useState<PkgItem[]>([]);
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const load = React.useCallback(async () => {
    setBusy(true); setErr("");
    try { setRows((await pk<{ rows: PkgItem[] }>("pkg_items", { id: p.id })).rows); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, [p.id]);
  React.useEffect(() => { void load(); }, [load, p]);
  const pg = usePagedRows(rows, { size: 10, padSingle: false });
  return (
    <div className="relative grid min-h-24 gap-4 md:grid-cols-[1fr_20rem]">
      <BlockLoading show={busy} error={err} onRetry={() => void load()} />
      <div>
        <table className="w-full text-sm"><tbody>{pg.rows.map((r) => (
          <tr key={r.handle} className="border-b"><td className="p-1.5">{r.handle}</td><td className="p-1.5 text-muted-foreground">{r.nickname}</td>
            <td className="p-1.5 whitespace-nowrap">{r.result ? RESULT[r.result] : "未发"}</td><td className="p-1.5 text-muted-foreground">{r.reason}</td>
            <td className="p-1.5 whitespace-nowrap text-right tabular-nums">{r.at ? sgTime(r.at) : ""}</td></tr>
        ))}</tbody></table>
        <PagerBar {...pg.nav} compact info={`共 ${rows.length} 人`} />
      </div>
      <div aria-label="默认话术" className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-background p-3 text-sm">{p.message}</div>
    </div>
  );
}
