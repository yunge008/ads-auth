import * as React from "react";
import * as XLSX from "xlsx";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, HelpCircle } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PageNav } from "@/components/PageNav";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { PadRows } from "@/components/PagedTable";
import { exportName } from "@/lib/exportName";
import { cn } from "@/lib/utils";
import { hub, sgDay, sgTime, type SyncRow } from "@/lib/outreachHub";

/** 达人建联「定向计划 / 对话分析 / 重点达人」三个 TAB 共用的小件（1223.744） */

export const SEL = "h-9 rounded-md border bg-background px-2 text-sm";

export function Help({ text, label = "说明" }: { text: string[]; label?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={label} className="align-middle text-muted-foreground hover:text-foreground"><HelpCircle className="h-4 w-4" /></button>
      </PopoverTrigger>
      <PopoverContent className="w-80 text-xs font-normal"><ul className="list-disc space-y-1 pl-4">{text.map((t) => <li key={t}>{t}</li>)}</ul></PopoverContent>
    </Popover>
  );
}

export function Select({ label, value, onChange, options, all }: { label: string; value: string; onChange: (v: string) => void; options: string[]; all: string }) {
  return (
    <select aria-label={label} className={SEL} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{all}</option>{options.map((s) => <option key={s}>{s}</option>)}
    </select>
  );
}

/** 子视图切换（按商品 / 按达人 / …）：次一级，用小按钮，不再套一层大 TAB */
export function SubTabs({ label, value, onChange, items }: { label: string; value: string; onChange: (v: string) => void; items: [key: string, text: string][] }) {
  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap items-center gap-1">
      {items.map(([k, t]) => (
        <button key={k} type="button" role="tab" aria-selected={value === k} onClick={() => onChange(k)}
          className={cn("h-9 rounded-md border px-3 text-sm", value === k ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted")}>{t}</button>
      ))}
    </div>
  );
}

export type Col<T> = {
  k: string;
  title: string;
  w?: string;
  right?: boolean;
  help?: string[];
  /** 有 sort 的列可点表头排序；默认从大到小 */
  sort?: (r: T) => number | string;
  cell: (r: T) => React.ReactNode;
};

type TableProps<T> = {
  cols: Col<T>[];
  rows: T[];
  rowKey: (r: T) => string;
  /** 默认排序列，前面加 - = 从小到大 */
  initSort?: string;
  expand?: (r: T) => React.ReactNode;
  empty?: string;
  /** 固定每页行数（展开区里的小表用）；不传 = 整屏放得下的行数 */
  size?: number;
};

/** 表格 + 排序 + 展开 + 分页。换页固定在最下方、靠右（负责人 12-23） */
export function HubTable<T>({ cols, rows, rowKey, initSort = "", expand, empty = "无记录", size }: TableProps<T>) {
  const [sort, setSort] = React.useState(initSort);
  const [page, setPage] = React.useState(0);
  const [open, setOpen] = React.useState<string | null>(null);
  const { wrapRef, pageSize, rowHeight } = useFitPageSize({ fallbackRow: 52, pager: 56 });
  const n = size ?? pageSize;
  const key = sort.replace(/^-/, ""), asc = sort.startsWith("-");
  const by = cols.find((c) => c.k === key)?.sort;
  const sorted = React.useMemo(() => {
    if (!by) return rows;
    const v = rows.map((r) => [by(r), r] as const);
    v.sort(([a], [b]) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "zh")) * (asc ? 1 : -1));
    return v.map((x) => x[1]);
  }, [rows, key, asc]); // eslint-disable-line react-hooks/exhaustive-deps
  const pages = Math.max(1, Math.ceil(sorted.length / n));
  React.useEffect(() => { setPage(0); setOpen(null); }, [rows, sort]);
  React.useEffect(() => { setPage((p) => Math.min(p, pages - 1)); }, [pages]);
  const shown = sorted.slice(page * n, page * n + n);
  const span = cols.length + (expand ? 1 : 0);

  return (
    // 行数少时换页也停在屏幕底部，不跟着表格上移
    <div className={size ? undefined : "flex min-h-[calc(100vh-14.5rem)] flex-col"}>
      <div ref={size ? undefined : wrapRef} className="overflow-x-auto rounded-md border bg-background">
        <table className="w-full table-fixed text-sm">
          <colgroup>{expand && <col style={{ width: "2.25rem" }} />}{cols.map((c) => <col key={c.k} style={c.w ? { width: c.w } : undefined} />)}</colgroup>
          <thead className="bg-muted/50 text-left">
            <tr>
              {expand && <th><span className="sr-only">展开</span></th>}
              {cols.map((c) => {
                const on = key === c.k;
                return (
                  <th key={c.k} aria-sort={on ? (asc ? "ascending" : "descending") : undefined} className={cn("whitespace-nowrap p-2 font-medium", c.right && "text-right")}>
                    <span className="inline-flex items-center gap-1">
                      {c.sort
                        ? <button type="button" className="inline-flex items-center gap-0.5 hover:text-primary" onClick={() => setSort(on && !asc ? `-${c.k}` : c.k)}>
                            {c.title}{on && (asc ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                          </button>
                        : c.title}
                      {c.help && <Help text={c.help} label={`${c.title}说明`} />}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const k = rowKey(r), on = open === k;
              return (
                <React.Fragment key={k}>
                  <tr data-row className={cn("border-t align-top", expand && "cursor-pointer hover:bg-muted/40", on && "bg-muted/40")}
                    onClick={expand ? (e) => { if (!(e.target as HTMLElement).closest("a,select,input,button,[data-stop]")) setOpen(on ? null : k); } : undefined}>
                    {expand && (
                      <td className="p-2">
                        <button type="button" aria-expanded={on} aria-label={on ? "收起" : "展开"} onClick={() => setOpen(on ? null : k)}>
                          {on ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </button>
                      </td>
                    )}
                    {cols.map((c) => <td key={c.k} className={cn("overflow-hidden text-ellipsis p-2", c.right && "text-right tabular-nums")}>{c.cell(r)}</td>)}
                  </tr>
                  {on && expand && <tr className="border-t bg-muted/20"><td colSpan={span} className="p-3">{expand(r)}</td></tr>}
                </React.Fragment>
              );
            })}
            {!shown.length && <tr><td colSpan={span} className="p-6 text-center text-muted-foreground">{empty}</td></tr>}
            {/* 不满一页用空行占位（负责人 12-24）；展开区小表只在多页时补 */}
            {!open && (!size || pages > 1) && <PadRows n={n - Math.max(1, shown.length)} cols={span} h={size ? 37 : rowHeight} />}
          </tbody>
        </table>
      </div>
      <div className={cn("flex items-center justify-end gap-3", size ? "pt-2" : "sticky -bottom-6 z-10 mt-auto bg-background py-2")}>
        <span className="text-xs tabular-nums text-muted-foreground">共 {rows.length.toLocaleString("en-US")} 行</span>
        <PageNav page={page} pages={pages} onPage={setPage} compact={!!size} />
      </div>
    </div>
  );
}

/** 两行单元格：主值 + 灰色副行 */
export function Two({ a, b, title }: { a: React.ReactNode; b?: React.ReactNode; title?: string }) {
  return (
    <div title={title}>
      <div className="truncate">{a}</div>
      {b !== undefined && b !== "" && b !== null && <div className="truncate text-xs text-muted-foreground">{b}</div>}
    </div>
  );
}

export function saveXlsx(name: string, sheets: Record<string, Record<string, string | number>[]>) {
  const wb = XLSX.utils.book_new();
  for (const [s, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), s);
  XLSX.writeFile(wb, exportName(`${name}.xlsx`));
}

const PARTS: Record<string, string> = { plans: "计划", orders: "联盟订单", chat: "聊天" };

/** 同步时间：一处显示，悬停看各店；有店失败时变红。管理员可立即同步（分步跑，直到没有可做的） */
export function SyncStatus({ admin, onDone }: { admin: boolean; onDone: () => void }) {
  const [rows, setRows] = React.useState<SyncRow[] | null>(null);
  const [run, setRun] = React.useState("");
  const [err, setErr] = React.useState("");
  const load = React.useCallback(() => hub<{ rows: SyncRow[] }>("status").then((r) => setRows(r.rows)).catch(() => setRows(null)), []);
  React.useEffect(() => { void load(); }, [load]);

  async function sync() {
    setErr("");
    let fail = 0, left = 0;
    try {
      // 今天还没做完 → 接着做；都做完了才重新来一轮
      for (let i = 1; i <= 90; i++) {
        setRun(left ? `同步中 · 剩 ${left} 店` : "同步中");
        try {
          const r = await hub<{ idle?: boolean; left?: number }>("sync_step", { force: i === 1 && !todo.length });
          fail = 0;
          left = r.left ?? 0;
          await load();
          if (!left) break;
          if (r.idle) await new Promise((ok) => setTimeout(ok, 30_000)); // 剩下的店被上一步锁着，等锁放开
        } catch (e) {
          // 单步超时 / 断网不放弃，进度都在库里；连续 3 次才停
          if (++fail >= 3) throw e;
          await new Promise((ok) => setTimeout(ok, 10_000));
        }
      }
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setRun("");
    }
  }

  const at = (rows ?? []).map((r) => Object.values(r.ok_at ?? {}).sort()[0]).filter(Boolean).sort()[0];
  // 哪些店还有没读完的部分：不提示的话，聊天只读了几页也像是同步好了
  const today = sgDay(new Date().toISOString());
  const todo = (rows ?? []).filter((r) => r.day !== today || Object.keys(PARTS).some((k) => !r.done?.[k]));
  const never = (rows ?? []).filter((r) => Object.keys(PARTS).some((k) => !r.ok_at?.[k]));
  const bad = (rows ?? []).filter((r) => Object.keys(r.errors ?? {}).length);
  const tip = (rows ?? []).map((r) => `${r.site} ${Object.entries(r.ok_at ?? {}).map(([k, v]) => `${PARTS[k] ?? k} ${sgTime(v)}`).join(" · ") || "未同步"}${Object.keys(PARTS).filter((k) => !r.ok_at?.[k]).map((k) => ` · ${PARTS[k]}未读完`).join("")}${Object.entries(r.errors ?? {}).map(([k, v]) => `\n　${PARTS[k] ?? k}失败：${v}`).join("")}`).join("\n");
  return (
    <span className="ml-auto inline-flex items-center gap-2 text-sm">
      <span title={err || tip} className={cn("tabular-nums", bad.length || err ? "text-red-700" : never.length && !run ? "text-amber-700" : "text-muted-foreground")}>
        {run || (err ? `同步失败：${err.slice(0, 40)}` : rows === null ? "" : `${at ? `更新于 ${sgTime(at)}` : "未同步"}${never.length ? ` · ${never.length} 店没读完` : ""}${bad.length ? ` · ${bad.length} 店失败` : ""}`)}
      </span>
      <button type="button" disabled={!admin || !!run} title={admin ? undefined : "仅管理员"} onClick={() => void sync()}
        className="h-9 rounded-md border bg-background px-3 text-sm hover:bg-muted disabled:opacity-50">立即同步</button>
    </span>
  );
}
