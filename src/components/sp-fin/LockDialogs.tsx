// 锁定月份：选来源；看锁定值与重算值的差异，决定更新或解锁
import * as React from "react";
import { toast } from "sonner";
import { PagerBar, usePagedRows } from "@/components/PagedTable";
import { Help } from "@/components/reviews/shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ADMIN_ONLY_TIP, useIsAdmin } from "@/lib/account";
import { show, type ViewRow } from "@/lib/sp-fin/columns";
import type { SpPanel } from "@/lib/sp-fin/compute";
import type { CostMap } from "@/lib/sp-fin/skumap";
import { spAction } from "@/lib/spFinApi";

const k = (r: ViewRow) => `${r.site}|${r.ym}`;
/** 锁计算值：结果和当时用到的 SKU 成本一起存 */
export function lockItem(r: ViewRow, panel: SpPanel, cost: CostMap) {
  const costs = Object.fromEntries([...(panel.usedCost.get(k(r)) ?? [])].flatMap((s) => { const v = r.lock?.costs?.[s] ?? cost.get(s); return v == null ? [] : [[s, v]]; }));
  return { site: r.site, ym: r.ym, result: { m: r.row!.m, s: r.row!.s }, costs };
}

export function LockDialog({ rows, panel, cost, onClose, onDone }: { rows: ViewRow[]; panel: SpPanel; cost: CostMap; onClose: () => void; onDone: () => void }) {
  const open = rows.filter((r) => r.row && !r.lock);
  const [src, setSrc] = React.useState("calc");
  const [on, setOn] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState(false);
  const bad = src === "calc" ? open.filter((r) => on.has(k(r)) && r.row!.issues.length) : [];
  const run = async () => {
    setBusy(true);
    const xs = open.filter((r) => on.has(k(r)));
    try { await spAction("lock", { source: src, items: xs.map((r) => (src === "calc" ? lockItem(r, panel, cost) : { site: r.site, ym: r.ym })) }); toast.success(`已锁定 ${xs.length} 个月`); onDone(); onClose(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>锁定月份</DialogTitle></DialogHeader>
        <div className="flex items-center gap-2">
          <Tabs value={src} onValueChange={setSrc}><TabsList><TabsTrigger value="calc">按计算值</TabsTrigger><TabsTrigger value="feishu">按飞书现值</TabsTrigger></TabsList></Tabs>
          <Help label="锁定说明" text={["锁定后页面、导出都用锁定值", "再传文件、改成本只显示差异，不改锁定值", "按计算值：当时的 SKU 成本一起存", "按飞书现值：读飞书「月度汇总」那一月的主行和副行"]} />
          <Button size="sm" variant="ghost" className="ml-auto h-8" onClick={() => setOn(on.size === open.length ? new Set() : new Set(open.map(k)))}>{on.size === open.length && open.length ? "全不选" : "全选"}</Button>
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm tabular-nums">
          {open.map((r) => <label key={k(r)} className="flex items-center gap-2"><Checkbox checked={on.has(k(r))} onCheckedChange={(v) => setOn((s) => { const x = new Set(s); if (v === true) x.add(k(r)); else x.delete(k(r)); return x; })} />{r.site} {r.ym}{!!r.row!.issues.length && <span className="truncate text-xs text-destructive" title={r.row!.issues.join("；")}>{r.row!.issues[0]}</span>}</label>)}
          {!open.length && <span className="text-muted-foreground">没有未锁定的月份</span>}
        </div>
        {!!bad.length && <p role="alert" className="text-sm text-destructive">{bad.map((r) => `${r.site} ${r.ym}`).join("、")} 有待核对项，不能按计算值锁定</p>}
        <DialogFooter><Button variant="outline" onClick={onClose} disabled={busy}>取消</Button><Button onClick={run} disabled={busy || !on.size || !!bad.length}>锁定 {on.size || ""}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function LockedDialog({ r, panel, cost, onClose, onDone }: { r: ViewRow; panel: SpPanel; cost: CostMap; onClose: () => void; onDone: () => void }) {
  const isAdmin = useIsAdmin(), l = r.lock!;
  const [busy, setBusy] = React.useState(false);
  const pg = usePagedRows(r.diffs, { size: 12, padSingle: false });
  const run = async (p: () => Promise<unknown>, ok: string) => { setBusy(true); try { await p(); toast.success(ok); onDone(); onClose(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } };
  const tip = isAdmin ? undefined : ADMIN_ONLY_TIP;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{r.site} {r.ym} 已锁定</DialogTitle>
          <DialogDescription className="tabular-nums">{l.source === "feishu" ? "飞书现值" : "计算值"} · {l.locked_by} · {new Date(Date.parse(l.locked_at) + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ")}</DialogDescription>
        </DialogHeader>
        {r.diffs.length ? <div>
          <table className="w-full text-sm">
            <thead><tr className="border-b">{["项目", "锁定值", "重算值", "差"].map((h, i) => <th key={h} scope="col" className={`px-2 py-1.5 font-medium ${i ? "text-right" : "text-left"}`}>{h}</th>)}</tr></thead>
            <tbody>{pg.rows.map((d) => { const f = d.sub ? d.col.sub! : d.col.fmt, two = f === "money" ? "x2" : f; return <tr key={d.col.col + d.sub} className="border-b"><td className="px-2 py-1">{d.col.label}{d.col.unit && <span className="text-xs text-muted-foreground">（{d.col.unit}）</span>}{d.sub && " 副行"}</td>{[d.locked, d.now, d.now == null || d.locked == null ? null : d.now - d.locked].map((v, i) => <td key={i} className="px-2 py-1 text-right tabular-nums">{show(v, two)}</td>)}</tr>; })}</tbody>
          </table>
          <PagerBar {...pg.nav} info={`${r.diffs.length} 处不同`} compact />
        </div> : <p className="text-sm">{r.row ? "和重算值一致" : "没有源文件，无法重算"}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy || !isAdmin} title={tip} onClick={() => run(() => spAction("unlock", { site: r.site, ym: r.ym }), "已解锁")}>解锁</Button>
          <Button disabled={busy || !isAdmin || !r.row || !r.diffs.length || !!r.row.issues.length} title={tip ?? (r.row?.issues.length ? r.row.issues.join("；") : undefined)} onClick={() => run(() => spAction("lock", { source: "calc", items: [lockItem(r, panel, cost)] }), "已更新为重算值")}>更新为重算值</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
