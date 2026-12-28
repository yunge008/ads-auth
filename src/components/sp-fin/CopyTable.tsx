// 复制用汇总：全年至今 + 逐月，格式同 skill 的「复制用汇总」sheet
import * as React from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { COPY_FMT, COPY_HEAD, copyRows, copyText, exact, show, type ViewRow } from "@/lib/sp-fin/columns";
import { cn } from "@/lib/utils";

export function CopyTable({ rows }: { rows: ViewRow[] }) {
  const years = React.useMemo(() => [...new Set(rows.map((r) => r.ym.slice(0, 4)))].sort().reverse(), [rows]);
  const [year, setYear] = React.useState("");
  const y = years.includes(year) ? year : (years[0] ?? "");
  const list = React.useMemo(() => copyRows(rows, y), [rows, y]);
  const pg = usePagedRows(list, { fallbackRow: 32, pager: 76, reset: [y] });
  return (
    <div>
      <div className="mb-2 flex justify-end gap-2">
        <Select value={y} onValueChange={setYear}><SelectTrigger className="h-8 w-24" aria-label="年份"><SelectValue /></SelectTrigger><SelectContent>{years.map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}</SelectContent></Select>
        <Button size="sm" className="h-8" disabled={!list.length} onClick={() => navigator.clipboard.writeText(copyText(list)).then(() => toast.success(`已复制 ${list.length} 行`), () => toast.error("复制失败，浏览器没有给剪贴板权限"))}><Copy className="mr-1 h-4 w-4" />复制</Button>
      </div>
      <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-sm">
          <thead>
            <tr><th colSpan={3} /><th scope="colgroup" colSpan={4} className="border-l bg-amber-50 px-3 py-1 text-left font-medium dark:bg-amber-950">财务数据</th><th scope="colgroup" colSpan={7} className="border-l bg-blue-50 px-3 py-1 text-left font-medium dark:bg-blue-950">订单数据</th></tr>
            <tr className="border-b">{COPY_HEAD.map((h, i) => <th key={i} scope="col" className={cn("px-3 py-2 font-medium", i < 3 ? "text-left" : "text-right", (i === 3 || i === 7) && "border-l")}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {pg.rows.map((r) => (
              <tr key={r.label + r.site} data-row className={cn("border-b", r.ytd ? "bg-muted/50 font-medium" : "hover:bg-muted/40")}>
                <td className="px-3 py-1.5 tabular-nums">{r.label}</td><td className="px-3 py-1.5">SP</td><td className="px-3 py-1.5">{r.site}</td>
                {r.v.map((v, i) => <td key={i} title={exact(v, COPY_FMT[i])} className={cn("px-3 py-1.5 text-right tabular-nums", (i === 0 || i === 4) && "border-l", (i === 1 || i === 5) && (v ?? 0) < 0 && "text-destructive")}>{show(v, COPY_FMT[i])}</td>)}
              </tr>
            ))}
            {!list.length && <tr><td colSpan={14} className="py-10 text-center text-muted-foreground">没有数据</td></tr>}
            <PadRows n={pg.pad} cols={14} h={pg.padH} />
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} />
    </div>
  );
}
