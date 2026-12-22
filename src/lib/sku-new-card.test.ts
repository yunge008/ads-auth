// 跑法：node --experimental-strip-types src/lib/sku-new-card.test.ts
import assert from "node:assert/strict";
import { newProductsCard, newProductsText, styleCodes, type NewProduct } from "./sku-new-card.ts";

const news: NewProduct[] = [
  { country: "PH2", product_id: "1739257400749295523", title: "ARTPHRO Custom Car Keychain, Personalize", skus: Array(12).fill("AR808-1-K"),
    no_cost: ["AR808-1-K", "AR808-1-2K", "AR808-1", "AR809-2-K", "AR809-2"] },
  { country: "TH", product_id: "1737732611332343798", title: "ARTPHROสร้อยข้อมือ", skus: ["AR339-B21"], no_cost: [] },
];
assert.deepEqual(styleCodes(["AR808-1-K", "AR808-2", "AR809-1-2K", "AR402+AR406"]), ["AR808", "AR809", "AR402", "AR406"]);
const card = newProductsCard(news, "https://x") as { header: { template: string; title: { content: string } }; elements: { tag: string }[] };
assert.equal(card.header.template, "orange");
assert.equal(card.header.title.content, "SKU匹配表新增 2 个商品 · 13 个 SKU · 1 个缺成本");
assert.equal(card.elements.filter((e) => e.tag === "column_set").length, 3); // 表头 + 一行一个 PID
const js = JSON.stringify(card);
assert.ok(js.includes("缺 AR808、AR809") && js.includes("✓"));
assert.equal(newProductsText(news, "https://x")[0], "PH2　1739257400749295523　12 个 SKU　缺成本：AR808、AR809");
const green = newProductsCard([news[1]], "u") as { header: { template: string } };
assert.equal(green.header.template, "green");
const withInfo = JSON.stringify(newProductsCard(news, "https://x", { appended: 5, url: "https://info" }));
assert.ok(withInfo.includes("已追加 5 个 SKU") && withInfo.includes("https://info"));
assert.ok(newProductsText(news, "u", { appended: 5, url: "i" }).some((l) => l.startsWith("已追加 5 个")));
console.log("sku-new-card ok");
