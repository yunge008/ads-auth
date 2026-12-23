// TK 财务订单面板服务端：读库内月度事实 + 飞书配置；回写飞书（默认关闭，fin_settings.writeback_enabled）。
import type { SupabaseClient } from "@supabase/supabase-js";
import { feishuToken, fs } from "./sample-digest-sheet.server";
import { cellText } from "./fin-panel/config";
import { computePanel } from "./fin-panel/compute";
import { tkCells, tkRowOf, type TkRow } from "./fin-panel/tk";
import { buildPair, COL_AN, colName, missingWarehouses, parseLayout, type Cell } from "./fin-panel/writeback";
import type { FeishuTables, PendingDoc, Row, SiteMonth } from "./fin-panel/types";

/** 商品信息表 + SKU匹配表-TK（wiki WOVdw1QOSiW4iVk1bYoclPEDnRe） */
const SS_PRODUCT = "MW6GsCj6UhAjWxtGigTcCZpDnSe";
/** 默认配置 / 汇总数据回写 / 广告费 / 其他费用 / 全站点汇总（wiki TJlewWPTXiWDOyk7OAVcDUNOnch） */
export const SS_CONFIG = "XqGUs0Ck0hBwSTttfQNcdPN4nWD";

type Sheet = { id: string; rows: number; cols: number };
type Tok = string;

export async function sheetsOf(tok: Tok, ss: string): Promise<Map<string, Sheet>> {
  const q = await fs<{ sheets: { sheet_id: string; title: string; grid_properties?: { row_count?: number; column_count?: number } }[] }>(
    tok, "GET", `/sheets/v3/spreadsheets/${ss}/sheets/query`,
  );
  return new Map(q.sheets.map((s) => [s.title, { id: s.sheet_id, rows: s.grid_properties?.row_count ?? 1, cols: s.grid_properties?.column_count ?? 1 }]));
}
const pick = (m: Map<string, Sheet>, names: string[]): Sheet => {
  for (const n of names) { const s = m.get(n); if (s) return s; }
  throw new Error(`飞书找不到 sheet「${names[0]}」，现有：${[...m.keys()].join("、")}`);
};
async function read(tok: Tok, ss: string, range: string, render = "UnformattedValue"): Promise<unknown[][]> {
  const d = await fs<{ valueRange: { values: unknown[][] | null } }>(
    tok, "GET", `/sheets/v2/spreadsheets/${ss}/values/${encodeURIComponent(range)}?valueRenderOption=${render}`,
  );
  return (d.valueRange.values ?? []).map((r) => r ?? []);
}

/** 读面板用到的飞书表；SKU 匹配表 1.7 万行，只留 skuIds 里的行 */
export async function readTables(tok: Tok, skuIds: Set<string>): Promise<FeishuTables> {
  const [sp, sc] = await Promise.all([sheetsOf(tok, SS_PRODUCT), sheetsOf(tok, SS_CONFIG)]);
  const prod = pick(sp, ["商品信息表"]), sku = pick(sp, ["SKU匹配表-TK"]);
  const cfg = pick(sc, ["默认配置表", "国家参数表"]), wb = pick(sc, ["汇总数据回写"]);
  const chunks: string[] = [];
  for (let a = 1; a <= sku.rows; a += 5000) chunks.push(`${sku.id}!A${a}:M${Math.min(sku.rows, a + 4999)}`);
  const [products, config, adCost, otherFees, layoutRows, ...parts] = await Promise.all([
    read(tok, SS_PRODUCT, `${prod.id}!A1:D${prod.rows}`),
    read(tok, SS_CONFIG, `${cfg.id}!A1:H19`),
    read(tok, SS_CONFIG, `${pick(sc, ["广告费"]).id}!A1:Z500`),
    read(tok, SS_CONFIG, `${pick(sc, ["其他费用（仓储、税筹）", "其他费用", "海外仓储费用"]).id}!A1:Z500`),
    read(tok, SS_CONFIG, `${wb.id}!A3:BM4`),
    ...chunks.map((r) => read(tok, SS_PRODUCT, r)),
  ]);
  const all = parts.flat();
  const idCol = (all[0] ?? []).findIndex((h) => cellText(h).replace(/[\s_]/g, "").toLowerCase() === "skuid");
  if (idCol < 0) throw new Error("飞书「SKU匹配表-TK」第 1 行找不到「SKU ID」列");
  const filled = (rows: unknown[][]) => rows.filter((r) => r.some((c) => c != null && c !== ""));
  return {
    products: filled(products), config, layoutRows,
    // 前两行是表头，位置不能动；后面只留有内容的行
    adCost: [...adCost.slice(0, 2), ...filled(adCost.slice(2))], otherFees: [...otherFees.slice(0, 2), ...filled(otherFees.slice(2))],
    skuMap: [all[0], ...all.slice(1).filter((r) => skuIds.has(cellText(r[idCol])))],
  };
}

export type Shop = { site: string; enabled: boolean };
export type Pending = PendingDoc & { site: string };
export type FinSettings = { writeback_enabled: boolean; summary_sheet: string; tk_sheet: string; last_writeback: unknown };
export type PanelPayload = { months: string[]; shops: Shop[]; facts: SiteMonth[]; pending: Pending[]; tables: FeishuTables; settings: FinSettings };

const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => {
  if (r.error) throw new Error(/fin_|schema cache|does not exist/i.test(r.error.message) ? `数据表未建（先执行 migration 20261223040000）：${r.error.message}` : r.error.message);
  return r.data as T;
};

export async function readSettings(db: SupabaseClient): Promise<FinSettings> {
  return must(await db.from("fin_settings").select("writeback_enabled,summary_sheet,tk_sheet,last_writeback").eq("id", 1).single()) as FinSettings;
}

/** months 为空 → 最近 3 个月 */
export async function loadPanel(db: SupabaseClient, months?: string[]): Promise<PanelPayload> {
  const tokP = feishuToken();
  const [idx, shops, settings] = await Promise.all([
    db.from("fin_month_facts").select("site,ym"), db.from("fin_shops").select("site,enabled"), readSettings(db),
  ]);
  const all = [...new Set((must(idx) as { ym: string }[]).map((r) => r.ym).filter((m) => m !== "pending"))].sort().reverse();
  const want = months?.length ? months.filter((m) => all.includes(m)) : all.slice(0, 3);
  const rows = must(await db.from("fin_month_facts").select("site,ym,refreshed_at,doc").in("ym", [...want, "pending"])) as unknown as (Omit<SiteMonth, "doc"> & { doc: unknown })[];
  const facts = rows.filter((r) => r.ym !== "pending") as SiteMonth[];
  const ids = new Set<string>();
  for (const f of facts) for (const l of f.doc.lines) ids.add(l[0]);
  return {
    months: all, shops: must(shops) as Shop[], facts, settings,
    pending: rows.filter((r) => r.ym === "pending").map((r) => ({ site: r.site, ...(r.doc as PendingDoc) })),
    tables: await readTables(await tokP, ids),
  };
}

// ───────────────────────── 回写 ─────────────────────────
const toFs = (c: Cell): unknown => (c.f ? { type: "formula", text: c.f } : c.v);
const blank = (v: unknown) => cellText(v) === "";
/** 原格内容写回去：公式要包成公式对象，否则变成文字 */
const keep = (v: unknown): unknown => (typeof v === "string" && v.startsWith("=") ? { type: "formula", text: v } : (v ?? ""));

async function writeRanges(tok: Tok, ss: string, ranges: { range: string; values: unknown[][] }[]) {
  for (let i = 0; i < ranges.length; i += 100) await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/values_batch_update`, { valueRanges: ranges.slice(i, i + 100) });
}

export type SummaryResult = { sheet: string; updated: string[]; appended: string[]; keptRate: string[] };
/**
 * 写「汇总数据回写」同布局的 sheet：同 月份+国家 已有 TTS1/TTS2 两行 → 原位覆盖；没有 → 追加到末尾。
 * 不动：AL/AM 人工列、BG 重复提示、已填的汇率 AN、本次算出来为空而表里已有值的格。
 * 有多组重复行时覆盖最后一组。
 */
export async function writeSummary(tok: Tok, ss: string, sheetName: string, rows: Row[], params: ReturnType<typeof computePanel>["config"]["params"]): Promise<SummaryResult> {
  const sheet = pick(await sheetsOf(tok, ss), [sheetName]);
  const old = await read(tok, ss, `${sheet.id}!A1:${colName(Math.min(sheet.cols, 90) - 1)}${sheet.rows}`, "Formula");
  const layout = parseLayout(old.slice(2, 4));
  const lost = missingWarehouses(rows, layout, params);
  if (lost.length) throw new Error(`已停止，飞书缺仓库列：${lost.map((x) => `${x.ym} ${x.country}「${x.wh}」${x.units} 件`).join("；")}`);
  const noRate = rows.filter((r) => !(r.rate > 0));
  if (noRate.length) throw new Error(`已停止，默认配置表没有汇率：${[...new Set(noRate.map((r) => r.country))].join("、")}`);

  const at = new Map<string, number>();
  let last = 4;
  old.forEach((r, i) => {
    if (r.some((c) => !blank(c))) last = Math.max(last, i + 1);
    const [ym, c, t] = [cellText(r[0]), cellText(r[1]).toUpperCase(), cellText(r[2])];
    const s = old[i + 1] ?? [];
    if (i >= 4 && t === "TTS1" && cellText(s[2]) === "TTS2" && cellText(s[0]) === ym && cellText(s[1]).toUpperCase() === c) at.set(`${ym}|${c}`, i + 1);
  });

  const out: { range: string; values: unknown[][] }[] = [];
  const res: SummaryResult = { sheet: sheetName, updated: [], appended: [], keptRate: [] };
  let next = last + 1;
  for (const r of [...rows].sort((a, b) => a.ym.localeCompare(b.ym))) {
    const key = `${r.ym} ${r.country}`;
    const found = at.get(`${r.ym}|${r.country}`);
    const n = found ?? next;
    if (!found) next += 2;
    (found ? res.updated : res.appended).push(key);
    const values = buildPair(r, layout, params[r.country], n).map((cells, k) => {
      const prev = found ? (old[n - 1 + k] ?? []) : [];
      return cells.map((c, i) => {
        if (i === COL_AN && !blank(prev[i])) {
          if (Math.abs(Number(cellText(prev[i])) - Number(c.v)) > 1e-9) res.keptRate.push(`${key} ${k ? "CN" : "本币"} ${cellText(prev[i])}（配置 ${c.v}）`);
          return keep(prev[i]);
        }
        return c.v === "" && !c.f && !blank(prev[i]) ? keep(prev[i]) : toFs(c);
      });
    });
    out.push({ range: `${sheet.id}!A${n}:AK${n + 1}`, values: values.map((v) => v.slice(0, 37)) });
    out.push({ range: `${sheet.id}!AN${n}:${colName(layout.g3 + 6)}${n + 1}`, values: values.map((v) => v.slice(COL_AN, layout.g3 + 7)) });
  }
  if (next - 1 > sheet.rows) await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/dimension_range`, { dimension: { sheetId: sheet.id, majorDimension: "ROWS", length: next - 1 - sheet.rows } });
  await writeRanges(tok, ss, out);
  return res;
}

export type TkResult = { sheet: string; updated: string[]; skipped: string[] };
/** 写「全站点汇总YYYY」：只改已有的 TK 站点行 D:N；表里没有的 月份×站点 跳过并列出 */
export async function writeTk(tok: Tok, ss: string, sheetName: string, rows: TkRow[]): Promise<TkResult> {
  const sheet = pick(await sheetsOf(tok, ss), [sheetName]);
  const old = await read(tok, ss, `${sheet.id}!A1:N${sheet.rows}`);
  const head = (old[1] ?? []).map((v) => cellText(v).replace(/[\s（）()]/g, "").toLowerCase());
  const expect: [number, string][] = [[3, "gmv"], [4, "毛利"], [7, "gmv"], [8, "毛利"], [10, "广告"], [12, "订单量"], [13, "客单"]];
  const bad = expect.filter(([i, k]) => !head[i]?.includes(k));
  if (bad.length) throw new Error(`飞书「${sheetName}」第 2 行列位变了：${bad.map(([i, k]) => `${colName(i)} 应为${k}`).join("、")}`);
  let ym = "", plat = "";
  const at = new Map<string, number>();
  old.forEach((r, i) => {
    if (i < 2) return;
    const m = cellText(r[0]), p = cellText(r[1]), s = cellText(r[2]);
    if (m) { const d = m.replace(/\D/g, ""); ym = d.length === 6 ? `${d.slice(0, 4)}-${d.slice(4)}` : ""; }
    if (p) plat = p.toUpperCase();
    if (ym && plat === "TK" && s && !/小计|总计|合计/.test(s)) at.set(`${ym}|${s.toUpperCase()}`, i + 1);
  });
  const res: TkResult = { sheet: sheetName, updated: [], skipped: [] };
  const out = rows.flatMap((t) => {
    const n = at.get(`${t.ym}|${t.country}`);
    (n ? res.updated : res.skipped).push(`${t.ym} ${t.country}`);
    return n ? [{ range: `${sheet.id}!D${n}:N${n}`, values: [tkCells(t, n).map(toFs)] }] : [];
  });
  await writeRanges(tok, ss, out);
  return res;
}

/** 回写指定月份；数据超过 30 小时没刷新的 店铺×月份 不写 */
export async function writeback(db: SupabaseClient, months: string[]) {
  const settings = await readSettings(db);
  if (!settings.writeback_enabled) return { skipped: "回写未开启（fin_settings.writeback_enabled = false）" };
  const p = await loadPanel(db, months);
  const stale = p.facts.filter((f) => Date.now() - Date.parse(f.refreshed_at) > 30 * 3600_000).map((f) => `${f.ym} ${f.site}`);
  const { rows, config } = computePanel(p.facts.filter((f) => !stale.includes(`${f.ym} ${f.site}`)), p.tables);
  const tok = await feishuToken();
  const summary = await writeSummary(tok, SS_CONFIG, settings.summary_sheet, rows, config.params);
  const tk: TkResult[] = [];
  for (const y of [...new Set(rows.map((r) => r.ym.slice(0, 4)))]) {
    tk.push(await writeTk(tok, SS_CONFIG, settings.tk_sheet.replace("{yyyy}", y), rows.filter((r) => r.ym.startsWith(y)).map(tkRowOf)));
  }
  const done = { at: new Date().toISOString(), months, summary, tk, stale };
  await db.from("fin_settings").update({ last_writeback: done }).eq("id", 1);
  return done;
}
