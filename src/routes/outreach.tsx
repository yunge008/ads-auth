import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ttsApi, type TtsShop } from "@/lib/ttsApi";
import { SampleAdvicePanel } from "@/components/outreach/SampleAdvicePanel";
import { TouchesPanel } from "@/components/outreach/TouchesPanel";
import { SampleTrackPanel } from "@/components/outreach/SampleTrackPanel";
import { PlansPanel } from "@/components/outreach/PlansPanel";
import { ChatPanel } from "@/components/outreach/ChatPanel";
import { KeyCreatorsPanel } from "@/components/outreach/KeyCreatorsPanel";
import { ABOVE_MASK, PageLoading } from "@/components/Loading";

export const Route = createFileRoute("/outreach")({
  head: () => ({ meta: [{ title: "AR看板 - 达人" }] }),
  component: OutreachPage,
});

// 达人建联（规则 docs/CREATOR_OWNERSHIP_RULES.md）：申样审核为第一个功能，后续群发/定向、收件箱、达人总表都放这里
function OutreachPage() {
  const [shops, setShops] = React.useState<TtsShop[] | null>(null);
  const [shopsErr, setShopsErr] = React.useState("");
  // 访问过的 TAB 保持挂载、只隐藏：切走再回来读取不中断、筛选与批样状态不丢（负责人 12-16）
  const [tab, setTab] = React.useState("samples");
  const [seen, setSeen] = React.useState<Set<string>>(() => new Set(["samples"]));
  const [find, setFind] = React.useState<{ handle: string; at: number } | null>(null); // 重点达人 → 看聊天
  const go = (v: string) => { setTab(v); setSeen((x) => new Set(x).add(v)); };
  const loadShops = React.useCallback(() => {
    setShopsErr("");
    ttsApi.shops().then((r) => setShops(r.shops)).catch((e) => setShopsErr(`店铺列表 · ${(e as Error).message}`));
  }, []);
  React.useEffect(loadShops, [loadShops]);
  return (
    <div className="space-y-4">
      <h2 className="sr-only">达人建联</h2>
      <Tabs value={tab} onValueChange={go}>
        <TabsList className={ABOVE_MASK}>
          <TabsTrigger value="samples">申样审核</TabsTrigger>
          <TabsTrigger value="track">寄样跟踪</TabsTrigger>
          <TabsTrigger value="plans">定向计划</TabsTrigger>
          <TabsTrigger value="key">重点达人</TabsTrigger>
          <TabsTrigger value="chat">对话分析</TabsTrigger>
          <TabsTrigger value="touches">群发记录</TabsTrigger>
        </TabsList>
        {seen.has("samples") && <TabsContent value="samples" forceMount className="data-[state=inactive]:hidden"><PageLoading show={!shops && !shopsErr} error={shopsErr} onRetry={loadShops} />{shops && <SampleAdvicePanel shops={shops} />}</TabsContent>}
        {seen.has("track") && <TabsContent value="track" forceMount className="data-[state=inactive]:hidden"><SampleTrackPanel /></TabsContent>}
        {seen.has("plans") && <TabsContent value="plans" forceMount className="data-[state=inactive]:hidden"><PlansPanel /></TabsContent>}
        {seen.has("key") && <TabsContent value="key" forceMount className="data-[state=inactive]:hidden"><KeyCreatorsPanel onChat={(handle) => { setFind({ handle, at: Date.now() }); go("chat"); }} /></TabsContent>}
        {seen.has("chat") && <TabsContent value="chat" forceMount className="data-[state=inactive]:hidden"><ChatPanel find={find} /></TabsContent>}
        {seen.has("touches") && <TabsContent value="touches" forceMount className="data-[state=inactive]:hidden"><TouchesPanel /></TabsContent>}
      </Tabs>
    </div>
  );
}
