import { dutyStaff } from "./siteDuty.ts";
import { readPaged } from "./paged.ts";

function eq(a: unknown, b: unknown, msg = "") {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} 期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
}
const P = (staff_name: string, country: string, start_date: string, end_date: string | null = null) => ({ staff_name, country, start_date, end_date });
const perms = [
  P("李汝华", "PH", "2026-07-01"), P("陈晓桃", "PH", "2026-11-02"), P("何莎莎", "PH", "2026-09-15", "2026-10-15"),
  P("李汝华", "PH2", "2026-05-01"), P("李汝华", "US", "2024-01-01", "2026-11-30"), P("黄汝桦", "US", "2026-11-30"),
];

Deno.test("站点负责人：PH 两人在任，离任的不算；PH2 与 PH 分开", () => {
  eq(dutyStaff(perms, "PH", "2026-12-22"), ["李汝华", "陈晓桃"]);
  eq(dutyStaff(perms, "PH2", "2026-12-22"), ["李汝华"]);
});
Deno.test("站点负责人：起止日都含当天；没人负责的站点为空", () => {
  eq(dutyStaff(perms, "PH", "2026-10-15"), ["李汝华", "何莎莎"]);
  eq(dutyStaff(perms, "PH", "2026-10-16"), ["李汝华"]);
  eq(dutyStaff(perms, "US", "2026-11-30"), ["李汝华", "黄汝桦"]);
  eq(dutyStaff(perms, "SG", "2026-12-22"), []);
});
Deno.test("readPaged：单次最多回 1000 行时翻到底，不漏不重", async () => {
  for (const n of [0, 687, 1000, 1559, 2000]) {
    const all = Array.from({ length: n }, (_, i) => i);
    const got = await readPaged<number>((a, b) => Promise.resolve({ data: all.slice(a, Math.min(b + 1, a + 1000)), error: null }));
    eq(got, all, `${n} 行`);
  }
});
