// 跑法：deno test supabase/functions/_shared/engrave.test.ts
import { bjTime, closeReason, compareSheetRows, countLines, hoursSince, isEngravedSku, matchesRule, orderSkus, parseSkuText, skuText } from "./engrave.ts";

function eq(a: unknown, b: unknown, msg = "") {
  const sa = JSON.stringify(a), sb = JSON.stringify(b);
  if (sa !== sb) throw new Error(`${msg} expected ${sb} got ${sa}`);
}
const L = (seller_sku: string, extra: Record<string, unknown> = {}) => ({ seller_sku, ...extra });

Deno.test("刻字 SKU 判定（真实 SKU）", () => {
  eq(isEngravedSku("AR807-2-2K+Bc8"), true);
  eq(isEngravedSku("AR333-B-K+AR3126-B-K"), true);
  eq(isEngravedSku("AR183-B-K+B4"), true);
  eq(isEngravedSku("AR363-A-k"), true, "小写 k");
  eq(isEngravedSku("AR303-A19"), false);
  eq(isEngravedSku("AR333-B+B4"), false);
  eq(isEngravedSku("AR179+AR303-A17+B4"), false);
  eq(isEngravedSku(""), false);
});

Deno.test("旧规则（min_items=3、min_engraved=1、不看留言）仍可配置", () => {
  // 3 件，1 件刻字 → 登记
  eq(matchesRule({ id: "a", line_items: [L("AR807-1-2K+Bc8"), L("AR303-A19"), L("AR303-B17")] }, 3), true);
  // 2 件全刻字 → 不登记
  eq(matchesRule({ id: "b", line_items: [L("AR807-1-2K"), L("AR807-2-2K")] }, 3), false);
  // 4 件无刻字 → 不登记
  eq(matchesRule({ id: "c", line_items: [L("AR303-A19"), L("AR303-A19"), L("AR141"), L("AR141")] }, 3), false);
  // 3 件其中 1 件已取消 → 有效 2 件，不登记
  eq(matchesRule({ id: "d", line_items: [L("AR807-1-2K"), L("AR141"), L("AR141", { display_status: "CANCELLED" })] }, 3), false);
  // 赠品不计件
  eq(matchesRule({ id: "e", line_items: [L("AR807-1-2K"), L("AR141"), L("AR000", { is_gift: true })] }, 3), false);
});

Deno.test("刻字 SKU 汇总", () => {
  eq(countLines({ id: "x", line_items: [L("AR807-1-2K"), L("AR807-1-2K"), L("AR333-B-K"), L("AR141")] }),
    { items: 4, engraved: 3, skus: "AR807-1-2K×2, AR333-B-K" });
});

Deno.test("关闭原因", () => {
  eq(closeReason({ id: "1", status: "AWAITING_SHIPMENT" }, ""), null);
  eq(closeReason({ id: "1", status: "AWAITING_SHIPMENT", buyer_message: "front: Lloyd" }, ""), null, "客户留言不算");
  eq(closeReason({ id: "1", status: "AWAITING_SHIPMENT", seller_note: "已要到" }, ""), "已备注");
  eq(closeReason({ id: "1", status: "AWAITING_SHIPMENT" }, "已解决"), "已解决");
  eq(closeReason({ id: "1", status: "AWAITING_SHIPMENT" }, "已无刻字发货"), "已无刻字发货");
  eq(closeReason({ id: "1", status: "AWAITING_SHIPMENT" }, " 已取消 "), "已取消");
  eq(closeReason({ id: "1", status: "AWAITING_SHIPMENT" }, "沟通2次"), null, "沟通 N 次继续跟进");
  eq(closeReason({ id: "1", status: "AWAITING_COLLECTION" }, ""), "已发货");
  eq(closeReason({ id: "1", status: "IN_TRANSIT" }, ""), "已发货");
  eq(closeReason({ id: "1", status: "CANCELLED" }, ""), "已取消");
  eq(closeReason({ id: "1", status: "ON_HOLD" }, ""), null);
  eq(closeReason(null, ""), null);
});

Deno.test("北京时间与小时数", () => {
  eq(bjTime(1764811800), "2025-12-04 09:30"); // 2025-12-04 01:30 UTC
  eq(hoursSince(1764811800, (1764811800 + 30 * 3600) * 1000), 30);
});

Deno.test("订单 SKU：刻字排前、件数合并", () => {
  const x = orderSkus({ id: "y", line_items: [L("AR141"), L("AR807-1-2K"), L("AR141"), L("AR807-1-2K"), L("AR000", { is_gift: true })] });
  eq(x.map(skuText), ["AR807-1-2K×2", "AR141×2"]);
  eq(x.map((v) => v.eng), [true, false]);
});

Deno.test("登记规则第 4 版：刻字 ≥1 件且无客户留言", () => {
  const R = { minEngraved: 2, singleNoMsg: true };
  eq(matchesRule({ id: "a", line_items: [L("AR807-1-2K"), L("AR807-1-2K")] }, R), true, "刻字 2 件");
  eq(matchesRule({ id: "b", line_items: [L("AR807-1-2K"), L("AR141")] }, R), true, "刻字 1 件、无留言");
  eq(matchesRule({ id: "c", line_items: [L("AR807-1-2K"), L("AR141")], buyer_message: "front: Lloyd" }, R), false, "刻字 1 件、有留言");
  eq(matchesRule({ id: "d", line_items: [L("AR807-1-2K"), L("AR807-2-2K")], buyer_message: "x" }, R), false, "刻字 2 件、有留言不登记（第 4 版变更）");
  eq(matchesRule({ id: "e", line_items: [L("AR141"), L("AR141")] }, R), false, "无刻字");
});

Deno.test("订单SKU 文本还原刻字段", () => {
  eq(parseSkuText("AR807-1-2K+B4×2, AR807-2-2K+B4, AR141×3"), [
    { sku: "AR807-1-2K+B4", n: 2, eng: true }, { sku: "AR807-2-2K+B4", n: 1, eng: true }, { sku: "AR141", n: 3, eng: false },
  ]);
  eq(parseSkuText(""), []);
});

Deno.test("飞书表排序：待发货 → 刻字件数↓ → 总件数↓ → 首次登记↑", () => {
  const r = (id: string, items: number, eng: number, st: string, first: string) => [id, "PH", "", items, eng, "", st, "", "", "", "", first];
  const rows = [
    r("a", 5, 1, "已发货", "2026-12-05 08:00"),
    r("b", 3, 2, "待发货", "2026-12-06 08:00"),
    r("c", 4, 2, "待发货", "2026-12-07 08:00"),
    r("d", 4, 2, "待发货", "2026-12-05 08:00"),
    r("e", 2, 3, "待发货", "2026-12-08 08:00"),
    r("f", 9, 9, "待处理", "2026-12-01 08:00"),
  ];
  eq(rows.sort(compareSheetRows).map((x) => x[0]), ["e", "d", "c", "b", "f", "a"]);
});
