// 同事 × 站点 归因表：每个国家一列，数据落在对应单元格；无数据显示「—」，0 显示 0。
// counted=false 只有在 KPI 阈值启用时才可能出现（阈值为 0 时全部计入，不再置灰）。
import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type DrillFilter, type StaffAgg, fmtPct, fmtUsd } from "@/lib/attributionApi";

export function StaffCountryTable({
  title,
  rows,
  mode,
  onDrill,
}: {
  title: string;
  rows: StaffAgg[];
  mode: "admin" | "user";
  onDrill?: (f: DrillFilter) => void;
}) {
  const countries = React.useMemo(() => {
    const totals = new Map<string, number>();
    for (const s of rows) for (const c of s.by_country) totals.set(c.country, (totals.get(c.country) ?? 0) + c.gmv);
    return Array.from(totals.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([c]) => c);
  }, [rows]);

  const [showLeft, setShowLeft] = React.useState(false);
  if (!rows.length) return null;
  // 所看月份已离职的收在表尾、默认折叠、置灰（1227.813）
  const off = rows.filter((r) => !r.active);
  const row = (s: StaffAgg) => {
              const byCountry = new Map(s.by_country.map((c) => [c.country, c]));
              return (
                <TableRow key={`${s.staff_name}|${s.role}`} className={s.active ? undefined : "text-muted-foreground"}>
                  <TableCell className="sticky left-0 bg-background font-medium whitespace-nowrap">
                    <button
                      type="button"
                      className={onDrill ? "hover:underline" : "cursor-default"}
                      onClick={() => onDrill?.({ staff: s.staff_name, role: s.role })}
                    >
                      {s.staff_name}
                    </button>
                  </TableCell>
                  <TableCell>
                    <Badge variant={s.role === "BD" ? "default" : "secondary"}>{s.role === "BD" ? "BD" : "剪辑"}</Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{s.active ? "在职" : "已离职"}</Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-semibold">${fmtUsd(s.gmv)}</TableCell>
                  <TableCell className="text-right tabular-nums text-xs whitespace-nowrap">
                    {/* 剪辑只看 VID（达人数对剪辑没有意义，1202.453） */}
                    {s.role === "BD" ? `${s.vids ?? 0} / ${s.creators ?? 0}` : `${s.vids ?? 0}`}
                  </TableCell>
                  {mode === "admin" ? (
                    <>
                      <TableCell className="text-right tabular-nums text-xs">
                        {s.target_usd ? `$${fmtUsd(s.target_usd)}` : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-xs">
                        {s.progress != null ? fmtPct(s.progress) : "—"}
                      </TableCell>
                    </>
                  ) : null}
                  {countries.map((c) => {
                    const cell = byCountry.get(c);
                    return (
                      <TableCell
                        key={c}
                        className={`text-right tabular-nums text-xs ${cell && !cell.counted ? "opacity-50" : ""}`}
                        title={cell && !cell.counted ? "低于 KPI 阈值，不计入进度" : undefined}
                      >
                        {cell ? (
                          <>
                            <div>${fmtUsd(cell.gmv)}</div>
                            {/* 归因口径：按 (同事, 国家) 对整月合并后的集合去重，不掺任何其它字段 */}
                            <div className="text-[11px] text-muted-foreground">
                              {cell.vids ?? 0} VID{s.role === "BD" ? ` / ${cell.creators ?? 0} 达人` : ""}
                            </div>
                          </>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              );
            };

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium text-muted-foreground">{title}（{rows.length}）</h3>
      <div className="border rounded-md overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="sticky left-0 bg-background whitespace-nowrap">姓名</TableHead>
              <TableHead className="whitespace-nowrap">角色</TableHead>
              <TableHead className="whitespace-nowrap">状态</TableHead>
              <TableHead className="text-right whitespace-nowrap">合计 GMV</TableHead>
              <TableHead className="text-right whitespace-nowrap" title="整月合并全部文件后，按「同事」去重的归因 VID 数 / 达人昵称数">
                {rows.every((r) => r.role !== "BD") ? "VID" : "VID / 达人"}
              </TableHead>
              {mode === "admin" ? (
                <>
                  <TableHead className="text-right whitespace-nowrap">目标</TableHead>
                  <TableHead className="text-right whitespace-nowrap">进度</TableHead>
                </>
              ) : null}
              {countries.map((c) => (
                <TableHead key={c} className="text-right whitespace-nowrap">{c}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.filter((r) => r.active).map(row)}
            {off.length > 0 && (
              <TableRow className="bg-muted/30 text-muted-foreground">
                <TableCell colSpan={(mode === "admin" ? 7 : 5) + countries.length} className="py-1.5">
                  <button type="button" aria-expanded={showLeft} onClick={() => setShowLeft((v) => !v)}>
                    {showLeft ? "▾" : "▸"} 离职 {off.length} 人 · ${fmtUsd(off.reduce((a, r) => a + r.gmv, 0))}
                  </button>
                </TableCell>
              </TableRow>
            )}
            {showLeft && off.map(row)}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
