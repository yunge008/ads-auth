// 跑法：node --experimental-strip-types src/lib/attr-margin-view.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { covers, emptyMargin, netOf, restOf, sumMargins } from "./attr-margin-view.ts";
import type { MarginRow } from "./attr-margin.ts";

const row = (o: Partial<MarginRow>): MarginRow => ({ bucket: "STAFF", staff: "甲", role: "BD", site: "PH", ...emptyMargin(), ...o });
const items = [
  { month: "2026-11", rows: [row({ orders: 100, goods: 300, ad: 150, sample: 20, storage: 4, tax: 6 }), row({ staff: "乙", sample: 30, sample_orders: 5 }), row({ bucket: "PRODUCT_CARD", staff: "", role: "", orders: 40, goods: 90, ad: 10 })] },
  { month: "2026-11", rows: [row({ site: "TH", orders: 10, goods: 25, ad: 5 })] },
  { month: "2026-12", rows: [row({ orders: 7, goods: 9 })] },
];

test("预估毛利 = 商品毛利 − 广告 − 样品 − 仓储 − 税筹", () => {
  const m = sumMargins(items, ["2026-11"], "PH").get("甲|BD")!;
  assert.equal(netOf(m), 300 - 150 - 20 - 4 - 6);
});

test("多站点、多月份相加；站点筛选只算该站", () => {
  assert.equal(sumMargins(items, ["2026-11"], "").get("甲|BD")!.orders, 110);
  assert.equal(sumMargins(items, ["2026-11", "2026-12"], "").get("甲|BD")!.orders, 117);
  assert.equal(sumMargins(items, ["2026-11"], "TH").get("甲|BD")!.orders, 10);
});

test("订单数对不上（缺站点 / 缺月份）不显示", () => {
  const m = sumMargins(items, ["2026-11"], "PH").get("甲|BD");
  assert.equal(covers(m, 100), true);
  assert.equal(covers(m, 110), false);
  assert.equal(covers(undefined, 0), false);
});

test("没有归因 GMV 的同事的样品进「其余样品」，各行之和 = 合计", () => {
  const all = sumMargins(items, ["2026-11"], "");
  const rest = restOf(all, ["甲|BD", "PRODUCT_CARD"]);
  assert.equal(rest.sample, 30);
  assert.equal([...all.values()].reduce((a, m) => a + netOf(m)!, 0), netOf(all.get("甲|BD")!)! + netOf(all.get("PRODUCT_CARD")!)! + netOf(rest)!);
});

test("有站点算不出商品毛利 → 整行不给毛利，不当 0", () => {
  const all = sumMargins([...items, { month: "2026-11", rows: [row({ site: "US", orders: 1, goods: null })] }], ["2026-11"], "");
  assert.equal(netOf(all.get("甲|BD")!), null);
});
