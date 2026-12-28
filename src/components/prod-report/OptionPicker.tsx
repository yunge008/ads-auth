// listing / SKU 下拉：订单量 · SKU · 【~-链接】，可输入搜索（包含即命中），按订单量倒序
import * as React from "react";
import { Check, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { Option } from "@/lib/prod-report";

const LIMIT = 100;
const norm = (s: string) => s.toUpperCase().replace(/\s/g, "");

/** one = 选中框里只占一行，名称太长截断 */
function Line({ o, one }: { o: Option; one?: boolean }) {
  return (
    <>
      <span className="w-14 shrink-0 text-right tabular-nums text-muted-foreground">{o.n.toLocaleString("en-US")}</span>
      <span className={cn("min-w-0", one ? "truncate" : "break-all")}>{o.name}</span>
      {o.mark && <span className={cn("shrink-0", o.pid ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>{o.mark}</span>}
    </>
  );
}

type Props = {
  label: string; value: Option | null; options: Option[]; onChange: (o: Option | null) => void;
  /** 「不选」那一项的名字，如「全部 listing」；不给 = 必选一个 */
  all?: string;
  /** 排在最前的一组（如当前 listing 里的 SKU） */
  first?: { label: string; rest: string; has: (o: Option) => boolean };
};

export function OptionPicker({ label, value, options, onChange, all, first }: Props) {
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState("");
  const k = norm(q);
  const list = React.useMemo(() => options.filter((o) => !k || norm(o.name).includes(k) || (o.pid && k.length >= 6 && o.pid.includes(k))), [options, k]);
  const pick = (o: Option | null) => { onChange(o); setOpen(false); };
  const items = (l: Option[]) => l.slice(0, LIMIT).map((o) => (
    <CommandItem key={o.key} value={o.key} onSelect={() => pick(o)} title={o.title || undefined} className="gap-2">
      <Line o={o} />
      {o.key === value?.key && <Check className="ml-auto h-4 w-4 shrink-0" />}
    </CommandItem>
  ));
  const near = first ? list.filter(first.has) : [], rest = first ? list.filter((o) => !first.has(o)) : list;
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (o) setQ(""); }}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" role="combobox" aria-expanded={open} aria-label={label} title={value?.title || undefined}
          className="h-8 w-96 max-w-full justify-start gap-2 px-2 font-normal">
          {value ? <span className="flex min-w-0 items-center gap-2 overflow-hidden [&>span:first-child]:w-auto"><Line o={value} one /></span> : <span className="px-1">{all ?? "—"}</span>}
          <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={8} className="w-96 max-w-[calc(100vw-16px)] p-0">
        <Command shouldFilter={false} label={label}>
          <CommandInput value={q} onValueChange={setQ} placeholder="搜索 SKU" />
          <CommandList className="max-h-80">
            <CommandEmpty>没有匹配</CommandEmpty>
            {all && !k && <CommandGroup><CommandItem value="all" onSelect={() => pick(null)}>{all}{!value && <Check className="ml-auto h-4 w-4" />}</CommandItem></CommandGroup>}
            {near.length > 0 && <CommandGroup heading={first!.label}>{items(near)}</CommandGroup>}
            {rest.length > 0 && <CommandGroup heading={near.length ? first!.rest : undefined}>{items(rest)}</CommandGroup>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
