import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * 全站统一的「正在刷新」提示（负责人 2026-12-22）：白色蒙版 + 转圈 + 文字 + 已用秒数，不能只让刷新按钮转圈。
 * - PageLoading：整页 / 整个 TAB 的数据在读 → 盖住整个内容区（左侧导航露出，读得慢时仍可离开）
 * - BlockLoading：页面里单独读取的一块 → 只盖那一块，父元素要有 relative
 * - LoadingText：弹窗、表格行、展开行里的小段读取
 * 后台排队的任务（批样、生成计划、重算归因）自带进度，不用蒙版。
 */

/** 蒙版期间仍要能点的 TAB / 会触发重新读取的多选筛选：加在它们的容器上（蒙版 z-30，弹层 z-50） */
export const ABOVE_MASK = "relative z-[35]";

const DEFAULT_TEXT = "正在刷新数据，请稍后…";

function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block shrink-0 animate-spin rounded-full border-primary/20 border-t-primary motion-reduce:animate-pulse",
        className,
      )}
    />
  );
}

/** 5 秒后显示已用时间：数字在走 = 没卡死 */
function Elapsed() {
  const [s, setS] = React.useState(0);
  React.useEffect(() => {
    const t0 = Date.now();
    const t = setInterval(() => setS(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return <span aria-hidden className="h-5 text-sm text-muted-foreground tabular-nums">{s >= 5 ? `已用 ${s} 秒` : ""}</span>;
}

function MaskBody({ text, small }: { text?: React.ReactNode; small?: boolean }) {
  return (
    <div className={cn("flex flex-col items-center text-center", small ? "gap-2" : "gap-3")}>
      <Spinner className={small ? "h-6 w-6 border-2" : "h-10 w-10 border-4"} />
      <span className={cn("font-medium text-foreground", small ? "text-sm" : "text-base")}>{text || DEFAULT_TEXT}</span>
      <Elapsed />
    </div>
  );
}

/** 函数网关中断 / 前端超时都只给一句英文，换成能看懂的 */
const explain = (m: string) => (/Failed to send|aborted|timed out|Failed to fetch/i.test(m) ? "读取超时或网络中断" : m);

export function LoadError({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
      <span className="min-w-0 break-words" title={error}>读取失败：{explain(error)}</span>
      {onRetry && (
        <button type="button" onClick={onRetry} className="rounded-md border bg-background px-2.5 py-1 text-foreground hover:bg-muted">重试</button>
      )}
    </div>
  );
}

type Props = {
  show: boolean;
  /** 默认「正在刷新数据，请稍后…」；分步任务传当前进度 */
  text?: React.ReactNode;
  /** 失败原因：蒙版收起后在原位显示原因 + 重试 */
  error?: string | null;
  onRetry?: () => void;
};

/** 放在页面最外层容器的第一个子元素（脱离文档流，不影响间距）。left-56 = AppShell 侧栏宽度 */
export function PageLoading({ show, text, error, onRetry }: Props) {
  return (
    <>
      <div
        role="status"
        className={show ? "fixed inset-y-0 left-56 right-0 z-30 flex items-center justify-center bg-background/85 fade-in animate-in duration-200" : "sr-only"}
      >
        {show && <MaskBody text={text} />}
      </div>
      {!show && error && <LoadError error={error} onRetry={onRetry} />}
    </>
  );
}

export function BlockLoading({ show, text, error, onRetry }: Props) {
  return (
    <>
      <div role="status" className={show ? "absolute inset-0 z-20 rounded-[inherit] bg-background/85 fade-in animate-in duration-200" : "sr-only"}>
        {show && <div className="sticky top-0 flex h-full max-h-[70vh] items-center justify-center"><MaskBody text={text} small /></div>}
      </div>
      {!show && error && <LoadError error={error} onRetry={onRetry} />}
    </>
  );
}

export function LoadingText({ text = "正在读取，请稍后…", className }: { text?: React.ReactNode; className?: string }) {
  return (
    <span role="status" className={cn("inline-flex items-center gap-2 text-sm text-muted-foreground", className)}>
      <Spinner className="h-4 w-4 border-2" />{text}
    </span>
  );
}
