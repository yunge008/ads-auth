// 比率折线（左轴，按天时为近 7 天合计）+ 数量 / 金额柱（右轴）；图例 = 合计数，点一下隐藏或显示该线、柱
import * as React from "react";
import { Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import { axes, type Bucket } from "@/lib/prod-report";
import { cn } from "@/lib/utils";

export type LineDef<T> = { key: string; name: string; color: string; of: (p: T) => number | null };
type Props<T extends Bucket> = {
  label: string; points: T[]; total: T;
  /** 按天时每点的近 7 天合计：折线画它，悬停同时列当天 */
  trail?: T[];
  lines: LineDef<T>[];
  bar: { name: string; of: (p: T) => number };
  soft: { label: string; is: (p: T) => boolean };
  hidden: string[]; onHidden: (keys: string[]) => void;
  /** 悬停时追加的明细 */
  extra?: (p: T) => [string, string][];
};

const AXIS = 52, BAR = "bar";
const pct = (v: number | null) => (v == null || !Number.isFinite(v) ? "—" : `${(v * 100).toFixed(1)}%`);
export const int = (v: number) => (Math.round(v) || 0).toLocaleString("en-US");
const short = (v: number) => (Math.abs(v) >= 1000 ? `${+(v / 1000).toFixed(2)}k` : String(+v.toFixed(1)));

export function RateChart<T extends Bucket>({ label, points, total, trail, lines, bar, soft, hidden, onHidden, extra }: Props<T>) {
  const on = (k: string) => !hidden.includes(k);
  const toggle = (k: string) => onHidden(on(k) ? [...hidden, k] : hidden.filter((x) => x !== k));
  const shown = lines.filter((l) => on(l.key)), barOn = on(BAR);
  const drawn = trail ?? points;
  const data = points.map((p, i) => ({ p, t: trail?.[i], x: p.from, v: bar.of(p), ...Object.fromEntries(lines.map((l) => [l.key, l.of(drawn[i])])) }));
  const ax = axes(drawn.flatMap((p) => shown.map((l) => l.of(p))), barOn ? points.map(bar.of) : []);
  const s0 = points.findIndex(soft.is), tick = { fontSize: 12, fill: "var(--muted-foreground)" };
  const dom = (t: number[]): [number, number] => [t[0], t[t.length - 1]];
  const legend = (k: string, name: string, value: string, mark: React.ReactNode) => (
    <button key={k} type="button" aria-pressed={on(k)} onClick={() => toggle(k)}
      className={cn("inline-flex items-center gap-1.5 rounded px-1.5 py-1 text-sm hover:bg-muted", !on(k) && "opacity-45")}>
      {mark}<span className={cn("text-muted-foreground", !on(k) && "line-through")}>{name}</span><b className="font-semibold tabular-nums">{value}</b>
    </button>
  );
  return (
    <figure aria-label={label} className="m-0 grid gap-1">
      <div role="group" aria-label={`${label}图例`} className="-mx-1.5 flex flex-wrap gap-x-3">
        {lines.map((l) => legend(l.key, l.name, pct(l.of(total)), <i aria-hidden className="h-[3px] w-4 rounded" style={{ background: l.color }} />))}
        {legend(BAR, bar.name, int(bar.of(total)), <i aria-hidden className="h-3 w-2.5 rounded-sm bg-muted-foreground/40" />)}
      </div>
      <div className="h-[clamp(200px,calc((100vh-360px)/2),420px)]">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            {s0 >= 0 && (
              <ReferenceArea yAxisId="l" x1={points[s0].from} x2={points[points.length - 1].from} ifOverflow="hidden" fill="var(--muted)" fillOpacity={0.6}
                label={{ value: soft.label, position: "insideTopRight", fontSize: 12, fill: "var(--muted-foreground)" }} />
            )}
            <XAxis dataKey="x" tick={tick} tickLine={false} axisLine={false} minTickGap={28} tickFormatter={(d: string) => d.slice(5)} />
            <YAxis yAxisId="l" domain={dom(ax.rate)} ticks={ax.rate} allowDataOverflow width={AXIS} tick={tick} tickLine={false} axisLine={false} tickFormatter={(v) => `${+(Number(v) * 100).toFixed(1)}%`} />
            <YAxis yAxisId="r" orientation="right" domain={dom(ax.bar)} ticks={ax.bar} allowDataOverflow width={AXIS} tick={barOn ? tick : false} tickLine={false} axisLine={false} tickFormatter={(v) => short(Number(v))} />
            <RTooltip cursor={{ fill: "var(--muted)", opacity: 0.5 }} content={({ active, payload }) => {
              const { p, t } = (active && (payload?.[0]?.payload as { p: T; t?: T } | undefined)) || {};
              return p ? (
                <div className="rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
                  <div className="mb-1 font-medium tabular-nums">{p.from === p.to ? p.from : `${p.from} – ${p.to}`}{soft.is(p) && <span className="ml-2 text-muted-foreground">{soft.label}</span>}</div>
                  <dl className={cn("grid gap-x-4 gap-y-0.5 tabular-nums [&>dd]:m-0 [&>dd]:text-right", t ? "grid-cols-[auto_auto_auto]" : "grid-cols-[auto_auto]")}>
                    {t && <><dt /><dd className="text-muted-foreground">近 7 天</dd><dd className="text-muted-foreground">当天</dd></>}
                    {shown.map((l) => <React.Fragment key={l.key}><dt className="flex items-center gap-1.5"><i aria-hidden className="h-[3px] w-3 rounded" style={{ background: l.color }} />{l.name}</dt>{t && <dd>{pct(l.of(t))}</dd>}<dd>{pct(l.of(p))}</dd></React.Fragment>)}
                    {barOn && <><dt>{bar.name}</dt>{t && <dd>{int(bar.of(t))}</dd>}<dd>{int(bar.of(p))}</dd></>}
                    {extra?.(p).map(([k, v], i) => <React.Fragment key={k}><dt className="text-muted-foreground">{k}</dt>{t && <dd className="text-muted-foreground">{extra(t)[i][1]}</dd>}<dd className="text-muted-foreground">{v}</dd></React.Fragment>)}
                  </dl>
                </div>
              ) : null;
            }} />
            {/* 隐藏柱时只变透明：去掉的话横轴换算会变，折线跟着左右移 */}
            <Bar yAxisId="r" dataKey="v" maxBarSize={36} radius={[2, 2, 0, 0]} isAnimationActive={false}>
              {data.map((d) => <Cell key={d.x} fill={d.v < 0 ? "#dc2626" : "var(--muted-foreground)"} fillOpacity={barOn ? 0.3 : 0} />)}
            </Bar>
            {ax.rate[0] < 0 && <ReferenceLine yAxisId="l" y={0} stroke="var(--muted-foreground)" />}
            {shown.map((l) => <Line key={l.key} yAxisId="l" dataKey={l.key} stroke={l.color} strokeWidth={2} dot={points.length === 1} activeDot={{ r: 4 }} connectNulls={false} isAnimationActive={false} />)}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}
