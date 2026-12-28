// 结算文件：每份一行，或按拨款月合计（拨款月是另一条统计轴，不和订单创建月混）
import * as React from "react";
import { toast } from "sonner";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { Help } from "@/components/reviews/shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ADMIN_ONLY_TIP, useIsAdmin } from "@/lib/account";
import { show } from "@/lib/sp-fin/columns";
import type { FileRow } from "@/lib/sp-fin/compute";
import { SP_SITES, type RateRange, type SpSite } from "@/lib/sp-fin/types";
import { spAction } from "@/lib/spFinApi";
import { cn } from "@/lib/utils";

type Line = { key: string; site: SpSite; date: string; period: string; first: boolean; file: string; n: number; income: number; expense: number; adjust: number; payout: number; usd: number | null; rate: number | null; kind: string; row?: FileRow };

export function FilesTable({ files, rates, onChanged }: { files: FileRow[]; rates: RateRange[]; onChanged: () => void }) {
  const isAdmin = useIsAdmin();
  const [by, setBy] = React.useState("file");
  const [edit, setEdit] = React.useState(false);
  const lines = React.useMemo<Line[]>(() => {
    const one = files.map((f): Line => ({ key: String(f.b.id), site: f.b.site, date: f.b.paydate, period: f.b.off_chain ? "不进周期" : `${f.start.slice(5)} ～ ${f.b.paydate.slice(5)} · ${f.days} 天`, first: f.first, file: f.b.file, n: 1, ...f.b.summary, usd: f.usd, rate: f.rate, kind: f.rateKind, row: f }));
    if (by === "file") return one.sort((a, b) => a.site.localeCompare(b.site) || b.date.localeCompare(a.date));
    const m = new Map<string, Line>();
    for (const x of one) {
      const k = `${x.site}|${x.date.slice(0, 7)}`, o = m.get(k);
      if (!o) m.set(k, { ...x, key: k, date: x.date.slice(0, 7), period: "", file: "", first: false, row: undefined });
      else { o.n++; o.income += x.income; o.expense += x.expense; o.adjust += x.adjust; o.payout += x.payout; o.usd = o.usd == null || x.usd == null ? null : o.usd + x.usd; if (o.kind !== x.kind) o.kind = "部分估算"; }
    }
    return [...m.values()].map((x) => ({ ...x, rate: x.usd ? x.payout / x.usd : null })).sort((a, b) => a.site.localeCompare(b.site) || b.date.localeCompare(a.date));
  }, [files, by]);
  const pg = usePagedRows(lines, { fallbackRow: 32, pager: 76, reset: [by] });
  const chain = (id: number, off: boolean) => spAction("chain", { id, off }).then(onChanged, (e: Error) => toast.error(e.message));
  const file = by === "file", cols = file ? 12 : 10;
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <Tabs value={by} onValueChange={setBy}><TabsList className="h-8"><TabsTrigger value="file" className="h-6">按文件</TabsTrigger><TabsTrigger value="month" className="h-6">按拨款月</TabsTrigger></TabsList></Tabs>
        <Button size="sm" variant="outline" className="ml-auto h-8" disabled={!isAdmin} title={isAdmin ? undefined : ADMIN_ONLY_TIP} onClick={() => setEdit(true)}>估算汇率</Button>
      </div>
      <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-sm">
          <thead><tr className="border-b">
            <th scope="col" className="px-3 py-2 text-left font-medium">站点</th><th scope="col" className="px-3 py-2 text-left font-medium">{file ? "拨款日" : "拨款月"}</th>
            {file ? <th scope="col" className="px-3 py-2 text-left font-medium">结算周期 <Help text={["同站点上一份拨款日 + 1 ～ 本次拨款日", "调整金额按周期自然日摊到订单月", "第一份没有上一份：调整整笔计入拨款日所在月"]} label="结算周期说明" /></th> : <th scope="col" className="px-3 py-2 text-right font-medium">文件数</th>}
            {["总收入（本币）", "总花费（本币）", "总调整（本币）", "总拨款（本币）", "拨款（USD）", "汇率"].map((h) => <th key={h} scope="col" className="px-3 py-2 text-right font-medium">{h}</th>)}
            <th scope="col" className="px-3 py-2 text-left font-medium">汇率来源 <Help text={["实际到账 = 总拨款 ÷ 飞书「SP财务回款」USD", "估算 = 拨款日落在估算汇率区间内"]} label="汇率来源说明" /></th>
            {file && <><th scope="col" className="px-3 py-2 text-left font-medium">进结算周期</th><th scope="col" className="px-3 py-2 text-left font-medium">文件</th></>}
          </tr></thead>
          <tbody>
            {pg.rows.map((x) => (
              <tr key={x.key} data-row className="border-b hover:bg-muted/40">
                <td className="px-3 py-1.5">{x.site}</td><td className="px-3 py-1.5 tabular-nums">{x.date}</td>
                {file ? <td className="px-3 py-1.5 tabular-nums">{x.first ? "第一份，没有起点" : x.period}</td> : <td className="px-3 py-1.5 text-right tabular-nums">{x.n}</td>}
                {[x.income, x.expense, x.adjust, x.payout].map((v, i) => <td key={i} className="px-3 py-1.5 text-right tabular-nums">{show(v, "money")}</td>)}
                <td className="px-3 py-1.5 text-right tabular-nums">{x.usd == null ? "-" : show(x.usd, "x2")}</td><td className="px-3 py-1.5 text-right tabular-nums">{show(x.rate, "rate")}</td>
                <td className={cn("px-3 py-1.5", x.kind === "缺汇率" && "text-destructive", x.kind.includes("估算") && "text-muted-foreground")}>{x.kind}</td>
                {file && <><td className="px-3 py-1.5"><Checkbox aria-label={`${x.site} ${x.date} 进结算周期`} checked={!x.row!.b.off_chain} disabled={!isAdmin} onCheckedChange={(v) => chain(x.row!.b.id, v !== true)} /></td><td className="max-w-[260px] truncate px-3 py-1.5" title={x.file}>{x.file}</td></>}
              </tr>
            ))}
            {!lines.length && <tr><td colSpan={cols} className="py-10 text-center text-muted-foreground">没有数据</td></tr>}
            <PadRows n={pg.pad} cols={cols} h={pg.padH} />
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} info={`${files.length} 份`} />
      {edit && <RateDialog rates={rates} onClose={() => setEdit(false)} onSaved={onChanged} />}
    </div>
  );
}

type Draft = { from: string; to: string; rate: string };
function RateDialog({ rates, onClose, onSaved }: { rates: RateRange[]; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = React.useState(() => Object.fromEntries(SP_SITES.map((s) => [s, rates.filter((r) => r.site === s).map((r): Draft => ({ from: r.from, to: r.to ?? "", rate: String(r.rate) }))])) as Record<SpSite, Draft[]>);
  const [busy, setBusy] = React.useState(false);
  const set = (s: SpSite, i: number, p: Partial<Draft>) => setD((o) => ({ ...o, [s]: o[s].map((x, k) => (k === i ? { ...x, ...p } : x)) }));
  const save = async () => {
    setBusy(true);
    try { for (const s of SP_SITES) await spAction("rates", { site: s, rows: d[s].map((x) => [x.from, x.to || null, Number(x.rate)]) }); onSaved(); onClose(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>估算汇率</DialogTitle></DialogHeader>
        {SP_SITES.map((s) => (
          <section key={s} className="space-y-2 text-sm">
            <div className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-2 text-xs text-muted-foreground"><span className="text-sm font-medium text-foreground">{s} 拨款日从</span><span>到（空 = 一直）</span><span>本币 / USD</span><span className="w-12" /></div>
            {d[s].map((x, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2">
                <Input type="date" aria-label={`${s} 第 ${i + 1} 段开始`} value={x.from} onChange={(e) => set(s, i, { from: e.target.value })} className="h-8" />
                <Input type="date" aria-label={`${s} 第 ${i + 1} 段结束`} value={x.to} onChange={(e) => set(s, i, { to: e.target.value })} className="h-8" />
                <Input inputMode="decimal" aria-label={`${s} 第 ${i + 1} 段汇率`} value={x.rate} onChange={(e) => set(s, i, { rate: e.target.value })} className="h-8 text-right" />
                <Button size="sm" variant="ghost" className="h-8 w-12" onClick={() => setD((o) => ({ ...o, [s]: o[s].filter((_, k) => k !== i) }))}>删除</Button>
              </div>
            ))}
            <Button size="sm" variant="outline" className="h-8" onClick={() => setD((o) => ({ ...o, [s]: [...o[s], { from: "", to: "", rate: "" }] }))}>加一段</Button>
          </section>
        ))}
        <DialogFooter><Button variant="outline" onClick={onClose} disabled={busy}>取消</Button><Button onClick={save} disabled={busy}>保存</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
