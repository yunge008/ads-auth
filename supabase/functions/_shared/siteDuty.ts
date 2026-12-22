// 站点负责人判定（1222.727，负责人 12-22：一般用户只能批自己负责站点的样品，站长 / 管理员全部可批）。
// 数据 = staff_site_permissions（每晚从飞书「绩效配置表」重建）；PH 与 PH2 是两个站点，分开算。

export type SitePermission = { staff_name: string; country: string; start_date: string; end_date: string | null };

/** 某天（YYYY-MM-DD）在任的站点负责人，起止日都含当天 */
export function dutyStaff(perms: SitePermission[], site: string, ymd: string): string[] {
  const s = site.trim().toUpperCase();
  return [...new Set(perms
    .filter((p) => p.country.trim().toUpperCase() === s && p.start_date <= ymd && (!p.end_date || p.end_date >= ymd))
    .map((p) => p.staff_name))];
}
