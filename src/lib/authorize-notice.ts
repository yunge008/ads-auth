// 每日自动授权飞书通知里「无授权账号」的明细行（按同事分组）。没有这类素材时返回空数组，不占通知。
// 登记超过 RECENT_DAYS 天的只报条数，不逐条列，避免同一批改不了的旧数据每天重复刷屏。
export type NoAccountRow = {
  staff_name: string;
  sheet_name: string;
  row_number: number;
  country?: string;
  creator_name?: string;
  vid?: string;
  register_date?: string; // YYYY-MM-DD，可为空
};

const RECENT_DAYS = 7;
const MAX_PER_STAFF = 10;

/** configuredCountries = 设置里登记过广告户的国家（含停用），用来区分「国家写错」与「该国家的户没启用」；null = 没查到，不写原因。 */
export function noAccountLines(rows: NoAccountRow[], configuredCountries: Set<string> | null, now = Date.now()): string[] {
  const cutoff = new Date(now + 8 * 3600_000 - RECENT_DAYS * 86400_000).toISOString().slice(0, 10);
  const byStaff = new Map<string, NoAccountRow[]>();
  for (const r of rows) byStaff.set(r.staff_name, [...(byStaff.get(r.staff_name) ?? []), r]);

  const lines: string[] = [];
  for (const [staff, all] of byStaff) {
    lines.push(`⚠️ ${staff}：${all.length} 条无授权账号`);
    const recent = all.filter((r) => !r.register_date || r.register_date >= cutoff);
    for (const r of recent.slice(0, MAX_PER_STAFF)) {
      const c = (r.country ?? "").trim();
      const todo = !configuredCountries
        ? ""
        : configuredCountries.has(c)
          ? "｜广告户未启用或未连接，找管理员"
          : "｜国家写法不对，改 C 列";
      lines.push(`　${r.sheet_name} 第 ${r.row_number} 行｜${c}｜${r.creator_name || "—"}｜${r.vid ?? ""}${todo}`);
    }
    if (recent.length > MAX_PER_STAFF) lines.push(`　另 ${recent.length - MAX_PER_STAFF} 条未列出`);
    if (all.length > recent.length) {
      lines.push(`　登记超过 ${RECENT_DAYS} 天的 ${all.length - recent.length} 条不再逐条列`);
    }
  }
  return lines;
}
