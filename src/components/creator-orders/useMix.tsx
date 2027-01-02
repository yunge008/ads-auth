// 混剪登记：列表一次读全（约 1,500 条），预览弹窗右侧登记 / 删除 / 下载；批量下载
import * as React from "react";
import { toast } from "sonner";
import { Download } from "lucide-react";
import { MixTable, SiteTag } from "./parts";
import type { Mix } from "@/lib/mat";
import { bySiteOrder } from "@/lib/sites";
import { downloadVideo, type VideoInfo } from "@/lib/tikwm";
import type { MediaResp } from "@/components/VideoMedia";

export type Api = <T>(body: Record<string, unknown>) => Promise<T>;
type MixResp = { rows: Mix[]; accounts: [string, string][]; me: { name: string; power: boolean } };

export const MAX_BATCH = 20;

export function useMix(api: Api) {
  const [data, setData] = React.useState<MixResp | null>(null);
  const [err, setErr] = React.useState("");
  const load = React.useCallback(
    () => api<MixResp>({ action: "mix_list" }).then((r) => { setData(r); setErr(""); }).catch((e) => setErr((e as Error).message)),
    [api],
  );
  React.useEffect(() => { void load(); }, [load]);
  const byVid = React.useMemo(() => {
    const m = new Map<string, Mix[]>();
    for (const r of data?.rows ?? []) (m.get(r[1]) ?? m.set(r[1], []).get(r[1])!).push(r);
    return m;
  }, [data]);

  // 官方直链兜底：经本站中转（浏览器直连官方 CDN 不允许跨域读取）
  const official = React.useCallback(
    async (v: VideoInfo) => {
      const r = await api<MediaResp>({ action: "media", vids: [[v.site, v.vid]], creators: [], pids: [] });
      const u = r.v[v.vid]?.[1], sig = u ? r.sig?.[u] : null;
      return u && sig ? `/api/public/hooks/co-media?u=${encodeURIComponent(u)}&s=${sig}` : null;
    },
    [api],
  );
  const download = React.useCallback((v: VideoInfo) => downloadVideo(v, () => official(v)), [official]);

  // 勾选批量下载
  const [picked, setPicked] = React.useState<Map<string, VideoInfo>>(new Map());
  const [prog, setProg] = React.useState("");
  const toggle = (v: VideoInfo) =>
    setPicked((p) => {
      const n = new Map(p);
      if (n.has(v.vid)) n.delete(v.vid);
      else if (n.size >= MAX_BATCH) toast.warning(`每次最多 ${MAX_BATCH} 条`);
      else n.set(v.vid, v);
      return n;
    });
  const runBatch = async () => {
    const list = [...picked.values()], bad: string[] = [];
    let hd = 0;
    for (const [i, v] of list.entries()) {
      setProg(`${i + 1} / ${list.length}`);
      try { const s = await download(v); if (Math.min(s.w, s.h) >= 1080) hd++; } catch (e) { bad.push(`${v.vid}：${(e as Error).message}`); }
    }
    setProg("");
    setPicked(new Map(list.filter((v) => bad.some((b) => b.startsWith(v.vid))).map((v) => [v.vid, v])));
    if (bad.length) toast.error(`${bad.length} 条没下载成，已保留勾选`, { description: <span className="whitespace-pre-line">{bad.join("\n")}</span>, duration: 15_000 });
    if (list.length > bad.length) toast.success(`已下载 ${list.length - bad.length} 条，其中 1080P 及以上 ${hd} 条`);
  };
  const check = (v: VideoInfo) => (
    <input type="checkbox" aria-label={`选择 ${v.vid}`} checked={picked.has(v.vid)} disabled={!!prog} onChange={() => toggle(v)} className="h-4 w-4 shrink-0" />
  );
  const batch = picked.size > 0 && (
    <span className="inline-flex items-center gap-1">
      <button type="button" disabled={!!prog} onClick={() => void runBatch()} className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-sm text-primary-foreground disabled:opacity-60">
        <Download aria-hidden className="h-3.5 w-3.5" />{prog ? `下载中 ${prog}` : `下载 ${picked.size} 条`}
      </button>
      {!prog && <button type="button" onClick={() => setPicked(new Map())} className="h-7 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted">取消</button>}
    </span>
  );

  const aside = (v: VideoInfo) => <MixPanel key={`mix${v.vid}`} v={v} data={data} err={data ? "" : err} list={byVid.get(v.vid) ?? []} api={api} reload={load} download={download} />;
  return { byVid, err, load, check, batch, aside, ready: !!data };
}

function MixPanel({ v, data, err, list, api, reload, download }: {
  v: VideoInfo; data: MixResp | null; err: string; list: Mix[]; api: Api; reload: () => Promise<unknown>; download: (v: VideoInfo) => Promise<{ w: number; h: number }>;
}) {
  const [acc, setAcc] = React.useState("");
  const [out, setOut] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [dl, setDl] = React.useState("");
  const left = (data?.accounts ?? [])
    .filter(([s, a]) => !list.some((m) => m[2] === s && m[3].toLowerCase() === a.toLowerCase()))
    .sort((a, b) => bySiteOrder(a[0], b[0]) || a[1].localeCompare(b[1]));
  const run = (body: Record<string, unknown>, ok: string) => {
    setBusy(true);
    api(body).then(async () => { await reload(); toast.success(ok); setAcc(""); setOut(""); }).catch((e) => toast.error((e as Error).message)).finally(() => setBusy(false));
  };
  return (
    <div className="grid content-start gap-3 text-sm">
      <div>
        <div className="font-medium">{v.name || "—"}</div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground"><SiteTag s={v.site} />{v.sku}</div>
      </div>
      <button
        type="button"
        disabled={!!dl && dl !== "!"}
        onClick={() => {
          setDl("下载中…");
          download(v).then((s) => { setDl(""); toast.success(`已下载 ${s.w}×${s.h}`); }).catch((e) => { setDl("!"); toast.error(`下载失败：${(e as Error).message}`); });
        }}
        className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-primary-foreground disabled:opacity-60"
      >
        <Download aria-hidden className="h-4 w-4" />{dl && dl !== "!" ? dl : "下载最高清晰度"}
      </button>
      <h3 className="border-t pt-3 font-medium">混剪到</h3>
      {err && <p role="alert" className="text-destructive">混剪登记读取失败：{err} <button type="button" onClick={() => void reload()} className="underline">重试</button></p>}
      {list.length > 0 && (
        <div className="-mx-2 max-h-56 overflow-auto">
          <MixTable list={list} canDelete={(m) => !busy && !!data && (data.me.power || m[7] === data.me.name || m[4] === data.me.name)} onDelete={(m) => run({ action: "mix_del", id: m[0] }, "已删除")} />
        </div>
      )}
      <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); const [s, a] = JSON.parse(acc) as [string, string]; run({ action: "mix_add", vid: v.vid, site: s, account: a, out_vid: out.trim() }, "已登记"); }}>
        <select aria-label="剪到的账号" value={acc} onChange={(e) => setAcc(e.target.value)} className="h-9 rounded-md border bg-background px-2">
          <option value="">选择账号</option>
          {[...new Set(left.map((x) => x[0]))].map((s) => (
            <optgroup key={s} label={s}>{left.filter((x) => x[0] === s).map((x) => <option key={x[1]} value={JSON.stringify(x)}>{x[1]}</option>)}</optgroup>
          ))}
        </select>
        <div className="flex gap-2">
          <input aria-label="成片 VID（选填）" placeholder="成片 VID（选填）" inputMode="numeric" value={out} onChange={(e) => setOut(e.target.value.replace(/\D/g, ""))} className="h-9 min-w-0 flex-1 rounded-md border bg-background px-2" />
          <button type="submit" disabled={!acc || busy} className="h-9 rounded-md border px-4 hover:bg-muted disabled:opacity-50">登记</button>
        </div>
      </form>
    </div>
  );
}
