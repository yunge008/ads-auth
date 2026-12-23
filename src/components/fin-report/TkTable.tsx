// 飞书「全站点汇总YYYY」TK 部分：月份 × 站点，每月带小计
import * as React from "react";
import { PageNav } from "@/components/PageNav";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import type { Row } from "@/lib/fin-panel/types";
import { TK_HEADERS, tkCells, tkRowOf, type TkRow } from "@/lib/fin-panel/tk";
import { cn } from "@/lib/utils";
import { nf } from "./columns";

const FMT = ["m", "m", "p", "r", "m", "m", "p", "m", "r", "i", "r"] as const;
const text = (v: number, k: (typeof FMT)[number]) => (k === "p" ? `${nf(v * 100, 2)}%` : k === "i" ? nf(v, 0) : nf(v, 2));

export function TkTable({ rows }: { rows: Row[] }) {
  const { wrapRef, pageSize } = useFitPageSize({ fallbackRow: 32, pager: 76 });
  const [page, setPage] = React.useState(0);
  const list = React.useMemo(() => {
    const out: (TkRow & { sum?: boolean })[] = [];
    const tk = rows.map(tkRowOf);
    for (const ym of [...new Set(tk.map((t) => t.ym))]) {
      const ms = tk.filter((t) => t.ym === ym);
      out.push(...ms);
      const s = { ...ms[0], country: "小计", sum: true };
      for (const k of ["financeGmv", "financeProfit", "orderGmv", "orderProfit", "adCost", "orders", "sample"] as const) s[k] = ms.reduce((a, b) => a + b[k], 0);
      if (ms.length > 1) out.push(s);
    }
    return out;
  }, [rows]);
  const pages = Math.max(1, Math.ceil(list.length / pageSize));
  const p = Math.min(page, pages - 1);
  return (
    <div>
      <div ref={wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-sm">
          <thead>
            <tr className="border-b">
              {TK_HEADERS.map((h, i) => <th key={i} scope="col" className={cn("px-3 py-2 font-medium", i < 3 ? "text-left" : "text-right", (i === 3 || i === 7) && "border-l")}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {list.slice(p * pageSize, (p + 1) * pageSize).map((t) => (
              <tr key={t.ym + t.country} data-row className={cn("border-b", t.sum ? "bg-muted/50 font-medium" : "hover:bg-muted/40")}>
                <td className="px-3 py-1.5 tabular-nums">{t.ym}</td><td className="px-3 py-1.5">TK</td><td className="px-3 py-1.5">{t.country}</td>
                {tkCells(t, 1).map((c, i) => (
                  <td key={i} className={cn("px-3 py-1.5 text-right tabular-nums", (i === 0 || i === 4) && "border-l", (i === 1 || i === 5) && c.v < 0 && "text-destructive")}>{text(c.v, FMT[i])}</td>
                ))}
              </tr>
            ))}
            {!list.length && <tr><td colSpan={14} className="py-10 text-center text-muted-foreground">没有数据</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="sticky bottom-0 z-10 flex justify-end bg-background py-2"><PageNav page={p} pages={pages} onPage={setPage} /></div>
    </div>
  );
}
