// 归因结果「预估毛利」服务端：读 / 重算 attr_margin。只给管理员（路由 attr-margin）和每天 07:00 归因快照后的预汇总用。
import type { SupabaseClient } from "@supabase/supabase-js";
import { MARGIN_FROM, siteMargin, type AdLine, type OrdersDoc, type SiteMargin } from "./attr-margin";
import { loadTables } from "./fin-panel.server";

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
      // 已按实际结算的月份只会因成本改动变化，每 7 天重算一次即可
      const since = r?.result?.actual ? Date.now() - 7 * 86400_000 : dayStart();
      const pull = r?.run_id !== run || at(r?.orders_at) < since;
      if (pull || !r?.result || at(r.result_at) < at(r.orders_at)) todo.push({ site, month, pull });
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
  if (todo[0].pull) await pullMargin(db, { site, month });
  const [row, { tables }] = await Promise.all([db.from("attr_margin").select("orders,ads").eq("site", site).eq("month", month).single(), loadTables(db)]);
  const { orders, ads } = must(row) as { orders: OrdersDoc; ads: AdLine[] };
  const result = siteMargin(site, month, orders, ads, tables);
  must(await db.from("attr_margin").update({ result, result_at: new Date().toISOString() }).eq("site", site).eq("month", month));
  return { site, month, ...result };
}

/** 快照后先把库内汇总做好（数据库此时已唤醒），逐个跑、不并行；到截止时间就停。成本计算留给页面打开时逐站做，避免本请求 CPU 超限 */
export async function warmMargin(db: SupabaseClient, months: string[], deadline: number): Promise<{ done: number; left: number; errors: string[] }> {
  const todo = (await scan(db, months)).todo.filter((k) => k.pull);
  const errors: string[] = [];
  let done = 0;
  for (const k of todo) {
    if (Date.now() > deadline) break;
    try { await pullMargin(db, k); done++; } catch (e) { errors.push(`${k.month} ${k.site}：${(e as Error).message}`); }
  }
  return { done, left: todo.length - done - errors.length, errors };
}
