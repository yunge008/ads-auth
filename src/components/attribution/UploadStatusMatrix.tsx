// 上传状态矩阵：行=月份（新→旧），列=站点，格子=该站点该月的上传/入库状态。
// 格子里的数字 = 该格文件数（多于 1 个才显示；部分入库显示 已入库/总数），与状态文字同一行排开、不重叠。
// COUNTRY_ORDER 里的站点是固定列，即使一条上传记录都没有也保留列（格子留空），方便一眼看出哪个站点整月没传。
import { SITE_ORDER, bySiteOrder } from "@/lib/sites";
import * as React from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { UploadRec } from "@/lib/attributionApi";

/** STANDBY = 接口数据（阶段 B 虚拟上传），来源开关切到接口前不参与计算 —— 不是失败 */
type CellStatus = "READY" | "PARTIAL" | "UPLOADING" | "STANDBY" | "FAILED" | "EMPTY";

const STATUS_LABEL: Record<CellStatus, string> = {
  READY: "已入库",
  PARTIAL: "部分入库",
  UPLOADING: "上传中",
  STANDBY: "接口待用",
  FAILED: "失败",
  EMPTY: "", // 无上传记录的格子留空
};

const STATUS_CLASS: Record<CellStatus, string> = {
  READY: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300",
  PARTIAL: "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300",
  UPLOADING: "bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300",
  STANDBY: "bg-slate-100 text-slate-700 dark:bg-slate-800/60 dark:text-slate-300",
  FAILED: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300",
  EMPTY: "text-muted-foreground",
};

// 固定站点列顺序：业务要求始终按此顺序显示。
const COUNTRY_ORDER: string[] = SITE_ORDER.filter((c) => c !== "BR");

function countryRank(c: string): number {
  const idx = COUNTRY_ORDER.indexOf(c);
  return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
}

function readyCountOf(rows: UploadRec[]): number {
  return rows.filter((r) => r.status === "READY").length;
}

/** 接口数据（STANDBY）切换前不参与计算：同格已有 Excel 上传时不计入分母，避免「1 已入库 + 1 接口待用」显示成部分入库 */
function effectiveRows(rows: UploadRec[]): UploadRec[] {
  const nonStandby = rows.filter((r) => r.status !== "STANDBY");
  return nonStandby.length ? nonStandby : rows;
}

function cellStatus(all: UploadRec[]): CellStatus {
  const rows = effectiveRows(all);
  if (!rows.length) return "EMPTY";
  const readyCount = readyCountOf(rows);
  if (readyCount === rows.length) return "READY";
  if (readyCount > 0) return "PARTIAL";
  if (rows.some((r) => r.status === "UPLOADING")) return "UPLOADING";
  if (rows.every((r) => r.status === "STANDBY")) return "STANDBY";
  return "FAILED";
}

export function UploadStatusMatrix({ history }: { history: UploadRec[] }) {
  const { countries, months, byKey } = React.useMemo(() => {
    const countrySet = new Set<string>();
    const monthSet = new Set<string>();
    const map = new Map<string, UploadRec[]>();
    for (const u of history) {
      countrySet.add(u.country);
      monthSet.add(u.month);
      const key = `${u.country}|${u.month}`;
      const arr = map.get(key) ?? [];
      arr.push(u);
      map.set(key, arr);
    }
    const others = Array.from(countrySet)
      .filter((c) => !COUNTRY_ORDER.includes(c))
      .sort();
    return {
      countries: [...COUNTRY_ORDER, ...others],
      months: Array.from(monthSet).sort((a, b) => b.localeCompare(a)),
      byKey: map,
    };
  }, [history]);

  if (!history.length) {
    return <div className="text-sm text-muted-foreground text-center py-16">暂无上传记录</div>;
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        {(Object.keys(STATUS_LABEL) as CellStatus[]).filter((s) => s !== "EMPTY").map((s) => (
          <span key={s} className="inline-flex items-center gap-1">
            <span className={`inline-block h-3 w-3 rounded-sm ${STATUS_CLASS[s]}`} />{STATUS_LABEL[s]}
          </span>
        ))}
      </div>
      <div className="border rounded-md overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="sticky left-0 bg-background">月份</TableHead>
              {countries.map((c) => <TableHead key={c} className="text-center whitespace-nowrap">{c}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {months.map((m) => (
              <TableRow key={m}>
                <TableCell className="sticky left-0 bg-background text-xs tabular-nums font-medium">{m}</TableCell>
                {countries.map((c) => {
                  const rows = byKey.get(`${c}|${m}`) ?? [];
                  const status = cellStatus(rows);
                  if (status === "EMPTY") return <TableCell key={c} className="text-center p-1" title="无上传记录" />;
                  const ready = readyCountOf(rows);
                  const counted = effectiveRows(rows).length;
                  const title = [
                    `已入库 ${ready} / 共 ${counted} 个文件`,
                    ...rows.map((r) => `${r.file_name}：${r.status}${r.row_count ? `（${r.row_count}行）` : ""}`),
                  ].join("\n");
                  return (
                    <TableCell key={c} className="text-center p-1">
                      {/* 1205.577：原来文件数绝对定位在左侧，列窄时压住「已入库」→ 改为同一行排开；只有 1 个文件时不显示数字（悬停仍有明细） */}
                      <span
                        title={title}
                        aria-label={`${STATUS_LABEL[status]}，已入库 ${ready} / 共 ${counted} 个文件`}
                        className={`flex w-full items-center justify-center gap-1 rounded px-1.5 py-1 text-[11px] whitespace-nowrap ${STATUS_CLASS[status]}`}
                      >
                        {counted > 1 && <span className="tabular-nums opacity-70">{ready === counted ? counted : `${ready}/${counted}`}</span>}
                        <span>{STATUS_LABEL[status]}</span>
                      </span>
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
