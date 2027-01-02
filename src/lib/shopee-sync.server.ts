// Shopee 订单、结算、到账入库：按任务表分段读，每页存断点，中断后接着读。说明见 docs/SHOPEE_API.md
import type { SupabaseClient } from "@supabase/supabase-js";
import { call, fresh, loadApp, loadShop, type App, type Result, type Shop } from "./shopee.server";
import { variationEngraved } from "./sp-fin/skumap";

type Json = Record<string, unknown>;
type Kind = "cnt" | "ord" | "upd" | "inc" | "pay";
export type Job = { id: number; shop_id: number; kind: Kind; t0: string; t1: string; prio: number; cursor: string; n: number; doc: Record<string, [number, number]>; tries: number };
type Row = { sn: string; st?: string; ct?: number; doc?: Json | null; esc?: Json | null };

const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const arr = (v: unknown) => (Array.isArray(v) ? v : []) as Json[];
const ok = (r: Result, what: string): Json => { if (r.error) throw new Error(`${what}：${r.error} ${r.message}`.trim()); return r.body; };
async function rpc<T>(db: SupabaseClient, fn: string, args: Json = {}): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(/shopee_|schema cache/i.test(error.message) ? `先执行 migration 20270102190000：${error.message}` : error.message);
  return data as T;
}

// ── 精简：去掉 0、空值、买家信息 ──
const DROP = /buyer_user|buyer_payment_info|buyer_cpf|payment_method|^(items|tenure_info_list|instalment_plan|tax_registration_code|seller_voucher_code)$/;
export function lean(v: unknown): unknown {
  if (Array.isArray(v)) { const a = v.map(lean).filter((x) => x !== undefined); return a.length ? a : undefined; }
  if (v && typeof v === "object") {
    const e = Object.entries(v as Json).filter(([k]) => !DROP.test(k)).map(([k, x]) => [k, lean(x)] as const).filter(([, x]) => x !== undefined);
    return e.length ? Object.fromEntries(e) : undefined;
  }
  return v === 0 || v === "" || v === null || v === false || v === "N/A" ? undefined : v;
}
/** 订单：[SKU, 件数, 折后单价, 原价, 写明刻字, 退货件数] */
export function orderRow(o: Json): Row {
  const items = arr(o.item_list).map((i) => [String(i.model_sku || i.item_sku || ""), Number(i.model_quantity_purchased ?? 0), Number(i.model_discounted_price ?? 0), Number(i.model_original_price ?? 0), variationEngraved(String(i.model_name ?? "")) ? 1 : 0, Number(i.returned_qty ?? 0)]);
  return {
    sn: String(o.order_sn), st: String(o.order_status ?? ""), ct: Number(o.create_time),
    doc: {
      ...(lean({
        paid: o.pay_time, cod: o.cod, by: o.cancel_by, why: o.cancel_reason || o.buyer_cancel_reason, ff: o.fulfillment_flag, ship: o.pickup_done_time, log: [...new Set(arr(o.package_list).map((p) => String(p.logistics_status ?? "")))].join(","),
        est: o.estimated_shipping_fee, act: o.actual_shipping_fee, rev: o.reverse_shipping_fee, total: o.total_amount, sample: o.affiliate_sample_type, cur: o.currency, region: o.region,
      }) as Json | undefined), items,
    },
  };
}
export function escrowOf(x: Json): [string, Json] | null {
  const e = (x.escrow_detail ?? x) as Json;
  if (!e.order_sn || !e.order_income) return null;
  const back = Array.isArray(e.return_order_sn_list) ? e.return_order_sn_list.length : 0;
  return [String(e.order_sn), { ...((lean(e.order_income) as Json | undefined) ?? {}), ...(back ? { returns: back } : {}) }];
}

const DETAIL = "item_list,pay_time,cancel_by,cancel_reason,buyer_cancel_reason,actual_shipping_fee,estimated_shipping_fee,reverse_shipping_fee,fulfillment_flag,pickup_done_time,package_list,total_amount,affiliate_sample_type";
const cut = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const TEMP = /rate_limit|error_limit|^network$|^http_5|error_server|error_network|inner_server|internal|auth|token/i;
/** 一批里有单读不出来会整批报错 → 对半拆到单个，读不出来的跳过 */
async function escrows(app: App, shop: Shop, sns: string[]): Promise<Map<string, Json>> {
  const out = new Map<string, Json>();
  const go = async (list: string[]): Promise<void> => {
    if (!list.length) return;
    const r = await call(app, "/api/v2/payment/get_escrow_detail_batch", { shop, body: { order_sn_list: list }, retry: true });
    if (r.error) {
      if (TEMP.test(r.error)) throw new Error(`结算明细：${r.error} ${r.message}`);
      if (list.length === 1) return;
      const h = Math.ceil(list.length / 2);
      await go(list.slice(0, h)); await go(list.slice(h)); return;
    }
    for (const x of arr(r.body.response)) { const e = escrowOf(x); if (e) out.set(...e); }
  };
  await Promise.all(cut(sns, 50).map(go));
  return out;
}

/** 读一页；返回下一个断点，null = 这段读完 */
async function page(db: SupabaseClient, app: App, shop: Shop, j: Job): Promise<{ next: string | null; n: number; saved?: boolean }> {
  const t = { from: sec(j.t0), to: sec(j.t1) };
  if (j.kind === "cnt" || j.kind === "ord" || j.kind === "upd") {
    const res = (ok(await call(app, "/api/v2/order/get_order_list", { shop, query: { time_range_field: j.kind === "upd" ? "update_time" : "create_time", time_from: t.from, time_to: t.to - 1, page_size: 100, cursor: j.cursor, response_optional_fields: "order_status" } }), "订单列表").response ?? {}) as Json;
    const list = arr(res.order_list), next = res.more && res.next_cursor ? String(res.next_cursor) : null;
    if (j.kind === "cnt") {
      for (const o of list) { const ym = `20${String(o.order_sn).slice(0, 2)}-${String(o.order_sn).slice(2, 4)}`, c = (j.doc[ym] ??= [0, 0]); c[0]++; if (o.order_status === "CANCELLED") c[1]++; }
      return { next, n: list.length };
    }
    const sns = list.map((o) => String(o.order_sn)), open = list.filter((o) => o.order_status !== "UNPAID").map((o) => String(o.order_sn));
    const [details, esc] = await Promise.all([
      Promise.all(cut(sns, 50).map(async (x) => arr(((ok(await call(app, "/api/v2/order/get_order_detail", { shop, query: { order_sn_list: x.join(","), response_optional_fields: DETAIL } }), "订单明细").response ?? {}) as Json).order_list))),
      escrows(app, shop, open),
    ]);
    const rows = details.flat().map(orderRow).map((r) => ({ ...r, esc: esc.get(r.sn) ?? null }));
    if (rows.length !== sns.length) throw new Error(`订单明细：要 ${sns.length} 单，只回 ${rows.length} 单`);
    if (rows.length) await rpc(db, "shopee_put", { p_shop: shop.shop_id, p_rows: rows });
    return { next, n: rows.length };
  }
  if (j.kind === "inc") {
    const no = Number(j.cursor) || 1;
    const res = (ok(await call(app, "/api/v2/payment/get_escrow_list", { shop, query: { release_time_from: t.from, release_time_to: t.to - 1, page_size: 100, page_no: no } }), "拨款列表").response ?? {}) as Json;
    const rows = arr(res.escrow_list).map((x) => ({ sn: String(x.order_sn), rel: Number(x.escrow_release_time), pay: Number(x.payout_amount ?? 0) }));
    if (rows.length) {
      const need = await rpc<string[]>(db, "shopee_release", { p_shop: shop.shop_id, p_rows: rows });
      if (need.length) await rpc(db, "shopee_put", { p_shop: shop.shop_id, p_rows: [...(await escrows(app, shop, need))].map(([sn, esc]) => ({ sn, esc })) });
    }
    return { next: res.more ? String(no + 1) : null, n: rows.length };
  }
  // 到账：断点 = 第几笔|该笔明细的 cursor
  const payouts: Json[] = [];
  for (let c = ""; ;) {
    const res = (ok(await call(app, "/api/v2/payment/get_payout_info", { shop, query: { payout_time_from: t.from, payout_time_to: t.to - 1, page_size: 100, cursor: c } }), "到账").response ?? {}) as Json;
    payouts.push(...arr(res.payout_list));
    if (!res.more || !res.next_cursor) break;
    c = String(res.next_cursor);
  }
  payouts.sort((a, b) => Number(a.payout_time) - Number(b.payout_time) || Number(a.from_amount) - Number(b.from_amount));
  const bar = j.cursor.indexOf("|"), i = bar < 0 ? 0 : Number(j.cursor.slice(0, bar)), c = bar < 0 ? "" : j.cursor.slice(bar + 1), p = payouts[i];
  if (!p) return { next: null, n: 0 };
  const pid = `${p.payout_time}-${p.from_amount}`;
  if (!c) {
    const { error } = await db.from("shopee_payouts").upsert({ shop_id: shop.shop_id, pid, at: new Date(Number(p.payout_time) * 1000).toISOString(), cur: p.from_currency, amount: p.from_amount, to_cur: p.payout_currency, to_amount: p.payout_amount, rate: p.exchange_rate, via: p.pay_service });
    if (error) throw new Error(error.message);
  }
  const res = (ok(await call(app, "/api/v2/payment/get_billing_transaction_info", { shop, body: { billing_transaction_info_type: 2, encrypted_payout_ids: [String(p.encrypted_payout_id)], cursor: c, page_size: 100 }, retry: true }), "到账明细").response ?? {}) as Json;
  const tx = arr(res.transactions), isOrder = (x: Json) => /escrow/i.test(String(x.billing_transaction_type));
  const own = tx.filter(isOrder), rest = tx.filter((x) => !isOrder(x)).map((x) => ({ sn: x.order_sn, amount: x.amount, type: x.billing_transaction_type, head: x.cost_header, scene: x.scenario, level: x.level, remark: String(x.remark ?? "").slice(0, 200) }));
  const next = res.more && res.next_cursor ? `${i}|${res.next_cursor}` : i + 1 < payouts.length ? `${i + 1}|` : null;
  await rpc(db, "shopee_bill_page", { p_job: j.id, p_shop: shop.shop_id, p_pid: pid, p_first: !c, p_rows: rest, p_orders: own.length, p_sum: own.reduce((a, x) => a + Number(x.amount ?? 0), 0), p_cursor: next ?? j.cursor });
  return { next, n: tx.length, saved: true };
}

/** 跑到时间用完或没有待办 */
export async function step(db: SupabaseClient, ms = 45_000): Promise<{ pages: number; left: number; err?: string }> {
  const end = Date.now() + ms, leftOf = async () => { const { count } = await db.from("shopee_jobs").select("id", { count: "exact", head: true }).eq("status", "todo"); return count ?? 0; };
  let pages = 0, app: App | null = null;
  const shops = new Map<number, Shop>();
  while (Date.now() < end) {
    const [j] = await rpc<Job[]>(db, "shopee_claim");
    if (!j) break;
    const save = (v: Json) => db.from("shopee_jobs").update({ ...v, updated_at: new Date().toISOString() }).eq("id", j.id);
    try {
      app ??= await loadApp(db);
      let shop = shops.get(j.shop_id);
      if (!shop) shops.set(j.shop_id, (shop = await fresh(db, app, await loadShop(db, j.shop_id))));
      for (;;) {
        const r = await page(db, app, shop, j);
        pages++; j.n += r.n;
        if (r.next === null) { const { error } = await save({ status: "done", lease: null, err: null, n: j.n, doc: j.doc }); if (error) throw new Error(error.message); break; }
        j.cursor = r.next;
        const stop = Date.now() >= end;
        if (!r.saved || stop) { const { error } = await save({ cursor: j.cursor, n: j.n, doc: j.doc, tries: 0, err: null, lease: stop ? null : new Date(Date.now() + 90_000).toISOString() }); if (error) throw new Error(error.message); }
        if (stop) break;
      }
    } catch (e) {
      const err = (e as Error).message.slice(0, 500);
      // 同一段连续失败 5 次就放下，接着做后面的；限流时先歇 2 分钟
      await save({ err, status: j.tries >= 5 ? "bad" : "todo", lease: j.tries >= 5 ? null : new Date(Date.now() + 120_000).toISOString() });
      return { pages, left: await leftOf(), err: `${j.shop_id} ${j.kind} ${err}` };
    }
  }
  return { pages, left: await leftOf() };
}

/** 每日增量：近 3 天有变化的订单、近 5 天拨款、近 9 天到账 */
export async function seedDaily(db: SupabaseClient, ids: number[]): Promise<void> {
  if (!ids.length) return;
  const now = Math.floor(Date.now() / 3600_000) * 3600_000, at = (d: number) => new Date(now - d * 86400_000).toISOString();
  const rows = ids.flatMap((shop_id) => ([["upd", 3], ["inc", 5], ["pay", 9]] as const).map(([kind, d], i) => ({ shop_id, kind, t0: at(d), t1: at(0), prio: i + 1 })));
  const { error } = await db.from("shopee_jobs").upsert(rows, { onConflict: "shop_id,kind,t0,t1", ignoreDuplicates: true });
  if (error) throw new Error(`排每日任务失败：${error.message}`);
  await db.from("shopee_jobs").delete().lt("prio", 10).eq("status", "done").lt("updated_at", at(14));
}
/** 昨天的每日任务没做完、或有放弃的段 */
export async function syncTrouble(db: SupabaseClient): Promise<string[]> {
  const { data } = await db.from("shopee_jobs").select("shop_id,kind,err,status").or(`status.eq.bad,and(status.eq.todo,prio.lt.10,t1.lt.${new Date(Date.now() - 12 * 3600_000).toISOString()})`).gt("updated_at", new Date(Date.now() - 36 * 3600_000).toISOString()).limit(5);
  return (data ?? []).map((x) => `${x.shop_id} ${x.kind}：${x.err ?? "没跑完"}`);
}
/** 启用 / 停用一家店。重新启用：补上停用期间变动的订单、拨款、到账（从上次读到的时间往前 9 天起） */
export async function setSync(db: SupabaseClient, shop_id: number, on: boolean): Promise<void> {
  const { error } = await db.from("shopee_shops").update({ sync: on }).eq("shop_id", shop_id);
  if (error) throw new Error(error.message);
  if (!on) {
    const del = await db.from("shopee_jobs").delete().eq("shop_id", shop_id).neq("status", "done");
    if (del.error) throw new Error(del.error.message);
    return;
  }
  const last = await db.from("shopee_jobs").select("t1").eq("shop_id", shop_id).eq("status", "done").neq("kind", "cnt").order("t1", { ascending: false }).limit(1).maybeSingle();
  if (last.error) throw new Error(last.error.message);
  await rpc(db, "shopee_seed", { p_shop: shop_id, p_kinds: ["ord"], p_from: "2026-01-01" });
  await rpc(db, "shopee_seed", { p_shop: shop_id, p_kinds: ["inc", "pay"], p_from: "2025-12-28" });
  const rows = last.data ? gapJobs(shop_id, Date.parse(String(last.data.t1)), Date.now()) : [];
  if (rows.length) {
    const { error: e } = await db.from("shopee_jobs").upsert(rows, { onConflict: "shop_id,kind,t0,t1", ignoreDuplicates: true });
    if (e) throw new Error(e.message);
  }
}
export function gapJobs(shop_id: number, last: number, now: number): { shop_id: number; kind: Kind; t0: string; t1: string; prio: number }[] {
  const H = 3600_000, step = 14 * 24 * H, end = Math.floor(now / H) * H, out: ReturnType<typeof gapJobs> = [];
  for (let a = Math.floor(last / H) * H - 9 * 24 * H; a < end; a += step)
    for (const kind of ["upd", "inc", "pay"] as const) out.push({ shop_id, kind, t0: new Date(a).toISOString(), t1: new Date(Math.min(a + step, end)).toISOString(), prio: 5 });
  return out;
}
/** 店铺列表用：每店总段数、待办、失败，最近一次读到数据的时间 */
export type SyncState = Record<number, { all: number; todo: number; bad: number; at: string | null }>;
export async function syncState(db: SupabaseClient): Promise<SyncState> {
  const out: SyncState = {};
  for (let i = 0; ; i += 1000) {
    const { data, error } = await db.from("shopee_jobs").select("id,shop_id,status,cursor,updated_at").order("id").range(i, i + 999);
    if (error) return {};
    for (const x of data) { const s = (out[x.shop_id] ??= { all: 0, todo: 0, bad: 0, at: null }); s.all++; if ((x.status === "done" || x.cursor) && (!s.at || x.updated_at > s.at)) s.at = x.updated_at; if (x.status === "todo") s.todo++; if (x.status === "bad") s.bad++; }
    if (data.length < 1000) return out;
  }
}
