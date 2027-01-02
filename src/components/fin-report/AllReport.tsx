// 营收利润表「全部」：TK 接口数据 + SP 数据合成一张表，列同飞书「全站点汇总」
import * as React from "react";
import { Download, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { ABOVE_MASK, PageLoading } from "@/components/Loading";
import { MultiSelect } from "@/components/MultiSelect";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { Help } from "@/components/reviews/shared";
import { Button } from "@/components/ui/button";
import { MERGE_FMT, MERGE_HEAD, MERGE_PLATFORMS, mergeCells, mergeLines, spItem, tkItem } from "@/lib/fin-merge";
import { computePanel, sortCountry } from "@/lib/fin-panel/compute";
import { SETTLED_ENOUGH, settleText } from "@/lib/fin-panel/settle";
import { useFinPanel } from "@/lib/finPanelStore";
import { useSpPanel } from "@/lib/spFinApi";
import { viewRows } from "@/lib/sp-fin/columns";
import { computeSp } from "@/lib/sp-fin/compute";
import { costMap, type CostMap } from "@/lib/sp-fin/skumap";
import { cn } from "@/lib/utils";
import { amt, nf } from "./columns";
import { exportAll } from "./exportAll";

const HELP: Record<number, string[]> = {
  3: ["只含已结算订单，结算率越低越偏小"],
  4: ["回款 − 商品成本 − 仓储费 − 税筹 − 广告费", "TK 另加广告费 4.5% 返点"],
  7: ["含取消、退款，不含没付款的单"],
  8: ["TK、SP 都去掉取消、退款后算", "TK：取消、退货按单数比率折算", "SP：按实际取消、退款金额，即月度汇总「订单毛利额」副行"],
  10: ["TK：飞书「广告费」；预估 = 没登记，暂用 BC 接口花费", "SP：整月有日费用用日费用，否则飞书月费用"],
  13: ["订单GMV ÷ 订单量", "TK 去掉样品单；SP 分不出样品单"],
};
const text = (v: number | null, k: (typeof MERGE_FMT)[number]) => (v == null ? "-" : k === "p" ? `${nf(v * 100, 2)}%` : k === "i" ? nf(v, 0) : k === "m" ? amt(v) : nf(v, 2));

export function AllReport({ platform }: { platform: React.ReactNode }) {
  const [ver, setVer] = React.useState(0);
  const [months, setMonths] = React.useState<string[]>([]);
  const [plats, setPlats] = React.useState<string[]>([]);
  const [sites, setSites] = React.useState<string[]>([]);
  const tk = useFinPanel(months, ver), sp = useSpPanel(ver, true);

  const tkRows = React.useMemo(() => {
    if (!tk.data) return [];
    try { return computePanel(tk.data.facts, tk.data.tables, tk.data.adBc).rows.map((r) => tkItem(r)); } catch (e) { return (e as Error).message; }
  }, [tk.data]);
  const spRows = React.useMemo(() => {
    if (!sp.data) return [];
    const cost = costMap(sp.data.products);
    const frozen = new Map<string, CostMap>(sp.data.locks.filter((l) => l.costs).map((l) => [`${l.site}|${l.ym}`, new Map([...cost, ...Object.entries(l.costs!)])]));
    return viewRows(computeSp({ ...sp.data, cost, frozen }), sp.data.locks).map(spItem);
  }, [sp.data]);

  const shown = React.useMemo(() => (months.length ? months : [...new Set((tk.data?.facts ?? []).map((f) => f.ym))].sort()), [months, tk.data]);
  const allMonths = React.useMemo(() => [...new Set([...(tk.data?.months ?? []), ...spRows.map((r) => r.ym)])].sort().reverse(), [tk.data, spRows]);
  const items = React.useMemo(() => [...(typeof tkRows === "string" ? [] : tkRows), ...spRows], [tkRows, spRows]);
  const allSites = React.useMemo(() => [...new Set(items.map((x) => x.site))].sort(sortCountry), [items]);
  const lines = React.useMemo(
    () => mergeLines(items.filter((x) => (!plats.length || plats.includes(x.platform)) && (!sites.length || sites.includes(x.site))), shown),
    [items, plats, sites, shown],
  );
  const pg = usePagedRows(lines, { fallbackRow: 32, pager: 76, reset: [shown.join(), plats.join(), sites.join()] });
  const masked = tk.masked || sp.masked, err = tk.err || sp.err || (typeof tkRows === "string" ? tkRows : "");
  const name = shown.length > 1 ? `${shown[0]}-${shown[shown.length - 1]}` : shown[0] ?? "";

  return (
    <>
      <PageLoading show={masked} error={err} onRetry={() => setVer((v) => v + 1)} />
      <div className={`mb-3 flex flex-wrap items-center gap-2 ${ABOVE_MASK}`}>
        {platform}
        <div role="group" aria-label="筛选" className="ml-auto flex flex-wrap items-center gap-2">
          {tk.updating && <span role="status" className="text-xs text-muted-foreground">更新中…</span>}
          <MultiSelect label="月份" hideLabel options={allMonths} value={shown} onChange={(v) => setMonths([...v].sort())} />
          <MultiSelect label="平台" hideLabel options={MERGE_PLATFORMS} value={plats} onChange={setPlats} />
          <MultiSelect label="站点" hideLabel options={allSites} value={sites} onChange={setSites} />
          <Button size="sm" variant="outline" className="h-8" disabled={masked} onClick={() => setVer((v) => v + 1)} aria-label="重新读取"><RotateCw className={cn("h-4 w-4", tk.updating && "animate-spin motion-reduce:animate-none")} /></Button>
          <Button size="sm" className="h-8" disabled={masked || tk.updating || !!err || !lines.length} onClick={() => exportAll(lines, name).catch((e: Error) => toast.error(`导出失败：${e.message}`))}><Download className="mr-1 h-4 w-4" />导出</Button>
        </div>
      </div>
      <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-[13px]">
          <thead>
            <tr className="border-b">
              {MERGE_HEAD.map((h, i) => <th key={h} scope="col" className={cn("whitespace-nowrap px-2.5 py-2 font-medium", i < 3 ? "text-left" : "text-right", (i === 3 || i === 7) && "border-l")}>{h}{HELP[i] && <> <Help text={HELP[i]} label={`${h}说明`} /></>}</th>)}
              <th scope="col" className="whitespace-nowrap border-l px-2.5 py-2 text-right font-medium">结算率 <Help label="结算率说明" text={["已结算订单 ÷（订单 − 发货前取消）", "≥ 99% 标绿", "不导出"]} /></th>
            </tr>
          </thead>
          <tbody>
            {pg.rows.map((l) => {
              const rate = l.sums?.base ? l.sums.settled / l.sums.base : undefined;
              return (
                <tr key={`${l.period}|${l.platform}|${l.site}`} data-row className={cn("border-b", l.kind === "total" ? "bg-muted font-semibold" : l.kind === "platform" ? "bg-muted/50 font-medium" : "hover:bg-muted/40")}>
                  <td className="whitespace-nowrap px-2 py-1.5 tabular-nums">{l.period}</td><td className="px-2 py-1.5">{l.platform}</td><td className="whitespace-nowrap px-2 py-1.5">{l.site}</td>
                  {(l.sums ? mergeCells(l.sums) : MERGE_FMT.map(() => ({ v: null }))).map((c, i) => (
                    <td key={i} title={c.v != null && MERGE_FMT[i] === "m" ? nf(c.v, 2) : undefined} className={cn("whitespace-nowrap px-2 py-1.5 text-right tabular-nums", (i === 0 || i === 4) && "border-l", (i === 1 || i === 5) && (c.v ?? 0) < 0 && "text-destructive")}>
                      {i === 7 && l.adNote && <span className={cn("mr-1 text-[11px]", l.adNote === "预估" ? "text-muted-foreground" : "text-destructive")}>{l.adNote}</span>}{text(c.v, MERGE_FMT[i])}
                    </td>
                  ))}
                  <td className={cn("border-l px-2 py-1.5 text-right tabular-nums", rate != null && rate >= SETTLED_ENOUGH && "text-emerald-600 dark:text-emerald-400")}>{settleText(rate)}</td>
                </tr>
              );
            })}
            {!lines.length && <tr><td colSpan={15} className="py-10 text-center text-muted-foreground">没有数据</td></tr>}
            <PadRows n={pg.pad} cols={15} h={pg.padH} />
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} />
    </>
  );
}
