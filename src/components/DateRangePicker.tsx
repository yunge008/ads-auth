// 全站统一日期范围选择（负责人 2026-12-22）：左侧快捷项点一下即生效；右侧日历点两次选起止，「确认」后生效。
import * as React from "react";
import { zhCN } from "react-day-picker/locale";
import { CalendarDays, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useIsMobile } from "@/hooks/use-mobile";
import { DATE_PRESETS, presetRange, sgToday, type DatePreset } from "@/lib/date-range";
import { cn } from "@/lib/utils";

type Props = {
  start: string;
  end: string;
  /** preset = 点了哪个快捷项；日历自选时为 undefined */
  onChange: (start: string, end: string, preset?: string) => void;
  /** 最后可选日，默认新加坡今天 */
  max?: string;
  /** 该页另有的快捷项，排在 8 个之后 */
  extra?: DatePreset[];
  disabled?: boolean;
  className?: string;
};

const toDate = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const toStr = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function DateRangePicker({ start, end, onChange, max, extra, disabled, className }: Props) {
  const [open, setOpen] = React.useState(false);
  // 草稿：to 为空 = 刚点了第一下
  const [draft, setDraft] = React.useState<{ from: string; to: string }>({ from: start, to: end });
  const [month, setMonth] = React.useState(() => new Date());
  const mobile = useIsMobile();
  const today = sgToday();
  const last = max ?? today;
  const count = mobile ? 1 : 2;

  const onOpen = (o: boolean) => {
    if (o) {
      setDraft({ from: start, to: end });
      const d = toDate(end || last);
      setMonth(new Date(d.getFullYear(), d.getMonth() - (count - 1), 1)); // 结束月放右侧
    }
    setOpen(o);
  };
  const apply = (from: string, to: string, preset?: string) => {
    onChange(from, to, preset);
    setOpen(false);
  };
  const pick = (d: Date) => {
    const s = toStr(d);
    setDraft((x) => (!x.from || x.to ? { from: s, to: "" } : s < x.from ? { from: s, to: x.from } : { from: x.from, to: s }));
  };
  const move = (n: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1));
  const lastDate = toDate(last);
  // 右侧月份不越过最后可选月
  const canMove = (n: number) =>
    new Date(month.getFullYear(), month.getMonth() + count - 1 + n, 1) <= new Date(lastDate.getFullYear(), lastDate.getMonth(), 1);

  const item = (p: DatePreset) => {
    const r = presetRange(p, last, today);
    const on = !!r && r[0] === start && r[1] === end;
    return (
      <button key={p.k} type="button" disabled={!r} aria-pressed={on} onClick={() => r && apply(r[0], r[1], p.k)}
        className={cn("rounded px-3 py-1.5 text-left text-sm hover:bg-muted disabled:pointer-events-none disabled:opacity-40", on && "bg-secondary font-medium")}>
        {p.label}
      </button>
    );
  };
  const nav = (n: number, label: string, Icon: typeof ChevronLeft) => (
    <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={label} disabled={n > 0 && !canMove(n)} onClick={() => move(n)}>
      <Icon className="h-4 w-4" />
    </Button>
  );

  return (
    <Popover open={open} onOpenChange={onOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={disabled} className={cn("h-8 gap-2 px-3 font-normal tabular-nums", className)}
          aria-label={start && end ? `日期范围 ${start} 至 ${end}` : "选择日期范围"}>
          {start && end ? `${start} – ${end}` : "选择日期"}
          <CalendarDays className="h-4 w-4 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={8} aria-label="日期范围"
        className="max-h-(--radix-popover-content-available-height) w-auto max-w-[calc(100vw-16px)] overflow-y-auto p-0">
        <div className="flex flex-col md:flex-row">
          <div role="group" aria-label="快捷日期" className="grid shrink-0 grid-cols-4 content-start gap-0.5 border-b p-2 md:w-28 md:grid-cols-1 md:border-b-0 md:border-r">
            {DATE_PRESETS.map(item)}
            {!!extra?.length && <div role="separator" className="col-span-full my-1 border-t" />}
            {extra?.map(item)}
          </div>
          <div className="flex flex-col">
            <div className="relative">
              <div className="absolute inset-x-3 top-3 z-10 flex h-8 justify-between [&>div]:flex">
                <div>{nav(-12, "往前一年", ChevronsLeft)}{nav(-1, "往前一月", ChevronLeft)}</div>
                <div>{nav(1, "往后一月", ChevronRight)}{nav(12, "往后一年", ChevronsRight)}</div>
              </div>
              <Calendar
                className="mx-auto"
                mode="range"
                locale={zhCN}
                hideNavigation
                fixedWeeks
                showOutsideDays={false}
                numberOfMonths={count}
                month={month}
                onMonthChange={setMonth}
                today={toDate(today)}
                disabled={{ after: lastDate }}
                selected={draft.from ? { from: toDate(draft.from), to: toDate(draft.to || draft.from) } : undefined}
                onSelect={(_, day) => pick(day)}
                formatters={{ formatCaption: (d) => `${d.getFullYear()} 年 ${d.getMonth() + 1} 月` }}
                classNames={{
                  today: "after:pointer-events-none after:absolute after:bottom-1 after:left-1/2 after:z-10 after:h-1 after:w-1 after:-translate-x-1/2 after:rounded-full after:bg-current data-[selected=true]:after:bg-primary-foreground",
                }}
              />
            </div>
            <div className="flex items-center gap-2 border-t p-2">
              <span className="mr-auto px-1 text-xs tabular-nums text-muted-foreground" aria-live="polite">
                {draft.from && `${draft.from} – ${draft.to || "…"}`}
              </span>
              <Button type="button" size="sm" variant="outline" onClick={() => setOpen(false)}>取消</Button>
              <Button type="button" size="sm" disabled={!draft.from} onClick={() => apply(draft.from, draft.to || draft.from)}>确认</Button>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
