// 归因结果「预估毛利」服务端：读 / 重算 attr_margin。只给管理员（路由 attr-margin）和每天早上的定时预算用。
import type { SupabaseClient } from "@supabase/supabase-js";
import { MARGIN_FROM, siteMargin, type AdLine, type OrdersDoc, type SiteMargin } from "./attr-margin";
import { loadTables } from "./fin-panel.server";
import type { FeishuTables } from "./fin-panel/types";

const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => {
  if (r.error) throw new Error(/attr_margin/.test(r.error.message) ? `数据表未建（先执行 migration 20261226200000）：${r.error.message}` : r.error.message);
  return r.data as T;
};
export type MarginKey = { site: string; month: string };
export type MarginItem = MarginKey & SiteMargin;
export type MarginPayload = { items: MarginItem[]; /** 还没算、或归因快照 / 结算有更新的，由页面逐个重算 */ stale: MarginKey[] };
type State = MarginKey & { run_id: string | null; orders_at: string | null; result: SiteMargin | null; result_at: string | null };
type Todo = MarginKey & { pull: boolean };

/** 最近一次新加坡 07:00（当天订单、结算入库已完成） */
const dayStart = () => Math.floor((Date.now() + 3600_000) / 86400_000) * 86400_000 - 3600_000;
const at = (s: string | null | undefined) => (s ? Date.parse(s) : 0);

/** 读已算好的结果，并找出要重算的；pull = 库内汇总也过期（否则只差成本计算） */
async function scan(db: SupabaseClient, asked: string[], only?: string): Promise<{ items: MarginItem[]; todo: Todo[] }> {
  const months = asked.filter((m) => m >= MARGIN_FROM);
  if (!months.length) return { items: [], todo: [] };
  const [rows, shops, ...runs] = await Promise.all([
    db.from("attr_margin").select("site,month,run_id,orders_at,result,result_at").in("month", months),
    db.from("fin_shops").select("site").eq("enabled", true),
    ...months.map((m) => db.from("attribution_runs").select("id").eq("month", m).eq("status", "READY").order("finished_at", { ascending: false, nullsFirst: false }).limit(1)),
  ]);
  const got = new Map((must(rows) as State[]).map((r) => [`${r.month}|${r.site}`, r]));
  const items: MarginItem[] = [], todo: Todo[] = [];
  months.forEach((month, i) => {
    const run = (must(runs[i]) as { id: string }[])[0]?.id;
    if (!run) return;
    for (const { site } of must(shops) as { site: string }[]) {
      if (only && site !== only) continue;
      const r = got.get(`${month}|${site}`);
      if (r?.result) items.push({ site, month, ...r.result });
      // 已按实际结算：月底满 25 天读过一次订单就不再读，成本改动每 7 天重算一次；没结算完：每天一次
      const week = Date.now() - 7 * 86400_000, final = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1) + 25 * 86400_000;
      const since = r?.result?.actual ? (Date.now() >= final ? final : week) : dayStart();
      const pull = r?.run_id !== run || at(r?.orders_at) < since;
      if (pull || !r?.result || at(r.result_at) < Math.max(at(r.orders_at), week)) todo.push({ site, month, pull });
    }
  });
  return { items, todo };
}

export async function loadMargin(db: SupabaseClient, months: string[]): Promise<MarginPayload> {
  const { items, todo } = await scan(db, months);
  return { items, stale: todo.map(({ site, month }) => ({ site, month })) };
}

const pullMargin = async (db: SupabaseClient, k: MarginKey) => { must(await db.rpc("attr_margin_pull", { p_site: k.site, p_month: k.month })); };

/** 重算一个 站点 × 月份；库内汇总还新就只重算成本。已是最新直接返回（多人同时打开不重复算） */
export async function refreshMargin(db: SupabaseClient, { site, month }: MarginKey): Promise<MarginItem> {
  const { items, todo } = await scan(db, [month], site);
  if (!todo.length) {
    if (items[0]) return items[0];
    throw new Error(`${month} ${site} 没有归因快照或该站点未接入订单`);
  }
  return compute(db, todo[0], (await loadTables(db)).tables);
}

async function compute(db: SupabaseClient, { site, month, pull }: Todo, tables: FeishuTables): Promise<MarginItem> {
  if (pull) await pullMargin(db, { site, month });
  const { orders, ads } = must(await db.from("attr_margin").select("orders,ads").eq("site", site).eq("month", month).single()) as { orders: OrdersDoc; ads: AdLine[] };
  const result = siteMargin(site, month, orders, ads, tables);
  must(await db.from("attr_margin").update({ result, result_at: new Date().toISOString() }).eq("site", site).eq("month", month));
  return { site, month, ...result };
}

/** 每次最多算几个：单个请求算太多会超服务端 CPU 上限（1102） */
const PER_CALL = 2;
/** 定时预算：每次算 2 个过期的 站点 × 月份，算完存库，页面打开直接读。每 2 分钟一次，没有过期的就空返回 */
export async function cronMargin(db: SupabaseClient): Promise<{ skipped?: string; done: string[]; left: number; errors: string[] }> {
  const sg = new Date(Date.now() + 8 * 3600_000), months: string[] = [];
  for (let d = new Date(`${MARGIN_FROM}-01T00:00:00Z`); d <= sg; d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 7));
  // 07 点档：当天归因快照还没出来就等，不拿旧快照白算（07:50 补跑也没成的，08 点档照旧快照算）
  if (sg.getUTCHours() === 7) {
    const run = must(await db.from("attribution_runs").select("id").eq("status", "READY").gte("started_at", new Date(dayStart()).toISOString()).limit(1)) as unknown[];
    if (!run.length) return { skipped: "当天归因快照未完成", done: [], left: 0, errors: [] };
  }
  const { todo } = await scan(db, months);
  if (!todo.length) return { done: [], left: 0, errors: [] };
  // 每次换个起点，某个站点一直失败时不挡住其他站点
  const from = Math.floor(Date.now() / 120_000) % todo.length;
  const done: string[] = [], errors: string[] = [], t0 = Date.now();
  const { tables } = await loadTables(db);
  for (const k of [...todo.slice(from), ...todo.slice(0, from)].slice(0, PER_CALL)) {
    if (Date.now() - t0 > 50_000) break;
    try { await compute(db, k, tables); done.push(`${k.month} ${k.site}`); } catch (e) { errors.push(`${k.month} ${k.site}：${(e as Error).message}`); }
  }
  return { done, left: todo.length - done.length, errors };
}
