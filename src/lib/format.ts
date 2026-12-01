/** 全站数字格式（负责人 2026-12-01）：金额取整，|金额| < 1 且非 0 保留 2 位；订单取整；ROI 是比值保留 2 位。 */
export function fmtMoney(n: number | null | undefined, prefix = "$"): string {
  if (n == null || !isFinite(n)) return "—";
  const a = Math.abs(n);
  const body = a > 0 && a < 1 ? a.toFixed(2) : Math.round(a).toLocaleString("en-US");
  return `${n < 0 ? "-" : ""}${prefix}${body}`;
}
export function fmtInt(n: number | null | undefined): string {
  return n == null || !isFinite(n) ? "—" : Math.round(n).toLocaleString("en-US");
}
export function fmtRoi(gmv: number, cost: number): string {
  return cost > 0 ? (gmv / cost).toFixed(2) : "—";
}
