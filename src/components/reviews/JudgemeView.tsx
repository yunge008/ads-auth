import * as React from "react";
import { toast } from "sonner";
import { Download, RotateCw, Undo2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageLoading } from "@/components/Loading";
import { PadRows, PagerBar, usePagedRows } from "@/components/PagedTable";
import { ADMIN_ONLY_TIP, useIsAdmin } from "@/lib/account";
import { buildJudgeme, codeMap, skuCode, type JmBuild, type JmProduct } from "@/lib/judgeme";
import { judgemeApi, type JmSummary } from "@/lib/judgemeApi";
import { f2, Help } from "./shared";

type Line = { p: JmProduct; codes: string[]; ok: number; okImg: number; pending: number; dropped: number; exported: number };
const LANG: Record<string, string> = { en: "英语", es: "西语原文", th: "泰语原文", ja: "日语原文" };
const sum = (ls: Line[], k: "ok" | "okImg" | "pending") => ls.reduce((s, l) => s + l[k], 0);

function saveCsv(name: string, csv: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
/** 新加坡时间 */
const sg = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ");

/** 按 Shopify 商品导出 Judge.me 导入文件；导出即标记，标记可撤销 */
export function JudgemeView({ active }: { active: boolean }) {
  const isAdmin = useIsAdmin();
  const [data, setData] = React.useState<JmSummary | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [err, setErr] = React.useState("");
  const [ver, setVer] = React.useState(0);
  const [q, setQ] = React.useState("");
  const [sel, setSel] = React.useState<Set<string>>(new Set());
  const [cap, setCap] = React.useState("");
  const [busy, setBusy] = React.useState("");
  const [plan, setPlan] = React.useState<JmBuild | null>(null);
  const [log, setLog] = React.useState(false);
  const [undo, setUndo] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!active) return;
    let stale = false;
    setErr("");
    setLoading(true);
    judgemeApi.summary().then((r) => { if (!stale) setData(r); }).catch((e) => { if (!stale) setErr((e as Error).message); })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [active, ver]);

  const lines = React.useMemo<Line[]>(() => {
    if (!data) return [];
    const map = codeMap(data.products);
    const by = new Map(data.products.map((p) => [p.id, { p, codes: [], ok: 0, okImg: 0, pending: 0, dropped: 0, exported: 0 } as Line]));
    for (const c of data.codes) {
      const l = by.get(map.get(c.code)?.id ?? "");
      if (!l) continue;
      l.codes.push(c.code);
      l.ok += c.ok; l.okImg += c.ok_img; l.pending += c.pending; l.dropped += c.dropped; l.exported += c.exported;
    }
    return [...by.values()].sort((a, b) => b.ok - a.ok || b.pending - a.pending || a.p.handle.localeCompare(b.p.handle));
  }, [data]);
  const shown = React.useMemo(() => {
    const k = q.trim().toLowerCase();
    if (!k) return lines;
    const code = skuCode(k);
    return lines.filter((l) => (code ? l.p.codes.includes(code) : `${l.p.title} ${l.p.handle} ${l.p.id} ${l.p.codes.join(" ")}`.toLowerCase().includes(k)));
  }, [lines, q]);
  const pg = usePagedRows(shown, { fallbackRow: 45, min: 5, pager: 72, reset: [q] });
  const fg = usePagedRows(data?.files ?? [], { size: 10 });

  const picked = lines.filter((l) => sel.has(l.p.id) && l.ok > 0);
  const canPick = shown.filter((l) => l.ok > 0);
  const allOn = canPick.length > 0 && canPick.every((l) => sel.has(l.p.id));
  const toggle = (ids: string[], on: boolean) => setSel((old) => { const n = new Set(old); ids.forEach((i) => (on ? n.add(i) : n.delete(i))); return n; });

  const run = async (text: string, fn: () => Promise<void>) => {
    setBusy(text);
    try { await fn(); } catch (e) { toast.error((e as Error).message, { duration: 10_000 }); } finally { setBusy(""); }
  };
  const prepare = () => run("正在取评论…", async () => {
    setPlan(buildJudgeme(await judgemeApi.rows(picked.flatMap((l) => l.codes)), data!.products, Number(cap) || undefined));
  });
  // 先标记再下载：标记失败就不给文件，避免同一批评论导两次
  const commit = () => run("正在导出…", async () => {
    const files = plan!.files;
    const skus = [...new Set(picked.map((l) => `AR${l.p.codes[0]}`))];
    const base = `Judgeme_${sg(new Date().toISOString()).replace(/^20|[-:]/g, "").replace(" ", "-")}${String(new Date().getSeconds()).padStart(2, "0")}${skus.length <= 3 ? `_${skus.join("_")}` : ""}`;
    setPlan(null);
    let done = 0;
    try {
      for (const [i, f] of files.entries()) {
        const name = `${base}${files.length > 1 ? `_${i + 1}` : ""}.csv`;
        await judgemeApi.export(name, f.ids, f.handles);
        saveCsv(name, f.csv);
        done += f.n;
      }
      toast.success(`已导出 ${done.toLocaleString()} 条 · ${files.length} 个文件`);
      setSel(new Set());
    } finally { setVer((v) => v + 1); }
  });
  const again = (file: string) => run("正在取评论…", async () => {
    const b = buildJudgeme(await judgemeApi.fileRows(file), data!.products);
    if (b.files.length !== 1) throw new Error("这个文件的商品已不在网店，无法重新生成");
    saveCsv(file, b.files[0].csv);
    const miss = Object.entries(b.left).map(([k, n]) => `${k} ${n} 条`).join("、");
    if (miss) toast.warning(`比原文件少：${miss}`);
  });
  const doUndo = () => run("正在撤销…", async () => {
    const r = await judgemeApi.undo(undo!);
    toast.success(`已撤销 ${r.n.toLocaleString()} 条`);
    setVer((v) => v + 1);
  });

  return (
    <div className="grid gap-3">
      <PageLoading show={active && (loading || !!busy)} text={busy || undefined} error={err} onRetry={() => setVer((v) => v + 1)} />
      <div className="flex flex-wrap items-center gap-2">
        <Input type="search" aria-label="搜索 Shopify 商品" placeholder="SKU / 商品名" value={q} onChange={(e) => setQ(e.target.value)} className="h-8 w-56" autoComplete="off" />
        <button type="button" aria-label="刷新数据" title="刷新数据" onClick={() => setVer((v) => v + 1)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-md border text-muted-foreground hover:bg-muted hover:text-foreground"><RotateCw className="h-3.5 w-3.5" /></button>
        <div className="ml-auto flex items-center gap-2 text-sm tabular-nums">
          <span aria-live="polite">{picked.length ? `${picked.length} 个商品 · 可导 ${sum(picked, "ok").toLocaleString()} · 带图 ${sum(picked, "okImg").toLocaleString()}` : ""}</span>
          <Button size="sm" variant="outline" onClick={() => setLog(true)} disabled={!data}>导出记录</Button>
          <label htmlFor="jm-cap" className="text-xs text-muted-foreground">每商品最多</label>
          <Input id="jm-cap" inputMode="numeric" placeholder="不限" value={cap} onChange={(e) => setCap(e.target.value.replace(/\D/g, ""))} className="h-8 w-20" />
          <Button size="sm" onClick={prepare} disabled={!isAdmin || !picked.length || !!busy} title={isAdmin ? undefined : ADMIN_ONLY_TIP}><Download className="mr-1 h-4 w-4" />导出 CSV</Button>
          <Help label="导出规则" text={[
            "商品 = 网店已上架的，实时读取",
            "每个商品内：带图 > 5★ > 内容多 > 日期新；前 5 条适合在 Judge.me 置顶",
            "英语 ≥80%；西语 / 泰语 / 日语原文 ≤15% / 3% / 2%，其余用英译",
            "商品均分 <4.5 → 去掉排最后的 4★",
            "同商品相同内容 ≤3 条",
            "每个文件 ≤2,500 条，同一商品不跨文件",
          ]} />
        </div>
      </div>

      <div ref={pg.wrapRef} className="overflow-x-auto rounded-md border">
        <Table className="text-sm">
          <TableHeader><TableRow>
            <TableHead className="w-10"><Checkbox aria-label="全选有可导评论的商品" checked={allOn} disabled={!canPick.length} onCheckedChange={(v) => toggle(canPick.map((l) => l.p.id), v === true)} /></TableHead>
            <TableHead className="w-[150px]">SKU</TableHead><TableHead>Shopify 商品</TableHead>
            <TableHead className="w-[90px] text-right">可导</TableHead><TableHead className="w-[90px] text-right">带图</TableHead>
            <TableHead className="w-[100px] text-right"><span className="inline-flex items-center gap-1">待审<Help label="待审说明" text={["4～5★、有文字、没导入过，还没审", "Claude 每周一审新评论；历史评论按 SKU 审", "没审的不会进文件"]} /></span></TableHead>
            <TableHead className="w-[90px] text-right"><span className="inline-flex items-center gap-1">剔除<Help label="剔除说明" text={["发错货 / 褪色 / 损坏 / 过敏等投诉", "提到平台、价格、赠品", "材质或功效说法店铺不能背书", "与首饰无关、看不懂"]} /></span></TableHead>
            <TableHead className="w-[90px] text-right"><span className="inline-flex items-center gap-1">已导出<Help label="已导出说明" text={["只算从这个页面导出的", "更早导入过的评论不在本表"]} /></span></TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {pg.rows.map((l) => (
              <TableRow key={l.p.id} data-row data-state={sel.has(l.p.id) ? "selected" : undefined}>
                <TableCell><Checkbox aria-label={`选择 ${l.p.title}`} checked={sel.has(l.p.id) && l.ok > 0} disabled={!l.ok} onCheckedChange={(v) => toggle([l.p.id], v === true)} /></TableCell>
                <TableCell className="whitespace-nowrap">{l.p.codes.map((c) => `AR${c}`).join(" / ")}</TableCell>
                <TableCell className="max-w-0">
                  <div className="flex items-center gap-2">
                    {l.p.img ? <img src={`${l.p.img}${l.p.img.includes("?") ? "&" : "?"}width=64`} alt="" loading="lazy" className="h-7 w-7 shrink-0 rounded object-cover" /> : <span className="h-7 w-7 shrink-0 rounded bg-muted" />}
                    <a href={`https://artphro.com/products/${l.p.handle}`} target="_blank" rel="noreferrer" className="truncate hover:underline" title={l.p.title}>{l.p.title}</a>
                  </div>
                </TableCell>
                {[l.ok, l.okImg, l.pending, l.dropped, l.exported].map((n, i) => (
                  <TableCell key={i} className={`text-right tabular-nums ${n ? (i === 0 ? "font-medium" : "") : "text-muted-foreground"}`}>{n.toLocaleString()}</TableCell>
                ))}
              </TableRow>
            ))}
            {data && !shown.length && <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground">无匹配商品</TableCell></TableRow>}
            <PadRows n={pg.pad} cols={8} h={pg.padH} />
          </TableBody>
        </Table>
      </div>
      <PagerBar {...pg.nav} info={`${shown.length} 个商品 · 可导 ${sum(shown, "ok").toLocaleString()} · 待审 ${sum(shown, "pending").toLocaleString()}`} label="商品分页" />

      <Dialog open={log} onOpenChange={setLog}>
        <DialogContent className="max-w-5xl">
          <DialogHeader><DialogTitle>导出记录</DialogTitle></DialogHeader>
          <div className="overflow-x-auto rounded-md border">
            <Table className="text-sm">
              <TableHeader><TableRow>
                <TableHead>导出文件</TableHead><TableHead className="w-[150px]">时间</TableHead><TableHead className="w-[120px]">操作人</TableHead>
                <TableHead className="w-[80px] text-right">条数</TableHead><TableHead className="w-[80px] text-right">商品</TableHead><TableHead className="w-[190px]"><span className="sr-only">操作</span></TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {fg.rows.map((f) => (
                  <TableRow key={f.file} data-row className={f.undone_at ? "text-muted-foreground" : ""}>
                    <TableCell className={f.undone_at ? "line-through" : ""}>{f.file}</TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">{sg(f.created_at)}</TableCell>
                    <TableCell>{f.created_by ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{f.n.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{f.handles ? f.handles.split(",").length : 0}</TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      {f.undone_at ? "已撤销" : <>
                        <Button size="sm" variant="ghost" className="h-7" disabled={!!busy} onClick={() => again(f.file)}><Download className="mr-1 h-3.5 w-3.5" />下载</Button>
                        <Button size="sm" variant="ghost" className="h-7" disabled={!isAdmin || !!busy} title={isAdmin ? undefined : ADMIN_ONLY_TIP} onClick={() => setUndo(f.file)}><Undo2 className="mr-1 h-3.5 w-3.5" />撤销</Button>
                      </>}
                    </TableCell>
                  </TableRow>
                ))}
                {data && !data.files.length && <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground">无导出记录</TableCell></TableRow>}
                <PadRows n={fg.pad} cols={6} h={fg.padH} />
              </TableBody>
            </Table>
          </div>
          <PagerBar {...fg.nav} label="导出记录分页" className="pt-0" />
        </DialogContent>
      </Dialog>
      <AlertDialog open={!!plan} onOpenChange={(o) => { if (!o) setPlan(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{plan?.n ? `导出 ${plan.n.toLocaleString()} 条 · ${plan.files.length} 个文件` : "没有可导评论"}</AlertDialogTitle>
            <AlertDialogDescription className="sr-only">导出后这些评论标记为已导入</AlertDialogDescription>
          </AlertDialogHeader>
          {plan && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm tabular-nums">
              {!!plan.n && <><dt className="text-muted-foreground">带图</dt><dd>{plan.withImg.toLocaleString()}</dd>
                <dt className="text-muted-foreground">均分</dt><dd>{f2(plan.avg)}</dd>
                <dt className="text-muted-foreground">语言</dt><dd>{Object.entries(plan.langs).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${LANG[k] ?? k} ${n}`).join(" · ")}</dd></>}
              {Object.entries(plan.left).map(([k, n]) => <React.Fragment key={k}><dt className="text-muted-foreground">未选入</dt><dd>{k} {n}</dd></React.Fragment>)}
            </dl>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            {!!plan?.n && <AlertDialogAction onClick={commit}>导出并标记已导入</AlertDialogAction>}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={!!undo} onOpenChange={(o) => { if (!o) setUndo(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>撤销 {undo}？</AlertDialogTitle>
            <AlertDialogDescription>这些评论恢复为可导；已导进 Judge.me 的不会删除，再导会重复。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction onClick={doUndo}>撤销</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
