// 达人出单新增的表格零件（原型 https://claude.ai/artifact/3mfVdM8GD1YSWbCHAMNFFt）：国家标签、列标题筛选、混剪格、占比条、行内走势
import * as React from "react";
import { Filter, Plus, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SITE_HUE, type Mix } from "@/lib/mat";
import { SITE_ORDER, bySiteOrder } from "@/lib/sites";

export const SiteTag = ({ s, n }: { s: string; n?: number }) => (
  <span
    className="inline-block rounded px-1.5 text-xs font-semibold leading-5 [background:hsl(var(--h)_75%_90%)] [color:hsl(var(--h)_75%_25%)] dark:[background:hsl(var(--h)_45%_24%)] dark:[color:hsl(var(--h)_80%_84%)]"
    style={{ "--h": SITE_HUE[s] ?? 0 } as React.CSSProperties}
  >
    {s}
    {n && n > 1 ? ` ${n}` : ""}
  </span>
);

const headBtn = (on: boolean) =>
  `-ml-1.5 inline-flex h-7 max-w-full items-center gap-1 rounded px-1.5 text-xs hover:bg-muted ${on ? "font-semibold text-primary" : "font-medium"}`;
const optCls = "flex min-h-8 cursor-pointer items-center gap-2 rounded px-1.5 text-sm hover:bg-muted";

/** 「站点」列标题：多选国家，空 = 全部 */
export function SiteFilter({ sites, value, onChange }: { sites: string[]; value: string[]; onChange: (v: string[]) => void }) {
  const on = value.length > 0;
  const list = [...value].sort(bySiteOrder);
  const text = on ? `${list.slice(0, 2).join("、")}${list.length > 2 ? ` +${list.length - 2}` : ""}` : "";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={headBtn(on)} aria-label={`筛选站点${on ? `，当前 ${list.join("、")}` : ""}`}>
          <span className="truncate">{on ? `站点：${text}` : "站点"}</span>
          <Filter aria-hidden className={`h-3 w-3 shrink-0 ${on ? "fill-current" : ""}`} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-44 p-2" aria-label="站点筛选">
        {sites.map((s) => (
          <label key={s} className={optCls}>
            <input type="checkbox" checked={value.includes(s)} onChange={(e) => onChange(e.target.checked ? [...value, s] : value.filter((x) => x !== s))} />
            <SiteTag s={s} />
          </label>
        ))}
        <button type="button" disabled={!on} onClick={() => onChange([])} className="mt-1 h-8 w-full rounded border text-sm hover:bg-muted disabled:opacity-40">清除</button>
      </PopoverContent>
    </Popover>
  );
}

/** has：""=全部 "0"=未混剪 "1"=有混剪；site：""=所有国家。未混剪 + TH = 没剪到 TH（剪到 VN 的也算） */
export type MixFilterValue = { has: "" | "0" | "1"; site: string };
export const mixPass = (f: MixFilterValue, ms: Mix[] | undefined) =>
  !f.has || (f.has === "1") === (ms ?? []).some((m) => !f.site || m[2] === f.site);
const MIX_SITES = SITE_ORDER.filter((s) => s !== "BR" && s !== "PHL");
export function MixFilter({ value, onChange }: { value: MixFilterValue; onChange: (v: MixFilterValue) => void }) {
  const t = value.has ? `${value.has === "1" ? "有混剪" : "未混剪"}${value.site ? ` · ${value.site}` : ""}` : "";
  const id = React.useId();
  const has = (v: MixFilterValue["has"], l: string) => (
    <label className={optCls}>
      <input type="radio" name={`${id}h`} checked={value.has === v} onChange={() => onChange({ has: v, site: v ? value.site : "" })} />
      {l}
    </label>
  );
  const site = (v: string, l: React.ReactNode) => (
    <label key={v} className={optCls}>
      <input type="radio" name={`${id}s`} checked={value.site === v} onChange={() => onChange({ ...value, site: v })} />
      {l}
    </label>
  );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={headBtn(!!value.has)} aria-label={`筛选混剪到${t ? `，当前 ${t}` : ""}`}>
          <span className="truncate">{t ? `混剪到：${t}` : "混剪到"}</span>
          <Filter aria-hidden className={`h-3 w-3 shrink-0 ${value.has ? "fill-current" : ""}`} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 p-2" aria-label="混剪筛选">
        {has("", "全部")}
        {has("0", "未混剪")}
        {has("1", "有混剪")}
        <fieldset disabled={!value.has} className="mt-1 grid grid-cols-2 border-t pt-1 disabled:opacity-40">
          {site("", "所有国家")}
          {MIX_SITES.map((s) => site(s, <SiteTag s={s} />))}
        </fieldset>
        <button type="button" disabled={!value.has} onClick={() => onChange({ has: "", site: "" })} className="mt-1 h-8 w-full rounded border text-sm hover:bg-muted disabled:opacity-40">清除</button>
      </PopoverContent>
    </Popover>
  );
}

/** 悬停或点按打开的小浮层（点按后固定，再点或点外面关闭） */
function Peek({ label, children, content }: { label: string; children: React.ReactNode; content: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const pinned = React.useRef(false);
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  const hover = (v: boolean) => {
    clearTimeout(timer.current);
    if (!pinned.current) timer.current = setTimeout(() => setOpen(v), v ? 120 : 200);
  };
  React.useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <Popover open={open} onOpenChange={(v) => { if (!v) { pinned.current = false; setOpen(false); } }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onPointerEnter={(e) => e.pointerType === "mouse" && hover(true)}
          onPointerLeave={(e) => e.pointerType === "mouse" && hover(false)}
          onClick={(e) => { e.preventDefault(); clearTimeout(timer.current); pinned.current = !pinned.current; setOpen(pinned.current); }}
          className="flex flex-wrap items-center gap-1 rounded p-0.5 text-left hover:bg-muted"
        >
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-80 w-auto max-w-[min(94vw,560px)] overflow-auto p-2"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onPointerEnter={() => clearTimeout(timer.current)}
        onPointerLeave={(e) => e.pointerType === "mouse" && hover(false)}
      >
        {content}
      </PopoverContent>
    </Popover>
  );
}

export function MixTable({ list, canDelete, onDelete }: { list: Mix[]; canDelete?: (m: Mix) => boolean; onDelete?: (m: Mix) => void }) {
  const rows = [...list].sort((a, b) => bySiteOrder(a[2], b[2]) || a[3].localeCompare(b[3]));
  return (
    <table className="text-[13px] [&_td]:whitespace-nowrap [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-medium [&_th]:text-muted-foreground">
      <thead><tr><th>国家</th><th>账号</th><th>人员</th><th>日期</th><th>成片 VID</th>{onDelete && <th><span className="sr-only">删除</span></th>}</tr></thead>
      <tbody>
        {rows.map((m) => (
          <tr key={m[0]}>
            <td><SiteTag s={m[2]} /></td><td>{m[3]}</td><td>{m[4] || "—"}</td><td className="tabular-nums">{m[5] || "—"}</td><td className="font-mono text-xs">{m[6] || "—"}</td>
            {onDelete && (
              <td>
                {canDelete?.(m) && (
                  <button type="button" aria-label={`删除 ${m[2]} ${m[3]}`} onClick={() => onDelete(m)} className="grid h-6 w-6 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-destructive"><X className="h-3.5 w-3.5" /></button>
                )}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 混剪到：国家标签全部显示、可换行；同国多账号写数量「MX-AR 2」 */
export function MixCell({ list, onAdd, vid }: { list: Mix[] | undefined; onAdd: () => void; vid: string }) {
  const n = new Map<string, number>();
  for (const m of list ?? []) n.set(m[2], (n.get(m[2]) ?? 0) + 1);
  return (
    <span className="flex items-center gap-1">
      {list?.length ? (
        <Peek label={`混剪登记 ${list.length} 条：${[...n.keys()].join("、")}`} content={<MixTable list={list} />}>
          {[...n.entries()].sort((a, b) => bySiteOrder(a[0], b[0])).map(([s, k]) => <SiteTag key={s} s={s} n={k} />)}
        </Peek>
      ) : null}
      <button type="button" aria-label={`登记混剪 ${vid}`} title="登记混剪" onClick={onAdd} className="ml-auto grid h-7 w-7 shrink-0 place-items-center rounded border text-muted-foreground hover:bg-muted hover:text-foreground">
        <Plus className="h-3.5 w-3.5" />
      </button>
    </span>
  );
}

/** 「2 个商品 ID」：悬停 / 点按列出 */
export function PidPeek({ pids, render }: { pids: [string, number][]; render?: (pid: string) => React.ReactNode }) {
  return (
    <Peek
      label={`${pids.length} 个商品 ID`}
      content={
        <table className="text-[13px] [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1 [&_th]:font-medium [&_th]:text-muted-foreground">
          <thead><tr><th className="text-left">商品 ID</th><th className="text-right">订单</th></tr></thead>
          <tbody>{pids.map(([p, o]) => <tr key={p}><td><span className="flex items-center font-mono text-xs">{render?.(p)}{p === "0" ? "—" : p}</span></td><td className="text-right tabular-nums">{o.toLocaleString("en-US")}</td></tr>)}</tbody>
        </table>
      }
    >
      <small className="text-[11.5px] text-muted-foreground underline decoration-dotted underline-offset-2">{pids.length} 个商品 ID</small>
    </Peek>
  );
}

/** [联盟订单, 广告单, 金额, 广告单金额] */
export type Split = [number, number, number, number];
/** 自然靠左、广告靠右，与文字同高，白字一位小数 */
export function RatioBar({ s }: { s: Split | null }) {
  if (!s || !s[0]) return <>—</>;
  const nat = (1 - s[1] / s[0]) * 100;
  const a = nat.toFixed(1), b = (100 - nat).toFixed(1);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          role="img"
          aria-label={`自然 ${a}%，广告 ${b}%`}
          className="relative ml-auto flex h-5 w-full min-w-28 overflow-hidden rounded bg-[#c2410c] text-xs font-semibold leading-5 text-white"
        >
          <i className="h-full bg-[#0f766e]" style={{ width: `${nat}%` }} />
          <b className="absolute left-1.5">{a}%</b>
          <b className="absolute right-1.5">{b}%</b>
        </span>
      </TooltipTrigger>
      <TooltipContent className="text-xs">
        <div>自然 {(s[0] - s[1]).toLocaleString("en-US")} 单</div>
        <div>广告 {s[1].toLocaleString("en-US")} 单</div>
      </TooltipContent>
    </Tooltip>
  );
}

/** 月度走势：旧 → 新；partial = 最后一个月还没过完，画虚线 */
export function MonthSpark({ v, label, partial }: { v: number[]; label: string; partial: boolean }) {
  const w = 104, h = 28, max = Math.max(...v) || 1;
  const p = v.map((y, i) => `${((i * (w - 6)) / Math.max(1, v.length - 1) + 3).toFixed(1)},${(h - 3 - (y / max) * (h - 7)).toFixed(1)}`);
  const cut = partial ? p.length - 1 : p.length;
  const [x, y] = (p[p.length - 1] ?? "0,0").split(",");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label} className="block text-primary">
      {p.length > 1 && <polygon points={`3,${h - 3} ${p.join(" ")} ${w - 3},${h - 3}`} fill="currentColor" opacity={0.1} />}
      <polyline points={p.slice(0, cut).join(" ")} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinejoin="round" />
      {partial && <polyline points={p.slice(-2).join(" ")} fill="none" stroke="currentColor" strokeWidth={1.7} strokeDasharray="3 2.5" />}
      <circle cx={x} cy={y} r={2.5} fill="currentColor" />
    </svg>
  );
}
