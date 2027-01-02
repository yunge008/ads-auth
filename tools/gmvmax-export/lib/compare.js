// 网页导出（Ads Manager → GMV Max → Creatives → Export → Aggregated）与接口明细（gmvmax.js 存的文件）对照。
// 对照键 = campaign_id | SPU ID | Post ID。接口 item_id = "-1" 是商品卡（src/lib/gmv-max-material.server.ts 同口径，
// VN 6 月 399/399 个商品卡键金额一致），网页商品卡的 Post ID 是 N/A → 两边都记成 -1。
// 网页是整月合计（每行一个 素材×campaign×商品），接口是按天 → 接口按键求和后再比。
import ExcelJS from "exceljs";

export const WEB_TRUNCATE_ROWS = 100_000; // 负责人 01-02：网页导出超过 10 万行会截断，属正常
const round2 = (n) => Math.round(n * 100) / 100;
const normHeader = (h) => String(h ?? "").replace(/\s+/g, "").toLowerCase();
const cellText = (v) => {
  if (v == null) return "";
  if (typeof v === "object") {
    if ("richText" in v) return v.richText.map((t) => t.text).join("");
    if ("text" in v) return String(v.text);
    if ("result" in v) return String(v.result ?? "");
    if (v instanceof Date) return v.toISOString();
  }
  return String(v);
};
export const num = (v) => {
  const s = cellText(v).replace(/,/g, "").trim();
  if (!s || s === "-" || /^n\/?a$/i.test(s)) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};
const idText = (v) => {
  const s = cellText(v).trim();
  if (!s || s === "-" || /^n\/?a$/i.test(s)) return "";
  // 万一 Excel 把长 ID 存成了数字（科学计数法），精度已经丢了：原样保留文字，对照时会显示成对不上
  return s;
};
const vidKey = (s) => (s === "" || s === "-1" ? "-1" : s);

// 网页导出表头（英文界面；中文界面的列名按 src/lib/adExcel.ts 同口径兼容）
const WEB_COLS = {
  vid: ["postid", "作品id", "视频id", "videoid"],
  campaign_id: ["campaignid", "推广系列id", "广告计划id"],
  campaign_name: ["campaignname", "推广系列名称", "广告计划名称"],
  product_id: ["spuid", "productid", "商品id"],
  creative_type: ["creativetype", "创意作品类型", "创意类型"],
  cost: ["cost", "成本", "花费"],
  orders: ["skuorders", "orders(sku)", "sku订单数"],
  gross_revenue: ["grossrevenue", "总收入"],
  currency: ["currency", "货币"],
};

/** 读网页导出的 xlsx（第一个有 Post ID / Campaign ID 表头的 sheet）。 */
export async function readWebFile(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  for (const ws of wb.worksheets) {
    let headerRow = 0, idx = {};
    for (let r = 1; r <= Math.min(10, ws.rowCount) && !headerRow; r++) {
      const vals = ws.getRow(r).values.map((v) => normHeader(cellText(v)));
      const found = {};
      for (const [k, names] of Object.entries(WEB_COLS)) { const i = vals.findIndex((v) => names.includes(v)); if (i > 0) found[k] = i; }
      if (found.campaign_id && found.cost && found.gross_revenue && (found.vid || found.product_id)) { headerRow = r; idx = found; }
    }
    if (!headerRow) continue;
    const missing = ["vid", "campaign_id", "product_id", "cost", "orders", "gross_revenue"].filter((k) => !idx[k]);
    const rows = [];
    for (let r = headerRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const get = (k) => (idx[k] ? row.getCell(idx[k]).value : null);
      const cid = idText(get("campaign_id"));
      if (!cid && !num(get("cost")) && !num(get("gross_revenue"))) continue; // 空行 / 说明行
      rows.push({
        campaign_id: cid, campaign_name: cellText(get("campaign_name")), product_id: idText(get("product_id")),
        vid: vidKey(idText(get("vid"))), creative_type: cellText(get("creative_type")),
        cost: num(get("cost")), orders: num(get("orders")), gross_revenue: num(get("gross_revenue")), currency: cellText(get("currency")),
      });
    }
    return { sheet: ws.name, rows, missing };
  }
  throw new Error("文件里没找到 Post ID / Campaign ID / Cost / Gross revenue 表头");
}

/** 读 gmvmax.js 存的接口明细（「明细」sheet）。 */
export async function readApiFile(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.getWorksheet("明细");
  if (!ws) throw new Error("接口文件里没有「明细」sheet");
  const head = ws.getRow(1).values.map((v) => cellText(v));
  const col = (k) => head.indexOf(k);
  const rows = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const get = (k) => (col(k) > 0 ? row.getCell(col(k)).value : null);
    rows.push({
      campaign_id: idText(get("campaign_id")), campaign_name: cellText(get("campaign_name")), product_id: idText(get("item_group_id")),
      vid: vidKey(idText(get("item_id"))), cost: num(get("cost")), orders: num(get("orders")), gross_revenue: num(get("gross_revenue")), currency: cellText(get("currency")),
    });
  }
  return { rows };
}

function group(rows, keyOf) {
  const m = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    const t = m.get(k) ?? { cost: 0, orders: 0, gmv: 0, name: "", n: 0, sample: r };
    t.cost += r.cost; t.orders += r.orders; t.gmv += r.gross_revenue; t.n++;
    if (!t.name && r.campaign_name) t.name = r.campaign_name;
    m.set(k, t);
  }
  return m;
}
const sum = (rows) => rows.reduce((t, r) => ({ cost: t.cost + r.cost, orders: t.orders + r.orders, gmv: t.gmv + r.gross_revenue }), { cost: 0, orders: 0, gmv: 0 });

/**
 * 对照。tolerance 0.01 与接口对账同口径；差额 ≤ 0.05 另标「舍入」（网页每行两位小数、接口按天相加）。
 * 返回 { totals, campaigns, keys, counts, truncated, status }
 */
export function compare(webRows, apiRows, { tolerance = 0.01 } = {}) {
  const truncated = webRows.length >= WEB_TRUNCATE_ROWS;
  const W = sum(webRows), A = sum(apiRows);
  const diffRow = (w, a) => {
    const d = { cost: round2((w?.cost ?? 0) - (a?.cost ?? 0)), gmv: round2((w?.gmv ?? 0) - (a?.gmv ?? 0)), orders: Math.round((w?.orders ?? 0) - (a?.orders ?? 0)) };
    const bad = Math.abs((w?.cost ?? 0) - (a?.cost ?? 0)) > tolerance || Math.abs((w?.gmv ?? 0) - (a?.gmv ?? 0)) > tolerance || d.orders !== 0;
    const rounding = bad && d.orders === 0 && Math.abs(d.cost) <= 0.05 && Math.abs(d.gmv) <= 0.05;
    return { d, bad, rounding };
  };
  const out = (w, a) => ({ web_cost: round2(w?.cost ?? 0), api_cost: round2(a?.cost ?? 0), web_gmv: round2(w?.gmv ?? 0), api_gmv: round2(a?.gmv ?? 0), web_orders: Math.round(w?.orders ?? 0), api_orders: Math.round(a?.orders ?? 0) });
  const onlyNote = (w, a) => (!w ? (truncated ? "只在接口（网页截断，可能是没导出来）" : "只在接口") : !a ? "只在网页" : "");

  const wc = group(webRows, (r) => r.campaign_id), ac = group(apiRows, (r) => r.campaign_id);
  const campaigns = [...new Set([...wc.keys(), ...ac.keys()])].sort().map((id) => {
    const w = wc.get(id), a = ac.get(id), x = diffRow(w, a);
    return { campaign_id: id, campaign_name: w?.name || a?.name || "", ...out(w, a), cost_diff: x.d.cost, gmv_diff: x.d.gmv, orders_diff: x.d.orders, ok: !x.bad, note: onlyNote(w, a) || (x.bad ? (x.rounding ? "舍入" : "有差异") : "一致") };
  });

  const key = (r) => `${r.campaign_id}|${r.product_id}|${r.vid}`;
  const wk = group(webRows, key), ak = group(apiRows, key);
  const counts = { same: 0, rounding: 0, diff: 0, onlyWeb: 0, onlyApi: 0, webDup: [...wk.values()].filter((t) => t.n > 1).length };
  const keys = [];
  for (const k of new Set([...wk.keys(), ...ak.keys()])) {
    const w = wk.get(k), a = ak.get(k);
    const x = diffRow(w, a);
    if (!w) counts.onlyApi++; else if (!a) counts.onlyWeb++; else if (!x.bad) { counts.same++; continue; } else if (x.rounding) counts.rounding++; else counts.diff++;
    const [campaign_id, product_id, vid] = k.split("|");
    keys.push({ campaign_id, campaign_name: w?.name || a?.name || "", product_id, vid: vid === "-1" ? "商品卡" : vid, ...out(w, a), cost_diff: x.d.cost, gmv_diff: x.d.gmv, orders_diff: x.d.orders, note: onlyNote(w, a) || (x.rounding ? "舍入" : "有差异") });
  }
  keys.sort((p, q) => Math.abs(q.cost_diff) + Math.abs(q.gmv_diff) - (Math.abs(p.cost_diff) + Math.abs(p.gmv_diff)));
  const tot = diffRow(W, A);
  const bad = counts.diff || counts.onlyWeb || counts.onlyApi || campaigns.some((c) => c.note !== "一致" && c.note !== "舍入");
  const status = bad ? (truncated ? "有差异（网页截断）" : "有差异") : "一致";
  return {
    truncated, status, counts, campaigns, keys,
    totals: { web: { rows: webRows.length, cost: round2(W.cost), gmv: round2(W.gmv), orders: Math.round(W.orders) }, api: { rows: apiRows.length, cost: round2(A.cost), gmv: round2(A.gmv), orders: Math.round(A.orders) }, diff: tot.d },
  };
}

function sheet(wb, name, cols, rows) {
  const ws = wb.addWorksheet(name);
  ws.columns = cols.map(([header, key, width = 14, text = false]) => ({ header, key, width, style: text ? { numFmt: "@" } : {} }));
  for (const r of rows) ws.addRow(r);
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  return ws;
}

export async function writeCompareWorkbook(file, { site, advertiserId, startDate, endDate, webFile, apiFile, res }) {
  const wb = new ExcelJS.Workbook();
  const { web, api, diff } = res.totals;
  sheet(wb, "汇总", [["项目", "k", 22], ["网页", "w", 18], ["接口", "a", 18], ["网页−接口", "d", 14]], [
    { k: "站点 / 广告户", w: site, a: advertiserId },
    { k: "日期", w: `${startDate} ~ ${endDate}` },
    { k: "文件", w: webFile, a: apiFile },
    { k: "行数", w: web.rows, a: api.rows, d: "网页按月合计，接口按天" },
    { k: "花费", w: web.cost, a: api.cost, d: diff.cost },
    { k: "GMV", w: web.gmv, a: api.gmv, d: diff.gmv },
    { k: "SKU 订单", w: web.orders, a: api.orders, d: diff.orders },
    { k: "网页截断", w: res.truncated ? `是（≥ ${WEB_TRUNCATE_ROWS} 行，合计不可比）` : "否" },
    { k: "素材键 一致", w: res.counts.same },
    { k: "素材键 舍入（差额 ≤ 0.05）", w: res.counts.rounding },
    { k: "素材键 有差异", w: res.counts.diff },
    { k: "素材键 只在网页", w: res.counts.onlyWeb },
    { k: "素材键 只在接口", w: res.counts.onlyApi },
    { k: "网页同一键多行", w: res.counts.webDup },
    { k: "结果", w: res.status },
  ]);
  const money = [["网页花费", "web_cost"], ["接口花费", "api_cost"], ["花费差", "cost_diff", 10], ["网页GMV", "web_gmv"], ["接口GMV", "api_gmv"], ["GMV差", "gmv_diff", 10], ["网页订单", "web_orders", 10], ["接口订单", "api_orders", 10], ["订单差", "orders_diff", 8], ["说明", "note", 30]];
  sheet(wb, "按campaign", [["campaign_id", "campaign_id", 20, true], ["campaign_name", "campaign_name", 30], ...money], res.campaigns);
  sheet(wb, "按素材差异", [["campaign_id", "campaign_id", 20, true], ["campaign_name", "campaign_name", 26], ["SPU ID", "product_id", 22, true], ["Post ID", "vid", 22, true], ...money], res.keys);
  await wb.xlsx.writeFile(file);
}

/** 两个文件都在就出对照文件；返回 { status, file } 或 null（缺一边）。 */
export async function compareFiles({ site, advertiserId, startDate, endDate, webFile, apiFile, outFile, fs, path }) {
  if (!fs.existsSync(webFile) || !fs.existsSync(apiFile)) return null;
  const [w, a] = await Promise.all([readWebFile(webFile), readApiFile(apiFile)]);
  const res = compare(w.rows, a.rows);
  await writeCompareWorkbook(outFile, { site, advertiserId, startDate, endDate, webFile: path.basename(webFile), apiFile: path.basename(apiFile), res });
  return { status: res.status, file: outFile, res, missing: w.missing };
}
