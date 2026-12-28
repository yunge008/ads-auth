// 上传：浏览器解析并核对 → 传暂存 → 看差异、做选择 → 一次确认生效（要么全部成功，要么不变）
import * as React from "react";
import { FileUp, X } from "lucide-react";
import { toast } from "sonner";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { Help } from "@/components/reviews/shared";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Check, ParsedBatch } from "@/lib/sp-fin/types";
import type { StageResult } from "@/lib/sp-fin.server";
import { activateBatches, refreshDirty, sha256, spAction, stageBatch } from "@/lib/spFinApi";
import { cn } from "@/lib/utils";

type Head = Pick<ParsedBatch, "site" | "kind" | "key" | "checks" | "meta">;
type Item = {
  n: number; file: string; state: "wait" | "parse" | "send" | "ready" | "same" | "bad"; pct?: number; err?: string; head?: Head; res?: StageResult;
  /** 和这次上传的另一份重复的订单数 */ peers: { n: number; orders: number }[];
  /** 旧文件 id 或 p+同批序号 → 怎么处理 */ pick: Record<string, "replace" | "keep">;
  chain?: "in" | "off";
};
const nf = (v?: number, d = 0) => (v == null ? "-" : v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
const keyOf = (h: Head) => `${h.site}|${h.kind}|${h.key}`;
/** 还差什么才能确认；空 = 可以 */
function todo(x: Item, all: Item[]): string {
  if (x.state === "wait" || x.state === "parse" || x.state === "send") return "处理中";
  if (x.state !== "ready") return "";
  if (all.some((y) => y.n !== x.n && y.state === "ready" && keyOf(y.head!) === keyOf(x.head!))) return "同一站点同一日期有两份，移除一份";
  if (x.res!.overlap.some((o) => !x.pick[o.id]) || x.peers.some((p) => all.some((y) => y.n === p.n) && !x.pick[`p${p.n}`])) return "选重复订单怎么处理";
  return x.head!.meta.suspect && !x.chain ? "选进不进结算周期" : "";
}

export function UploadPanel({ onDone }: { onDone: () => void }) {
  const [items, setItems] = React.useState<Item[]>([]);
  const [step, setStep] = React.useState("");
  const [over, setOver] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null), seq = React.useRef(0), queue = React.useRef<{ n: number; f: File }[]>([]), running = React.useRef(false);
  /** 订单 → 这次上传里先出现的文件；只在内存里 */
  const ids = React.useRef(new Map<number, Set<string>>());
  const put = (n: number, p: Partial<Item>) => setItems((a) => a.map((x) => (x.n === n ? { ...x, ...p } : x)));

  const work = async () => {
    if (running.current) return;
    running.current = true;
    for (let j; (j = queue.current.shift()); ) {
      const { n, f } = j;
      try {
        put(n, { state: "parse" });
        await new Promise((r) => setTimeout(r, 30));
        const buf = await f.arrayBuffer(), hash = await sha256(buf), { parseSpFile } = await import("@/lib/sp-fin/parse");
        const p = parseSpFile(new Uint8Array(buf), f.name), head: Head = { site: p.site, kind: p.kind, key: p.key, checks: p.checks, meta: p.meta };
        if (p.checks.some((c) => c.block && !c.ok)) { put(n, { state: "bad", head, err: "核对不通过，不能生效" }); continue; }
        const peers: Item["peers"] = [];
        if (p.kind === "fin") {
          const mine = new Set(p.income!.map((x) => x.order_id));
          for (const [k, o] of ids.current) { let c = 0; for (const x of mine) if (o.has(x)) c++; if (c) peers.push({ n: k, orders: c }); }
          ids.current.set(n, mine);
        }
        put(n, { state: "send", head, peers, pct: 0 });
        const res = await stageBatch(p, hash, (pct) => put(n, { pct }));
        if (res === "same") { ids.current.delete(n); put(n, { state: "same" }); } else put(n, { state: "ready", res });
      } catch (e) { ids.current.delete(n); put(n, { state: "bad", err: (e as Error).message }); }
    }
    running.current = false;
  };
  const add = (files: FileList | null) => {
    const list = [...(files ?? [])].map((f) => ({ n: ++seq.current, f }));
    if (!list.length) return;
    setItems((a) => [...a, ...list.map(({ n, f }): Item => ({ n, file: f.name, state: "wait", peers: [], pick: {} }))]);
    queue.current.push(...list);
    void work();
  };
  const drop = (xs: Item[]) => {
    const id = xs.flatMap((x) => (x.res ? [x.res.id] : [])), gone = new Set(xs.map((x) => x.n));
    queue.current = queue.current.filter((q) => !gone.has(q.n));
    gone.forEach((n) => ids.current.delete(n));
    setItems((a) => a.filter((x) => !gone.has(x.n)));
    if (id.length) spAction("discard", { ids: id }).catch(() => { /* 没删掉的暂存一天后自动清 */ });
  };
  const ready = items.filter((x) => x.state === "ready"), blocked = items.some((x) => todo(x, items)), busy = !!step;
  const confirm = async () => {
    setStep("正在生效");
    try {
      const { dirty } = await activateBatches(ready.map((x) => x.res!.id), ready.flatMap((x) => x.res!.overlap.filter((o) => x.pick[o.id] === "replace").map((o) => o.id)), ready.filter((x) => x.chain === "off").map((x) => x.res!.id));
      ids.current.clear();
      setItems((a) => a.filter((x) => x.state === "bad"));
      toast.success(`${ready.length} 份文件已生效`);
      try { await refreshDirty(dirty, (i, n) => setStep(`重算 ${i + 1} / ${n} 个月`)); } catch (e) { toast.error(`重算中断：${(e as Error).message}，页面会接着算`); }
      onDone();
    } catch (e) { toast.error((e as Error).message); } finally { setStep(""); }
  };
  const pg = usePagedRows(items, { size: 15, padSingle: false });
  return (
    <div>
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) add(e.dataTransfer.files); }}
        className={cn("mb-3 flex flex-wrap items-center gap-2 rounded-md border border-dashed p-3", over && "border-primary bg-muted")}
      >
        <input ref={input} type="file" multiple accept=".xlsx,.zip" className="hidden" aria-label="选择财务表或订单表" onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
        <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => input.current?.click()}><FileUp className="mr-1 h-4 w-4" />财务表 / 订单表</Button>
        <Help label="上传说明" text={["财务表 xlsx、订单表 xlsx 或分卷 zip，可一次选多份，也可拖进来", "站点、拨款日、订单月都从文件内容识别", "覆盖键：财务表 = 站点 + 拨款日；订单表 = 站点 + 创建月", "姓名、电话、地址不读取、不上传"]} />
        <span role="status" className="text-xs tabular-nums text-muted-foreground">{step || (items.length ? `${ready.length} / ${items.length} 份可生效` : "")}</span>
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" className="h-8" disabled={busy || !items.length} onClick={() => drop(items)}>清空</Button>
          <Button size="sm" className="h-8" disabled={busy || blocked || !ready.length} onClick={confirm}>确认生效</Button>
        </div>
      </div>
      <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full min-w-max text-sm">
          <thead><tr className="border-b text-left">{["文件", "站点", "类型", "日期 / 月份", "订单", "金额（本币）", "核对", "处理", ""].map((h, i) => <th key={i} scope="col" className={cn("px-3 py-2 font-medium", (i === 4 || i === 5) && "text-right")}>{h || <span className="sr-only">操作</span>}</th>)}</tr></thead>
          <tbody>
            {pg.rows.map((x) => <ItemRow key={x.n} x={x} all={items} busy={busy} put={(p) => put(x.n, p)} onDrop={() => drop([x])} />)}
            {!items.length && <tr><td colSpan={9} className="py-10 text-center text-muted-foreground">没有待生效的文件</td></tr>}
            <PadRows n={pg.pad} cols={9} h={pg.padH} />
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} />
    </div>
  );
}

const oldMeta = (r?: StageResult) => r?.old?.meta as Partial<ParsedBatch["meta"]> | undefined;
function Delta({ now, old, d = 0 }: { now?: number; old?: number; d?: number }) {
  if (old == null || now == null) return null;
  const x = now - old;
  return <div className={cn("text-[11px]", Math.abs(x) > 0.005 ? "text-amber-600" : "text-muted-foreground")}>原 {nf(old, d)}{Math.abs(x) > 0.005 ? `（${x > 0 ? "+" : ""}${nf(x, d)}）` : ""}</div>;
}
function ItemRow({ x, all, busy, put, onDrop }: { x: Item; all: Item[]; busy: boolean; put: (p: Partial<Item>) => void; onDrop: () => void }) {
  const h = x.head, fin = h?.kind === "fin", old = oldMeta(x.res), wait = todo(x, all);
  const fails = (h?.checks ?? []).filter((c: Check) => !c.ok), notes = h?.meta.notes ?? [];
  const pick = (k: string, v: string) => put({ pick: { ...x.pick, [k]: v as "replace" | "keep" } });
  return (
    <tr data-row className="border-b align-top hover:bg-muted/40">
      <td className="max-w-[240px] break-all px-3 py-1.5">{x.file}</td>
      <td className="px-3 py-1.5">{h?.site}</td><td className="px-3 py-1.5">{h && (fin ? "财务表" : "订单表")}</td><td className="px-3 py-1.5 tabular-nums">{h?.key}</td>
      <td className="px-3 py-1.5 text-right tabular-nums">{h && nf(h.meta.orders)}<Delta now={h?.meta.orders} old={old?.orders} /></td>
      <td className="px-3 py-1.5 text-right tabular-nums">{h && nf(fin ? h.meta.summary!.payout : h.meta.v, 2)}<Delta now={fin ? h?.meta.summary?.payout : h?.meta.v} old={fin ? old?.summary?.payout : old?.v} d={2} /></td>
      <td className="max-w-[300px] px-3 py-1.5 text-xs">
        {h && !fails.length && <span className="text-emerald-600">{h.checks.length} 项通过</span>}
        {fails.map((c) => <div key={c.key} className={c.block ? "text-destructive" : "text-amber-600"}>{c.label}：{c.detail}</div>)}
        {notes.map((t) => <div key={t} className="text-muted-foreground">{t}</div>)}
        {!!h?.meta.unpaid && <div className="text-muted-foreground">没付款 {nf(h.meta.unpaid)} 单不计入</div>}
      </td>
      <td className="max-w-[320px] px-3 py-1.5 text-xs">
        {x.err && <div role="alert" className="text-destructive">{x.err}</div>}
        {x.state === "wait" && "等待"}{x.state === "parse" && "解析中"}{x.state === "send" && `传输 ${Math.round((x.pct ?? 0) * 100)}%`}{x.state === "same" && "和现用版本相同，不用更新"}
        {x.state === "ready" && <div className="space-y-1">
          <div>{x.res!.old ? "替换现用版本" : "新增"}</div>
          {x.res!.overlap.map((o) => <Choice key={o.id} text={`和 ${o.key} 的文件有 ${nf(o.orders)} 单重复`} value={x.pick[o.id]} disabled={busy} onChange={(v) => pick(String(o.id), v)} options={[["replace", "撤下旧文件"], ["keep", "两份都算"]]} />)}
          {x.peers.map((p) => { const y = all.find((i) => i.n === p.n); return y && <Choice key={p.n} text={`和这次的 ${y.file} 有 ${nf(p.orders)} 单重复`} value={x.pick[`p${p.n}`]} disabled={busy} onChange={(v) => pick(`p${p.n}`, v)} options={[["keep", "两份都算"]]} />; })}
          {h!.meta.suspect && <Choice text="订单很早，疑似专项拨款" value={x.chain} disabled={busy} onChange={(v) => put({ chain: v as "in" | "off" })} options={[["in", "进结算周期"], ["off", "不进结算周期"]]} />}
          {wait && <div className="text-amber-600">{wait}</div>}
        </div>}
      </td>
      <td className="px-2 py-1"><Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`移除 ${x.file}`} disabled={busy || x.state === "parse" || x.state === "send"} onClick={onDrop}><X className="h-4 w-4" /></Button></td>
    </tr>
  );
}
function Choice({ text, value, onChange, options, disabled }: { text: string; value?: string; onChange: (v: string) => void; options: [string, string][]; disabled: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2"><span>{text}</span>
      <Select value={value ?? ""} onValueChange={onChange} disabled={disabled}><SelectTrigger className="h-7 w-32 shrink-0 text-xs" aria-label={text}><SelectValue placeholder="选择" /></SelectTrigger><SelectContent>{options.map(([v, t]) => <SelectItem key={v} value={v}>{t}</SelectItem>)}</SelectContent></Select>
    </div>
  );
}
