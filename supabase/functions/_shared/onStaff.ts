// 在职口径（1227.813，负责人 12-27）：当月只要有一天在职就算在职；离职次月起才算离职（页面置灰、收进折叠栏）。
// 例：11-03 离职 → 看 11 月 = 在职，看 12 月 = 离职。
// 只管显示，不参与归因判定。纯函数，前端也引用本文件。

export type StaffStatus = { active: boolean; left_date?: string | null };

/** from = 所看范围的起点（YYYY-MM 或 YYYY-MM-DD）；离职日没登记 → 按已离职 */
export function onStaff(s: StaffStatus, from: string): boolean {
  return s.active || (!!s.left_date && s.left_date.slice(0, 7) >= from.slice(0, 7));
}

/**
 * 快照里的 active 是生成那天的状态（离职前生成的 = 在职，重算后就变离职），读取时按月份重判。
 * 人员表里没有、或停用但没登记离职日的 → 保留快照原值。
 */
export function restampActive<T extends { staff_name: string; role: string; active: boolean }>(
  staff: T[],
  month: string,
  meta: Map<string, StaffStatus>,
): T[] {
  return staff.map((s) => {
    const m = meta.get(`${s.staff_name}|${s.role}`);
    return !m || (!m.active && !m.left_date) ? s : { ...s, active: onStaff(m, month) };
  });
}

// deno-lint-ignore no-explicit-any
type Db = { from: (t: string) => any };
export type StaffStatusRow = { name: string; role: string; active: boolean; left_date: string | null };

/** 人员表（含离职日）。left_date 列还没建（SQL 未执行）时退回不带该列，页面照旧可用 */
export async function loadStaffStatus(db: Db): Promise<StaffStatusRow[]> {
  let { data, error } = await db.from("staff_sheets").select("name, role, active, left_date").order("id");
  if (error && /left_date/.test(error.message)) ({ data, error } = await db.from("staff_sheets").select("name, role, active").order("id"));
  if (error) throw new Error(error.message);
  return ((data ?? []) as StaffStatusRow[]).map((r) => ({ name: r.name, role: r.role, active: !!r.active, left_date: r.left_date ?? null }));
}
