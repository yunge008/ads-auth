// 财务历史月份核对（1224.767）：fin_hist_facts 里算完的 站点×月份 与飞书「汇总数据回写」比，只写核对结论；锁定和删明细由库内 fin_hist_calc 做。
import type { SupabaseClient } from "@supabase/supabase-js";
import { feishuToken, fs } from "./sample-digest-sheet.server";
import { cellText } from "./fin-panel/config";
import { computePanel } from "./fin-panel/compute";
import { buildPair, COL_AN, parseLayout } from "./fin-panel/writeback";
import { readTables, sheetsOf, SS_CONFIG } from "./fin-panel.server";
import type { SiteMonth } from "./fin-panel/types";

export type HistFact = SiteMonth & { old_gmv: number | null };
export type HistCheck = { verdict: "ok" | "empty" | "keep"; reasons: string[]; fs: Record<string, number>; api: Record<string, number> };

/** 对上 = 订单总量差 ≤0.1%，财务GMV、退款差 ≤ 财务GMV 的 0.5%，销售GMV（现行或旧口径）差 ≤0.5%；金额按各自汇率换回本币比 */
const TOL = 0.005, TOL_N = 0.001;
const COL = { gmv: 3, refund: 4, sales: 24, orders: 28 };
const num = (v: unknown) => Number(cellText(v).replace(/,/g, "")) || 0;

/** feishu = 该 月份×站点 的 TTS1 行（没有传 null）；api = 面板算出的主行 */
export function judge(feishu: unknown[] | null, api: { v: number | string }[], oldGmv: number, orders: number): HistCheck {
  const rate = num(api[COL_AN]?.v), a = (i: number) => num(api[i]?.v) * rate;
  const A = { orders, gmv: a(COL.gmv), refund: a(COL.refund), sales: a(COL.sales), sales_old: oldGmv };
  if (!feishu) return { verdict: orders ? "keep" : "empty", reasons: orders ? ["飞书没有这一行"] : [], fs: {}, api: A };
  const fr = num(feishu[COL_AN]), f = (i: number) => num(feishu[i]) * fr;
  const F = { orders: num(feishu[COL.orders]), gmv: f(COL.gmv), refund: f(COL.refund), sales: f(COL.sales) };
  const reasons: string[] = [];
  if (!(fr > 0)) reasons.push("飞书没有汇率");
  if (!(rate > 0)) reasons.push("配置没有汇率");
  const off = (x: number, y: number, base: number, tol: number) => Math.abs(x - y) > Math.abs(base) * tol + 0.01 * Math.max(rate, 1);
  if (Math.abs(F.orders - A.orders) > F.orders * TOL_N) reasons.push("订单总量");
  if (off(F.gmv, A.gmv, F.gmv, TOL)) reasons.push("财务GMV");
  if (off(F.refund, A.refund, F.gmv, TOL)) reasons.push("退款");
  if (off(F.sales, A.sales, F.sales, TOL) && off(F.sales, A.sales_old, F.sales, TOL)) reasons.push("销售GMV");
  if (!orders && !reasons.length) return { verdict: "empty", reasons, fs: F, api: A };
  return { verdict: reasons.length ? "keep" : "ok", reasons, fs: F, api: A };
}

export async function checkFacts(facts: HistFact[]): Promise<(HistCheck & { site: string; ym: string })[]> {
  const tok = await feishuToken();
  const sheet = (await sheetsOf(tok, SS_CONFIG)).get("汇总数据回写");
  if (!sheet) throw new Error("飞书找不到 sheet「汇总数据回写」");
  const [tables, d] = await Promise.all([
    readTables(tok, new Set(facts.flatMap((f) => f.doc.lines.map((l) => l[0])))),
    fs<{ valueRange: { values: unknown[][] | null } }>(tok, "GET",
      `/sheets/v2/spreadsheets/${SS_CONFIG}/values/${encodeURIComponent(`${sheet.id}!A5:AN${sheet.rows}`)}?valueRenderOption=UnformattedValue`),
  ]);
  // 重复行取最后一组，与回写覆盖的那组一致
  const rows = new Map<string, unknown[]>();
  for (const r of d.valueRange.values ?? []) if (r && cellText(r[2]) === "TTS1") rows.set(`${cellText(r[0])}|${cellText(r[1]).toUpperCase()}`, r);
  if (!rows.size) throw new Error("飞书「汇总数据回写」没读到数据行");
  const layout = parseLayout(tables.layoutRows);
  const res = computePanel(facts, tables);
  return facts.map((f) => {
    const row = res.rows.find((r) => r.ym === f.ym && r.country === f.site);
    const api = row ? buildPair(row, layout, res.config.params[row.country], 5)[0] : [];
    return { site: f.site, ym: f.ym, ...judge(rows.get(`${f.ym}|${f.site}`) ?? null, api, Number(f.old_gmv ?? 0), Number(f.doc.orders.orders ?? 0)) };
  });
}

/** 一次核对最多 8 个算完没核对的 站点×月份 */
export async function runHistCheck(db: SupabaseClient) {
  const q = await db.from("fin_hist_facts").select("site,ym,refreshed_at,doc,old_gmv")
    .not("doc", "is", null).is("verdict", null).is("locked_at", null).order("ym", { ascending: false }).order("site").limit(8);
  if (q.error) throw new Error(q.error.message);
  const facts = (q.data ?? []) as unknown as HistFact[];
  if (!facts.length) return { checked: [] as string[] };
  const out = await checkFacts(facts);
  for (const c of out) {
    const at = facts.find((f) => f.site === c.site && f.ym === c.ym)!.refreshed_at;
    // refreshed_at 对不上 = 核对期间又重算过，留给下一轮
    const { error } = await db.from("fin_hist_facts").update({ verdict: c.verdict, tries: 0, check_doc: { reasons: c.reasons, fs: c.fs, api: c.api, at: new Date().toISOString() } })
      .eq("site", c.site).eq("ym", c.ym).eq("refreshed_at", at).is("locked_at", null);
    if (error) throw new Error(error.message);
  }
  return { checked: out.map((c) => `${c.ym} ${c.site} ${c.verdict}${c.reasons.length ? `：${c.reasons.join("、")}` : ""}`) };
}
