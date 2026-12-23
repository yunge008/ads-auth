import * as React from "react";
import { Copy, ExternalLink, Link2, RotateCw, Unplug } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PageLoading } from "@/components/Loading";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { effectiveLimit, needsAuth, parseQuota, sgStamp, USER_TYPE, type Account } from "@/lib/video-post";
import { vpApi } from "@/lib/videoPostApi";
import { Avatar, BottomPager, Help, PAGER_PX, PANEL, SEL } from "./shared";

function authState(a: Account): { text: string; cls: string; tip: string } {
  const end = a.refresh_expires_at ? Date.parse(a.refresh_expires_at) : null;
  if (needsAuth(a)) return { text: "需重新授权", cls: "text-red-700", tip: a.last_error ?? `${sgStamp(a.refresh_expires_at)} 到期` };
  if (a.last_error) return { text: "续期失败", cls: "text-amber-700", tip: `${a.last_error}\n${sgStamp(a.access_expires_at)} 前还能用` };
  return { text: "正常", cls: "text-emerald-700", tip: end ? `授权到 ${sgStamp(a.refresh_expires_at)}` : "" };
}

function LimitCell({ a, onSaved }: { a: Account; onSaved: () => void }) {
  const [v, setV] = React.useState(a.daily_limit === null ? "" : String(a.daily_limit));
  React.useEffect(() => setV(a.daily_limit === null ? "" : String(a.daily_limit)), [a.daily_limit]);
  const save = async () => {
    const n = v.trim() ? Number(v) : null;
    if (n === a.daily_limit) return;
    try { await vpApi.saveAccount(a.id, n); toast.success("已保存"); onSaved(); } catch (e) { toast.error((e as Error).message); setV(a.daily_limit === null ? "" : String(a.daily_limit)); }
  };
  return (
    <Input aria-label={`@${a.username} 每日上限`} inputMode="numeric" className="h-7 w-16 px-2 text-sm" value={v} placeholder={String(parseQuota(a.last_quota) ?? "不限")}
      onChange={(e) => setV(e.target.value.replace(/\D/g, "").slice(0, 3))} onBlur={() => void save()} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
  );
}

export function AccountsPanel({ accounts, busy, error, reload }: { accounts: Account[] | null; busy: boolean; error: string; reload: () => void }) {
  const [page, setPage] = React.useState(0);
  const [adding, setAdding] = React.useState(false);
  const [gone, setGone] = React.useState<Account | null>(null);
  const [acting, setActing] = React.useState("");
  const { wrapRef, pageSize } = useFitPageSize({ pager: PAGER_PX });
  const all = accounts ?? [];
  const pages = Math.max(1, Math.ceil(all.length / pageSize)), p = Math.min(page, pages - 1);

  const run = async (id: string, f: () => Promise<unknown>, ok: string) => {
    setActing(id);
    try { await f(); toast.success(ok); } catch (e) { toast.error((e as Error).message); } finally { setActing(""); reload(); }
  };

  return (
    <div className={PANEL}>
      <PageLoading show={busy} error={error} onRetry={reload} />
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={() => setAdding(true)}><Link2 className="h-4 w-4" />授权账号</Button>
        <Button size="sm" variant="outline" aria-label="刷新" onClick={reload} disabled={busy}><RotateCw className="h-4 w-4" /></Button>
        <Help label="账号说明" text={[
          "官号 / 渠道号：能挂绑定店铺的商品",
          "达人：只能挂自己橱窗里的商品",
          "今日已发：含发布中、待核对，新加坡自然日",
          "每日上限留空 = TikTok 上次返回的名额",
          "「需重新授权」的账号，排程不会发出",
          "断开后，TikTok App 里的授权要另外移除",
        ]} />
      </div>
      <div ref={wrapRef} className="overflow-auto rounded-md border">
        <table className="w-full min-w-[860px] table-fixed text-sm">
          <colgroup>{["26%", "8%", "10%", "12%", "9%", "10%", "15%", "10%"].map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
          <thead className="bg-muted/50 text-left"><tr>
            <th className="p-2">账号</th><th className="p-2">类型</th><th className="p-2">站点 · 应用</th><th className="p-2">授权</th><th className="p-2">今日已发</th><th className="p-2">每日上限</th><th className="p-2">授权人</th><th className="p-2">操作</th>
          </tr></thead>
          <tbody>
            {all.slice(p * pageSize, p * pageSize + pageSize).map((a) => {
              const s = authState(a), lim = effectiveLimit(a);
              return (
                <tr key={a.id} data-row className="border-t">
                  <td className="p-2"><div className="flex items-center gap-2"><Avatar url={a.avatar_url} name={a.username} /><span className="truncate font-medium" title={`@${a.username}`}>@{a.username || "未读到用户名"}</span></div></td>
                  <td className="p-2">{USER_TYPE[a.user_type ?? ""] ?? "—"}</td>
                  <td className="truncate p-2">{a.region ?? "—"} · {a.app_code.toUpperCase()}</td>
                  <td className="truncate p-2"><span className={s.cls} title={s.tip}>{s.text}</span></td>
                  <td className={`p-2 tabular-nums ${lim && a.posted_today >= lim ? "text-amber-700" : ""}`}>{a.posted_today}{lim ? ` / ${lim}` : ""}</td>
                  <td className="p-2"><LimitCell a={a} onSaved={reload} /></td>
                  <td className="p-2"><div className="truncate">{a.authorized_by || "—"}</div><div className="text-xs text-muted-foreground tabular-nums">{sgStamp(a.created_at).slice(0, 10)}</div></td>
                  <td className="p-2"><div className="flex gap-1">
                    <Button size="icon" variant="outline" className="h-7 w-7" disabled={!!acting} aria-label={`更新 @${a.username} 资料`} title="更新账号资料" onClick={() => void run(a.id, () => vpApi.refreshAccount(a.id), "已更新")}><RotateCw className={`h-3.5 w-3.5 ${acting === a.id ? "animate-spin" : ""}`} /></Button>
                    <Button size="icon" variant="outline" className="h-7 w-7" disabled={!!acting} aria-label={`断开 @${a.username}`} title="断开" onClick={() => setGone(a)}><Unplug className="h-3.5 w-3.5" /></Button>
                  </div></td>
                </tr>
              );
            })}
            {!all.length && <tr><td colSpan={8} className="p-10 text-center text-muted-foreground">{accounts ? "还没有授权账号" : ""}</td></tr>}
          </tbody>
        </table>
      </div>
      {accounts && <BottomPager page={p} pages={pages} onPage={setPage} total={all.length} />}
      {adding && <AuthDialog onClose={() => { setAdding(false); reload(); }} />}
      <AlertDialog open={!!gone} onOpenChange={(o) => !o && setGone(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>断开 @{gone?.username}？</AlertDialogTitle>
            <AlertDialogDescription>{gone?.open_jobs ? `${gone.open_jobs} 条未发的会取消。` : ""}以后要发需重新授权，发布记录保留。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>返回</AlertDialogCancel>
            <AlertDialogAction onClick={() => { const a = gone!; void run(a.id, () => vpApi.disconnect(a.id), "已断开"); }}>断开</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function AuthDialog({ onClose }: { onClose: () => void }) {
  const [apps, setApps] = React.useState<{ code: string; name: string; ready: boolean }[] | null>(null);
  const [app, setApp] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    vpApi.apps().then((r) => { setApps(r.apps); setApp(r.apps.find((a) => a.ready)?.code ?? ""); }).catch((e) => { toast.error((e as Error).message); setApps([]); });
  }, []);
  const make = async () => {
    setBusy(true);
    try { setUrl((await vpApi.authStart(app)).url); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-md">
        <DialogHeader><DialogTitle className="flex items-center gap-2 text-base">授权账号
          <Help label="授权说明" text={[
            "应用 = 该账号绑定店铺所属的那个",
            "浏览器先登录要授权的 TikTok 账号",
            "同一浏览器也要登录本系统，才能保存",
            "链接 30 分钟有效，一个账号用一次",
            "应用要先开通 creator.video.write 权限",
          ]} /></DialogTitle></DialogHeader>
        <label className="flex items-center gap-3 text-sm">应用
          <select className={`${SEL} flex-1`} value={app} disabled={!apps} onChange={(e) => { setApp(e.target.value); setUrl(""); }}>
            {!app && <option value="">{apps ? "没有可用应用" : "读取中…"}</option>}
            {apps?.map((a) => <option key={a.code} value={a.code} disabled={!a.ready}>{a.name}{a.ready ? "" : "（没填密钥）"}</option>)}
          </select>
        </label>
        {url ? (
          <div className="flex gap-2">
            <Button asChild className="flex-1"><a href={url} target="_blank" rel="noreferrer"><ExternalLink className="h-4 w-4" />打开授权页</a></Button>
            <Button variant="outline" onClick={() => void navigator.clipboard.writeText(url).then(() => toast.success("已复制"), () => toast.error("复制失败"))}><Copy className="h-4 w-4" />复制链接</Button>
          </div>
        ) : <Button disabled={!app || busy} onClick={() => void make()}>{busy ? "生成中…" : "生成授权链接"}</Button>}
        {url && <Button variant="ghost" onClick={onClose}>授权好了，刷新列表</Button>}
      </DialogContent>
    </Dialog>
  );
}
