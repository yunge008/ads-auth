import * as React from "react";
import type { Track } from "@/lib/video-music";

/** 音乐选段：整首波形上拖一个与视频等长的框。拖动中只更新位置，松手 / 按键后 onCommit 从头试播 */
export function MusicTrim({ track, len, start, disabled, onChange, onCommit }: { track: Track; len: number; start: number; disabled?: boolean; onChange: (s: number) => void; onCommit: () => void }) {
  const total = track.buf.duration, max = Math.max(0, total - len), box = React.useRef<HTMLDivElement>(null);
  const grab = React.useRef<number | null>(null); // 按下处离框左边几秒
  const fixed = disabled || max < 0.1;
  const set = (s: number) => onChange(Math.round(Math.min(max, Math.max(0, s)) * 10) / 10);
  const sec = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * total; };
  const text = `从 ${start.toFixed(1)} 秒开始，共 ${Math.min(len, total).toFixed(1)} 秒`;
  return (
    <div ref={box} role="slider" tabIndex={fixed ? -1 : 0} aria-label="音乐片段" aria-disabled={fixed} aria-valuemin={0} aria-valuemax={Number(max.toFixed(1))} aria-valuenow={start} aria-valuetext={text}
      className={`relative h-12 touch-none select-none overflow-hidden rounded-md border bg-muted/40 outline-none focus-visible:ring-2 focus-visible:ring-ring ${fixed ? "" : "cursor-grab active:cursor-grabbing"}`}
      onPointerDown={(e) => {
        if (fixed || e.button) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const x = sec(e), inside = x >= start && x <= start + len;
        grab.current = inside ? x - start : len / 2;
        if (!inside) set(x - len / 2);
      }}
      onPointerMove={(e) => { if (grab.current !== null) set(sec(e) - grab.current); }}
      onPointerUp={() => { if (grab.current !== null) { grab.current = null; onCommit(); } }}
      onPointerCancel={() => { grab.current = null; }}
      onKeyDown={(e) => {
        const d = { ArrowLeft: -0.5, ArrowDown: -0.5, ArrowRight: 0.5, ArrowUp: 0.5, PageDown: -5, PageUp: 5, Home: -Infinity, End: Infinity }[e.key];
        if (fixed || d === undefined) return;
        e.preventDefault(); set(start + d); onCommit();
      }}>
      <svg aria-hidden viewBox={`0 0 ${track.peaks.length} 40`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full fill-muted-foreground/50">
        {track.peaks.map((p, i) => <rect key={i} x={i + 0.15} width={0.7} y={20 - Math.max(1, p * 17)} height={Math.max(2, p * 34)} />)}
      </svg>
      <div aria-hidden className="absolute inset-y-0 rounded border-2 border-primary bg-primary/15" style={{ left: `${(start / total) * 100}%`, width: `${Math.min(100, (len / total) * 100)}%` }} />
    </div>
  );
}
