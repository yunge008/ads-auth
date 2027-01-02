import { expect, test } from "bun:test";
import { mergeCells, mergeLines, spItem, type MergeItem } from "./fin-merge";
import type { ViewRow } from "./sp-fin/columns";

const it = (ym: string, platform: "TK" | "SP", site: string, oGmv: number, oProfit: number, orders = 10, sample = 0): MergeItem =>
  ({ ym, platform, site, fGmv: oGmv, fProfit: oProfit, oGmv, oProfit, ad: oGmv / 10, orders, sample, settled: 9, base: 10, adNote: "" });
const items = [it("2026-11", "TK", "TH", 100, 10), it("2026-11", "TK", "PH", 300, 60, 10, 2), it("2026-11", "SP", "PH", 200, 10), it("2026-12", "TK", "PH", 400, 40), it("2026-12", "TK", "TH", 50, 5)];

test("期间 → 平台 → 站点；合计等于各站点相加，比率用合计重算", () => {
  const ls = mergeLines(items, ["2026-12", "2026-11"]);
  const name = (p: string) => ls.filter((l) => l.period === p).map((l) => `${l.platform} ${l.site}`);
  expect([...new Set(ls.map((l) => l.period))]).toEqual(["2026-11～12", "2026-12", "2026-11"]);
  expect(name("2026-11")).toEqual(["全部 总计", "TK 小计", "TK PH", "TK TH", "SP PH"]);
  const all = ls[0].sums!;
  expect(all.oGmv).toBe(1050);
  expect(all.oGmv).toBe(items.reduce((a, x) => a + x.oGmv, 0));
  const nov = mergeCells(ls.find((l) => l.period === "2026-11" && l.kind === "total")!.sums!);
  expect(nov[6].v).toBeCloseTo(80 / 600);
  expect(nov[10].v).toBeCloseTo(600 / 28);
});
test("有过数据的站点缺月份时留空行，不冒充 0", () => {
  const l = mergeLines(items, ["2026-12"]).find((x) => x.platform === "SP")!;
  expect([l.site, l.sums]).toEqual(["PH", null]);
});
test("只剩一个站点不出合计；没有数据返回空", () => {
  expect(mergeLines([items[0]], ["2026-11"]).map((l) => l.kind)).toEqual(["site"]);
  expect(mergeLines([], ["2026-11"])).toEqual([]);
});
test("SP 订单GMV 取主行、订单毛利取副行", () => {
  const x = spItem({ site: "PH", ym: "2026-11", m: { C: 90, G: 9, BF: 100, BH: 50, M: 5, BK: 10, BW: 3, BX: 1, CF: 7 }, s: { BH: 12 }, diffs: [] } as ViewRow);
  expect([x.oGmv, x.oProfit, x.base, x.settled]).toEqual([100, 12, 8, 7]);
});
