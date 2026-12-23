import { Help } from "@/components/reviews/shared";
import { SETTLED_ENOUGH, settleRate, settleText } from "@/lib/fin-panel/settle";
import type { Row } from "@/lib/fin-panel/types";
import { cn } from "@/lib/utils";

export function SettleHead() {
  return <>结算率 <Help label="结算率说明" text={["已结算订单 ÷（订单 − 发货前取消）", "≥ 99% 标绿 = 基本结算完，可以回写", "实测：月底后 10 天约 99%，15 天 99.9%", "只在网页显示，不导出、不写飞书"]} /></>;
}
export function SettleRate({ rows }: { rows: Row[] }) {
  const v = settleRate(rows);
  return <span className={cn("tabular-nums", v != null && v >= SETTLED_ENOUGH && "text-emerald-600 dark:text-emerald-400")}>{settleText(v)}</span>;
}
