// 达人出单 · 混剪登记等前后端共用的小函数
import { SITE_ORDER } from "./sites";

/** 国家标签底色（负责人 2026-12-29 定固定颜色） */
export const SITE_HUE: Record<string, number> = { PH: 215, PH2: 190, PHL: 200, TH: 275, VN: 0, MY: 38, SG: 320, JP: 340, "MX-AR": 140, "MX-NE": 165, "MX-SJ": 85, US: 240, BR: 110 };

/** 「MX-AR-rbbebtta」→ MX-AR；认不出 → "" */
export function accountSite(a: string): string {
  return [...SITE_ORDER].filter((s) => a.startsWith(`${s}-`) && a.length > s.length + 1).sort((x, y) => y.length - x.length)[0] ?? "";
}
/** 「TH-wtdsn8,VN-hanapham523」→ 两个账号 */
export const parseMixCell = (s: string) => [...new Set(s.split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean))];

/** [id, VID, 国家, 账号, 人员, 日期, 成片 VID, 登记人] */
export type Mix = [number, string, string, string, string | null, string | null, string | null, string];

export const shiftMonth = (m: number, n: number) => {
  const t = Math.floor(m / 100) * 12 + (m % 100) - 1 + n;
  return Math.floor(t / 12) * 100 + (t % 12) + 1;
};
