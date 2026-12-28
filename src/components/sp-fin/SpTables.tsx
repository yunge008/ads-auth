// 待核对 + 说明
import * as React from "react";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { show, type ViewRow } from "@/lib/sp-fin/columns";
import type { SpPanel } from "@/lib/sp-fin/compute";
import type { SpPayload } from "@/lib/sp-fin.server";

const n0 = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 0 });
type Item = { type: string; ym: string; site: string; what: string; amount: string; effect: string };

export function SpChecks({ rows, panel, data, sites, months }: { rows: ViewRow[]; panel: SpPanel; data: SpPayload; sites: string[]; months: string[] }) {
  const items = React.useMemo(() => {
    const on = (s: string, ym?: string) => (!sites.length || sites.includes(s)) && (!months.length || !ym || months.includes(ym)), out: Item[] = [];
    for (const [s, ym] of data.dirty) if (on(s, ym)) out.push({ type: "待重算", ym, site: s, what: "文件换过，还没算完", amount: "", effect: "数字是换文件之前的" });
    for (const r of rows) {
      if (r.lock && r.diffs.length) out.push({ type: "锁定值不同", ym: r.ym, site: r.site, what: `和重算值有 ${r.diffs.length} 处不同`, amount: "", effect: "页面显示锁定值" });
      if (!r.lock) for (const x of r.row?.issues ?? []) out.push({ type: x.startsWith("广告费") || x === "缺广告费" ? "广告费" : "数据不全", ym: r.ym, site: r.site, what: x, amount: "", effect: x.includes("汇率") ? "该文件金额没折 USD" : x.includes("广告") ? "毛利偏高" : x.includes("没付款") ? "订单侧没计入，财务侧计入了" : "只有订单侧数字" });
    }
    for (const f of panel.files) if (f.first && on(f.b.site, f.b.paydate.slice(0, 7)) && f.b.adjust.length) out.push({ type: "周期没有起点", ym: f.b.paydate.slice(0, 7), site: f.b.site, what: f.b.file, amount: `${n0(f.b.summary.adjust)} 本币`, effect: "调整整笔计入拨款日所在月" });
    for (const b of panel.big) if (on(b.site, b.ym)) out.push({ type: "大额调整", ym: b.ym, site: b.site, what: `${b.paydate} ${b.scene}${b.note ? ` · ${b.note}` : ""}`, amount: `${n0(b.part)} / ${n0(b.amount)} 本币`, effect: `占该月其他调整 ${show(b.share, "pct")}` });
    for (const x of panel.missing) if (on(x.site, x.ym)) out.push({ type: "SKU 没有成本", ym: x.ym, site: x.site, what: `${x.sku || "无 SKU"}${x.how ? ` · ${x.how}` : ""}`, amount: `${n0(x.units)} 件`, effect: "产品成本按 0，毛利偏高" });
    // 口径已定，只列数，排最后
    for (const r of rows) {
      if (r.row?.unsure.orders) out.push({ type: "分不清付款方式", ym: r.ym, site: r.site, what: `${n0(r.row.unsure.orders)} 个取消单没有付款时间，也没有付款方式列`, amount: `${n0(r.row.unsure.v)} 本币`, effect: "按货到付款处理，计入订单GMV" });
    }
    return out;
  }, [rows, panel, data, sites, months]);
  const pg = usePagedRows(items, { fallbackRow: 34, pager: 76, reset: [sites, months] });
  return (
    <div>
      <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left">{["类型", "月份", "站点", "对象", "数量 / 金额", "影响"].map((h) => <th key={h} scope="col" className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>
            {pg.rows.map((x, i) => (
              <tr key={i} data-row className="border-b hover:bg-muted/40">
                <td className="whitespace-nowrap px-3 py-1.5">{x.type}</td><td className="whitespace-nowrap px-3 py-1.5 tabular-nums">{x.ym}</td><td className="px-3 py-1.5">{x.site}</td>
                <td className="max-w-[420px] truncate px-3 py-1.5" title={x.what}>{x.what}</td><td className="whitespace-nowrap px-3 py-1.5 tabular-nums">{x.amount}</td><td className="whitespace-nowrap px-3 py-1.5">{x.effect}</td>
              </tr>
            ))}
            {!items.length && <tr><td colSpan={6} className="py-10 text-center text-muted-foreground">没有待核对项</td></tr>}
            <PadRows n={pg.pad} cols={6} h={pg.padH} />
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} info={`${items.length} 项`} />
    </div>
  );
}

const RULES: [string, string, string][] = [
  ["归月", "按订单创建时间；结算金额归到订单创建月，不按拨款日", "财务表 Income、订单表"],
  ["文件覆盖", "财务表 = 站点 + 文件内拨款日；订单表 = 站点 + 创建月。同键再传替换旧版本，30 天内可恢复。例：PH 2026-11 订单表重传 → 只重算 PH 2026-11", "-"],
  ["生效前核对", "收入 + 花费 + 调整 = 拨款；订单拨款合计 = 收入 + 花费；调整明细合计 = 总调整；各明细列合计 = 订单拨款。差 ≥ 0.02 不能生效", "Summary、Income、Adjustment"],
  ["没付款的单", "已取消或待付款 + 没有付款时间 + 不是货到付款 → 订单量、件数、订单GMV、取消订单都不计。TH 看付款方式列；PH 没有这一列，只去掉系统因没收到付款取消的单", "订单表"],
  ["汇率", "总拨款 ÷ 飞书「SP财务回款」USD；拨款日落在估算汇率区间内用估算值。没拨款明细的月份无汇率", "飞书、结算文件 TAB"],
  ["调整金额", "按结算周期自然日平摊。例：拨款 11-10，上一份 10-31 → 周期 11-01～11-10 共 10 天，全部计入 11 月", "Adjustment"],
  ["不进结算周期", "专项拨款等不参与「上一份拨款日」的推算，它自己的调整计入拨款日当月", "结算文件 TAB"],
  ["广告费", "整月每天都有日费用 → 日费用合计；否则飞书月费用；都没有 → 已有天数，标「不全」", "日广告费上传、飞书"],
  ["成本", "已结算且已发货件数 ×（产品 + 包装 + 操作 0.5 RMB）+ Full / 3PF 件数 × 海外仓（PH 1.2、TH 1.15 RMB）；RMB/USD = 1 ÷ 0.147928994", "飞书商品信息表"],
  ["SKU 匹配", "整串 → 拆组合 → 去尾码 → 款号；去尾 -K / -2K 算刻字；组合里没写包装加 1 个 B2", "飞书商品信息表"],
  ["在途估算", "没结算且没取消的订单：订单表费用按已结算订单的比例校准，再减商品成本", "订单表 × 已结算费率"],
  ["主行 / 副行", "主行 = 金额、数量；副行 = 占比。订单GMV、毛利的副行 = 去掉发货前取消、退款、发货后取消未结算", "同飞书「月度汇总」"],
  ["锁定", "锁定后显示锁定值；源文件或成本变了只列差异，管理员点更新才改", "-"],
  ["保留多久", "月汇总和文件记录一直保留；订单、结算明细留当月 + 前 6 个月，每月 10 日 07:55 清理。清理后改汇率、成本、广告费仍会重算，但该月订单表不能再换", "-"],
  ["更新", "传文件后立即重算；飞书的成本、回款、广告费每天 06:40 同步，点刷新立即读", "-"],
];
export function SpLogic() {
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-sm">
        <thead><tr className="border-b text-left">{["项目", "口径", "来源"].map((h) => <th key={h} scope="col" className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>{RULES.map((r) => <tr key={r[0]} className="border-b last:border-0"><th scope="row" className="whitespace-nowrap px-3 py-2 text-left align-top font-medium">{r[0]}</th><td className="px-3 py-2">{r[1]}</td><td className="px-3 py-2 text-muted-foreground">{r[2]}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
