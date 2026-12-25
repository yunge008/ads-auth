import { ChevronRight } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { PERMISSION_MATRIX, type Cell } from "@/lib/permissionMatrix";

const tone: Record<Cell, string> = {
  "✓": "text-emerald-700",
  全部: "text-emerald-700",
  自己: "text-amber-700",
  灰: "text-muted-foreground",
  "—": "text-muted-foreground",
};

/** 设置 → 账号管理 顶部，默认折叠：一般用户 / 站长 / 管理员 × 页面功能（1221.713；1225.797 由独立 TAB 移入）。说明表不分页，表内滚动 */
export function PermissionMatrixPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="rounded-xl border bg-card shadow">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-xl px-6 py-3 text-left text-sm font-medium hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
        <ChevronRight aria-hidden="true" className="h-4 w-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
        权限对照
      </CollapsibleTrigger>
      <CollapsibleContent>
      <div tabIndex={0} role="region" aria-label="权限对照表" className="max-h-[60vh] overflow-auto rounded-b-xl border-t">
        <table className="w-full text-sm">
          <caption className="sr-only">三级权限对照：一般用户、站长、管理员</caption>
          <thead className="sticky top-0 z-10 bg-muted text-left">
            <tr className="[&>th]:px-3 [&>th]:py-2">
              <th scope="col">页面</th>
              <th scope="col">功能</th>
              <th scope="col" className="whitespace-nowrap text-center">一般用户</th>
              <th scope="col" className="whitespace-nowrap text-center">站长</th>
              <th scope="col" className="whitespace-nowrap text-center">管理员</th>
              <th scope="col">口径</th>
            </tr>
          </thead>
          <tbody>
            {PERMISSION_MATRIX.map((r) => (
              <tr key={`${r.page}|${r.feature}`} className="border-t [&>td]:px-3 [&>td]:py-2">
                <td className="whitespace-nowrap">{r.page}</td>
                <td>{r.feature}</td>
                {([r.user, r.lead, r.admin] as Cell[]).map((c, i) => (
                  <td key={i} className={`whitespace-nowrap text-center font-medium ${tone[c]}`}>{c}</td>
                ))}
                <td className="text-xs text-muted-foreground">{r.note ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
