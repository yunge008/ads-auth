import { describe, expect, test } from "bun:test";
import { cleanLimits, DEFAULT_LIMITS as D, matchGroup, matchMat, unpack, type Group, type Mat, type Raw } from "./ad-analysis";
import { AUTH_HEAD, cellDate, planAuthSheet } from "./auth-sheet";

const mat = (x: Partial<Mat>) => ({ site: "PH", vid: "7700000000000000001", status: "投放中", c: 0, g: 0, o: 0, i: 0, k: 0, pid: { pid: "1", title: null, sku: "AR333-A-K,AR333-B" }, nPid: 1, handle: "h", nick: "昵称", posted: "2026-12-04", raw: null, acct: null, group: {} as Group, ...x }) as Mat;

describe("素材分组", () => {
  test("需要授权：三种状态、订单 ≥2，没花费也算", () => {
    for (const s of ["需要授权", "不可用", "已拒绝"]) expect(matchMat("auth", mat({ status: s, o: 2 }), D)).toBe(true);
    expect(matchMat("auth", mat({ status: "需要授权", o: 1 }), D)).toBe(false);
    expect(matchMat("auth", mat({ status: "未投放", o: 9 }), D)).toBe(false);
  });
  test("待加热 / ROI 过低：花费 0 没有 ROI，不算", () => {
    expect(matchMat("heat", mat({ status: "未投放", o: 5, c: 5, g: 15 }), D)).toBe(true);
    expect(matchMat("heat", mat({ status: "未投放", o: 5, c: 5, g: 14.9 }), D)).toBe(false);
    expect(matchMat("low", mat({ c: 10, g: 15 }), D)).toBe(true);
    expect(matchMat("low", mat({ c: 0, g: 0 }), { ...D, low: { c: 0, r: 99 } })).toBe(false);
  });
  test("建议拆分：5 个品 40%、2–4 个品 80%、单品组和停用组不列", () => {
    const g = (cs: number[], on = true) => ({ on, c: cs.reduce((a, b) => a + b, 0), g: 0, pids: cs.map((c) => ({ c, g: 0 })) }) as unknown as Group;
    expect(matchGroup("split", g([40, 15, 15, 15, 15]), D)).toBe(true);
    expect(matchGroup("split", g([70, 30]), D)).toBe(false);
    expect(matchGroup("split", g([80, 20]), D)).toBe(true);
    expect(matchGroup("split", g([80, 20], false), D)).toBe(false);
    expect(matchGroup("split", g([100]), D)).toBe(false);
  });
  test("门槛：坏值回默认", () => {
    expect(cleanLimits({ auth: { o: -1, c: 3 }, x: 1 }).auth).toEqual({ o: 2, c: 3 });
    expect(cleanLimits(null)).toEqual(D);
  });
  test("解包：分 → 美元、组与商品对上", () => {
    const d = unpack({ days: [], prev: [], groups: [["PH", "9", "组", "ENABLE", 250, 1000, 2, 1, 1, 1]], pids: [["1", "t", "AR1"]], gp: [[0, 0, 250, 1000, 2]], mats: [["PH", "7", 250, 1000, 2, 1, 1, 0, 1, 0, "NOT_DELIVERYING", null, null, null, null]], min: null, synced: null } as Raw);
    expect([d.mats[0].status, d.mats[0].c, d.mats[0].group.name, d.groups[0].pids[0].g]).toEqual(["未投放", 2.5, "组", 10]);
  });
});

describe("素材重新授权", () => {
  const row = (vid: string, st: string, k = "", l = "", j = "") => ["PH", "", "", vid, "n", 1, st, "", "", j, k, l];
  test("新素材接在最后一行后面；已有的只更新状态", () => {
    const v = [AUTH_HEAD, row("1", "不可用"), row("2", "需要授权", "", "", "2026/12/20"), [null, null, null, null, null, null, null, null, null, null, null, null]];
    const p = planAuthSheet(v, [mat({ vid: "2", status: "需要授权" }), mat({ vid: "3", status: "不可用" })], new Map([["3", "张"]]), new Map([["1", "投放中"], ["2", "需要授权"]]), "2027-01-02");
    expect([p.at, p.append.length, p.skipped, p.append[0][3], p.append[0][2], p.append[0][8]]).toEqual([4, 1, 1, "3", "AR333", "张"]);
    expect(p.updates).toEqual([{ row: 2, status: "投放中", from: "不可用", vid: "1" }]);
  });
  test("已在表里：登记 / 反馈较晚的一个超过 30 天才另加一行，不看进度", () => {
    const run = (j: string, l = "", k = "") => {
      const p = planAuthSheet([AUTH_HEAD, row("2", "不可用", k, l, j)], [mat({ vid: "2" })], new Map(), new Map([["2", "需要授权"]]), "2027-01-02");
      return [p.append.length, p.updates.length];
    };
    expect(run("2026/12/2")).toEqual([1, 0]);  // 31 天
    expect(run("2026/12/3")).toEqual([0, 1]);  // 30 天
    expect(run("2026/10/1", "2026/12/20", "已授权")).toEqual([0, 1]);
    expect(run("2026/10/1", "2026/11/1")).toEqual([1, 0]);
  });
  test("表头变了就停写；日期格式", () => {
    expect(() => planAuthSheet([["国家", "SKU"]], [], new Map(), new Map(), "2027-01-02")).toThrow("第 2 列");
    expect([cellDate("2026.05.09"), cellDate("46283"), cellDate("2026/9/21"), cellDate("")]).toEqual(["2026-05-09", "2026-09-18", "2026-09-21", null]);
  });
});
