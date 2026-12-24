// 飞书「全站点汇总YYYY」TK 部分：月份 × 站点，每月总计在最前
import * as React from "react";
import { PadRows } from "@/components/PagedTable";
import { PageNav } from "@/components/PageNav";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { MISSING, missingCols } from "@/lib/fin-panel/fees";
import { TK_HEADERS, tkCells } from "@/lib/fin-panel/tk";
import { tkLine, type Line } from "@/lib/fin-panel/total";
import { cn } from "@/lib/utils";
import { Help } from "@/components/reviews/shared";
import { amt, nf } from "./columns";
import { NOTE } from "./notes";
import { SettleHead, SettleRate } from "./SettleRate";

/** TK_HEADERS 列号 → 假设与近似 */
const HELP: Record<number, string[]> = { 3: NOTE.fgmv, 4: [...NOTE.fprofit, NOTE.noMonthly], 6: NOTE.froi, 8: NOTE.oprofit, 10: NOTE.ad };
const FMT = ["m", "m", "p", "r", "m", "m", "p", "m", "r", "i", "r"] as const;
const text = (v: number, k: (typeof FMT)[number]) => (k === "p" ? `${nf(v * 100, 2)}%` : k === "i" ? nf(v, 0) : k === "m" ? amt(v) : nf(v, 2));

export function TkTable({ lines }: { lines: Line[] }) {
  const { wrapRef, pageSize, rowHeight } = useFitPageSize({ fallbackRow: 32, pager: 76 });
  const [page, setPage] = React.useState(0);
  const list = React.useMemo(() => lines.map((l) => ({ ...tkLine(l), total: l.total, rows: l.rows })), [lines]);
  const pages = Math.max(1, Math.ceil(list.length / pageSize));
  const p = Math.min(page, pages - 1);
  return (
    <div>
      <div ref={wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-sm">
          <thead>
            <tr className="border-b">
              <th scope="col" className="whitespace-nowrap border-r px-3 py-2 text-right font-medium"><SettleHead /></th>
              {TK_HEADERS.map((h, i) => <th key={i} scope="col" className={cn("px-3 py-2 font-medium", i < 3 ? "text-left" : "text-right", (i === 3 || i === 7) && "border-l")}>{h}{HELP[i] && <> <Help text={HELP[i]} label={`${h}说明`} /></>}</th>)}
            </tr>
          </thead>
          <tbody>
            {list.slice(p * pageSize, (p + 1) * pageSize).map((t) => (
              <tr key={t.ym + t.country} data-row className={cn("border-b", t.total ? "bg-muted/50 font-medium" : "hover:bg-muted/40")}>
                <td className="border-r px-3 py-1.5 text-right"><SettleRate rows={t.rows} /></td>
                <td className="px-3 py-1.5 tabular-nums">{t.ym}</td><td className="px-3 py-1.5">TK</td><td className="px-3 py-1.5">{t.country}</td>
                {tkCells(t, 1).map((c, i) => (
                  <td key={i} title={FMT[i] === "m" ? nf(c.v, 2) : undefined} className={cn("px-3 py-1.5 text-right tabular-nums", (i === 0 || i === 4) && "border-l", (i === 1 || i === 5) && c.v < 0 && "text-destructive")}>{text(c.v, FMT[i])}{i === 7 && (missingCols(t).has(8) ? <div className="text-[11px] font-medium text-destructive">{MISSING}</div> : t.adEst && <div className="text-[11px] font-normal text-muted-foreground">预估</div>)}</td>
                ))}
              </tr>
            ))}
            {!list.length && <tr><td colSpan={15} className="py-10 text-center text-muted-foreground">没有数据</td></tr>}
            <PadRows n={pageSize - Math.max(1, list.slice(p * pageSize, (p + 1) * pageSize).length)} cols={15} h={rowHeight} />
          </tbody>
        </table>
      </div>
      <div className="sticky bottom-0 z-10 flex justify-end bg-background py-2"><PageNav page={p} pages={pages} onPage={setPage} /></div>
    </div>
  );
}
