import { describe, expect, test } from "bun:test";
import { coarseTerm, skuStockMatch as m, warehouseKey } from "./sku-stock";

describe("skuStockMatch", () => {
  test("精确：本身 + -K，不含组合 / 相近款", () => {
    for (const s of ["AR333-B", "AR333-B-K", "AR333-B-2K", " ar333-b ", "333-B", "AR333B"]) expect(m(s, "AR333-B", "exact")).toBe(true);
    for (const s of ["AR333-B+B4", "AR333-A", "AR333-B40", "AR1333-B", "AR333-B+AR333-B", ""]) expect(m(s, "AR333-B", "exact")).toBe(false);
  });
  test("精确：带 -K 只出 -K", () => {
    expect(m("AR333-B-K", "AR333-B-K", "exact")).toBe(true);
    expect(m("AR333-B", "AR333-B-K", "exact")).toBe(false);
  });
  test("精确：数字规格", () => {
    expect(m("AR807-1-2K", "807-1", "exact")).toBe(true);
    expect(m("AR807-10", "807-1", "exact")).toBe(false);
    expect(m("AR167-45-K", "AR167-45", "exact")).toBe(true);
    expect(m("AR167-45-K", "AR167", "exact")).toBe(false);
    expect(m("AR3122-2K", "AR3122", "exact")).toBe(true);
    expect(m("AR306-B21K", "AR306-B21", "exact")).toBe(true);
  });
  test("精确：组合不分顺序", () => {
    expect(m("AR376-B + AR333-B", "AR333-B+AR376-B", "exact")).toBe(true);
    expect(m("AR333-B+AR376-B+B4", "AR333-B+AR376-B", "exact")).toBe(false);
  });
  test("模糊", () => {
    for (const s of ["AR333-B", "AR333-B+B4", "AR375-B-K+333-B-K+B4", "AR333-B40"]) expect(m(s, "AR333-B", "fuzzy")).toBe(true);
    for (const s of ["AR1333-B", "AR333-A"]) expect(m(s, "333-B", "fuzzy")).toBe(false);
  });
});

test("coarseTerm", () => {
  expect(coarseTerm("AR333-B")).toBe("333");
  expect(coarseTerm("AR333-B+AR3126-B")).toBe("3126");
  expect(coarseTerm("tote")).toBe("TOTE");
  expect(coarseTerm("%_")).toBe("");
});

test("warehouseKey：PH / PH2 同仓，MX 不同仓分开", () => {
  const addr = { full_address: "Stall #3 150 Mabalas-balas road, San Rafael" };
  const a = warehouseKey("PH", { id: "7408981670398871297", name: "ARTPHRO.PH", sub_type: "CB_OVERSEA_WAREHOUSE", address: addr });
  const b = warehouseKey("PH", { id: "7626840273095722772", name: "ARTPHRO.PH", sub_type: "CB_OVERSEA_WAREHOUSE", address: addr });
  expect(a.key).toBe(b.key);
  expect(warehouseKey("MX", { name: "XRZ" }).key).not.toBe(warehouseKey("MX", { name: " PRO -3cang" }).key);
  expect(warehouseKey("JP", { name: "ARTPHRO国内仓", sub_type: "CB_DIRECT_SHIPPING_WAREHOUSE" }).name).toBe("国内仓");
});
