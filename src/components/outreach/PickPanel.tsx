import * as React from "react";
import * as XLSX from "xlsx";
import { Download, Plus, Search, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PageLoading } from "@/components/Loading";
import { PadRows, PagerBar } from "@/components/PagedTable";
import { Help, SEL } from "@/components/outreach/HubParts";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { exportName } from "@/lib/exportName";
import { decodeCsv, parseCsv } from "@/lib/creator360";
import { parseFastmoss, type FmParsed } from "@/lib/fastmoss";
import { pk, renderMessage, sgTime, type Cond, type Meta, type PickRes, type Reason } from "@/lib/packages";

const REASON: Record<Reason, string> = { own: "归属他人", lock: "任务包中", reply: "已回复", cool: "冷却中" };
const MSG_KEY = "outreach_pkg_message";
const CHUNK = 1000;
type Filter = { site: string; bd: string; q: string; conds: Cond[]; sort: string; asc: boolean; only: boolean };

/** 达人筛选：FastMoss 达人库 → 条件筛选 → 生成任务包 / 导出（负责人 12-30） */
export function PickPanel({ onCreated }: { onCreated: () => void }) {
  const [meta, setMeta] = React.useState<Meta | null>(null);
  const [draft, setDraft] = React.useState<Filter>({ site: "", bd: "", q: "", conds: [], sort: "", asc: false, only: true });
  const [f, setF] = React.useState<Filter | null>(null);
  const [page, setPage] = React.useState(0);
  const [res, setRes] = React.useState<PickRes | null>(null);
  const [skip, setSkip] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState("正在刷新数据，请稍后…");
  const [err, setErr] = React.useState("");
  const [making, setMaking] = React.useState(false);
  const [imp, setImp] = React.useState(false);
  const { wrapRef, pageSize, rowHeight } = useFitPageSize({ fallbackRow: 37 });
  const seq = React.useRef(0);

  const loadMeta = React.useCallback(async (keep?: Filter) => {
    setBusy("正在刷新数据，请稍后…"); setErr("");
    try {
      const m = await pk<Meta>("meta");
      setMeta(m);
      const has = (r: string) => m.regions.some((x) => x.region === r && x.rows);
      const site = keep?.site || (m.sites.find((s) => has(s.region)) ?? m.sites[0])?.site || "";
      const next = { site, bd: keep?.bd || m.me, q: "", conds: [], sort: "", asc: false, only: true };
      setDraft(next);
      if (site) setF(next); else setBusy("");
    } catch (e) { setErr((e as Error).message); setBusy(""); }
  }, []);
  React.useEffect(() => { void loadMeta(); }, [loadMeta]);

  const load = React.useCallback(async () => {
    if (!f) return;
    const me = ++seq.current;
    setBusy("正在刷新数据，请稍后…"); setErr("");
    try {
      const r = await pk<PickRes>("pick", { ...f, offset: page * pageSize, limit: pageSize });
      if (me !== seq.current) return;
      setRes((o) => ({ ...r, warn: page ? o?.warn ?? null : r.warn }));
    } catch (e) { if (me === seq.current) setErr((e as Error).message); } finally { if (me === seq.current) setBusy(""); }
  }, [f, page, pageSize]);
  React.useEffect(() => { void load(); }, [load]);

  const site = meta?.sites.find((s) => s.site === draft.site);
  const region = meta?.regions.find((r) => r.region === site?.region);
  const cols = region?.cols ?? [];
  const apply = (p: Partial<Filter> = {}) => { const n = { ...draft, ...p }; setDraft(n); setF({ ...n, conds: n.conds.filter((c) => c.v.trim()) }); setPage(0); setSkip(new Set()); };
  // 表格里显示的列：筛选用到的列 + 排序列 + 前几列，最多 6 列
  const shown = React.useMemo(() => {
    const used = [...(f?.conds.map((c) => c.k) ?? []), f?.sort ?? ""];
    const pri = [...used.map((k) => cols.find((c) => c.k === k)), ...cols.filter((c) => c.type === "n" && /粉丝|销售|GMV|销量|成交|follower|sales|revenue/i.test(c.name)), ...cols];
    return [...new Set(pri.filter(Boolean))].slice(0, 6) as typeof cols;
  }, [f, cols]);
  const count = f?.only ? res?.free ?? 0 : res?.total ?? 0;
  const pages = Math.max(1, Math.ceil(count / pageSize));
  const free = Math.max(0, (res?.free ?? 0) - skip.size);

  async function exportList() {
    if (!f) return;
    setBusy("导出中…");
    try {
      const rows = (await pk<PickRes>("pick", { ...f, only: true, offset: 0, limit: 5000 })).rows.filter((r) => !skip.has(r.handle));
      const msg = localStorage.getItem(MSG_KEY) ?? "";
      const ws = XLSX.utils.json_to_sheet(rows.map((r) => ({ 达人ID: r.handle, 昵称: r.nickname, 话术: msg ? renderMessage(msg, r.handle, r.nickname) : "", ...Object.fromEntries(cols.map((c) => [c.name, r.d[c.k] ?? ""])) })));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "发送达人名单");
      XLSX.writeFile(wb, exportName(`达人名单_${f.site}_${new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)}.xlsx`));
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(""); }
  }

  const setCond = (i: number, p: Partial<Cond>) => setDraft((d) => ({ ...d, conds: d.conds.map((c, k) => (k === i ? { ...c, ...p } : c)) }));
  const fmt = (v: string | number | undefined) => (typeof v === "number" ? v.toLocaleString("en-US") : v ?? "");
  const status = (r: PickRes["rows"][number]) => r.reason === "own" ? `归属 ${r.owner}` : r.reason === "lock" ? `${r.lock_bd} 的任务包` : r.reason === "reply" ? "已回复" : r.reason === "cool" ? `${sgTime(r.last_out!)} 联系过` : "";

  return (
    <div className="space-y-3">
      <PageLoading show={!!busy} text={busy} error={err} onRetry={() => void (meta ? load() : loadMeta())} />
      <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); apply(); }}>
        <select aria-label="站点" className={SEL} value={draft.site} onChange={(e) => apply({ site: e.target.value, conds: [], sort: "" })}>
          {meta?.sites.map((s) => <option key={s.site}>{s.site}</option>)}
        </select>
        {meta?.can_assign && (
          <select aria-label="发给哪个 BD" className={SEL} value={draft.bd} onChange={(e) => apply({ bd: e.target.value })}>
            {meta.bds.map((b) => <option key={b}>{b}</option>)}
          </select>
        )}
        <Input aria-label="达人" placeholder="达人" className="h-9 w-36" value={draft.q} onChange={(e) => setDraft({ ...draft, q: e.target.value })} />
        {draft.conds.map((c, i) => {
          const col = cols.find((x) => x.k === c.k);
          return (
            <span key={i} className="inline-flex items-center rounded-md border">
              <select aria-label="条件列" className="h-9 max-w-40 bg-background px-2 text-sm" value={c.k} onChange={(e) => { const t = cols.find((x) => x.k === e.target.value)?.type; setCond(i, { k: e.target.value, op: t === "n" ? "ge" : "has", v: "" }); }}>
                {cols.map((x) => <option key={x.k} value={x.k}>{x.name}</option>)}
              </select>
              {col?.type === "n"
                ? <select aria-label="比较" className="h-9 bg-background px-1 text-sm" value={c.op} onChange={(e) => setCond(i, { op: e.target.value as Cond["op"] })}><option value="ge">≥</option><option value="le">≤</option></select>
                : <span className="px-1 text-sm">含</span>}
              <Input aria-label="条件值" inputMode={col?.type === "n" ? "decimal" : "text"} className="h-9 w-24 border-0" value={c.v} onChange={(e) => setCond(i, { v: e.target.value })} />
              <button type="button" aria-label="去掉条件" className="px-2 text-muted-foreground hover:text-foreground" onClick={() => setDraft((d) => ({ ...d, conds: d.conds.filter((_, k) => k !== i) }))}><X className="h-3.5 w-3.5" /></button>
            </span>
          );
        })}
        <Button type="button" size="sm" variant="outline" className="h-9" disabled={!cols.length} onClick={() => { const c = cols.find((x) => x.type === "n") ?? cols[0]; setDraft((d) => ({ ...d, conds: [...d.conds, { k: c.k, op: c.type === "n" ? "ge" : "has", v: "" }] })); }}><Plus className="mr-1 h-4 w-4" />条件</Button>
        <select aria-label="排序" className={SEL} value={draft.sort ? `${draft.asc ? "-" : ""}${draft.sort}` : ""} onChange={(e) => apply({ sort: e.target.value.replace(/^-/, ""), asc: e.target.value.startsWith("-") })}>
          <option value="">按用户名</option>
          {cols.filter((c) => c.type === "n").flatMap((c) => [<option key={c.k} value={c.k}>{c.name} ↓</option>, <option key={`-${c.k}`} value={`-${c.k}`}>{c.name} ↑</option>])}
        </select>
        <Button type="submit" size="sm" className="h-9" aria-label="筛选"><Search className="h-4 w-4" /></Button>
        <label className="inline-flex items-center gap-1.5 text-sm"><Checkbox checked={draft.only} onCheckedChange={(v) => apply({ only: !!v })} />只看可发</label>
        <span className="ml-auto inline-flex items-center gap-2">
          <Button type="button" size="sm" variant="outline" className="h-9" disabled={!meta?.can_import} title={meta?.can_import ? undefined : "仅管理员可导入"} onClick={() => setImp(true)}><Upload className="mr-1 h-4 w-4" />导入</Button>
          <Button type="button" size="sm" variant="outline" className="h-9" aria-label="导出" disabled={!free} onClick={() => void exportList()}><Download className="h-4 w-4" /></Button>
          <Button type="button" size="sm" className="h-9" disabled={!free} onClick={() => setMaking(true)}>生成任务包</Button>
        </span>
      </form>

      {res && f && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm tabular-nums">
          <span>符合 <b>{res.total.toLocaleString("en-US")}</b></span>
          {(Object.keys(REASON) as Reason[]).map((k) => <span key={k} className="text-muted-foreground">{REASON[k]} −{(res.counts[k] ?? 0).toLocaleString("en-US")}</span>)}
          {skip.size > 0 && <span className="text-muted-foreground">手动去掉 −{skip.size}</span>}
          <span>可发 <b className="text-emerald-700">{free.toLocaleString("en-US")}</b></span>
          <Help text={[
            "归属他人 = 归属人现在仍负责本站点，且在 90 天保护期内",
            "归属人已离岗 / 保护期已过 → 可发，不剔除",
            "任务包中 = 已在本站点未结束的任务包里",
            "已回复 = 最后一条消息是达人发的",
            `冷却中 = 本站点 ${site?.days ?? 14} 天内联系过（群发 + 每日聊天同步）`,
            "PH 与 PH2 分开算",
            "导出最多 5,000 人，不锁定；话术列 = 上次填的默认话术",
          ]} />
          {region?.imported_at && <span className="ml-auto text-xs text-muted-foreground" title={region.file_name ?? ""}>达人库 {region.region} {region.rows?.toLocaleString("en-US")} 人 · {sgTime(region.imported_at)}</span>}
          {res.warn && <span role="alert" className="text-destructive">{res.warn}</span>}
        </div>
      )}

      <div ref={wrapRef} className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left"><tr>
            <th className="w-8 p-2"><span className="sr-only">选中</span></th><th className="p-2 font-medium">达人</th><th className="p-2 font-medium">昵称</th>
            {shown.map((c) => <th key={c.k} className={`p-2 font-medium ${c.type === "n" ? "text-right" : ""}`}>{c.name}</th>)}
            <th className="p-2 font-medium">归属</th>{!f?.only && <th className="p-2 font-medium">不可发</th>}
          </tr></thead>
          <tbody>
            {res?.rows.map((r) => (
              <tr key={r.handle} data-row className={`border-t ${r.reason ? "text-muted-foreground" : ""}`}>
                <td className="p-2"><Checkbox aria-label={`发给 ${r.handle}`} disabled={!!r.reason} checked={!r.reason && !skip.has(r.handle)} onCheckedChange={(v) => setSkip((s) => { const n = new Set(s); if (v) n.delete(r.handle); else n.add(r.handle); return n; })} /></td>
                <td className="p-2 whitespace-nowrap">{r.handle}</td>
                <td className="max-w-40 truncate p-2" title={r.nickname}>{r.nickname}</td>
                {shown.map((c) => <td key={c.k} title={c.type === "t" ? String(r.d[c.k] ?? "") : undefined} className={`max-w-48 truncate p-2 ${c.type === "n" ? "text-right tabular-nums" : ""}`}>{fmt(r.d[c.k])}</td>)}
                <td className="whitespace-nowrap p-2">{r.owner}</td>
                {!f?.only && <td className="whitespace-nowrap p-2">{status(r)}</td>}
              </tr>
            ))}
            {res && !res.rows.length && <tr><td colSpan={shown.length + (f?.only ? 4 : 5)} className="p-6 text-center text-muted-foreground">{region?.rows ? "没有符合的达人" : `还没有导入 ${site?.region ?? ""} 的达人表`}</td></tr>}
            {meta && !meta.sites.length && <tr><td colSpan={5} className="p-6 text-center text-muted-foreground">你现在没有负责的站点</td></tr>}
            {res && <PadRows n={pageSize - Math.max(1, res.rows.length)} cols={shown.length + (f?.only ? 4 : 5)} h={rowHeight} className="border-t" />}
          </tbody>
        </table>
      </div>
      <PagerBar page={page} pages={pages} onPage={setPage} info={`共 ${count.toLocaleString("en-US")} 人`} />

      {making && f && meta && <CreateDialog f={f} free={free} skip={[...skip]} sample={res?.rows.find((r) => !r.reason && !skip.has(r.handle)) ?? null} onClose={() => setMaking(false)}
        onDone={() => { setMaking(false); setSkip(new Set()); setPage(0); void load(); onCreated(); }} />}
      {imp && meta && <ImportDialog regions={meta.all_regions} onClose={() => setImp(false)} onDone={() => { setImp(false); setPage(0); void loadMeta(draft); }} />}
    </div>
  );
}

function CreateDialog({ f, free, skip, sample, onClose, onDone }: { f: Filter; free: number; skip: string[]; sample: { handle: string; nickname: string } | null; onClose: () => void; onDone: () => void }) {
  const max = Math.min(500, free);
  const [n, setN] = React.useState(String(max));
  const [name, setName] = React.useState(`${f.site} ${new Date(Date.now() + 8 * 3600e3).toISOString().slice(5, 10)}`);
  const [msg, setMsg] = React.useState(() => localStorage.getItem(MSG_KEY) ?? "");
  const [busy, setBusy] = React.useState(false);
  const box = React.useRef<HTMLTextAreaElement>(null);
  const num = Number(n), ok = Number.isInteger(num) && num >= 1 && num <= max && name.trim() && msg.trim();
  function insert(t: string) {
    const el = box.current, a = el?.selectionStart ?? msg.length, b = el?.selectionEnd ?? a;
    setMsg(msg.slice(0, a) + t + msg.slice(b));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(a + t.length, a + t.length); });
  }
  async function save() {
    setBusy(true);
    try {
      localStorage.setItem(MSG_KEY, msg);
      const r = await pk<{ total: number }>("pkg_create", { ...f, n: num, skip, name, message: msg });
      toast.success(`已生成任务包，${r.total} 人已锁定给 ${f.bd}`);
      onDone();
    } catch (e) { toast.error((e as Error).message); setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-3xl" aria-describedby={undefined}>
        <DialogHeader><DialogTitle className="flex items-center gap-2">生成任务包 · {f.site} · {f.bd} <Help text={[
          "按当前排序取前 N 个可发的达人",
          "生成后锁定 24 小时，没领取自动放开",
          "领取后 24 小时没有新进展也放开剩下的人",
          "每个 BD 最多 2 个未使用的任务包 · 每包最多 500 人",
          "话术原样发送：换行、空行、表情不改动",
          "没有昵称的达人，{昵称} 用用户名代替",
        ]} /></DialogTitle></DialogHeader>
        <div className="flex gap-2">
          <Input aria-label="任务名" placeholder="任务名" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          <div className="flex items-center gap-1.5 whitespace-nowrap text-sm"><Input aria-label="人数" type="number" min={1} max={max} className="w-24 text-right" value={n} onChange={(e) => setN(e.target.value)} />/ {max} 人</div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <div className="flex h-7 items-center gap-1.5 text-sm">默认话术
              {["{昵称}", "{达人ID}"].map((t) => <button key={t} type="button" className="rounded border px-1.5 text-xs hover:bg-muted" onClick={() => insert(t)}>{t}</button>)}
            </div>
            <Textarea ref={box} aria-label="默认话术" className="h-72 resize-none" maxLength={2000} value={msg} onChange={(e) => setMsg(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <div className="flex h-7 items-center text-sm">预览{sample ? ` · ${sample.handle}` : ""}</div>
            <div aria-label="话术预览" className="h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/30 px-3 py-2 text-sm">{renderMessage(msg, sample?.handle ?? "creator", sample?.nickname ?? "")}</div>
          </div>
        </div>
        <DialogFooter><Button disabled={!ok || busy} onClick={() => void save()}>{busy ? "生成中…" : "生成"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImportDialog({ regions, onClose, onDone }: { regions: string[]; onClose: () => void; onDone: () => void }) {
  const [table, setTable] = React.useState<unknown[][] | null>(null);
  const [file, setFile] = React.useState("");
  const [region, setRegion] = React.useState("");
  const [p, setP] = React.useState<FmParsed | null>(null);
  const [busy, setBusy] = React.useState("");
  const [err, setErr] = React.useState("");
  const parse = (t: unknown[][], r: string | null) => {
    setErr("");
    try { const x = parseFastmoss(t, r); setP(x); return x; } catch (e) { setP(null); setErr((e as Error).message); return null; }
  };
  async function onFile(f: File) {
    setBusy("读取文件…"); setErr("");
    try {
      const buf = await f.arrayBuffer();
      let t: unknown[][];
      if (/\.csv$/i.test(f.name)) t = parseCsv(decodeCsv(buf));
      else { const wb = XLSX.read(buf); t = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: "" }); }
      setTable(t); setFile(f.name);
      const x = parse(t, null);
      setRegion(x?.region && regions.includes(x.region) ? x.region : "");
    } catch (e) { setErr((e as Error).message); } finally { setBusy(""); }
  }
  async function save() {
    if (!p || !region) return;
    let written = 0;
    try {
      for (let i = 0; i < p.rows.length; i += CHUNK) {
        setBusy(`导入 ${Math.min(i + CHUNK, p.rows.length).toLocaleString("en-US")} / ${p.rows.length.toLocaleString("en-US")}`);
        written += (await pk<{ written: number }>("import", { region, file, cols: p.cols, rows: p.rows.slice(i, i + CHUNK), last: i + CHUNK >= p.rows.length })).written;
      }
      toast.success(`${region} 已导入 ${written.toLocaleString("en-US")} 人`);
      onDone();
    } catch (e) { setErr(`${(e as Error).message}（已写入 ${written.toLocaleString("en-US")} 人，重新导入会接着覆盖）`); setBusy(""); }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-xl" aria-describedby={undefined}>
        <DialogHeader><DialogTitle className="flex items-center gap-2">导入 FastMoss 达人表 <Help text={[
          "一个文件 = 一个地区；PH 表同时供 PH、PH2，MX 表供三个墨西哥站点",
          "必须有「达人ID」列，其余列都会保留，可拿来筛选",
          "再次导入：同一达人更新，不在新表里的保留",
          "空列、链接列不存",
        ]} /></DialogTitle></DialogHeader>
        <Input type="file" aria-label="FastMoss 达人表" accept=".xlsx,.xls,.csv" disabled={!!busy} onChange={(e) => { const x = e.target.files?.[0]; if (x) void onFile(x); }} />
        {table && (
          <select aria-label="地区" className={SEL} value={region} disabled={!!busy} onChange={(e) => { setRegion(e.target.value); parse(table, e.target.value || null); }}>
            <option value="">选地区</option>{regions.map((r) => <option key={r}>{r}</option>)}
          </select>
        )}
        {p && (
          <div className="space-y-2 text-sm">
            <p className="tabular-nums">源表 {p.source.toLocaleString("en-US")} 行 → 导入 <b>{p.rows.length.toLocaleString("en-US")}</b> 人 · 重复 {p.duplicate} · 其他地区 {p.otherRegion} · 用户名无效 {p.badHandles.length}</p>
            <div className="flex max-h-40 flex-wrap gap-1 overflow-auto">{p.cols.map((c) => <span key={c.name} className="rounded bg-muted px-1.5 py-0.5 text-xs">{c.name}{c.type === "n" ? " #" : ""}</span>)}</div>
          </div>
        )}
        {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
        <DialogFooter><Button disabled={!p || !region || !!busy} onClick={() => void save()}>{busy || "导入"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
