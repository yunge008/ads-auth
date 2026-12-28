// 归因结果同事表的 3 列：样品成本 / 占 GMV / 预估毛利（仅管理员）。悬停、聚焦、点按预估毛利看分项
import * as React from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { fmtInt, fmtMoney } from "@/lib/format";
import { netOf, type MarginSum } from "@/lib/attr-margin-view";

const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : "—");

export function MarginCells({ m, gmv, name, pending }: { m: MarginSum | null; gmv: number; name: string; /** 还没有数时显示的状态：读取中 / 计算中 */ pending?: string }) {
  const [open, setOpen] = React.useState(false);
  const net = m ? netOf(m) : null;
  if (!m || net == null) {
    const v = pending || "—";
    return <><td className="text-right text-muted-foreground">{v}</td><td className="text-right text-muted-foreground">—</td><td className="text-right text-muted-foreground">{v}</td></>;
  }
  const lines: [string, number][] = [["商品毛利", m.goods!], ["广告费", -m.ad], ["样品成本", -m.sample], ["仓储费", -m.storage], ["税筹", -m.tax]];
  return (
    <>
      <td className="text-right">{m.sample ? fmtMoney(m.sample) : "—"}</td>
      <td className="text-right">{m.sample ? pct(m.sample, gmv) : "—"}</td>
      <td className={`text-right font-semibold ${net < 0 ? "text-destructive" : ""}`}>
        <Tooltip open={open} onOpenChange={setOpen}>
          <TooltipTrigger asChild>
            <button type="button" aria-label={`${name} 预估毛利 ${fmtMoney(net)}，看分项`} className="tabular-nums" onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}>{fmtMoney(net)}</button>
          </TooltipTrigger>
          <TooltipContent className="text-xs">
            <table className="tabular-nums [&_td]:py-0.5 [&_td+td]:pl-4 [&_td+td]:text-right">
              <tbody>
                {lines.map(([k, v]) => <tr key={k}><td>{k}</td><td>{fmtMoney(v)}</td></tr>)}
                <tr className="border-t font-semibold"><td>预估毛利</td><td>{fmtMoney(net)}</td></tr>
                <tr><td>占 GMV</td><td>{pct(net, gmv)}</td></tr>
                {m.sample_orders > 0 && <tr><td>样品</td><td>{fmtInt(m.sample_orders)} 单 · {fmtInt(m.sample_units)} 件</td></tr>}
              </tbody>
            </table>
          </TooltipContent>
        </Tooltip>
      </td>
    </>
  );
}
