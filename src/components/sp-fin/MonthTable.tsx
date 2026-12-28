// 月度汇总：每个 站点×月 主行 + 副行，列分组同飞书「月度汇总」
import * as React from "react";
import { Lock } from "lucide-react";
import { PadRows } from "@/components/PagedTable";
import { PageNav } from "@/components/PageNav";
import { Help } from "@/components/reviews/shared";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { ALL_COLS, exact, show, valueOf, type SpCol, type ViewRow } from "@/lib/sp-fin/columns";
import { cn } from "@/lib/utils";

const BG = ["bg-blue-50 dark:bg-blue-950", "bg-emerald-50 dark:bg-emerald-950", "bg-violet-50 dark:bg-violet-950", "bg-amber-50 dark:bg-amber-950"];
const SITE = "sticky left-0 z-10 w-[56px] min-w-[56px] bg-background px-2", MONTH = "sticky left-[56px] z-10 w-[112px] min-w-[112px] border-r bg-background px-2";
const RED = new Set(["E", "F", "G", "H", "BH", "BI"]);

export function MonthTable({ rows, groups, onLock }: { rows: ViewRow[]; groups: string[]; onLock: (r: ViewRow) => void }) {
  const { wrapRef, pageSize, rowHeight } = useFitPageSize({ fallbackRow: 24, min: 6 });
  const [page, setPage] = React.useState(0);
  const cols = React.useMemo(() => ALL_COLS.filter((c) => !groups.length || groups.includes(c.group)), [groups]);
  const heads = React.useMemo(() => [...new Set(cols.map((c) => c.group))].map((g) => ({ g, n: cols.filter((c) => c.group === g).length })), [cols]);
  const per = Math.max(3, Math.floor(pageSize / 2)), pages = Math.max(1, Math.ceil(rows.length / per)), p = Math.min(page, pages - 1);
  const shown = rows.slice(p * per, (p + 1) * per);
  const last = (i: number) => i === cols.length - 1 || cols[i].group !== cols[i + 1].group;
  const adNote = (r: ViewRow, c: SpCol) => (c.col === "M" && !r.lock ? [r.row?.ad.kind, r.row?.ad.note].filter(Boolean).join("；") : "");
  return (
    <div>
      <div ref={wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max border-separate border-spacing-0 text-xs [&_tr>th]:border-b">
          <thead>
            <tr>
              <th colSpan={2} className="sticky left-0 z-20 border-r bg-background"><span className="sr-only">站点与月份</span></th>
              {heads.map((h, i) => <th key={h.g} scope="colgroup" colSpan={h.n} className={cn("border-r px-2 py-1 text-left font-medium", BG[i % 4])}><span className="sticky left-[176px]">{h.g}</span></th>)}
            </tr>
            <tr className="text-muted-foreground">
              <th scope="col" className={cn(SITE, "z-20 text-left font-medium")}>站点</th>
              <th scope="col" className={cn(MONTH, "z-20 text-left font-medium")}>月份</th>
              {cols.map((c, i) => (
                <th key={c.col} scope="col" className={cn("max-w-[120px] whitespace-normal px-2 py-1.5 text-right align-bottom font-medium leading-tight", last(i) && "border-r")}>
                  <span className="text-foreground">{c.label}</span>{c.help && <> <Help text={c.help} label={`${c.label}说明`} /></>}
                  <div className="text-[10px] font-normal">{c.unit}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.flatMap((r) => [false, true].map((sub) => (
              <tr key={`${r.site}${r.ym}${sub}`} data-row className={cn("group", sub && "text-muted-foreground")}>
                {!sub && <>
                  <th scope="rowgroup" rowSpan={2} className={cn(SITE, "border-b py-1 text-left align-top font-medium")}>{r.site}</th>
                  <td rowSpan={2} className={cn(MONTH, "border-b py-1 align-top tabular-nums")}>
                    <div className="flex items-center gap-1">{r.ym}
                      {r.lock && (
                        <button type="button" onClick={() => onLock(r)} aria-label={`${r.site} ${r.ym} 已锁定${r.diffs.length ? `，和重算有 ${r.diffs.length} 处不同` : ""}`} title={r.lock.source === "feishu" ? "按飞书值锁定" : "按计算值锁定"} className={cn("inline-flex items-center gap-0.5 rounded px-0.5 hover:bg-muted", r.diffs.length ? "text-amber-600" : "text-muted-foreground")}>
                          <Lock className="h-3 w-3" />{r.diffs.length || ""}
                        </button>
                      )}
                    </div>
                    {!r.lock && (r.row?.issues.length
                      ? <div className="truncate text-[11px] text-destructive" title={r.row.issues.join("；")}>{r.row.issues[0]}</div>
                      : r.row?.estRate && <div className="text-[11px] text-muted-foreground">汇率估算</div>)}
                  </td>
                </>}
                {cols.map((c, i) => {
                  const f = sub ? c.sub : c.fmt, v = valueOf(r, c, sub), note = sub ? "" : adNote(r, c);
                  return (
                    <td key={c.col} title={[f && exact(v, f), note].filter(Boolean).join("\n") || undefined} className={cn("whitespace-nowrap px-2 py-1 text-right tabular-nums", sub && "border-b", last(i) && "border-r", RED.has(c.col) && (v ?? 0) < 0 && "text-destructive", !sub && note && r.row?.ad.kind !== "飞书月费用" && "underline decoration-dotted underline-offset-2")}>
                      {f ? show(v, f) : ""}
                    </td>
                  );
                })}
              </tr>
            )))}
            {!rows.length && <tr><td colSpan={cols.length + 2} className="py-10 text-center text-muted-foreground">没有数据</td></tr>}
            <PadRows n={(per - Math.max(1, shown.length)) * 2} cols={cols.length + 2} h={rowHeight} />
          </tbody>
        </table>
      </div>
      <div className="sticky bottom-0 z-10 flex justify-end bg-background py-2"><PageNav page={p} pages={pages} onPage={setPage} /></div>
    </div>
  );
}
