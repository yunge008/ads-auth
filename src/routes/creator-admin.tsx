import { createFileRoute } from "@tanstack/react-router";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CreatorTagsPanel } from "@/components/outreach/CreatorTagsPanel";
import { ABOVE_MASK } from "@/components/Loading";

export const Route = createFileRoute("/creator-admin")({
  head: () => ({ meta: [{ title: "AR看板 - 达人" }] }),
  component: CreatorAdminPage,
});

// 达人管理（1221.713，负责人 12-21）：达人侧只给管理员的维护操作，后续同类设置都放这里
function CreatorAdminPage() {
  return (
    <div className="space-y-4">
      <h2 className="sr-only">达人管理</h2>
      <Tabs defaultValue="tags">
        <TabsList className={ABOVE_MASK}>
          <TabsTrigger value="tags">达人标签</TabsTrigger>
        </TabsList>
        <TabsContent value="tags"><CreatorTagsPanel /></TabsContent>
      </Tabs>
    </div>
  );
}
