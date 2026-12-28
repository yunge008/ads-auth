// 导出 Excel：月度汇总（列位置同飞书 A:CM，另接在途估算）、复制用汇总、结算文件。第 3 行是隐藏的稳定字段名
import type { Worksheet } from "exceljs";
import { exportName } from "@/lib/exportName";
import { ALL_COLS, COPY_FMT, COPY_HEAD, copyRows, valueOf, type Fmt, type ViewRow } from "@/lib/sp-fin/columns";
import type { FileRow } from "@/lib/sp-fin/compute";

const NUM: Record<Fmt, string> = { money: "#,##0", int: "#,##0", pct: "0.00%", x2: "#,##0.00", rate: "#,##0.0000" };
const GROUP = ["FFDBEAFE", "FFDCFCE7", "FFEDE9FE", "FFFEF3C7"];
const fill = (argb: string) => ({ type: "pattern", pattern: "solid", fgColor: { argb } }) as const;
const LINE = { style: "thin", color: { argb: "FFD1D5DB" } } as const;
function head(ws: Worksheet, row: number, xs: string[]) {
  xs.forEach((h, i) => { const c = ws.getCell(row, i + 1); c.value = h; c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = fill("FF1F2937"); c.alignment = { horizontal: "center", vertical: "middle", wrapText: true }; });
}

export async function buildSpBook(rows: ViewRow[], files: FileRow[]) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet("月度汇总", { views: [{ state: "frozen", xSplit: 2, ySplit: 3, showGridLines: false }] });
  head(ws, 2, ["站点", "月份", ...ALL_COLS.map((c) => c.label + (c.unit ? `\n${c.unit}` : "")), "状态"]);
  ws.getRow(2).height = 44;
  ["site", "month", ...ALL_COLS.map((c) => c.key), "status"].forEach((k, i) => { ws.getCell(3, i + 1).value = k; });
  ws.getRow(3).hidden = true;
  let g = -1;
  ALL_COLS.forEach((c, i) => {
    const first = !i || ALL_COLS[i - 1].group !== c.group, x = ws.getCell(1, i + 3);
    if (first) { g++; x.value = c.group; x.font = { bold: true }; }
    x.fill = fill(GROUP[g % 4]);
    ws.getColumn(i + 3).width = 12;
  });
  rows.forEach((r, i) => [false, true].forEach((sub) => {
    const n = 4 + i * 2 + Number(sub);
    ws.getCell(n, 1).value = r.site; ws.getCell(n, 2).value = r.ym;
    if (!sub) ws.getCell(n, ALL_COLS.length + 3).value = r.lock ? (r.lock.source === "feishu" ? "锁定（飞书）" : "锁定（计算）") : [...(r.row?.issues ?? []), ...(r.row?.estRate ? ["汇率估算"] : [])].join("；");
    ALL_COLS.forEach((c, k) => {
      const f = sub ? c.sub : c.fmt, v = valueOf(r, c, sub), x = ws.getCell(n, k + 3);
      if (!f) return;
      x.value = v == null ? "-" : v; x.numFmt = f === "money" && v && Math.abs(v) < 1 ? "#,##0.00" : NUM[f]; x.alignment = { horizontal: "right" };
      if (sub) x.font = { color: { argb: "FF6B7280" } };
    });
    if (sub) ws.getRow(n).eachCell({ includeEmpty: true }, (x) => { x.border = { bottom: LINE }; });
  }));

  for (const y of [...new Set(rows.map((r) => r.ym.slice(0, 4)))].sort()) {
    const cp = wb.addWorksheet(`复制用汇总${y}`, { views: [{ state: "frozen", xSplit: 3, ySplit: 2, showGridLines: false }] });
    cp.getCell(1, 4).value = "财务数据"; cp.getCell(1, 8).value = "订单数据";
    head(cp, 2, COPY_HEAD);
    copyRows(rows, y).forEach((r, i) => {
      [r.label, "SP", r.site, ...r.v].forEach((v, k) => { const x = cp.getCell(i + 3, k + 1); x.value = v ?? "-"; if (k > 2) { x.numFmt = NUM[COPY_FMT[k - 3]]; x.alignment = { horizontal: "right" }; } if (r.ytd) x.font = { bold: true }; });
    });
    COPY_HEAD.forEach((_, i) => { cp.getColumn(i + 1).width = i < 3 ? 10 : 14; });
  }

  const fs = wb.addWorksheet("结算文件", { views: [{ state: "frozen", ySplit: 1, showGridLines: false }] });
  head(fs, 1, ["站点", "拨款日", "周期开始", "周期天数", "总收入（本币）", "总花费（本币）", "总调整（本币）", "总拨款（本币）", "拨款（USD）", "汇率", "汇率来源", "进结算周期", "文件"]);
  files.forEach((f, i) => {
    const s = f.b.summary;
    [f.b.site, f.b.paydate, f.first ? "" : f.start, f.days, s.income, s.expense, s.adjust, s.payout, f.usd ?? "-", f.rate ?? "-", f.rateKind, f.b.off_chain ? "否" : "是", f.b.file].forEach((v, k) => { const x = fs.getCell(i + 2, k + 1); x.value = v; if (k >= 4 && k <= 8) x.numFmt = "#,##0.00"; if (k === 9) x.numFmt = "0.0000"; });
  });
  [8, 12, 12, 10, 16, 16, 16, 16, 14, 10, 12, 12, 40].forEach((w, i) => { fs.getColumn(i + 1).width = w; });
  return wb;
}
export async function exportSp(rows: ViewRow[], files: FileRow[]) {
  const wb = await buildSpBook(rows, files), ms = [...new Set(rows.map((r) => r.ym.replace("-", "")))].sort();
  const url = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })), a = document.createElement("a");
  a.href = url; a.download = exportName(`SP营收利润表_${ms.length > 1 ? `${ms[0]}-${ms[ms.length - 1]}` : ms[0]}.xlsx`); a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
