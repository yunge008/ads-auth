import * as React from "react";
import { Pause, Pencil, Play, Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { BlockLoading } from "@/components/Loading";
import { PageNav } from "@/components/PageNav";
import { parseTags, type Music, type Product, type TagGroup } from "@/lib/video-post";
import { vpApi } from "@/lib/videoPostApi";
import { Pic } from "./shared";

/** 游标翻页的接口 → 可前后翻的页：读过的页留在内存，只往后读一页 */
function useCursorPages<T>(fetchPage: (token: string) => Promise<{ rows: T[]; next: string | null; total?: number | null }>, key: string, enabled: boolean) {
  const [pages, setPages] = React.useState<{ rows: T[]; next: string | null; total?: number | null }[]>([]);
  const [page, setPage] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState("");
  const seq = React.useRef(0);
  const get = React.useRef(fetchPage);
  get.current = fetchPage;
  const read = React.useCallback(async (token: string, at: number) => {
    const n = ++seq.current;
    setBusy(true); setErr("");
    try {
      const r = await get.current(token);
      if (n !== seq.current) return;
      setPages((p) => [...p.slice(0, at), r]); setPage(at);
    } catch (e) { if (n === seq.current) setErr((e as Error).message); } finally { if (n === seq.current) setBusy(false); }
  }, []);
  React.useEffect(() => { setPages([]); setPage(0); setErr(""); if (enabled) void read("", 0); }, [key, enabled, read]);
  const last = pages[pages.length - 1];
  const limit = last?.next ? pages.length : Math.max(0, pages.length - 1);
  const total = pages[0]?.total;
  return {
    rows: pages[page]?.rows ?? [], loaded: pages.length > 0, page, busy, err, limit,
    pages: Math.max(limit + 1, total ? Math.ceil(total / 10) : 1),
    go: (p: number) => (p < pages.length ? setPage(p) : last?.next ? void read(last.next, pages.length) : undefined),
    retry: () => void read(last?.next && page < pages.length ? last.next : "", last?.next ? pages.length : 0),
  };
}

function SearchBar({ label, placeholder, onSearch }: { label: string; placeholder: string; onSearch: (q: string) => void }) {
  const [q, setQ] = React.useState("");
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); onSearch(q.trim()); }}>
      <Input autoFocus aria-label={label} placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} />
      <Button type="submit" variant="outline" aria-label="搜索"><Search className="h-4 w-4" /></Button>
    </form>
  );
}
const LIST = "relative h-[min(520px,60vh)] overflow-auto rounded-md border";

export function ProductDialog({ accountId, onPick, onClose }: { accountId: string; onPick: (p: Product) => void; onClose: () => void }) {
  const [q, setQ] = React.useState("");
  const c = useCursorPages<Product>(async (page_token) => { const r = await vpApi.products({ account_id: accountId, q, page_token }); return { rows: r.products, next: r.next, total: r.total }; }, `${accountId}|${q}`, true);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-2xl">
        <DialogHeader><DialogTitle className="text-base">选商品</DialogTitle></DialogHeader>
        <SearchBar label="商品名或商品 ID" placeholder="商品名 / 商品 ID" onSearch={setQ} />
        <div className={LIST}>
          <BlockLoading show={c.busy} error={c.err} onRetry={c.retry} />
          {c.rows.map((p) => (
            <button key={p.id} type="button" onClick={() => onPick(p)} className="flex h-[52px] w-full items-center gap-3 border-b px-3 text-left text-sm hover:bg-accent focus-visible:bg-accent">
              <Pic url={p.image} className="h-10 w-10" />
              <span className="min-w-0 flex-1"><span className="block truncate" title={p.title}>{p.title}</span><span className="block text-xs text-muted-foreground tabular-nums">{p.id}</span></span>
              <span className="shrink-0 text-right tabular-nums">{p.price}{p.sales !== null && <span className="block text-xs text-muted-foreground">已售 {p.sales}</span>}</span>
            </button>
          ))}
          {c.loaded && !c.busy && !c.rows.length && <p className="p-10 text-center text-sm text-muted-foreground">没有商品</p>}
        </div>
        <div className="flex justify-end"><PageNav page={c.page} pages={c.pages} limit={c.limit} onPage={(p) => c.go(p)} disabled={c.busy} /></div>
      </DialogContent>
    </Dialog>
  );
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
export function MusicDialog({ accountId, onPick, onClose }: { accountId: string; onPick: (m: Music) => void; onClose: () => void }) {
  const [q, setQ] = React.useState("");
  const [playing, setPlaying] = React.useState("");
  const audio = React.useRef<HTMLAudioElement | null>(null);
  const sid = React.useRef("");
  const c = useCursorPages<Music>(async (page_token) => {
    const r = await vpApi.music({ account_id: accountId, q, page_token, search_id: page_token ? sid.current : "" });
    sid.current = r.search_id;
    return { rows: r.music, next: r.next };
  }, `${accountId}|${q}`, !!q);
  const stop = () => { audio.current?.pause(); setPlaying(""); };
  React.useEffect(() => () => audio.current?.pause(), []);
  React.useEffect(stop, [q, c.page]);
  const toggle = (m: Music) => {
    if (playing === m.id) return stop();
    audio.current?.pause();
    const a = new Audio(m.play!);
    a.onended = () => setPlaying("");
    audio.current = a;
    setPlaying(m.id);
    a.play().catch(() => { if (audio.current === a) { setPlaying(""); toast.error("试听失败"); } });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-2xl">
        <DialogHeader><DialogTitle className="text-base">选音乐</DialogTitle></DialogHeader>
        <SearchBar label="歌名 / 歌手 / 风格" placeholder="歌名 / 歌手 / 风格" onSearch={setQ} />
        <div className={LIST}>
          <BlockLoading show={c.busy} error={c.err} onRetry={c.retry} />
          {c.rows.map((m) => (
            <div key={m.id} className="flex h-[52px] items-center gap-3 border-b px-3 text-sm hover:bg-accent">
              <Button size="icon" variant="outline" className="h-8 w-8 rounded-full" disabled={!m.play} aria-label={`${playing === m.id ? "停止" : "试听"} ${m.title}`} onClick={() => toggle(m)}>{playing === m.id ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}</Button>
              <button type="button" className="flex h-full min-w-0 flex-1 items-center gap-3 text-left" onClick={() => onPick(m)}>
                <Pic url={m.cover} className="h-10 w-10" />
                <span className="min-w-0 flex-1"><span className="block truncate" title={m.title}>{m.title}</span><span className="block truncate text-xs text-muted-foreground">{m.author}</span></span>
                <span className="shrink-0 tabular-nums text-muted-foreground">{m.duration ? mmss(m.duration) : ""}</span>
              </button>
            </div>
          ))}
          {!c.busy && !c.err && !c.rows.length && <p className="p-10 text-center text-sm text-muted-foreground">{c.loaded ? "没有结果" : "输入关键词搜索"}</p>}
        </div>
        <div className="flex justify-end"><PageNav page={c.page} pages={c.pages} limit={c.limit} onPage={(p) => c.go(p)} disabled={c.busy || !c.loaded} /></div>
      </DialogContent>
    </Dialog>
  );
}

const PER = 8;
export function TagDialog({ groups, reload, onClose }: { groups: TagGroup[]; reload: () => Promise<void>; onClose: () => void }) {
  const [cur, setCur] = React.useState<{ id?: string; name: string; tags: string } | null>(groups.length ? null : { name: "", tags: "" });
  const [del, setDel] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [page, setPage] = React.useState(0);
  const pages = Math.max(1, Math.ceil(groups.length / PER)), p = Math.min(page, pages - 1);
  const run = async (f: () => Promise<unknown>, after: () => void) => {
    setBusy(true);
    try { await f(); await reload(); after(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const tags = parseTags(cur?.tags ?? "");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-lg">
        <DialogHeader><DialogTitle className="text-base">标签组</DialogTitle></DialogHeader>
        {cur ? (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void run(() => vpApi.saveTags({ id: cur.id, name: cur.name, tags }), () => setCur(null)); }}>
            <Input autoFocus aria-label="组名" placeholder="组名" maxLength={30} value={cur.name} onChange={(e) => setCur({ ...cur, name: e.target.value })} />
            <Textarea aria-label="标签" placeholder="#ring #gift" rows={3} value={cur.tags} onChange={(e) => setCur({ ...cur, tags: e.target.value })} />
            <div className="flex items-center justify-end gap-2"><span className="mr-auto text-xs text-muted-foreground">{tags.length} 个标签</span>
              <Button type="button" variant="ghost" onClick={() => (groups.length ? setCur(null) : onClose())}>返回</Button><Button type="submit" disabled={busy || !cur.name.trim() || !tags.length}>保存</Button></div>
          </form>
        ) : (
          <>
            <div className="min-h-[360px]">
              {groups.slice(p * PER, p * PER + PER).map((g) => (
                <div key={g.id} className="flex h-11 items-center gap-2 border-b text-sm">
                  <span className="w-28 shrink-0 truncate font-medium" title={g.name}>{g.name}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground" title={g.tags.map((t) => `#${t}`).join(" ")}>{g.tags.map((t) => `#${t}`).join(" ")}</span>
                  {del === g.id ? <Button size="sm" variant="destructive" className="h-7" disabled={busy} onBlur={() => setDel("")} autoFocus onClick={() => void run(() => vpApi.deleteTags(g.id), () => setDel(""))}>确认删除</Button> : <>
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`改 ${g.name}`} onClick={() => setCur({ id: g.id, name: g.name, tags: g.tags.map((t) => `#${t}`).join(" ") })}><Pencil className="h-3.5 w-3.5" /></Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`删除 ${g.name}`} onClick={() => setDel(g.id)}><Trash2 className="h-3.5 w-3.5" /></Button></>}
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between"><Button size="sm" onClick={() => setCur({ name: "", tags: "" })}><Plus className="h-4 w-4" />新建</Button><PageNav page={p} pages={pages} onPage={setPage} /></div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
