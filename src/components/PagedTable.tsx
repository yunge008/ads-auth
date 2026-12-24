import * as React from "react";
import { PageNav } from "@/components/PageNav";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { cn } from "@/lib/utils";

/**
 * 全站表格分页规范（负责人 2026-12-19 / 12-24）：
 * - 每页行数 = 整屏显示不用下滑（useFitPageSize）
 * - 翻页条固定在表格下方右侧，只有 1 页也显示（按钮禁用），位置不跳
 * - 本页不满一页时用空行占位（PadRows），表格高度不变，翻页条不会往上跑
 *
 * 用法：
 *   const pg = usePagedRows(rows, { fallbackRow: 37, reset: [filterA, filterB] });
 *   <div ref={pg.wrapRef}><table><tbody>
 *     {pg.rows.map((r) => <tr data-row …/>)}
 *     <PadRows n={pg.pad} cols={8} h={pg.rowHeight} />
 *   </tbody></table></div>
 *   <PagerBar {...pg.nav} info={`共 ${rows.length} 条`} />
 */
export function usePagedRows<T>(
  items: readonly T[],
  opts: { fallbackRow?: number; pager?: number; min?: number; max?: number; reset?: readonly unknown[]; size?: number; padSingle?: boolean } = {},
) {
  // size：固定每页行数（页面里的次要小表，下方还有别的内容）；padSingle=false：只有 1 页时不补空行
  const { reset = [], size, padSingle = true, ...fit } = opts;
  const measured = useFitPageSize(fit);
  const pageSize = size ?? measured.pageSize;
  const { wrapRef, rowHeight } = measured;
  const [page, setPage] = React.useState(0);
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  const cur = Math.min(page, pages - 1);
  // 筛选 / 排序变了回到第 1 页
  // eslint-disable-next-line react-hooks/exhaustive-deps
  React.useEffect(() => setPage(0), reset);
  const rows = items.slice(cur * pageSize, (cur + 1) * pageSize);
  return {
    wrapRef,
    pageSize,
    rowHeight,
    page: cur,
    pages,
    setPage,
    rows,
    offset: cur * pageSize,
    pad: !padSingle && pages <= 1 ? 0 : Math.max(0, pageSize - Math.max(rows.length, items.length ? 0 : 1)),
    nav: { page: cur, pages, onPage: setPage },
  };
}

/** 空行占位：n 行、每行高 h，跨 cols 列；屏幕阅读器忽略，不参与行高测量 */
export function PadRows({ n, cols, h, className }: { n: number; cols: number; h: number; className?: string }) {
  if (n <= 0) return null;
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <tr key={`pad${i}`} data-pad aria-hidden="true" className={cn("border-b last:border-0 hover:bg-transparent", className)}>
          <td colSpan={cols} style={{ height: h }} className="p-0" />
        </tr>
      ))}
    </>
  );
}

/** 表格下方翻页条：右侧 PageNav，左侧可放条数等信息；始终显示 */
export function PagerBar({
  page,
  pages,
  onPage,
  info,
  limit,
  disabled,
  compact,
  label,
  className,
}: {
  page: number;
  pages: number;
  onPage: (p: number) => void;
  info?: React.ReactNode;
  limit?: number;
  disabled?: boolean;
  compact?: boolean;
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center justify-end gap-3 pt-2 text-xs text-muted-foreground tabular-nums", className)}>
      {info != null && <span className="mr-auto">{info}</span>}
      <PageNav page={page} pages={Math.max(1, pages)} onPage={onPage} limit={limit} disabled={disabled} compact={compact} label={label} />
    </div>
  );
}
