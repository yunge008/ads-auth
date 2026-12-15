import { buildWrites, colLetter, dateSerial, headerMap, lastDataRow, shiftFormula } from "./sampleRegister.ts";

const eq = (a: unknown, b: unknown, m = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} 期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
};

Deno.test("日期序列号与列字母", () => {
  eq(dateSerial("2026-12-15"), 46371, "12-15");
  eq(dateSerial("2026-12-16"), 46372, "12-16");
  eq(colLetter(0), "A"); eq(colLetter(25), "Z"); eq(colLetter(26), "AA");
});

Deno.test("公式平移：相对行号 +delta，$ 锁定与引号内不动", () => {
  eq(shiftFormula('=IFERROR( ROUND( S1810 / SWITCH( LEFT(C1810,2), "VN", 26250, "JP", 162), 2 ), "")', 1),
    '=IFERROR( ROUND( S1811 / SWITCH( LEFT(C1811,2), "VN", 26250, "JP", 162), 2 ), "")');
  eq(shiftFormula('=IF(P75<>"",HYPERLINK("https://www.tiktok.com/@artphro/video/"&P75,"点击预览"),"无VID")', 2),
    '=IF(P77<>"",HYPERLINK("https://www.tiktok.com/@artphro/video/"&P77,"点击预览"),"无VID")');
  eq(shiftFormula('=IF(COUNTIF($D$3:D12395,D12395)=1,"是","否")', 1), '=IF(COUNTIF($D$3:D12396,D12396)=1,"是","否")');
  eq(shiftFormula("=LEN(K12395)-LEN(SUBSTITUTE(K12395,\"+\",\"\"))+1", 3), "=LEN(K12398)-LEN(SUBSTITUTE(K12398,\"+\",\"\"))+1");
  eq(shiftFormula("=SUM('建联-阿南'!$A$3:$E$20047)", 5), "=SUM('建联-阿南'!$A$3:$E$20047)");
});

Deno.test("表头定位与最后数据行", () => {
  const h = ["负责同事", "发样日期", "地区/店铺", "用户名", "昵称\n缺失的后补", "粉丝数\n(k)", "联系方式", "30天GMV\nUSD", "履约率", "佣金\n 公开-广告",
    "样品寄送\n一行填写一个SKU", "寄送样品数量\n按产品个数算", "是否开通自动授权", "视频登记日期", "视频发布日期", "VID", "VID CODE", "备注", "30天GMV\n本币",
    "视频URL", "其他同事已建联", "code授权日期", "code授权错误原因", "是否为新达人", "联系渠道"];
  const c = headerMap(h);
  eq([c.staff, c.date, c.site, c.username, c.nickname, c.followers, c.fulfill, c.commission, c.sku, c.qty, c.gmvLocal, c.channel],
    [0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 18, 24]);
  eq(c.note, 17);
  eq(lastDataRow([["a"], [""], ["b"], [null], []]), 5);
  eq(lastDataRow([]), 2);
});

Deno.test("湘红 JP：写预留行，公式已在不重复写，佣金已预填不动", () => {
  const cols = { staff: 0, date: 1, site: 2, username: 3, nickname: 4, followers: 5, fulfill: 8, commission: 9, sku: 10, qty: 11, gmvLocal: 18, channel: 23 };
  const template = ["湘红", 46363, "JP", "anita.thapa78", "Anita Thapa", 1.9, null, "=IFERROR(S1810)", 1, "15-5", "1099-A", "=IF(K1810=\"\",0,1)",
    null, null, null, null, null, null, 241341, "=IF(P1810<>\"\",1,0)", "否"];
  const target = ["湘红", null, "JP", null, null, null, null, "=IFERROR(S1811)", null, null, null, "=IF(K1811=\"\",0,1)", null, null, null, null, null, null, null, "=IF(P1811<>\"\",1,0)", ""];
  const w = buildWrites({
    cols, staff: "湘红", site: "JP", ymd: "2026-12-16", firstRow: 1811, templateRow: 1810, template, targets: [target],
    items: [{ application_id: "1", username: "rupa.adhikari34", nickname: "Glowyrupa", followers: 1138, fulfill: 97.33, gmv_local: 15700, merchant_sku: "AR451", sku_name: "x" }],
  });
  const m = Object.fromEntries(w.map((x) => [x.col, x.v]));
  eq(m, { 0: "湘红", 1: 46372, 2: "JP", 3: "rupa.adhikari34", 4: "Glowyrupa", 5: 1.138, 8: 0.9733, 10: "AR451", 18: 15700, 23: "已通过样品中心申请", 9: "15-5" });
  eq(w.every((x) => x.row === 1811), true);
});

Deno.test("林乐欣：无预留行（补的新行全空）→ 复制平移公式、件数写 1、佣金沿用同站点", () => {
  const cols = { staff: 0, date: 1, site: 2, username: 3, sku: 10, qty: 11, commission: 9 };
  const template = ["林乐欣", 46360, "MX-AR", "00patrona1", "x", 31, null, "=ROUND(S11055/17.6,2)", "90.41%", "15-5", 1062, null, null, null, null, null, null, null, 50349, null, "否",
    null, null, "=IF(COUNTIF($D$3:D9623,D11055)=1,\"是\",\"否\")", "已通过样品中心申请"];
  const w = buildWrites({
    cols, staff: "林乐欣", site: "MX-AR", ymd: "2026-12-16", firstRow: 11056, templateRow: 11055, template, targets: [[], []],
    items: [1, 2].map((i) => ({ application_id: String(i), username: `u${i}`, nickname: "", followers: null, fulfill: null, gmv_local: null, merchant_sku: `AR${i}`, sku_name: "" })),
  });
  const r2 = Object.fromEntries(w.filter((x) => x.row === 11057).map((x) => [x.col, x.v]));
  eq(r2[7], { type: "formula", text: "=ROUND(S11057/17.6,2)" });
  eq(r2[23], { type: "formula", text: "=IF(COUNTIF($D$3:D9625,D11057)=1,\"是\",\"否\")" });
  eq(r2[11], 1); eq(r2[9], "15-5"); eq(r2[10], "AR2");
});

Deno.test("跨站点不沿用佣金（何莎莎 PH2 → PH）", () => {
  const w = buildWrites({
    cols: { staff: 0, date: 1, site: 2, username: 3, sku: 4, commission: 5 }, staff: "何莎莎", site: "PH", ymd: "2026-12-16", firstRow: 611, templateRow: 610,
    template: ["何莎莎", 1, "PH2", "a", "333", "15-5"], targets: [[]],
    items: [{ application_id: "1", username: "b", nickname: "", followers: null, fulfill: null, gmv_local: null, merchant_sku: "", sku_name: "AR9" }],
  });
  eq(w.some((x) => x.col === 5), false);
  eq(w.find((x) => x.col === 4)?.v, "AR9");
});

Deno.test("建联-自动：ARRAYFORMULA 不逐行复制，备注写批样人", () => {
  const cols = { staff: 0, date: 1, site: 2, username: 3, sku: 10, note: 17 };
  const template = ["自动", 46372, "JP", "a", "", "", "", "=ROUND(S3/162,2)", "", "", "AR1", "", "", "", "", "", "", "", "", "=IF(P3<>\"\",1,0)", "", "", "",
    "=ARRAYFORMULA(IF(D3:D8361=\"\",\"\",1))"];
  const w = buildWrites({
    cols, staff: "自动", site: "JP", ymd: "2026-12-16", note: "网页批样 · yunge", firstRow: 4, templateRow: 3, template, targets: [[]],
    items: [{ application_id: "1", username: "b", nickname: "", followers: null, fulfill: null, gmv_local: null, merchant_sku: "AR2", sku_name: "" }],
  });
  const m = Object.fromEntries(w.map((x) => [x.col, x.v]));
  eq(m[23], undefined, "ARRAYFORMULA");
  eq(m[7], { type: "formula", text: "=ROUND(S4/162,2)" });
  eq(m[17], "网页批样 · yunge");
  eq(m[0], "自动");
});
