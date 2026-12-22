import * as React from "react";
import * as XLSX from "xlsx";
import { HelpCircle, Upload, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { invokeFn } from "@/lib/api";

/** creator-tags 未部署时线上返回 404 NOT_FOUND，换成能看懂的提示 */
const fnErr = (e: unknown) => /NOT_FOUND|404/.test((e as Error).message) ? "后台函数 creator-tags 尚未部署（待 Lovable 部署）" : (e as Error).message;
import { SITE_ORDER } from "@/lib/sites";
import { decodeCsv, parse360, parseCsv } from "@/lib/creator360";
import { PageLoading } from "@/components/Loading";

type Snapshot = { site: string; at: string; n: number; c: Record<string, [string | null, string | null, string[]]> };
type ImportRes = { written: number; duplicate: number; unknown_shops: Record<string, number> };
type ImportSum = ImportRes & { source: number; bad: number; ownerUnknown: number };

const CHUNK = 2000;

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

/** 达人标签（接管 360）：管理员导入 360 导出表、按站点看插件快照与 360 负责人差异 */
export function CreatorTagsPanel() {
  const fileRef = React.useRef<HTMLInputElement>(null);
  const [replace, setReplace] = React.useState(false);
  const [busy, setBusy] = React.useState("");
  const [result, setResult] = React.useState<ImportSum | null>(null);
  const [site, setSite] = React.useState("PH");
  const [snap, setSnap] = React.useState<Snapshot | null>(null);

  async function onFile(f: File) {
    setBusy("读取文件…");
    setResult(null);
    try {
      const buf = await f.arrayBuffer();
      let table: unknown[][];
      if (/\.csv$/i.test(f.name)) table = parseCsv(decodeCsv(buf));
      else {
        const wb = XLSX.read(buf, { cellDates: false });
        table = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: "" });
      }
      const { source, rows, badHandles, ownerUnknown } = parse360(table);
      const total: ImportSum = { written: 0, duplicate: 0, unknown_shops: {}, source, bad: badHandles.length, ownerUnknown };
      // 替换：只在第一批带上本文件涉及的「店铺 × 360负责人」，后端删这些组合的旧导入（「我的达人」单次导出 ≤5,000 行，要分负责人多次导，互不覆盖）
      const scope = [...new Map(rows.filter((r) => r.shop).map((r) => [`${r.shop}|${r.owner}`, { shop: r.shop, owner: r.owner }])).values()];
      for (let i = 0; i < rows.length; i += CHUNK) {
        setBusy(`导入 ${Math.min(i + CHUNK, rows.length).toLocaleString()} / ${rows.length.toLocaleString()}`);
        const r = await invokeFn<ImportRes>("creator-tags", {
          action: "import_360", rows: rows.slice(i, i + CHUNK), ...(i === 0 && replace ? { replace_scope: scope } : {}),
        }, { timeout: 120_000 });
        total.written += r.written;
        total.duplicate += r.duplicate;
        for (const [k, n] of Object.entries(r.unknown_shops ?? {})) total.unknown_shops[k] = (total.unknown_shops[k] ?? 0) + n;
      }
      setResult(total);
      toast.success(`已导入 ${total.written.toLocaleString()} 行`);
    } catch (e) {
      toast.error(fnErr(e));
    } finally {
      setBusy("");
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function loadSnap() {
    setBusy("读取快照…");
    try {
      setSnap(await invokeFn<Snapshot>("creator-tags", { action: "snapshot", site }, { timeout: 120_000 }));
    } catch (e) {
      toast.error(fnErr(e));
    } finally {
      setBusy("");
    }
  }

  const stats = React.useMemo(() => {
    if (!snap) return null;
    let both = 0, same = 0, onlySys = 0, only360 = 0, tagged = 0;
    const diff: [string, string, string][] = [];
    for (const [h, [o, o360, tags]] of Object.entries(snap.c)) {
      if (tags.length) tagged++;
      if (o && o360) { both++; if (o === o360) same++; else if (diff.length < 20) diff.push([h, o, o360]); }
      else if (o) onlySys++;
      else if (o360) only360++;
    }
    return { both, same, onlySys, only360, tagged, diff };
  }, [snap]);

  return (
    <div className="space-y-4">
      <PageLoading show={!!busy} text={`${busy.replace(/…$/, "")}，请稍后…`} />
      <Card>
        <CardContent className="pt-4 flex flex-wrap items-center gap-3 text-sm">
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" aria-label="360 导出表"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); }} />
          <Button size="sm" onClick={() => fileRef.current?.click()} disabled={!!busy}><Upload className="h-4 w-4 mr-1" />导入 360</Button>
          <label className="flex items-center gap-1.5">
            <Checkbox checked={replace} onCheckedChange={(v) => setReplace(v === true)} />替换同店铺同负责人旧数据
          </label>
          <Help text={["支持 xlsx / csv 的「我的达人」「达人360」两种导出", "入库：用户名 · 店铺 · 负责人 · 标签 · 更新时间", "达人360 一行多店铺 → 每店一行，负责人按顺序对应", "负责人少于店铺数 → 仅首店填负责人，其余留空", "店铺名 → 站点按已授权店铺换算", "「-」视为空"]} />
          {result && (
            <span>
              源文件 {result.source.toLocaleString()} 行 · 写入 {result.written.toLocaleString()} · 重复 {result.duplicate.toLocaleString()}
              {result.ownerUnknown > 0 && ` · 负责人留空 ${result.ownerUnknown.toLocaleString()}`}
              {result.bad > 0 && ` · 用户名无效 ${result.bad.toLocaleString()}`}
              {Object.keys(result.unknown_shops).length > 0 && <span className="text-red-600"> · 未识别店铺 {Object.entries(result.unknown_shops).map(([k, n]) => `${k || "（空）"} ${n}`).join("、")}</span>}
            </span>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-4 space-y-3 text-sm">
          <div className="flex items-center gap-2">
            <select aria-label="站点" className="h-8 rounded-md border px-2" value={site} onChange={(e) => setSite(e.target.value)}>
              {SITE_ORDER.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <Button size="sm" variant="outline" onClick={loadSnap} disabled={!!busy}><RotateCw className="h-4 w-4 mr-1" />插件快照</Button>
            <Help text={["快照 = 插件每天取一次的整站数据", "当前归属 = 归因同口径（按用户名），插件不可改", "360 负责人只作对照"]} />
          </div>
          {snap && stats && (
            <>
              <div className="flex flex-wrap gap-4">
                <span>达人 {snap.n.toLocaleString()}</span>
                <span>两边都有 {stats.both.toLocaleString()}（一致 {stats.same.toLocaleString()}）</span>
                <span>只有系统归属 {stats.onlySys.toLocaleString()}</span>
                <span>只有 360 {stats.only360.toLocaleString()}</span>
                <span>有标签 {stats.tagged.toLocaleString()}</span>
                <span className="text-muted-foreground">{new Date(snap.at).toLocaleString("zh-CN", { hour12: false })}</span>
              </div>
              {stats.diff.length > 0 && (
                <table className="text-xs">
                  <thead><tr className="text-muted-foreground"><th className="text-left pr-4">用户名</th><th className="text-left pr-4">系统归属</th><th className="text-left">360 负责人</th></tr></thead>
                  <tbody>{stats.diff.map(([h, o, o3]) => <tr key={h}><td className="pr-4">{h}</td><td className="pr-4">{o}</td><td>{o3}</td></tr>)}</tbody>
                </table>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
