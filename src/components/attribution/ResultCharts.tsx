// 归因结果页的小图：环形图、迷你走势、同事月度 GMV/消耗/ROI 图。纯 SVG，颜色走主题变量，深浅色都可读。
import * as React from "react";
import { fmtMoney } from "@/lib/format";

/** 站点固定色（负责站点用）；非负责站点统一用灰阶 */
export const SITE_COLOR: Record<string, string> = {
  PH: "#2f5fd0", TH: "#c2560f", VN: "#b7791f", MY: "#2f8a3e", SG: "#5d6a65", PH2: "#7fa0e8", PHL: "#9fb6ee",
  JP: "#7a46c4", US: "#8a6d12", "MX-AR": "#16675a", "MX-NE": "#4aa596", "MX-SJ": "#7cc5b6", BR: "#3d7a2a",
};
export const GREYS = ["#8d9692", "#a9b0ad", "#c3c8c6", "#7a8380", "#b6bcba"];

/**
 * 同事「站点分布」条与月度图共用的站点配色（1202.462 负责人定）：负责站点深浅绿交替、其他站点深浅灰交替。
 * 顺序 = 负责站点在前，各自按 GMV 降序；extra 是只在其他月份出现的站点，接在后面继续交替，不影响已有站点的颜色。
 */
export const MAIN_GREENS = ["#16675a", "#6fbfa8"];
export const OTHER_GREYS = ["#7a8380", "#c3c8c6"];
export function siteShades(ent: Array<{ country: string; gmv: number }>, isMain: (c: string) => boolean, extra: string[] = []) {
  const ord = [...ent].sort((a, b) => Number(isMain(b.country)) - Number(isMain(a.country)) || b.gmv - a.gmv).map((c) => c.country);
  const rest = extra.filter((c) => !ord.includes(c)).sort((a, b) => Number(isMain(b)) - Number(isMain(a)));
  const order = [...ord, ...rest];
  const color: Record<string, string> = {};
  let gi = 0, mi = 0;
  for (const c of order) color[c] = isMain(c) ? MAIN_GREENS[mi++ % 2] : OTHER_GREYS[gi++ % 2];
  return { order, color };
}
export type StackSeg = { key: string; gmv: number; cost: number; color: string };

export type Slice = { label: string; value: number; color: string };

export function Donut({ slices, size = 112, centerLabel, centerValue }: { slices: Slice[]; size?: number; centerLabel: string; centerValue: string }) {
  const total = slices.reduce((s, x) => s + Math.max(0, x.value), 0) || 1;
  const cx = size / 2, r = size / 2 - 4, ri = r * 0.62;
  let a0 = -Math.PI / 2;
  const P = (a: number, rr: number) => [cx + rr * Math.cos(a), cx + rr * Math.sin(a)];
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={slices.map((s) => `${s.label} ${fmtMoney(s.value)}`).join("，")}>
      {slices.filter((s) => s.value > 0).map((s) => {
        const a1 = a0 + (s.value / total) * 2 * Math.PI;
        const large = a1 - a0 > Math.PI ? 1 : 0;
        const [x0, y0] = P(a0, r), [x1, y1] = P(Math.min(a1, a0 + 2 * Math.PI - 1e-4), r), [x2, y2] = P(Math.min(a1, a0 + 2 * Math.PI - 1e-4), ri), [x3, y3] = P(a0, ri);
        const d = `M${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${ri},${ri} 0 ${large} 0 ${x3},${y3}Z`;
        a0 = a1;
        return <path key={s.label} d={d} fill={s.color} stroke="hsl(var(--background))" strokeWidth={1}><title>{`${s.label} ${fmtMoney(s.value)}`}</title></path>;
      })}
      <text x={cx} y={cx - 3} textAnchor="middle" fontSize={10} className="fill-muted-foreground">{centerLabel}</text>
      <text x={cx} y={cx + 12} textAnchor="middle" fontSize={13} fontWeight={700} className="fill-foreground">{centerValue}</text>
    </svg>
  );
}

export function Sparkline({ values, width = 72, height = 18, color = "currentColor" }: { values: number[]; width?: number; height?: number; color?: string }) {
  if (values.length < 2) return <span className="text-muted-foreground">—</span>;
  const mx = Math.max(...values, 1);
  const st = width / (values.length - 1);
  const pts = values.map((v, i) => [i * st, height - 2 - (v / mx) * (height - 4)]);
  const last = pts[pts.length - 1];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" className="overflow-visible">
      <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke={color} strokeWidth={1.4} />
      <circle cx={last[0]} cy={last[1]} r={2} fill={color} />
    </svg>
  );
}

/**
 * 同事月度图：左轴 GMV / 消耗柱，右轴 ROI 线。
 * 柱子只占下方约 62%，ROI 画在上方 34% 的带里 → 数据标签互不遮挡；ROI 轴按数据范围取，不从 0 起。
 */
export function TrendChart({ months, gmv, cost, stacks, width = 1240, height = 196, fontScale = 1, roomy = false }: { months: string[]; gmv: number[]; cost: number[]; /** 每月 GMV 柱按站点堆叠（自下而上，颜色同站点分布条） */ stacks?: StackSeg[][]; width?: number; height?: number; fontScale?: number; /** 大图模式（GMV Max 日报）：柱更宽、ROI 带随图高放大、天数多时自动省略放不下的标签 */ roomy?: boolean }) {
  const W = width, L = 70, R = width - 55, top = 26, base = height - 28, fs = fontScale;
  const bmax = Math.max(...gmv, ...cost, 1);
  // 轴顶取「好看的整数」（1/2/2.5/5 × 10^n），不再按 10^n 取整导致柱子只占一半高
  const raw = bmax * 1.6;
  const p10 = Math.pow(10, Math.floor(Math.log10(raw)));
  const gmx = ((roomy ? [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] : [1, 2, 2.5, 5, 10]).find((m) => m * p10 >= raw) ?? 10) * p10;
  const rois = gmv.map((g, i) => (cost[i] > 0 ? g / cost[i] : null));
  const rv = rois.filter((x): x is number => x != null);
  const rlo = rv.length ? Math.max(0, Math.floor((Math.min(...rv) - 0.5) * 2) / 2) : 0;
  const rhi = rv.length ? Math.ceil((Math.max(...rv) + 0.3) * 2) / 2 : 1;
  // ROI 带紧贴最高柱的数据标签上方（留 16px 给柱标签），带高 24px（1202.453 再压低，ROI 标签仍在柱标签之上）
  const hmax = (bmax / gmx) * (base - top);
  const bandBot = Math.max(top + 20, base - hmax - 16), bandTop = roomy ? Math.max(top + 14, bandBot - (base - top) * 0.22) : Math.max(top, bandBot - 24);
  const ry = (r: number) => bandBot - ((r - rlo) / (rhi - rlo || 1)) * (bandBot - bandTop);
  const st = (R - L) / Math.max(1, months.length);
  const bw = roomy ? Math.min(64, st * 0.4) : Math.min(34, st * 0.2);
  // 大图模式的标签取舍：估算字宽（约 0.6em），放不下的不画，数值仍可悬停看
  const tw = (t: string, size: number) => t.length * size * fs * 0.6 + 4;
  const wG = Math.max(0, ...gmv.map((v) => tw(fmtMoney(v), 9.5))), wC = Math.max(0, ...cost.map((v) => tw(fmtMoney(v), 9.5)));
  const showCost = !roomy || wC <= bw + 4;
  const every = (w: number) => (roomy ? Math.max(1, Math.ceil(w / st)) : 1);
  const eG = every(wG), eR = every(tw("0.00", 9.5) + 8), eM = every(tw("00-00", 10.5));
  // 从最后一天往前数，保证最新一天有标签
  const at = (i: number, e: number) => (months.length - 1 - i) % e === 0;
  const pts: Array<[number, number, number, number]> = [];
  const [hov, setHov] = React.useState<number | null>(null);
  // 悬停浮层：按站点分行，GMV 降序；消耗列跟同一行站点（GMV 与消耗柱共用）
  const hovRows = hov != null && stacks?.[hov]?.length ? [...stacks[hov]].sort((a, b) => b.gmv - a.gmv || b.cost - a.cost) : null;
  return (
    <div className="relative">
    <svg viewBox={`0 0 ${W} ${height}`} width="100%" height={height + 4} preserveAspectRatio="xMidYMid meet" role="img" aria-label="月度 GMV、消耗与 ROI">
      <text x={L} y={12} fontSize={11 * fs} className="fill-muted-foreground">
        <tspan fill="#16675a">■</tspan> GMV　<tspan fill="#5b7fd6">■</tspan> 消耗（左轴）　<tspan fill="#c2560f">●</tspan> ROI（右轴 {rlo.toFixed(1)}–{rhi.toFixed(1)}）
      </text>
      {[0, 0.5, 1].map((f) => {
        const y = base - (base - top) * f;
        return (
          <g key={f}>
            <line x1={L} x2={R} y1={y} y2={y} className="stroke-border" strokeWidth={0.7} />
            <text x={L - 6} y={y + 4} fontSize={10 * fs} textAnchor="end" className="fill-muted-foreground">{fmtMoney(gmx * f)}</text>
          </g>
        );
      })}
      {[rlo, (rlo + rhi) / 2, rhi].map((v) => (
        <text key={v} x={R + 6} y={ry(v) + 4} fontSize={10 * fs} fill="#c2560f">{v.toFixed(1)}</text>
      ))}
      {months.map((m, i) => {
        const x = L + i * st + st / 2;
        const hg = (gmv[i] / gmx) * (base - top), hc = (cost[i] / gmx) * (base - top);
        if (rois[i] != null) pts.push([x, ry(rois[i] as number), rois[i] as number, i]);
        return (
          <g key={m}>
            {stacks?.[i]?.some((sg) => sg.gmv > 0) ? (() => {
              // 站点段自下而上；段间 1px 背景色描边，相邻同色段也能分开
              let y0 = base;
              return stacks[i].filter((sg) => sg.gmv > 0).map((sg) => {
                const h = (sg.gmv / gmx) * (base - top);
                y0 -= h;
                return <rect key={sg.key} x={x - bw - 2} y={y0} width={bw} height={h} fill={sg.color} stroke="hsl(var(--background))" strokeWidth={0.8} />;
              });
            })() : (
              <rect x={x - bw - 2} y={base - hg} width={bw} height={hg} rx={2} fill="#16675a">{!stacks && <title>{`GMV ${fmtMoney(gmv[i])}`}</title>}</rect>
            )}
            <rect x={x + 2} y={base - hc} width={bw} height={hc} rx={2} fill="#5b7fd6" opacity={0.7}>{!stacks && <title>{`消耗 ${fmtMoney(cost[i])}`}</title>}</rect>
            {eG <= 2 && at(i, eG) && <text x={x - bw / 2 - 2} y={base - hg - 4} fontSize={9.5 * fs} textAnchor="middle" className="fill-foreground">{fmtMoney(gmv[i])}</text>}
            {showCost && <text x={x + bw / 2 + 2} y={base - hc - 4} fontSize={9.5 * fs} textAnchor="middle" className="fill-muted-foreground">{fmtMoney(cost[i])}</text>}
            {at(i, eM) && <text x={x} y={base + 15 * fs} fontSize={10.5 * fs} textAnchor="middle" className="fill-muted-foreground">{m}</text>}
            {roomy && !stacks && (
              <rect x={x - st / 2} y={top} width={st} height={base - top} fill="transparent"><title>{`${m}\nGMV ${fmtMoney(gmv[i])}\n消耗 ${fmtMoney(cost[i])}\nROI ${rois[i] == null ? "—" : (rois[i] as number).toFixed(2)}`}</title></rect>
            )}
            {stacks && (
              // 透明热区盖住两根柱（含柱顶标签）：悬停 / 键盘聚焦 / 点按都弹站点浮层
              <rect x={x - bw - 4} y={Math.min(base - hg, base - hc) - 16} width={bw * 2 + 8} height={Math.max(hg, hc) + 16} fill="transparent" tabIndex={0} role="button"
                aria-label={`${m} 各站点 GMV 与消耗`} className="cursor-pointer outline-none focus-visible:stroke-ring"
                onMouseEnter={() => setHov(i)} onFocus={() => setHov(i)} onBlur={() => setHov(null)} onMouseLeave={() => setHov(null)} onClick={() => setHov(i)} />
            )}
          </g>
        );
      })}
      {pts.length > 1 && <polyline points={pts.map((p) => `${p[0]},${p[1]}`).join(" ")} fill="none" stroke="#c2560f" strokeWidth={2} />}
      {pts.map((p) => (
        <g key={p[0]}>
          <circle cx={p[0]} cy={p[1]} r={3} fill="#c2560f" />
          {at(p[3], eR) && <text x={p[0]} y={p[1] - 7} fontSize={9.5 * fs} textAnchor="middle" fill="#c2560f">{p[2].toFixed(2)}</text>}
        </g>
      ))}
    </svg>
    {hovRows && hov != null && (
      <div role="tooltip" className="pointer-events-none absolute z-10 w-max whitespace-nowrap rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
        style={{ left: `${((L + hov * st + st / 2) / W) * 100}%`, top: 8, transform: (L + hov * st + st / 2) / W > 0.6 ? "translateX(calc(-100% - 24px))" : "translateX(24px)" }}>
        <div className="mb-1 font-medium">{months[hov]}</div>
        <div className="grid grid-cols-[auto_auto_auto_auto] gap-x-3 gap-y-0.5 tabular-nums">
          <span className="text-muted-foreground">站点</span><span className="text-right text-muted-foreground">GMV</span><span className="text-right text-muted-foreground">消耗</span><span className="text-right text-muted-foreground">ROI</span>
          {hovRows.map((r) => (
            <React.Fragment key={r.key}>
              <span><span style={{ color: r.color }}>■</span> {r.key}</span>
              <span className="text-right">{fmtMoney(r.gmv)}</span>
              <span className="text-right">{fmtMoney(r.cost)}</span>
              <span className="text-right text-muted-foreground">{r.cost > 0 ? (r.gmv / r.cost).toFixed(2) : "—"}</span>
            </React.Fragment>
          ))}
          <span className="border-t pt-0.5 font-medium">合计</span>
          <span className="border-t pt-0.5 text-right font-medium">{fmtMoney(gmv[hov])}</span>
          <span className="border-t pt-0.5 text-right font-medium">{fmtMoney(cost[hov])}</span>
          <span className="border-t pt-0.5 text-right text-muted-foreground">{cost[hov] > 0 ? (gmv[hov] / cost[hov]).toFixed(2) : "—"}</span>
        </div>
      </div>
    )}
    </div>
  );
}

export function useMounted() {
  const [m, setM] = React.useState(false);
  React.useEffect(() => setM(true), []);
  return m;
}
