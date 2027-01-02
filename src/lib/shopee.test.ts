import { afterEach, expect, test } from "bun:test";
import { adEarliest, adRanges, authUrl, call, checkState, dueNotice, fresh, scrub, sign, type App, type Shop } from "./shopee.server";
import { escrowOf, gapJobs, orderRow, step } from "./shopee-sync.server";
import { checkIdle, idleDue, idleLine } from "./shopee-idle.server";
import { parseLink } from "./shopeeApi";

const app: App = { partner_id: 1, partner_secret: "k", key_until: null, notified_on: null };
const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
const stub = (fn: (u: URL, init?: RequestInit) => unknown) => { globalThis.fetch = (async (u: URL, init?: RequestInit) => new Response(JSON.stringify(fn(new URL(u), init)))) as unknown as typeof fetch; };

test("店铺级签名 = partner_id + path + 时间 + 令牌 + 店铺", async () => {
  let u!: URL;
  stub((x) => { u = x; return { response: {} }; });
  await call(app, "/api/v2/shop/get_shop_info", { shop: { shop_id: 9, access_token: "t" } });
  expect(u.searchParams.get("sign")).toBe(sign("k", `1/api/v2/shop/get_shop_info${u.searchParams.get("timestamp")}t9`));
});
test("限流重试，参数错误不重试", async () => {
  let n = 0;
  stub(() => (++n < 2 ? { error: "error_rate_limit" } : { response: 1 }));
  expect((await call(app, "/x")).error).toBe("");
  n = 0; stub(() => { n++; return { error: "error_param", message: "m" }; });
  expect((await call(app, "/x")).error).toBe("error_param");
  expect(n).toBe(1);
});
test("state 能往返，改动或过期就拒绝", () => {
  const st = new URL(authUrl(app, "cn")).searchParams.get("state")!;
  expect(checkState(app, st)).toBe(true);
  expect(checkState(app, st.slice(0, -1) + (st.endsWith("0") ? "1" : "0"))).toBe(false);
  expect(checkState(app, st, Date.now() + 25 * 3600_000)).toBe(false);
  expect(checkState(app, "")).toBe(false);
});
test("广告费分段：不重叠、不断开、每段 2–29 天", () => {
  for (const from of ["2026-07-03", "2026-07-04", "2026-07-20"]) for (const to of ["2026-12-31", "2027-01-01", "2026-12-18"]) {
    const r = adRanges(from, to), days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400_000;
    expect(r[0][0]).toBe(from); expect(r[r.length - 1][1]).toBe(to);
    r.forEach(([a, b], i) => { expect(days(a, b) > 0 && days(a, b) < 29).toBe(true); if (i) expect(days(r[i - 1][1], a) <= 1).toBe(true); });
  }
  expect(adEarliest("2027-01-02")).toBe("2026-07-03");
  expect(adEarliest("2026-08-31")).toBe("2026-03-01");
});
test("样例去掉买家、地址、收款账号，保留金额", () => {
  expect(scrub({ order_list: [{ order_sn: "A", buyer_username: "x", recipient_address: { phone: "1" }, item_list: [{ item_name: "n", image_info: {} }], buyer_total_amount: 3 }], payee_id: "9" }))
    .toEqual({ order_list: [{ order_sn: "A", item_list: [{ item_name: "n" }], buyer_total_amount: 3 }] });
});
test("到期提醒日", () => expect([31, 30, 29, 14, 7, 4, 3, 0, -1].map(dueNotice)).toEqual([false, true, false, true, true, false, true, true, true]));
test("跳转链接解析", () => {
  expect(parseLink("https://x/cb?code=c&state=s&main_account_id=5")).toEqual({ code: "c", state: "s", shop_id: "", main_account_id: "5" });
  expect(parseLink("abc")).toBeNull();
});
test("换令牌：抢到锁才换，新令牌存失败会再存", async () => {
  const shop = { shop_id: 9, refresh_token: "r0", access_token: "a0", access_until: null } as Shop;
  const saved: Record<string, unknown>[] = [];
  let free = true, fails = 1;
  const db = { from: () => ({ update: (v: Record<string, unknown>) => {
    const q = { eq: () => q, or: () => q, select: async () => ({ data: free ? [{ shop_id: 9 }] : [], error: null }), then: (ok: (x: unknown) => void) => { if (fails-- > 0) ok({ error: { message: "x" } }); else { saved.push(v); ok({ error: null }); } } };
    return q;
  } }) } as never;
  let calls = 0;
  stub(() => { calls++; return { access_token: "a1", refresh_token: "r1", expire_in: 14400 }; });
  expect((await fresh(db, app, shop)).access_token).toBe("a1");
  expect(saved[0].refresh_token).toBe("r1");
  free = false;
  await expect(fresh(db, app, shop)).rejects.toThrow("另一个任务");
  expect(calls).toBe(1);
});

test("订单、结算精简：去 0 和买家信息，保留计算用的字段", () => {
  const o = orderRow({ order_sn: "270101AAA", order_status: "CANCELLED", create_time: 5, pay_time: null, cod: true, buyer_username: "x", fulfillment_flag: "fulfilled_by_shopee", estimated_shipping_fee: 0, package_list: [{ logistics_status: "L" }], item_list: [{ model_sku: "A-1", item_sku: "A", model_name: "n", model_quantity_purchased: 2, model_discounted_price: 3, model_original_price: 4 }] });
  expect(o).toEqual({ sn: "270101AAA", st: "CANCELLED", ct: 5, doc: { cod: true, ff: "fulfilled_by_shopee", log: "L", items: [["A-1", 2, 3, 4, 0, 0]] } });
  expect(escrowOf({ escrow_detail: { order_sn: "S", order_income: { escrow_amount: 1.5, service_fee: 0, items: [{ a: 1 }], buyer_payment_method: "x", order_adjustment: [{ amount: -1, adjustment_reason: "r" }] }, return_order_sn_list: ["r"] } })).toEqual(["S", { escrow_amount: 1.5, order_adjustment: [{ amount: -1, adjustment_reason: "r" }], returns: 1 }]);
});

/** 假库：只认任务表和几个 rpc */
function fakeDb(job: Record<string, unknown>) {
  const saved: Record<string, unknown>[] = [], rpcs: [string, Record<string, unknown>][] = [];
  let given = false;
  const shop = { shop_id: 9, access_token: "t", refresh_token: "r", access_until: new Date(Date.now() + 3600_000).toISOString() };
  const chain = (data: unknown) => { const c: Record<string, unknown> = {}; for (const k of ["select", "eq"]) c[k] = () => c; c.maybeSingle = async () => ({ data, error: null }); c.then = (ok: (v: unknown) => void) => ok({ data, count: 0, error: null }); return c; };
  const db = {
    rpc: async (fn: string, args: Record<string, unknown>) => { rpcs.push([fn, args]); if (fn === "shopee_claim") { if (given) return { data: [], error: null }; given = true; return { data: [job], error: null }; } return { data: fn === "shopee_release" ? ["A"] : null, error: null }; },
    from: (t: string) => ({ ...chain(t === "shopee_app" ? app : shop), update: (v: Record<string, unknown>) => { saved.push(v); return chain(null); }, upsert: async () => ({ error: null }) }),
  };
  return { db: db as never, saved, rpcs };
}
const JOB = { id: 1, shop_id: 9, t0: "2026-12-01T00:00:00Z", t1: "2026-12-15T00:00:00Z", prio: 10, cursor: "", n: 0, doc: {}, tries: 1 };

test("重新启用：停用期间不断开，每段不超过 14 天", () => {
  const last = Date.parse("2027-02-01T00:30:00Z"), now = Date.parse("2027-03-10T05:20:00Z");
  const u = gapJobs(9, last, now).filter((x) => x.kind === "upd");
  expect([u[0].t0, u[u.length - 1].t1]).toEqual(["2027-01-23T00:00:00.000Z", "2027-03-10T05:00:00.000Z"]);
  u.forEach((x, i) => { expect(Date.parse(x.t1) - Date.parse(x.t0) <= 14 * 86400_000).toBe(true); if (i) expect(x.t0).toBe(u[i - 1].t1); });
  expect(gapJobs(9, last, now).length).toBe(u.length * 3);
});
test("单量：翻页累计，按订单号归月", async () => {
  const f = fakeDb({ ...JOB, kind: "cnt" });
  stub((u) => ({ response: u.searchParams.get("cursor") ? { more: false, order_list: [{ order_sn: "261202B", order_status: "SHIPPED" }] } : { more: true, next_cursor: "1", order_list: [{ order_sn: "261201A", order_status: "CANCELLED" }] } }));
  expect((await step(f.db)).pages).toBe(2);
  const last = f.saved[f.saved.length - 1];
  expect([last.status, last.n, last.doc]).toEqual(["done", 2, { "2026-12": [2, 1] }]);
});
test("订单：一单读不出结算明细，其余照存；回的单数不对就报错不丢单", async () => {
  const f = fakeDb({ ...JOB, kind: "ord" }), all = ["261201A", "261201B", "261201C"];
  let lose = false;
  stub((u, init) => {
    if (u.pathname.endsWith("get_order_list")) return { response: { more: false, order_list: all.map((order_sn) => ({ order_sn, order_status: "SHIPPED" })) } };
    if (u.pathname.endsWith("get_order_detail")) return { response: { order_list: all.slice(lose ? 1 : 0).map((order_sn) => ({ order_sn, create_time: 1, item_list: [] })) } };
    const sns = (JSON.parse(String(init?.body)) as { order_sn_list: string[] }).order_sn_list;
    return sns.includes("261201B") ? { error: "order_not_found" } : { response: sns.map((order_sn) => ({ escrow_detail: { order_sn, order_income: { escrow_amount: 1 } } })) };
  });
  expect((await step(f.db)).err).toBe(undefined);
  const rows = f.rpcs.find(([n]) => n === "shopee_put")![1].p_rows as { sn: string; esc: unknown }[];
  expect(rows.map((r) => [r.sn, !!r.esc])).toEqual([["261201A", true], ["261201B", false], ["261201C", true]]);
  lose = true;
  const g = fakeDb({ ...JOB, kind: "ord" });
  expect((await step(g.db)).err?.includes("只回 2 单")).toBe(true);
  expect(g.saved[g.saved.length - 1].status).toBe("todo");
});
test("到账：逐笔逐页读，订单收入只记合计，其余逐行存", async () => {
  const f = fakeDb({ ...JOB, kind: "pay" });
  stub((u, init) => {
    if (u.pathname.endsWith("get_payout_info")) return { response: { more: false, payout_list: [{ payout_time: 2, from_amount: 7, encrypted_payout_id: "y" }, { payout_time: 1, from_amount: 5, encrypted_payout_id: "x" }] } };
    const b = JSON.parse(String(init?.body)) as { encrypted_payout_ids: string[]; cursor: string };
    return { response: { more: b.encrypted_payout_ids[0] === "x" && !b.cursor, next_cursor: "c2", transactions: [{ amount: 6, billing_transaction_type: "Escrow" }, { amount: -1, billing_transaction_type: "ADJUSTMENT", scenario: "s" }] } };
  });
  expect((await step(f.db)).pages).toBe(3);
  const calls = f.rpcs.filter(([n]) => n === "shopee_bill_page").map(([, a]) => [a.p_pid, a.p_first, a.p_sum, (a.p_rows as unknown[]).length, a.p_cursor]);
  expect(calls).toEqual([["1-5", true, 6, 1, "0|c2"], ["1-5", false, 6, 1, "1|"], ["2-7", true, 6, 1, "1|"]]);
});

test("没启用的店：周一查，周一没查成就往后补", () => {
  // 2027-01-04 是周一
  expect([idleDue(null, "2027-01-03"), idleDue(null, "2027-01-04"), idleDue("2027-01-04", "2027-01-04"), idleDue("2027-01-04", "2027-01-10"), idleDue("2027-01-04", "2027-01-11"), idleDue("2027-01-04", "2027-01-12"), idleDue("2027-01-12", "2027-01-13")]).toEqual([false, true, false, false, true, true, false]);
});
test("没启用的店：30 天不断开；取消和没付款不算单；没单没花费不提醒", async () => {
  const shop = { shop_id: 9, access_token: "t", region: "MX" } as Shop, spans: number[][] = [], days: string[] = [];
  let empty = false;
  stub((u) => {
    const g = (k: string) => u.searchParams.get(k)!;
    if (u.pathname.endsWith("get_order_list")) { spans.push([+g("time_from"), +g("time_to")]); return { response: { more: false, order_list: empty || spans.length % 2 ? [] : [["A", "SHIPPED"], ["B", "CANCELLED"], ["C", "UNPAID"]].map(([order_sn, order_status]) => ({ order_sn, order_status })) } }; }
    if (u.pathname.endsWith("get_order_detail")) { expect(g("order_sn_list")).toBe("A"); return { response: { order_list: [{ order_sn: "A", currency: "MXN", item_list: [{ model_discounted_price: 100, model_quantity_purchased: 2 }] }] } }; }
    const [a, b] = [g("start_date"), g("end_date")].map((d) => Date.parse(d.split("-").reverse().join("-"))), r = [];
    for (let t = a; t <= b; t += 86400_000) { const d = new Date(t).toISOString().slice(0, 10); days.push(d); r.push({ date: d.split("-").reverse().join("-"), expense: empty ? 0 : 1, broad_gmv: empty ? 0 : 5 }); }
    return { response: r };
  });
  const now = Date.parse("2027-01-04T04:42:00+08:00"), x = await checkIdle(app, shop, now);
  expect(spans).toEqual([["2026-12-05", "2026-12-20"], ["2026-12-20", "2027-01-04"]].map(([a, b]) => [Date.parse(`${a}T00:00:00+08:00`) / 1000, Date.parse(`${b}T00:00:00+08:00`) / 1000 - 1]));
  expect(new Set(days).size).toBe(30); expect(days.length).toBe(30);
  expect(x).toEqual({ from: "2026-12-05", to: "2027-01-03", orders: 1, cancelled: 1, gmv: 200, ads: 30, ad_gmv: 150, cur: "MXN", more: false });
  expect(idleLine("MX 甲", x, { MXN: 20 })).toBe("MX 甲：订单 1（另取消 1） · GMV 200 MXN（≈ 10 USD） · 广告费 30 MXN（≈ 2 USD） · 广告 GMV 150 MXN（≈ 8 USD） · 广告 ROI 5.00");
  empty = true;
  expect(idleLine("MX 甲", await checkIdle(app, shop, now), {})).toBe(null);
});
test("手动读取：出错重试，连续 3 次才停；结果留着；离开页面不中断", async () => {
  const { pull, useShopeeRun: _u } = await import("./shopeeRun");
  const { shopeeApi } = await import("./shopeeApi");
  const old = shopeeApi.step, kept: string[] = [];
  (globalThis as { sessionStorage?: unknown }).sessionStorage = { getItem: () => null, setItem: (k: string, v: string) => { if (k === "shopee-run-log") kept.push(JSON.parse(v).text); }, removeItem: () => {} };
  const play = async (xs: ({ pages: number; left: number; err?: string } | Error)[]) => { let i = 0; shopeeApi.step = async () => { const x = xs[i++]; if (x instanceof Error) throw x; return x; }; await pull(10, 0); return [kept[kept.length - 1], i]; };
  expect(await play([{ pages: 5, left: 4 }, new Error("HTTP 503"), { pages: 2, left: 0 }])).toEqual(["订单、结算全部读完", 3]);
  expect(await play([{ pages: 5, left: 4 }, new Error("a"), new Error("b"), new Error("c")])).toEqual(["读取中断，读完 6 段，还剩 4 段；c", 4]);
  expect(await play(Array(4).fill({ pages: 0, left: 10 }))).toEqual(["另一个任务正在读，本次先停，读完 0 段，还剩 10 段", 4]);
  shopeeApi.step = old;
});
test("总进度：只算启用的店；3 分钟内有新数据 = 在读；刷新后接着读的标记", async () => {
  const { progress, pull, wasPulling } = await import("./shopeeRun");
  const t = Date.parse("2027-01-02T16:00:00Z"), x = (todo: number, bad: number, at: string) => ({ all: 82, todo, bad, at });
  const s = { 1: x(74, 0, "2027-01-02T15:49:00Z"), 2: x(72, 1, "2027-01-02T15:52:00+00:00"), 3: x(80, 0, "2027-01-02T15:59:59Z") };
  expect(progress(s, (id) => id !== 3, t)).toMatchObject({ all: 164, left: 146, done: 17, live: false, auto: false, next: "今天 10:00", at: "2027-01-02T15:52:00+00:00" });
  expect(progress(s, () => true, t).live).toBe(true);
  expect(progress(s, () => true, Date.parse("2027-01-03T02:00:00Z")).auto).toBe(true);
  expect(progress({}, () => true, t)).toMatchObject({ all: 0, live: false, at: null });
  const m = new Map<string, string>();
  (globalThis as { sessionStorage?: unknown }).sessionStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) };
  const { shopeeApi } = await import("./shopeeApi"), old = shopeeApi.step;
  let mid = false;
  shopeeApi.step = async () => { mid = wasPulling(); return { pages: 1, left: 0 }; };
  await pull(3, 0); shopeeApi.step = old;
  expect([mid, wasPulling()]).toEqual([true, false]);
});
