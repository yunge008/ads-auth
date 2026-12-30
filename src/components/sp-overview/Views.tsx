// Shopee 概览原型的各 TAB（示例数据，见 lib/sp-api-demo.ts）。界面英文：截图交 Shopee Open Platform 审核。
import * as React from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { Help } from "@/components/reviews/shared";
import { Card, CardContent } from "@/components/ui/card";
import {
  adBalance, adDays, campaigns, CURRENCY, ENDPOINTS, fees, profit, SOURCE_LABEL,
  type DemoOrder, type MonthRow, type OrderStatus, type Site, type Source,
} from "@/lib/sp-api-demo";
import { cn } from "@/lib/utils";

const usd = (v: number, d = 0) => `${v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const num = (v: number) => Math.round(v).toLocaleString("en-US");
const loc = (v: number) => `${v < 0 ? "−" : ""}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (v: number) => (Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : "—");
const x2 = (v: number) => (Number.isFinite(v) ? `${v.toFixed(2)}x` : "—");

const TONE: Record<Source | "profit", string> = {
  order: "bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200",
  payment: "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  ads: "bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
  product: "bg-violet-50 text-violet-800 dark:bg-violet-950 dark:text-violet-200",
  profit: "bg-violet-50 text-violet-800 dark:bg-violet-950 dark:text-violet-200",
};
export function SourceTag({ s, className }: { s: Source; className?: string }) {
  return <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium leading-none", TONE[s], className)}>{SOURCE_LABEL[s]}</span>;
}

function Kpi({ label, value, sub, source, help }: { label: string; value: string; sub?: string; source: Source; help?: string[] }) {
  return (
    <Card>
      <CardContent className="grid gap-1 p-4">
        <div className="flex items-center gap-1 text-xs text-muted-foreground">{label}{help && <Help text={help} label={`${label} definition`} />}<SourceTag s={source} className="ml-auto" /></div>
        <div className="text-2xl font-semibold tabular-nums">{value}</div>
        {sub && <div className="text-xs text-muted-foreground tabular-nums">{sub}</div>}
      </CardContent>
    </Card>
  );
}

const HELP = {
  escrow: ["Escrow amount from Payment API", "= buyer payment − commission − service fee − transaction fee − shipping", "Unreleased orders use Shopee's estimated escrow"],
  released: ["Released orders ÷ non-cancelled orders"],
  profit: ["Settlement − product cost − ad spend", "Product cost = SKU × internal unit cost"],
  margin: ["Gross profit ÷ order GMV"],
  roas: ["Ad GMV ÷ ad spend"],
  cancel: ["Cancelled orders ÷ all orders"],
  ret: ["Return / refund orders ÷ all orders"],
};

/** 概览：6 个指标卡 + 月度图 + 站点×月汇总表 */
export function OverviewTab({ total, rows, months, byMonth }: { total: MonthRow; rows: MonthRow[]; months: string[]; byMonth: MonthRow[] }) {
  const gp = profit(total);
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Order GMV" value={usd(total.gmv)} sub={`${num(total.orders)} orders · ${num(total.units)} units`} source="order" />
        <Kpi label="Cancel / return" value={`${pct(total.cancelled / total.orders)} / ${pct(total.returned / total.orders)}`} sub={`${num(total.cancelled)} cancelled · ${num(total.returned)} returned`} source="order" />
        <Kpi label="Settlement" value={usd(total.escrow)} sub={`${pct(total.released / Math.max(1, total.orders - total.cancelled))} released`} source="payment" help={HELP.escrow} />
        <Kpi label="Platform fees" value={usd(fees(total))} sub={`${pct(-fees(total) / total.gmv)} of GMV`} source="payment" />
        <Kpi label="Ad spend" value={usd(total.adSpend)} sub={`ROAS ${x2(total.adGmv / total.adSpend)}`} source="ads" help={HELP.roas} />
        <Kpi label="Gross profit" value={usd(gp)} sub={`${pct(gp / total.gmv)} margin`} source="product" help={HELP.profit} />
      </div>
      {months.length > 1 && <MonthChart rows={byMonth} />}
      <SummaryTable rows={rows} />
    </div>
  );
}

const tick = { fontSize: 12, fill: "var(--muted-foreground)" };
function MonthChart({ rows }: { rows: MonthRow[] }) {
  const data = rows.map((r) => ({ ym: r.ym, gmv: r.gmv, ad: r.adSpend, margin: profit(r) / r.gmv }));
  return (
    <Card>
      <CardContent className="p-4">
        <div role="img" aria-label="Order GMV, ad spend and gross margin by month" className="h-[240px]">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis dataKey="ym" tick={tick} tickLine={false} axisLine={false} />
              <YAxis yAxisId="l" width={56} tick={tick} tickLine={false} axisLine={false} tickFormatter={(v) => `$${+(Number(v) / 1000).toFixed(0)}k`} />
              <YAxis yAxisId="r" orientation="right" width={44} domain={[0, 0.6]} tick={tick} tickLine={false} axisLine={false} tickFormatter={(v) => `${Math.round(Number(v) * 100)}%`} />
              <RTooltip formatter={(v: number, k: string) => (k === "Gross margin" ? pct(v) : usd(v))} contentStyle={{ fontSize: 12 }} />
              <Bar yAxisId="l" dataKey="gmv" name="Order GMV" fill="#2563eb" fillOpacity={0.75} maxBarSize={36} radius={[2, 2, 0, 0]} isAnimationActive={false} />
              <Bar yAxisId="l" dataKey="ad" name="Ad spend" fill="#d97706" fillOpacity={0.75} maxBarSize={36} radius={[2, 2, 0, 0]} isAnimationActive={false} />
              <Line yAxisId="r" dataKey="margin" name="Gross margin" stroke="#7c3aed" strokeWidth={2} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div className="mt-1 flex gap-4 text-xs text-muted-foreground" aria-hidden>
          <span className="inline-flex items-center gap-1.5"><i className="h-3 w-2.5 rounded-sm bg-blue-600/75" />Order GMV</span>
          <span className="inline-flex items-center gap-1.5"><i className="h-3 w-2.5 rounded-sm bg-amber-600/75" />Ad spend</span>
          <span className="inline-flex items-center gap-1.5"><i className="h-[3px] w-4 rounded bg-violet-600" />Gross margin</span>
        </div>
      </CardContent>
    </Card>
  );
}

type Col = { key: string; label: string; v: (r: MonthRow) => string; help?: string[] };
const GROUPS: { source: Source; label: string; cols: Col[] }[] = [
  { source: "order", label: "Orders", cols: [
    { key: "orders", label: "Orders", v: (r) => num(r.orders) },
    { key: "units", label: "Units", v: (r) => num(r.units) },
    { key: "gmv", label: "Order GMV", v: (r) => usd(r.gmv) },
    { key: "cancel", label: "Cancel", v: (r) => pct(r.cancelled / r.orders), help: HELP.cancel },
    { key: "ret", label: "Return", v: (r) => pct(r.returned / r.orders), help: HELP.ret },
  ] },
  { source: "payment", label: "Settlement", cols: [
    { key: "escrow", label: "Settlement", v: (r) => usd(r.escrow), help: HELP.escrow },
    { key: "released", label: "Released", v: (r) => pct(r.released / Math.max(1, r.orders - r.cancelled)), help: HELP.released },
    { key: "commission", label: "Commission", v: (r) => usd(r.commission) },
    { key: "service", label: "Service fee", v: (r) => usd(r.service) },
    { key: "transaction", label: "Transaction fee", v: (r) => usd(r.transaction) },
    { key: "shipping", label: "Shipping", v: (r) => usd(r.shipping) },
    { key: "refund", label: "Refunds", v: (r) => usd(r.refund) },
  ] },
  { source: "ads", label: "Advertising", cols: [
    { key: "ad", label: "Ad spend", v: (r) => usd(r.adSpend) },
    { key: "adgmv", label: "Ad GMV", v: (r) => usd(r.adGmv) },
    { key: "roas", label: "ROAS", v: (r) => x2(r.adGmv / r.adSpend), help: HELP.roas },
  ] },
  { source: "product", label: "Profit", cols: [
    { key: "cost", label: "Product cost", v: (r) => usd(r.cost) },
    { key: "gp", label: "Gross profit", v: (r) => usd(profit(r)), help: HELP.profit },
    { key: "margin", label: "Margin", v: (r) => pct(profit(r) / r.gmv), help: HELP.margin },
  ] },
];

export function SummaryTable({ rows }: { rows: MonthRow[] }) {
  const all = GROUPS.flatMap((g) => g.cols.map((c, i) => ({ ...c, end: i === g.cols.length - 1 })));
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full min-w-max border-separate border-spacing-0 text-xs [&_th]:border-b [&_td]:border-b">
        <thead>
          <tr>
            <th colSpan={2} className="sticky left-0 z-10 border-r bg-background"><span className="sr-only">Site and month</span></th>
            {GROUPS.map((g) => (
              <th key={g.label} scope="colgroup" colSpan={g.cols.length} className={cn("border-r px-2 py-1.5 text-left font-medium", TONE[g.source])}>
                {g.label} <span className="font-normal opacity-70">· {SOURCE_LABEL[g.source]}</span>
              </th>
            ))}
          </tr>
          <tr className="text-muted-foreground">
            <th scope="col" className="sticky left-0 z-10 w-12 bg-background px-2 py-1.5 text-left font-medium">Site</th>
            <th scope="col" className="sticky left-12 z-10 border-r bg-background px-2 py-1.5 text-left font-medium">Month</th>
            {all.map((c) => (
              <th key={c.key} scope="col" className={cn("whitespace-nowrap px-2 py-1.5 text-right font-medium", c.end && "border-r")}>
                {c.label}{c.help && <> <Help text={c.help} label={`${c.label} definition`} /></>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const tot = r.site === ("All" as Site);
            return (
              <tr key={`${r.site}${r.ym}`} className={cn("tabular-nums hover:bg-muted/40", tot && "font-semibold")}>
                <th scope="row" className="sticky left-0 bg-background px-2 py-1.5 text-left font-medium">{r.site}</th>
                <td className="sticky left-12 border-r bg-background px-2 py-1.5">{r.ym}</td>
                {all.map((c) => <td key={c.key} className={cn("whitespace-nowrap px-2 py-1.5 text-right", c.end && "border-r")}>{c.v(r)}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const STATUS_TONE: Record<OrderStatus, string> = {
  COMPLETED: "text-emerald-700 dark:text-emerald-300",
  SHIPPED: "text-blue-700 dark:text-blue-300",
  READY_TO_SHIP: "text-amber-700 dark:text-amber-300",
  CANCELLED: "text-muted-foreground",
  TO_RETURN: "text-destructive",
};

/** 订单：站点×月状态分布 + 订单明细（不含买家姓名、电话、地址） */
export function OrdersTab({ rows, list, ym }: { rows: MonthRow[]; list: DemoOrder[]; ym: string }) {
  const pg = usePagedRows(list, { fallbackRow: 33, reset: [ym, list.length] });
  const st: [string, (r: MonthRow) => number][] = [["Completed", (r) => r.completed], ["Shipped", (r) => r.shipped], ["Ready to ship", (r) => r.toShip], ["Cancelled", (r) => r.cancelled], ["Return / refund", (r) => r.returned]];
  return (
    <div className="grid gap-4">
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-xs [&_td]:border-t">
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="px-2 py-1.5 text-left font-medium">Site</th>
              <th scope="col" className="px-2 py-1.5 text-left font-medium">Month</th>
              <th scope="col" className="px-2 py-1.5 text-right font-medium">Orders</th>
              {st.map(([k]) => <th key={k} scope="col" className="px-2 py-1.5 text-right font-medium">{k}</th>)}
              <th scope="col" className="px-2 py-1.5 text-right font-medium">Order GMV</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.site}${r.ym}`} className="tabular-nums">
                <th scope="row" className="px-2 py-1.5 text-left font-medium">{r.site}</th>
                <td className="px-2 py-1.5">{r.ym}</td>
                <td className="px-2 py-1.5 text-right">{num(r.orders)}</td>
                {st.map(([k, f]) => <td key={k} className="px-2 py-1.5 text-right">{num(f(r))}<span className="ml-1 text-muted-foreground">{pct(f(r) / r.orders)}</span></td>)}
                <td className="px-2 py-1.5 text-right">{usd(r.gmv)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <section aria-label={`Orders created in ${ym}`}>
        <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
          <table className="w-full min-w-max text-xs [&_td]:border-t">
            <thead className="text-muted-foreground">
              <tr>
                {["Order SN", "Site", "Created", "Status", "Item", "Qty", "Amount", "Payment"].map((h, i) => (
                  <th key={h} scope="col" className={cn("px-2 py-1.5 font-medium", i >= 5 && i <= 6 ? "text-right" : "text-left")}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pg.rows.map((o) => (
                <tr key={o.sn} data-row className="tabular-nums">
                  <td className="px-2 py-1.5 font-mono">{o.sn}</td>
                  <td className="px-2 py-1.5">{o.site}</td>
                  <td className="px-2 py-1.5">{o.created}</td>
                  <td className={cn("px-2 py-1.5 font-medium", STATUS_TONE[o.status])}>{o.status}</td>
                  <td className="px-2 py-1.5">{o.item}</td>
                  <td className="px-2 py-1.5 text-right">{o.qty}</td>
                  <td className="px-2 py-1.5 text-right">{loc(o.amount)} <span className="text-muted-foreground">{CURRENCY[o.site]}</span></td>
                  <td className="px-2 py-1.5">{o.payment}</td>
                </tr>
              ))}
              <PadRows n={pg.pad} cols={8} h={pg.padH} />
            </tbody>
          </table>
        </div>
        <PagerBar {...pg.nav} info={`${list.length} orders · ${ym}`} />
      </section>
    </div>
  );
}

/** 结算：每单结算明细（get_escrow_detail_batch），已结算 / 待结算 */
export function SettlementTab({ list, ym }: { list: DemoOrder[]; ym: string }) {
  const rows = React.useMemo(() => list.filter((o) => o.escrow != null), [list]);
  const pg = usePagedRows(rows, { fallbackRow: 33, reset: [ym, rows.length] });
  const sumBy = (site: Site, f: (o: DemoOrder) => number) => rows.filter((o) => o.site === site).reduce((s, o) => s + f(o), 0);
  const sites = [...new Set(rows.map((o) => o.site))];
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {sites.flatMap((s) => [
          <Kpi key={`${s}r`} label={`${s} released`} value={`${loc(sumBy(s, (o) => (o.released ? o.escrow ?? 0 : 0)))} ${CURRENCY[s]}`} sub={`${rows.filter((o) => o.site === s && o.released).length} orders`} source="payment" />,
          <Kpi key={`${s}p`} label={`${s} pending`} value={`${loc(sumBy(s, (o) => (o.released ? 0 : o.escrow ?? 0)))} ${CURRENCY[s]}`} sub={`${rows.filter((o) => o.site === s && !o.released).length} orders`} source="payment" help={HELP.escrow} />,
        ])}
      </div>
      <section aria-label={`Settlement detail, orders created in ${ym}`}>
        <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
          <table className="w-full min-w-max text-xs [&_td]:border-t">
            <thead className="text-muted-foreground">
              <tr>
                {["Order SN", "Site", "Order amount", "Commission", "Service fee", "Transaction fee", "Shipping", "Escrow amount", "Released"].map((h, i) => (
                  <th key={h} scope="col" className={cn("px-2 py-1.5 font-medium", i >= 2 && i <= 7 ? "text-right" : "text-left")}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pg.rows.map((o) => {
                const ret = o.status === "TO_RETURN";
                return (
                  <tr key={o.sn} data-row className="tabular-nums">
                    <td className="px-2 py-1.5 font-mono">{o.sn}</td>
                    <td className="px-2 py-1.5">{o.site}</td>
                    <td className="px-2 py-1.5 text-right">{loc(o.amount)}</td>
                    {[o.commission, o.service, o.transaction, o.shipping].map((v, i) => <td key={i} className="px-2 py-1.5 text-right">{ret ? "—" : loc(v)}</td>)}
                    <td className="px-2 py-1.5 text-right font-medium">{loc(o.escrow ?? 0)} <span className="font-normal text-muted-foreground">{CURRENCY[o.site]}</span></td>
                    <td className={cn("px-2 py-1.5", !o.released && "text-muted-foreground")}>{ret ? "Refunded" : o.released ?? "Pending"}</td>
                  </tr>
                );
              })}
              <PadRows n={pg.pad} cols={9} h={pg.padH} />
            </tbody>
          </table>
        </div>
        <PagerBar {...pg.nav} info={`${rows.length} orders · ${ym}`} />
      </section>
    </div>
  );
}

/** 广告：日花费 / 广告 GMV + 活动表 */
export function AdsTab({ sites, ym, total }: { sites: Site[]; ym: string; total: MonthRow }) {
  const days = React.useMemo(() => {
    const m = new Map<string, { date: string; spend: number; gmv: number }>();
    for (const s of sites) for (const d of adDays(s, ym)) {
      const x = m.get(d.date) ?? { date: d.date, spend: 0, gmv: 0 };
      x.spend += d.spend; x.gmv += d.gmv; m.set(d.date, x);
    }
    return [...m.values()].map((d) => ({ ...d, roas: d.gmv / d.spend }));
  }, [sites, ym]);
  const list = React.useMemo(() => sites.flatMap((s) => campaigns(s, ym).map((c) => ({ ...c, site: s }))), [sites, ym]);
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi label="Ad spend" value={usd(total.adSpend)} sub={ym} source="ads" />
        <Kpi label="Ad GMV" value={usd(total.adGmv)} sub={`${num(total.adOrders)} orders`} source="ads" />
        <Kpi label="ROAS" value={x2(total.adGmv / total.adSpend)} sub={`${pct(total.adSpend / total.gmv)} of order GMV`} source="ads" help={HELP.roas} />
        <Kpi label="CTR" value={pct(total.clicks / total.impressions)} sub={`${num(total.clicks)} clicks · ${num(total.impressions)} impressions`} source="ads" />
        <Kpi label="Ad balance" value={usd(sites.reduce((s, x) => s + adBalance(x), 0), 2)} sub={sites.join(" + ")} source="ads" />
      </div>
      <Card>
        <CardContent className="p-4">
          <div role="img" aria-label={`Daily ad spend and ROAS, ${ym}`} className="h-[220px]">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={days} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="date" tick={tick} tickLine={false} axisLine={false} minTickGap={24} tickFormatter={(d: string) => d.slice(5)} />
                <YAxis yAxisId="l" width={52} tick={tick} tickLine={false} axisLine={false} tickFormatter={(v) => `$${Math.round(Number(v))}`} />
                <YAxis yAxisId="r" orientation="right" width={40} tick={tick} tickLine={false} axisLine={false} tickFormatter={(v) => `${Number(v).toFixed(1)}x`} />
                <RTooltip formatter={(v: number, k: string) => (k === "ROAS" ? x2(v) : usd(v, 2))} contentStyle={{ fontSize: 12 }} />
                <Bar yAxisId="l" dataKey="spend" name="Ad spend" fill="#d97706" fillOpacity={0.75} maxBarSize={18} radius={[2, 2, 0, 0]} isAnimationActive={false} />
                <Line yAxisId="r" dataKey="roas" name="ROAS" stroke="#2563eb" strokeWidth={2} dot={false} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-1 flex gap-4 text-xs text-muted-foreground" aria-hidden>
            <span className="inline-flex items-center gap-1.5"><i className="h-3 w-2.5 rounded-sm bg-amber-600/75" />Ad spend</span>
            <span className="inline-flex items-center gap-1.5"><i className="h-[3px] w-4 rounded bg-blue-600" />ROAS</span>
          </div>
        </CardContent>
      </Card>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-xs [&_td]:border-t">
          <thead className="text-muted-foreground">
            <tr>
              {["Site", "Campaign", "Type", "Status", "Impressions", "Clicks", "CTR", "Orders", "Spend", "Ad GMV", "ROAS"].map((h, i) => (
                <th key={h} scope="col" className={cn("px-2 py-1.5 font-medium", i >= 4 ? "text-right" : "text-left")}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.map((c) => (
              <tr key={`${c.site}${c.id}`} className="tabular-nums">
                <td className="px-2 py-1.5">{c.site}</td>
                <td className="px-2 py-1.5">{c.name}<span className="ml-2 font-mono text-[10px] text-muted-foreground">{c.id}</span></td>
                <td className="px-2 py-1.5">{c.type}</td>
                <td className={cn("px-2 py-1.5", c.status === "Paused" && "text-muted-foreground")}>{c.status}</td>
                <td className="px-2 py-1.5 text-right">{num(c.impressions)}</td>
                <td className="px-2 py-1.5 text-right">{num(c.clicks)}</td>
                <td className="px-2 py-1.5 text-right">{pct(c.clicks / c.impressions)}</td>
                <td className="px-2 py-1.5 text-right">{num(c.orders)}</td>
                <td className="px-2 py-1.5 text-right">{usd(c.spend, 2)}</td>
                <td className="px-2 py-1.5 text-right">{usd(c.gmv, 2)}</td>
                <td className="px-2 py-1.5 text-right">{x2(c.gmv / c.spend)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** 说明：接口与用途、数据处理 */
export function NotesTab() {
  return (
    <div className="grid gap-4 text-sm">
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-xs [&_td]:border-t">
          <thead className="text-muted-foreground">
            <tr>{["Module", "Endpoint", "Used for", "Fields"].map((h) => <th key={h} scope="col" className="px-2 py-1.5 text-left font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {ENDPOINTS.map((e) => (
              <tr key={e.name}>
                <td className="px-2 py-1.5"><SourceTag s={e.source} /></td>
                <td className="px-2 py-1.5 font-mono">{e.name}</td>
                <td className="px-2 py-1.5">{e.use}</td>
                <td className="px-2 py-1.5 font-mono text-muted-foreground">{e.fields}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
        <li>Read-only: the system calls only the endpoints above; no listings, prices, stock or orders are changed.</li>
        <li>Our own shops only (PH, TH); access limited to staff accounts, each with assigned pages.</li>
        <li>Buyer name, phone and address are not requested or stored.</li>
        <li>Order and settlement data refresh once a day; amounts converted to USD at the monthly company rate.</li>
        <li>Numbers on this page are sample data until the live API is connected.</li>
      </ul>
    </div>
  );
}
