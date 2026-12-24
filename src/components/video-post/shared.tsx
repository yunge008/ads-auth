import * as React from "react";
import { createPortal } from "react-dom";
import { PageNav } from "@/components/PageNav";
import { CircleHelp } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Account } from "@/lib/video-post";

export const SEL = "h-9 rounded-md border bg-background px-2 text-sm";
export const accName = (a: Account) => `${a.region ? `${a.region} - ` : ""}${a.username || "未读到用户名"}`;
export const bySite = (a: Account, b: Account) => (a.region ?? "~").localeCompare(b.region ?? "~") || a.username.localeCompare(b.username);

/** 翻页条：始终贴在内容区最下方右侧（表格短时被 mt-auto 顶到底，表格长时 sticky） */
export function BottomPager({ page, pages, onPage, total, disabled }: { page: number; pages: number; onPage: (p: number) => void; total: number; disabled?: boolean }) {
  return (
    <div className="sticky bottom-0 z-10 mt-auto flex items-center justify-end gap-3 bg-background/95 py-2">
      <span className="text-xs text-muted-foreground tabular-nums">共 {total} 条</span>
      <PageNav page={page} pages={pages} onPage={onPage} disabled={disabled} />
    </div>
  );
}
/** 面板最小高度 = 视口 − 页面内边距 − TAB 条，翻页条才能贴底 */
export const PANEL = "flex min-h-[calc(100vh-6.75rem)] flex-col gap-3";
/** 翻页条高度 + main 下内边距，给 useFitPageSize 扣除 */
export const PAGER_PX = 76;

export function Avatar({ url, name }: { url: string | null; name: string }) {
  const [bad, setBad] = React.useState(false);
  return url && !bad
    ? <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setBad(true)} className="h-8 w-8 shrink-0 rounded-full object-cover" />
    : <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium uppercase">{name.slice(0, 1) || "?"}</span>;
}
export function Pic({ url, className }: { url: string | null; className: string }) {
  const [bad, setBad] = React.useState(false);
  return url && !bad ? <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(true)} className={`${className} shrink-0 rounded object-cover`} /> : <span aria-hidden className={`${className} shrink-0 rounded bg-muted`} />;
}

/** 可放大的小图：鼠标悬停 / 键盘聚焦所在行 / 手机点图，旁边显示 320px 大图，放在按钮里时跟着按钮的键盘聚焦 */
export function ZoomPic({ url, className }: { url: string | null; className: string }) {
  const [at, setAt] = React.useState<{ left: number; top: number } | null>(null);
  const ref = React.useRef<HTMLSpanElement>(null), touch = React.useRef(false);
  const open = React.useCallback(() => {
    const r = ref.current!.getBoundingClientRect(), S = 320, G = 8;
    setAt({ left: r.right + G + S <= window.innerWidth ? r.right + G : Math.max(G, r.left - G - S), top: Math.min(Math.max(G, r.top + r.height / 2 - S / 2), Math.max(G, window.innerHeight - S - G)) });
  }, []);
  React.useEffect(() => {
    const row = ref.current?.closest("button");
    if (!row || !url) return;
    const on = () => { if (row.matches(":focus-visible")) open(); }, off = () => setAt(null);
    row.addEventListener("focus", on); row.addEventListener("blur", off);
    return () => { row.removeEventListener("focus", on); row.removeEventListener("blur", off); };
  }, [url, open]);
  React.useEffect(() => {
    if (!at) return;
    const off = () => setAt(null);
    window.addEventListener("scroll", off, true);
    return () => window.removeEventListener("scroll", off, true);
  }, [at]);
  return (
    <span ref={ref} className="shrink-0" onPointerEnter={(e) => { if (url && e.pointerType === "mouse") open(); }} onPointerLeave={(e) => { if (e.pointerType === "mouse") setAt(null); }}
      onPointerDown={(e) => { touch.current = e.pointerType !== "mouse"; }} onClick={(e) => { if (touch.current && url) { e.stopPropagation(); if (at) setAt(null); else open(); } }}>
      <Pic url={url} className={className} />
      {at && url && createPortal(<img src={url} alt="" referrerPolicy="no-referrer" className="pointer-events-none fixed z-[100] h-80 w-80 rounded-md border bg-background object-contain shadow-lg" style={at} />, document.body)}
    </span>
  );
}

/** 「?」说明：悬停、聚焦、点按都能显示；每点一行不折行 */
export function Help({ text, label }: { text: string[]; label: string }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label} onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }} className="inline-flex text-muted-foreground hover:text-foreground"><CircleHelp className="h-3.5 w-3.5" /></button>
      </TooltipTrigger>
      <TooltipContent collisionPadding={8} className="max-w-[92vw] text-xs"><ul className="list-disc space-y-1 pl-4 sm:whitespace-nowrap">{text.map((t) => <li key={t}>{t}</li>)}</ul></TooltipContent>
    </Tooltip>
  );
}
