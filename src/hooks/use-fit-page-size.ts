import * as React from "react";

/**
 * 表格分页行数 = 一页刚好整屏显示、不用下滑（负责人 2026-12-19 规范，所有表格适用）。
 * - 可用高度 = 视口高 − 表格顶部到视口顶部的距离（页面滚到顶时）− 翻页条高度。
 * - 若可用高度不到视口的 1/2（表格上方内容太多），改按「下滑到表头贴视口顶」算：可用高度 = 视口高 − 翻页条。
 * - 行高取本页已渲染行的平均值；还没渲染行时用 fallbackRow。
 *   1222：原取历史最大值，一行特别高（多 SKU 备注）后整表只剩几行、下方大片空白（负责人 12-22）。
 * - 行高不一时一定停得下来（0102.866）：行数变 → 显示的行变 → 平均行高又变，原来会 10 行 ↔ 12 行无限切换，React 报 #185 整页出错。
 *   现在同一轮里可以先加行，一旦放不下减了行就不再加；定下后，可用高度和各行高度都没变就不再重算。
 * 用法：const { wrapRef, pageSize } = useFitPageSize(); <div ref={wrapRef}>（包住 table）…
 * rowHeight = 当前行高，给 PadRows 补空行用（不足一页时用空行占位，翻页条位置不变，负责人 2026-12-24）。
 * 一般直接用 usePagedRows（分页 + 补空行一起给）。
 */
/**
 * el 下方到滚动区底部之间的内容高度：沿祖先逐层，把排在 el（或其祖先）下面的兄弟元素、外边距、父元素下内边距 / 边框加起来。
 * 只按内容算，不看父元素被撑开的空白，所以和 el 自身高度无关（不会越量越小）。
 */
export function spaceBelow(el: HTMLElement): number {
  let below = 0;
  let node: HTMLElement = el;
  for (let p = el.parentElement; p; node = p, p = p.parentElement) {
    const nb = node.getBoundingClientRect().bottom + parseFloat(getComputedStyle(node).marginBottom || "0");
    let last = nb;
    for (let s = node.nextElementSibling as HTMLElement | null; s; s = s.nextElementSibling as HTMLElement | null) {
      const cs = getComputedStyle(s);
      if (cs.display === "none" || cs.position === "absolute" || cs.position === "fixed") continue;
      const r = s.getBoundingClientRect();
      if (cs.position === "sticky" && r.height) { // 贴底的翻页条会被浏览器往上挪，按它在文档里的原位置算
        last += (parseFloat(getComputedStyle(p).rowGap) || 0) + r.height;
        continue;
      }
      if (r.height === 0 || r.top < node.getBoundingClientRect().bottom - 1) continue; // 并排的兄弟不算
      last = Math.max(last, r.bottom + parseFloat(cs.marginBottom || "0"));
    }
    const pcs = getComputedStyle(p);
    below += last - node.getBoundingClientRect().bottom + parseFloat(pcs.paddingBottom || "0") + parseFloat(pcs.borderBottomWidth || "0");
    // 到页面滚动区（主区）为止；横向滚动的表格外框也会算成 overflow-y:auto，按高度排除
    if (p === document.body || (/(auto|scroll)/.test(pcs.overflowY) && p.clientHeight >= window.innerHeight * 0.6)) break;
  }
  return Math.max(0, Math.ceil(below));
}

/** 距页面顶部的偏移：rect.top + 所有滚动祖先已滚的距离 */
export function pageTop(el: HTMLElement): number {
  let scrolled = window.scrollY;
  for (let p = el.parentElement; p; p = p.parentElement) scrolled += p.scrollTop;
  return el.getBoundingClientRect().top + scrolled;
}

export function useFitPageSize(opts: { fallbackRow?: number; pager?: number; min?: number; max?: number } = {}) {
  const { fallbackRow = 56, pager = 48, min = 5, max = 200 } = opts;
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  const rowH = React.useRef(0);
  const [pageSize, setPageSize] = React.useState(20);
  // size = 当前行数；shrunk / steps = 本轮是否减过行、调了几次；settled = 定下时的尺寸指纹
  const fit = React.useRef({ size: 20, shrunk: false, steps: 0, settled: "" });
  // 后台分页的表：行数变 → 重新请求 → 换了一批行，跨轮也会循环；同样的尺寸 10 秒内第 3 次要加行就不加
  const grown = React.useRef<{ key: string; at: number }[]>([]);
  const [rowHeight, setRowHeight] = React.useState(fallbackRow);

  const measure = React.useCallback(() => {
    const el = wrapRef.current;
    if (!el || typeof window === "undefined") return;
    if (!el.offsetParent && getComputedStyle(el).position !== "fixed") return; // 隐藏中的 TAB 不算，显示后 ResizeObserver 再量
    const vh = window.innerHeight;
    const top = pageTop(el);
    // 表格下方还有多少内容：翻页条、提示框、卡片内边距、页面底边距……都要留出来，整页才不用下滑（负责人 2026-12-27）
    const reserve = Math.max(pager, spaceBelow(el));
    let avail = vh - top - reserve;
    if (avail < vh / 2) avail = vh - reserve; // 表格太靠下：允许整页下滑到表头贴顶，表头贴顶时下方内容仍在一屏内
    const head = el.querySelector("thead")?.getBoundingClientRect().height ?? 40;
    // 量真实数据行：优先 tr[data-row]（排除展开子行）；表格没标 data-row 时量 tbody 直属行，占位行 data-pad 一律不量
    let trs = [...el.querySelectorAll<HTMLTableRowElement>("tbody tr[data-row]")];
    if (!trs.length) trs = [...el.querySelectorAll<HTMLTableRowElement>("tbody > tr:not([data-pad])")].filter((tr) => !tr.querySelector("td[colspan]"));
    // 只看前 size 行：后台分页的表减行后、新一页返回前，还挂着原来的多几行
    const hs = trs.slice(0, fit.current.size).map((tr) => tr.getBoundingClientRect().height);
    if (hs.length) rowH.current = hs.reduce((a, b) => a + b, 0) / hs.length;
    const h = rowH.current || fallbackRow;
    setRowHeight((prev) => (Math.abs(prev - h) < 0.5 ? prev : h));
    // 横向滚动条（宽表 overflow-x-auto）占的高度也要扣掉
    const cs = getComputedStyle(el);
    const sb = Math.max(0, el.offsetHeight - el.clientHeight - parseFloat(cs.borderTopWidth || "0") - parseFloat(cs.borderBottomWidth || "0"));
    const room = avail - head - 4 - sb;
    const st = fit.current;
    const key = [room, ...hs].map(Math.round).join();
    let n = st.size;
    if (key !== st.settled) {
      n = Math.max(min, Math.min(max, Math.floor(room / h)));
      if (n < st.size && hs.length >= st.size) { // 满页放不下：按实际行高逐行累加，留下放得下的行，不按平均值多减
        let k = 0;
        for (let sum = 0; k < st.size - 1 && (sum += hs[k]) <= room; k++);
        n = Math.max(min, k);
      }
      if (n > st.size) {
        const now = Date.now();
        grown.current = grown.current.filter((g) => now - g.at < 10_000);
        if (st.shrunk || grown.current.filter((g) => g.key === key).length >= 2) n = st.size;
        else grown.current.push({ key, at: now });
      }
      if (st.steps >= 20) n = st.size;
      if (n === st.size) Object.assign(st, { shrunk: false, steps: 0, settled: key });
      else {
        Object.assign(st, { shrunk: st.shrunk || n < st.size, steps: st.steps + 1, size: n });
        setPageSize(n);
      }
    }
    // 表格区固定占满可用高度：行高取整剩下的零头、「暂无数据」行比数据行高等差异都不再让翻页条上下跳（负责人 2026-12-24）
    if (n > min || room >= n * h) {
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
