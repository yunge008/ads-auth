// 近 30 天按日表：列同主汇总（去掉只按月登记的仓储费、税筹）。站点不选 = 只看总计
import * as React from "react";
import { BlockLoading } from "@/components/Loading";
import { computePanel } from "@/lib/fin-panel/compute";
import { panelLines, TOTAL } from "@/lib/fin-panel/total";
import type { Row } from "@/lib/fin-panel/types";
import { loadFinDays } from "@/lib/finPanelApi";
import { SummaryTable } from "./SummaryTable";

export function DayTable({ sites }: { sites: string[] }) {
  const [data, setData] = React.useState<{ rows: Row[]; refRows: Row[] } | null>(null);
  const [err, setErr] = React.useState("");
  const [ver, setVer] = React.useState(0);
  React.useEffect(() => {
    let stale = false;
    setErr("");
    loadFinDays()
      .then((d) => {
        if (stale) return;
        // 日广告费一律是 BC 花费，不逐行标「预估」
        const rows = computePanel(d.facts, d.tables, d.adBc).rows.map((r) => ({ ...r, adEst: false }));
        setData({ rows, refRows: d.refFacts.length ? computePanel(d.refFacts, d.tables, {}).rows : [] });
      })
      .catch((e) => { if (!stale) setErr((e as Error).message); });
    return () => { stale = true; };
  }, [ver]);
  const lines = React.useMemo(() => panelLines(data?.rows ?? [], sites.length ? sites : [TOTAL]), [data, sites]);
  return (
    <div className="relative min-h-[320px]">
      <BlockLoading show={!data && !err} error={err} onRetry={() => setVer((v) => v + 1)} />
      {data && <SummaryTable daily lines={lines} refRows={data.refRows} />}
    </div>
  );
}
