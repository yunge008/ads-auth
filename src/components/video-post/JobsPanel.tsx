import * as React from "react";
import { PadRows } from "@/components/PagedTable";
import { Ban, Check, Copy, ExternalLink, Pencil, RotateCw, Send, X } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DateRangePicker } from "@/components/DateRangePicker";
import { PageLoading } from "@/components/Loading";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { sgToday, shiftDay } from "@/lib/date-range";
import { captionError, EDITABLE, isLive, LIVE, nextSlot, PUBLISHABLE, scheduleError, sgStamp, slotIso, STATUS_GROUPS, STATUS_LABEL, type Account, type Job, type JobStatus, type Stat } from "@/lib/video-post";
import { vpApi } from "@/lib/videoPostApi";
import { accName, BottomPager, Help, PAGER_PX, PANEL, Pic, SEL } from "./shared";
import { SlotPicker } from "./SlotPicker";

const CLS: Record<JobStatus, string> = {
  prechecking: "text-sky-700", blocked: "text-red-700", ready: "text-amber-700", scheduled: "text-foreground", publishing: "text-sky-700", processing: "text-sky-700",
  published: "text-emerald-700", failed: "text-red-700", unknown: "text-amber-700", missed: "text-red-700", cancelled: "text-muted-foreground",
};
export const videoUrl = (j: Pick<Job, "username" | "video_id">) => `https://www.tiktok.com/@${encodeURIComponent(j.username)}/video/${j.video_id}`;
const canPublish = (j: Job) => PUBLISHABLE.includes(j.status) && j.precheck?.violation.status === "SUCCESS";

/** 预审没过的原因 + 画质建议 */
function reasons(j: Job): string[] {
  const out = j.error && !(j.status === "blocked" && j.precheck?.violation.issues.length) ? [j.error] : [];
  if (j.status === "blocked") for (const i of j.precheck?.violation.issues ?? []) out.push([i.risk, ...i.suggestions].filter(Boolean).join("："));
  if (j.precheck?.quality?.status === "FAIL") for (const i of j.precheck.quality.issues) out.push(`画质建议：${[i.code, ...i.suggestions].filter(Boolean).join("：")}`);
  return out;
}

/** 成效：按任务记在页面内存里，10 分钟内不重复查 */
const statCache = new Map<string, { at: number; s: Stat | null }>();
const FRESH = 10 * 60_000;
const num = (n: number) => n.toLocaleString("en-US");
const money = (s: Stat) => { try { return new Intl.NumberFormat("en-US", { style: "currency", currency: s.currency, currencyDisplay: "narrowSymbol", maximumFractionDigits: 0 }).format(s.gmv); } catch { return `${num(Math.round(s.gmv))} ${s.currency}`; } };
const statTip = (s: Stat) => [`累计到 ${s.asOf}`, `GMV ${num(s.gmv)} ${s.currency}`, `商品曝光 ${num(s.impressions)} · 点击率 ${s.impressions ? ((s.clicks / s.impressions) * 100).toFixed(2) + "%" : "—"}`, `赞 ${num(s.likes)} · 评论 ${num(s.comments)} · 分享 ${num(s.shares)} · 涨粉 ${num(s.followers)}`].join("\n");

type Ask = { job: Job; kind: "publish" | "cancel" | "yes" | "no" };
export function JobsPanel({ active, accounts, version, onReuse }: { active: boolean; accounts: Account[]; version: number; onReuse: (j: Job) => void }) {
  const [res, setRes] = React.useState<{ jobs: Job[]; total: number; counts: Record<string, number> } | null>(null);
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [group, setGroup] = React.useState<string>("all");
  const [acc, setAcc] = React.useState("");
  const [q, setQ] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [from, setFrom] = React.useState(() => shiftDay(sgToday(), -29));
  const [to, setTo] = React.useState(() => sgToday());
  const [page, setPage] = React.useState(0);
  const [ask, setAsk] = React.useState<Ask | null>(null);
  const [edit, setEdit] = React.useState<Job | null>(null);
  const [acting, setActing] = React.useState("");
  const { wrapRef, pageSize, rowHeight } = useFitPageSize({ fallbackRow: 81, pager: PAGER_PX });

  React.useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 350); return () => clearTimeout(t); }, [q]);
  React.useEffect(() => { setPage(0); }, [group, acc, query, from, to]);

  // 只认最后一次请求的结果（快速切换筛选时旧结果不能盖掉新的）
  const seq = React.useRef(0);
  const [statRound, setStatRound] = React.useState(0);
  const load = React.useCallback(async (quiet = false) => {
    const n = ++seq.current;
    if (!quiet) { setBusy(true); setErr(""); }
    try {
      const r = await vpApi.jobs({ group, account_id: acc, from, to, q: query, page, size: pageSize });
      if (n !== seq.current) return;
      setRes(r);
      setErr("");
      setPage((p) => Math.min(p, Math.max(0, Math.ceil(r.total / pageSize) - 1)));
    } catch (e) {
      if (n === seq.current && !quiet) setErr((e as Error).message);
    } finally {
      if (n === seq.current) setBusy(false);
    }
  }, [group, acc, from, to, query, page, pageSize]);
  React.useEffect(() => { if (active) void load(); }, [load, active, version]);

  const [, redraw] = React.useReducer((n: number) => n + 1, 0);
  const [statBusy, setStatBusy] = React.useState(false);
  const shown = (res?.jobs ?? []).filter((j) => j.status === "published" && j.video_id).map((j) => j.id).join(",");
  React.useEffect(() => {
    if (!active || !shown) return;
    const ids = shown.split(",").filter((id) => Date.now() - (statCache.get(id)?.at ?? 0) > FRESH);
    if (!ids.length) return;
    let off = false;
    setStatBusy(true);
    vpApi.stats(ids).then((r) => {
      const vid = new Map((res?.jobs ?? []).map((j) => [j.id, j.video_id!]));
      for (const id of ids) statCache.set(id, { at: r.notes.length ? 0 : Date.now(), s: r.stats[vid.get(id)!] ?? null });
      if (!off && r.notes.length) toast.error(r.notes.join("；"));
    }).catch((e) => { if (!off) toast.error(`成效读取失败：${(e as Error).message}`); }).finally(() => { setStatBusy(false); redraw(); });
    return () => { off = true; };
  }, [active, shown, statRound]); // eslint-disable-line react-hooks/exhaustive-deps

  // 预审 / 发布中的每 6 秒查一次，最多 10 分钟；页面不可见时不查
  const live = (res?.jobs ?? []).filter((j) => isLive(j)).map((j) => j.id).join(",");
  React.useEffect(() => {
    if (!active || !live) return;
    let stop = false, running = false;
    const end = Date.now() + 10 * 60_000;
    const t = setInterval(async () => {
      if (running || stop || document.hidden || !wrapRef.current?.offsetParent) return;
      if (Date.now() > end) { clearInterval(t); return; }
      running = true;
      try {
        const r = await vpApi.syncJobs(live.split(","));
        if (stop) return;
        const m = new Map(r.jobs.map((j) => [j.id, j]));
        if (r.jobs.some((j) => !isLive(j))) await load(true);
        else setRes((x) => x && { ...x, jobs: x.jobs.map((j) => m.get(j.id) ?? j) });
      } catch { /* 下一轮再查 */ } finally { running = false; }
    }, 6000);
    return () => { stop = true; clearInterval(t); };
  }, [active, live, load, wrapRef]);

  const act = async (j: Job, f: () => Promise<unknown>, ok: string) => {
    setActing(j.id);
    try {
      const r = (await f()) as { status?: JobStatus } | undefined;
      if (r?.status === "failed" || r?.status === "unknown") toast.error(`${STATUS_LABEL[r.status]}，见「需处理」`); else toast.success(ok);
    } catch (e) { toast.error((e as Error).message); } finally { setActing(""); await load(true); }
  };
  const confirm = () => {
    const a = ask!;
    if (a.kind === "publish") void act(a.job, () => vpApi.publishJob(a.job.id), "已提交发布");
    else if (a.kind === "cancel") void act(a.job, () => vpApi.cancelJob(a.job.id), "已取消");
    else void act(a.job, () => vpApi.resolveJob(a.job.id, a.kind === "yes"), "已记录");
  };

  const jobs = res?.jobs ?? [], pages = Math.max(1, Math.ceil((res?.total ?? 0) / pageSize));
  const dated = group === "all" || group === "done" || group === "cancelled";
  const btn = (label: string, icon: React.ReactNode, on: () => void, j: Job) => (
    <Button size="icon" variant="outline" className="h-7 w-7" title={label} aria-label={`${label} @${j.username} ${j.product_title.slice(0, 20)}`} disabled={!!acting} onClick={on}>{icon}</Button>
  );

  return (
    <div className={PANEL}>
      <PageLoading show={busy && active} error={err} onRetry={() => void load()} />
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="状态" className="flex gap-1">
          {[{ k: "all", label: "全部" }, ...STATUS_GROUPS].map((g) => (
            <Button key={g.k} size="sm" variant={group === g.k ? "default" : "outline"} aria-pressed={group === g.k} onClick={() => setGroup(g.k)}
              className={group !== g.k && g.k === "alert" && res?.counts.alert ? "border-red-300 text-red-700" : ""}>{g.label} {res ? res.counts[g.k] : "—"}</Button>
          ))}
        </div>
        <select aria-label="账号" className={`${SEL} max-w-52`} value={acc} onChange={(e) => setAcc(e.target.value)}>
          <option value="">全部账号</option>{accounts.map((a) => <option key={a.id} value={a.id}>{accName(a)}</option>)}
        </select>
        {dated && <DateRangePicker className="h-9" start={from} end={to} onChange={(s, e) => { setFrom(s); setTo(e); }} />}
        <Input aria-label="搜索文案 / 商品 / 商品 ID" placeholder="文案 / 商品" value={q} onChange={(e) => setQ(e.target.value)} className="w-44" />
        <Button size="sm" variant="outline" aria-label="刷新" disabled={busy} onClick={() => { statCache.clear(); setStatRound((n) => n + 1); void load(); }}><RotateCw className="h-4 w-4" /></Button>
        <Help label="排程说明" text={[
          "定时：06:00–08:45、23:00（新加坡）",
          "预审 = TikTok 违规检查，没过的不会发",
          "错过时间 = 超 30 分钟没发出，不自动补发",
          "待核对 = 可能已发出，去 TikTok 看过再标",
          "失败的视频文件作废，要复制后重新上传",
          "日期只筛已发布、已取消",
          "全部 = 除已取消外",
          "成效 = 发布后累计（最多近 180 天），到昨天为止",
          "成效「—」= TikTok 还没出数，一般次日有",
          "GMV = 当地币种；悬停看点击率、赞评转",
          "定时时段内出问题会发飞书群",
        ]} />
      </div>
      <div ref={wrapRef} className="overflow-auto rounded-md border">
        <table className="w-full min-w-[1120px] table-fixed text-sm">
          <colgroup>{["64px", "12%", "auto", "104px", "14%", "72px", "72px", "64px", "92px", "72px", "150px"].map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
          <thead className="bg-muted/50 text-left"><tr>
            <th className="p-2"><span className="sr-only">封面</span></th><th className="p-2">账号</th><th className="p-2">文案 · 商品</th><th className="p-2">时间</th><th className="p-2">状态</th>{["播放", "点击", "成交件", "GMV"].map((h) => <th key={h} className="whitespace-nowrap p-2 text-right">{h}</th>)}<th className="p-2">创建人</th><th className="p-2">操作</th>
          </tr></thead>
          <tbody>
            {jobs.map((j) => {
              const why = reasons(j), pub = j.status === "published", when = pub ? j.published_at : j.scheduled_at, hit = pub ? statCache.get(j.id) : undefined, s = hit?.s;
              return (
                <tr key={j.id} data-row className="h-20 border-t">
                  <td className="p-2"><Pic url={j.thumb} className="h-16 w-9" /></td>
                  <td className="p-2"><div className="truncate font-medium" title={`@${j.username}`}>@{j.username}</div></td>
                  <td className="p-2">
                    <div className="line-clamp-2 break-words" title={j.caption}>{j.caption || <span className="text-muted-foreground">无文案</span>}</div>
                    <div className="truncate text-xs text-muted-foreground" title={`${j.anchor_title}\n${j.product_title}\n${j.product_id}${j.music_title ? `\n音乐 ${j.music_title}` : ""}`}>{j.product_title || j.product_id}</div>
                  </td>
                  <td className="whitespace-nowrap p-2 tabular-nums" title={pub ? "发布时间" : when ? "排期" : undefined}>{when ? sgStamp(when).slice(5) : j.mode === "now" ? "立即" : "—"}</td>
                  <td className="p-2">
                    <div className={`font-medium ${CLS[j.status]}`}>{STATUS_LABEL[j.status]}{acting === j.id ? "…" : ""}</div>
                    {!!why.length && <div className="line-clamp-2 break-words text-xs text-muted-foreground" title={why.join("\n")}>{why.join("；")}</div>}
                  </td>
                  {(s ? [num(s.views), num(s.clicks), num(s.items), money(s)] : ["", "", "", ""]).map((x, i) => (
                    <td key={i} className="truncate p-2 text-right tabular-nums" title={s ? statTip(s) : undefined}>{x || (pub ? <span className="text-muted-foreground">{!hit && statBusy ? "…" : "—"}</span> : "")}</td>
                  ))}
                  <td className="truncate p-2" title={`创建 ${sgStamp(j.created_at)}${j.published_by ? `\n发布 ${j.published_by}` : ""}`}>{j.created_by}</td>
                  <td className="p-2"><div className="flex gap-1">
                    {canPublish(j) && btn("马上发布", <Send className="h-3.5 w-3.5" />, () => setAsk({ job: j, kind: "publish" }), j)}
                    {EDITABLE.includes(j.status) && btn("改文案 / 时间", <Pencil className="h-3.5 w-3.5" />, () => setEdit(j), j)}
                    {j.status === "unknown" && btn("已发出", <Check className="h-3.5 w-3.5" />, () => setAsk({ job: j, kind: "yes" }), j)}
                    {j.status === "unknown" && btn("没发出", <Ban className="h-3.5 w-3.5" />, () => setAsk({ job: j, kind: "no" }), j)}
                    {(j.status === "published" || j.status === "unknown") && (
                      <Button asChild size="icon" variant="outline" className="h-7 w-7"><a title="打开 TikTok" aria-label={`打开 TikTok @${j.username}`} target="_blank" rel="noreferrer"
                        href={j.video_id ? videoUrl(j) : `https://www.tiktok.com/@${encodeURIComponent(j.username)}`}><ExternalLink className="h-3.5 w-3.5" /></a></Button>
                    )}
                    {!LIVE.includes(j.status) && btn("复制到新建", <Copy className="h-3.5 w-3.5" />, () => onReuse(j), j)}
                    {(EDITABLE.includes(j.status) || j.status === "blocked") && btn("取消", <X className="h-3.5 w-3.5" />, () => setAsk({ job: j, kind: "cancel" }), j)}
                  </div></td>
                </tr>
              );
            })}
            {!jobs.length && <tr><td colSpan={11} className="p-10 text-center text-muted-foreground">{res ? "没有记录" : ""}</td></tr>}
            <PadRows n={pageSize - Math.max(1, jobs.length)} cols={11} h={rowHeight} />
          </tbody>
        </table>
      </div>
      <BottomPager page={page} pages={pages} onPage={setPage} total={res?.total ?? 0} disabled={busy || !res} />

      <AlertDialog open={!!ask} onOpenChange={(o) => !o && setAsk(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{ask && { publish: "马上公开发布？", cancel: "取消这条？", yes: "确认已经发出？", no: "确认没有发出？" }[ask.kind]}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">@{ask?.job.username} · {ask?.job.product_title || ask?.job.product_id}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>返回</AlertDialogCancel><AlertDialogAction onClick={confirm}>{ask && { publish: "发布", cancel: "取消发布", yes: "已发出", no: "没发出" }[ask.kind]}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {edit && <EditDialog job={edit} onClose={(saved) => { setEdit(null); if (saved) void load(true); }} />}
    </div>
  );
}

function EditDialog({ job, onClose }: { job: Job; onClose: (saved: boolean) => void }) {
  const [caption, setCaption] = React.useState(job.caption);
  const [at, setAt] = React.useState(() => {
    if (job.scheduled_at && !scheduleError(job.scheduled_at)) { const s = sgStamp(job.scheduled_at); return { date: s.slice(0, 10), slot: s.slice(11) }; }
    return nextSlot();
  });
  const [timed, setTimed] = React.useState(job.mode === "schedule" && job.status !== "missed"); // 错过的只改文案时不自动排回去
  const [busy, setBusy] = React.useState(false);
  const iso = slotIso(at.date, at.slot);
  const bad = captionError(caption) ?? (timed && iso !== (job.scheduled_at && new Date(job.scheduled_at).toISOString()) ? scheduleError(iso) : null);
  const save = async () => {
    setBusy(true);
    try { await vpApi.updateJob(job.id, caption, timed ? iso : undefined); toast.success("已保存"); onClose(true); } catch (e) { toast.error((e as Error).message); setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose(false)}>
      <DialogContent aria-describedby={undefined} className="max-w-lg">
        <DialogHeader><DialogTitle className="text-base">@{job.username}</DialogTitle></DialogHeader>
        <Textarea aria-label="文案" rows={6} value={caption} onChange={(e) => setCaption(e.target.value)} />
        {timed ? <SlotPicker date={at.date} slot={at.slot} onChange={(date, slot) => setAt({ date, slot })} />
          : <Button variant="outline" className="justify-self-start" onClick={() => setTimed(true)}>{job.mode === "now" ? "改成定时" : "改时间"}</Button>}
        <div className="flex items-center justify-end gap-3"><span role="alert" className="text-sm text-red-700">{bad}</span><Button disabled={busy || !!bad} onClick={() => void save()}>{busy ? "保存中…" : "保存"}</Button></div>
      </DialogContent>
    </Dialog>
  );
}
