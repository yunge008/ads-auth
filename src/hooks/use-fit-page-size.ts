import * as React from "react";

/**
 * 表格分页行数 = 一页刚好整屏显示、不用下滑（负责人 2026-12-19 规范，所有表格适用）。
 * - 可用高度 = 视口高 − 表格顶部到视口顶部的距离（页面滚到顶时）− 翻页条高度。
 * - 若可用高度不到视口的 1/2（表格上方内容太多），改按「下滑到表头贴视口顶」算：可用高度 = 视口高 − 翻页条。
 * - 行高取已渲染行的平均值，与上次结果各半平滑（防翻页时行数来回跳）；还没渲染行时用 fallbackRow。
 *   1222：原取历史最大值，一行特别高（多 SKU 备注）后整表只剩几行、下方大片空白（负责人 12-22）。
 * 用法：const { wrapRef, pageSize } = useFitPageSize(); <div ref={wrapRef}>（包住 table）…
 */
export function useFitPageSize(opts: { fallbackRow?: number; pager?: number; min?: number; max?: number } = {}) {
  const { fallbackRow = 56, pager = 48, min = 5, max = 200 } = opts;
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  const rowH = React.useRef(0);
  const [pageSize, setPageSize] = React.useState(20);

  const measure = React.useCallback(() => {
    const el = wrapRef.current;
    if (!el || typeof window === "undefined") return;
    const vh = window.innerHeight;
    // 距页面顶部的偏移：rect.top + 所有滚动祖先已滚的距离
    let scrolled = window.scrollY;
    for (let p = el.parentElement; p; p = p.parentElement) scrolled += p.scrollTop;
    const top = el.getBoundingClientRect().top + scrolled;
    let avail = vh - top - pager;
    if (avail < vh / 2) avail = vh - pager;
    const head = el.querySelector("thead")?.getBoundingClientRect().height ?? 40;
    const hs = [...el.querySelectorAll<HTMLTableRowElement>("tbody tr[data-row]")].map((tr) => tr.getBoundingClientRect().height);
    if (hs.length) {
      const avg = hs.reduce((a, b) => a + b, 0) / hs.length;
      rowH.current = rowH.current ? (rowH.current + avg) / 2 : avg;
    }
    const h = rowH.current || fallbackRow;
    const n = Math.max(min, Math.min(max, Math.floor((avail - head - 4) / h)));
    setPageSize((prev) => (prev === n ? prev : n));
  }, [fallbackRow, pager, min, max]);

  React.useLayoutEffect(() => {
    measure();
    const el = wrapRef.current;
    window.addEventListener("resize", measure);
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(() => measure()) : null;
    if (ro && el) ro.observe(el);
    return () => { window.removeEventListener("resize", measure); ro?.disconnect(); };
  }, [measure]);

  return { wrapRef, pageSize };
}
