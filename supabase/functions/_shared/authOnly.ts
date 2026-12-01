// 「只供执行授权用」的人员表行（负责人 2026-12-01）：
// 「手动授权」sheet 登记的是自有小号素材与占位行，只给「执行授权」TAB 读取授权码，
// 不是达人表 —— 归因、发样统计、素材成效等一切统计都不读它，也不把它当同事。
export const AUTH_ONLY_STAFF = new Set(["手动授权"]);
export function isAuthOnlyStaff(name: string | null | undefined): boolean {
  return AUTH_ONLY_STAFF.has(String(name ?? "").trim());
}
