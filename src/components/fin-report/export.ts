// 导出 Excel：版式同 finance-order「主汇总回传 / 回写TK总表」——第 4 行表头、第 5 行起数据，公式与数值都写
import * as XLSX from "xlsx";
import { exportName } from "@/lib/exportName";
import { sortCountry } from "@/lib/fin-panel/compute";
import { TK_HEADERS, tkCells } from "@/lib/fin-panel/tk";
import { pairOf, tkLine, type Line } from "@/lib/fin-panel/total";
import { headersOf, type Layout } from "@/lib/fin-panel/writeback";
import type { SiteParam } from "@/lib/fin-panel/types";

const cell = (c: { v: number | string; f?: string }): XLSX.CellObject | null => {
  if (c.v === "" && !c.f) return null;
  const t = typeof c.v === "number" ? "n" : "s";
  return c.f ? { t, v: c.v, f: c.f.slice(1) } : { t, v: c.v };
};

export function exportPanel(lines: Line[], layout: Layout, params: Record<string, SiteParam>) {
  const sorted = [...lines].sort((a, b) => a.ym.localeCompare(b.ym) || Number(b.total) - Number(a.total) || sortCountry(a.country, b.country));
  const wb = XLSX.utils.book_new();
  const main = XLSX.utils.aoa_to_sheet([[], [], [], headersOf(layout)]);
  const put = (ws: XLSX.WorkSheet, r: number, c0: number, cells: { v: number | string; f?: string }[]) =>
    cells.forEach((c, i) => { const o = cell(c); if (o) ws[XLSX.utils.encode_cell({ r, c: c0 + i })] = o; });
  sorted.forEach((r, i) => {
    const n = 5 + i * 2;
    pairOf(r, layout, params, n).forEach((cells, k) => put(main, n - 1 + k, 0, cells));
  });
  main["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 3 + sorted.length * 2, c: layout.g3 + 6 } });
  main["!cols"] = headersOf(layout).map((h) => ({ wch: Math.min(22, Math.max(10, h.length * 2)) }));
  XLSX.utils.book_append_sheet(wb, main, "分月回写表");
  const tk = XLSX.utils.aoa_to_sheet([[], TK_HEADERS]);
  sorted.forEach((r, i) => {
    const t = tkLine(r), n = 3 + i;
    put(tk, n - 1, 0, [{ v: t.ym.replace("-", "") }, { v: "TK" }, { v: t.country }, ...tkCells(t, n)]);
  });
  tk["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 1 + sorted.length, c: TK_HEADERS.length - 1 } });
  XLSX.utils.book_append_sheet(wb, tk, "全站点汇总");
  const ms = [...new Set(sorted.map((r) => r.ym.replace("-", "")))];
  XLSX.writeFile(wb, exportName(`TK财务订单_${ms.length > 1 ? `${ms[0]}-${ms[ms.length - 1]}` : ms[0]}.xlsx`));
}
