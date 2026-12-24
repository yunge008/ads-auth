// 会影响数字、需要人处理的项目：缺成本 SKU、待核验调整、飞书缺仓库列、缺汇率
import * as React from "react";
import { PadRows } from "@/components/PagedTable";
import { PageNav } from "@/components/PageNav";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import type { PanelIssues } from "@/lib/fin-panel/compute";
import { missingFees } from "@/lib/fin-panel/fees";
import type { Row, SiteParam } from "@/lib/fin-panel/types";
import { missingWarehouses, type Layout } from "@/lib/fin-panel/writeback";
import { amt } from "./columns";
import type { Pending } from "@/lib/fin-panel.server";

type Item = { type: string; ym: string; site: string; what: string; amount: string; effect: string };
const nf = (v: number, d = 0) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

export function ChecksTable({ rows, sites, issues, pending, layout, layoutError, params }: {
  rows: Row[]; sites: string[]; issues: PanelIssues; pending: Pending[]; layout: Layout; layoutError: string; params: Record<string, SiteParam>;
}) {
  const { wrapRef, pageSize, rowHeight } = useFitPageSize({ fallbackRow: 34, pager: 76 });
  const [page, setPage] = React.useState(0);
  const items = React.useMemo(() => {
    const on = (s: string) => !sites.length || sites.includes(s);
    const out: Item[] = [];
    if (layoutError) out.push({ type: "飞书布局", ym: "", site: "", what: layoutError, amount: "", effect: "回写会停止" });
    for (const s of new Set(rows.filter((r) => !(r.rate > 0)).map((r) => r.country))) out.push({ type: "缺汇率", ym: "", site: s, what: "飞书「默认配置表」没有该站点汇率", amount: "", effect: "USD 金额全为 0" });
    for (const m of missingFees(rows, Date.now())) {
      const ad = rows.find((r) => r.ym === m.ym && r.country === m.site)?.adCost;
      const est = m.fee === "广告费" && ad != null;
      out.push({ type: `缺${m.fee}`, ym: m.ym, site: m.site, what: `飞书${m.fee === "广告费" ? "「广告费」" : "「其他费用」"}没填`, amount: est ? `${amt(ad)} USD` : "", effect: `${est ? "暂用 BC 接口花费" : "没扣，毛利偏高"}；回写要确认` });
    }
    for (const w of missingWarehouses(rows, layout, params)) out.push({ type: "缺仓库列", ym: w.ym, site: w.country, what: w.wh, amount: `${nf(w.units)} 件`, effect: "回写会停止" });
    for (const p of pending) if (p.rows && on(p.site)) out.push({ type: "调整未归月", ym: "", site: p.site, what: `${p.rows} 条调整引用的订单不在库里（多为 2026-08 之前）`, amount: `+${amt(p.pos)} / ${amt(p.neg)} 本币`, effect: "不计入任何月份" });
    const sku = (l: PanelIssues["missingSku"], type: string, effect: string) => {
      for (const x of [...l].sort((a, b) => b.units - a.units)) if (on(x.country)) out.push({ type, ym: x.ym, site: x.country, what: `${x.sellerSku || "无商家SKU"} · ${x.skuId}`, amount: `${nf(x.units)} 件`, effect });
    };
    sku(issues.missingSku, "SKU 未匹配", "成本按 AR000");
    sku(issues.zeroCost, "SKU 成本为 0", "产品成本少计");
    for (const s of issues.blankCost) out.push({ type: "成本待填", ym: "", site: "", what: `商品信息表 ${s}`, amount: "", effect: "按未登记处理" });
    return out;
  }, [rows, sites, issues, pending, layout, layoutError, params]);
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  const p = Math.min(page, pages - 1);
  return (
    <div>
      <div ref={wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left">{["类型", "月份", "站点", "对象", "数量 / 金额", "影响"].map((h) => <th key={h} scope="col" className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {items.slice(p * pageSize, (p + 1) * pageSize).map((x, i) => (
              <tr key={i} data-row className="border-b hover:bg-muted/40">
                <td className="whitespace-nowrap px-3 py-1.5">{x.type}</td><td className="whitespace-nowrap px-3 py-1.5 tabular-nums">{x.ym}</td><td className="whitespace-nowrap px-3 py-1.5">{x.site}</td>
                <td className="break-all px-3 py-1.5">{x.what}</td><td className="whitespace-nowrap px-3 py-1.5 tabular-nums">{x.amount}</td><td className="whitespace-nowrap px-3 py-1.5">{x.effect}</td>
              </tr>
            ))}
            {!items.length && <tr><td colSpan={6} className="py-10 text-center text-muted-foreground">没有待核对项</td></tr>}
            <PadRows n={pageSize - Math.max(1, items.slice(p * pageSize, (p + 1) * pageSize).length)} cols={6} h={rowHeight} />
          </tbody>
        </table>
      </div>
      <div className="sticky bottom-0 z-10 flex justify-end bg-background py-2"><PageNav page={p} pages={pages} onPage={setPage} /></div>
    </div>
  );
}
