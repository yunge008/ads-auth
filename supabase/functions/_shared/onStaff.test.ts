import { onStaff, restampActive } from "./onStaff.ts";

function eq(a: unknown, b: unknown, msg = "") {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} 期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
}

Deno.test("当月有一天在职就算在职：11-03 离职，看 11 月在职、12 月离职", () => {
  const s = { active: false, left_date: "2026-11-03" };
  eq(onStaff(s, "2026-10"), true);
  eq(onStaff(s, "2026-11"), true);
  eq(onStaff(s, "2026-12"), false);
});

Deno.test("日期范围按起点所在月：12-25 离职，范围 12-27 起仍在职，2027-01-01 起离职", () => {
  const s = { active: false, left_date: "2026-12-25" };
  eq(onStaff(s, "2026-12-27"), true);
  eq(onStaff(s, "2027-01-01"), false);
});

Deno.test("月末 / 月初离职边界", () => {
  eq(onStaff({ active: false, left_date: "2026-10-31" }, "2026-11"), false);
  eq(onStaff({ active: false, left_date: "2026-11-01" }, "2026-11"), true);
});

Deno.test("停用但没登记离职日 = 离职；启用中不看离职日", () => {
  eq(onStaff({ active: false, left_date: null }, "2026-01"), false);
  eq(onStaff({ active: true, left_date: "2025-01-01" }, "2026-12"), true);
});

Deno.test("快照重判：按月份；人员表没有或没登记离职日 → 保留快照值；金额不动", () => {
  const meta = new Map([
    ["甲|BD", { active: false, left_date: "2026-11-03" }],
    ["乙|BD", { active: false, left_date: null }],
  ]);
  const rows = [
    { staff_name: "甲", role: "BD", active: false, gmv: 10 },
    { staff_name: "乙", role: "BD", active: true, gmv: 20 },
    { staff_name: "丙", role: "BD", active: false, gmv: 30 },
  ];
  eq(restampActive(rows, "2026-11", meta).map((r) => [r.active, r.gmv]), [[true, 10], [true, 20], [false, 30]]);
  eq(restampActive([{ ...rows[0], active: true }], "2026-12", meta)[0].active, false);
});
