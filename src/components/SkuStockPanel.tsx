import * as React from "react";
import { RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { BlockLoading } from "@/components/Loading";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { CopyId, Help } from "@/components/reviews/shared";
import { titleMark } from "@/components/ListingTitle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ADMIN_ONLY_TIP, useIsAdmin } from "@/lib/account";
import { searchSkuStock, seaApi } from "@/lib/seaInventoryApi";
import { bySiteOrder } from "@/lib/sites";
import type { SkuStockResult, SkuStockShop, SkuStockWarehouse, StockMode } from "@/lib/sku-stock";

const sgTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("zh-CN", { timeZone: "Asia/Singapore", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "—";
const STALE_MS = 26 * 3600_000;

/** SEA 库存 →「链接库存」：一个 SKU 在各店每条在售链接的库存；同国家共用的仓是同一列 */
export function SkuStockPanel() {
  const [q, setQ] = React.useState("");
  const [mode, setMode] = React.useState<StockMode>("exact");
  const [res, setRes] = React.useState<SkuStockResult | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState("");
  const [country, setCountry] = React.useState("");
  const last = React.useRef<{ q: string; mode: StockMode } | null>(null);
  const seq = React.useRef(0);

  const run = async (term: string, m: StockMode) => {
    if (!term.trim()) return;
    last.current = { q: term.trim(), mode: m };
    const id = ++seq.current;
    setBusy(true); setErr("");
    try {
      const r = await searchSkuStock(term.trim(), m);
      if (id === seq.current) setRes(r);
    } catch (e) {
      if (id === seq.current) { setErr((e as Error).message); setRes(null); }
    } finally { if (id === seq.current) setBusy(false); }
  };

  const countries = React.useMemo(() => {
    const n = new Map<string, number>();
    for (const r of res?.rows ?? []) n.set(r.country, (n.get(r.country) ?? 0) + 1);
    return [...n].sort((a, b) => bySiteOrder(a[0], b[0]));
  }, [res]);
  const cur = countries.some(([c]) => c === country) ? country : countries[0]?.[0] ?? "";

  return (
    <TooltipProvider delayDuration={100}>
    <div className="mt-3 space-y-3">
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void run(q, mode); }}>
        <Input className="h-9 w-64" placeholder="AR333-B" aria-label="SKU" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select value={mode} onValueChange={(v) => { setMode(v as StockMode); if (last.current) void run(q || last.current.q, v as StockMode); }}>
          <SelectTrigger className="h-9 w-20" aria-label="匹配方式"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="exact">精确</SelectItem>
            <SelectItem value="fuzzy">模糊</SelectItem>
          </SelectContent>
        </Select>
        <Button type="submit" size="sm" className="h-9" disabled={busy || !q.trim()}><Search className="mr-1 h-4 w-4" />搜索</Button>
        <Help label="链接库存口径" text={[
          "精确：AR333-B → AR333-B、AR333-B-K，不含组合",
          "模糊：包含 AR333-B 的都算，如 AR333-B+B4",
          "同一列 = 同国家同一个仓（仓名 + 地址相同），如 PH 与 PH2 的 ARTPHRO.PH",
          "链接合计 = 各链接在 TikTok 的可售数相加；仓库实物 = 仓库系统（千易 / 顶妙 / BigSeller）可用数",
          "仓库实物 — = 上次同步的仓库库存里没有这个 SKU 编码，不是 0",
          "表格里 — = 该链接没设这个仓；未授权的店读不到，不是 0",
          "库存当场读取；在售链接清单每晚 23:00 更新",
        ]} />
        {res && <span className="ml-auto text-xs text-muted-foreground tabular-nums">库存 {sgTime(res.read_at)} · 链接清单 {sgTime(res.listed_at)}</span>}
      </form>
      <div className="relative min-h-[12rem] space-y-3">
        <BlockLoading show={busy} text="正在读取各店库存，请稍后…" error={err} onRetry={() => last.current && void run(last.current.q, last.current.mode)} />
        {res && !busy && <Result key={cur} res={res} country={cur} countries={countries} onCountry={setCountry}
          reload={() => last.current ? run(last.current.q, last.current.mode) : Promise.resolve()} />}
      </div>
    </div>
    </TooltipProvider>
  );
}

function Result({ res, country, countries, onCountry, reload }: {
  res: SkuStockResult; country: string; countries: [string, number][]; onCountry: (c: string) => void; reload: () => Promise<void>;
}) {
  const rows = React.useMemo(() => res.rows.filter((r) => r.country === country), [res, country]);
  const whs = res.warehouses.filter((w) => w.country === country);
  const shops = res.shops.filter((s) => (country ? s.country === country : s.state !== "ok"));
  const pg = usePagedRows(rows, { fallbackRow: 53, reset: [res, country] });
  const marked = rows.some((r) => titleMark(r.title));
  const cols = 3 + Math.max(1, whs.length);
  if (!res.rows.length) return (
    <div className="space-y-2 py-8 text-center text-sm">
      <div>没有在售链接用这个 SKU</div>
      <div className="flex justify-center"><ShopChips shops={shops} /></div>
    </div>
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <ToggleGroup type="single" size="sm" variant="outline" value={country} onValueChange={(v) => v && onCountry(v)} aria-label="国家">
          {countries.map(([c, n]) => <ToggleGroupItem key={c} value={c}>{c}<span className="ml-1 text-xs text-muted-foreground tabular-nums">{n}</span></ToggleGroupItem>)}
        </ToggleGroup>
        <ShopChips shops={shops} />
        {res.truncated && <span className="text-xs text-red-600">命中 {res.truncated} 个 SKU，只读了前 3,000 个</span>}
      </div>
      <div ref={pg.wrapRef} className="overflow-x-auto rounded border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:align-top [&>th]:font-medium">
              <th scope="col" className="text-left">店铺</th>
              <th scope="col" className="text-left">链接</th>
              <th scope="col" className="text-left">SKU</th>
              {whs.map((w) => <WarehouseHead key={w.key} w={w} total={rows.reduce((t, r) => t + (r.qty?.[w.key] ?? 0), 0)} partial={rows.some((r) => !r.qty)} reload={reload} />)}
              {!whs.length && <th scope="col" className="text-right">库存</th>}
            </tr>
          </thead>
          <tbody>
            {pg.rows.map((r) => (
              <tr key={`${r.site}|${r.sku_id}`} data-row className="border-t [&>td]:px-3 [&>td]:py-1.5">
                <td className="whitespace-nowrap font-medium">{r.site}</td>
                <td className="max-w-[26rem]">
                  <div className="flex items-center gap-1">
                    {/* 链接标记单独占一格，标题对齐、同款不同链接一眼能分 */}
                    {marked && <span className="w-[4.75rem] shrink-0 whitespace-nowrap text-amber-600 dark:text-amber-400">{titleMark(r.title)}</span>}
                    <div className="min-w-0">
                      <div className="truncate" title={r.title ?? ""}>{r.title || "—"}</div>
                      <div className="leading-4"><CopyId id={r.product_id} label="商品 ID" /></div>
                    </div>
                  </div>
                </td>
                <td className="whitespace-nowrap font-mono text-xs">{r.seller_sku}</td>
                {r.qty
                  ? whs.map((w) => <Qty key={w.key} n={r.qty![w.key]} />)
                  : <td colSpan={Math.max(1, whs.length)} className="text-right text-xs text-amber-700">未读到</td>}
              </tr>
            ))}
            <PadRows n={pg.pad} cols={cols} h={pg.padH} className="border-t" />
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} info={`共 ${rows.length} 条`} className="pt-0" />
    </>
  );
}

const Qty = ({ n }: { n: number | undefined }) => (
  <td className={`text-right tabular-nums ${n === undefined ? "text-muted-foreground" : n === 0 ? "font-semibold text-red-600" : ""}`}>{n === undefined ? "—" : n.toLocaleString()}</td>
);

function ShopChips({ shops }: { shops: SkuStockShop[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="店铺读取情况">
      {shops.map((s) => (
        <li key={s.site} title={s.error}
          className={`rounded-full px-2 py-0.5 ${s.state === "ok" ? "bg-muted text-foreground" : s.state === "no_auth" ? "bg-amber-100 text-amber-800" : "bg-red-100 text-red-700"}`}>
          {s.site} {s.state === "no_auth" ? "未授权，读不到" : s.state === "error" ? "读取失败" : `${s.links} 个链接`}
        </li>
      ))}
    </ul>
  );
}

function WarehouseHead({ w, total, partial, reload }: { w: SkuStockWarehouse; total: number; partial: boolean; reload: () => Promise<void> }) {
  const isAdmin = useIsAdmin();
  const [busy, setBusy] = React.useState(false);
  const p = w.physical;
  const real = p?.rows.reduce((t, r) => t + r.available, 0) ?? 0;
  const stale = !!p?.at && Date.now() - Date.parse(p.at) > STALE_MS;
  const sync = async () => {
    if (!p) return;
    setBusy(true);
    try {
      const r = await seaApi.syncWarehouse(p.code);
      if (!r.ok) throw new Error(r.error ?? "同步失败");
      await reload();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <th scope="col" className="whitespace-nowrap text-right">
      <div className="text-sm text-foreground">{w.name}</div>
      <div className="font-normal tabular-nums">链接合计 <b className="text-foreground">{total.toLocaleString()}</b>{partial && "（不全）"}</div>
      {p && (
        <div className="flex items-center justify-end gap-1 font-normal tabular-nums" title={p.rows.map((r) => `${r.sku} ${r.available}`).join("\n") || undefined}>
          仓库实物 <b className={p.rows.length && real < total ? "text-red-600" : "text-foreground"}>{p.rows.length ? real.toLocaleString() : "—"}</b>
          <span className={stale ? "text-amber-700" : ""}>{sgTime(p.at)}</span>
          {p.canSync && (
            <button type="button" aria-label={`同步 ${w.name} 实物库存`} title={isAdmin ? "同步实物库存" : ADMIN_ONLY_TIP} disabled={!isAdmin || busy} onClick={() => void sync()} className="disabled:opacity-40">
              <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
            </button>
          )}
        </div>
      )}
    </th>
  );
}
