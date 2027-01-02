// 明细整理、对账、写 xlsx。
import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";

// 与 supabase/functions/_shared/gmv-max-export.ts 的 orderColumns 同顺序：固定列在前，其余按字母。
export const PREFERRED_COLUMNS = ["advertiser_id", "advertiser_name", "country", "campaign_id", "campaign_name", "campaign_operation_status", "item_group_id", "item_id", "stat_time_day"];
// 必须存成文本的 ID 列（另外所有以 _id 结尾的列也按文本存）。
export const ID_COLUMNS = ["advertiser_id", "campaign_id", "item_group_id", "item_id"];
// 这些列即使长得像数字也保持文本（名称、状态、日期、币种）。
const TEXT_COLUMNS = new Set(["advertiser_name", "country", "campaign_name", "campaign_operation_status", "stat_time_day", "currency",
  "tt_account_name", "tt_account_authorization_type", "shop_content_type", "creative_delivery_status"]);

export const isTextColumn = (key) => ID_COLUMNS.includes(key) || /_id$/.test(key) || TEXT_COLUMNS.has(key);
const NUMERIC = /^-?\d+(\.\d+)?$/;
export const toNumber = (v) => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0; };
const round2 = (n) => Math.round(n * 100) / 100;

export function orderColumns(rows) {
  const keys = new Set();
  for (const row of rows) for (const k of Object.keys(row)) keys.add(k);
  return [...PREFERRED_COLUMNS.filter((k) => keys.has(k)), ...[...keys].filter((k) => !PREFERRED_COLUMNS.includes(k)).sort()];
}

/** 单元格值：ID 等文本列一律字符串；其余数字样式（≤15 位）转数字；对象转 JSON。 */
export function cellValue(key, v) {
  if (v == null) return null;
  if (typeof v === "object") return JSON.stringify(v);
  if (isTextColumn(key)) return String(v);
  if (typeof v === "number") return v;
  const s = String(v);
  if (NUMERIC.test(s) && s.replace(/[-.]/g, "").length <= 15) return Number(s);
  return s;
}

/**
 * 按 campaign_id 汇总明细的 cost / gross_revenue，与接口第一片的 campaign_totals 比。
 * 返回 { status: "一致" | "有差异" | "未对账", diffs, detailCost, detailGmv, orders }
 */
export function reconcile(rows, campaignTotals, tolerance = 0.01) {
  const byId = new Map();
  let detailCost = 0, detailGmv = 0, orders = 0;
  for (const r of rows) {
    const id = String(r.campaign_id ?? "");
    const t = byId.get(id) ?? { cost: 0, gmv: 0, name: "" };
    const c = toNumber(r.cost), g = toNumber(r.gross_revenue);
    t.cost += c; t.gmv += g; if (!t.name && r.campaign_name) t.name = String(r.campaign_name);
    byId.set(id, t);
    detailCost += c; detailGmv += g; orders += toNumber(r.orders);
  }
  const base = { detailCost: round2(detailCost), detailGmv: round2(detailGmv), orders: Math.round(orders) };
  if (!Array.isArray(campaignTotals)) return { status: "未对账", diffs: [], ...base };
  const totals = new Map(campaignTotals.map((t) => [String(t.campaign_id), t]));
  const ids = [...new Set([...byId.keys(), ...totals.keys()])].sort();
  const diffs = [];
  for (const id of ids) {
    const d = byId.get(id) ?? { cost: 0, gmv: 0, name: "" };
    const t = totals.get(id);
    const tc = toNumber(t?.cost), tg = toNumber(t?.gross_revenue);
    const costDiff = round2(d.cost - tc), gmvDiff = round2(d.gmv - tg);
    if (Math.abs(d.cost - tc) > tolerance || Math.abs(d.gmv - tg) > tolerance) {
      diffs.push({
        campaign_id: id, campaign_name: d.name,
        note: !t ? "汇总里没有此 campaign" : !byId.has(id) ? "明细里没有此 campaign" : "",
        detail_cost: round2(d.cost), total_cost: round2(tc), cost_diff: costDiff,
        detail_gmv: round2(d.gmv), total_gmv: round2(tg), gmv_diff: gmvDiff,
      });
    }
  }
  return { status: diffs.length ? "有差异" : "一致", diffs, ...base };
}

function styleHeader(ws) {
  const row = ws.getRow(1);
  row.font = { bold: true };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFEFEF" } };
  ws.views = [{ state: "frozen", ySplit: 1 }];
}

/**
 * 写 xlsx：先写同目录临时文件，再改名为正式文件名（中途失败不会留下正式文件）。
 * @returns {Promise<void>}
 */
export async function writeWorkbook(file, { site, advertiserId, advertiserName, startDate, endDate, rows, rec, exportedAt }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "gmvmax-export";

  const cols = orderColumns(rows);
  const ws = wb.addWorksheet("明细");
  ws.columns = cols.map((key) => ({
    header: key, key,
    width: Math.min(40, Math.max(12, key.length + 2, key === "campaign_name" ? 30 : 0)),
    style: isTextColumn(key) ? { numFmt: "@" } : {},
  }));
  for (const r of rows) {
    const obj = {};
    for (const k of cols) obj[k] = cellValue(k, r[k]);
    ws.addRow(obj);
  }
  styleHeader(ws);

  const sum = wb.addWorksheet("汇总");
  sum.columns = [{ header: "项目", key: "k", width: 18 }, { header: "值", key: "v", width: 48 }];
  const recText = rec.status === "有差异" ? `有差异（${rec.diffs.length} 个 campaign，见「对账差异」）`
    : rec.status === "未对账" ? "未对账（接口没有返回 campaign_totals）" : "一致（差额都 ≤ 0.01）";
  const currency = rows.find((r) => r.currency)?.currency ?? "";
  const info = [
    ["站点", site], ["广告户ID", advertiserId], ["广告户名称", advertiserName], ["日期", `${startDate} ~ ${endDate}`],
    ["行数", rows.length === 0 ? "0 行" : rows.length], ["花费", rec.detailCost], ["GMV", rec.detailGmv], ["订单", rec.orders],
    ["币种", currency], ["对账", recText], ["导出时间", exportedAt],
  ];
  for (const [k, v] of info) sum.addRow({ k, v });
  sum.getCell("B3").numFmt = "@";
  sum.getCell("B3").value = String(advertiserId); // 广告户ID 文本
  styleHeader(sum);

  if (rec.diffs.length) {
    const d = wb.addWorksheet("对账差异");
    d.columns = [
      { header: "campaign_id", key: "campaign_id", width: 22, style: { numFmt: "@" } },
      { header: "campaign_name", key: "campaign_name", width: 30 },
      { header: "说明", key: "note", width: 20 },
      { header: "明细花费", key: "detail_cost", width: 12 }, { header: "汇总花费", key: "total_cost", width: 12 }, { header: "花费差", key: "cost_diff", width: 10 },
      { header: "明细GMV", key: "detail_gmv", width: 12 }, { header: "汇总GMV", key: "total_gmv", width: 12 }, { header: "GMV差", key: "gmv_diff", width: 10 },
    ];
    for (const x of rec.diffs) d.addRow({ ...x, campaign_id: String(x.campaign_id) });
    styleHeader(d);
  }

  const dir = path.dirname(file);
  const tmp = path.join(dir, `~${path.basename(file, ".xlsx")}.${process.pid}.partial.xlsx`);
  try {
    await wb.xlsx.writeFile(tmp);
    try {
      fs.renameSync(tmp, file);
    } catch (e) {
      if (e.code === "EPERM" || e.code === "EBUSY" || e.code === "EACCES") {
        throw new Error(`无法写入 ${path.basename(file)}（文件可能在 Excel 里开着，关掉后重跑）`);
      }
      throw e;
    }
  } finally {
    if (fs.existsSync(tmp)) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
  }
}
