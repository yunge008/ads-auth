import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { AccountsTable } from "@/components/settings/AccountsTable";
import { StaffTable } from "@/components/settings/StaffTable";
import { AccountsManager } from "@/components/settings/AccountsManager";
import { ExchangeRateCard } from "@/components/settings/ExchangeRateCard";
import { useCurrentAccount } from "@/lib/account";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FeishuSheetConfigPanel } from "@/components/settings/FeishuSheetConfigPanel";
import { TtsShopsPanel } from "@/components/settings/TtsShopsPanel";
import { ShopeePanel } from "@/components/settings/ShopeePanel";
import { CronJobsPanel } from "@/components/settings/CronJobsPanel";
import { ABOVE_MASK } from "@/components/Loading";

// ?tab= 直达某个页签（授权回调用：BC → auth，TTS → tts-shops）；不带则打开第一个
const TAB_KEYS = ["staff", "accounts", "exchange-rates", "feishu-sheets", "auth", "tts-shops", "shopee", "cron"] as const;
type TabKey = (typeof TAB_KEYS)[number];
const asTab = (v: unknown) => TAB_KEYS.find((k) => k === v);

export const Route = createFileRoute("/settings")({
  validateSearch: (s: Record<string, unknown>): { tab?: TabKey } => ({ tab: asTab(s.tab) }),
  head: () => ({
    meta: [
      { title: "AR看板 - 设置" },
      { name: "description", content: "配置授权账户和人员表" },
    ],
  }),
  component: SettingsPage,
});

function SettingsPage() {
  const account = useCurrentAccount();
  // 页面保活渲染在路由匹配之外，不能用 Route.useSearch
  const [tab, setTab] = useState<string>(() => asTab(new URLSearchParams(window.location.search).get("tab")) ?? "staff");
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-semibold tracking-tight">设置</h2>

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList className={ABOVE_MASK}>
          <TabsTrigger value="staff">人员表</TabsTrigger>
          {account?.isAdmin && <TabsTrigger value="accounts">账号管理</TabsTrigger>}
          {account?.isAdmin && <TabsTrigger value="exchange-rates">汇率设置</TabsTrigger>}
          {account?.isAdmin && <TabsTrigger value="feishu-sheets">飞书表名称</TabsTrigger>}
          <TabsTrigger value="auth">BC授权</TabsTrigger>
          {account?.isAdmin && <TabsTrigger value="tts-shops">TTS授权</TabsTrigger>}
          {account?.isAdmin && <TabsTrigger value="shopee">Shopee授权</TabsTrigger>}
          {account?.isAdmin && <TabsTrigger value="cron">定时任务</TabsTrigger>}
        </TabsList>
        <TabsContent value="auth">
          <AccountsTable />
        </TabsContent>
        <TabsContent value="staff">
          <StaffTable />
        </TabsContent>
        {account?.isAdmin && (
          <TabsContent value="accounts">
            <AccountsManager />
          </TabsContent>
        )}
        {account?.isAdmin && (
          <TabsContent value="exchange-rates">
            <ExchangeRateCard />
          </TabsContent>
        )}
        {account?.isAdmin && (
          <TabsContent value="feishu-sheets">
            <FeishuSheetConfigPanel />
          </TabsContent>
        )}
        {account?.isAdmin && (
          <TabsContent value="tts-shops">
            <TtsShopsPanel />
          </TabsContent>
        )}
        {account?.isAdmin && (
          <TabsContent value="shopee">
            <ShopeePanel />
          </TabsContent>
        )}
        {account?.isAdmin && (
          <TabsContent value="cron">
            <CronJobsPanel />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
