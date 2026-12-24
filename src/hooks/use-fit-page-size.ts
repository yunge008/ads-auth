import * as React from "react";

/**
 * 表格分页行数 = 一页刚好整屏显示、不用下滑（负责人 2026-12-19 规范，所有表格适用）。
 * - 可用高度 = 视口高 − 表格顶部到视口顶部的距离（页面滚到顶时）− 翻页条高度。
 * - 若可用高度不到视口的 1/2（表格上方内容太多），改按「下滑到表头贴视口顶」算：可用高度 = 视口高 − 翻页条。
 * - 行高取已渲染行的平均值，与上次结果各半平滑（防翻页时行数来回跳）；还没渲染行时用 fallbackRow。
 *   1222：原取历史最大值，一行特别高（多 SKU 备注）后整表只剩几行、下方大片空白（负责人 12-22）。
 * 用法：const { wrapRef, pageSize } = useFitPageSize(); <div ref={wrapRef}>（包住 table）…
 * rowHeight = 当前行高，给 PadRows 补空行用（不足一页时用空行占位，翻页条位置不变，负责人 2026-12-24）。
 * 一般直接用 usePagedRows（分页 + 补空行一起给）。
 */
export function useFitPageSize(opts: { fallbackRow?: number; pager?: number; min?: number; max?: number } = {}) {
  const { fallbackRow = 56, pager = 48, min = 5, max = 200 } = opts;
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  const rowH = React.useRef(0);
  const [pageSize, setPageSize] = React.useState(20);
  const [rowHeight, setRowHeight] = React.useState(fallbackRow);

  const measure = React.useCallback(() => {
    const el = wrapRef.current;
    if (!el || typeof window === "undefined") return;
    if (!el.offsetParent && getComputedStyle(el).position !== "fixed") return; // 隐藏中的 TAB 不算，显示后 ResizeObserver 再量
    const vh = window.innerHeight;
    // 距页面顶部的偏移：rect.top + 所有滚动祖先已滚的距离
    let scrolled = window.scrollY;
    for (let p = el.parentElement; p; p = p.parentElement) scrolled += p.scrollTop;
    const top = el.getBoundingClientRect().top + scrolled;
    let avail = vh - top - pager;
    if (avail < vh / 2) avail = vh - pager;
    const head = el.querySelector("thead")?.getBoundingClientRect().height ?? 40;
    // 量真实数据行：优先 tr[data-row]（排除展开子行）；表格没标 data-row 时量 tbody 直属行，占位行 data-pad 一律不量
    let trs = [...el.querySelectorAll<HTMLTableRowElement>("tbody tr[data-row]")];
    if (!trs.length) trs = [...el.querySelectorAll<HTMLTableRowElement>("tbody > tr:not([data-pad])")].filter((tr) => !tr.querySelector("td[colspan]"));
    const hs = trs.map((tr) => tr.getBoundingClientRect().height);
    if (hs.length) {
      const avg = hs.reduce((a, b) => a + b, 0) / hs.length;
      rowH.current = rowH.current ? (rowH.current + avg) / 2 : avg;
    }
    const h = rowH.current || fallbackRow;
    setRowHeight((prev) => (Math.abs(prev - h) < 0.5 ? prev : h));
    // 横向滚动条（宽表 overflow-x-auto）占的高度也要扣掉
    const cs = getComputedStyle(el);
    const sb = Math.max(0, el.offsetHeight - el.clientHeight - parseFloat(cs.borderTopWidth || "0") - parseFloat(cs.borderBottomWidth || "0"));
    const n = Math.max(min, Math.min(max, Math.floor((avail - head - 4 - sb) / h)));
    setPageSize((prev) => (prev === n ? prev : n));
    // 表格区固定占满可用高度：行高取整剩下的零头、「暂无数据」行比数据行高等差异都不再让翻页条上下跳（负责人 2026-12-24）
    if (n > min || avail - head - 4 - sb >= n * h) {
      const want = `${Math.floor(avail)}px`;
      if (el.style.minHeight !== want) el.style.minHeight = want;
    }
  }, [fallbackRow, pager, min, max]);

  // 每次渲染后再量一次：表格上方的提示 / 进度条出现或消失时表格整体上下移，自身尺寸不变，ResizeObserver 不会触发
  React.useLayoutEffect(() => { measure(); });
  React.useLayoutEffect(() => {
    measure();
    const el = wrapRef.current;
    window.addEventListener("resize", measure);
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(() => measure()) : null;
    if (ro && el) ro.observe(el);
    return () => { window.removeEventListener("resize", measure); ro?.disconnect(); };
  }, [measure]);

  return { wrapRef, pageSize, rowHeight };
}
