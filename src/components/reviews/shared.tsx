import { pageTop, spaceBelow } from "@/hooks/use-fit-page-size";
import * as React from "react";
import { PageNav } from "@/components/PageNav";
import { CircleHelp } from "lucide-react";
import { toast } from "sonner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ListingTitle, shortSku } from "@/components/ListingTitle";

// 星级语义色（好→差），两种主题下都可读
export const STAR_COLORS = ["#dc2626", "#f97316", "#eab308", "#84cc16", "#16a34a"] as const;
export const f2 = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(2));
export const pct = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(1)}%`);

export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);
/** 北京时间昨天（接口数据 T+1） */
export const yesterday = () => addDays(new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10), -1);

/** 「?」说明：悬停、键盘聚焦、点按都能显示 */
/** 「?」说明：传字符串数组时按分点显示（项目规则：每点一句、只写口径，见 AGENTS.md「前端说明文字」）*/
export function Help({ text, label }: { text: React.ReactNode | string[]; label?: string }) {
  const body = Array.isArray(text)
    ? <ul className="list-disc space-y-0.5 pl-4">{text.map((t, i) => <li key={i}>{t}</li>)}</ul>
    : text;
  const [open, setOpen] = React.useState(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label ?? (typeof text === "string" ? text : "说明")} onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
          className="inline-flex text-muted-foreground align-middle hover:text-foreground">
          <CircleHelp className="h-3.5 w-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-xs leading-relaxed">{body}</TooltipContent>
    </Tooltip>
  );
}

/** 星级分布条；悬停/聚焦按 5→1 星逐行显示条数（右对齐） */
export function StarBar({ s }: { s: number[] }) {
  const t = s.reduce((a, b) => a + b, 0) || 1;
  const label = [4, 3, 2, 1, 0].map((i) => `${i + 1}星 ${s[i]} 条`).join("，");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} aria-label={label} onClick={(e) => e.stopPropagation()}
          className="inline-flex w-24 h-2 rounded-sm overflow-hidden bg-muted align-middle cursor-default">
          {s.map((v, i) => <i key={i} style={{ width: `${(v / t) * 100}%`, background: STAR_COLORS[i] }} />)}
        </span>
      </TooltipTrigger>
      <TooltipContent side="left" className="p-2">
        <div className="grid grid-cols-[auto_auto] gap-x-3 text-xs tabular-nums">
          {[4, 3, 2, 1, 0].map((i) => (
            <React.Fragment key={i}>
              <span style={{ color: STAR_COLORS[i] }}>{i + 1}★</span>
              <span className="text-right">{s[i].toLocaleString()}</span>
            </React.Fragment>
          ))}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * 表格分页：每页行数按视口剩余高度算，保证整页不用上下滚动。
 * ref 指向表格外层；rowH = 单行高度（两行文字约 52px）；reserve = 表头 + 分页条 + 底部留白。
 */
/**
 * 每页行数 = 整屏放得下（rowH 只是初值，渲染后按真实行高重算）。
 * pad(本页行数) → 给 PadRows 的 { n, h }：不足一页补空行（无数据那一行多出的高度由 PadRows 扣）
 */
export function useFitRows(ref: React.RefObject<HTMLElement | null>, rowH = 52, reserve = 110) {
  const [n, setN] = React.useState(10);
  const [h, setH] = React.useState(rowH);
  const calc = React.useCallback(() => {
    const el = ref.current;
    if (!el || !el.offsetParent) return; // 隐藏中的 TAB 不算
    const trs = [...el.querySelectorAll<HTMLTableRowElement>("tbody tr:not([data-pad])")];
    const data = trs.filter((tr) => !tr.querySelector("td[colspan]"));
    let hh = h;
    if (data.length) {
      hh = Math.round(data.reduce((a, tr) => a + tr.getBoundingClientRect().height, 0) / data.length);
      if (Math.abs(hh - h) >= 1) setH(hh); else hh = h;
    }
    // 表格行以外的高度（筛选、表头、翻页条、页面底边距）按实际量，量不到时用 reserve
    const body = el.querySelector("tbody");
    const other = body ? el.getBoundingClientRect().height - body.getBoundingClientRect().height + spaceBelow(el) + 2 : reserve;
    setN(Math.max(5, Math.floor((window.innerHeight - pageTop(el) - other) / hh)));
  }, [ref, reserve, h]);
  React.useLayoutEffect(() => {
    calc();
    window.addEventListener("resize", calc);
    const ro = new ResizeObserver(calc);
    if (ref.current?.parentElement) ro.observe(ref.current.parentElement);
    return () => { window.removeEventListener("resize", calc); ro.disconnect(); };
  }, [ref, calc]);
  const pad = (len: number) => {
    const k = Math.max(0, n - Math.max(1, len));
    return { n: k, h };
  };
  return { n, h, pad };
}

export function Pager({ page, pages, total, onPage }: { page: number; pages: number; total: number; onPage: (p: number) => void }) {
  // 固定在表格下方右侧，只有 1 页也显示（负责人 2026-12-24）
  return (
    <div className="flex items-center justify-end gap-1 text-xs tabular-nums">
      <span className="text-muted-foreground mr-2">共 {total.toLocaleString()} 条</span>
      <PageNav page={page} pages={Math.max(1, pages)} onPage={onPage} />
    </div>
  );
}

export { shortSku, titleMark } from "@/components/ListingTitle";

/** 点击复制的编号（SPU ID / SKU ID） */
export function CopyId({ id, label }: { id: string; label: string }) {
  return (
    <button type="button" title="点击复制" aria-label={`复制 ${label} ${id}`}
      onClick={() => void navigator.clipboard.writeText(id).then(() => toast.success(`已复制 ${id}`), () => toast.error("复制失败"))}
      className="font-mono text-[11px] text-muted-foreground hover:text-foreground hover:underline">{id}</button>
  );
}

/** 链接标识：简写 SKU（悬停看全部 SKU）+ listing 名称（放不下省略，悬停看全名）+ 商品 ID */
export function ListingLabel({ sku, title, pid, showPid = true, copyPid = false, className = "" }: { sku: string | null; title?: string | null; pid: string; showPid?: boolean; copyPid?: boolean; className?: string }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="flex min-w-0 items-baseline gap-1.5">
        <span className="max-w-[9rem] shrink-0 truncate font-medium" title={sku ?? ""}>{shortSku(sku) || "—"}</span>
        {title && (
          <span className="truncate text-muted-foreground" title={title}>
            <ListingTitle title={title} />
          </span>
        )}
      </div>
      {showPid && (copyPid ? <div className="leading-4"><CopyId id={pid} label="SPU ID" /></div> : <div className="font-mono text-[11px] text-muted-foreground">{pid}</div>)}
    </div>
  );
}
