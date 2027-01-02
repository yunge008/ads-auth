// 达人出单 · 月度视图（取代飞书「素材表现表」的 VID / 达人透视）：旧月在左、新月在右，与走势线同向
import * as React from "react";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { BlockLoading, LoadingText } from "@/components/Loading";
import { PadRows, PagerBar } from "@/components/PagedTable";
import { useFitPageSize } from "@/hooks/use-fit-page-size";
import { useMedia, type MediaResp } from "@/components/VideoMedia";
import { exportName } from "@/lib/exportName";
import { shiftMonth, type Mix } from "@/lib/mat";
import type { VideoInfo } from "@/lib/tikwm";
import { MixCell, MixFilter, MonthSpark, PidPeek, SiteFilter, SiteTag, type MixFilterValue } from "./parts";
import { SpecsLine } from "./SpecsLine";
import type { Api } from "./useMix";

export type Dim = "creator" | "vid" | "sku";
export type Met = "o" | "g" | "c" | "r";
type Cell = [number, number, number];
/** 附加信息：达人 [昵称, 用户名]；素材 [昵称, 用户名, 发布日, 货号, 商品 ID]；货号 [[商品 ID, 订单][], 出单素材数] */
type Row = [site: string, key: string, m: Record<string, Cell>, x: unknown[] | null];
type Resp = { n: number; max: number | null; sum: Record<string, Cell> | null; rows: Row[] };

/** 达人出单按天数据的第一个月：更早的月份点单元格没有区间可看 */
const DAILY_FROM = 202609;
const DIMS = { creator: "C", vid: "M", sku: "S" } as const;
const ml = (m: number) => `${Math.floor(m / 100)}-${String(m % 100).padStart(2, "0")}`;
const val = (c: Cell | undefined, met: Met): number | null =>
  !c ? null : met === "o" ? c[0] : met === "g" ? c[1] / 100 : met === "c" ? c[2] / 100 : c[2] ? c[1] / c[2] : null;
const fmt = (v: number | null, met: Met) => (!v ? "—" : met === "r" ? v.toFixed(2) : Math.round(v).toLocaleString("en-US"));
const total = (m: Record<string, Cell>): Cell => Object.values(m).reduce<Cell>((a, c) => [a[0] + c[0], a[1] + c[1], a[2] + c[2]], [0, 0, 0]);

export type MonthHandle = { exportXlsx: () => Promise<void> };
export const MonthView = React.forwardRef<MonthHandle, {
  api: Api; dim: Dim; met: Met; from: number; to: number; q: string;
  siteList: string[]; sites: string[]; onSites: (v: string[]) => void;
  mixFilter: MixFilterValue; onMixFilter: (v: MixFilterValue) => void;
  mixes: Map<string, Mix[]>; mixRev: unknown;
  check: (v: VideoInfo) => React.ReactNode; aside: (v: VideoInfo) => React.ReactNode;
  onJump: (month: number, site: string, q: string) => void;
}>(function MonthView(p, ref) {
  const { api, dim, met, from, to, sites, mixFilter } = p;
  const vm = useMedia((req) => api<MediaResp>({ action: "media", ...req }), p.aside);
  const months = React.useMemo(() => { const a: number[] = []; for (let m = from; m <= to; m = shiftMonth(m, 1)) a.push(m); return a; }, [from, to]);
  const [sort, setSort] = React.useState<{ k: number; dir: "asc" | "desc" }>({ k: to, dir: "desc" });
  const [offset, setOffset] = React.useState(0);
  const [open, setOpen] = React.useState<Set<string>>(new Set());
  const [q, setQ] = React.useState(p.q.trim());
  React.useEffect(() => { const t = setTimeout(() => setQ(p.q.trim()), 400); return () => clearTimeout(t); }, [p.q]);

  // 每页行数按实际行高量，整页一屏放得下（全站表格同一套）；首次量完再请求
  const { wrapRef: sx, pageSize: size, rowHeight } = useFitPageSize({ fallbackRow: dim === "sku" ? 53 : 49 });
  const [sized, setSized] = React.useState(false);
  React.useLayoutEffect(() => setSized(true), []);

  const mixKey = dim === "vid" && mixFilter.has ? `${mixFilter.has}${mixFilter.site}` : "";
  const args = React.useMemo(
    () => ({ action: "month", dim: DIMS[dim], met, from, to, sites, q, mix: mixKey ? mixFilter.has : "", mixSite: mixKey ? mixFilter.site : "", sort: sort.k === 0 || (sort.k >= from && sort.k <= to) ? sort.k : to, dir: sort.dir }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dim, met, from, to, sites, q, mixKey, sort],
  );
  const argKey = JSON.stringify(args);
  React.useEffect(() => { setOffset(0); setOpen(new Set()); }, [argKey]);
  const [data, setData] = React.useState<(Resp & { dim: Dim; met: Met }) | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState("");
  const req = React.useRef(0);
  const got = React.useRef({ key: "", rows: 0 }); // 手上这批数据：同一起点已够一页时，行数变少不再请求
  const load = React.useCallback(() => {
    if (!sized) return;
    const id = ++req.current;
    setLoading(true); setErr("");
    api<Resp>({ ...args, offset, limit: size })
      .then((r) => {
        if (id !== req.current) return;
        got.current = { key: `${argKey}|${offset}`, rows: r.rows.length < size ? Infinity : r.rows.length };
        setData({ ...r, dim, met });
      })
      .catch((e) => id === req.current && setErr((e as Error).message))
      .finally(() => id === req.current && setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [argKey, offset, size, sized, api]);
  React.useEffect(() => { if (got.current.key !== `${argKey}|${offset}` || got.current.rows < size) load(); }, [load, argKey, offset, size]);
  // 按混剪筛选时，登记 / 删除后列表要重取
  const rev = React.useRef(p.mixRev);
  React.useEffect(() => { if (rev.current !== p.mixRev) { rev.current = p.mixRev; if (mixKey) load(); } }, [p.mixRev, mixKey, load]);

  const cur = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7).replace("-", "");
  const partial = String(to) === cur;
  const ready = data && data.dim === dim && data.met === met ? data : null;
  const max = Math.max(1e-9, met === "r" ? 8 : met === "o" ? (ready?.max ?? 0) : (ready?.max ?? 0) / 100);
  const shade = (v: number | null) => (v ? { background: `color-mix(in srgb, var(--color-primary, hsl(var(--primary))) ${Math.round(Math.sqrt(Math.min(1, v / max)) * 30)}%, transparent)` } : undefined);

  const TD = "border-b px-2 py-1.5 align-middle";
  // 月份多时横向滚动：名称列钉在左侧，打开停在最右（最近月份）
  const LEAD_TD = `${TD} sticky left-0 z-10 bg-card`;
  React.useLayoutEffect(() => { if (sx.current) sx.current.scrollLeft = sx.current.scrollWidth; }, [from, dim, sx]);
  const nums = (r: Row, name: string, jumpQ: string) => {
    const t = total(r[2]);
    return [
      <td key="sp" className={TD}><MonthSpark partial={partial} v={months.map((m) => val(r[2][m], met) ?? 0)} label={`${name} ${ml(from)} 到 ${ml(to)}：${months.map((m) => fmt(val(r[2][m], met), met)).join("、")}`} /></td>,
      ...months.map((m) => {
        const v = val(r[2][m], met), s = fmt(v, met);
        return (
          <td key={m} className={`${TD} p-0! text-right tabular-nums`} style={shade(v)}>
            {v && m >= DAILY_FROM ? (
              <button type="button" aria-label={`${name} ${ml(m)}：${s}，看该月区间`} onClick={() => p.onJump(m, r[0], jumpQ)} className="block w-full px-2 py-3.5 text-right hover:underline">{s}</button>
            ) : <span className="block px-2 py-3.5">{s}</span>}
          </td>
        );
      }),
      <td key="t" className={`${TD} text-right font-medium tabular-nums`}>{fmt(val(t, met), met)}</td>,
    ];
  };
  const { creators: needA } = vm.need;
  const avatar = (site: string, handle: string | null, name: string) => {
    const url = handle ? vm.media.a[`${site}|${handle}`] : null;
    if (handle && url === undefined) needA.push([site, handle]);
    return url && !vm.broken.has(url)
      ? <img src={vm.px(url)} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => vm.imgFail(url)} className="h-8 w-8 shrink-0 rounded-full bg-muted object-cover" />
      : <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-muted text-xs text-muted-foreground">{[...name][0]?.toUpperCase() ?? ""}</span>;
  };
  const creatorName = (r: Row) => {
    const [nick, handle] = (r[3] ?? []) as (string | null)[];
    return { nick, handle, name: nick || handle || (r[1].startsWith("vid:") ? "未识别" : r[1]) };
  };
  const two = (a: React.ReactNode, b: React.ReactNode) => (
    <span className="grid min-w-0 leading-tight"><span className="truncate font-medium">{a}</span><small className="truncate text-[11.5px] text-muted-foreground">{b}</small></span>
  );
  const matCells = (r: Row, child: boolean) => {
    const { nick, handle, name } = creatorName(r);
    const [, , posted, sku] = (r[3] ?? []) as (string | null)[];
    const v: VideoInfo = { site: r[0], vid: r[1], sku, name: handle || nick };
    return (
      <tr key={`${child ? "k" : ""}${r[0]}|${r[1]}`} data-row={child ? undefined : ""} className={child ? "bg-muted/50" : undefined}>
        <td className={`${LEAD_TD} ${child ? "pl-9" : ""}`} style={child ? { background: "color-mix(in srgb, var(--color-muted) 50%, var(--color-card))" } : undefined}>
          <span className="flex min-w-0 items-center gap-2 select-text">
            {p.check(v)}{vm.cover(r[0], r[1], v)}
            {two(name, <span className="font-mono">{r[1]}</span>)}
          </span>
        </td>
        <td className={TD}><span className="grid justify-items-start gap-0.5"><SiteTag s={r[0]} /><small className="text-[11.5px] leading-tight text-muted-foreground tabular-nums">{posted ?? ""}</small></span></td>
        {!child && <td className={`${TD} truncate font-medium`}>{sku || "—"}</td>}
        {nums(r, `${name} ${r[1]}`, r[1])}
        <td className={TD}><MixCell vid={r[1]} list={p.mixes.get(r[1])} onAdd={() => vm.open(v)} /></td>
      </tr>
    );
  };

  const lead: [string, string][] = dim === "creator" ? [["达人", "15em"], ["站点", "7em"]] : dim === "vid" ? [["素材", "18em"], ["站点", "7em"], ["SKU", "9.5em"]] : [["SKU", "20em"], ["站点", "7em"]];
  const cols = lead.length + 1 + months.length + 1 + (dim === "creator" ? 0 : 1);
  const th = "sticky top-0 border-b bg-muted px-2 py-2 text-xs font-medium text-muted-foreground";
  const sortTh = (k: number, l: string) => (
    <th key={k} className={`${th} text-right`} aria-sort={sort.k === k ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
      <button type="button" className="w-full whitespace-normal! text-right leading-tight hover:text-foreground" onClick={() => setSort((s) => ({ k, dir: s.k === k && s.dir === "desc" ? "asc" : "desc" }))}>
        <span className="whitespace-nowrap">{l}{args.sort === k ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}</span>{String(k) === cur && <span className="whitespace-nowrap"> 至今</span>}
      </button>
    </th>
  );

  React.useImperativeHandle(ref, () => ({
    exportXlsx: async () => {
      const LIM = 10_000, out: Row[] = [];
      for (let o = 0, n = 1; o < n; o += LIM) { const r = await api<Resp>({ ...args, offset: o, limit: LIM }); out.push(...r.rows); n = r.n; }
      const cell = (c: Cell | undefined) => { const v = val(c, met); return v == null ? "" : met === "o" ? v : Math.round(v * 100) / 100; };
      // 与飞书透视表一致：新月在左
      const ms = [...months].reverse();
      const head = [...(dim === "creator" ? ["站点", "达人昵称", "用户名"] : dim === "vid" ? ["站点", "视频 ID", "达人昵称", "用户名", "发布时间", "SKU", "商品 ID", "混剪账号", "混剪人员"] : ["站点", "SKU", "商品 ID", "出单素材"]), "合计", ...ms.map(ml)];
      const aoa = out.map((r) => {
        const x = r[3] ?? [];
        const mx = p.mixes.get(r[1]) ?? [];
        const a = dim === "creator" ? [r[0], x[0] ?? "", x[1] ?? r[1]]
          : dim === "vid" ? [r[0], r[1], x[0] ?? "", x[1] ?? "", x[2] ?? "", x[3] ?? "", x[4] ?? "", mx.map((m) => `${m[2]}-${m[3]}`).join(","), [...new Set(mx.map((m) => m[4]).filter(Boolean))].join(",")]
          : [r[0], r[1] || "未匹配", ((x[0] ?? []) as [string, number][]).map((y) => y[0]).join(","), x[1] ?? 0];
        return [...a, cell(total(r[2])), ...ms.map((m) => cell(r[2][m]))];
      });
      const XLSX = await import("xlsx");
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...aoa]), "月度");
      XLSX.writeFile(wb, exportName(`${{ creator: "达人", vid: "素材", sku: "SKU" }[dim]}月度_${{ o: "订单", g: "GMV", c: "花费", r: "ROI" }[met]}_${from}-${to}.xlsx`));
      toast.success(`已导出 ${aoa.length.toLocaleString("en-US")} 行`);
    },
  }));

  const rows = (ready?.rows ?? []).slice(0, size);
  const n = ready?.n ?? 0, page = Math.ceil(offset / size), pages = page + Math.max(1, Math.ceil((n - offset) / size));
  // 下一页从本页最后一行之后接着排（行数会随行高微调，不能按页码 × 行数）
  const onPage = (k: number) => setOffset(k === page + 1 ? offset + size : k === page - 1 ? Math.max(0, offset - size) : k * size);
  const sumRow = ready?.sum && !(err || !rows.length) ? ready.sum : null;
  return (
    <section className="relative min-w-0 rounded-lg border bg-card" aria-busy={loading}>
      <BlockLoading show={loading} error={err} onRetry={load} />
      <div ref={sx} className="overflow-x-auto">
        <table className="w-full table-fixed border-separate border-spacing-0 text-sm" style={{ minWidth: `${(dim === "creator" ? 420 : dim === "vid" ? 700 : 620) + months.length * 90 + 110}px` }}>
          <colgroup>
            {lead.map(([n, w]) => <col key={n} style={{ width: n === "站点" && sites.length ? "10em" : w }} />)}
            <col style={{ width: 122 }} />
            {months.map((m) => <col key={m} />)}
            <col />
            {dim !== "creator" && <col style={{ width: mixFilter.has && dim === "vid" ? 210 : 180 }} />}
          </colgroup>
          <thead>
            <tr>
              {lead.map(([n], i) => <th key={n} className={`${th} text-left ${i ? "" : "left-0 z-20"}`}>{n === "站点" ? <SiteFilter sites={p.siteList} value={sites} onChange={p.onSites} /> : n}</th>)}
              <th className={`${th} text-left`}>走势</th>
              {months.map((m) => sortTh(m, ml(m)))}
              {sortTh(0, "合计")}
              {dim !== "creator" && <th className={`${th} text-left`}>{dim === "vid" ? <MixFilter value={mixFilter} onChange={p.onMixFilter} /> : "混剪到"}</th>}
            </tr>
            {sumRow && (
              <tr className="bg-muted/40 font-medium">
                <td className={LEAD_TD}>合计</td>
                {lead.slice(1).map(([n]) => <td key={n} className={TD} />)}
                <td className={TD}><MonthSpark partial={partial} v={months.map((m) => val(sumRow[m], met) ?? 0)} label="合计走势" /></td>
                {months.map((m) => <td key={m} className={`${TD} text-right tabular-nums`}>{fmt(val(sumRow[m], met), met)}</td>)}
                <td className={`${TD} text-right tabular-nums`}>{fmt(val(total(sumRow), met), met)}</td>
                {dim !== "creator" && <td className={TD} />}
              </tr>
            )}
          </thead>
          <tbody>
            {rows.map((r) => {
              if (dim === "vid") return matCells(r, false);
              if (dim === "creator") {
                const c = creatorName(r);
                return (
                  <tr key={`${r[0]}|${r[1]}`} data-row="">
                    <td className={LEAD_TD}><span className="flex min-w-0 items-center gap-2 select-text">{avatar(r[0], c.handle, c.name)}{two(c.name, c.nick ? (c.handle ?? "") : "")}</span></td>
                    <td className={TD}><SiteTag s={r[0]} /></td>
                    {nums(r, c.name, c.handle || c.nick || r[1])}
                  </tr>
                );
              }
              const k = `${r[0]}|${r[1]}`, on = open.has(k), pids = (r[3]?.[0] ?? []) as [string, number][];
              return (
                <React.Fragment key={k}>
                  <tr data-row="">
                    <td className={LEAD_TD}>
                      <span className="flex min-w-0 items-center">
                        <button type="button" disabled={!r[1]} aria-expanded={on} aria-label={`${on ? "收起" : "展开"} ${r[1]}`} onClick={() => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; })} className="mr-1 grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted disabled:opacity-30">
                          <ChevronRight className={`h-5 w-5 transition-transform ${on ? "rotate-90" : ""}`} />
                        </button>
                        <span className="grid min-w-0"><span className="truncate font-medium">{r[1] || "未匹配"}</span><PidPeek pids={pids} /></span>
                      </span>
                    </td>
                    <td className={TD}><SiteTag s={r[0]} /></td>
                    {nums(r, r[1], r[1])}
                    <td className={TD} />
                  </tr>
                  {on && <SkuKids api={api} args={args} row={r} cols={cols} render={(x) => matCells(x, true)} />}
                </React.Fragment>
              );
            })}
            {!rows.length && !loading && !err && <tr><td colSpan={cols} className="p-8 text-center text-muted-foreground">没有符合条件的数据</td></tr>}
            {!open.size && <PadRows n={size - Math.max(1, rows.length)} cols={cols} h={rowHeight} />}
          </tbody>
        </table>
      </div>
      <PagerBar className="px-3 pb-2" page={page} pages={pages} onPage={onPage} info={`${n.toLocaleString("en-US")} 条`} />
      {vm.dialog}
    </section>
  );
});

/** 货号展开：下单规格 + 该货号的素材（只算这条视频 × 这个货号的数） */
function SkuKids({ api, args, row, cols, render }: { api: Api; args: Record<string, unknown>; row: Row; cols: number; render: (r: Row) => React.ReactNode }) {
  const SUB = 15;
  const [pg, setPg] = React.useState(0);
  const [d, setD] = React.useState<Resp | null>(null);
  const [err, setErr] = React.useState("");
  React.useEffect(() => {
    let on = true;
    setErr("");
    api<Resp>({ ...args, dim: "M", sites: [row[0]], sku: row[1], q: "", mix: "", offset: pg * SUB, limit: SUB }).then((r) => on && setD(r)).catch((e) => on && setErr((e as Error).message));
    return () => { on = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pg, row[0], row[1]]);
  const from = Number(args.from), to = Number(args.to);
  const last = new Date(Date.UTC(Math.floor(to / 100), to % 100, 0)).toISOString().slice(0, 10);
  return (
    <>
      <SpecsLine api={api} site={row[0]} sku={row[1]} start={`${ml(from)}-01`} end={last} cols={cols} />
      {d ? d.rows.map(render) : <tr className="bg-muted/50"><td colSpan={cols} className="border-b px-9 py-2">{err ? <span className="text-destructive">{err}</span> : <LoadingText />}</td></tr>}
      {d && d.n > SUB && <tr className="bg-muted/50"><td colSpan={cols} className="border-b"><PagerBar page={pg} pages={Math.ceil(d.n / SUB)} onPage={setPg} /></td></tr>}
    </>
  );
}
