import * as React from "react";
import { PageNav } from "@/components/PageNav";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { PERMISSION_MATRIX, type Cell } from "@/lib/permissionMatrix";

const tone: Record<Cell, string> = {
  "✓": "text-emerald-700",
  全部: "text-emerald-700",
  自己: "text-amber-700",
  灰: "text-muted-foreground",
  "—": "text-muted-foreground",
};

/** 设置 → 权限对照：一般用户 / 站长 / 管理员 × 页面功能（1221.713） */
export function PermissionMatrixPanel() {
  const { wrapRef, pageSize } = useFitPageSize({ fallbackRow: 37 });
  const [page, setPage] = React.useState(1);
  const pages = Math.max(1, Math.ceil(PERMISSION_MATRIX.length / pageSize));
  React.useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);
  const rows = PERMISSION_MATRIX.slice((page - 1) * pageSize, page * pageSize);
  return (
    <div className="space-y-2">
      <div ref={wrapRef} className="overflow-auto rounded-md border">
        <table className="w-full text-sm">
          <caption className="sr-only">三级权限对照：一般用户、站长、管理员</caption>
          <thead className="bg-muted/50 text-left">
            <tr className="[&>th]:px-3 [&>th]:py-2">
              <th scope="col">页面</th>
              <th scope="col">功能</th>
              <th scope="col" className="text-center">一般用户</th>
              <th scope="col" className="text-center">站长</th>
              <th scope="col" className="text-center">管理员</th>
              <th scope="col">口径</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.page}|${r.feature}`} data-row className="border-t [&>td]:px-3 [&>td]:py-2">
                <td className="whitespace-nowrap">{r.page}</td>
                <td>{r.feature}</td>
                {([r.user, r.lead, r.admin] as Cell[]).map((c, i) => (
                  <td key={i} className={`text-center font-medium ${tone[c]}`}>{c}</td>
                ))}
                <td className="text-xs text-muted-foreground">{r.note ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && <PageNav page={page} pages={pages} onPage={setPage} />}
    </div>
  );
}
