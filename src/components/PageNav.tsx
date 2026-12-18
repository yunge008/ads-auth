import * as React from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * 统一翻页：首页 · 上一页 · [页码输入] / 总页数 · 下一页 · 末页（负责人 2026-12-18）
 * - page 从 0 起算；onPage 收到的也是 0 起算
 * - 页码框：回车或失焦跳页，超范围自动夹到 1…可达页；非数字 / Esc 恢复当前页
 * - limit：最大可达页（0 起算），默认 pages-1；数据未加载完时传已加载的最后一页，末页按钮随之禁用
 */
export function PageNav({
  page,
  pages,
  onPage,
  limit,
  disabled = false,
  compact = false,
  className,
  label = "分页",
}: {
  page: number;
  pages: number;
  onPage: (p: number) => void;
  limit?: number;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
  label?: string;
}) {
  const last = Math.max(0, pages - 1);
  const lim = Math.min(last, limit ?? last);
  const [draft, setDraft] = React.useState(String(page + 1));
  const cancel = React.useRef(false); // Esc 失焦时不跳页
  React.useEffect(() => setDraft(String(page + 1)), [page]);

  const go = (p: number) => {
    const n = Math.min(lim, Math.max(0, p));
    if (n !== page) onPage(n);
  };
  const commit = () => {
    const n = Number.parseInt(draft.trim(), 10);
    if (Number.isFinite(n)) go(n - 1);
    setDraft(String(Math.min(lim, Math.max(0, Number.isFinite(n) ? n - 1 : page)) + 1));
  };

  const h = compact ? "h-6 w-6" : "h-7 w-7";
  const icon = compact ? "h-3.5 w-3.5" : "h-4 w-4";
  const btn = cn(
    "inline-flex items-center justify-center rounded-md border bg-background hover:bg-muted disabled:pointer-events-none disabled:opacity-40",
    h,
  );
  // 普通函数而非组件：翻页后按钮不重建，键盘焦点留在原按钮上
  const b = (to: number, off: boolean, name: string, child: React.ReactNode) => (
    <button
      type="button"
      className={btn}
      disabled={disabled || off}
      onClick={() => go(to)}
      aria-label={name}
      title={name}
    >
      {child}
    </button>
  );

  return (
    <nav
      aria-label={label}
      className={cn("inline-flex items-center gap-1 text-xs tabular-nums", className)}
    >
      {b(0, page <= 0, "第一页", <ChevronsLeft className={icon} />)}
      {b(page - 1, page <= 0, "上一页", <ChevronLeft className={icon} />)}
      <input
        type="text"
        inputMode="numeric"
        aria-label={`页码，共 ${pages} 页`}
        disabled={disabled || pages <= 1}
        value={draft}
        onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, ""))}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => {
          if (cancel.current) cancel.current = false;
          else commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            cancel.current = true;
            setDraft(String(page + 1));
            e.currentTarget.blur();
          }
        }}
        style={{ width: `${Math.max(2, String(pages).length) + 2}ch` }}
        className={cn(
          "rounded-md border bg-background px-1 text-center outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60",
          compact ? "h-6" : "h-7",
        )}
      />
      <span className="text-muted-foreground" aria-hidden="true">
        / {pages}
      </span>
      {b(page + 1, page >= lim, "下一页", <ChevronRight className={icon} />)}
      {b(last, page >= last || lim < last, "最后一页", <ChevronsRight className={icon} />)}
    </nav>
  );
}
