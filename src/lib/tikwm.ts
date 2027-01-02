// 素材最高清晰度下载（负责人 2026-12-29 指定参考 yunge008/tk_video）：浏览器直连 TikWM（允许跨域），不经 Lovable。
// TikWM 免费接口约 1 次/秒/IP、1 万次/天/IP → 全页共用一条队列，每次间隔 1.2 秒；取不到再用 TikTok 官方直链（约 576×1024）。
const GAP = 1200;
let tail: Promise<unknown> = Promise.resolve();
let last = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function slot<T>(fn: () => Promise<T>): Promise<T> {
  const p = tail.then(async () => {
    await sleep(Math.max(0, last + GAP - Date.now()));
    last = Date.now();
    return fn();
  });
  tail = p.catch(() => null);
  return p;
}

/** 直接读 MP4 的 stsd 取编码宽高：HEVC 在多数浏览器播不了，不能靠 <video> 量（移植自 tk_video/video-quality.js） */
export async function videoSize(blob: Blob): Promise<{ w: number; h: number }> {
  let best = { w: 0, h: 0 };
  const u8 = (v: DataView, at: number) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
  async function walk(start: number, end: number, depth: number): Promise<void> {
    if (depth > 8) throw new Error("MP4 层级异常");
    for (let pos = start; pos + 8 <= end; ) {
      const head = new DataView(await blob.slice(pos, Math.min(pos + 16, end)).arrayBuffer());
      let size = head.getUint32(0), off = 8;
      const type = u8(head, 4);
      if (size === 1) { size = head.getUint32(8) * 4294967296 + head.getUint32(12); off = 16; }
      else if (size === 0) size = end - pos;
      if (size < off || pos + size > end) throw new Error("视频没下载完整");
      if (type === "stsd") {
        const box = new DataView(await blob.slice(pos + off, pos + size).arrayBuffer());
        for (let i = 0, e = 8; i < box.getUint32(4) && e + 8 <= box.byteLength; i++) {
          const len = box.getUint32(e);
          if (len < 8) break;
          if (/^(avc1|avc3|hvc1|hev1|vp09|av01|mp4v|encv|bvc2)$/.test(u8(box, e + 4)) && e + 36 <= box.byteLength) {
            const w = box.getUint16(e + 32), h = box.getUint16(e + 34);
            if (w * h > best.w * best.h) best = { w, h };
          }
          e += len;
        }
      } else if (["moov", "trak", "mdia", "minf", "stbl"].includes(type)) await walk(pos + off, pos + size, depth + 1);
      pos += size;
    }
  }
  await walk(0, blob.size, 0);
  if (!best.w) throw new Error("读不出视频宽高");
  return best;
}

async function tikwm(vid: string): Promise<string[]> {
  for (let i = 0; ; i++) {
    const j = await slot(async () => {
      const r = await fetch(`https://www.tikwm.com/api/?hd=1&url=${encodeURIComponent(`https://www.tiktok.com/@x/video/${vid}`)}`, { signal: AbortSignal.timeout(30_000) });
      return (await r.json()) as { code: number; msg?: string; data?: { hdplay?: string; play?: string } };
    });
    if (j.code === 0) return [j.data?.hdplay, j.data?.play].filter((x): x is string => !!x).map((u) => (u.startsWith("/") ? `https://www.tikwm.com${u}` : u));
    if (i < 2 && /limit/i.test(j.msg ?? "")) { await sleep(2000 * (i + 1)); continue; }
    throw new Error(j.msg || "解析失败");
  }
}

export type VideoInfo = { site: string; vid: string; sku?: string | null; name?: string | null };
/** 站点_SKU_达人_VID.HD.mp4；不足 1080P 不带 HD */
export const videoFileName = (v: VideoInfo, hd: boolean) =>
  `${[v.site, v.sku, v.name, v.vid].filter(Boolean).join("_").replace(/[\\/:*?"<>|]+/g, "").replace(/\s+/g, " ").slice(0, 120)}${hd ? ".HD" : ""}.mp4`;

/** 下载一条；fallback = 官方直链（或本站中转地址）。返回实际宽高 */
export async function downloadVideo(v: VideoInfo, fallback?: () => Promise<string | null>): Promise<{ w: number; h: number }> {
  let best: { blob: Blob; w: number; h: number } | null = null;
  const errs: string[] = [];
  const take = async (u: string) => {
    const r = await fetch(u, { signal: AbortSignal.timeout(180_000), referrerPolicy: "no-referrer" });
    if (!r.ok) throw new Error(`视频 HTTP ${r.status}`);
    const blob = await r.blob();
    const s = await videoSize(blob);
    if (!best || s.w * s.h > best.w * best.h) best = { blob, ...s };
  };
  const urls = await tikwm(v.vid).catch((e) => { errs.push((e as Error).message); return [] as string[]; });
  for (const u of urls) {
    await take(u).catch((e) => errs.push((e as Error).message));
    if (best) break; // hdplay 排最前，取到就是最高的
  }
  if (!best) {
    const u = await fallback?.().catch(() => null);
    if (u) await take(u).catch((e) => errs.push((e as Error).message));
  }
  const got = best as { blob: Blob; w: number; h: number } | null;
  if (!got) throw new Error(errs[0] || "没有可下载的视频");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(got.blob);
  a.download = videoFileName(v, Math.min(got.w, got.h) >= 1080);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  return { w: got.w, h: got.h };
}
