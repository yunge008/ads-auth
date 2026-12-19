// 跑法：node --experimental-strip-types src/lib/sample-digest.test.ts
import assert from "node:assert/strict";
import {
  creatorRows, DEFAULT_HEADER, digestCard, digestPost, isNoScopeError, planColumns, sheetRows, siteCounts, skuCell, SHEET_URL,
  type ApprovedSku, type DigestItem,
} from "./sample-digest.ts";

const now = Date.UTC(2026, 11, 18, 10, 47) / 1000; // 新加坡 12-18 18:47
const h = (x: number) => now + x * 3600;
const it = (site: string, shopId: string, key: string, deadline: number, sku: string, gmv: number | null = 1000, ful: number | null = 90): DigestItem => ({
  site, shopId, shop: `ARTPHRO.${site}`, creatorKey: key, username: key, nickname: key.toUpperCase(), deadlineTs: h(deadline), gmvUsd: gmv, fulfill: ful, sku,
});
const items: DigestItem[] = [
  it("PH", "s_ph", "creator_a", 29, "AR108", 14420.4, 95.41),
  it("PH", "s_ph", "creator_a", 30, "AR333", 14420.4, 95.41),
  it("MX-AR", "s_ar", "creator_b", 6, "AR402+406", 242, 80),
  it("JP", "s_jp", "creator_c", 47, "AR339-B21", null, null),
  it("PH", "s_ph", "creator_d", 1, "AR356", 2311, 97.28),
  it("PH", "s_ph", "creator_d", 20, "AR356"), // 同一 SKU 两张单，格子里只写一次
];
const approved: ApprovedSku[] = [
  { shopId: "s_ph", creatorKey: "creator_a", sku: "AR111" },
  { shopId: "s_ph", creatorKey: "creator_a", sku: "AR101" },
  { shopId: "s_ph", creatorKey: "creator_a", sku: "AR108" }, // 与待审批重复不算已通过
  { shopId: "s_jp", creatorKey: "creator_a", sku: "AR999" }, // 别的店同名达人不挂
];

// 各站点按剩余时间分段（按 SKU 计）：剩 ≤24 小时 / 24–48 小时
assert.deepEqual(siteCounts(items, now), [
  { site: "JP", h24: 0, h48: 1, total: 1 },
  { site: "MX-AR", h24: 1, h48: 0, total: 1 },
  { site: "PH", h24: 2, h48: 2, total: 4 },
]);
// 边界：剩正好 24 小时算「24小时内」
assert.deepEqual(siteCounts([it("TH", "s", "k", 24, "X")], now)[0], { site: "TH", h24: 1, h48: 0, total: 1 });

// 一行一个达人，最急在上；SKU 格：已通过一行 + 待审批一行
const rows = creatorRows(items, approved);
assert.deepEqual(rows.map((r) => r.username), ["creator_d", "creator_b", "creator_a", "creator_c"]);
assert.equal(skuCell(rows[2]), "已通过：AR101,AR111\n待审批：AR108,AR333");
assert.equal(skuCell(rows[0]), "待审批：AR356");

// 空表 → 默认表头
const empty = planColumns([]);
assert.equal(empty.writeHeader, true);
assert.deepEqual(empty.header, DEFAULT_HEADER);
const out = sheetRows(rows, empty.cols, now);
assert.equal(out.length, 4);
assert.deepEqual(out[0], ["PH", "ARTPHRO.PH", "@creator_d", "CREATOR_D", "2026-12-18 19:47", 1, 2311, 97.28, "待审批：AR356", "2026-12-18 18:47"]);
assert.deepEqual(out[2].slice(4, 9), ["2026-12-19 23:47", 29, 14420, 95.41, "已通过：AR101,AR111\n待审批：AR108,AR333"]);
assert.equal(out[3][6], ""); // 无 GMV 留空
assert.equal(out[3][7], "无");

// 已有表头：按列名对齐，旧版表头「审核截止(新加坡)」也认；不认识的列留空
const own = planColumns(["审核截止（新加坡）", "站点", "达人账号", "备注", "SKU"]);
assert.deepEqual(own.cols, ["deadline", "site", "username", null, "sku"]);
assert.throws(() => planColumns(["订单号", "金额", "日期"]), /表头对不上/);

// 群卡片：一个站点一行 + 合计 + 底部两个文字链接
const input = { items, rows, withinHours: 48, now, errors: [], sheetError: null, pageUrl: "https://x/outreach" };
const card = digestCard(input) as { header: { template: string; title: { content: string } }; elements: Record<string, unknown>[] };
assert.equal(card.header.title.content, "申样快过期·推荐批准：6 个 SKU · 4 位达人");
assert.equal(card.header.template, "green"); // 负责人 12-18：一律绿色
const cells = (e: Record<string, unknown>) => (e.columns as { elements: { content: string }[] }[]).map((c) => c.elements[0].content);
const sets = card.elements.filter((e) => e.tag === "column_set");
assert.deepEqual(sets.map(cells), [
  ["**站点**", "**24小时内**", "**24–48小时**", "**总数**"],
  ["JP", "0", "1", "1"],
  ["MX-AR", "1", "0", "1"],
  ["PH", "2", "2", "4"],
  ["**合计**", "**3**", "**3**", "**6**"],
]);
const last = card.elements[card.elements.length - 1] as { content: string };
assert.equal(last.content, `[去批样](https://x/outreach)　　[飞书明细表](${SHEET_URL})`);

// 写表失败 → 卡片里兜底列逐达人明细，不给明细表链接
const fb = digestCard({ ...input, sheetError: "飞书 token：99991663 invalid" }) as { elements: { tag: string; content?: string }[] };
const fbText = fb.elements.map((e) => e.content ?? "").join("\n");
assert.match(fbText, /明细写飞书表失败：飞书 token/);
assert.match(fbText, /PH｜@creator_a（CREATOR_A）｜截止 12-19 23:47（剩 29 小时）｜GMV \$14,420｜已通过：AR101,AR111；待审批：AR108,AR333/);
assert.ok(!fbText.includes(SHEET_URL));

// 卡片被拒时的富文本兜底：同样有文字链接
const post = digestPost(input);
assert.equal(post.title, "申样快过期·推荐批准：6 个 SKU · 4 位达人");
assert.deepEqual(post.content[0], [{ tag: "text", text: "JP　24小时内 0　24–48小时 1　总数 1" }]);
assert.deepEqual(post.content[post.content.length - 1], [
  { tag: "a", text: "去批样", href: "https://x/outreach" }, { tag: "text", text: "　　" }, { tag: "a", text: "飞书明细表", href: SHEET_URL },
]);

// 没有到期的：绿色标题、无表格、只给批样链接
const none = digestCard({ ...input, items: [], rows: [], errors: ["MY：HTTP 500"] }) as { header: { template: string; title: { content: string } }; elements: { tag: string; content?: string }[] };
assert.equal(none.header.title.content, "申样快过期·推荐批准：今天没有 48 小时内到期的");
assert.equal(none.header.template, "green");
assert.ok(!none.elements.some((e) => e.tag === "column_set"));
assert.match(none.elements.map((e) => e.content ?? "").join("\n"), /读取失败 1 处[\s\S]*MY：HTTP 500/);

// 负责人 12-19：没授权的站点不算读取失败，底部一行小字；读到但无到期的站点也列在同一行
assert.ok(isNoScopeError("sample_applications/search 失败：http=401 code=105005 Access denied. This app has not been granted any access scope"));
assert.ok(!isNoScopeError("HTTP 500"));
const noted = digestCard({ ...input, noAuth: ["US"], quietSites: ["TH", "VN"] }) as { elements: { tag: string; content?: string; elements?: { content: string }[] }[] };
const noteEl = noted.elements.find((e) => e.tag === "note");
assert.equal(noteEl?.elements?.[0].content, "未授权申样接口：US　·　无到期：TH、VN");
assert.ok(!noted.elements.some((e) => (e.content ?? "").includes("读取失败")));
assert.ok(!digestCard(input).elements.some((e) => (e as { tag: string }).tag === "note"));
const notedPost = digestPost({ ...input, noAuth: ["US"] });
assert.deepEqual(notedPost.content[notedPost.content.length - 2], [{ tag: "text", text: "未授权申样接口：US" }]);

console.log("sample-digest: all pass");
