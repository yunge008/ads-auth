// 全站统一的日期范围快捷项（负责人 2026-12-22 定 8 个）。日期一律 YYYY-MM-DD；「今天」= 新加坡自然日。
// 近 N 天 = 以 max（默认今天）为最后一天往前共 N 天；数据 T+1 的页面传 max = 昨天。
export type DateRange = [start: string, end: string];
export type DatePreset = { k: string; label: string; range: (max: string, today: string) => DateRange };

export const sgToday = (now = Date.now()) => new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
export const shiftDay = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

export const lastDays = (n: number): DatePreset => ({
  k: String(n), label: `近 ${n} 天`, range: (max) => [shiftDay(max, 1 - n), max],
});

export const DATE_PRESETS: DatePreset[] = [
  { k: "today", label: "今天", range: (_, t) => [t, t] },
  { k: "yday", label: "昨天", range: (_, t) => [shiftDay(t, -1), shiftDay(t, -1)] },
  lastDays(7),
  lastDays(15),
  lastDays(30),
  { k: "month", label: "本月", range: (max, t) => [`${t.slice(0, 7)}-01`, max] },
  {
    k: "lastmonth", label: "上个月",
    range: (_, t) => {
      const end = shiftDay(`${t.slice(0, 7)}-01`, -1);
      return [`${end.slice(0, 7)}-01`, end];
    },
  },
  { k: "year", label: "今年", range: (max, t) => [`${t.slice(0, 4)}-01-01`, max] },
];

/** 快捷项 → 起止日期；该页还没有数据的（如 T+1 页面的「今天」、每月 1 号的「本月」）返回 null */
export function presetRange(p: DatePreset, max?: string, today = sgToday()): DateRange | null {
  const m = max ?? today;
  const r = p.range(m, today);
  return r[0] > r[1] || r[1] > m ? null : r;
}
