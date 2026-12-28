// 虚构小样本：仓库公开，真实文件、成本、广告费不进测试
import { describe, expect, test } from "bun:test";
import * as XLSX from "xlsx";
import { copyRows, viewRows } from "./columns";
import { adOf, computeSp, fileRows, spread, type PanelInput } from "./compute";
import { parseAdDays, parseFinance, parseOrders, parseSpFile, payCode } from "./parse";
import { costMap, skuUnit } from "./skumap";
import { FIN_FIELDS, F, payOf, type FinBatch, type OrderLine } from "./types";

const book = (sheets: Record<string, unknown[][]>) => {
  const wb = XLSX.utils.book_new();
  for (const [n, r] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(r), n);
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
};
type Fin = { acct?: string; cur?: string; adjust?: [string, number][] | null; payout?: number; pay?: string };
/** 两单：各原价 100、佣金 -10 → 拨款 90 */
function fin({ acct = "artphro01.ph", cur = "₱", adjust = [["Paid Ads Service", -30]], payout, pay = "2030-03-10" }: Fin = {}) {
  const adj = (adjust ?? []).reduce((a, x) => a + x[1], 0);
  const s: Record<string, unknown[][]> = {
    Summary: [["总收入", null, 200], ["总花费", null, -20], ["总调整金额", null, adj], ["总拨款金额", null, payout ?? 180 + adj]],
    Income: [["帐号", "", "", "到"], [acct, "", "", pay], [], [], [`小计 ${cur}`], ["编号", "订单编号", "订单成立时间", "拨款完成日期", "商品原价", "商品折扣", "退款金額", "卖家支付运费", "佣金", `拨款金额 (${cur})`],
      [1, "A1", "2030-02-27", pay, 100, 0, 0, 0, -10, 90], [2, "A2", "2030-03-02", pay, 100, 0, 0, 0, -10, 90]],
  };
  if (adjust) s.Adjustment = [["编号", "调整维度", "订单编号", "费用类型", "调整场景", "调整金额", "备注"], ...adjust.map((a, i) => [i + 1, "Shop", "-", "", a[0], a[1], ""])];
  return book(s);
}
const PH = ["Order ID", "Order Status", "Cancel reason", "Return / Refund Status", "Order Creation Date", "Order Paid Time", "Ship Time", "Order fulfillment type", "SKU Reference No.", "Variation Name", "Quantity", "Product Subtotal", "Seller Voucher(PHP)", "Service Fee", "Estimated Shipping Fee", "Shipping Rebate Estimate", "Reverse Shipping Fee", "Buyer Paid Shipping Fee", "Receiver Name"];
const ord = (rows: unknown[][]) => book({ orders: [PH, ...rows] });
const line = (id: string, o: { st?: string; why?: string; paid?: string; ship?: string; sku?: string; q?: number; v?: number; d?: string } = {}) =>
  [id, o.st ?? "Completed", o.why ?? "", "", o.d ?? "2030-03-02 10:00", o.paid ?? "", o.ship ?? "", "Full", o.sku ?? "AR1", "", o.q ?? 1, o.v ?? 100, 0, 5, 20, 0, 0, 0, "买家甲"];

describe("结算文件", () => {
  test("识别站点、拨款日，核对全过", () => {
    const p = parseFinance(fin(), "财务 PH 300310.xlsx");
    expect([p.site, p.key, p.meta.orders]).toEqual(["PH", "2030-03-10", 2]);
    expect(p.checks.filter((c) => !c.ok)).toEqual([]);
  });
  test("没有 Adjustment 表按 0", () => {
    const p = parseFinance(fin({ adjust: null }), "财务 PH 300310.xlsx");
    expect(p.adjust).toEqual([]);
    expect(p.checks.every((c) => c.ok)).toBe(true);
  });
  test("守恒不过不能生效", () => expect(parseFinance(fin({ payout: 999 }), "a.xlsx").checks.some((c) => c.block && !c.ok)).toBe(true));
  test("文件名站点、币种和内容不一致直接拒绝", () => {
    expect(() => parseFinance(fin(), "财务 TH 300310.xlsx")).toThrow("内容是 PH");
    expect(() => parseFinance(fin({ cur: "฿" }), "a.xlsx")).toThrow("对不上");
    expect(() => parseFinance(fin({ acct: "someone" }), "a.xlsx")).toThrow("不认识的卖家帐号");
  });
  test("订单太早 → 要选进不进结算周期", () => expect(parseFinance(fin({ pay: "2031-01-10" }), "a.xlsx").meta.suspect).toBe(true));
  test("不是 xlsx", () => expect(() => parseSpFile(new TextEncoder().encode("hello"), "a.xlsx")).toThrow("不是有效的"));
});

describe("订单表", () => {
  test("一单多行：金额合到第一行，不带买家信息", () => {
    const p = parseOrders(ord([line("B1", { paid: "x", q: 2 }), line("B1", { paid: "x", sku: "AR2" })]), "订单 PH 203003.xlsx");
    expect(p.meta.orders).toBe(1);
    expect(p.orders!.map((o) => o.v)).toEqual([200, null]);
    expect(JSON.stringify(p)).not.toContain("买家甲");
  });
  test("缺卷、跨月、站点不符", () => {
    expect(() => parseOrders(ord([line("B1")]), "Order_part_1_of_3.xlsx")).toThrow("共 3 卷");
    expect(parseOrders(ord([line("B1"), line("B2", { d: "2030-04-01 00:00" })]), "a.xlsx").checks[0].ok).toBe(false);
    expect(() => parseOrders(ord([line("B1")]), "订单 TH 203003.xlsx")).toThrow("内容是 PH");
  });
  test("没付款：PH 只认系统取消，TH 排除货到付款", () => {
    const c = { status: "Cancelled", paid: "", method: "" };
    expect(payCode("PH", { ...c, reason: "Cancelled by system reason : Buyer payment not received" })).toBe(1);
    expect(payCode("PH", { ...c, reason: "Cancelled by buyer" })).toBe(2);
    expect(payCode("PH", { ...c, status: "Completed", reason: "" })).toBe(0);
    const t = { status: "ยกเลิกแล้ว", paid: "", reason: "" };
    expect(payCode("TH", { ...t, method: "พร้อมเพย์" })).toBe(1);
    expect(payCode("TH", { ...t, method: "เก็บเงินปลายทาง" })).toBe(3);
  });
});

test("日广告费：两种表头、GBK、重复、负数、本币", () => {
  const csv = (s: string) => parseAdDays(new TextEncoder().encode(s), "a.csv");
  expect(csv("日期,PH广告费(USD),TH广告费(USD)\n2030-03-01,10,\n2030-03-02,0,5")).toEqual([{ site: "PH", day: "2030-03-01", usd: 10 }, { site: "PH", day: "2030-03-02", usd: 0 }, { site: "TH", day: "2030-03-02", usd: 5 }]);
  expect(csv("日期,站点,广告费\n2030-03-01,th,3")).toEqual([{ site: "TH", day: "2030-03-01", usd: 3 }]);
  // 「日期」的 GBK 字节
  expect(parseAdDays(new Uint8Array([0xc8, 0xd5, 0xc6, 0xda, ...new TextEncoder().encode(",PH\n2030-03-01,7")]), "a.csv")[0].usd).toBe(7);
  expect(() => csv("日期,PH\n2030-03-01,1\n2030-03-01,2")).toThrow("出现两次");
  expect(() => csv("日期,PH\n2030-03-01,-1")).toThrow("负数");
  expect(() => csv("日期,PH(₱)\n2030-03-01,1")).toThrow("USD");
});

const batch = (id: number, paydate: string, o: Partial<FinBatch> = {}): FinBatch => ({ id, site: "PH", paydate, file: "", off_chain: false, summary: { income: 200, expense: -20, adjust: 0, payout: 180 }, facts: {}, adjust: [], order_max: "", at: "", source: "upload", ...o });

test("结算周期：不进周期的文件不当上一份；调整按天摊且合计不变", () => {
  const fs = fileRows([batch(1, "2030-02-25"), batch(2, "2030-02-28", { off_chain: true }), batch(3, "2030-03-05")], { payback: [["PH", "2030-03-05", 3, ""]], ads: [] }, [{ site: "PH", from: "2030-01-01", to: "2030-02-28", rate: 60 }]);
  expect(fs.map((f) => [f.start, f.days, f.rateKind])).toEqual([["2030-02-25", 1, "估算"], ["2030-02-28", 1, "估算"], ["2030-02-26", 8, "实际到账"]]);
  expect(fs[2].rate).toBe(60);
  const s = spread(-80, "2030-02-26", "2030-03-05");
  expect([s.get("2030-02"), s.get("2030-03")]).toEqual([-30, -50]);
});

test("广告费：整月日费用 > 飞书月费用 > 不全的日费用", () => {
  const fs = { payback: [], ads: [["2030-02", 500, null, ""]] as [string, number | null, number | null, string][] };
  expect(adOf("PH", "2030-02", [{ site: "PH", ym: "2030-02", days: 28, usd: 280 }], fs)).toMatchObject({ usd: 280, kind: "日费用" });
  expect(adOf("PH", "2030-02", [{ site: "PH", ym: "2030-02", days: 27, usd: 270 }], fs)).toMatchObject({ usd: 500, kind: "飞书月费用" });
  expect(adOf("TH", "2030-02", [{ site: "TH", ym: "2030-02", days: 1, usd: 9 }], fs)).toMatchObject({ usd: 9, kind: "日费用不全" });
  expect(adOf("TH", "2030-02", [], fs)).toMatchObject({ usd: null, kind: "缺" });
});

describe("月度汇总", () => {
  const facts = Array(FIN_FIELDS.length + 1).fill(0);
  facts[0] = 1; facts[1 + FIN_FIELDS.indexOf("商品原价")] = 600; facts[1 + FIN_FIELDS.indexOf("佣金")] = -60; facts[1 + FIN_FIELDS.indexOf("拨款金额")] = 540;
  const cost = costMap([["SKU", "成本"], ["AR1", 14], ["B2", 1]]);
  const doc = { ord: [[F.SETTLED | F.SHIPPED | 16, 1, 600, 600, -30, 20], [F.CANCEL | 64, 2, 300, 300, 0, 0]], sku: [["AR1", F.SETTLED | F.SHIPPED | 16, 2], ["AR1", F.CANCEL | 64, 2]] as [string, number, number][] };
  const input: PanelInput = { batches: [batch(1, "2030-03-10", { facts: { "2030-03": facts } })], orders: [{ site: "PH", ym: "2030-03", doc, at: "", file: "", pruned: false }], feishu: { payback: [], ads: [["2030-03", 2, null, ""]] }, rates: [{ site: "PH", from: "2030-01-01", to: null, rate: 60 }], adDays: [], cost };
  const r = computeSp(input).rows[0];
  test("没付款的单不进订单侧，财务侧不变", () => {
    expect(payOf(64)).toBe(1);
    expect([r.m.BK, r.m.BL, r.m.BF, r.m.BW]).toEqual([1, 2, 10, 0]);
    expect(r.unpaid).toEqual({ orders: 2, units: 2, v: 300 });
    const all = computeSp({ ...input, unpaid: "keepAll" }).rows[0];
    expect([all.m.BK, all.m.BF, all.m.BW]).toEqual([3, 15, 2]);
    expect(all.m.G).toBe(r.m.G!);
  });
  test("成本 = 件数 ×（产品 + 包装 + 操作）+ 海外仓", () => {
    const u = skuUnit("AR1", cost);
    expect(r.m.BZ!).toBeCloseTo(2 * (u.prod + u.pkg + 0.5 + 1.2) * 0.147928994, 8);
  });
  test("锁定：显示锁定值，只列差异；锁定时的成本不受后来改动影响", () => {
    const lock = { site: "PH" as const, ym: "2030-03", source: "calc" as const, result: { m: r.m, s: r.s }, costs: { AR1: 14, B2: 1 }, locked_at: "", locked_by: "" };
    const cost2 = costMap([["SKU", "成本"], ["AR1", 28], ["B2", 1]]), now = computeSp({ ...input, cost: cost2 });
    const v = viewRows(now, [lock])[0];
    expect(v.m.BZ).toBe(r.m.BZ!);
    expect(v.diffs.map((d) => d.col.col)).toContain("BZ");
    expect(viewRows(computeSp({ ...input, cost: cost2, frozen: new Map([["PH|2030-03", cost]]) }), [lock])[0].diffs).toEqual([]);
  });
  test("复制用汇总：全年至今 = 各月合计", () => {
    const c = copyRows(viewRows(computeSp(input), []), "2030");
    expect(c.map((x) => x.label)).toEqual(["全年至今", "2030-03"]);
    expect(c[0].v).toEqual(c[1].v);
  });
});

test("标准行类型：金额只在第一行", () => {
  const o: OrderLine[] = parseOrders(ord([line("B1", { paid: "x" })]), "a.xlsx").orders!;
  expect(o[0]).toMatchObject({ order_id: "B1", d: "2030-03-02", sku: "AR1", qty: 1 });
});
