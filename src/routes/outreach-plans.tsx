import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TouchesPanel } from "@/components/outreach/TouchesPanel";
import { PickPanel } from "@/components/outreach/PickPanel";
import { PackagesPanel } from "@/components/outreach/PackagesPanel";
import { PlansPanel } from "@/components/outreach/PlansPanel";
import { ChatPanel } from "@/components/outreach/ChatPanel";
import { KeyCreatorsPanel } from "@/components/outreach/KeyCreatorsPanel";
import { ABOVE_MASK } from "@/components/Loading";

export const Route = createFileRoute("/outreach-plans")({
  head: () => ({ meta: [{ title: "AR看板 - 达人" }] }),
  component: OutreachPlansPage,
});

// 群发及定向（负责人 12-23 从达人建联拆出）：权限沿用 outreach，口径见 docs/OUTREACH_HUB.md
function OutreachPlansPage() {
  // 访问过的 TAB 保持挂载、只隐藏，切回不重读
  const [tab, setTab] = React.useState("plans");
  const [seen, setSeen] = React.useState<Set<string>>(() => new Set(["plans"]));
  const [find, setFind] = React.useState<{ handle: string; at: number } | null>(null); // 重点达人 → 看聊天
  const [pkgAt, setPkgAt] = React.useState(0); // 新建任务包后列表重读
  const go = (v: string) => { setTab(v); setSeen((x) => new Set(x).add(v)); };
  return (
    <div className="space-y-4">
      <h2 className="sr-only">群发及定向</h2>
      <Tabs value={tab} onValueChange={go}>
        <TabsList className={ABOVE_MASK}>
          <TabsTrigger value="plans">定向计划</TabsTrigger>
          <TabsTrigger value="pick">达人筛选</TabsTrigger>
          <TabsTrigger value="pkgs">任务包</TabsTrigger>
          <TabsTrigger value="touches">群发记录</TabsTrigger>
          <TabsTrigger value="key">重点达人</TabsTrigger>
          <TabsTrigger value="chat">对话分析</TabsTrigger>
        </TabsList>
        {seen.has("plans") && <TabsContent value="plans" forceMount className="data-[state=inactive]:hidden"><PlansPanel /></TabsContent>}
        {seen.has("pick") && <TabsContent value="pick" forceMount className="data-[state=inactive]:hidden"><PickPanel onCreated={() => { setPkgAt(Date.now()); go("pkgs"); }} /></TabsContent>}
        {seen.has("pkgs") && <TabsContent value="pkgs" forceMount className="data-[state=inactive]:hidden"><PackagesPanel at={pkgAt} /></TabsContent>}
        {seen.has("touches") && <TabsContent value="touches" forceMount className="data-[state=inactive]:hidden"><TouchesPanel /></TabsContent>}
        {seen.has("key") && <TabsContent value="key" forceMount className="data-[state=inactive]:hidden"><KeyCreatorsPanel onChat={(handle) => { setFind({ handle, at: Date.now() }); go("chat"); }} /></TabsContent>}
        {seen.has("chat") && <TabsContent value="chat" forceMount className="data-[state=inactive]:hidden"><ChatPanel find={find} /></TabsContent>}
      </Tabs>
    </div>
  );
}
