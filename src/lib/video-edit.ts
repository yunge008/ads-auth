// 浏览器里剪辑（裁剪、音量）：mediabunny（WebCodecs），用到时才加载，不影响其他页面体积。
import { VIDEO_MIMES } from "@/lib/video-post";

export type EditSpec = { start: number; end: number; duration: number; volume: number };
export const needsEdit = (e: EditSpec) => e.start > 0.05 || e.end < e.duration - 0.05 || e.volume !== 100;

/** 有些系统不给 .mov 类型，按后缀补 */
export function videoMime(f: File): string | null {
  if (VIDEO_MIMES.includes(f.type)) return f.type;
  const ext = f.name.split(".").pop()?.toLowerCase();
  return ext === "mp4" || ext === "m4v" ? "video/mp4" : ext === "mov" ? "video/quicktime" : ext === "webm" ? "video/webm" : null;
}

/** 按裁剪 / 音量生成新的 MP4。没有改起点时画面直接复制，不重新编码 */
export async function editVideo(file: File, e: EditSpec, onProgress: (p: number) => void, signal?: AbortSignal): Promise<File> {
  if (import.meta.env.SSR) throw new Error("只能在浏览器里剪辑"); // 让 mediabunny 不进服务端包
  const mb = await import("mediabunny");
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  try {
    const target = new mb.BufferTarget();
    const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }), target });
    const gain = e.volume / 100;
    const conv = await mb.Conversion.init({
      input, output, tracks: "primary", showWarnings: false,
      trim: { start: e.start, end: e.end },
      video: (t) => (e.start <= 0.05 && (t.codec === "avc" || t.codec === "hevc") ? {} : { codec: "avc", quality: mb.QUALITY_HIGH }),
      audio: e.volume === 0 ? { discard: true } : e.volume === 100 ? { codec: "aac" } : {
        codec: "aac", forceTranscode: true,
        process: (s) => {
          const buf = new Float32Array(s.numberOfFrames * s.numberOfChannels);
          s.copyTo(buf, { planeIndex: 0, format: "f32" });
          for (let i = 0; i < buf.length; i++) buf[i] = Math.max(-1, Math.min(1, buf[i] * gain));
          return new mb.AudioSample({ data: buf, format: "f32", numberOfChannels: s.numberOfChannels, sampleRate: s.sampleRate, timestamp: s.timestamp });
        },
      },
    });
    const lost = conv.discardedTracks.filter((d) => d.reason !== "discarded_by_user");
    if (!conv.isValid || lost.length) {
      const audio = lost.length > 0 && lost.every((d) => d.track.type === "audio");
      throw new Error(`这个浏览器不能转码${audio ? "声音：音量调回 100%" : "画面：不裁剪起点"}，或换 Windows / Mac 的新版 Chrome`);
    }
    conv.onProgress = (p) => onProgress(p);
    const stop = () => void conv.cancel();
    signal?.addEventListener("abort", stop, { once: true });
    try { await conv.execute(); } finally { signal?.removeEventListener("abort", stop); }
    if (!target.buffer) throw new Error("视频处理没有结果");
    return new File([target.buffer], `${file.name.replace(/\.[^.]+$/, "")}.mp4`, { type: "video/mp4" });
  } finally {
    input.dispose();
  }
}

/** 画面 / 图片 → 列表用的小缩略图（JPEG data URL，约 3KB） */
export function thumbOf(src: HTMLVideoElement | HTMLImageElement): string | undefined {
  const w = "videoWidth" in src ? src.videoWidth : src.naturalWidth, h = "videoHeight" in src ? src.videoHeight : src.naturalHeight;
  if (!w || !h) return undefined;
  const c = document.createElement("canvas");
  c.height = 144; c.width = Math.max(1, Math.round((144 * w) / h));
  c.getContext("2d")?.drawImage(src, 0, 0, c.width, c.height);
  try { const d = c.toDataURL("image/jpeg", 0.65); return d.length <= 20_000 ? d : c.toDataURL("image/jpeg", 0.3); } catch { return undefined; }
}
