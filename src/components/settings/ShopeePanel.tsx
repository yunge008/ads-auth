// 设置 → Shopee授权：一个自用应用授权全部店铺
import * as React from "react";
import { ExternalLink, Pencil } from "lucide-react";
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
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AuthHost } from "@/lib/shopee.server";
import { cn } from "@/lib/utils";

const day = (iso: string | null) => (iso ? new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 10) : "-");
const soon = (iso: string | null) => !!iso && Date.parse(iso) - Date.now() < 30 * 86400_000;
/** SIP 副店没有广告、到账接口是 Shopee 规则，不算故障 */
const noApi = (e: string | null) => !!e && /error_ashop_api_permission/.test(e);
const HOSTS: [AuthHost, string][] = [["cn", "中国大陆卖家"], ["global", "其他地区卖家"], ["br", "巴西卖家"]];

export function ShopeePanel() {
  const [data, setData] = React.useState<ShopeeList | null>(null);
  const [st, setSt] = React.useState({ busy: true, err: "" });
  const [host, setHost] = React.useState<AuthHost>("cn");
  const [link, setLink] = React.useState("");
  const [step, setStep] = React.useState("");
  const [edit, setEdit] = React.useState<{ partner_id: string; partner_key: string; key_until: string } | null>(null);
  const load = React.useCallback(async () => {
    setSt({ busy: true, err: "" });
    try { setData(await shopeeApi.list()); setSt({ busy: false, err: "" }); } catch (e) { setSt({ busy: false, err: (e as Error).message }); }
  }, []);
  React.useEffect(() => { void load(); }, [load]);
  const shops = data?.shops ?? [];
  const pg = usePagedRows(shops, { fallbackRow: 41, pager: 60 });

  const run = async (what: string, fn: () => Promise<string[] | void>) => {
    setStep(what);
    try { const bad = await fn(); if (bad?.length) toast.error(bad.join("；")); else toast.success("完成"); await load(); } catch (e) { toast.error((e as Error).message); } finally { setStep(""); }
  };
  const todo = Object.values(data?.sync ?? {}).reduce((a, x) => a + x.todo, 0);
  // 定时任务（10:00–18:00）没跑时手动接着读；每轮约 45 秒，关页面就停，断点已存
  const alive = React.useRef(true);
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const pull = () => run("读取订单、结算", async () => {
    for (let idle = 0; alive.current && idle < 4;) {
      const x = await shopeeApi.step();
      if (x.err) return [x.err];
      if (!x.left) return;
      setStep(`读取订单、结算，还剩 ${x.left} 段`);
      if (x.pages) idle = 0; else { idle++; await new Promise((ok) => setTimeout(ok, 30_000)); }
    }
  });
  const setup = (ids: number[]) => setupShops(ids, (n) => setStep(`读取店铺数据 ${n} / ${ids.length}`));
  // 普通链接而不是脚本开新窗口：预览框、弹窗拦截下也能打开
  const hasApp = !!data?.app;
  const [authLink, setAuthLink] = React.useState("");
  React.useEffect(() => {
    setAuthLink("");
    if (!hasApp) return;
    let live = true;
    shopeeApi.authUrl(host).then((u) => live && setAuthLink(u), (e: Error) => live && toast.error(e.message));
    return () => { live = false; };
  }, [host, hasApp, data]);
  const copyAuth = () => navigator.clipboard.writeText(authLink).then(() => toast.success("授权链接已复制"), (e: Error) => toast.error(e.message));
  const finish = () => { const p = parseLink(link); if (!p) { toast.error("粘贴授权后跳转的完整链接"); return; } void run("换取令牌", async () => { const ids = await shopeeApi.exchange(p); setLink(""); return setup(ids); }); };

  return (
    <div>
      <PageLoading show={st.busy} error={st.err} onRetry={load} />
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="tabular-nums">{data?.app ? <>Partner {data.app.partner_id}<span className={cn("ml-3 text-muted-foreground", soon(data.app.key_until) && "text-destructive")}>Key 到期 {data.app.key_until ?? "-"}</span></> : "还没填应用"}</span>
        <Button size="sm" variant="ghost" aria-label="修改应用" onClick={() => setEdit({ partner_id: String(data?.app?.partner_id ?? ""), partner_key: "", key_until: data?.app?.key_until ?? "" })}><Pencil className="h-4 w-4" /></Button>
        <span role="status" className="text-xs text-muted-foreground">{step}</span>
        {todo > 0 && !step && <Button size="sm" variant="outline" className="h-8" onClick={pull}>继续读取</Button>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Select value={host} onValueChange={(v) => setHost(v as AuthHost)}><SelectTrigger className="h-8 w-36" aria-label="卖家所在地"><SelectValue /></SelectTrigger><SelectContent>{HOSTS.map(([k, n]) => <SelectItem key={k} value={k}>{n}</SelectItem>)}</SelectContent></Select>
          {authLink && !step
            ? <Button asChild size="sm" className="h-8"><a href={authLink} target="_blank" rel="noopener noreferrer"><ExternalLink className="mr-1 h-4 w-4" />授权</a></Button>
            : <Button size="sm" className="h-8" disabled><ExternalLink className="mr-1 h-4 w-4" />授权</Button>}
          <Button size="sm" variant="outline" className="h-8" disabled={!authLink || !!step} onClick={copyAuth}>复制授权链接</Button>
          <TooltipProvider><Help label="授权说明" text={["登录页默认是单店账号 → 点「Switch to Main account」，用主账号（XXX:main）登录", "勾全部店铺，有效期 365 天；子账号不能授权", "授权后跳回本系统，自动读店铺信息和 6 个月日广告费", "在别的浏览器授权 → 把跳转后的完整链接粘贴到右侧，10 分钟内有效", "「入库」= 读订单、结算、到账，2026-01 起；历史每天 10:00–18:00 自动读，「继续读取」= 现在就读", "每天新加坡 04:42 刷新令牌；到期前 30、14、7、3 天发飞书"]} /></TooltipProvider>
          <Input className="h-8 w-64" aria-label="授权后跳转的完整链接" placeholder="授权后跳转的完整链接" value={link} onChange={(e) => setLink(e.target.value)} />
          <Button size="sm" variant="outline" className="h-8" disabled={!link || !!step} onClick={finish}>完成授权</Button>
        </div>
      </div>
      <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-sm">
          <thead><tr className="border-b">{["站点", "店铺", "店铺 ID", "类型", "状态", "授权到期", "今天同步", "广告费起始", "近 12 个月订单", "入库", ""].map((h, i) => <th key={i} scope="col" className="px-3 py-2 text-left font-medium">{h || <span className="sr-only">操作</span>}</th>)}</tr></thead>
          <tbody>
            {pg.rows.map((s) => {
              const err = [s.status === "OFFLINE" ? "" : s.last_error, s.ads_error && !noApi(s.ads_error) && `广告费：${s.ads_error}`].filter(Boolean).join("；");
              return (
                <tr key={s.shop_id} data-row className="border-b hover:bg-muted/40">
                  <td className="px-3 py-1.5">{s.region ?? "-"}</td><td className="px-3 py-1.5">{s.shop_name ?? "-"}</td><td className="px-3 py-1.5 tabular-nums">{s.shop_id}</td>
                  <td className="px-3 py-1.5">{[s.is_cb == null ? "" : s.is_cb ? "跨境" : "本土", s.is_sip ? "SIP" : ""].filter(Boolean).join(" · ") || "-"}</td>
                  <td className="max-w-64 truncate px-3 py-1.5" title={err || undefined}>{err ? <span className="text-destructive">{err}</span> : s.status === "OFFLINE" ? "市场已关停" : noApi(s.ads_error) ? "SIP 副店" : s.status ?? "-"}</td>
                  <td className={cn("px-3 py-1.5 tabular-nums", soon(s.auth_until) && "text-destructive")}>{day(s.auth_until)}</td>
                  <td className="px-3 py-1.5 tabular-nums">{s.daily_on ?? "-"}</td><td className="px-3 py-1.5 tabular-nums">{s.ads_from ?? "-"}</td><td className="px-3 py-1.5 text-right tabular-nums">{data?.sync[s.shop_id]?.orders?.toLocaleString("en-US") ?? "-"}</td>
                  <td className="px-3 py-1.5"><span className="flex items-center gap-2">
                    <Switch checked={!!s.sync} disabled={!!step || s.status === "OFFLINE"} aria-label={`${s.shop_name ?? s.shop_id} 订单、结算入库`} onCheckedChange={(on) => run("保存", async () => setData(await shopeeApi.sync(s.shop_id, on)))} />
                    {!!data?.sync[s.shop_id]?.todo && <span className="text-xs tabular-nums text-muted-foreground">剩 {data.sync[s.shop_id].todo} 段</span>}
                    {!!data?.sync[s.shop_id]?.bad && <span className="text-xs tabular-nums text-destructive">{data.sync[s.shop_id].bad} 段失败</span>}
                  </span></td>
                  <td className="px-3 py-1 text-right"><Button size="sm" variant="ghost" className="h-7" disabled={!!step || s.status === "OFFLINE"} onClick={() => run("读取店铺数据", () => setup([s.shop_id]))}>重新读取</Button></td>
                </tr>
              );
            })}
            {!shops.length && !st.busy && <tr><td colSpan={10} className="py-10 text-center text-muted-foreground">还没有授权店铺</td></tr>}
            <PadRows n={pg.pad} cols={10} h={pg.padH} />
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} />
      {edit && (
        <Dialog open onOpenChange={(o) => !o && setEdit(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Shopee 应用</DialogTitle></DialogHeader>
            <form id="shopee-app" className="grid gap-3 text-sm" onSubmit={(e) => { e.preventDefault(); void run("保存", async () => { setData(await shopeeApi.saveApp(edit)); setEdit(null); }); }}>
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
