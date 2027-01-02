// 导出「全部」表：列同飞书「全站点汇总YYYY」，比率写公式
import { exportName } from "@/lib/exportName";
import { MERGE_FMT, MERGE_HEAD, mergeCells, type MergeLine } from "@/lib/fin-merge";

const NUM = { m: "#,##0", p: "0.00%", r: "#,##0.00", i: "#,##0" } as const;
const fill = (argb: string) => ({ type: "pattern", pattern: "solid", fgColor: { argb } }) as const;
const LINE = { style: "thin", color: { argb: "FFD1D5DB" } } as const;

export async function buildAllBook(lines: MergeLine[]) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet("全站点汇总", { views: [{ state: "frozen", xSplit: 3, ySplit: 1, showGridLines: false }] });
  MERGE_HEAD.forEach((h, i) => {
    const c = ws.getCell(1, i + 1);
    c.value = h; c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = fill("FF1F2937"); c.alignment = { horizontal: "center" };
    ws.getColumn(i + 1).width = i === 0 ? 14 : i < 3 ? 9 : 13;
  });
  lines.forEach((l, k) => {
    const n = k + 2, cells = l.sums ? mergeCells(l.sums, n) : MERGE_FMT.map((): { v: null; f?: string } => ({ v: null }));
    [l.period, l.platform, l.site].forEach((v, i) => { ws.getCell(n, i + 1).value = v; });
    cells.forEach((c, i) => {
      const x = ws.getCell(n, i + 4);
      x.value = c.f ? { formula: c.f, result: c.v ?? "-" } : c.v ?? "-";
      x.numFmt = i === 7 && l.adNote ? `${NUM.m}" ${l.adNote}"` : NUM[MERGE_FMT[i]];
      x.alignment = { horizontal: "right" };
    });
    for (let i = 1; i <= MERGE_HEAD.length; i++) {
      const x = ws.getCell(n, i);
      x.border = { bottom: LINE };
      if (l.kind !== "site") { x.font = { bold: true }; x.fill = fill(l.kind === "total" ? "FFE2E8F0" : "FFF1F5F9"); }
    }
  });
  return wb;
}
export async function exportAll(lines: MergeLine[], name: string) {
  const buf = await (await buildAllBook(lines)).xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })), a = document.createElement("a");
  a.href = url;
  a.download = exportName(`营收利润表_${name}.xlsx`);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
