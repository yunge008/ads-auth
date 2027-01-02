import * as React from "react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { ChevronDown, X } from "lucide-react";
import { cn } from "@/lib/utils";

export function MultiSelect({
  label,
  options,
  value,
  onChange,
  placeholder = "全部",
  className,
  counts,
  hideLabel = false,
  folded,
}: {
  label: string;
  options: string[];
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  className?: string;
  counts?: Record<string, number>;
  /** 不显示上方标签：空值时按钮里显示标签名，标签名保留为 aria-label */
  hideLabel?: boolean;
  /** 收在底部、默认折叠的灰色选项（如离职同事）；「全选」不含它们 */
  folded?: { label: string; options: string[] };
}) {
  const [showFolded, setShowFolded] = React.useState(false);
  const foldOpen = showFolded || !!folded?.options.some((o) => value.includes(o));
  const allChecked = options.length > 0 && options.every((o) => value.includes(o));
  const toggle = (opt: string) => {
    onChange(value.includes(opt) ? value.filter((v) => v !== opt) : [...value, opt]);
  };
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      {!hideLabel && <span className="text-xs text-muted-foreground">{label}</span>}
      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            aria-label={hideLabel ? label : undefined}
            className={cn(
              "h-8 justify-between font-normal",
              hideLabel ? "min-w-[96px]" : "min-w-[140px]",
              hideLabel && value.length > 0 && "border-primary/60",
            )}
          >
            <span className="truncate text-left">
              {value.length === 0 ? (
                <span className="text-muted-foreground">{hideLabel ? label : placeholder}</span>
              ) : value.length <= 2 ? (
                value.join("、")
              ) : (
                `${hideLabel ? label : "已选"} ${value.length} 项`
              )}
            </span>
            <ChevronDown className="h-3.5 w-3.5 opacity-60 ml-2 shrink-0" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="p-2 w-56" align="start">
          <div className="flex items-center justify-between px-2 py-1 text-xs">
            <button
              className="text-primary hover:underline"
              onClick={() => onChange(allChecked ? [] : [...options])}
            >
              {allChecked ? "清空" : "全选"}
            </button>
            {value.length > 0 && (
              <button
                className="text-muted-foreground hover:text-foreground inline-flex items-center gap-0.5"
                onClick={() => onChange([])}
              >
                <X className="h-3 w-3" /> 清空
              </button>
            )}
          </div>
          {/* 短名单（站点、状态等）全部显示不滑动，只有窗口放不下时才滚动；长名单（广告户等）照旧限高 */}
          <div className={cn("overflow-auto mt-1", options.length <= 16 ? "max-h-[calc(var(--radix-popover-content-available-height)-5rem)]" : "max-h-64")}>
            {options.length === 0 ? (
              <div className="px-2 py-3 text-xs text-muted-foreground text-center">无选项</div>
            ) : (
              [...options, ...(foldOpen ? folded?.options ?? [] : [])].map((opt, i) => (
                <label
                  key={opt}
                  className={cn("flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent cursor-pointer text-sm", i >= options.length && "text-muted-foreground")}
                >
                  <Checkbox
                    checked={value.includes(opt)}
                    onCheckedChange={() => toggle(opt)}
                  />
                  <span className="truncate flex-1">{opt}</span>
                  {counts && (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {counts[opt] ?? 0}
                    </span>
                  )}
                </label>
              ))
            )}
          </div>
          {!!folded?.options.length && (
            <button
              type="button"
              aria-expanded={foldOpen}
              className="mt-1 w-full border-t px-2 pt-1.5 text-left text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setShowFolded((v) => !v)}
            >
              {foldOpen ? "▾" : "▸"} {folded.label} {folded.options.length} 人
            </button>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
