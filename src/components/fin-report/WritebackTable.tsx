// 飞书「汇总数据回写」同布局预览：每个 月份×站点 两行（TTS1 主行、TTS2 副行）
import * as React from "react";
import { PadRows } from "@/components/PagedTable";
import { PageNav } from "@/components/PageNav";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { pairOf, type Line } from "@/lib/fin-panel/total";
import { MISSING, missingCols } from "@/lib/fin-panel/fees";
import type { SiteParam } from "@/lib/fin-panel/types";
import { colName, headersOf, type Cell, type Layout } from "@/lib/fin-panel/writeback";
import { cn } from "@/lib/utils";
import { Help } from "@/components/reviews/shared";
import { amt, nf, unit } from "./columns";
import { NOTE } from "./notes";
import { SettleHead, SettleRate } from "./SettleRate";

/** 主行：比率列 → %；ROI、客单价、件均 → 2 位；件数单数、金额 → 整数（金额小于 1 留 2 位）。副行：件单比、客单价 → 2 位；其余 → % */
function text(c: Cell, i: number, sub: boolean, g3: number): string {
  if (typeof c.v !== "number") return c.v;
  if (i === 39) return c.v.toLocaleString("en-US", { maximumFractionDigits: 4 });
  if (sub) return [29, 35, g3 + 1].includes(i) ? unit(c.v) : `${nf(c.v * 100, 2)}%`;
  if ([7, 26, 36].includes(i)) return `${nf(c.v * 100, 2)}%`;
  return (i >= 28 && i <= 34) || (i >= 40 && i <= g3 + 1) ? nf(c.v, 0) : [9, 27, 35, g3 + 6].includes(i) ? unit(c.v) : amt(c.v);
}
/** 悬停：2 位小数的数值 + 飞书公式 */
const tip = (c: Cell, i: number) => [typeof c.v === "number" && i !== 39 && !Number.isInteger(c.v) && Math.abs(c.v) >= 1 ? nf(c.v, 2) : "", c.f ?? ""].filter(Boolean).join("\n") || undefined;
/** 列号（D = 3）→ 假设与近似 */
const HELP: Record<number, string[]> = { 3: NOTE.fgmv, 6: [...NOTE.fprofit, NOTE.noMonthly], 8: NOTE.ad, 9: NOTE.froi, 11: NOTE.product, 12: NOTE.head, 13: NOTE.overs, 14: NOTE.storage, 15: NOTE.tax, 25: NOTE.oprofit };
const RATE = "sticky left-0 w-[78px] min-w-[78px] border-r text-right";
const LEFT = ["left-[78px] w-[72px] min-w-[72px]", "left-[150px] w-[64px] min-w-[64px]", "left-[214px] w-[56px] min-w-[56px] border-r"];

export function WritebackTable({ lines, layout, params }: { lines: Line[]; layout: Layout; params: Record<string, SiteParam> }) {
  const { wrapRef, pageSize, rowHeight } = useFitPageSize({ fallbackRow: 26, min: 6 });
  const [page, setPage] = React.useState(0);
  const pairs = React.useMemo(() => lines.map((l) => ({ total: l.total, rows: l.rows, pair: pairOf(l, layout, params, 5) })), [lines, layout, params]);
  const heads = React.useMemo(() => headersOf(layout), [layout]);
  const per = Math.max(3, Math.floor(pageSize / 2));
  const pages = Math.max(1, Math.ceil(pairs.length / per));
  const p = Math.min(page, pages - 1);
  const shown = pairs.slice(p * per, (p + 1) * per);
  const miss = shown.map((x) => missingCols(x));
  return (
    <div>
      <div ref={wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max border-separate border-spacing-0 text-xs">
          <thead>
            <tr>
              <th scope="col" className={cn(RATE, "z-20 whitespace-nowrap border-b bg-background px-2 py-1.5 align-bottom font-medium leading-tight")}><SettleHead /></th>
              {heads.map((h, i) => (
                <th key={i} scope="col" className={cn("max-w-[120px] whitespace-normal border-b px-2 py-1.5 align-bottom font-medium leading-tight", i < 3 ? `sticky z-20 bg-background text-left ${LEFT[i]}` : "text-right")}>
                  <div className="text-[10px] font-normal text-muted-foreground">{colName(i)}</div>{h}{HELP[i] && <> <Help text={HELP[i]} label={`${h}说明`} /></>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.flatMap(({ pair, total, rows }, k) => pair.map((cells, sub) => (
              <tr key={`${p}-${k}-${sub}`} data-row className={cn(sub === 1 && "text-muted-foreground", total && "bg-muted/50", total && !sub && "font-medium")}>
                {!sub && <td rowSpan={2} className={cn(RATE, "z-10 border-b px-2 py-1 align-top", total ? "bg-muted" : "bg-background")}><SettleRate rows={rows} /></td>}
                {cells.map((c, i) => (
                  <td key={i} title={tip(c, i)} className={cn("whitespace-nowrap px-2 py-1 tabular-nums", sub === 1 && "border-b", i < 3 ? `sticky z-10 ${total ? "bg-muted" : "bg-background"} ${LEFT[i]}` : "text-right")}>
                    {sub === 1 && miss[k].has(i) ? <span className="font-medium text-destructive">{MISSING}</span> : text(c, i, sub === 1, layout.g3)}
                  </td>
                ))}
              </tr>
            )))}
            {!pairs.length && <tr><td colSpan={heads.length + 1} className="py-10 text-center text-muted-foreground">没有数据</td></tr>}
            <PadRows n={(per - Math.max(1, shown.length)) * 2} cols={heads.length + 1} h={rowHeight} />
          </tbody>
        </table>
      </div>
      <div className="sticky bottom-0 z-10 flex justify-end bg-background py-2"><PageNav page={p} pages={pages} onPage={setPage} /></div>
    </div>
  );
}
