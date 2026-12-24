import * as React from "react";
import { ExternalLink, ImagePlus, Loader2, Music2, Settings2, ShoppingBag, Upload, X } from "lucide-react";
import { toast } from "sonner";
import * as SliderPrimitive from "@radix-ui/react-slider";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ListingTitle, shortSku } from "@/components/ListingTitle";
import { LoadError } from "@/components/Loading";
import { editVideo, needsEdit, thumbOf, videoMime } from "@/lib/video-edit";
import { addMusic, canAddMusic, loadTrack, type Track } from "@/lib/video-music";
import { addTags, ANCHOR_MAX, anchorDefault, anchorError, CAPTION_MAX, captionError, COVER_MAX, isAnchorDefault, isLive, needsAuth, nextSlot, scheduleError, slotIso, STATUS_LABEL, VIDEO_MAX, type Account, type Job, type Music, type Product, type TagGroup } from "@/lib/video-post";
import { uploadVideo, vpApi, type JobInput } from "@/lib/videoPostApi";
import { videoUrl } from "./JobsPanel";
import { MusicTrim } from "./MusicTrim";
import { MusicDialog, ProductDialog, TagDialog } from "./PickDialogs";
import { accName, Help, SEL, ZoomPic } from "./shared";
import { SlotPicker } from "./SlotPicker";

type Video = { file: File; mime: string; url: string; /** 秒；0 = 浏览器解不了这个编码，只能原样上传 */ duration: number };
type Cover = { kind: "frame"; at: number; thumb?: string } | { kind: "image"; file: Blob; url: string; thumb?: string };
const t1 = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

/** 一行一个字段：左标签右控件 */
function Row({ label, help, children }: { label: string; help?: string[]; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] items-start gap-3">
      <div className="flex h-9 items-center gap-1 text-sm font-medium">{label}{help && <Help label={`${label}说明`} text={help} />}</div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export type Tracked = Pick<Job, "id" | "status" | "mode" | "username" | "video_id" | "error" | "created_at">;

export function ComposePanel({ accounts, error, onRetry, reuse, tracked, onCreated, onGoAccounts, onGoJobs }: {
  accounts: Account[] | null; error: string; onRetry: () => void; reuse: { job: Job; n: number } | null; tracked: Tracked[]; onCreated: (j: Tracked) => void; onGoAccounts: () => void; onGoJobs: () => void;
}) {
  const [acc, setAcc] = React.useState("");
  const [video, setVideo] = React.useState<Video | null>(null);
  const [trim, setTrim] = React.useState<[number, number]>([0, 0]);
  const [sound, setSound] = React.useState<"own" | "library">("own");
  const [volume, setVolume] = React.useState(100);
  const [music, setMusic] = React.useState<Music | null>(null);
  /** 解码好的音乐（能选段、能跟视频同步放）；读不到就只能整首交给 TikTok 配 */
  const [track, setTrack] = React.useState<Track | null>(null);
  const [trackErr, setTrackErr] = React.useState("");
  const [trackRound, setTrackRound] = React.useState(0);
  const [from, setFrom] = React.useState(0);
  const song = React.useRef<HTMLAudioElement | null>(null);
  const [cover, setCover] = React.useState<Cover | null>(null);
  const [caption, setCaption] = React.useState("");
  const [product, setProduct] = React.useState<(Pick<Product, "id" | "title" | "image"> & { skus?: string[] }) | null>(null);
  const [anchor, setAnchor] = React.useState(anchorDefault(null));
  const [ai, setAi] = React.useState(false);
  const [mode, setMode] = React.useState<"schedule" | "now">("schedule");
  const [at, setAt] = React.useState(() => nextSlot());
  const [groups, setGroups] = React.useState<TagGroup[]>([]);
  const [dialog, setDialog] = React.useState<"" | "product" | "music" | "tags" | "confirm">("");
  const [step, setStep] = React.useState<{ text: string; p: number } | null>(null);
  const [tried, setTried] = React.useState(false);
  const [doneId, setDoneId] = React.useState("");
  const done = tracked.find((t) => t.id === doneId);
  const [pending, setPending] = React.useState<Job | null>(null);
  /** 每次填表一个编号：重复提交同一张表单，服务端只收一次 */
  const formKey = React.useRef(crypto.randomUUID());
  const abort = React.useRef<AbortController | null>(null);
  const player = React.useRef<HTMLVideoElement>(null);
  const gain = React.useRef<{ ctx: AudioContext; node: GainNode } | null>(null);
  /** 已传好但还没建成任务的视频：只改文案 / 商品再提交时不用重传 */
  const sent = React.useRef<{ key: string; id: string } | null>(null);

  const account = accounts?.find((a) => a.id === acc);
  React.useEffect(() => {
    if (!accounts) return;
    if (!accounts.some((a) => a.id === acc)) setAcc(accounts.length === 1 ? accounts[0].id : "");
  }, [accounts, acc]);
  // 小黄车文案默认当地语言；用户自己改过的不动
  const region = account?.region;
  React.useEffect(() => { if (region !== undefined) setAnchor((x) => (isAnchorDefault(x) ? anchorDefault(region) : x)); }, [region]);
  // 选了曲库音乐：读下来解码
  const lib = sound === "library";
  React.useEffect(() => {
    setTrack(null); setTrackErr(""); setFrom(0);
    if (!lib || !music?.play) return;
    const ac = new AbortController();
    let url = "";
    loadTrack(music, ac.signal).then((t) => { url = t.url; if (ac.signal.aborted) URL.revokeObjectURL(url); else { song.current = new Audio(url); setTrack(t); } })
      .catch((e) => { if (!ac.signal.aborted) setTrackErr((e as Error).message || "读取失败"); });
    return () => { ac.abort(); song.current?.pause(); song.current = null; if (url) URL.revokeObjectURL(url); };
  }, [lib, music, trackRound]);
  const len = trim[1] - trim[0], total = track?.buf.duration ?? 0;
  React.useEffect(() => { setFrom((x) => Math.min(x, Math.max(0, Math.floor((total - len) * 10) / 10))); }, [len, total]);
  /** 选了起点 → 音乐合进视频；从头开始 → 交给 TikTok 按 music_id 配 */
  const mixed = lib && !!track && !!video?.duration && from >= 0.1;
  /** 音乐跟着视频走：位置差 0.2 秒以上才拉回，免得卡顿 */
  const follow = (force = false) => {
    const el = player.current, a = song.current;
    if (!el || !a) return;
    const want = from + el.currentTime - trim[0];
    if (el.paused || want < 0 || want >= a.duration) return a.pause();
    if (force || Math.abs(a.currentTime - want) > 0.2) a.currentTime = want;
    if (a.paused) void a.play().catch(() => {});
  };
  const playFromStart = () => { const el = player.current; if (el) { el.currentTime = trim[0]; void el.play().catch(() => {}); } };

  const loadTags = React.useCallback(async () => { try { setGroups((await vpApi.tags()).groups); } catch { /* 标签组读不到不影响发布 */ } }, []);
  React.useEffect(() => { void loadTags(); }, [loadTags]);

  const applyReuse = (j: Job) => {
    const same = !!j.account_id && !!accounts?.some((a) => a.id === j.account_id);
    setAcc(same ? j.account_id! : "");
    setCaption(j.caption); setAnchor(j.anchor_title); setAi(j.is_ai); setProduct(same ? { id: j.product_id, title: j.product_title, image: j.product_image } : null);
    if (j.music_id) { setSound("library"); setMusic({ id: j.music_id, title: j.music_title ?? j.music_id, author: "", cover: null, duration: 0, play: null, relay: null }); } else { setSound(j.music_title ? "library" : "own"); setMusic(null); } // 有歌名没 ID = 当时合进了视频，要重选音乐
    setDoneId(""); setTried(false);
  };
  // 复制到新建：表单里已有内容先问，正在上传时不动
  const seenReuse = React.useRef(0);
  React.useEffect(() => {
    if (!reuse || !accounts || reuse.n === seenReuse.current) return;
    seenReuse.current = reuse.n;
    if (abort.current) toast.error("正在上传，等这条提交完再复制");
    else if (!doneId && (caption.trim() || product || !isAnchorDefault(anchor))) setPending(reuse.job);
    else applyReuse(reuse.job);
  }, [reuse, accounts]); // eslint-disable-line react-hooks/exhaustive-deps

  // 换视频 / 离开时释放内存里的文件（只看地址：读到时长后 video 对象会换，文件还在用）
  const videoUrlNow = video?.url, coverUrlNow = cover?.kind === "image" ? cover.url : undefined;
  React.useEffect(() => () => { if (videoUrlNow) URL.revokeObjectURL(videoUrlNow); }, [videoUrlNow]);
  React.useEffect(() => () => { if (coverUrlNow) URL.revokeObjectURL(coverUrlNow); }, [coverUrlNow]);
  React.useEffect(() => () => { abort.current?.abort(); void gain.current?.ctx.close(); }, []);
  React.useEffect(() => {
    if (!step) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [step]);

  const pick = (f: File | undefined) => {
    if (!f) return;
    const mime = videoMime(f);
    if (!mime) return void toast.error("只支持 MP4 / MOV / WebM");
    if (!f.size || f.size > VIDEO_MAX) return void toast.error(f.size ? "视频超过 500MB" : "文件是空的");
    sent.current = null;
    setTrim([0, 0]); setCover(null); setVolume(100); setDoneId("");
    setVideo({ file: f, mime, url: URL.createObjectURL(f), duration: 0 });
  };
  const onMeta = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const d = e.currentTarget.duration;
    if (!Number.isFinite(d) || !e.currentTarget.videoWidth) return;
    setVideo((v) => v && { ...v, duration: d }); setTrim([0, d]);
  };
  const onFrame = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const el = e.currentTarget;
    setCover((c) => c ?? { kind: "frame", at: el.currentTime, thumb: thumbOf(el) });
  };
  // 音量 >100% 只有 WebAudio 能预览；选了曲库音乐时原声静音
  const level = sound === "library" ? 0 : volume / 100;
  React.useEffect(() => { if (gain.current) gain.current.node.gain.value = level; if (player.current) player.current.muted = level === 0; }, [level, video]);
  const onPlay = () => {
    const el = player.current;
    if (!el) return;
    if (el.currentTime < trim[0] - 0.05 || el.currentTime >= trim[1] - 0.05) el.currentTime = trim[0];
    if (!gain.current && volume !== 100) {
      try {
        const ctx = new AudioContext(), node = ctx.createGain();
        ctx.createMediaElementSource(el).connect(node).connect(ctx.destination);
        node.gain.value = level;
        gain.current = { ctx, node };
      } catch { /* 预览音量失败不影响成片 */ }
    }
    void gain.current?.ctx.resume();
    follow(true);
  };
  const onTime = () => { const el = player.current; follow(); if (el && !el.paused && trim[1] && el.currentTime >= trim[1]) { el.pause(); el.currentTime = trim[1]; } };
  const setRange = (v: number[]) => {
    const [a, b] = v;
    if (b - a < 1) return;
    const el = player.current;
    if (el) { el.pause(); el.currentTime = a !== trim[0] ? a : b; }
    setTrim([a, b]);
    setCover((c) => (c?.kind === "frame" && (c.at < a || c.at > b) ? null : c));
  };
  const grab = () => { const el = player.current; if (el) { el.pause(); setCover({ kind: "frame", at: Math.min(trim[1], Math.max(trim[0], el.currentTime)), thumb: thumbOf(el) }); } };
  const pickCover = async (f: File | undefined) => {
    if (!f) return;
    if (!["image/jpeg", "image/png"].includes(f.type)) return void toast.error("封面只支持 JPG / PNG");
    if (f.size > COVER_MAX) return void toast.error("封面超过 10MB");
    const url = URL.createObjectURL(f), img = new Image();
    img.src = url;
    try { await img.decode(); } catch { URL.revokeObjectURL(url); return void toast.error("图片打不开"); }
    const r = img.naturalWidth / img.naturalHeight;
    if (r < 9 / 16 - 0.01 || r > 16 / 9 + 0.01) { URL.revokeObjectURL(url); return void toast.error("封面比例要在 9:16 到 16:9 之间"); }
    setCover({ kind: "image", file: f, url, thumb: thumbOf(img) });
  };

  const errs = {
    acc: !account ? "选账号" : needsAuth(account) ? "账号要重新授权" : null,
    video: !video ? "选视频" : null,
    caption: captionError(caption),
    product: !product ? "选商品" : null,
    anchor: anchorError(anchor),
    music: sound === "library" && !music ? "选音乐" : null,
    time: mode === "schedule" ? scheduleError(slotIso(at.date, at.slot)) : null,
  };
  const bad = Object.values(errs).find(Boolean);
  const E = (k: keyof typeof errs) => ((tried || (k === "anchor" && !!anchor) || (k === "caption" && caption.length > CAPTION_MAX)) && errs[k] ? <p role="alert" className="mt-1 text-xs text-red-700">{errs[k]}</p> : null);

  const submit = async () => {
    if (abort.current) return; // 双击确认按钮只提交一次（要同步判断，state 来不及）
    const v = video!, a = account!, p = product!;
    const ac = new AbortController();
    abort.current = ac;
    player.current?.pause();
    try {
      const spec = { start: trim[0], end: trim[1], duration: v.duration, volume: sound === "library" ? 100 : volume };
      const mix = mixed && track ? { buf: track.buf, from } : null;
      const editing = v.duration > 0 && (needsEdit(spec) || !!mix);
      const key = JSON.stringify([a.id, v.url, editing ? spec : null, mix ? [music?.id, from] : null]);
      let upId = sent.current?.key === key ? sent.current.id : "";
      if (!upId) {
        let f = v.file, mime = v.mime;
        if (editing) {
          setStep({ text: "处理视频", p: 0 });
          if (mix && !(await canAddMusic())) throw new Error("这个浏览器不能把音乐合进视频：音乐从 0:00 开始，或换 Windows / Mac 的新版 Chrome");
          f = await editVideo(v.file, mix ? { ...spec, volume: 0 } : spec, (x) => setStep({ text: "处理视频", p: x * 100 }), ac.signal);
          if (mix) f = await addMusic(f, mix.buf, mix.from, ac.signal);
          mime = "video/mp4";
          if (f.size > VIDEO_MAX) throw new Error("处理后的视频超过 500MB");
        }
        setStep({ text: "上传视频", p: 0 });
        upId = await uploadVideo(a.id, f, mime, (x) => setStep({ text: "上传视频", p: x * 100 }), ac.signal);
        sent.current = { key, id: upId };
      }
      setStep({ text: "提交预审", p: 100 });
      const body: JobInput = {
        client_key: formKey.current, account_id: a.id, upload_id: upId, mode, caption, product_id: p.id, product_title: p.title, product_image: p.image, anchor_title: anchor.trim(), is_ai: ai, thumb: cover?.thumb,
        duration_ms: v.duration ? Math.floor((trim[1] - trim[0]) * 1000) : null,
        ...(mode === "schedule" ? { scheduled_at: slotIso(at.date, at.slot) } : {}),
        ...(sound === "library" && music ? { ...(mix ? {} : { music_id: music.id }), music_title: `${[music.title, music.author].filter(Boolean).join(" · ")}${mix ? `（${t1(from)} 起，已合进视频）` : ""}` } : {}),
      };
      if (cover?.kind === "image") body.cover_uri = (await vpApi.cover(a.id, cover.file, ac.signal)).cover_uri;
      else if (cover) body.cover_ms = Math.min(body.duration_ms ?? 0, Math.max(0, Math.round((cover.at - trim[0]) * 1000)));
      if (ac.signal.aborted) throw new Error("已停止");
      const r = await vpApi.createJob(body);
      sent.current = null;
      formKey.current = crypto.randomUUID();
      onCreated({ id: r.id, status: "prechecking", mode, username: a.username, video_id: null, error: null, created_at: new Date().toISOString() });
      setDoneId(r.id);
      setTried(false);
    } catch (e) {
      if (ac.signal.aborted) toast("已停止"); else toast.error((e as Error).message);
    } finally { setStep(null); abort.current = null; }
  };
  const start = () => {
    setTried(true);
    if (bad) return void toast.error(bad);
    if (mode === "now") setDialog("confirm"); else void submit();
  };
  const reset = (keepVideo: boolean) => {
    setDoneId(""); setTried(false);
    if (keepVideo) { setAcc(""); setProduct(null); return; }
    setVideo(null); setCover(null); setCaption(""); setProduct(null); setAnchor(anchorDefault(region)); setMusic(null); setSound("own"); setVolume(100); setAi(false);
  };

  if (accounts && !accounts.length) return <div className="flex flex-col items-center gap-3 rounded-md border bg-card p-16 text-sm text-muted-foreground">还没有授权账号<Button onClick={onGoAccounts}>去授权</Button></div>;
  if (!accounts && error) return <LoadError error={error} onRetry={onRetry} />;
  const locked = !!step || !!done;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(280px,360px)_minmax(0,720px)]">
      {/* 左：视频预览 + 剪辑 */}
      <section aria-label="视频" className="space-y-3 rounded-md border bg-card p-4">
        {!video ? (
          <label onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (!locked) pick(e.dataTransfer.files[0]); }}
            className={`mx-auto flex aspect-[9/16] max-h-[56vh] cursor-pointer flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed text-sm text-muted-foreground focus-within:border-primary hover:border-primary ${tried ? "border-red-300" : ""}`}>
            <Upload className="h-8 w-8" />选择或拖入视频
            <input type="file" className="sr-only" accept="video/mp4,video/quicktime,video/webm,.mov" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
        ) : (
          <>
            <div className="relative mx-auto w-fit">
              {/* key：换视频时重建元素，WebAudio 才能重新接 */}
              <video key={video.url} ref={(el) => { if (el !== player.current) { void gain.current?.ctx.close(); gain.current = null; } (player as React.MutableRefObject<HTMLVideoElement | null>).current = el; }}
                src={video.url} controls playsInline preload="auto" onLoadedMetadata={onMeta} onLoadedData={onFrame} onSeeked={(e) => { onFrame(e); follow(true); }} onPlay={onPlay} onPause={() => song.current?.pause()} onWaiting={() => song.current?.pause()} onTimeUpdate={onTime}
                onVolumeChange={(e) => { if (lib && !e.currentTarget.muted) e.currentTarget.muted = true; }} className="max-h-[56vh] rounded-md bg-black" />
              <Button size="icon" variant="secondary" className="absolute right-2 top-2 h-7 w-7" disabled={locked} aria-label="换视频" title="换视频" onClick={() => { setVideo(null); setCover(null); sent.current = null; }}><X className="h-4 w-4" /></Button>
            </div>
            {video.duration > 0 ? (
              <>
                <div>
                  <div className="mb-2 flex justify-between text-sm tabular-nums"><span>裁剪 {t1(trim[0])} – {t1(trim[1])}</span><span className="text-muted-foreground">{t1(trim[1] - trim[0])}</span></div>
                  <TrimSlider max={video.duration} value={trim} onChange={setRange} disabled={locked} />
                </div>
                {lib && music?.play && (
                  <div>
                    <div className="mb-2 flex items-center gap-1 text-sm tabular-nums"><span>音乐 {track ? `${t1(from)} – ${t1(Math.min(total, from + len))}` : ""}</span>
                      <Help label="音乐选段说明" text={["拖框选片段，松手从头试播", "0:00 开始 = 交给 TikTok 配乐", "其他起点 = 音乐合进视频文件再上传", "合进视频后，TikTok 上显示为原声", "音乐比视频短：后面没有声音"]} />
                      {mixed && <span className="ml-auto text-xs text-muted-foreground">合进视频</span>}</div>
                    {track ? <MusicTrim track={track} len={len} start={from} disabled={locked} onChange={setFrom} onCommit={playFromStart} />
                      : trackErr ? <div role="alert" className="flex h-12 items-center justify-between rounded-md border px-3 text-sm text-amber-700"><span title={trackErr}>读不到音乐，只能从头配</span><Button size="sm" variant="outline" className="h-7" onClick={() => setTrackRound((n) => n + 1)}>重试</Button></div>
                      : <div role="status" aria-label="读取音乐" className="flex h-12 items-center justify-center rounded-md border"><Loader2 className="h-4 w-4 animate-spin" /></div>}
                  </div>
                )}
                <div className="flex items-center gap-2">
                  {cover?.thumb ? <img src={cover.kind === "image" ? cover.url : cover.thumb} alt="封面" className="h-16 w-12 rounded border object-cover" /> : <span className="flex h-16 w-12 items-center justify-center rounded border text-xs text-muted-foreground">首帧</span>}
                  <Button size="sm" variant="outline" disabled={locked} onClick={grab}>当前画面作封面</Button>
                  <CoverUpload disabled={locked} onPick={(f) => void pickCover(f)} />
                </div>
              </>
            ) : (
              <div className="flex items-center gap-2 text-sm text-amber-700">无法预览，按原样上传
                <Help label="无法预览说明" text={["浏览器解不了这个编码（常见：HEVC）", "不能裁剪、调音量、选画面", "要剪辑先转成 H.264 MP4"]} />
                <CoverUpload disabled={locked} onPick={(f) => void pickCover(f)} />
              </div>
            )}
          </>
        )}
      </section>

      {/* 右：发布内容 */}
      <section aria-label="发布内容" className="space-y-4 rounded-md border bg-card p-4">
        <fieldset disabled={locked} className="space-y-4">
          <Row label="账号">
            <select aria-label="账号" className={`${SEL} w-full max-w-sm`} value={acc} onChange={(e) => { setAcc(e.target.value); setProduct(null); }}>
              <option value="">{accounts ? "选择账号" : "读取中…"}</option>{accounts?.map((a) => <option key={a.id} value={a.id}>{accName(a)}{needsAuth(a) ? "（需重新授权）" : ""}</option>)}
            </select>{E("acc")}
          </Row>
          <Row label="商品" help={["一个视频挂一个商品", "官号 / 渠道号：绑定店铺的商品", "达人账号：自己橱窗里的商品"]}>
            {product ? (
              <div className="flex items-center gap-3 rounded-md border p-2">
                <ZoomPic url={product.image} className="h-10 w-10" /><span className="min-w-0 flex-1 text-sm"><span className="block truncate" title={product.title}>{product.skus?.[0] && <b className="mr-2 font-medium" title={product.skus.join("\n")}>{shortSku(product.skus[0])}</b>}<ListingTitle title={product.title} fallback={product.id} /></span><span className="block text-xs text-muted-foreground tabular-nums">{product.id}</span></span>
                <Button size="sm" variant="outline" disabled={!acc} onClick={() => setDialog("product")}>换</Button>
              </div>
            ) : <Button variant="outline" disabled={!acc} onClick={() => setDialog("product")}><ShoppingBag className="h-4 w-4" />选商品</Button>}
            {E("product")}
          </Row>
          <Row label="小黄车文案" help={["视频里小黄车上的字，只露出前几个字", "默认 = Click to buy 的当地语言", `最多 ${ANCHOR_MAX} 字，不能有标点和表情`]}>
            <div className="flex items-center gap-3"><Input aria-label="小黄车文案" className="max-w-sm" value={anchor} onChange={(e) => setAnchor(e.target.value)} />
              <span className={`text-xs tabular-nums ${anchor.trim().length > ANCHOR_MAX ? "text-red-700" : "text-muted-foreground"}`}>{anchor.trim().length} / {ANCHOR_MAX}</span></div>
            {E("anchor")}
          </Row>
          <Row label="文案">
            <Textarea aria-label="文案" rows={5} placeholder="文案 #标签 @账号" value={caption} onChange={(e) => setCaption(e.target.value)} />
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {groups.map((g) => <Button key={g.id} type="button" size="sm" variant="secondary" className="h-7 max-w-40 px-2 text-xs" title={g.tags.map((t) => `#${t}`).join(" ")} aria-label={`加标签组 ${g.name}`} onClick={() => setCaption((c) => addTags(c, g.tags))}><span className="truncate"># {g.name}</span></Button>)}
              <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setDialog("tags")}><Settings2 className="h-3.5 w-3.5" />标签组</Button>
              <span className={`ml-auto text-xs tabular-nums ${caption.length > CAPTION_MAX ? "text-red-700" : "text-muted-foreground"}`}>{caption.length} / {CAPTION_MAX}</span>
            </div>{E("caption")}
          </Row>
          <Row label="声音" help={["原声：0% = 静音，>100% = 放大", "曲库音乐 = TikTok 可商用曲库", "选曲库后原声整段被替换，不能混合", "选好音乐在视频下方选片段"]}>
            <div className="flex min-h-9 flex-wrap items-center gap-3">
              <div role="radiogroup" aria-label="声音" className="flex gap-1">
                {([["own", "原声"], ["library", "曲库音乐"]] as const).map(([k, l]) => <Button key={k} type="button" size="sm" role="radio" aria-checked={sound === k} variant={sound === k ? "default" : "outline"} onClick={() => setSound(k)}>{l}</Button>)}
              </div>
              {sound === "own" ? (!video || video.duration > 0) && (
                <div className="flex min-w-48 flex-1 items-center gap-3"><Slider aria-label="原声音量" className="max-w-60" min={0} max={200} step={5} value={[volume]} onValueChange={([x]) => setVolume(x)} disabled={locked} /><span className="w-12 text-sm tabular-nums">{volume}%</span></div>
              ) : (
                <Button type="button" size="sm" variant="outline" className="min-w-0 max-w-xs" disabled={!acc} onClick={() => setDialog("music")}><Music2 className="h-4 w-4 shrink-0" /><span className="truncate">{music ? [music.title, music.author].filter(Boolean).join(" · ") : "选音乐"}</span></Button>
              )}
            </div>{E("music")}
          </Row>
          <Row label="AI 内容" help={["含 AI 生成的画面或声音时打开", "TikTok 会给视频加 AI 标识"]}><div className="flex h-9 items-center"><Switch aria-label="AI 生成内容" checked={ai} onCheckedChange={setAi} /></div></Row>
          <Row label="发布" help={["定时：06:00–08:45、23:00（新加坡）", "先过 TikTok 违规预审，没过不发", "立即 = 预审通过后马上公开", "立即：发出前别关本系统页面"]}>
            <div className="flex flex-wrap items-center gap-3">
              <div role="radiogroup" aria-label="发布方式" className="flex gap-1">
                {([["schedule", "定时"], ["now", "立即"]] as const).map(([k, l]) => <Button key={k} type="button" size="sm" role="radio" aria-checked={mode === k} variant={mode === k ? "default" : "outline"} onClick={() => setMode(k)}>{l}</Button>)}
              </div>
              {mode === "schedule" && <SlotPicker date={at.date} slot={at.slot} disabled={locked} onChange={(date, slot) => setAt({ date, slot })} />}
            </div>{E("time")}
          </Row>
        </fieldset>
        <div role="status" className="flex min-h-10 items-center justify-end gap-3 border-t pt-4">
          {step ? (
            <><span className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />{step.text} {Math.round(step.p)}%</span><Progress value={step.p} className="flex-1" /><Button variant="outline" disabled={step.text === "提交预审"} onClick={() => abort.current?.abort()}>停止</Button></>
          ) : done ? (
            <>
              <span className={`mr-auto flex min-w-0 items-center gap-2 text-sm ${["blocked", "failed", "unknown"].includes(done.status) ? "text-red-700" : done.status === "published" ? "text-emerald-700" : ""}`}>
                {isLive(done) && <Loader2 className="h-4 w-4 shrink-0 animate-spin" />}<span className="truncate" title={done.error ?? ""}>@{done.username} {STATUS_LABEL[done.status]}{done.error ? `：${done.error}` : ""}</span>
                {done.status === "published" && done.video_id && <a className="shrink-0 underline" target="_blank" rel="noreferrer" aria-label="打开 TikTok" href={videoUrl({ username: done.username, video_id: done.video_id })}><ExternalLink className="h-4 w-4" /></a>}
              </span>
              <Button variant="outline" onClick={onGoJobs}>看排程</Button><Button variant="outline" onClick={() => reset(true)}>同视频换账号</Button><Button onClick={() => reset(false)}>新建下一条</Button>
            </>
          ) : <Button onClick={start}>{mode === "now" ? "立即发布" : "加入排程"}</Button>}
        </div>
      </section>

      <AlertDialog open={!!pending} onOpenChange={(o) => !o && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>覆盖正在填的内容？</AlertDialogTitle><AlertDialogDescription>已选的视频保留，账号、商品、文案换成复制的这条。</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>返回</AlertDialogCancel><AlertDialogAction onClick={() => { if (pending) applyReuse(pending); setPending(null); }}>覆盖</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {dialog === "product" && <ProductDialog accountId={acc} onClose={() => setDialog("")} onPick={(p) => { setProduct(p); setDialog(""); }} />}
      {dialog === "music" && <MusicDialog accountId={acc} onClose={() => setDialog("")} onPick={(m) => { setMusic(m); setDialog(""); }} />}
      {dialog === "tags" && <TagDialog groups={groups} reload={loadTags} onClose={() => setDialog("")} />}
      <AlertDialog open={dialog === "confirm"} onOpenChange={(o) => !o && setDialog("")}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>立即公开发布？</AlertDialogTitle><AlertDialogDescription className="break-words">@{account?.username} · {product?.title}</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel>返回</AlertDialogCancel><AlertDialogAction onClick={() => { setDialog(""); void submit(); }}>发布</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function CoverUpload({ onPick, disabled }: { onPick: (f: File | undefined) => void; disabled: boolean }) {
  const ref = React.useRef<HTMLInputElement>(null);
  return (
    <>
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => ref.current?.click()}><ImagePlus className="h-4 w-4" />上传封面</Button>
      <input ref={ref} type="file" className="hidden" accept="image/jpeg,image/png" aria-label="上传封面" onChange={(e) => { onPick(e.target.files?.[0]); e.target.value = ""; }} />
    </>
  );
}

/** 双滑块（公用 Slider 只画一个滑块） */
function TrimSlider({ max, value, onChange, disabled }: { max: number; value: [number, number]; onChange: (v: number[]) => void; disabled: boolean }) {
  const thumb = "block h-5 w-3 rounded-sm border border-primary bg-background shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <SliderPrimitive.Root className="relative flex h-6 w-full touch-none select-none items-center data-[disabled]:opacity-50" min={0} max={max} step={0.1} minStepsBetweenThumbs={10} value={value} onValueChange={onChange} disabled={disabled}>
      <SliderPrimitive.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-primary/20"><SliderPrimitive.Range className="absolute h-full bg-primary" /></SliderPrimitive.Track>
      <SliderPrimitive.Thumb className={thumb} aria-label="裁剪起点" /><SliderPrimitive.Thumb className={thumb} aria-label="裁剪终点" />
    </SliderPrimitive.Root>
  );
}
