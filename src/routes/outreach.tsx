import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ttsApi, type TtsShop } from "@/lib/ttsApi";
import { SampleAdvicePanel } from "@/components/outreach/SampleAdvicePanel";
import { CreatorTagsPanel } from "@/components/outreach/CreatorTagsPanel";
import { TouchesPanel } from "@/components/outreach/TouchesPanel";
import { SampleTrackPanel } from "@/components/outreach/SampleTrackPanel";
import { useCurrentAccount } from "@/lib/account";

export const Route = createFileRoute("/outreach")({
  head: () => ({ meta: [{ title: "达人建联 - TikTok授权工具" }] }),
  component: OutreachPage,
});

// 达人建联（规则 docs/CREATOR_OWNERSHIP_RULES.md）：申样审核为第一个功能，后续群发/定向、收件箱、达人总表都放这里
function OutreachPage() {
  const [shops, setShops] = React.useState<TtsShop[]>([]);
  const account = useCurrentAccount();
  // 访问过的 TAB 保持挂载、只隐藏：切走再回来读取不中断、筛选与批样状态不丢（负责人 12-16）
  const [tab, setTab] = React.useState("samples");
  const [seen, setSeen] = React.useState<Set<string>>(() => new Set(["samples"]));
  React.useEffect(() => {
    ttsApi.shops().then((r) => setShops(r.shops)).catch((e) => toast.error(`读取店铺失败：${(e as Error).message}`));
  }, []);
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">达人建联</h2>
        <p className="text-sm text-muted-foreground mt-1">申样审核、达人外联与归属管理。规则见「达人归属与外联保护规则」。</p>
      </div>
      <Tabs value={tab} onValueChange={(v) => { setTab(v); setSeen((x) => new Set(x).add(v)); }}>
        <TabsList>
          <TabsTrigger value="samples">申样审核</TabsTrigger>
          <TabsTrigger value="track">寄样跟踪</TabsTrigger>
          <TabsTrigger value="touches">群发记录</TabsTrigger>
          {account?.isAdmin && <TabsTrigger value="tags">达人标签</TabsTrigger>}
        </TabsList>
        {seen.has("samples") && <TabsContent value="samples" forceMount className="data-[state=inactive]:hidden"><SampleAdvicePanel shops={shops} /></TabsContent>}
        {seen.has("track") && <TabsContent value="track" forceMount className="data-[state=inactive]:hidden"><SampleTrackPanel /></TabsContent>}
        {seen.has("touches") && <TabsContent value="touches" forceMount className="data-[state=inactive]:hidden"><TouchesPanel /></TabsContent>}
        {account?.isAdmin && seen.has("tags") && <TabsContent value="tags" forceMount className="data-[state=inactive]:hidden"><CreatorTagsPanel /></TabsContent>}
      </Tabs>
    </div>
  );
}
