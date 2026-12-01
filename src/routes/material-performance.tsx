// GMV Max 日报（2026-12-01 起取代「素材成效」与「数据查阅 · GMV Max」，tab key 沿用 material-performance）。
// 数据：co_daily（达人出单每 5 分钟同步，BC-GMV MAX /gmv_max/report/get/ 素材 × 商品 × 天，USD）→ Edge Function gmv-max-daily。
import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Download, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Help } from "@/components/reviews/shared";
import { TrendChart } from "@/components/attribution/ResultCharts";
import { ListingTitle } from "@/components/ListingTitle";
import { invokeFn } from "@/lib/api";
import { SITE_ORDER, bySiteOrder } from "@/lib/sites";
import { fmtInt, fmtMoney, fmtRoi } from "@/lib/format";

export const Route = createFileRoute("/material-performance")({
  head: () => ({ meta: [{ title: "GMV Max 日报 - TikTok授权工具" }] }),
  component: GmvMaxDailyPage,
});

type Dim = "country" | "advertiser" | "vid" | "spu" | "day";
type Row = { k: string; name: string | null; sub: string | null; country: string; sites: number; gmv: number; cost: number; orders: number; vids: number; days: number };
type Resp = {
  rows: Row[];
  row_count: number;
  days: Array<{ d: string; gmv: number; cost: number; orders: number }>;
  total: { gmv: number; cost: number; orders: number; vids: number };
  sites: string[];
  coverage: { min: string | null; max: string | null };
  synced_at: string | null;
};
const DIM_LABEL: Record<Dim, string> = { country: "站点", advertiser: "广告户", vid: "素材", spu: "商品", day: "日期" };

/** 新加坡日期（广告户多为 UTC+8 自然日） */
function sgDate(offset = 0) {
  const t = new Date(Date.now() + 8 * 3600_000 + offset * 86400_000);
  return t.toISOString().slice(0, 10);
}
const QUICK: Array<{ k: string; label: string; range: () => [string, string] }> = [
  { k: "today", label: "今天", range: () => [sgDate(0), sgDate(0)] },
  { k: "yday", label: "昨天", range: () => [sgDate(-1), sgDate(-1)] },
  { k: "7", label: "近 7 天", range: () => [sgDate(-7), sgDate(-1)] },
  { k: "month", label: "本月", range: () => [`${sgDate(0).slice(0, 8)}01`, sgDate(0)] },
];

function GmvMaxDailyPage() {
  const [range, setRange] = React.useState<[string, string]>(QUICK[2].range());
  const [quick, setQuick] = React.useState("7");
  const [dim, setDim] = React.useState<Dim>("country");
  const [sites, setSites] = React.useState<string[]>([]);
  const [data, setData] = React.useState<Resp | null>(null);
  const [loading, setLoading] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const r = await invokeFn<Resp>("gmv-max-daily", { start: range[0], end: range[1], dim, countries: sites }, { timeout: 90000 });
      setData(r);
    } catch (e) {
      toast.error(`读取失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [range, dim, sites]);
  React.useEffect(() => { load(); }, [load]);

  const t = data?.total;
  const rows = data?.rows ?? [];
  const label = (r: Row) =>
    dim === "vid" ? (r.k === "-1" ? "商品卡" : r.name || r.k)
    : dim === "spu" ? r.sub || r.k
    : dim === "advertiser" ? r.name || r.k
    : r.k;
  const exportCsv = () => {
    const head = [DIM_LABEL[dim], "ID", "站点", "广告GMV", "花费", "ROI", "订单", "有消耗素材"];
    const lines = rows.map((r) => [label(r), r.k, r.sites > 1 ? `${r.sites} 个站点` : r.country, r.gmv.toFixed(2), r.cost.toFixed(2), r.cost ? (r.gmv / r.cost).toFixed(2) : "", r.orders, r.vids]);
    const esc = (v: unknown) => { const s = String(v ?? ""); return /^[=+\-@]/.test(s) ? `'${s}` : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const blob = new Blob(["﻿" + [head, ...lines].map((l) => l.map(esc).join(",")).join("\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `GMV_Max日报_${DIM_LABEL[dim]}_${range[0]}_${range[1]}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <TooltipProvider delayDuration={120}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex overflow-hidden rounded-md border" role="group" aria-label="日期">
            {QUICK.map((q) => (
              <button key={q.k} type="button" className={`px-3 py-1 text-sm ${quick === q.k ? "bg-secondary font-medium" : "hover:bg-muted"}`} onClick={() => { setQuick(q.k); setRange(q.range()); }}>{q.label}</button>
            ))}
          </div>
          <Input aria-label="开始日期" type="date" className="h-8 w-36" value={range[0]} onChange={(e) => { setQuick(""); setRange([e.target.value, range[1]]); }} />
          <span className="text-muted-foreground">~</span>
          <Input aria-label="结束日期" type="date" className="h-8 w-36" value={range[1]} onChange={(e) => { setQuick(""); setRange([range[0], e.target.value]); }} />
          <div className="inline-flex overflow-hidden rounded-md border" role="group" aria-label="维度">
            {(Object.keys(DIM_LABEL) as Dim[]).map((d) => (
              <button key={d} type="button" className={`px-3 py-1 text-sm ${dim === d ? "bg-secondary font-medium" : "hover:bg-muted"}`} onClick={() => setDim(d)}>{DIM_LABEL[d]}</button>
            ))}
          </div>
          <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
            {data?.synced_at ? `同步至 ${new Date(data.synced_at).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}` : ""}
            <Help label="数据说明" text={[
              "来源：BC-GMV MAX /gmv_max/report/get/（素材 × 商品 × 天，USD）",
              "达人出单任务同步：今天每小时、昨天每 6 小时、前天每天 2 次；只含当天启用的广告户",
              `数据起点 ${data?.coverage.min ?? "—"}；更早的历史待回补`,
              "广告 GMV 只含 GMV Max 归因订单 ≠ 店铺 GMV",
              "日期 = 广告户时区自然日",
            ]} />
          </span>
          <Button size="sm" variant="outline" className="h-8" onClick={load} disabled={loading}><RefreshCw className={`mr-1 h-4 w-4 ${loading ? "animate-spin" : ""}`} />刷新</Button>
          <Button size="sm" variant="outline" className="h-8" onClick={exportCsv} disabled={!rows.length}><Download className="mr-1 h-4 w-4" />导出</Button>
        </div>

        <div className="flex flex-wrap gap-1" role="group" aria-label="站点">
          <Button size="sm" variant={sites.length ? "outline" : "secondary"} className="h-7 px-2.5" onClick={() => setSites([])}>全部站点</Button>
          {SITE_ORDER.map((c) => {
            const has = (data?.sites ?? []).includes(c);
            const on = sites.includes(c);
            return (
              <Button key={c} size="sm" variant={on ? "secondary" : "outline"} className="h-7 px-2.5" disabled={!has && !on}
                onClick={() => setSites(on ? sites.filter((x) => x !== c) : [...sites, c].sort(bySiteOrder))}>{c}</Button>
            );
          })}
        </div>

        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
          <div className="grid grid-cols-2 divide-x divide-y rounded-lg border sm:grid-cols-3">
            {[
              ["广告 GMV", fmtMoney(t?.gmv), ["来源：BC-GMV MAX gross_revenue"]],
              ["花费", fmtMoney(t?.cost), ["来源：BC-GMV MAX cost"]],
              ["ROI", t ? fmtRoi(t.gmv, t.cost) : "—", ["广告 GMV ÷ 花费"]],
              ["订单", fmtInt(t?.orders), ["来源：BC-GMV MAX orders"]],
              ["有消耗素材", fmtInt(t?.vids), ["花费 > 0 的 VID 去重"]],
              ["客单价", t && t.orders ? fmtMoney(t.gmv / t.orders) : "—", ["广告 GMV ÷ 订单"]],
            ].map(([l, v, h]) => (
              <div key={l as string} className="grid gap-0.5 px-4 py-3">
                <div className="flex items-center gap-1 text-xs text-muted-foreground">{l as string}<Help label={`${l}说明`} text={h as string[]} /></div>
                <div className="text-xl font-semibold tabular-nums">{v as string}</div>
              </div>
            ))}
          </div>
          <div className="rounded-lg border px-3 py-1">
            {data?.days.length ? (
              <TrendChart width={720} months={data.days.map((d) => d.d.slice(5))} gmv={data.days.map((d) => d.gmv)} cost={data.days.map((d) => d.cost)} />
            ) : (
              <div className="py-16 text-center text-sm text-muted-foreground">{loading ? "读取中…" : "所选日期没有数据"}</div>
            )}
          </div>
        </div>

        <div className="rounded-lg border">
          <table className="w-full text-sm tabular-nums">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:font-medium">
                <th className="text-left">{DIM_LABEL[dim]}</th>
                {dim !== "country" && <th className="text-left">站点</th>}
                <th className="text-right">广告 GMV</th>
                <th className="text-right">花费</th>
                <th className="text-right">ROI</th>
                <th className="text-right">订单</th>
                {dim !== "vid" && <th className="text-right">有消耗素材</th>}
                <th className="text-left">GMV 占比</th>
                <th className="text-right">客单价</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const roi = r.cost ? r.gmv / r.cost : null;
                return (
                  <tr key={r.k} className="border-t [&>td]:px-3 [&>td]:py-1.5">
                    <td className="max-w-[28rem]">
                      {dim === "spu" ? (
                        <div className="min-w-0">
                          <div className="font-medium">{r.sub || r.k}</div>
                          <div className="truncate text-xs text-muted-foreground" title={r.name ?? ""}><ListingTitle title={r.name} fallback={r.k} /></div>
                        </div>
                      ) : dim === "vid" ? (
                        <div className="min-w-0">
                          <div className="font-medium">{label(r)}</div>
                          {r.k !== "-1" && <div className="font-mono text-[11px] text-muted-foreground">{r.k}{r.sub ? ` · @${r.sub}` : ""}</div>}
                        </div>
                      ) : (
                        <span className="font-medium">{label(r)}</span>
                      )}
                    </td>
                    {dim !== "country" && <td>{r.sites > 1 ? `${r.sites} 个站点` : r.country}</td>}
                    <td className="text-right font-semibold">{fmtMoney(r.gmv)}</td>
                    <td className="text-right">{fmtMoney(r.cost)}</td>
                    <td className={`text-right ${roi != null && roi < 3 ? "text-amber-600 dark:text-amber-400" : ""}`}>{roi == null ? "—" : roi.toFixed(2)}</td>
                    <td className="text-right">{fmtInt(r.orders)}</td>
                    {dim !== "vid" && <td className="text-right">{fmtInt(r.vids)}</td>}
                    <td><div className="h-2 w-32 overflow-hidden rounded bg-muted"><div className="h-full bg-[#16675a]" style={{ width: `${t?.gmv ? (r.gmv / t.gmv) * 100 : 0}%` }} /></div></td>
                    <td className="text-right">{r.orders ? fmtMoney(r.gmv / r.orders) : "—"}</td>
                  </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={9} className="py-10 text-center text-muted-foreground">{loading ? "读取中…" : "没有数据"}</td></tr>}
            </tbody>
          </table>
          {data && data.row_count > rows.length && <div className="border-t px-3 py-1.5 text-xs text-muted-foreground">共 {fmtInt(data.row_count)} 行，按 GMV 显示前 {rows.length}；导出同样为前 {rows.length} 行</div>}
        </div>
      </div>
    </TooltipProvider>
  );
}
