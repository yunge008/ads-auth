// TK 营收利润表面板服务端：读库内月度事实 + 飞书配置；回写飞书（默认关闭，fin_settings.writeback_enabled）。
import type { SupabaseClient } from "@supabase/supabase-js";
import { feishuToken, fs } from "./sample-digest-sheet.server";
import { syncSpTables } from "./sp-fin.server";
import { cellText } from "./fin-panel/config";
import { missingFees, type MissingFee } from "./fin-panel/fees";
import { refMonth } from "./fin-panel/forecast";
import { SETTLED_ENOUGH, settleRate, settleText } from "./fin-panel/settle";
import { computePanel } from "./fin-panel/compute";
import { tkCells, tkRowOf, type TkRow } from "./fin-panel/tk";
import { buildPair, canWriteback, COL_AN, HIST_TIP, colName, missingWarehouses, parseLayout, type Cell } from "./fin-panel/writeback";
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

/** 读面板用到的飞书表；SKU 匹配表 1.7 万行：给了 skuIds 只留里面的行，不给 = 全部行但只留计算要用的两列（其余置空，列位置不变） */
export async function readTables(tok: Tok, skuIds?: Set<string>): Promise<FeishuTables> {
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
  const sellerCol = (all[0] ?? []).findIndex((h) => cellText(h).replace(/[\s_]/g, "").toLowerCase() === "商家sku");
  if (sellerCol < 0) throw new Error("飞书「SKU匹配表-TK」第 1 行找不到「商家SKU」列");
  const slim = (r: unknown[]) => { const o: unknown[] = Array(Math.max(idCol, sellerCol) + 1).fill(null); o[idCol] = r[idCol]; o[sellerCol] = r[sellerCol]; return o; };
  const filled = (rows: unknown[][]) => rows.filter((r) => r.some((c) => c != null && c !== ""));
  return {
    products: filled(products), config, layoutRows,
    // 前两行是表头，位置不能动；后面只留有内容的行
    adCost: [...adCost.slice(0, 2), ...filled(adCost.slice(2))], otherFees: [...otherFees.slice(0, 2), ...filled(otherFees.slice(2))],
    skuMap: [all[0], ...(skuIds ? all.slice(1).filter((r) => skuIds.has(cellText(r[idCol]))) : all.slice(1).filter((r) => cellText(r[idCol])).map(slim))],
  };
}

export type TablesPayload = { tables: FeishuTables; syncedAt: string };
/** 现读飞书并存成当天这一份；表还没建（migration 20261225160000）就只返回不存 */
export async function syncTables(db: SupabaseClient): Promise<TablesPayload> {
  const syncedAt = new Date().toISOString();
  const tables = await readTables(await feishuToken());
  const { error } = await db.from("fin_feishu_snapshot").upsert({ id: 1, tables, synced_at: syncedAt });
  if (error) console.error("[fin-panel] 飞书配置没存下来", error.message);
  return { tables, syncedAt };
}
/** 库里存的飞书配置；还没有就现读一次 */
export async function loadTables(db: SupabaseClient): Promise<TablesPayload> {
  const { data } = await db.from("fin_feishu_snapshot").select("tables,synced_at").eq("id", 1).maybeSingle();
  return data ? { tables: data.tables as FeishuTables, syncedAt: data.synced_at as string } : syncTables(db);
}
/** 每日同步：1 小时内同步过就跳过（06:52 不重复 06:40；前一晚点过刷新不影响早上同步）；连续两天没同步成才返回 alert（页面上看得到日期，一天失败不打扰） */
export async function dailySyncTables(db: SupabaseClient): Promise<{ error?: string; alert?: string }> {
  const { data, error } = await db.from("fin_feishu_snapshot").select("synced_at").eq("id", 1).maybeSingle();
  if (error) return { error: `营收利润表飞书配置：${error.message}` };
  const age = data ? Date.now() - Date.parse(data.synced_at as string) : Infinity;
  if (age < 3600_000) return {};
  try {
    const { tables } = await syncTables(db);
    // SP 表跟着同步；失败只记日志，页面沿用上一份并显示同步时间
    await syncSpTables(db, tables.products).catch((e: Error) => console.error("[sp-fin] 飞书没同步成", e.message));
    return {};
  } catch (e) {
    const msg = `营收利润表飞书配置同步失败：${(e as Error).message}`;
    return { error: msg, alert: age > 40 * 3600_000 && age < Infinity ? msg : undefined };
  }
}

export type Shop = { site: string; enabled: boolean };
export type Pending = PendingDoc & { site: string };
export type FinSettings = { writeback_enabled: boolean; summary_sheet: string; tk_sheet: string; last_writeback: unknown };
export type PanelPayload = { months: string[]; shops: Shop[]; facts: SiteMonth[];
  /** 所选月份有没结算完的 → 最近一个结算完的月份（可能与 facts 重复月份，此时为空，直接用 facts） */
  refFacts: SiteMonth[]; refYm?: string; pending: Pending[]; tables: FeishuTables; adBc: Record<string, number>; settings: FinSettings };

const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => {
  if (r.error) throw new Error(/fin_|schema cache|does not exist/i.test(r.error.message) ? `数据表未建（先执行 migration 20261223040000）：${r.error.message}` : r.error.message);
  return r.data as T;
};

export async function readSettings(db: SupabaseClient): Promise<FinSettings> {
  return must(await db.from("fin_settings").select("writeback_enabled,summary_sheet,tk_sheet,last_writeback").eq("id", 1).single()) as FinSettings;
}

/**
 * BC 接口 GMV Max 花费（gmv_max_adv_daily，gmv-api-daily 每天 03:15 起抓当月），「月份__站点」→ USD。
 * 2026-09～11 各站点与飞书广告费台账逐分一致（PH2 9–10 月无数据）。ECO 接口只有余额和账户累计消耗，拆不到月，不用。
 */
async function readAdBc(db: SupabaseClient, months: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  await Promise.all(months.map(async (ym) => {
    const [y, m] = ym.split("-").map(Number);
    const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
    for (let from = 0; ; from += 1000) {
      const rows = must(await db.from("gmv_max_adv_daily").select("country,cost").gte("stat_date", `${ym}-01`).lt("stat_date", next)
        .order("advertiser_id").order("stat_date").range(from, from + 999)) as { country: string; cost: number }[];
      for (const r of rows) out[`${ym}__${r.country}`] = (out[`${ym}__${r.country}`] ?? 0) + Number(r.cost);
      if (rows.length < 1000) break;
    }
  }));
  for (const k of Object.keys(out)) out[k] = Math.round(out[k] * 100) / 100;
  return out;
}

/** 近 30 天（新加坡昨天往前）按日数据：ym 放日期（2026-12-05）；adBc「日期__站点」→ USD */
export type DayPayload = Pick<PanelPayload, "facts" | "refFacts" | "adBc">;
export async function loadDays(db: SupabaseClient): Promise<DayPayload> {
  const day = (n: number) => new Date(Date.now() + 8 * 3600_000 - n * 86400_000).toISOString().slice(0, 10);
  const from = day(30), to = day(1);
  const [f, idx] = await Promise.all([
    db.from("fin_day_facts").select("site,d,refreshed_at,doc").gte("d", from).lte("d", to).order("d").order("site"),
    db.from("fin_month_facts").select("ym").neq("ym", "pending"),
  ]);
  if (f.error && /fin_day_facts/.test(f.error.message)) throw new Error("按日数据表未建（先执行 migration 20261224010000）");
  const facts = (must(f) as unknown as { site: string; d: string; refreshed_at: string; doc: SiteMonth["doc"] }[]).map(({ d, ...r }) => ({ ...r, ym: d }));
  if (!facts.length) throw new Error("按日数据还没算好，约 5 分钟后再读");
  const refYm = refMonth([from.slice(0, 7), to.slice(0, 7)], [...new Set((must(idx) as { ym: string }[]).map((r) => r.ym))], Date.now());
  const refFacts = refYm ? (must(await db.from("fin_month_facts").select("site,ym,refreshed_at,doc").eq("ym", refYm)) as unknown as SiteMonth[]) : [];
  const adBc: Record<string, number> = {};
  for (let at = 0; ; at += 1000) {
    const rows = must(await db.from("gmv_max_adv_daily").select("country,stat_date,cost").gte("stat_date", from).lte("stat_date", to)
      .order("stat_date").order("advertiser_id").range(at, at + 999)) as { country: string; stat_date: string; cost: number }[];
    for (const r of rows) { const k = `${r.stat_date}__${r.country}`; adBc[k] = (adBc[k] ?? 0) + Number(r.cost); }
    if (rows.length < 1000) break;
  }
  for (const k of Object.keys(adBc)) adBc[k] = Math.round(adBc[k] * 100) / 100;
  return { facts, refFacts, adBc };
}

/** 只读库、不读飞书。months 为空 → 最近 3 个月；adBc 含参照月 */
export type FactsPayload = Omit<PanelPayload, "tables">;
export async function loadFacts(db: SupabaseClient, months?: string[]): Promise<FactsPayload> {
  const [idx, shops, settings] = await Promise.all([
    db.from("fin_month_facts").select("site,ym"), db.from("fin_shops").select("site,enabled"), readSettings(db),
  ]);
  const all = [...new Set((must(idx) as { ym: string }[]).map((r) => r.ym).filter((m) => m !== "pending"))].sort().reverse();
  const want = months?.length ? months.filter((m) => all.includes(m)) : all.slice(0, 3);
  const refYm = refMonth(want, all, Date.now());
  const need = [...new Set([...want, ...(refYm ? [refYm] : [])])];
  const [docs, adBc] = await Promise.all([
    db.from("fin_month_facts").select("site,ym,refreshed_at,doc").in("ym", [...need, "pending"]), readAdBc(db, need),
  ]);
  const rows = must(docs) as unknown as (Omit<SiteMonth, "doc"> & { doc: unknown })[];
  const got = rows.filter((r) => r.ym !== "pending") as SiteMonth[];
  return {
    months: all, shops: must(shops) as Shop[], refYm, settings, adBc,
    facts: got.filter((r) => want.includes(r.ym)), refFacts: got.filter((r) => !want.includes(r.ym)),
    pending: rows.filter((r) => r.ym === "pending").map((r) => ({ site: r.site, ...(r.doc as PendingDoc) })),
  };
}

/** 库 + 飞书都现读：回写用，保证按最新飞书算 */
export async function loadPanel(db: SupabaseClient, months?: string[]): Promise<PanelPayload> {
  const tokP = feishuToken();
  const f = await loadFacts(db, months);
  const ids = new Set([...f.facts, ...f.refFacts].flatMap((x) => x.doc.lines.map((l) => l[0])));
  return { ...f, tables: await readTables(await tokP, ids) };
}

// ───────────────────────── 回写 ─────────────────────────
const toFs = (c: Cell): unknown => (c.f ? { type: "formula", text: c.f } : c.v);
const blank = (v: unknown) => cellText(v) === "";
/** 原格内容写回去：公式要包成公式对象，否则变成文字 */
const keep = (v: unknown): unknown => (typeof v === "string" && v.startsWith("=") ? { type: "formula", text: v } : (v ?? ""));

async function writeRanges(tok: Tok, ss: string, ranges: { range: string; values: unknown[][] }[]) {
  for (let i = 0; i < ranges.length; i += 100) await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/values_batch_update`, { valueRanges: ranges.slice(i, i + 100) });
}

export type SummaryResult = {
  sheet: string; sheetId: string; updated: string[]; appended: string[]; keptRate: string[];
  /** 表内汇率与配置不同的行：[本币汇率, CN汇率]，总表按它换算，两张表一致 */
  rates: Record<string, [number, number]>;
  /** 有值就不能写：飞书缺仓库列、缺汇率 */
  blockers: string[];
};
/**
 * 写「汇总数据回写」同布局的 sheet：同 月份+国家 已有 TTS1/TTS2 两行 → 原位覆盖；没有 → 追加到末尾。
 * 不动：AL/AM 人工列、BG 重复提示、已填的汇率 AN、本次算出来为空而表里已有值的格。
 * 有多组重复行时覆盖最后一组。dry = 只算会写哪些行，不写。
 */
export async function writeSummary(tok: Tok, ss: string, sheetName: string, rows: Row[], params: ReturnType<typeof computePanel>["config"]["params"], dry = false): Promise<SummaryResult> {
  const sheet = pick(await sheetsOf(tok, ss), [sheetName]);
  const old = await read(tok, ss, `${sheet.id}!A1:${colName(Math.min(sheet.cols, 90) - 1)}${sheet.rows}`, "Formula");
  const layout = parseLayout(old.slice(2, 4));
  const lost = missingWarehouses(rows, layout, params);
  const blockers = lost.map((x) => `「${sheetName}」缺仓库列「${x.wh}」：${x.ym} ${x.country} ${x.units} 件`);
  const noRate = rows.filter((r) => !(r.rate > 0));
  if (noRate.length) blockers.push(`「默认配置表」没有汇率：${[...new Set(noRate.map((r) => r.country))].join("、")}`);
  if (blockers.length && !dry) throw new Error(`已停止：${blockers.join("；")}`);

  const at = new Map<string, number>();
  let last = 4;
  old.forEach((r, i) => {
    if (r.some((c) => !blank(c))) last = Math.max(last, i + 1);
    const [ym, c, t] = [cellText(r[0]), cellText(r[1]).toUpperCase(), cellText(r[2])];
    const s = old[i + 1] ?? [];
    if (i >= 4 && t === "TTS1" && cellText(s[2]) === "TTS2" && cellText(s[0]) === ym && cellText(s[1]).toUpperCase() === c) at.set(`${ym}|${c}`, i + 1);
  });

  const out: { range: string; values: unknown[][] }[] = [];
  const res: SummaryResult = { sheet: sheetName, sheetId: sheet.id, updated: [], appended: [], keptRate: [], rates: {}, blockers };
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
          if (Math.abs(Number(cellText(prev[i])) - Number(c.v)) > 1e-9) {
            res.keptRate.push(`${key} ${k ? "CN" : "本币"} ${cellText(prev[i])}（配置 ${c.v}）`);
            (res.rates[key] ??= [r.rate, r.cnRate])[k] = Number(cellText(prev[i]));
          }
          return keep(prev[i]);
        }
        return c.v === "" && !c.f && !blank(prev[i]) ? keep(prev[i]) : toFs(c);
      });
    });
    out.push({ range: `${sheet.id}!A${n}:AK${n + 1}`, values: values.map((v) => v.slice(0, 37)) });
    out.push({ range: `${sheet.id}!AN${n}:${colName(layout.g3 + 6)}${n + 1}`, values: values.map((v) => v.slice(COL_AN, layout.g3 + 7)) });
  }
  if (dry) return res;
  if (next - 1 > sheet.rows) await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/dimension_range`, { dimension: { sheetId: sheet.id, majorDimension: "ROWS", length: next - 1 - sheet.rows } });
  await writeRanges(tok, ss, out);
  return res;
}

export type TkResult = { sheet: string; sheetId: string; updated: string[]; skipped: string[] };
/** 写「全站点汇总YYYY」：只改已有的 TK 站点行 D:N；表里没有的 月份×站点 跳过并列出 */
export async function writeTk(tok: Tok, ss: string, sheetName: string, rows: TkRow[], dry = false): Promise<TkResult> {
  const sheet = (await sheetsOf(tok, ss)).get(sheetName);
  if (!sheet) return { sheet: sheetName, sheetId: "", updated: [], skipped: rows.map((t) => `${t.ym} ${t.country}`) };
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
  const res: TkResult = { sheet: sheetName, sheetId: sheet.id, updated: [], skipped: [] };
  const out = rows.flatMap((t) => {
    const n = at.get(`${t.ym}|${t.country}`);
    (n ? res.updated : res.skipped).push(`${t.ym} ${t.country}`);
    return n ? [{ range: `${sheet.id}!D${n}:N${n}`, values: [tkCells(t, n).map(toFs)] }] : [];
  });
  if (!dry) await writeRanges(tok, ss, out);
  return res;
}

export type WritebackDone = {
  at: string; dry: boolean; months: string[]; sites: string[]; url: string; summary: SummaryResult; tk: TkResult[];
  /** 最早一份数据的汇总时间 */
  dataAt: string;
  /** 超过 30 小时没刷新的 月份 店铺；定时回写跳过，手动回写照写并在弹窗提示 */
  stale: string[];
  /** 往月飞书还没填的费用；有就要确认（allowMissing）才写 */
  missing: MissingFee[];
  /** 结算率不到 99%：数字还会变 */
  unsettled: string[];
};
type WritebackOpts = { months: string[]; /** 不传 = 全部站点 */ sites?: string[]; /** 只返回会写哪些行 */ dry?: boolean; skipStale?: boolean; allowMissing?: boolean };

export async function writeback(db: SupabaseClient, { months: asked, sites, dry = false, skipStale = false, allowMissing = false }: WritebackOpts): Promise<WritebackDone | { skipped: string }> {
  // 页面已锁，这里再拦一次：历史月份任何入口都不写
  const months = asked.filter(canWriteback);
  if (!months.length) return { skipped: `${asked.join("、")} 不能回写：${HIST_TIP}` };
  const settings = await readSettings(db);
  if (!settings.writeback_enabled) return { skipped: "回写未开启（fin_settings.writeback_enabled = false）" };
  const p = await loadPanel(db, months);
  const facts = p.facts.filter((f) => !sites?.length || sites.includes(f.site));
  const stale = facts.filter((f) => Date.now() - Date.parse(f.refreshed_at) > 30 * 3600_000).map((f) => `${f.ym} ${f.site}`);
  const { rows, config } = computePanel(skipStale ? facts.filter((f) => !stale.includes(`${f.ym} ${f.site}`)) : facts, p.tables, p.adBc);
  const missing = missingFees(rows, Date.now());
  if (!dry && missing.length && !allowMissing) throw new Error(`飞书没填：${missing.map((m) => `${m.ym} ${m.site} ${m.fee}`).join("、")}，需确认后才能回写`);
  const tok = await feishuToken();
  const summary = await writeSummary(tok, SS_CONFIG, settings.summary_sheet, rows, config.params, dry);
  const tkRows = rows.map((r) => { const x = summary.rates[`${r.ym} ${r.country}`]; return tkRowOf(x ? { ...r, rate: x[0], cnRate: x[1] } : r); });
  const tk: TkResult[] = [];
  for (const y of [...new Set(rows.map((r) => r.ym.slice(0, 4)))]) {
    tk.push(await writeTk(tok, SS_CONFIG, settings.tk_sheet.replace("{yyyy}", y), tkRows.filter((r) => r.ym.startsWith(y)), dry));
  }
  const done: WritebackDone = {
    at: new Date().toISOString(), dry, months: [...new Set(rows.map((r) => r.ym))].sort(), sites: [...new Set(rows.map((r) => r.country))],
    url: `https://lnihysziqd.feishu.cn/sheets/${SS_CONFIG}`, summary, tk, stale, missing,
    unsettled: rows.flatMap((r) => { const v = settleRate([r]); return v != null && v < SETTLED_ENOUGH ? [`${r.ym} ${r.country} ${settleText(v)}`] : []; }), dataAt: facts.map((f) => f.refreshed_at).sort()[0] ?? "",
  };
  if (!dry) await db.from("fin_settings").update({ last_writeback: done }).eq("id", 1);
  return done;
}
