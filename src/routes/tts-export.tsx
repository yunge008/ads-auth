import * as React from "react";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { createFileRoute } from "@tanstack/react-router";
import { Download, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Help } from "@/components/reviews/shared";
import { ttsApi } from "@/lib/ttsApi";
import { invokeFn } from "@/lib/api";
import { cn } from "@/lib/utils";
import { SITE_ORDER, bySiteOrder, ttsShopSite } from "@/lib/sites";
import { SHOP_CONCURRENCY, runPool, runTtsMonthlyExport, runTtsProductsExport, setFileSink, type ExportSummary } from "@/lib/ttsExport";
import { EXPORT_TTL_MS, downloadBlob, listExportRuns, saveExportRun, type ExportRun } from "@/lib/exportHistory";
import { PageLoading } from "@/components/Loading";

export const Route = createFileRoute("/tts-export")({
  head: () => ({ meta: [{ title: "AR看板 - 店铺" }] }),
  component: TtsExportPage,
});

// 各店铺「全店日常折扣」活动 ID 预设（可在页面修改，保存在本机浏览器）
const DEFAULT_ACTIVITY: Record<string, string> = { "8646920450261288950": "7656714354087446293" };
const LS_KEY = "tts-export-activity-ids";
function loadActivityIds(): Record<string, string> {
  try { return { ...DEFAULT_ACTIVITY, ...JSON.parse(localStorage.getItem(LS_KEY) ?? "{}") }; } catch { return { ...DEFAULT_ACTIVITY }; }
}

type MonthlyKind = "orders" | "finance" | "affiliate";
type RunKey = MonthlyKind | "products";
const MONTHLY: Array<{ key: MonthlyKind; label: string; help: string[] }> = [
  { key: "orders", label: "订单", help: ["按下单时间归月", "每店每月一个 CSV，列同后台「订单导出」"] },
  { key: "finance", label: "财务结算", help: ["按结算单生成时间归月", "每店每月一个 xlsx：订单详情 + 对账单"] },
  { key: "affiliate", label: "联盟订单", help: ["按下单时间归月", "每店每月两个 xlsx：达人 / 服务商"] },
];
const PRODUCT_HELP = [
  "导出时的最新商品信息，不分时间",
  "含在售 · 下架 · 草稿 · 审核中等，状态在「商品状态」列；不含已删除",
  "列 = 后台「批量编辑-全部信息」模板，最右「活动价」= 该店折扣活动 ID 对应的活动价",
  "选 1 个店 = 原模板格式（可回传后台）；多个店合并一个文件，最左加「站点」列",
];

const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
/** 最近 12 个月（含本月），新 → 旧 */
function recentMonths(): string[] {
  const d = new Date();
  d.setDate(1);
  return Array.from({ length: 12 }, () => { const m = ym(d); d.setMonth(d.getMonth() - 1); return m; });
}
function monthRange(from: string, to: string): string[] {
  if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to)) return [];
  const [a, b] = from <= to ? [from, to] : [to, from];
  const out: string[] = [];
  let [y, m] = a.split("-").map(Number);
  while (out.length < 36) {
    const cur = `${y}-${String(m).padStart(2, "0")}`;
    out.push(cur);
    if (cur >= b) break;
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

type ShopOpt = { shop_id: string; site: string; name: string };

function Chip({ on, disabled, onClick, children }: { on: boolean; disabled?: boolean; onClick?: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick}
      className={`h-8 rounded-md border px-2.5 text-sm transition-colors ${disabled ? "cursor-not-allowed border-dashed text-muted-foreground/50" : on ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted"}`}>
      {children}
    </button>
  );
}

/** 未授权站点：标灰不可选；悬停 / 聚焦 / 点按提示「未授权」 */
function UnauthChip({ site }: { site: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <span role="button" tabIndex={0} aria-disabled="true" aria-label={`${site} 未授权`} onClick={() => setOpen((o) => !o)}
          className="inline-flex h-8 cursor-not-allowed items-center rounded-md border border-dashed px-2.5 text-sm text-muted-foreground/50">
          {site}
        </span>
      </TooltipTrigger>
      <TooltipContent className="text-xs">未授权</TooltipContent>
    </Tooltip>
  );
}

function TtsExportPage() {
  const [shops, setShops] = React.useState<ShopOpt[]>([]);
  const [shopLoad, setShopLoad] = React.useState<{ loading: boolean; err: string }>({ loading: true, err: "" });
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [months, setMonths] = React.useState<Set<string>>(() => new Set([recentMonths()[1]]));
  const [activityIds, setActivityIds] = React.useState<Record<string, string>>(loadActivityIds);
  const [busy, setBusy] = React.useState<RunKey | null>(null);
  const [history, setHistory] = React.useState<ExportRun[]>([]);
  // 导出记录在页面下方，固定每页 10 条；多页时空行占位（全站规范 12-24）
  const hp = usePagedRows(history, { size: 10, padSingle: false });
  const refreshHistory = React.useCallback(() => { listExportRuns().then(setHistory).catch(() => setHistory([])); }, []);
  React.useEffect(() => {
    refreshHistory();
    const t = setInterval(refreshHistory, 10 * 60 * 1000); // 过期的自动消失
    return () => clearInterval(t);
  }, [refreshHistory]);
  type SiteState = { msg: string; state: "wait" | "run" | "done" | "err" };
  const [progress, setProgress] = React.useState<Array<[string, SiteState]>>([]);
  const [output, setOutput] = React.useState("");
  const chips = React.useMemo(recentMonths, []);

  const loadShops = React.useCallback(() => {
    setShopLoad({ loading: true, err: "" });
    ttsApi.shops().then((r) => {
      const list = r.shops
        .map((s) => ({ shop_id: s.shop_id, site: ttsShopSite(s), name: s.shop_name ?? s.shop_id }))
        .sort((a, b) => bySiteOrder(a.site, b.site));
      setShops(list);
      setPicked((cur) => (cur.size ? cur : new Set(list.map((s) => s.shop_id))));
      setShopLoad({ loading: false, err: "" });
    }).catch((e) => setShopLoad({ loading: false, err: `店铺列表 · ${(e as Error).message}` }));
  }, []);
  React.useEffect(loadShops, [loadShops]);

  const authed = new Set(shops.map((s) => s.site));
  const unauth = SITE_ORDER.filter((s) => !authed.has(s));
  const sel = shops.filter((s) => picked.has(s.shop_id));
  const sortedMonths = [...months].sort();
  const from = sortedMonths[0] ?? "", to = sortedMonths.at(-1) ?? "";

  const toggleShop = (id: string) => setPicked((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleMonth = (m: string) => setMonths((cur) => { const n = new Set(cur); if (n.has(m)) n.delete(m); else n.add(m); return n; });
  const setRange = (f: string, t: string) => { const r = monthRange(f || t, t || f); if (r.length) setMonths(new Set(r)); };
  // 折扣活动 ID 以库里为准（预览/正式域名、不同电脑共用）；本机缓存只补库里没有的店，并回写一次
  const saveTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveActivity = React.useCallback((ids: Record<string, string>, delay = 800) => {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      invokeFn("tts-export", { kind: "activity_set", ids }).catch((e) => toast.error(`折扣活动 ID 未保存到服务器：${(e as Error).message}`));
    }, delay);
  }, []);
  React.useEffect(() => {
    invokeFn<{ ids?: Record<string, string> }>("tts-export", { kind: "activity_get" }).then((r) => {
      const server = r.ids ?? {};
      const local = loadActivityIds();
      const merged = { ...server };
      let localOnly = false;
      for (const [k, v] of Object.entries(local)) if (v && !server[k]) { merged[k] = v; localOnly = true; }
      setActivityIds(merged);
      try { localStorage.setItem(LS_KEY, JSON.stringify(merged)); } catch { /* 隐私模式下忽略 */ }
      if (localOnly) saveActivity(merged, 0);
    }).catch(() => { /* 后端未部署新版时沿用本机缓存 */ });
  }, [saveActivity]);
  const setActivity = (shopId: string, v: string) => {
    const next = { ...activityIds, [shopId]: v.trim() };
    setActivityIds(next);
    try { localStorage.setItem(LS_KEY, JSON.stringify(next)); } catch { /* 隐私模式下忽略 */ }
    saveActivity(next);
  };

  const run = async (kind: RunKey) => {
    if (!sel.length) { toast.error("请先选择店铺"); return; }
    if (kind !== "products" && !months.size) { toast.error("请先选择月份"); return; }
    setBusy(kind);
    // 每个已选站点一格，开始即全部显示「排队」，各自更新；结束后保留最终状态到下次导出
    setProgress(sel.map((s) => [s.site, { msg: "排队", state: "wait" }]));
    const log = new Map<string, SiteState>(sel.map((s) => [s.site, { msg: "排队", state: "wait" }]));
    const report = (site: string, msg: string, state: SiteState["state"] = "run") => {
      log.set(site, { msg, state });
      setProgress((cur) => cur.map(([k, v]) => [k, k === site ? { msg, state } : v]));
    };
    const files: Array<{ name: string; blob: Blob }> = [];
    setFileSink((name, blob) => files.push({ name, blob }));
    const startedAt = Date.now();
    const all: ExportSummary = { files: [], rows: 0, errors: [], notes: [] };
    try {
      if (kind === "products") {
        Object.assign(all, await runTtsProductsExport(sel.map((s) => ({ shop_id: s.shop_id, region: s.site, activityId: activityIds[s.shop_id] ?? "" })), report));
      } else {
        await runPool(sel, SHOP_CONCURRENCY, async (s) => {
          report(s.site, "开始…");
          try {
            const r = await runTtsMonthlyExport(kind, { shop_id: s.shop_id, region: s.site }, sortedMonths, (m) => report(s.site, m));
            all.files.push(...r.files); all.rows += r.rows;
            all.errors.push(...r.errors.map((e) => `${s.site} ${e}`));
            for (const n of r.notes) if (!all.notes.includes(n)) all.notes.push(n);
            report(s.site, r.errors.length ? `完成，${r.errors.length} 处错误 · ${r.rows.toLocaleString()} 行` : `完成 · ${r.rows.toLocaleString()} 行`, r.errors.length ? "err" : "done");
          } catch (e) {
            all.errors.push(`${s.site} 整店失败：${(e as Error).message}`);
            report(s.site, `失败：${(e as Error).message}`, "err");
          }
        });
      }
      setOutput(JSON.stringify({ kind, shops: sel.map((s) => s.site), months: kind === "products" ? undefined : sortedMonths, complete: all.errors.length === 0, ...all }, null, 2));
      if (!all.files.length) toast.error("没有生成文件，详见回传内容");
      else if (all.errors.length) toast.error(`已下载 ${all.files.length} 个文件，但有 ${all.errors.length} 处错误，详见回传内容`);
      else toast.success(`已下载 ${all.files.length} 个文件，共 ${all.rows.toLocaleString()} 行`);
    } catch (e) {
      const msg = (e as Error).message;
      setOutput(JSON.stringify({ kind, error: msg }, null, 2));
      toast.error(`导出失败：${msg}`);
    } finally {
      setBusy(null);
      setFileSink(null);
      setProgress((cur) => cur.map(([k, v]) => [k, v.state === "wait" || v.state === "run" ? { msg: "未完成", state: "err" } : v]));
      const kindLabel = kind === "products" ? "商品信息 + 活动价" : MONTHLY.find((m) => m.key === kind)?.label ?? kind;
      saveExportRun({
        id: `${startedAt}-${kind}`, at: startedAt, kind: kindLabel, sites: sel.map((s) => s.site),
        period: kind === "products" ? "当前" : from === to ? from : `${from} ~ ${to}（${sortedMonths.length} 个月）`,
        log: sel.map((s) => {
          const v = log.get(s.site) ?? { msg: "未完成", state: "err" as const };
          return { site: s.site, ...(v.state === "wait" || v.state === "run" ? { msg: "未完成", state: "err" as const } : v) };
        }),
        files,
      }).then(refreshHistory).catch((e) => toast.error(`导出记录未保存（文件已下载）：${(e as Error).message}`));
    }
  };

  return (
    <TooltipProvider delayDuration={150}>
      <div className="space-y-4">
        <PageLoading show={shopLoad.loading} error={shopLoad.err} onRetry={loadShops} />
        <h2 className="text-xl font-semibold tracking-tight">店铺数据导出</h2>
        <Card>
          <CardContent className="pt-6">
            <div role="group" aria-label="店铺" className="flex flex-wrap items-center gap-1.5">
              <Chip on={sel.length === shops.length && shops.length > 0}
                onClick={() => setPicked(sel.length === shops.length ? new Set() : new Set(shops.map((s) => s.shop_id)))}>全部</Chip>
              {shops.map((s) => (
                <Chip key={s.shop_id} on={picked.has(s.shop_id)} onClick={() => toggleShop(s.shop_id)}>
                  <span title={s.name}>{s.site}</span>
                </Chip>
              ))}
              {unauth.map((site) => <UnauthChip key={site} site={site} />)}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base">按月</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div role="group" aria-label="月份" className="flex flex-wrap items-center gap-1.5">
              {chips.map((m) => <Chip key={m} on={months.has(m)} onClick={() => toggleMonth(m)}>{m}</Chip>)}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input type="month" aria-label="起始月" value={from} onChange={(e) => setRange(e.target.value, to)} className="w-40" />
              <span className="text-sm text-muted-foreground">至</span>
              <Input type="month" aria-label="结束月" value={to} onChange={(e) => setRange(from, e.target.value)} className="w-40" />
              {months.size > 0 && <span className="text-xs text-muted-foreground">{months.size} 个月</span>}
            </div>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              {MONTHLY.map((k) => (
                <span key={k.key} className="inline-flex items-center gap-1">
                  <Button onClick={() => run(k.key)} disabled={busy !== null || !sel.length || !months.size}>
                    <Download className="h-4 w-4 mr-1" />{busy === k.key ? "导出中…" : k.label}
                  </Button>
                  <Help label={`${k.label}说明`} text={k.help} />
                </span>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base">当前商品</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {sel.map((s) => (
                <label key={s.shop_id} className="inline-flex items-center gap-1 text-sm">
                  <span className="w-12 text-muted-foreground">{s.site}</span>
                  <Input aria-label={`${s.site} 全店折扣活动 ID`} value={activityIds[s.shop_id] ?? ""} onChange={(e) => setActivity(s.shop_id, e.target.value)}
                    placeholder="折扣活动 ID" className="h-8 w-48" />
                </label>
              ))}
            </div>
            <span className="inline-flex items-center gap-1">
              <Button onClick={() => run("products")} disabled={busy !== null || !sel.length}>
                <Download className="h-4 w-4 mr-1" />{busy === "products" ? "导出中…" : "商品信息 + 活动价"}
              </Button>
              <Help label="商品信息说明" text={PRODUCT_HELP} />
            </span>
          </CardContent>
        </Card>

        {progress.length > 0 && (
          <ul aria-label="各站点导出进度" className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(13rem,1fr))]">
            {progress.map(([site, p]) => (
              <li key={site} className={cn("rounded-md border px-3 py-2 text-xs",
                p.state === "done" && "border-emerald-300 bg-emerald-50 text-emerald-800",
                p.state === "err" && "border-red-300 bg-red-50 text-red-800",
                p.state === "run" && "border-primary/40 bg-primary/5",
                p.state === "wait" && "text-muted-foreground")}>
                <div className="font-medium">{site}</div>
                <div className="break-words" aria-live="polite">{p.msg}</div>
              </li>
            ))}
          </ul>
        )}

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0">
            <CardTitle className="text-base">回传内容</CardTitle>
            <Button size="sm" variant="outline" disabled={!output} onClick={() => { navigator.clipboard.writeText(output); toast.success("已复制回传内容"); }}><Copy className="h-4 w-4 mr-1" />复制回传</Button>
          </CardHeader>
          <CardContent><pre className="max-h-[420px] overflow-auto rounded-md border bg-muted/40 p-3 text-xs whitespace-pre-wrap">{output || "等待导出…"}</pre></CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center gap-1 space-y-0">
            <CardTitle className="text-base">导出记录</CardTitle>
            <Help label="导出记录说明" text={["文件只存本浏览器、本网址（预览页与正式页各一份）", "保留 24 小时；过期在打开本页时删除", "清除浏览器数据会一并删除"]} />
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-muted-foreground">
                <tr className="border-b">
                  <th className="py-2 pr-3 font-medium whitespace-nowrap">日期时间</th>
                  <th className="py-2 pr-3 font-medium whitespace-nowrap">导出内容</th>
                  <th className="py-2 pr-3 font-medium whitespace-nowrap">站点</th>
                  <th className="py-2 pr-3 font-medium whitespace-nowrap">时间段</th>
                  <th className="py-2 pr-3 font-medium">log</th>
                  <th className="py-2 font-medium">下载</th>
                </tr>
              </thead>
              <tbody>
                {history.length === 0 && <tr><td colSpan={6} className="py-4 text-center text-muted-foreground">—</td></tr>}
                {hp.rows.map((r) => (
                  <tr key={r.id} className="border-b align-top last:border-0">
                    <td className="py-2 pr-3 whitespace-nowrap tabular-nums" title={`${Math.max(0, Math.ceil((r.at + EXPORT_TTL_MS - Date.now()) / 3600000))} 小时后过期`}>
                      {new Date(r.at).toLocaleString("zh-CN", { hour12: false })}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">{r.kind}</td>
                    <td className="py-2 pr-3">{r.sites.join(" · ")}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{r.period}</td>
                    <td className="py-2 pr-3">
                      <ul className="space-y-0.5">
                        {r.log.map((l) => (
                          <li key={l.site + l.msg} className={cn(l.state === "done" ? "text-emerald-700" : "text-red-700")}>
                            <span className="font-medium">{l.site}</span> {l.state === "done" ? "✓" : "✗"} {l.msg}
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td className="py-2">
                      {r.files.length === 0 ? <span className="text-muted-foreground">—</span> : (
                        <ul className="space-y-0.5">
                          {r.files.map((f) => (
                            <li key={f.name}>
                              <button type="button" className="text-primary underline-offset-2 hover:underline text-left break-all"
                                onClick={() => downloadBlob(f.name, f.blob)}>
                                {f.name}
                              </button>
                              <span className="ml-1 text-muted-foreground">{(f.blob.size / 1048576).toFixed(1)} MB</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                ))}
                <PadRows n={hp.pad} cols={6} h={33} />
              </tbody>
            </table>
            <PagerBar {...hp.nav} info={`共 ${history.length} 条`} />
          </CardContent>
        </Card>
      </div>
    </TooltipProvider>
  );
}
