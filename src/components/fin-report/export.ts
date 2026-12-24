// 导出 Excel：行列位置同 finance-order「主汇总回传 / 回写TK总表」（分月回写表第 4 行表头、第 5 行起数据；全站点汇总第 2 行表头），公式与数值都写。
// 数字格式跟页面一致：金额整数、件均与 ROI 2 位、占比 %；单元格里仍是完整数值。
import type { Borders, Cell as XCell, CellValue, Worksheet } from "exceljs";
import { exportName } from "@/lib/exportName";
import { sortCountry } from "@/lib/fin-panel/compute";
import { MISSING, missingCols } from "@/lib/fin-panel/fees";
import { TK_HEADERS, tkCells } from "@/lib/fin-panel/tk";
import { pairOf, tkLine, type Line } from "@/lib/fin-panel/total";
import { COL_AN, headersOf, type Cell, type Layout } from "@/lib/fin-panel/writeback";
import type { SiteParam } from "@/lib/fin-panel/types";

const INT = "#,##0", DEC2 = "#,##0.00", PCT = "0.00%", RATE = "#,##0.####";
const HEAD = "FF1F2937", GROUP = ["FFDBEAFE", "FFFCE7F3", "FFDCFCE7", "FFFEF3C7", "FFEDE9FE"], TOTAL_BG = "FFF1F5F9";
const LINE = { style: "thin", color: { argb: "FFD1D5DB" } } as const;
const fill = (argb: string) => ({ type: "pattern", pattern: "solid", fgColor: { argb } }) as const;
/** 金额：小于 1 留 2 位，其余整数 */
const money = (v: number) => (v !== 0 && Math.abs(v) < 1 ? DEC2 : INT);

const valueOf = (c: Cell): CellValue => (c.f ? { formula: c.f.slice(1), result: c.v } : c.v === "" ? null : c.v);

/** 与页面「分月回写表」同一套规则 */
function fmtPair(v: number, i: number, sub: boolean, g3: number): string {
  if (i === COL_AN) return RATE;
  if (sub) return [29, 35, g3 + 1].includes(i) ? DEC2 : PCT;
  if ([7, 26, 36].includes(i)) return PCT;
  return [9, 27, 35, g3 + 6].includes(i) ? DEC2 : money(v);
}

function title(ws: Worksheet, text: string) {
  ws.getCell(1, 1).value = text;
  ws.getCell(1, 1).font = { bold: true, size: 14 };
  ws.getRow(1).height = 24;
}

function header(ws: Worksheet, row: number, heads: string[]) {
  heads.forEach((h, i) => {
    const c = ws.getCell(row, i + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = fill(HEAD);
    c.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    c.border = { left: LINE, right: LINE };
  });
}

function style(c: XCell, o: { fmt?: string; left?: boolean; total?: boolean; muted?: boolean; red?: boolean; border: Partial<Borders> }) {
  if (o.fmt) c.numFmt = o.fmt;
  c.alignment = { horizontal: o.left ? "center" : "right", vertical: "middle" };
  c.font = { bold: o.total && !o.muted, color: { argb: o.red ? "FFDC2626" : o.muted ? "FF6B7280" : "FF111827" } };
  if (o.total) c.fill = fill(TOTAL_BG);
  c.border = o.border;
}

export async function buildPanelBook(lines: Line[], layout: Layout, params: Record<string, SiteParam>) {
  const { default: ExcelJS } = await import("exceljs");
  const sorted = [...lines].sort((a, b) => a.ym.localeCompare(b.ym) || Number(b.total) - Number(a.total) || sortCountry(a.country, b.country));
  const ms = [...new Set(sorted.map((r) => r.ym))];
  const span = ms.length > 1 ? `${ms[0]} ～ ${ms[ms.length - 1]}` : ms[0];
  const wb = new ExcelJS.Workbook();
  const g3 = layout.g3;

  const main = wb.addWorksheet("分月回写表", { views: [{ state: "frozen", xSplit: 3, ySplit: 4, showGridLines: false }] });
  title(main, `TK 营收利润表 · 分月回写表　${span}`);
  const groups: Array<[string, number, number]> = [["财务（结算）", 3, 15], ["平台费用", 16, 23], ["订单", 24, COL_AN], ["发货仓件数", COL_AN + 1, g3 - 1], ["财务件数与成本（RMB）", g3, g3 + 6]];
  groups.forEach(([name, a, b], k) => {
    // 不合并单元格：冻结 + 筛选时合并格会错位，用同色底 + 首格文字表示分组
    for (let i = a; i <= b; i++) main.getCell(3, i + 1).fill = fill(GROUP[k]);
    main.getCell(3, a + 1).value = name;
    main.getCell(3, a + 1).font = { bold: true };
  });
  const heads = headersOf(layout);
  header(main, 4, heads);
  main.getRow(4).height = 48;
  heads.forEach((h, i) => { main.getColumn(i + 1).width = i < 3 ? 9 : i > COL_AN && i < g3 ? 13 : h.length > 7 ? 14 : 11.5; });
  const starts = new Set([0, ...groups.map((g) => g[1])]);
  sorted.forEach((r, k) => {
    const n = 5 + k * 2, miss = missingCols(r);
    pairOf(r, layout, params, n).forEach((cells, sub) => {
      for (let i = 0; i <= g3 + 6; i++) {
        const lack = sub === 1 && miss.has(i);
        const c: Cell = lack ? { v: MISSING } : cells[i] ?? { v: "" }, x = main.getCell(n + sub, i + 1);
        x.value = valueOf(c);
        const num = typeof c.v === "number";
        style(x, {
          fmt: num ? fmtPair(c.v as number, i, sub === 1, g3) : undefined, left: i < 3, total: r.total, muted: sub === 1,
          red: lack || (num && !sub && (i === 6 || i === 25) && (c.v as number) < 0),
          border: { ...(sub ? { bottom: LINE } : {}), ...(starts.has(i) ? { left: LINE } : {}), ...(i === g3 + 6 ? { right: LINE } : {}) },
        });
      }
    });
  });

  const tk = wb.addWorksheet("全站点汇总", { views: [{ state: "frozen", xSplit: 3, ySplit: 2, showGridLines: false }] });
  title(tk, `TK 营收利润表 · 全站点汇总（USD）　${span}`);
  header(tk, 2, TK_HEADERS);
  tk.getRow(2).height = 28;
  TK_HEADERS.forEach((_, i) => { tk.getColumn(i + 1).width = i < 3 ? 9 : i === 10 ? 17 : 12.5; });
  const FMT = [money, money, PCT, DEC2, money, money, PCT, money, DEC2, INT, DEC2];
  sorted.forEach((r, k) => {
    const t = tkLine(r), n = 3 + k, lack = missingCols(r).has(8);
    const cells: Cell[] = [{ v: t.ym.replace("-", "") }, { v: "TK" }, { v: t.country }, ...tkCells(t, n)];
    cells.forEach((c, i) => {
      const x = tk.getCell(n, i + 1), f = FMT[i - 3];
      x.value = valueOf(c);
      style(x, {
        // 广告费仍是数字，「飞书缺失」只在格式里
        fmt: lack && i === 10 ? `${INT}" ${MISSING}"` : typeof c.v !== "number" ? undefined : typeof f === "function" ? f(c.v) : f, left: i < 3, total: r.total,
        red: (lack && i === 10) || ((i === 4 || i === 8) && (c.v as number) < 0),
        border: { bottom: LINE, ...(i === 0 || i === 3 || i === 7 ? { left: LINE } : {}), ...(i === TK_HEADERS.length - 1 ? { right: LINE } : {}) },
      });
    });
  });
  for (const ws of [main, tk]) ws.pageSetup = { orientation: "landscape", paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  return { wb, months: ms.map((m) => m.replace("-", "")) };
}

export async function exportPanel(lines: Line[], layout: Layout, params: Record<string, SiteParam>) {
  const { wb, months } = await buildPanelBook(lines, layout, params);
  const buf = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = exportName(`TK营收利润表_${months.length > 1 ? `${months[0]}-${months[months.length - 1]}` : months[0]}.xlsx`);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
