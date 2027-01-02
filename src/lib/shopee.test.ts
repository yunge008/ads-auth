import { afterEach, expect, test } from "bun:test";
import { adEarliest, adRanges, authUrl, call, checkState, dueNotice, fresh, scrub, sign, type App, type Shop } from "./shopee.server";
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
