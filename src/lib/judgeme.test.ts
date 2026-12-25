import test from "node:test";
import assert from "node:assert/strict";
import { buildJudgeme, codeMap, skuCode, type JmProduct, type JmRow } from "./judgeme.ts";

const P = (id: string, handle: string, codes: string[]): JmProduct => ({ id, handle, title: handle, codes, img: null });
const shop = [
  P("1", "family", ["333", "375", "376"]), P("2", "oval", ["333"]),
  P("3", "clover-necklace", ["108", "439"]), P("4", "clover-ring", ["439", "108"]), P("5", "band", ["414", "413"]),
];
let k = 0;
const R = (o: Partial<JmRow> = {}): JmRow => ({
  review_id: `r${++k}`, code: "333", star: 5, at: "2026-12-05", name: `n${k}`, lang: "en", body_en: `text ${k}`, title_en: null, reply_en: null,
  body_lo: null, title_lo: null, reply_lo: null, imgs: null, ...o,
});

test("款号归属", () => {
  const m = codeMap(shop);
  assert.deepEqual(["333", "375", "376", "108", "439", "413"].map((c) => m.get(c)!.handle), ["oval", "family", "family", "clover-necklace", "clover-ring", "band"]);
  assert.deepEqual(["AR303-A", "AR063", "AR000", "B4", "AR333-A17+5-K"].map(skuCode), ["3136", "1063", null, null, "333"]);
});
test("带图优先、CSV 格式、转义", () => {
  const b = buildJudgeme([R({ body_en: 'a "b", c\nd' }), R({ imgs: ["u1", "u2"], title_en: "Nice", name: null })], shop);
  const [head, first] = b.files[0].csv.split("\n");
  assert.equal(head, "title,body,rating,review_date,reviewer_name,reviewer_email,product_id,product_handle,reply,picture_urls");
  assert.match(first, /^Nice,text \d+,5,05\/12\/2026,Anonymous,,2,oval,,"u1,u2"$/);
  assert.ok(b.files[0].csv.includes('"a ""b"", c\nd"'));
  assert.equal(b.withImg, 1);
});
test("相同内容最多 3 条、同买家同内容 1 条、每商品上限、没有对应商品", () => {
  const b = buildJudgeme([...Array(5)].map(() => R({ body_en: "Nice!" })).concat(R({ name: "x", body_en: "A b" }), R({ name: "x", body_en: "a b" }), R({ code: "999" })), shop);
  assert.equal(b.n, 4);
  assert.deepEqual(b.left, { 网店没有对应商品: 1, "相同内容超过 3 条": 2, 同一买家相同内容: 1 });
  assert.equal(buildJudgeme([...Array(9)].map(() => R()), shop, 5).n, 5);
});
test("均分 ≥4.5，从最后的 4★ 去掉", () => {
  const b = buildJudgeme([R(), R(), R({ star: 4 }), R({ star: 4 }), R({ star: 4, imgs: ["u"] })], shop);
  assert.equal(b.avg, 4.5);
  assert.ok(b.files[0].csv.includes(",u\n"));
  assert.equal(buildJudgeme([R({ star: 4 })], shop).n, 0);
});
test("原文比例：es ≤15%、th ≤3%、ja ≤2%", () => {
  const b = buildJudgeme([...Array(100)].map((_, i) => R(i < 40 ? { lang: "es", body_lo: `hola ${i}` } : i < 50 ? { lang: "th", body_lo: `ดี ${i}` } : i < 60 ? { lang: "ja", body_lo: `良い ${i}` } : {})), shop);
  assert.deepEqual(b.langs, { es: 15, th: 3, ja: 2, en: 80 });
});
test("超过 2500 行按商品拆，重新下载结果一致", () => {
  const rows = ["333", "375", "108", "439", "413"].flatMap((c) => [...Array(1100)].map(() => R({ code: c, ...(k % 3 ? {} : { lang: "es", body_lo: `hola ${k}` }) })));
  const b = buildJudgeme(rows, shop);
  assert.ok(b.files.length >= 3 && b.files.every((f) => f.n <= 2500));
  assert.equal(new Set(b.files.flatMap((f) => f.handles)).size, b.files.flatMap((f) => f.handles).length);
  assert.equal(b.files.reduce((s, f) => s + f.n, 0), 5500);
  const f = b.files[0];
  const again = buildJudgeme(rows.filter((r) => f.ids.includes(r.review_id)).reverse(), shop);
  assert.equal(again.files.length, 1);
  assert.equal(again.files[0].csv, f.csv);
});
test("不支持的字符直接报错", () => assert.throws(() => buildJudgeme([R({ body_en: "nice 😍" })], shop), /不支持的字符/));
