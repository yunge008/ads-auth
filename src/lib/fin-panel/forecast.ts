// 未结算完的月份：按「最近一个结算完的月份」的取消 / 退款 / 费率 + 本月实际商品成本，推算全部结算后的 GMV 与毛利。只在主汇总显示，不写飞书。
import { feeTotal } from "./compute";
import type { Row } from "./types";

/** 自然月结束满 15 天算结算完（实测 90% 订单在下单后 14 天内结算） */
const SETTLE_DAYS = 15;
/** 参照月已结算订单少于这个数（SG、US）比率不稳，不推算 */
const MIN_REF_ORDERS = 100;

const nextMonth = (ym: string) => { const [y, m] = ym.split("-").map(Number); return Date.UTC(y, m, 1); };
export const isSettled = (ym: string, now: number) => now + 8 * 3600_000 >= nextMonth(ym) + SETTLE_DAYS * 86400_000;

/** months 里有没结算完的 → 需要的参照月（库里最近一个结算完的月份）；都结算完 → undefined */
export function refMonth(months: string[], all: string[], now: number): string | undefined {
  if (months.every((m) => isSettled(m, now))) return undefined;
  return all.filter((m) => isSettled(m, now)).sort().pop();
}

/** 参照月比率，都按金额算 */
export type Forecast = {
  ref: string;
  /** 会进结算的 GMV ÷ 销售GMV（其余为发货前取消） */
  keep: number;
  /** 退款 ÷ 财务GMV（含发货后取消、退货） */
  refund: number;
  /** 平台各项费用 ÷ 财务GMV */
  fee: number;
  /** 财务侧成本 ÷ 全部下单商品成本 */
  cost: number;
  /** USD */
  gmv: number; profit: number;
};

const finCost = (r: Row) => r.f_total + r.s_head + r.s_overs;

/** extra：仓储费、税筹、广告费（USD，已带符号），与财务毛利同一个数 */
export function forecastOf(r: Row, ref: Row | undefined, extra: number): Forecast | undefined {
  if (!ref || ref.f_orders < MIN_REF_ORDERS || !(r.rate > 0) || !(r.cnRate > 0) || !(r.o_gmv > 0)) return undefined;
  const g = ref.fees.gmv ?? 0;
  if (!(g > 0) || !(ref.o_gmv > 0) || !(ref.o_costAll > 0)) return undefined;
  const keep = g / ref.o_gmv, refund = -(ref.fees.refund ?? 0) / g, fee = -feeTotal(ref.fees, ref.country) / g, cost = finCost(ref) / ref.o_costAll;
  const gmv = (r.o_gmv * keep) / r.rate;
  return { ref: ref.ym, keep, refund, fee, cost, gmv, profit: gmv * (1 - refund - fee) - (r.o_costAll * cost) / r.cnRate + extra };
}
