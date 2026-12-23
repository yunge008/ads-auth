import { describe, expect, it } from "vitest";
import { isRetired, ordersBatchSize, parseOrders } from "./review-orders";
import { siteCode } from "./sku-catalog";

describe("review-orders", () => {
  it("逐日出单：取 orders，缺字段的日子不当 0", () => {
    const m = parseOrders({ products: [
      { product_id: "1", trend: { intervals: [{ date: "2026-12-20", metrics: { orders: 3 } }, { date: "2026-12-21", metrics: { orders: 0 } }, { date: "2026-12-22", metrics: {} }] } },
      { product_id: "2" },
    ] });
    expect([...m.get("1")!]).toEqual([["2026-12-20", 3], ["2026-12-21", 0]]);
    expect(m.has("2")).toBe(false);
    expect(parseOrders(null).size).toBe(0);
  });
  it("批量大小随天数收缩", () => {
    expect([1, 8, 27, 60, 1000].map(ordersBatchSize)).toEqual([100, 100, 29, 13, 1]);
  });
  it("识别下线错误", () => {
    expect(isRetired(new Error("商品 1：http=410 code=36009034 This endpoint is being retired"))).toBe(true);
    expect(isRetired(new Error("http=500 code=36009003"))).toBe(false);
  });
  it("PH 两店站点键不同", () => {
    expect([siteCode("PH", "sea"), siteCode("PH", "ph2"), siteCode("MX", "mx-ar"), siteCode("TH", null)]).toEqual(["PH", "PH2", "MX-AR", "TH"]);
  });
});
