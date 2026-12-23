// 结算率：只在网页显示，不导出、不写飞书
import type { Row } from "./types";

/** 到这个比例视为基本结算完，可以回写（2026-09～11 实测：月底后 10 天 99.1%～99.4%，15 天 99.9%） */
export const SETTLED_ENOUGH = 0.99;

/** 已结算订单 ÷ 会进结算的订单（订单 − 发货前取消） */
export function settleRate(rows: Row[]): number | undefined {
  const base = rows.reduce((a, r) => a + r.o_settleBase, 0);
  return base > 0 ? rows.reduce((a, r) => a + r.f_orders, 0) / base : undefined;
}
/** 向下取到 0.01%，避免 98.996% 显示成 99.00% 却没标绿 */
export const settleText = (v: number | undefined) => (v == null ? "-" : `${(Math.floor(v * 10000 + 1e-9) / 100).toFixed(2)}%`);
