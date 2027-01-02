// 货号展开第一行：下单规格（联盟订单 seller_sku，2026-10-24 起有数据；没有就不显示）
import * as React from "react";
import type { Api } from "./useMix";

const cache = new Map<string, [string, number][]>();
export function SpecsLine({ api, site, sku, start, end, cols }: { api: Api; site: string; sku: string; start: string; end: string; cols: number }) {
  const k = `${site}|${sku}|${start}|${end}`;
  const [d, setD] = React.useState<[string, number][] | null>(cache.get(k) ?? null);
  React.useEffect(() => {
    let on = true;
    if (cache.has(k)) { setD(cache.get(k)!); return; }
    setD(null);
    api<{ rows: [string, number][] }>({ action: "specs", site, sku, start, end }).then((r) => { cache.set(k, r.rows); if (on) setD(r.rows); }).catch(() => on && setD([]));
    return () => { on = false; };
  }, [api, k, site, sku, start, end]);
  if (!d?.length) return null;
  const rest = d.slice(16);
  return (
    <tr className="co-child bg-muted/50 text-[13px]">
      <td colSpan={cols} className="border-b px-9 py-1.5"><div className="sticky left-9 flex w-fit max-w-[max(18rem,calc(100vw-24rem))] flex-wrap gap-x-4">
        <span className="text-muted-foreground">下单规格</span>
        {d.slice(0, 16).map(([s, n]) => <span key={s}>{s} <b className="tabular-nums">{n.toLocaleString("en-US")}</b></span>)}
        {rest.length > 0 && <span className="text-muted-foreground">其他 {rest.length} 种 {rest.reduce((a, x) => a + x[1], 0).toLocaleString("en-US")}</span>}
      </div></td>
    </tr>
  );
}
