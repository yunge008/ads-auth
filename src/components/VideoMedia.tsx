// 素材封面 / 视频预览（0102.864 从达人出单抽出，达人出单与投放分析共用）。
// 封面、播放地址现取现用，不入库；只取页面显示到的行；直链打不开时改走本站中转，再打不开用 TikTok 官方播放器。
import * as React from "react";
import { ExternalLink, Play } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { deliveryLabel } from "@/lib/delivery-status";

/** TikTok 官方嵌入播放器（视频直链过期或打不开时用） */
const playerUrl = (vid: string) =>
  `https://www.tiktok.com/player/v1/${vid}?autoplay=1&music_info=0&description=1`;
/** 封面 / 视频直链约 6 小时过期：页面内缓存 5 小时 */
const MEDIA_TTL = 5 * 3600_000;

export type MediaReq = { vids: [string, string][]; creators: [string, string][]; pids: [string, string][] };
export type MediaResp = {
  v: Record<string, [string | null, string | null]>;
  a: Record<string, string | null>;
  s?: Record<string, string>;
  sig?: Record<string, string>;
  p?: Record<string, [string | null, string | null] | null>;
  t?: Record<string, string>;
};
type Media = {
  /** VID → [封面, 直链, 取到时间] */
  v: Record<string, [string | null, string | null, number]>;
  /** 站点|用户名 → 头像；null = 取不到，显示首字母 */
  a: Record<string, string | null>;
  s: Record<string, string>;
  sig: Record<string, string>;
  p: Record<string, [string | null, string | null] | null>;
  t: Record<string, string>;
};

const TONE: Record<string, string> = {
  DELIVERING: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300",
  LEARNING: "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300",
  IN_QUEUE: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300",
  AUTHORIZATION_NEEDED: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  UNAVAILABLE: "bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300",
  REJECTED: "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300",
};
export function DeliveryTag({ s }: { s?: string | null }) {
  const t = deliveryLabel(s);
  return (
    <small
      aria-label={`投放状态：${t}`}
      className={`w-fit shrink-0 whitespace-nowrap rounded px-1 text-[11px] leading-[17px] ${TONE[String(s ?? "").toUpperCase()] ?? "bg-muted text-muted-foreground"}`}
    >
      {t}
    </small>
  );
}

/**
 * 渲染时用 cover(站点, VID) 或往 need 里登记要取的头像 / 主图，渲染后统一去取；页面里放一次 dialog。
 * need 每次渲染重建，所以 useMedia 要在用它的组件里每次渲染都调用。
 */
export type PreviewInfo = { site: string; vid: string; sku?: string | null; name?: string | null };
/** aside：弹窗右侧内容（达人出单：下载 + 混剪登记）；不传就只有视频 */
export function useMedia(load: (req: MediaReq) => Promise<MediaResp>, aside?: (v: PreviewInfo) => React.ReactNode) {
  const [media, setMedia] = React.useState<Media>({ v: {}, a: {}, s: {}, sig: {}, p: {}, t: {} });
  // 浏览器直连 TikTok CDN 失败一次后，全部改走本站中转（1214.613）
  const [proxyAll, setProxyAll] = React.useState(false);
  const [broken, setBroken] = React.useState<Set<string>>(new Set());
  const [preview, setPreview] = React.useState<(PreviewInfo & { play: string | null }) | null>(null);
  const [playFailed, setPlayFailed] = React.useState(false);
  const pending = React.useRef<Set<string>>(new Set());
  const loadRef = React.useRef(load);
  loadRef.current = load;
  const need: MediaReq = { vids: [], creators: [], pids: [] };

  const px = (u: string) =>
    proxyAll && media.sig[u]
      ? `/api/public/hooks/co-media?u=${encodeURIComponent(u)}&s=${media.sig[u]}`
      : u;
  const imgFail = (u: string) => {
    if (!proxyAll && media.sig[u]) setProxyAll(true);
    else setBroken((b) => new Set(b).add(u));
  };

  const open = (v: PreviewInfo) => {
    const m = media.v[v.vid];
    setPreview({ ...v, play: m && Date.now() - m[2] < MEDIA_TTL ? m[1] : null });
    setPlayFailed(false);
  };
  const cover = (site: string, vid: string, info?: Partial<PreviewInfo>) => {
    if (vid === "-1")
      return <span aria-hidden className="block h-9 w-[27px] shrink-0 rounded bg-muted" />;
    const m = media.v[vid];
    if (!m || Date.now() - m[2] > MEDIA_TTL) need.vids.push([site, vid]);
    const thumb = m?.[0];
    return (
      <button
        type="button"
        aria-label={`预览视频 ${vid}`}
        onClick={(e) => {
          e.stopPropagation();
          open({ ...info, site, vid });
        }}
        className="group relative block h-9 w-[27px] shrink-0 overflow-hidden rounded bg-muted ring-primary hover:ring-2 focus-visible:ring-2"
      >
        {thumb && !broken.has(thumb) ? (
          <img
            src={px(thumb)}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => imgFail(thumb)}
            className="h-full w-full object-cover"
          />
        ) : null}
        <Play
          aria-hidden
          className="absolute inset-0 m-auto h-3 w-3 fill-white text-white opacity-80 drop-shadow"
        />
      </button>
    );
  };

  // 渲染完再取：need 在渲染过程中才填满，所以每次渲染后比一次
  const [needKey, setNeedKey] = React.useState("");
  React.useEffect(() => {
    const k = JSON.stringify(need);
    setNeedKey((p) => (p === k ? p : k));
  });
  React.useEffect(() => {
    if (!needKey) return;
    const n = JSON.parse(needKey) as MediaReq;
    const pend = pending.current;
    const vids = n.vids.filter(([, v]) => !pend.has(`v:${v}`)).slice(0, 300);
    const creators = n.creators.filter(([c, h]) => !pend.has(`a:${c}|${h}`)).slice(0, 100);
    const pids = [...new Map(n.pids.map((x) => [`${x[0]}|${x[1]}`, x])).values()]
      .filter(([c, p]) => !pend.has(`p:${c}|${p}`))
      .slice(0, 60);
    if (!vids.length && !creators.length && !pids.length) return;
    const keys = [
      ...vids.map(([, v]) => `v:${v}`),
      ...creators.map(([c, h]) => `a:${c}|${h}`),
      ...pids.map(([c, p]) => `p:${c}|${p}`),
    ];
    keys.forEach((k) => pend.add(k));
    loadRef
      .current({ vids, creators, pids })
      .then((r) => {
        const now = Date.now();
        setMedia((m) => ({
          v: {
            ...m.v,
            ...Object.fromEntries(
              vids.map(([, id]) => [id, [r.v[id]?.[0] ?? null, r.v[id]?.[1] ?? null, now]]),
            ),
          },
          a: { ...m.a, ...r.a },
          s: { ...m.s, ...(r.s ?? {}) },
          sig: { ...m.sig, ...(r.sig ?? {}) },
          p: { ...m.p, ...(r.p ?? {}) },
          t: { ...m.t, ...(r.t ?? {}) },
        }));
      })
      .catch((e) => console.warn("[media]", (e as Error).message))
      .finally(() => keys.forEach((k) => pend.delete(k)));
  }, [needKey]);

  const dialog = (
    <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
      <DialogContent className={`max-h-[96vh] w-auto gap-2 overflow-auto p-3 ${aside ? "max-w-[min(94vw,880px)]" : "max-w-[min(92vw,420px)]"}`}>
        <DialogTitle className="flex items-center gap-2 pr-6 font-mono text-sm font-normal">
          {preview?.vid}
          <a
            href={preview ? `https://www.tiktok.com/@_/video/${preview.vid}` : undefined}
            target="_blank"
            rel="noreferrer"
            aria-label="在 TikTok 打开"
            title="在 TikTok 打开"
            className="text-muted-foreground hover:text-foreground"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </DialogTitle>
        <div className={aside ? "grid gap-4 md:grid-cols-[auto_minmax(300px,1fr)]" : undefined}>
        {preview &&
          (preview.play && !playFailed ? (
            <video
              key={preview.play}
              src={px(preview.play)}
              controls
              autoPlay
              playsInline
              onError={() => {
                if (!proxyAll && preview.play && media.sig[preview.play]) setProxyAll(true);
                else setPlayFailed(true);
              }}
              className={`max-h-[80vh] rounded bg-black ${aside ? "mx-auto max-w-full" : "w-full"}`}
            />
          ) : (
            <iframe
              key={preview.vid}
              src={playerUrl(preview.vid)}
              title={`视频 ${preview.vid}`}
              allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
              allowFullScreen
              className="h-[min(80vh,700px)] w-[min(88vw,394px)] rounded"
            />
          ))}
        {preview && aside?.(preview)}
        </div>
      </DialogContent>
    </Dialog>
  );
  return { media, px, broken, imgFail, cover, open, dialog, need };
}
