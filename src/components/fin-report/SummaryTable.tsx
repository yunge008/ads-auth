import * as React from "react";
import { PadRows } from "@/components/PagedTable";
import { PageNav } from "@/components/PageNav";
import { Help } from "@/components/reviews/shared";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { MISSING } from "@/lib/fin-panel/fees";
import { isSettled } from "@/lib/fin-panel/forecast";
import type { Line } from "@/lib/fin-panel/total";
import type { Row } from "@/lib/fin-panel/types";
import { cn } from "@/lib/utils";
import { aggOf, sumAgg, summaryColumns, type Agg, type Col } from "./columns";
import { SettleHead, SettleRate } from "./SettleRate";

const GROUPS: Record<Col["group"], { label: string; bg: string }> = {
  1: { label: "财务表", bg: "bg-blue-50 dark:bg-blue-950" },
  2: { label: "订单表", bg: "bg-emerald-50 dark:bg-emerald-950" },
  3: { label: "财务表 × 飞书成本", bg: "bg-violet-50 dark:bg-violet-950" },
};
const RATE = "sticky left-0 z-10 w-[78px] min-w-[78px] border-r bg-background";
const SITE = "sticky left-[78px] z-10 w-[72px] min-w-[72px] bg-background";
const MONTH = "sticky left-[150px] z-10 w-[76px] min-w-[76px] border-r bg-background";

/** refRows：参照月各站点行，算预估毛利用；没有未结算月份时为空。daily：按日表，Line.ym = 日期 */
export function SummaryTable({ lines, refRows, daily = false }: { lines: Line[]; refRows: Row[]; daily?: boolean }) {
  const { wrapRef, pageSize, rowHeight } = useFitPageSize({ fallbackRow: 42, pager: 96 });
  const [page, setPage] = React.useState(0);
  const aggs = React.useMemo(() => {
    const now = Date.now();
    const ref = new Map(refRows.map((r) => [r.country, r]));
    return lines.flatMap((l) => {
      const a = sumAgg(l.rows.map((r) => aggOf(r, isSettled(l.ym.slice(0, 7), now) ? undefined : ref.get(r.country))));
      return a ? [{ l, a }] : [];
    });
  }, [lines, refRows]);
  // 有站点行时合计只加站点行，避免和总计行重复相加
  const parts = React.useMemo(() => { const s = aggs.filter((x) => !x.l.total); return s.length ? s : aggs; }, [aggs]);
  const total = React.useMemo(() => sumAgg(parts.map((x) => x.a)), [parts]);
  const cols = React.useMemo(() => {
    const w = new Map<string, number>();
    for (const x of parts) for (const [k, u] of Object.entries(x.a.byWh)) if (u) w.set(k, (w.get(k) ?? 0) + u);
    return summaryColumns([...w].sort((a, b) => b[1] - a[1]).map((x) => x[0]), parts.some((x) => x.a.fcast) ? refRows[0]?.ym : undefined, daily);
  }, [parts, refRows, daily]);
  const pages = Math.max(1, Math.ceil(aggs.length / pageSize));
  const p = Math.min(page, pages - 1);
  const last = (i: number) => i === cols.length - 1 || cols[i].group !== cols[i + 1].group;

  const cells = (a: Agg) => cols.map((c, i) => {
    const miss = !daily && !!c.miss && a.miss.includes(c.miss);
    return (
      <td key={c.key} className={cn("px-2 py-1 text-right tabular-nums", last(i) && "border-r")}>
        <div title={c.full?.(a)} className={c.bad?.(a) ? "text-destructive" : undefined}>{c.main(a)}</div>
        {miss ? <div className="text-[11px] font-medium text-destructive">{MISSING}</div> : c.sub && <div className="text-[11px] text-muted-foreground">{c.sub(a)}</div>}
      </td>
    );
  });

  return (
    <div>
      <div ref={wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max border-separate border-spacing-0 text-xs [&_td]:border-b [&_tr>th]:border-b">
          <thead>
            <tr>
              <th colSpan={3} className="sticky left-0 z-20 border-r bg-background"><span className="sr-only">{daily ? "结算率、站点与日期" : "结算率、站点与月份"}</span></th>
              {([1, 2, 3] as const).map((g) => (
                <th key={g} scope="colgroup" colSpan={cols.filter((c) => c.group === g).length} className={cn("border-r px-2 py-1 text-left font-medium", GROUPS[g].bg)}>{GROUPS[g].label}</th>
              ))}
            </tr>
            <tr className="text-muted-foreground">
              <th scope="col" className={cn(RATE, "z-20 whitespace-nowrap px-2 text-right font-medium")}><SettleHead /></th>
              <th scope="col" className={cn(SITE, "z-20 px-2 text-left font-medium")}>站点</th>
              <th scope="col" className={cn(MONTH, "z-20 px-2 text-left font-medium")}>{daily ? "日期" : "月份"}</th>
              {cols.map((c, i) => (
                <th key={c.key} scope="col" className={cn("max-w-[130px] whitespace-normal px-2 py-1.5 text-right align-bottom font-medium leading-tight", last(i) && "border-r")}>
                  <span className="text-foreground">{c.label}</span>{c.help && <> <Help text={c.help} label={`${c.label}说明`} /></>}
                  <div className="text-[10px] font-normal">{c.unit}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {aggs.slice(p * pageSize, (p + 1) * pageSize).map(({ l, a }) => (
              <tr key={`${l.ym}${l.country}`} data-row className={l.total ? "bg-muted/50 font-medium" : "hover:bg-muted/40"}>
                <td className={cn(RATE, "px-2 text-right", l.total && "bg-muted")}><SettleRate rows={l.rows} /></td>
                <th scope="row" className={cn(SITE, "px-2 text-left font-medium", l.total && "bg-muted")}>{l.country}</th>
                <td className={cn(MONTH, "px-2 tabular-nums", l.total && "bg-muted")}>{daily ? l.ym.slice(5) : l.ym}</td>
                {cells(a)}
              </tr>
            ))}
            {!aggs.length && <tr><td colSpan={cols.length + 3} className="py-10 text-center text-muted-foreground">没有数据</td></tr>}
            <PadRows n={pageSize - Math.max(1, aggs.slice(p * pageSize, (p + 1) * pageSize).length)} cols={cols.length + 3} h={rowHeight} />
          </tbody>
          {total && parts.length > 1 && (
            <tfoot>
              <tr className="font-medium">
                <td className={cn(RATE, "px-2 text-right")}><SettleRate rows={parts.flatMap((x) => x.l.rows)} /></td>
                <th scope="row" className={cn(SITE, "px-2 text-left font-medium")}>合计</th>
                <td className={cn(MONTH, "px-2 tabular-nums")}>{parts.length} 行</td>
                {cells(total)}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <div className="sticky bottom-0 z-10 flex justify-end bg-background py-2"><PageNav page={p} pages={pages} onPage={setPage} /></div>
    </div>
  );
}
