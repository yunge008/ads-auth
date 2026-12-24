// 跑法：node --experimental-strip-types src/lib/video-post.test.ts
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as v from "./video-post.ts";

const expect = (a: unknown) => ({
  toBe: (b: unknown) => assert.equal(a, b),
  toEqual: (b: unknown) => assert.deepEqual(a, b),
  toBeNull: () => assert.equal(a, null),
  toContain: (b: string) => assert.ok(String(a).includes(b), `${a} 不含 ${b}`),
  toBeGreaterThanOrEqual: (b: number) => assert.ok((a as number) >= b),
  toBeLessThanOrEqual: (b: number) => assert.ok((a as number) <= b),
});

const NOW = Date.parse("2026-12-23T05:00:00+08:00");
describe("时段", () => {
  test("35 个：06:00–08:45 + 23:00", () => { expect(v.SLOTS.length).toBe(35); expect(v.SLOTS[33]).toBe("08:45"); expect(v.SLOTS[34]).toBe("23:00"); });
  test("新加坡 → UTC → 新加坡", () => { const i = v.slotIso("2026-12-24", "06:05"); expect(i).toBe("2026-12-23T22:05:00.000Z"); expect(v.sgStamp(i)).toBe("2026-12-24 06:05"); });
  test("非时段 / 已过 / 太远 / 坏值", () => {
    expect(v.scheduleError("2026-12-24T03:00:00.000Z", NOW)).toContain("只能选");
    expect(v.scheduleError("2026-12-23T22:05:30.000Z", NOW)).toContain("只能选");
    expect(v.scheduleError(v.slotIso("2026-12-22", "23:00"), NOW)).toContain("已过");
    expect(v.scheduleError(v.slotIso("2027-04-01", "23:00"), NOW)).toContain("60");
    expect(v.scheduleError("x", NOW)).toBe("时间无效");
    expect(v.scheduleError(v.slotIso("2026-12-23", "06:00"), NOW)).toBeNull();
  });
  test("下一个时段：08:46 → 当天 23:00；23:00 后 → 次日 06:00", () => {
    expect(v.nextSlot(Date.parse("2026-12-23T08:46:00+08:00"))).toEqual({ date: "2026-12-23", slot: "23:00" });
    expect(v.nextSlot(Date.parse("2026-12-31T23:01:00+08:00"))).toEqual({ date: "2027-01-01", slot: "06:00" });
  });
});
describe("文案", () => {
  test("挂车文案：泰文 / 越南文可以，标点表情超长不行", () => {
    expect(v.anchorError("สร้อยคอเงินแท้ 925")).toBeNull();
    expect(v.anchorError("Vòng tay bạc nữ")).toBeNull();
    expect(v.anchorError("Hot sale!")).toContain("标点");
    expect(v.anchorError("ring 💍")).toContain("标点");
    expect(v.anchorError("a".repeat(31))).toContain("31");
    expect(v.anchorError("  ")).toContain("必填");
  });
  test("各站点默认挂车文案是当地语言且能通过校验", () => {
    for (const r of ["PH", "PH2", "PHL", "SG", "US", "TH", "VN", "MY", "JP", "MX-AR", "BR", null]) {
      expect(v.anchorError(v.anchorDefault(r))).toBeNull();
      expect(v.isAnchorDefault(v.anchorDefault(r))).toBe(true);
    }
    expect(v.anchorDefault("PH2")).toBe("Click to buy");
    expect(v.anchorDefault("MX-NE")).toBe("Haz clic para comprar");
  });
  test("成效按 60 天切段：不重叠、不超 180 天", () => {
    expect(v.statWindows("2026-12-20", "2026-12-24")).toEqual([["2026-12-20", "2026-12-24"]]);
    expect(v.statWindows("2026-12-24", "2026-12-24")).toEqual([]);
    const w = v.statWindows("2026-01-01", "2026-12-24");
    expect(w[0][1]).toBe("2026-12-24");
    expect(w[w.length - 1][0]).toBe("2026-06-28");
    w.forEach(([a, b], i) => { expect((Date.parse(b) - Date.parse(a)) / 86400_000).toBeLessThanOrEqual(59); if (i) expect(b).toBe(w[i - 1][0]); });
  });
  test("标签去重、不重复加", () => {
    expect(v.parseTags("#a b，#A c#d-e")).toEqual(["a", "b", "c", "de"]);
    expect(v.addTags("hi #Gift", ["gift", "ring"])).toBe("hi #Gift #ring");
    expect(v.addTags("", ["ring"])).toBe("#ring");
    expect(v.addTags("x #ring", ["ring"])).toBe("x #ring");
  });
});
describe("分片", () => {
  for (const mb of [1, 10, 10.5, 14.9, 15, 24, 25.1, 499.9, 500]) test(`${mb}MB`, () => {
    const size = Math.floor(mb * v.MB), r = v.chunkRanges(size);
    expect(r[0][0]).toBe(0); expect(r[r.length - 1][1]).toBe(size);
    r.forEach(([a, b], i) => { if (i) expect(a).toBe(r[i - 1][1]); if (size > v.DIRECT_MAX) { expect(b - a).toBeGreaterThanOrEqual(5 * v.MB); expect(b - a).toBeLessThanOrEqual(30 * v.MB); } });
    expect(r.length).toBeLessThanOrEqual(100);
  });
});
test("名额", () => {
  expect(v.parseQuota("3/day")).toBe(3); expect(v.parseQuota("20/week")).toBeNull(); expect(v.parseQuota(null)).toBeNull();
  expect(v.effectiveLimit({ daily_limit: 5, last_quota: "3/day" })).toBe(5);
});
test("状态分组不重不漏", () => {
  const all = v.STATUS_GROUPS.flatMap((g) => [...g.s] as string[]).sort();
  expect(all).toEqual(Object.keys(v.STATUS_LABEL).sort());
});

describe("选商品", () => {
  const P = (id: string, sales: number, title: string, ...skus: string[]): v.Product => ({ id, title, price: "", image: null, sales, skus });
  const all = [
    P("1729701322902047734", 5, "Tennis bracelet", "AR303-A17", "AR303-B21"), P("1739280652744493046", 0, "Infinity Couple", "AR3031-B"),
    P("1739202804210042870", 7, "Keychain", "AR808-1-K+Bc8", "AR809-1"), P("1738731859392432118", 24, "Cuban", "AR179+AR303-A17"),
    P("1738858167097395190", 0, "Chain 925 silver", "AR807-1-2K+B4"), P("1738858167097395191", 1, "Chain", "AR807-10"), P("1739999999999999999", 0, "New today"),
  ];
  const f = (q: string, s: v.ProductSort = "sales") => v.findProducts(all, q, s).map((p) => p.id.slice(0, 7) + p.id.slice(-2));
  test("303 不出 3031，也不出 179+303", () => { expect(f("303")).toEqual(["172970134"]); expect(f("ar303")).toEqual(["172970134"]); expect(f("3031")).toEqual(["173928046"]); });
  test("807-1 只出该规格", () => expect(f("807-1")).toEqual(["173885890"]));
  test("809 没有以它为首的 → 含它的", () => expect(f("809")).toEqual(["173920270"]));
  test("商品 ID / 标题 / 空", () => { expect(f("1739280652744493046")).toEqual(["173928046"]); expect(f("925 silver")).toEqual(["173885890"]); expect(f("chain").length).toBe(3); expect(f("").length).toBe(7); });
  test("排序", () => { expect(f("")[0]).toBe("173873118"); expect(f("", "new")[0]).toBe("173999999"); expect(all[0].id).toBe("1729701322902047734"); });
});
