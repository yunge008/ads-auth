// 上传记录：撤下现用文件、恢复旧版本
import * as React from "react";
import { toast } from "sonner";
import { BlockLoading } from "@/components/Loading";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { BatchHead, StageResult } from "@/lib/sp-fin.server";
import { activateBatches, loadBatches, loadOverlap, refreshDirty } from "@/lib/spFinApi";
import { cn } from "@/lib/utils";

const sg = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
const name = (b: BatchHead) => `${b.site} ${b.kind === "fin" ? "财务表" : "订单表"} ${b.key}`;
type Ask = { b: BatchHead; restore: boolean; out: { id: number; text: string }[] };

export function HistoryTable({ onDone }: { onDone: () => void }) {
  const [rows, setRows] = React.useState<BatchHead[] | null>(null);
  const [err, setErr] = React.useState("");
  const [ask, setAsk] = React.useState<Ask | null>(null);
  const [busy, setBusy] = React.useState("");
  const load = React.useCallback(() => { setErr(""); loadBatches().then(setRows, (e: Error) => setErr(e.message)); }, []);
  React.useEffect(load, [load]);
  const pg = usePagedRows(rows ?? [], { fallbackRow: 36, pager: 76 });

  const open = async (b: BatchHead) => {
    if (b.status === "active") return setAsk({ b, restore: false, out: [] });
    setBusy("读取");
    try {
      const over: StageResult["overlap"] = b.kind === "fin" ? await loadOverlap(b.id) : [];
      const same = (rows ?? []).filter((x) => x.status === "active" && x.site === b.site && x.kind === b.kind && x.key === b.key);
      setAsk({ b, restore: true, out: [...same.map((x) => ({ id: x.id, text: `${name(x)} 现用版本` })), ...over.map((o) => ({ id: o.id, text: `${o.key} ${o.file}（${o.orders.toLocaleString("en-US")} 单重复）` }))] });
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(""); }
  };
  const run = async () => {
    const a = ask!;
    setBusy("正在处理");
    try {
      const { dirty } = await activateBatches(a.restore ? [a.b.id] : [], a.restore ? a.out.map((x) => x.id) : [a.b.id], a.restore && a.b.off_chain ? [a.b.id] : []);
      await refreshDirty(dirty, (i, n) => setBusy(`重算 ${i + 1} / ${n} 个月`));
      setAsk(null); toast.success(a.restore ? "已恢复" : "已撤下");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(""); load(); onDone(); }
  };
  return (
    <div className="relative min-h-[240px]">
      <BlockLoading show={!rows} error={err} onRetry={load} />
      <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-sm">
          <thead><tr className="border-b text-left">{["站点", "类型", "日期 / 月份", "文件", "行数", "状态", "上传", "时间（新加坡）", ""].map((h, i) => <th key={i} scope="col" className={cn("px-3 py-2 font-medium", i === 4 && "text-right")}>{h || <span className="sr-only">操作</span>}</th>)}</tr></thead>
          <tbody>
            {pg.rows.map((b) => (
              <tr key={b.id} data-row className={cn("border-b hover:bg-muted/40", b.status !== "active" && "text-muted-foreground")}>
                <td className="px-3 py-1">{b.site}</td><td className="px-3 py-1">{b.kind === "fin" ? "财务表" : "订单表"}</td><td className="px-3 py-1 tabular-nums">{b.key}</td>
                <td className="max-w-[320px] truncate px-3 py-1" title={b.file}>{b.file}</td><td className="px-3 py-1 text-right tabular-nums">{b.lines.toLocaleString("en-US")}</td>
                <td className="px-3 py-1">{b.status === "active" ? "现用" : "旧版本"}{b.pruned_at && " · 明细已清理"}</td><td className="px-3 py-1">{b.created_by}</td><td className="px-3 py-1 tabular-nums">{sg(b.created_at)}</td>
                <td className="px-3 py-1 text-right"><Button size="sm" variant="ghost" className="h-7" disabled={!!busy || !!b.pruned_at} title={b.pruned_at ? "明细已清理，不能撤下或恢复" : undefined} onClick={() => open(b)}>{b.status === "active" ? "撤下" : "恢复"}</Button></td>
              </tr>
            ))}
            {rows && !rows.length && <tr><td colSpan={9} className="py-10 text-center text-muted-foreground">没有记录</td></tr>}
            <PadRows n={pg.pad} cols={9} h={pg.padH} />
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} />
      <AlertDialog open={!!ask} onOpenChange={(o) => !o && !busy && setAsk(null)}>
        <AlertDialogContent>
          {ask && <>
            <AlertDialogHeader>
              <AlertDialogTitle>{ask.restore ? "恢复" : "撤下"} {name(ask.b)}</AlertDialogTitle>
              <AlertDialogDescription asChild><div>{ask.restore ? (ask.out.length ? <>同时撤下：{ask.out.map((o) => <div key={o.id}>{o.text}</div>)}</> : "恢复后参与计算") : "撤下后不参与计算，30 天内可恢复"}</div></AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter><AlertDialogCancel disabled={!!busy}>取消</AlertDialogCancel><Button onClick={run} disabled={!!busy}>{busy || "确定"}</Button></AlertDialogFooter>
          </>}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
