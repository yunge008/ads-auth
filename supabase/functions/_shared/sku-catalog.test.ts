import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type ApiSku, compareAll, compareSheetRow, costCoverage, parseSheetRow, siteCode, stylePrefixesOf, summarize, verdictLabel,
} from "./sku-catalog.ts";

const api = (o: Partial<ApiSku>): ApiSku => ({
  country: "PH", sku_id: "S1", product_id: "P1", product_name: "Ring", seller_sku: "AR402", variant: null,
  product_status: "ACTIVATE", first_seen: "2026-12-15", ...o,
});
const row = (n: number, cells: string[]) => parseSheetRow(n, cells)!;

Deno.test("siteCode：MX 三店按应用、Chic=PH2、其余 region", () => {
  assertEquals(siteCode("MX", "mx-ar"), "MX-AR");
  assertEquals(siteCode("MX", "mx-sj"), "MX-SJ");
  assertEquals(siteCode("PH", "ph2"), "PH2");
  assertEquals(siteCode("PH", "sea"), "PH");
  assertEquals(siteCode("jp", "jp"), "JP");
});

Deno.test("比对：一致 / 商家SKU变 / 新增 / 接口无 / 无授权店 / 重复 / 已删除 / 国家不同", () => {
  const sites = new Set(["PH", "TH", "PH2"]);
  const sheet = [
    row(2, ["PH", "P1", "Ring", "S1", "", "AR402"]), // 一致（变体未取详情不比）
    row(3, ["TH", "P2", "Neck", "S2", "", "AR3153-B"]), // 后台改成 AR3153-B1
    row(4, ["PH", "P9", "Old", "S9", "", "AR100"]), // 接口无
    row(5, ["PHL", "P7", "X", "S7", "", "AR7"]), // 无授权店
    row(6, ["PH", "P1", "Ring", "S1", "", "AR402", "3.8"]), // 重复
    row(7, ["TH", "P8", "Del", "S8", "", "AR8"]), // 已删除
    row(8, ["PH", "P5", "Moved", "S5", "", "AR5"]), // 接口里在 PH2
  ];
  const apis = [
    api({}),
    api({ country: "TH", sku_id: "S2", product_id: "P2", product_name: "Neck", seller_sku: "AR3153-B1" }),
    api({ country: "TH", sku_id: "S8", product_id: "P8", product_name: "Del", seller_sku: "AR8", product_status: "DELETED" }),
    api({ country: "PH2", sku_id: "S5", product_id: "P5", product_name: "Moved", seller_sku: "AR5" }),
    api({ sku_id: "S3", product_id: "P3", product_name: "New", seller_sku: "AR452-A" }), // 新增
  ];
  const out = compareAll(apis, sheet, sites);
  assertEquals(out.map((r) => verdictLabel(r.verdict)), [
    "一致", "商家SKU不同", "接口无", "无授权店", "重复", "已删除", "国家不同", "新增", "新增",
  ]);
  const c = summarize(out);
  assertEquals(c["新增"], 2); // S3 + PH2 的 S5（源表国家写成 PH）
  assertEquals(c["商家SKU不同"], 1);
  assertEquals(c.total, 9);
});

Deno.test("比对 sheet 行：用接口值、保留 G–M、T 列记飞书原值、重复默认删除", () => {
  const s = row(3, ["TH", "P2", "Neck", "S2", "Gold", "AR3153-B", "3.8", "12", "手动输入", "AR3153", "", "", "", ""]);
  const [r] = compareAll([api({ country: "TH", sku_id: "S2", product_id: "P2", product_name: "Neck", seller_sku: "AR3153-B1" })], [s], new Set(["TH"]));
  const v = compareSheetRow(r, "2026-12-15", undefined);
  assertEquals(v.slice(0, 9), ["TH", "P2", "Neck", "S2", "Gold", "AR3153-B1", "3.8", "12", "手动输入"]);
  assertEquals(v[14], "在售");
  assertEquals(v[17], "商家SKU不同");
  assertEquals(v[19], "F: AR3153-B");
  const dup = compareAll([], [s, s], new Set(["TH"]))[1];
  assertEquals(compareSheetRow(dup, "2026-12-15", undefined)[18], "删除此行");
  assertEquals(compareSheetRow(r, "2026-12-15", { decision: "保留飞书值", override: "AR3153-B" }).slice(13, 19).join("|"), "AR3153-B|在售|2026-12-15|2026-12-15|商家SKU不同|保留飞书值");
});

Deno.test("成本覆盖：精确 / 同款号 / 包装码跳过 / 缺款号", () => {
  const keys = new Set(["AR402", "AR414-A", "1094-B3-60+AR399-B19"]);
  const styles = stylePrefixesOf(keys);
  assertEquals(costCoverage("AR402+AR414-B-7+B4+Bc8", keys, styles), []);
  assertEquals(costCoverage("AR-402", keys, styles), []);
  assertEquals(costCoverage("NE210-K+AR999", keys, styles), ["NE210-K", "AR999"]);
  assertEquals(costCoverage("GelangTangan306", keys, styles), ["GELANGTANGAN306"]);
});
