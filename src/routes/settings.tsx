import { createFileRoute } from "@tanstack/react-router";
import { AccountsTable } from "@/components/settings/AccountsTable";
import { StaffTable } from "@/components/settings/StaffTable";
import { AccountsManager } from "@/components/settings/AccountsManager";
import { ExchangeRateCard } from "@/components/settings/ExchangeRateCard";
import { useCurrentAccount } from "@/lib/account";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FeishuSheetConfigPanel } from "@/components/settings/FeishuSheetConfigPanel";
import { TtsShopsPanel } from "@/components/settings/TtsShopsPanel";
import { CronJobsPanel } from "@/components/settings/CronJobsPanel";
// 2026-12-01：原「数据查阅」页的两张飞书同步表预览移到这里（GMV Max 日报改为独立页）
import { SkuPreview, StaffVidPreview } from "@/routes/feishu-data";
import { PermissionMatrixPanel } from "@/components/settings/PermissionMatrixPanel";
import { ABOVE_MASK } from "@/components/Loading";

export const Route = createFileRoute("/settings")({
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
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-semibold tracking-tight">设置</h2>

      <Tabs defaultValue="auth" className="space-y-4">
        <TabsList className={ABOVE_MASK}>
          <TabsTrigger value="auth">授权</TabsTrigger>
          <TabsTrigger value="staff">人员表</TabsTrigger>
          {account?.isAdmin && <TabsTrigger value="accounts">账号管理</TabsTrigger>}
          {account?.isAdmin && <TabsTrigger value="roles">权限对照</TabsTrigger>}
          {account?.isAdmin && <TabsTrigger value="exchange-rates">汇率设置</TabsTrigger>}
          {account?.isAdmin && <TabsTrigger value="feishu-sheets">飞书表名称</TabsTrigger>}
          {account?.isAdmin && <TabsTrigger value="feishu-data">飞书数据</TabsTrigger>}
          {account?.isAdmin && <TabsTrigger value="tts-shops">TikTok Shop 授权</TabsTrigger>}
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
          <TabsContent value="roles">
            <PermissionMatrixPanel />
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
          <TabsContent value="feishu-data" className="space-y-4">
            <StaffVidPreview />
            <SkuPreview />
          </TabsContent>
        )}
        {account?.isAdmin && (
          <TabsContent value="tts-shops">
            <TtsShopsPanel />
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
