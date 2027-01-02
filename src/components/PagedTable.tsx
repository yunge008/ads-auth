import * as React from "react";
import { PageNav } from "@/components/PageNav";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { cn } from "@/lib/utils";

/**
 * 全站表格分页规范（负责人 2026-12-19 / 12-24）：
 * - 每页行数 = 整屏显示不用下滑（useFitPageSize）
 * - 翻页条固定在表格下方右侧，只有 1 页也显示（按钮禁用），位置不跳
 * - 行高不一时每页行数会随内容变：下一页从本页最后一行之后接着排，不按「页码 × 行数」算（否则行数变多时会漏掉几行）
 * - 本页不满一页时用空行占位（PadRows），表格高度不变，翻页条不会往上跑
 *
 * 用法：
 *   const pg = usePagedRows(rows, { fallbackRow: 37, reset: [filterA, filterB] });
 *   <div ref={pg.wrapRef}><table><tbody>
 *     {pg.rows.map((r) => <tr data-row …/>)}
 *     <PadRows n={pg.pad} cols={8} h={pg.padH} />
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
  // 第 0…当前页各自的起始行；后面的页按当前行数推算
  const [saved, setStarts] = React.useState<number[]>([0]);
  const starts = saved.filter((s, i) => i === 0 || s < items.length);
  const cur = starts.length - 1;
  const start = starts[cur];
  const pages = cur + Math.max(1, Math.ceil((items.length - start) / pageSize));
  const setPage = (p: number) =>
    setStarts(Array.from({ length: Math.max(0, p) + 1 }, (_, i) => (i <= cur ? starts[i] : start + (i - cur) * pageSize)));
  // 筛选 / 排序变了回到第 1 页
  // eslint-disable-next-line react-hooks/exhaustive-deps
  React.useEffect(() => setStarts((p) => (p.length > 1 ? [0] : p)), reset);
  const rows = items.slice(start, start + pageSize);
  const padN = !padSingle && pages <= 1 ? 0 : Math.max(0, pageSize - Math.max(1, rows.length));
  const padH = rowHeight;
  return {
    wrapRef,
    pageSize,
    rowHeight,
    /** 空行高度（= 行高）；无数据那一行比数据行高的部分由 PadRows 自己扣 */
    padH,
    page: cur,
    pages,
    setPage,
    rows,
    offset: start,
    pad: padN,
    nav: { page: cur, pages, onPage: setPage },
  };
}

/**
 * 空行占位：n 行、每行高 h，跨 cols 列；屏幕阅读器忽略，不参与行高测量。
 * 无数据时（tbody 里只有一行「暂无数据」/ 读取中）那一行通常比数据行高，多出的高度从空行里扣掉，翻页条位置不变
 */
export function PadRows({ n, cols, h, className }: { n: number; cols: number; h: number; className?: string }) {
  const ref = React.useRef<HTMLTableRowElement>(null);
  const [extra, setExtra] = React.useState(0);
  React.useLayoutEffect(() => {
    const tb = ref.current?.parentElement;
    if (!tb) return;
    const real = [...tb.children].filter((el) => el.tagName === "TR" && !el.hasAttribute("data-pad"));
    const v = real.length === 1 && real[0].querySelector("td[colspan]") ? Math.max(0, Math.round(real[0].getBoundingClientRect().height - h)) : 0;
    setExtra((p) => (Math.abs(p - v) < 1 ? p : v));
  });
  if (n <= 0) return null;
  const each = Math.max(1, h - extra / n);
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <tr key={`pad${i}`} ref={i === 0 ? ref : undefined} data-pad aria-hidden="true" className={cn("border-b last:border-0 hover:bg-transparent", className)}>
          <td colSpan={cols} style={{ height: each }} className="p-0" />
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
