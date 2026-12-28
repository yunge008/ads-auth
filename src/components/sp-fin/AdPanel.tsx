// 广告费：每个 站点×月 用的是日费用还是飞书月费用；日费用 Excel 上传（USD）
import * as React from "react";
import { Download, FileUp } from "lucide-react";
import { toast } from "sonner";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { Help } from "@/components/reviews/shared";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { ADMIN_ONLY_TIP, useIsAdmin } from "@/lib/account";
import { exportName } from "@/lib/exportName";
import { adOf, daysIn } from "@/lib/sp-fin/compute";
import type { AdLine } from "@/lib/sp-fin/parse";
import { SP_SITES, type SpSite } from "@/lib/sp-fin/types";
import type { SpPayload } from "@/lib/sp-fin.server";
import { saveAdDays, spAction } from "@/lib/spFinApi";
import { cn } from "@/lib/utils";

const n2 = (v: number | null | undefined) => (v == null ? "-" : v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
type Preview = { file: string; rows: AdLine[]; sum: { k: string; days: number; usd: number; old: number }[] };

export function AdPanel({ data, onChanged }: { data: SpPayload; onChanged: () => void }) {
  const isAdmin = useIsAdmin(), input = React.useRef<HTMLInputElement>(null);
  const [pre, setPre] = React.useState<Preview | null>(null);
  const [clear, setClear] = React.useState<{ site: SpSite; ym: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const list = React.useMemo(() => {
    const ks = new Set([...data.adDays.map((x) => `${x.ym}|${x.site}`), ...data.feishu.ads.flatMap((x) => SP_SITES.map((s) => `${x[0]}|${s}`)), ...data.orders.map((o) => `${o.ym}|${o.site}`)]);
    return [...ks].sort((a, b) => b.slice(0, 7).localeCompare(a.slice(0, 7)) || a.localeCompare(b)).map((k) => {
      const [ym, s] = k.split("|") as [string, SpSite], f = data.feishu.ads.find((x) => x[0] === ym);
      return { ym, site: s, feishu: f?.[s === "PH" ? 1 : 2] ?? null, day: data.adDays.find((x) => x.site === s && x.ym === ym), use: adOf(s, ym, data.adDays, data.feishu) };
    });
  }, [data]);
  const pg = usePagedRows(list, { fallbackRow: 34, pager: 76 });
  const pickFile = async (f?: File) => {
    if (!f) return;
    try {
      const { parseAdDays } = await import("@/lib/sp-fin/parse"), rows = parseAdDays(new Uint8Array(await f.arrayBuffer()), f.name), m = new Map<string, Preview["sum"][number]>();
      for (const r of rows) { const k = `${r.site} ${r.day.slice(0, 7)}`, o = m.get(k) ?? { k, days: 0, usd: 0, old: data.adDays.find((x) => `${x.site} ${x.ym}` === k)?.days ?? 0 }; o.days++; o.usd += r.usd; m.set(k, o); }
      setPre({ file: f.name, rows, sum: [...m.values()].sort((a, b) => a.k.localeCompare(b.k)) });
    } catch (e) { toast.error((e as Error).message); }
  };
  const act = async (p: Promise<unknown>, ok: string) => { setBusy(true); try { await p; toast.success(ok); setPre(null); setClear(null); onChanged(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } };
  const template = () => {
    const url = URL.createObjectURL(new Blob(["\ufeff日期,PH广告费(USD),TH广告费(USD)\n2026-12-01,,\n"], { type: "text/csv" })), a = document.createElement("a");
    a.href = url; a.download = exportName("SP日广告费模板.csv"); a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <input ref={input} type="file" accept=".xlsx,.xls,.csv" className="hidden" aria-label="选择日广告费表" onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = ""; }} />
        <Button size="sm" variant="outline" className="h-8" disabled={!isAdmin} title={isAdmin ? undefined : ADMIN_ONLY_TIP} onClick={() => input.current?.click()}><FileUp className="mr-1 h-4 w-4" />日广告费</Button>
        <Button size="sm" variant="ghost" className="h-8" onClick={template}><Download className="mr-1 h-4 w-4" />模板</Button>
        <Help label="广告费来源说明" text={["整月每天都有日费用 → 用日费用", "否则用飞书「SP广告费实际消耗」月费用", "飞书没填、日费用又不全 → 用已有天数，标「不全」", "单位 USD；没投放的日子填 0；同一天再传会覆盖"]} />
      </div>
      <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-sm">
          <thead><tr className="border-b text-left">{["月份", "站点", "飞书月费用（USD）", "日费用合计（USD）", "日费用天数", "采用（USD）", "来源", ""].map((h, i) => <th key={i} scope="col" className={cn("px-3 py-2 font-medium", i > 1 && i < 6 && "text-right")}>{h || <span className="sr-only">操作</span>}</th>)}</tr></thead>
          <tbody>
            {pg.rows.map((x) => (
              <tr key={x.ym + x.site} data-row className="border-b hover:bg-muted/40">
                <td className="px-3 py-1 tabular-nums">{x.ym}</td><td className="px-3 py-1">{x.site}</td><td className="px-3 py-1 text-right tabular-nums">{n2(x.feishu)}</td><td className="px-3 py-1 text-right tabular-nums">{n2(x.day?.usd)}</td>
                <td className="px-3 py-1 text-right tabular-nums">{x.day ? `${x.day.days} / ${daysIn(x.ym)}` : "-"}</td><td className="px-3 py-1 text-right font-medium tabular-nums">{n2(x.use.usd)}</td>
                <td className={cn("px-3 py-1", (x.use.kind === "缺" || x.use.kind === "日费用不全") && "text-destructive")}>{x.use.kind}</td>
                <td className="px-3 py-1 text-right">{x.day && <Button size="sm" variant="ghost" className="h-7" disabled={!isAdmin || busy} title={isAdmin ? undefined : ADMIN_ONLY_TIP} onClick={() => setClear({ site: x.site, ym: x.ym })}>清除日费用</Button>}</td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={8} className="py-10 text-center text-muted-foreground">没有数据</td></tr>}
            <PadRows n={pg.pad} cols={8} h={pg.padH} />
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} />
      <AlertDialog open={!!pre || !!clear} onOpenChange={(o) => { if (!o && !busy) { setPre(null); setClear(null); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{pre ? "写入日广告费" : clear && `清除 ${clear.site} ${clear.ym} 的日费用`}</AlertDialogTitle>
            <AlertDialogDescription asChild><div>{pre ? pre.sum.map((s) => <div key={s.k} className="flex justify-between tabular-nums"><span>{s.k}</span><span>{s.days} 天{s.old ? `（已有 ${s.old} 天）` : ""} · {n2(s.usd)} USD</span></div>) : "清除后改用飞书月费用"}</div></AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(e) => { e.preventDefault(); void (pre ? act(saveAdDays(pre.rows, pre.file), "已写入") : act(spAction("adsClear", clear!), "已清除")); }}>确定</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
