// 设置 → Shopee授权：一个自用应用授权全部店铺
import * as React from "react";
import { ExternalLink, Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";
import { PageLoading } from "@/components/Loading";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { Help } from "@/components/reviews/shared";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { parseLink, setupShops, shopeeApi, type ShopeeList } from "@/lib/shopeeApi";
import { progress, pull, run, setStep, wasPulling, stopPull, useShopeeRun } from "@/lib/shopeeRun";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AuthHost } from "@/lib/shopee.server";
import { cn } from "@/lib/utils";

const day = (iso: string | null) => (iso ? new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 10) : "-");
const stamp = (iso: string | null | undefined) => (iso ? new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(5, 16).replace("T", " ") : "-");
const later = (a?: string | null, b?: string | null) => (!a || (b && Date.parse(b) > Date.parse(a)) ? b : a);
const soon = (iso: string | null) => !!iso && Date.parse(iso) - Date.now() < 30 * 86400_000;
/** SIP 副店没有广告、到账接口是 Shopee 规则，不算故障 */
const noApi = (e: string | null) => !!e && /error_ashop_api_permission/.test(e);
const HOSTS: [AuthHost, string][] = [["cn", "中国大陆卖家"], ["global", "其他地区卖家"], ["br", "巴西卖家"]];

export function ShopeePanel() {
  const [data, setData] = React.useState<ShopeeList | null>(null);
  const [st, setSt] = React.useState({ busy: true, err: "" });
  const [host, setHost] = React.useState<AuthHost>("cn");
  const [link, setLink] = React.useState("");
  const { step, pulling, log, rev } = useShopeeRun();
  const [edit, setEdit] = React.useState<{ partner_id: string; partner_key: string; key_until: string } | null>(null);
  const load = React.useCallback(async (quiet?: boolean) => {
    if (!quiet) setSt({ busy: true, err: "" });
    try { setData(await shopeeApi.list()); setSt({ busy: false, err: "" }); } catch (e) { if (!quiet) setSt({ busy: false, err: (e as Error).message }); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  const first = React.useRef(rev);
  React.useEffect(() => { if (rev !== first.current) { first.current = rev; void load(true); } }, [rev, load]);
  const shops = data?.shops ?? [];
  const pg = usePagedRows(shops, { fallbackRow: 41, pager: 60 });

  const sync = data?.sync, p = progress(sync ?? {}, (id) => !!shops.find((s) => s.shop_id === id)?.sync), todo = p.left;
  const resumed = React.useRef(false);
  React.useEffect(() => { if (!sync || resumed.current) return; resumed.current = true; if (todo && wasPulling()) void pull(todo); }, [sync, todo]);
  // 别处（定时任务、别的标签）在读时每分钟看一次；没在读就不碰数据库
  const watch = !pulling && (p.live || (todo > 0 && p.auto));
  React.useEffect(() => { if (!watch) return; const id = setInterval(() => { if (!document.hidden) void load(true); }, 60_000); return () => clearInterval(id); }, [watch, load]);
  // 离开页面会停：浏览器先问一句
  React.useEffect(() => { if (!pulling) return; const f = (e: BeforeUnloadEvent) => e.preventDefault(); window.addEventListener("beforeunload", f); return () => window.removeEventListener("beforeunload", f); }, [pulling]);
  const setup = async (ids: number[]) => {
    const bad = await setupShops(ids, (n) => setStep(`更新店铺信息、广告费 ${n} / ${ids.length}`));
    const name = ids.length === 1 ? (shops.find((s) => s.shop_id === ids[0])?.shop_name ?? String(ids[0])) : `${ids.length} 家店`;
    return { text: `${name} 店铺信息、广告费${bad.length ? "没更新全" : "已更新"}`, bad };
  };
  // 普通链接而不是脚本开新窗口：预览框、弹窗拦截下也能打开
  const hasApp = !!data?.app;
  const [authLink, setAuthLink] = React.useState("");
  React.useEffect(() => {
    setAuthLink("");
    if (!hasApp) return;
    let live = true;
    shopeeApi.authUrl(host).then((u) => live && setAuthLink(u), (e: Error) => live && toast.error(e.message));
    return () => { live = false; };
  }, [host, hasApp, data?.app?.partner_id]);
  const copyAuth = () => navigator.clipboard.writeText(authLink).then(() => toast.success("授权链接已复制"), (e: Error) => toast.error(e.message));
  const finish = () => { const p = parseLink(link); if (!p) { toast.error("粘贴授权后跳转的完整链接"); return; } void run("换取令牌", async () => { const ids = await shopeeApi.exchange(p); setLink(""); return setup(ids); }); };

  return (
    <div>
      <PageLoading show={st.busy} error={st.err} onRetry={() => load()} />
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="tabular-nums">{data?.app ? <>Partner {data.app.partner_id}<span className={cn("ml-3 text-muted-foreground", soon(data.app.key_until) && "text-destructive")}>Key 到期 {data.app.key_until ?? "-"}</span></> : "还没填应用"}</span>
        <Button size="sm" variant="ghost" aria-label="修改应用" onClick={() => setEdit({ partner_id: String(data?.app?.partner_id ?? ""), partner_key: "", key_until: data?.app?.key_until ?? "" })}><Pencil className="h-4 w-4" /></Button>
        {todo > 0 && !step && <Button size="sm" variant="outline" className="h-8" onClick={() => void pull(todo)}>读取订单、结算</Button>}
        {pulling && <Button size="sm" variant="outline" className="h-8" onClick={stopPull}>停止</Button>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Select value={host} onValueChange={(v) => setHost(v as AuthHost)}><SelectTrigger className="h-8 w-36" aria-label="卖家所在地"><SelectValue /></SelectTrigger><SelectContent>{HOSTS.map(([k, n]) => <SelectItem key={k} value={k}>{n}</SelectItem>)}</SelectContent></Select>
          {authLink && !step
            ? <Button asChild size="sm" className="h-8"><a href={authLink} target="_blank" rel="noopener noreferrer"><ExternalLink className="mr-1 h-4 w-4" />授权</a></Button>
            : <Button size="sm" className="h-8" disabled><ExternalLink className="mr-1 h-4 w-4" />授权</Button>}
          <Button size="sm" variant="outline" className="h-8" disabled={!authLink || !!step} onClick={copyAuth}>复制授权链接</Button>
          <TooltipProvider><Help label="授权说明" text={["登录页默认是单店账号 → 点「Switch to Main account」，用主账号（XXX:main）登录", "勾全部店铺，有效期 365 天；子账号不能授权", "授权后跳回本系统，自动读店铺信息和 6 个月日广告费", "在别的浏览器授权 → 把跳转后的完整链接粘贴到右侧，10 分钟内有效", "启用 → 读日广告费、订单、结算、到账，2026-01 起；历史每天 10:00–18:00 自动读，「读取订单、结算」= 现在就读，可切到别的页面；刷新后自动接着读，关掉标签就停", "没启用 → 只续授权，不读数据、不进汇总；每周一看近 30 天，有订单或广告费才发飞书", "每天新加坡 04:42 刷新令牌；到期前 30、14、7、3 天发飞书"]} /></TooltipProvider>
          <Input className="h-8 w-64" aria-label="授权后跳转的完整链接" placeholder="授权后跳转的完整链接" value={link} onChange={(e) => setLink(e.target.value)} />
          <Button size="sm" variant="outline" className="h-8" disabled={!link || !!step} onClick={finish}>完成授权</Button>
        </div>
      </div>
      {p.all > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-3 text-sm tabular-nums">
          <span className={cn("flex w-24 items-center gap-1.5", !pulling && !p.live && todo > 0 && "text-amber-600")}>{pulling || p.live ? <><Loader2 className="h-4 w-4 animate-spin" />{pulling ? step : "自动读取中"}</> : todo ? "已停" : "✓ 已读完"}</span>
          <div role="progressbar" aria-label="订单、结算读取进度" aria-valuemin={0} aria-valuemax={p.all} aria-valuenow={p.done} className="h-2 w-64 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary" style={{ width: `${(p.done / p.all) * 100}%` }} /></div>
          <span>{p.done} / {p.all} 段 · {Math.floor((p.done / p.all) * 100)}%</span>
          <span className="text-muted-foreground">最近读到 {stamp(p.at)}{!pulling && !p.live && todo > 0 && !p.auto && ` · ${p.next} 自动继续`}</span>
        </div>
      )}
      <div role="status" className="mb-2 flex h-5 items-center gap-1.5 text-sm">
        {step && !pulling ? <><Loader2 className="h-4 w-4 animate-spin" />{step}</> : log && <span className={cn("truncate", log.ok ? "text-emerald-600" : "text-destructive")} title={log.text}>{log.ok ? "✓" : "✕"} {stamp(new Date(log.at).toISOString())} {log.text}</span>}
      </div>
      <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-sm">
          <thead><tr className="border-b">{["启用", "站点", "店铺", "店铺 ID", "类型", "状态", "授权到期", "订单、结算", "最近同步", "广告费起始", ""].map((h, i) => <th key={i} scope="col" className="px-3 py-2 text-left font-medium">{h || <span className="sr-only">操作</span>}</th>)}</tr></thead>
          <tbody>
            {pg.rows.map((s) => {
              const err = [s.status === "OFFLINE" ? "" : s.last_error, s.ads_error && !noApi(s.ads_error) && `广告费：${s.ads_error}`].filter(Boolean).join("；");
              const q = data?.sync[s.shop_id];
              return (
                <tr key={s.shop_id} data-row className="border-b hover:bg-muted/40">
                  <td className="px-3 py-1.5"><span className="flex items-center gap-2">
                    <Switch checked={!!s.sync} disabled={!!step || s.status === "OFFLINE"} aria-label={`${s.shop_name ?? s.shop_id} 启用`} onCheckedChange={(on) => run(on ? "启用，读取广告费" : "停用", async () => { setData(await shopeeApi.sync(s.shop_id, on)); return { text: `${s.shop_name ?? s.shop_id} 已${on ? "启用" : "停用"}` }; })} />
                                        {!!data?.sync[s.shop_id]?.bad && <span className="text-xs tabular-nums text-destructive">{data.sync[s.shop_id].bad} 段失败</span>}
                  </span></td>
                  <td className="px-3 py-1.5">{s.region ?? "-"}</td><td className="px-3 py-1.5">{s.shop_name ?? "-"}</td><td className="px-3 py-1.5 tabular-nums">{s.shop_id}</td>
                  <td className="px-3 py-1.5">{[s.is_cb == null ? "" : s.is_cb ? "跨境" : "本土", s.is_sip ? "SIP" : ""].filter(Boolean).join(" · ") || "-"}</td>
                  <td className="max-w-64 truncate px-3 py-1.5" title={err || undefined}>{err ? <span className="text-destructive">{err}</span> : s.status === "OFFLINE" ? "市场已关停" : noApi(s.ads_error) ? "SIP 副店" : s.status ?? "-"}</td>
                  <td className={cn("px-3 py-1.5 tabular-nums", soon(s.auth_until) && "text-destructive")}>{day(s.auth_until)}</td>
                  <td className="px-3 py-1.5 tabular-nums">{s.sync && q ? (q.todo ? `${q.all - q.todo - q.bad} / ${q.all} 段` : q.bad ? "-" : "✓") : "-"}</td><td className="px-3 py-1.5 tabular-nums">{stamp(later(s.updated_at, q?.at))}</td><td className="px-3 py-1.5 tabular-nums">{s.ads_from ?? "-"}</td>
                  <td className="px-3 py-1 text-right"><Button size="sm" variant="ghost" className="h-7" disabled={!!step || s.status === "OFFLINE"} onClick={() => run("更新店铺信息、广告费", () => setup([s.shop_id]))}>{s.sync ? "更新广告费" : "更新店铺信息"}</Button></td>
                </tr>
              );
            })}
            {!shops.length && !st.busy && <tr><td colSpan={11} className="py-10 text-center text-muted-foreground">还没有授权店铺</td></tr>}
            <PadRows n={pg.pad} cols={11} h={pg.padH} />
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} />
      {edit && (
        <Dialog open onOpenChange={(o) => !o && setEdit(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Shopee 应用</DialogTitle></DialogHeader>
            <form id="shopee-app" className="grid gap-3 text-sm" onSubmit={(e) => { e.preventDefault(); void run("保存", async () => { setData(await shopeeApi.saveApp(edit)); setEdit(null); return { text: "应用已保存" }; }); }}>
              <div className="grid gap-1"><Label htmlFor="sp-pid">Live Partner_id</Label><Input id="sp-pid" inputMode="numeric" value={edit.partner_id} onChange={(e) => setEdit({ ...edit, partner_id: e.target.value })} /></div>
              <div className="grid gap-1"><Label htmlFor="sp-key">Live Partner Key</Label><Input id="sp-key" type="password" autoComplete="new-password" placeholder={data?.app ? "留空 = 不修改" : ""} value={edit.partner_key} onChange={(e) => setEdit({ ...edit, partner_key: e.target.value })} /></div>
              <div className="grid gap-1"><Label htmlFor="sp-until">Key 到期日</Label><Input id="sp-until" type="date" value={edit.key_until} onChange={(e) => setEdit({ ...edit, key_until: e.target.value })} /></div>
            </form>
            <DialogFooter><Button variant="outline" onClick={() => setEdit(null)}>取消</Button><Button type="submit" form="shopee-app" disabled={!!step}>保存</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
