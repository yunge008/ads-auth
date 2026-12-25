// 近 30 天按日表：列同主汇总，仓储费、税筹摊到每天。站点不选 = 只看总计
import * as React from "react";
import { BlockLoading } from "@/components/Loading";
import { computePanel } from "@/lib/fin-panel/compute";
import { spreadMonthly } from "@/lib/fin-panel/daily";
import { panelLines, TOTAL } from "@/lib/fin-panel/total";
import type { FeishuTables } from "@/lib/fin-panel/types";
import type { DayPayload } from "@/lib/fin-panel.server";
import { loadFinDays } from "@/lib/finPanelApi";
import { FRESH_MS } from "@/lib/finPanelStore";
import { SummaryTable } from "./SummaryTable";

/** 只放内存；刷新整个网页就没了 */
let cache: { ver: number; at: number; d: DayPayload } | null = null;

/** ver = 页面刷新次数，变了就重读；tables 由页面统一读，切 TAB 不重读飞书 */
export function DayTable({ sites, ver, tables }: { sites: string[]; ver: number; tables: FeishuTables }) {
  const [got, setGot] = React.useState(cache);
  const [err, setErr] = React.useState("");
  const [retry, setRetry] = React.useState(0);
  React.useEffect(() => {
    if (cache && cache.ver === ver && Date.now() - cache.at < FRESH_MS) { setGot(cache); return; }
    let stale = false;
    setErr("");
    setGot(null);
    loadFinDays()
      .then((d) => { cache = { ver, at: Date.now(), d }; if (!stale) setGot(cache); })
      .catch((e) => { if (!stale) setErr((e as Error).message); });
    return () => { stale = true; };
  }, [ver, retry]);
  const data = React.useMemo(() => {
    if (!got) return null;
    const day = computePanel(got.d.facts, tables, got.d.adBc);
    return { rows: spreadMonthly(day.rows, day.config), refRows: got.d.refFacts.length ? computePanel(got.d.refFacts, tables, {}).rows : [] };
  }, [got, tables]);
  const lines = React.useMemo(() => panelLines(data?.rows ?? [], sites.length ? sites : [TOTAL]), [data, sites]);
  return (
    <div className="relative min-h-[320px]">
      <BlockLoading show={!data && !err} error={err} onRetry={() => setRetry((v) => v + 1)} />
      {data && <SummaryTable daily lines={lines} refRows={data.refRows} />}
    </div>
  );
}
