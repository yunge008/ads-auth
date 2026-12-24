// 曲库音乐选段（1224.765）：TikTok 发布接口只收 music_id、不能指定起点 → 选了起点的，在浏览器里把那一段合进视频。
import type { Music } from "@/lib/video-post";

export type Track = { url: string; buf: AudioBuffer; /** 0–1 的波形，画图用 */ peaks: number[] };
const RATE = 48_000, BARS = 120;

/** 下载并解码音乐：先直连 TikTok，不行再走服务器中转。用完要 URL.revokeObjectURL(track.url) */
export async function loadTrack(m: Pick<Music, "play" | "relay">, signal: AbortSignal): Promise<Track> {
  const get = async (u: string) => {
    const r = await fetch(u, { signal, referrerPolicy: "no-referrer" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.blob();
  };
  if (!m.play) throw new Error("没有试听地址");
  const blob = await get(m.play).catch((e) => { if (signal.aborted || !m.relay) throw e; return get(m.relay); });
  const buf = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(await blob.arrayBuffer());
  signal.throwIfAborted();
  const d = buf.getChannelData(0), n = Math.max(1, Math.floor(d.length / BARS)), raw = Array.from({ length: BARS }, (_, i) => {
    let m = 0;
    for (let k = i * n; k < Math.min(d.length, (i + 1) * n); k += 16) m = Math.max(m, Math.abs(d[k]));
    return m;
  });
  const top = Math.max(...raw, 0.01);
  return { url: URL.createObjectURL(blob), buf, peaks: raw.map((x) => x / top) };
}

/** 取 [start, start+len) 这一段，结尾 0.4 秒淡出 */
export function cutTrack(buf: AudioBuffer, start: number, len: number): AudioBuffer {
  const a = Math.round(start * buf.sampleRate), n = Math.max(1, Math.min(buf.length - a, Math.round(len * buf.sampleRate)));
  const out = new AudioBuffer({ length: n, numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate });
  const fade = Math.min(n, Math.round(0.4 * buf.sampleRate));
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c).slice(a, a + n);
    for (let i = 0; i < fade; i++) d[n - 1 - i] *= i / fade;
    out.copyToChannel(d, c);
  }
  return out;
}

/** 给没有声音的 MP4 配上音乐：画面直接复制，只编码声音 */
export async function addMusic(video: File, buf: AudioBuffer, start: number, signal?: AbortSignal): Promise<File> {
  if (import.meta.env.SSR) throw new Error("只能在浏览器里剪辑"); // 让 mediabunny 不进服务端包
  const mb = await import("mediabunny");
  const input = new mb.Input({ source: new mb.BlobSource(video), formats: mb.ALL_FORMATS });
  try {
    const vt = await input.getPrimaryVideoTrack(), codec = await vt?.getCodec();
    if (!vt || !codec) throw new Error("读不到视频画面");
    const target = new mb.BufferTarget(), output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target });
    const v = new mb.EncodedVideoPacketSource(codec), a = new mb.AudioBufferSource({ codec: "aac", quality: mb.QUALITY_HIGH });
    output.addVideoTrack(v, { rotation: await vt.getRotation() });
    output.addAudioTrack(a);
    try {
      const len = await vt.computeDuration(), decoderConfig = (await vt.getDecoderConfig()) ?? undefined;
      await output.start();
      await Promise.all([
        (async () => { for await (const p of new mb.EncodedPacketSink(vt).packets()) { signal?.throwIfAborted(); await v.add(p, { decoderConfig }); } v.close(); })(),
        (async () => { await a.add(cutTrack(buf, start, len)); a.close(); })(),
      ]);
      await output.finalize();
    } catch (e) { await output.cancel().catch(() => {}); throw e; }
    if (!target.buffer) throw new Error("视频处理没有结果");
    return new File([target.buffer], video.name, { type: "video/mp4" });
  } finally { input.dispose(); }
}

/** 这个浏览器能不能把音乐合进视频（要能编码 AAC） */
export async function canAddMusic(): Promise<boolean> {
  return (await import("mediabunny")).canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: RATE });
}
