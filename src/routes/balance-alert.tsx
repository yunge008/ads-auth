import { createFileRoute } from "@tanstack/react-router";
import { BalanceAlertPanel } from "@/components/settings/BalanceAlertPanel";

// 账户余额预警（2026-12-01 从「设置」移入 GMV Max 组）
export const Route = createFileRoute("/balance-alert")({
  head: () => ({ meta: [{ title: "AR看板 - 投放" }] }),
  component: () => <BalanceAlertPanel />,
});
