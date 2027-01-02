import * as React from "react";
import * as XLSX from "xlsx";
import { HelpCircle, Download, Search } from "lucide-react";
import { DateRangePicker } from "@/components/DateRangePicker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { invokeFn } from "@/lib/api";
import { exportName } from "@/lib/exportName";
import { PageLoading } from "@/components/Loading";
import { CooldownSettings } from "@/components/outreach/CooldownSettings";
import { HubTable, Select, Two, type Col } from "@/components/outreach/HubParts";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";

/** creator-tags 未部署时线上返回 404 NOT_FOUND，换成能看懂的提示 */
const fnErr = (e: unknown) => /NOT_FOUND|404/.test((e as Error).message) ? "后台函数 creator-tags 尚未部署（待 Lovable 部署）" : (e as Error).message;

type Touch = {
  site: string; site_pool: string; shop_id: string | null; username: string | null; bd: string; kind: string; source: string;
  touched_at: string; touch_date: string; content: string | null; result: "sent" | "failed" | "blocked"; reason: string | null; label?: string | null;
};
type Res = { rows: Touch[]; sites: string[]; capped: boolean; own_only?: boolean; last_sync?: { at: string; error?: string; ok_at?: string | null } | null; live_error?: string };

const RESULT: Record<Touch["result"], string> = { sent: "已发", blocked: "跳过", failed: "失败" };
const RESULT_CLS: Record<Touch["result"], string> = { sent: "text-emerald-700", blocked: "text-muted-foreground", failed: "text-red-600" };
const sgDay = (offset = 0) => new Date(Date.now() + 8 * 3600e3 - offset * 864e5).toISOString().slice(0, 10);
const sgTime = (iso: string) => new Date(new Date(iso).getTime() + 8 * 3600e3).toISOString().slice(5, 16).replace("T", " ");

function Help({ text }: { text: string[] }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label="说明" className="text-muted-foreground hover:text-foreground"><HelpCircle className="h-4 w-4" /></button>
      </PopoverTrigger>
      <PopoverContent className="text-xs w-72"><ul className="list-disc pl-4 space-y-1">{text.map((t) => <li key={t}>{t}</li>)}</ul></PopoverContent>
    </Popover>
  );
}

/** 群发记录 + 站点冷却天数设置（负责人 12-30） */
export function TouchesPanel() {
  const [view, setView] = React.useState<"list" | "dup" | "set">("list");
  return (
    <div className="space-y-3">
      <div className="flex gap-1">{([["list", "记录"], ["dup", "重叠"], ["set", "设置"]] as const).map(([k, t]) => (
        <Button key={k} size="sm" variant={view === k ? "default" : "outline"} aria-pressed={view === k} className="h-9" onClick={() => setView(k)}>{t}</Button>
      ))}</div>
      {view === "list" ? <TouchList /> : view === "dup" ? <OverlapList /> : <CooldownSettings />}
    </div>
  );
}

/** 只读。站长 / 管理员看全部；一般用户看自己发的 */
function TouchList() {
  const [from, setFrom] = React.useState(sgDay(6));
  const [to, setTo] = React.useState(sgDay());
  const [site, setSite] = React.useState("");
  const [bd, setBd] = React.useState("");
  const [result, setResult] = React.useState("");
  const [handle, setHandle] = React.useState("");
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [res, setRes] = React.useState<Res | null>(null);
  const [open, setOpen] = React.useState<number | null>(null);

  async function load() {
    setBusy(true);
    setErr("");
    try {
      setRes(await invokeFn<Res>("creator-tags", {
        action: "touch_list", from, to,
        ...(site ? { site } : {}), ...(bd ? { bd } : {}), ...(result ? { result } : {}), ...(handle.trim() ? { handle: handle.trim() } : {}),
      }, { timeout: 60_000 }));
    } catch (e) {
      setErr(fnErr(e));
    } finally {
      setBusy(false);
    }
  }
  React.useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = React.useMemo(() => res?.rows ?? [], [res]);
  // 分页（全站规范 12-19 / 12-24）：原为最多 2,000 行整表滚动
  const pg = usePagedRows(rows, { fallbackRow: 37, reset: [rows] });
  const sites = res?.sites ?? [];
  const bds = [...new Set(rows.map((r) => r.bd))].sort();
  const sum = (k: Touch["result"]) => rows.filter((r) => r.result === k).length;

  function exportXlsx() {
    const ws = XLSX.utils.json_to_sheet(rows.map((r) => ({
      时间: sgTime(r.touched_at), 站点: r.site, BD: r.bd, 达人: r.username ?? "", 群发标签: r.label ?? "", 结果: RESULT[r.result],
      原因: r.reason ?? "", 话术: r.content ?? "", 来源: r.source === "plugin" ? "插件" : "系统",
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "群发记录");
    XLSX.writeFile(wb, exportName(`群发记录_${from}_${to}.xlsx`));
  }

  const sel = "h-9 rounded-md border bg-background px-2 text-sm";
  return (
    <div className="space-y-3">
      <PageLoading show={busy} error={err} onRetry={() => void load()} />
      <div className="flex flex-wrap items-center gap-2">
        <DateRangePicker className="h-9" start={from} end={to} onChange={(s, e) => { setFrom(s); setTo(e); }} />
        <select aria-label="站点" className={sel} value={site} onChange={(e) => setSite(e.target.value)}>
          <option value="">全部站点</option>{sites.map((s) => <option key={s}>{s}</option>)}
        </select>
        <select aria-label="BD" className={sel} value={bd} onChange={(e) => setBd(e.target.value)}>
          <option value="">全部 BD</option>{bds.map((s) => <option key={s}>{s}</option>)}
        </select>
        <select aria-label="结果" className={sel} value={result} onChange={(e) => setResult(e.target.value)}>
          <option value="">全部结果</option>{Object.entries(RESULT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <Input aria-label="达人用户名" placeholder="达人" value={handle} onChange={(e) => setHandle(e.target.value)} className="w-40"
          onKeyDown={(e) => { if (e.key === "Enter") void load(); }} />
        <Button size="sm" onClick={() => void load()} disabled={busy} aria-label="查询"><Search className="h-4 w-4" /></Button>
        <Button size="sm" variant="outline" onClick={exportXlsx} disabled={!rows.length} aria-label="导出"><Download className="h-4 w-4" /></Button>
        <Help text={[
          "来源 = 插件群发（登录本系统后）· 发完即可查到",
          "已发 = 发送成功，存话术全文；跳过 / 失败存原因",
          "群发标签 = 插件面板里填的 · 没填用任务包名 / Excel 文件名",
          "跳过含：保护期内 · 冷却期内 · 达人有回复 · 勿扰达人",
          "一般用户只看自己发的 · 站长 / 管理员看全部",
          "日期 = 新加坡自然日 · 单次最多 2,000 行",
        ]} />
        {res && (
          <span className="text-sm text-muted-foreground ml-auto tabular-nums">
            已发 {sum("sent")} · 跳过 {sum("blocked")} · 失败 {sum("failed")}{res.capped ? " · 已截到 2,000 行" : ""}
          </span>
        )}
      </div>
      {res?.live_error && <p role="alert" className="text-sm text-red-600">今天的记录没读到：{res.live_error}</p>}
      {res?.last_sync?.error && <p role="alert" className="text-sm text-red-600">标签和保护期没更新，插件在用 {res.last_sync.ok_at ? sgTime(res.last_sync.ok_at) : "更早"} 的数据：{res.last_sync.error}</p>}
      <div ref={pg.wrapRef} className="overflow-x-auto border rounded-md">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left">
            <tr><th className="p-2">时间</th><th className="p-2">站点</th><th className="p-2">BD</th><th className="p-2">达人</th><th className="p-2">群发标签</th><th className="p-2">结果</th><th className="p-2">话术 / 原因</th></tr>
          </thead>
          <tbody>
            {pg.rows.map((r, j) => { const i = pg.offset + j; return (
              <tr key={i} data-row className="border-t align-top">
                <td className="p-2 whitespace-nowrap tabular-nums">{sgTime(r.touched_at)}</td>
                <td className="p-2">{r.site}</td>
                <td className="p-2 whitespace-nowrap">{r.bd}</td>
                <td className="p-2">{r.username}</td>
                <td className="p-2 max-w-48 truncate" title={r.label ?? undefined}>{r.label}</td>
                <td className={`p-2 whitespace-nowrap ${RESULT_CLS[r.result]}`}>{RESULT[r.result]}</td>
                <td className="p-2 max-w-xl">
                  <button type="button" className={`text-left ${open === i ? "whitespace-pre-wrap" : "line-clamp-1"}`}
                    aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
                    {r.result === "sent" ? r.content : r.reason}
                  </button>
                </td>
              </tr>
            ); })}
            {!rows.length && <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">{busy ? "" : res ? "无记录" : "读取失败"}</td></tr>}
            {open === null && <PadRows n={pg.pad} cols={7} h={pg.padH} className="border-t" />}
          </tbody>
        </table>
      </div>
      <PagerBar {...pg.nav} info={`共 ${rows.length.toLocaleString("en-US")} 行`} />
    </div>
  );
}

type Overlap = { shop_id: string; site: string; handle: string; bds: number; last: string; list: [bd: string, at: string, content: string | null][] };

/** 站点内重叠（1230.854）：同一店铺同一达人，冷却天数内被 2 个以上 BD 成功联系 */
function OverlapList() {
  const [from, setFrom] = React.useState(sgDay(29));
  const [to, setTo] = React.useState(sgDay());
  const [site, setSite] = React.useState("");
  const [busy, setBusy] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [res, setRes] = React.useState<{ rows: Overlap[]; sites: string[] } | null>(null);
  const seq = React.useRef(0);
  const load = React.useCallback(async () => {
    const me = ++seq.current;
    setBusy(true); setErr("");
    try {
      const r = await invokeFn<{ rows: Overlap[]; sites: string[] }>("creator-tags", { action: "touch_overlap", from, to, ...(site ? { site } : {}) }, { timeout: 60_000 });
      if (me === seq.current) setRes(r);
    } catch (e) { if (me === seq.current) setErr(fnErr(e)); } finally { if (me === seq.current) setBusy(false); }
  }, [from, to, site]);
  React.useEffect(() => { void load(); }, [load]);
  const rows = res?.rows ?? [];
  const cols: Col<Overlap>[] = [
    { k: "site", title: "站点", w: "6rem", sort: (r) => r.site, cell: (r) => r.site },
    { k: "h", title: "达人", w: "14rem", cell: (r) => <span title={r.handle}>{r.handle}</span> },
    { k: "n", title: "BD 数", w: "6rem", right: true, sort: (r) => r.bds, cell: (r) => r.bds },
    { k: "seq", title: "先后", cell: (r) => r.list.map(([b, at]) => `${b} ${sgTime(at)}`).join(" → ") },
    { k: "last", title: "最近", w: "8rem", sort: (r) => r.last, cell: (r) => sgTime(r.last) },
  ];
  return (
    <div className="space-y-3">
      <PageLoading show={busy} error={err} onRetry={() => void load()} />
      <div className="flex flex-wrap items-center gap-2">
        <DateRangePicker className="h-9" start={from} end={to} onChange={(s, e) => { setFrom(s); setTo(e); }} />
        <Select label="站点" value={site} onChange={setSite} options={res?.sites ?? []} all="全部站点" />
        <Button size="sm" variant="outline" aria-label="导出" disabled={!rows.length} onClick={() => {
          const ws = XLSX.utils.json_to_sheet(rows.flatMap((r) => r.list.map(([bd, at, content]) => ({ 站点: r.site, 达人: r.handle, BD: bd, 时间: sgTime(at), 话术: content ?? "" }))));
          const wb = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(wb, ws, "重叠");
          XLSX.writeFile(wb, exportName(`群发重叠_${from}_${to}.xlsx`));
        }}><Download className="h-4 w-4" /></Button>
        <Help text={[
          "重叠 = 同一站点、同一达人，在冷却天数内被 2 个以上 BD 发送成功",
          "PH 与 PH2 分开算，互不算重叠",
          "冷却天数 = 本站点设置值，没设按 14 天",
          "只含登录插件后的群发 · 次日新加坡 07:40 入库",
          "一般用户只看涉及自己的 · 最多 1,000 个达人",
        ]} />
      </div>
      {res && <HubTable cols={cols} rows={rows} rowKey={(r) => r.shop_id + r.handle} initSort="last" empty="无重叠"
        expand={(r) => <ol className="space-y-2">{r.list.map(([bd, at, content], i) => (
          <li key={i} className="text-sm"><Two a={`${bd} · ${sgTime(at)}`} /><p className="whitespace-pre-wrap text-muted-foreground">{content}</p></li>
        ))}</ol>} />}
    </div>
  );
}
