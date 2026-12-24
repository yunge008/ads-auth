import * as React from "react";
import { PadRows } from "@/components/PagedTable";
import { toast } from "sonner";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ADMIN_ONLY_TIP, useIsAdmin } from "@/lib/account";
import { parseCrawlFile, type CrawlParsed } from "@/lib/reviewCrawl";
import { reviewsApi, type CrawlRun, type Meta, type Reconcile, type Upload as UploadRec } from "@/lib/reviewsApi";
import { Help, Pager, useFitRows } from "./shared";
import { BlockLoading } from "@/components/Loading";

const DAILY_CHUNK = 4000;
const TEXT_CHUNK = 1000;
// 留言行入库后的估算体积（含中文、索引），用于上传前提示
const BYTES_PER_TEXT = 350;

/** 数据：上传抓取表 / 各站点覆盖与同步状态 / 接口核对（管理员） */
export function DataPanel({ meta, onChanged }: { meta: Meta | null; onChanged: () => void }) {
  const [parsed, setParsed] = React.useState<CrawlParsed[]>([]);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [uploadVer, setUploadVer] = React.useState(0); // 手动上传后刷新「紫鸟爬取记录」
  const fileRef = React.useRef<HTMLInputElement>(null);

  const pick = async (files: FileList | null) => {
    if (!files?.length) return;
    const out: CrawlParsed[] = [];
    for (const f of Array.from(files)) {
      setBusy(`解析 ${f.name}`);
      try { out.push(await parseCrawlFile(f)); } catch (e) { toast.error((e as Error).message); }
    }
    setBusy(null);
    setParsed(out);
    if (fileRef.current) fileRef.current.value = "";
  };

  const isAdmin = useIsAdmin();
  const upload = async () => {
    try {
      for (const p of parsed) {
        setBusy(`${p.file}：开始`);
        const { upload_id } = await reviewsApi.uploadBegin({
          shop_key: p.shop_key, file_name: p.file, range_from: p.range_from, range_to: p.range_to,
          rows_total: p.rows_total, rows_in_range: p.rows_in_range, rows_text: p.texts.length, products: p.products,
        });
        for (let i = 0; i < p.daily.length; i += DAILY_CHUNK) {
          setBusy(`${p.file}：逐日星级 ${Math.min(i + DAILY_CHUNK, p.daily.length)}/${p.daily.length}`);
          await reviewsApi.uploadDaily(p.shop_key, p.daily.slice(i, i + DAILY_CHUNK));
        }
        for (let i = 0; i < p.titles.length; i += DAILY_CHUNK) await reviewsApi.uploadTitles(p.shop_key, p.titles.slice(i, i + DAILY_CHUNK));
        for (let i = 0; i < Math.max(p.skuDaily.length, p.skuSpecs.length); i += DAILY_CHUNK) {
          setBusy(`${p.file}：SKU 星级 ${Math.min(i + DAILY_CHUNK, p.skuDaily.length)}/${p.skuDaily.length}`);
          await reviewsApi.uploadSku(p.shop_key, p.skuDaily.slice(i, i + DAILY_CHUNK), p.skuSpecs.slice(i, i + DAILY_CHUNK));
        }
        for (let i = 0; i < p.texts.length; i += TEXT_CHUNK) {
          setBusy(`${p.file}：评价内容 ${Math.min(i + TEXT_CHUNK, p.texts.length)}/${p.texts.length}`);
          await reviewsApi.uploadTexts(p.shop_key, p.texts.slice(i, i + TEXT_CHUNK));
        }
        await reviewsApi.uploadEnd(p.shop_key, upload_id);
      }
      toast.success(`已入库 ${parsed.length} 个文件`);
      setUploadVer((v) => v + 1);
      setParsed([]);
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    } finally { setBusy(null); }
  };

  const totalText = parsed.reduce((a, p) => a + p.texts.length, 0);
  const shops = React.useMemo(() => {
    const keys = new Set([...(meta?.api_sites ?? []), ...(meta?.shops ?? []).map((s) => s.shop_key)]);
    return [...keys].sort().map((k) => ({ key: k, api: meta?.api_sites.includes(k) ?? false, s: meta?.shops.find((x) => x.shop_key === k) }));
  }, [meta]);

  return (
    <Tabs defaultValue="upload" className="grid gap-3">
      <TabsList className="w-fit">
        <TabsTrigger value="upload">上传评论表</TabsTrigger>
        <TabsTrigger value="crawl">紫鸟爬取记录</TabsTrigger>
      </TabsList>
      <TabsContent value="crawl" className="mt-0"><CrawlRuns ver={uploadVer} /></TabsContent>
      <TabsContent value="upload" className="mt-0">
    <div className="grid gap-3">
      <Card><CardContent className="p-3 grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileRef} id="rv-files" type="file" accept=".xlsx,.xls" multiple className="hidden" onChange={(e) => pick(e.target.files)} />
          <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={!!busy || !isAdmin} title={isAdmin ? undefined : ADMIN_ONLY_TIP}><Upload className="h-4 w-4 mr-1" />选择抓取表</Button>
          <Help label="抓取表格式" text={["文件名：站点 YYMMDD-YYMMDD.xlsx（可带 ALL）", "结束日期写抓取当天的前一天", "星级：按评论日期统计，日期段外不计", "只存有留言或回复的行（原文、中文、回复、订单号、图）", "重复上传：同站点同日期段整段替换，评论 ID 去重", "中文列：表头含「翻译」或「中文」"]} />
          {parsed.length > 0 && <Button size="sm" onClick={upload} disabled={!!busy || !isAdmin}>入库 {parsed.length} 个文件</Button>}
          {busy && <span className="text-xs text-muted-foreground">{busy}</span>}
        </div>
        {parsed.length > 0 && (
          <div className="rounded-md border overflow-x-auto">
            <Table className="tabular-nums text-sm">
              <TableHeader><TableRow>
                <TableHead>文件</TableHead><TableHead>站点</TableHead><TableHead>日期段</TableHead>
                <TableHead className="text-right">评价</TableHead><TableHead className="text-right">段外</TableHead><TableHead className="text-right">重复/坏行</TableHead>
                <TableHead className="text-right">有留言</TableHead><TableHead className="text-right">商品</TableHead><TableHead>中文列</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {parsed.map((p) => (
                  <TableRow key={p.file}>
                    <TableCell className="max-w-[240px] truncate" title={p.file}>{p.file}</TableCell>
                    <TableCell>{p.shop_key}{!meta?.api_sites.includes(p.shop_key) && <span className="ml-1 text-[11px] text-muted-foreground">无接口</span>}</TableCell>
                    <TableCell className="whitespace-nowrap">{p.range_from} – {p.range_to}</TableCell>
                    <TableCell className="text-right">{p.rows_in_range.toLocaleString()}</TableCell>
                    <TableCell className="text-right">{p.out_of_range}</TableCell>
                    <TableCell className="text-right">{p.dup + p.bad}</TableCell>
                    <TableCell className="text-right">{p.texts.length.toLocaleString()}</TableCell>
                    <TableCell className="text-right">{p.products}</TableCell>
                    <TableCell className="text-xs">{p.zh_col ?? <span className="text-muted-foreground">无</span>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="px-3 py-2 text-xs text-muted-foreground border-t">留言约占 {(totalText * BYTES_PER_TEXT / 1e6).toFixed(1)} MB</div>
          </div>
        )}
      </CardContent></Card>

      <div className="rounded-md border overflow-x-auto">
        <Table className="tabular-nums text-sm">
          <TableHeader><TableRow>
            <TableHead>站点</TableHead>
            <TableHead><span className="inline-flex items-center gap-1">抓取表覆盖<Help label="抓取表覆盖说明" text={["星级逐站点逐日选来源", "昨天 · 今天 → 抓取；抓取为 0 才用接口", "前天 · 大前天 → 抓取 ≥ 接口 × 90% 用抓取，否则接口", "4 天前及更早 · 无接口站点 → 抓取", "核对：每晚比 4 天前，差 ≥5 条且 ≥20% 发飞书"]} /></span></TableHead>
            <TableHead>接口同步到</TableHead><TableHead><span className="inline-flex items-center gap-1">出单从<Help label="出单覆盖说明" text={["接口出单最早日期", "每晚快照后自动往前补到 180 天", "补完前留评率只算已有出单的日子"]} /></span></TableHead><TableHead>最近同步</TableHead><TableHead>今晚进度</TableHead><TableHead>错误</TableHead>
            <TableHead />
          </TableRow></TableHeader>
          <TableBody>
            {shops.map(({ key, api, s }) => (
              <TableRow key={key}>
                <TableCell>{key}</TableCell>
                <TableCell className="whitespace-nowrap">{s?.crawl_from ? `${s.crawl_from} – ${s.crawl_until}` : "—"}</TableCell>
                <TableCell>{api ? s?.api_until ?? "—" : <span className="text-muted-foreground">无授权店铺</span>}</TableCell>
                <TableCell>{s?.orders_from ?? "—"}</TableCell>
                <TableCell className="text-xs">{s?.last_run_at?.slice(0, 16).replace("T", " ") ?? "—"}</TableCell>
                <TableCell className="text-xs">{s?.run_date ? `${s.run_date} ${!s.run_done ? `${s.run_idx}/${s.run_total}` : s.bf_done ? "完成" : `补出单 ${s.bf_idx}/${s.run_total}`}` : "—"}</TableCell>
                <TableCell className="text-xs text-red-600 max-w-[280px] truncate" title={s?.last_error ?? ""}>{s?.last_error ?? ""}</TableCell>
                <TableCell>{api && <SyncButton shop={key} onDone={onChanged} />}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {meta && <ReconcileCard sites={meta.api_sites} />}

      {!!meta?.uploads.length && (
        <details className="rounded-md border">
          <summary className="px-3 py-2 text-sm cursor-pointer">上传记录 {meta.uploads.length}</summary>
          <Table className="tabular-nums text-sm">
            <TableBody>
              {meta.uploads.map((u) => (
                <TableRow key={`${u.file_name}|${u.created_at}`}>
                  <TableCell className="text-xs">{u.created_at.slice(0, 16).replace("T", " ")}</TableCell>
                  <TableCell>{u.shop_key}</TableCell><TableCell className="truncate max-w-[240px]">{u.file_name}</TableCell>
                  <TableCell className="text-right">{u.rows_in_range.toLocaleString()}</TableCell><TableCell className="text-right">{u.rows_text.toLocaleString()}</TableCell>
                  <TableCell className={u.status === "READY" ? "" : "text-red-600"}>{u.status === "READY" ? "完成" : "未完成"}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{u.uploaded_by}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </details>
      )}
    </div>
      </TabsContent>
    </Tabs>
  );
}

// 紫鸟爬取记录：行 = 日期（新→旧），列 = 站点。格子 = 自动采集结果；当天手动上传评论表的也计入（蓝色）。
// 从没有自动采集记录的站点（未接入，如 PHL）空格显示「-」。
const CRAWL_SITES = ["PH", "PH2", "PHL", "TH", "VN", "MY", "SG", "JP", "US", "MX-AR", "MX-NE", "MX-SJ"] as const;
const sgDay = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 10);
const sgTime = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(11, 16);
type DayCell = { run?: CrawlRun; ups: UploadRec[] };

function CrawlRuns({ ver }: { ver: number }) {
  const [err, setErr] = React.useState("");
  const [data, setData] = React.useState<{ rows: CrawlRun[]; uploads: UploadRec[] } | null>(null);
  const boxRef = React.useRef<HTMLDivElement>(null);
  const per = useFitRows(boxRef, 37, 100);
  const [page, setPage] = React.useState(0);
  const load = React.useCallback(() => {
    setErr("");
    setData(null);
    reviewsApi.crawlRuns().then(setData).catch((e) => setErr((e as Error).message));
  }, []);
  React.useEffect(load, [load, ver]);
  const { days, connected } = React.useMemo(() => {
    const m = new Map<string, Map<string, DayCell>>();
    const cell = (d: string, k: string) => {
      if (!m.has(d)) m.set(d, new Map());
      const row = m.get(d)!;
      if (!row.has(k)) row.set(k, { ups: [] });
      return row.get(k)!;
    };
    for (const r of data?.rows ?? []) cell(r.d, r.shop_key).run = r;
    for (const u of data?.uploads ?? []) cell(sgDay(u.created_at), u.shop_key).ups.push(u);
    return {
      days: [...m.entries()].sort((a, b) => b[0].localeCompare(a[0])),
      connected: new Set((data?.rows ?? []).map((r) => r.shop_key)),
    };
  }, [data]);
  React.useEffect(() => setPage(0), [per, data]);
  const pages = Math.max(1, Math.ceil(days.length / per));
  const shown = days.slice(page * per, page * per + per);

  return (
    <div ref={boxRef} className="relative grid min-h-40 content-start gap-2">
      <BlockLoading show={data === null && !err} error={err} onRetry={load} />
      <div className="rounded-md border overflow-x-auto">
        <Table className="table-fixed min-w-[900px] tabular-nums text-sm">
          <colgroup><col style={{ width: 104 }} />{CRAWL_SITES.map((k) => <col key={k} />)}</colgroup>
          <TableHeader><TableRow>
            <TableHead>
              <span className="inline-flex items-center gap-1">日期<Help label="紫鸟爬取记录说明" text={["日期 = 采集 / 上传当天（新加坡时间）", "黑色数字 = 紫鸟自动采集入库条数", "蓝色数字 = 当天手动上传评论表入库条数", "红色 = 自动采集失败，悬停看原因", "- = 未接入自动采集的站点（可手动上传）", "同一天重跑只留最后一次；试跑不记录"]} /></span>
            </TableHead>
            {CRAWL_SITES.map((k) => <TableHead key={k} className="text-center">{k}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>
            {data !== null && !days.length && <TableRow><TableCell colSpan={CRAWL_SITES.length + 1} className="text-center text-muted-foreground">暂无记录</TableCell></TableRow>}
            {shown.map(([d, m]) => (
              <TableRow key={d}>
                <TableCell className="whitespace-nowrap">{d}</TableCell>
                {CRAWL_SITES.map((k) => <TableCell key={k} className="text-center p-1"><CrawlCell site={k} d={d} c={m.get(k)} connected={connected.has(k)} /></TableCell>)}
              </TableRow>
            ))}
            <PadRows n={per - Math.max(1, shown.length)} cols={CRAWL_SITES.length + 1} h={37} />
          </TableBody>
        </Table>
      </div>
      <Pager page={page} pages={pages} total={days.length} onPage={setPage} />
    </div>
  );
}

function CrawlCell({ site, d, c, connected }: { site: string; d: string; c?: DayCell; connected: boolean }) {
  const r = c?.run, ups = c?.ups ?? [];
  if (!r && !ups.length) return connected
    ? <span className="sr-only">{`${d} ${site} 无记录`}</span>
    : <span className="text-muted-foreground" aria-label={`${site} 未接入自动采集`}>-</span>;
  const lines: string[] = [];
  if (r) {
    if (r.range_from && r.range_to) lines.push(`自动采集 ${r.range_from} ~ ${r.range_to}`);
    lines.push(r.ok ? `入库 ${r.rows_in_range ?? 0} · 接口返回 ${r.rows_total ?? 0} · 留言 ${r.texts ?? 0} · 商品 ${r.products ?? 0}` : `失败：${r.msg ?? ""}`);
    lines.push(`${sgTime(r.updated_at)}${r.runs > 1 ? ` · 当天第 ${r.runs} 次` : ""}`);
  }
  for (const u of ups) lines.push(`手动上传 ${u.file_name} · ${u.range_from} ~ ${u.range_to} · 入库 ${u.rows_in_range.toLocaleString()}${u.status === "READY" ? "" : "（未完成）"} · ${u.uploaded_by ?? ""} ${sgTime(u.created_at)}`);
  const upN = ups.reduce((a, u) => a + (u.rows_in_range || 0), 0);
  const kind = r ? (r.ok ? "auto" : "fail") : "manual";
  const text = r ? (r.ok ? (r.rows_in_range ?? 0).toLocaleString() : "失败") : upN.toLocaleString();
  const label = `${d} ${site}：${lines.join("；")}`;
  return <CrawlTip label={label} lines={lines} kind={kind} text={text} extra={r && ups.length ? `+${upN.toLocaleString()}` : ""} />;
}

/** 悬停、键盘聚焦、点按（手机）都能显示明细 */
function CrawlTip({ label, lines, kind, text, extra }: { label: string; lines: string[]; kind: "auto" | "fail" | "manual"; text: string; extra: string }) {
  const [open, setOpen] = React.useState(false);
  const cls = kind === "fail" ? "bg-red-50 text-red-600 hover:bg-red-100 dark:bg-red-950/40 dark:text-red-400"
    : kind === "manual" ? "text-blue-600 hover:bg-muted dark:text-blue-400" : "hover:bg-muted";
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label} onClick={() => setOpen((o) => !o)} className={`w-full rounded px-1 py-0.5 ${cls}`}>
          {text}{extra && <span className="ml-1 text-xs text-blue-600 dark:text-blue-400">{extra}</span>}
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm text-xs leading-relaxed">
        <ul className="space-y-0.5">{lines.map((t, i) => <li key={i} className="break-words">{t}</li>)}</ul>
      </TooltipContent>
    </Tooltip>
  );
}

/** 手动同步：自动连续调用直到该站点今晚的商品全部跑完（每次 ≤ 约 100 秒）；可停止 */
function SyncButton({ shop, onDone }: { shop: string; onDone: () => void }) {
  const isAdmin = useIsAdmin();
  const [busy, setBusy] = React.useState<string | null>(null);
  const stop = React.useRef(false);
  const run = async () => {
    stop.current = false;
    setBusy("同步中…");
    let calls = 0;
    try {
      for (let round = 1; round <= 60 && !stop.current; round++) {
        const r = await reviewsApi.step(shop);
        const x = r.results[0];
        if (!x) { toast.success(`${shop}：今晚已同步完`); break; }
        if (x.error) { toast.error(`${shop}：${x.error}`); break; }
        calls = x.calls;
        setBusy(!x.done ? `同步中 ${x.idx}/${x.total}` : !x.bf_done ? `补出单 ${x.bf_idx}/${x.total}` : `补名称 剩 ${x.titles_left}`);
        onDone(); // 刷新「今晚进度」列
        if (x.done && x.bf_done && x.titles_left <= 0) { toast.success(`${shop}：完成 ${x.total} 个商品，接口调用 ${calls} 次`); break; }
      }
      onDone();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  if (busy) return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
      {busy}
      <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => { stop.current = true; setBusy("停止中…"); }}>停止</Button>
    </span>
  );
  return <Button size="sm" variant="ghost" onClick={run} disabled={!isAdmin} title={isAdmin ? undefined : ADMIN_ONLY_TIP}>同步</Button>;
}

function ReconcileCard({ sites }: { sites: string[] }) {
  const isAdmin = useIsAdmin();
  const [site, setSite] = React.useState(sites[0] ?? "PH");
  const [pids, setPids] = React.useState("");
  const [res, setRes] = React.useState<Reconcile | null>(null);
  const [busy, setBusy] = React.useState(false);
  const run = async () => {
    setBusy(true);
    try { setRes(await reviewsApi.reconcile(site, pids.split(/[\s,，]+/).filter(Boolean))); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const fmt = (s: number[]) => [4, 3, 2, 1, 0].map((i) => s[i]).join(" / ");
  const two = (v: number | null) => (v == null ? "—" : v.toFixed(2));
  return (
    <Card><CardContent className="p-3 grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">接口核对</span>
        <Help label="接口核对说明" text={["接口：listing 当前全部历史累计星级", "本系统：抓取表 + 每晚新增 + 首次差额", "差 ≠ 0：有评价两边都没覆盖到", "默认取评价最多的 10 个，只读"]} />
        <select id="rv-rc-site" aria-label="站点" value={site} onChange={(e) => setSite(e.target.value)} className="h-8 rounded-md border bg-background px-2 text-sm">
          {sites.map((s) => <option key={s}>{s}</option>)}
        </select>
        <Input id="rv-rc-pids" placeholder="商品 ID（可空）" value={pids} onChange={(e) => setPids(e.target.value)} className="h-8 w-56 font-mono" />
        <Button size="sm" onClick={run} disabled={busy || !isAdmin} title={isAdmin ? undefined : ADMIN_ONLY_TIP}>{busy ? "核对中…" : "核对"}</Button>
        {res && <span className="text-xs text-muted-foreground">抓取表到 {res.crawl_until ?? "—"}</span>}
      </div>
      {res && (
        <div className="rounded-md border overflow-x-auto">
          <Table className="tabular-nums text-xs">
            <TableHeader><TableRow>
              <TableHead>商品 ID</TableHead><TableHead className="text-right">接口 5→1★</TableHead><TableHead className="text-right">本系统 5→1★</TableHead>
              <TableHead className="text-right">差</TableHead><TableHead className="text-right">接口均分</TableHead><TableHead className="text-right">本系统均分</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {res.products.map((p) => {
                const same = p.diff.every((v) => v === 0);
                return (
                  <TableRow key={p.pid} className={same ? "" : "bg-red-500/10"}>
                    <TableCell className="font-mono">{p.pid}</TableCell><TableCell className="text-right">{fmt(p.api)}</TableCell>
                    <TableCell className="text-right">{fmt(p.ours)}</TableCell><TableCell className="text-right">{fmt(p.diff)}</TableCell>
                    <TableCell className="text-right">{two(p.api_avg)}</TableCell><TableCell className="text-right">{two(p.our_avg)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </CardContent></Card>
  );
}
