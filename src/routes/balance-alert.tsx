import { createFileRoute } from "@tanstack/react-router";
import { BalanceAlertPanel } from "@/components/settings/BalanceAlertPanel";

// 账户余额预警（2026-12-01 从「设置」移入 GMV Max 组）
export const Route = createFileRoute("/balance-alert")({
  head: () => ({ meta: [{ title: "账户余额预警 - TikTok授权工具" }] }),
  component: () => <BalanceAlertPanel />,
});
