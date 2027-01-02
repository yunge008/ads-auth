// 跑法：node --experimental-strip-types src/lib/sku-new-card.test.ts
import assert from "node:assert/strict";
import { newProductsNotice, styleCodes, type NewProduct } from "./sku-new-card.ts";

const news: NewProduct[] = [
  { country: "PH2", product_id: "1739257400749295523", title: "ARTPHRO Custom Car Keychain, Personalize", skus: Array(12).fill("AR808-1-K"),
    no_cost: ["AR808-1-K", "AR808-1-2K", "AR808-1", "AR809-2-K", "AR809-2"] },
  { country: "TH", product_id: "1737732611332343798", title: "ARTPHROสร้อยข้อมือ", skus: ["AR339-B21"], no_cost: [] },
];
assert.deepEqual(styleCodes(["AR808-1-K", "AR808-2", "AR809-1-2K", "AR402+AR406"]), ["AR808", "AR809", "AR402", "AR406"]);
const n = newProductsNotice(news, "https://x", { appended: 5, url: "https://info" });
assert.equal(n.level, "warn");
assert.equal(n.title, "SKU匹配表新增 2 个商品 · 13 个 SKU · 1 个缺成本");
assert.deepEqual(n.lines, ["PH2 · 1739257400749295523 · 12 个 SKU · 缺成本 AR808、AR809", "TH · 1737732611332343798 · 1 个 SKU · 成本已有"]);
assert.deepEqual(n.links.map((l) => l.url), ["https://info", "https://x"]);
assert.equal(newProductsNotice([news[1]], "u").level, "ok");
assert.match(newProductsNotice([news[1]], "u", { appended: 0, error: "boom" }).lines[0], /写商品信息表失败：boom/);
console.log("sku-new-card ok");
