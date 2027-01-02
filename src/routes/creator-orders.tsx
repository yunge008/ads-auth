import { onStaff } from "../../supabase/functions/_shared/onStaff.ts";
import * as React from "react";
import { PageNav } from "@/components/PageNav";
import { PadRows } from "@/components/PagedTable";
import { SITE_ORDER, bySiteOrder } from "@/lib/sites";
import { ADMIN_ONLY_TIP, useIsAdmin } from "@/lib/account";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { ChevronRight, FileDown, RefreshCw } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { getAdminName, getPasscode } from "@/lib/api";
import { ListingTitle } from "@/components/ListingTitle";
import { DeliveryTag, useMedia, type MediaResp } from "@/components/VideoMedia";
import { MultiSelect } from "@/components/MultiSelect";
import { DateRangePicker } from "@/components/DateRangePicker";
import { DATE_PRESETS, presetRange, sgToday, type DateRange } from "@/lib/date-range";
import { ABOVE_MASK, PageLoading } from "@/components/Loading";
import { MonthView, type Met, type MonthHandle } from "@/components/creator-orders/MonthView";
import { MixCell, MixFilter, PidPeek, RatioBar, SiteFilter, SiteTag, mixPass, type MixFilterValue, type Split } from "@/components/creator-orders/parts";
import { SpecsLine } from "@/components/creator-orders/SpecsLine";
import { useMix } from "@/components/creator-orders/useMix";
import { exportName } from "@/lib/exportName";
import { shiftMonth } from "@/lib/mat";
import type { VideoInfo } from "@/lib/tikwm";
/** 申样审核跳转参数（与 src/lib/sampleAdvice.ts CO_JUMP_KEY 相同） */
const CO_JUMP_KEY = "co-jump";

export const Route = createFileRoute("/creator-orders")({
  head: () => ({ meta: [{ title: "AR看板 - 达人" }] }),
  component: CreatorOrdersPage,
});

// 达人出单日报（docs/CREATOR_ORDERS_PLAN.md）。数据：GMV Max 素材 × 商品 × 天（广告户时区），每天早晨刷新。
type Row = {
  site: string;
  vid: string;
  spu: string;
  handle: string | null;
  nick: string | null;
  acct: "ext" | "mk" | "own" | "oc" | "card";
  owner: string | null;
  sku: string;
  pname: string | null;
  c: number;
  g: number;
  o: number;
  imp: number;
  clk: number;
  d: Record<string, [number, number, number]>;
};
type State = {
  advertiser_id: string;
  country: string;
  advertiser_name: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  last_rows: number | null;
  /** 投放中：今天启用且近 3 天有数据 */
  active?: boolean;
  /** 最近一个有数据日（广告户时区）及其行数 */
  rows_date?: string | null;
  rows_n?: number | null;
};
type Packed = {
  days: string[];
  vids: Record<string, [string | null, string | null, Row["acct"], string | null]>;
  spus: Record<string, [string, string | null]>;
  rows: [
    string,
    string,
    string,
    number,
    number,
    number,
    number,
    number,
    (0 | [number, number, number])[],
  ][];
};
/** 还原服务端 packRows 的紧凑返回体 */
function unpackRows(p: Packed): Row[] {
  return p.rows.map(([site, vid, spu, c, g, o, imp, clk, dd]) => {
    const v = p.vids[`${site}|${vid}`] ?? [null, null, "ext", null];
    const sp = p.spus[spu] ?? ["", null];
    const d: Row["d"] = {};
    dd.forEach((x, i) => {
      if (x) d[p.days[i]] = x;
    });
    return {
      site,
      vid,
      spu,
      handle: v[0],
      nick: v[1],
      acct: v[2],
      owner: v[3],
      sku: sp[0],
      pname: sp[1],
      c,
      g,
      o,
      imp,
      clk,
      d,
    };
  });
}
/** 第一屏汇总（服务端 co_query_top）：全量到达前用它显示指标卡、走势与总行数 */
type FirstScreen = {
  o: number;
  g: number;
  c: number;
  imp: number;
  clk: number;
  daily: Record<string, [number, number, number]>;
  groups: number;
};
type Resp = {
  rows: Row[];
  settings: { t_vid: number; t_cr: number; own_kw: string };
  states: State[];
  /** 同事 → BD / EDITOR（人员表），同事下拉排序用 */
  roles?: Record<string, string>;
  /** 离职同事 → 离职日（null = 没登记） */
  left?: Record<string, string | null>;
};

/** 最近一次「query」各段耗时：服务端 auth/db/pack + 整体（含下载与解析），悬停「更新于」可见 */
let lastTiming = "";
async function api<T>(body: Record<string, unknown>): Promise<T> {
  const t0 = performance.now();
  const res = await fetch("/api/public/hooks/creator-orders", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-admin-passcode": getPasscode(),
      "x-admin-name": encodeURIComponent(getAdminName()),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  const text = await res.text();
  let j: T & { error?: string };
  try {
    j = JSON.parse(text) as T & { error?: string };
  } catch {
    // 解析失败必须报错，不能当成空数据静默显示（1201.418 曾因此整页空白）
    throw new Error(
      `返回内容无法解析（HTTP ${res.status}，${res.headers.get("content-type") ?? "无类型"}，${text.length} 字节）`,
    );
  }
  if (body.action === "query") {
    const st = (res.headers.get("server-timing") ?? "")
      .replace(/;dur=/g, " ")
      .replace(/,\s*/g, " · ")
      .replace(/^first 0/, "首屏")
      .replace(/^stale 0/, "首屏(缓存)")
      .replace(/^full 0/, "全量");
    // 首屏与全量各记一行（1201.442：原只留最后一次，首屏耗时被全量覆盖）
    const line = `${st}${st ? " · " : ""}total ${Math.round(performance.now() - t0)} ms`;
    lastTiming = body.top
      ? line
      : lastTiming.split("\n")[0].startsWith("首屏")
        ? `${lastTiming.split("\n")[0]}\n${line}`
        : line;
    console.info("[creator-orders] query", lastTiming);
  }
  if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}

const daysBetween = (a: string, b: string) => {
  const out: string[] = [];
  for (let t = Date.parse(`${a}T00:00:00Z`); t <= Date.parse(`${b}T00:00:00Z`); t += 86400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};
// 站点顺序统一用 src/lib/sites.ts（负责人 2026-12-01）

const f = (n: number | null | undefined, dp?: number) =>
  n == null || !Number.isFinite(n)
    ? "—"
    : dp != null
      ? n.toFixed(dp)
      : Math.abs(n) >= 1000
        ? Math.round(n).toLocaleString("en-US")
        : n.toLocaleString("en-US", { maximumFractionDigits: 2 });
/** GMV / 花费：整数；绝对值 < 1 保留两位小数（负责人 2026-12-01） */
const money = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n)
    ? "—"
    : n !== 0 && Math.abs(n) < 1
      ? n.toFixed(2)
      : Math.round(n).toLocaleString("en-US");
const pct = (x: number | null) => (x == null ? "—" : `${(x * 100).toFixed(2)}%`);

type Agg = {
  o: number;
  g: number;
  c: number;
  imp: number;
  clk: number;
  daily: { o: number; g: number; c: number; roi: number | null }[];
  roi: number | null;
  ctr: number | null;
  cvr: number | null;
  cpm: number | null;
  cpa: number | null;
  peak: number;
};
function agg(rows: Row[], days: string[]): Agg {
  const daily = days.map(() => ({ o: 0, g: 0, c: 0, roi: null as number | null }));
  let o = 0,
    g = 0,
    c = 0,
    imp = 0,
    clk = 0;
  for (const r of rows) {
    o += r.o;
    g += r.g;
    c += r.c;
    imp += r.imp;
    clk += r.clk;
    days.forEach((d, i) => {
      const v = r.d[d];
      if (v) {
        daily[i].o += v[0];
        daily[i].g += v[1];
        daily[i].c += v[2];
      }
    });
  }
  for (const d of daily) d.roi = d.c ? d.g / d.c : null;
  return {
    o,
    g,
    c,
    imp,
    clk,
    daily,
    roi: c ? g / c : null,
    ctr: imp ? clk / imp : null,
    cvr: clk ? o / clk : null,
    cpm: imp ? (c / imp) * 1000 : null,
    cpa: o ? c / o : null,
    peak: Math.max(0, ...daily.map((d) => d.o)),
  };
}
type Group = Agg & { k: string; rows: Row[] };
function by(rows: Row[], key: (r: Row) => string, days: string[]): Group[] {
  const m = new Map<string, Row[]>();
  for (const r of rows) {
    const k = key(r);
    (m.get(k) ?? m.set(k, []).get(k)!).push(r);
  }
  // 组内按 订单 → 花费 → GMV 降序：rows[0] 是该组代表行（显示的 VID / 主 SKU / 达人），须为出单最多的那条
  return [...m.entries()].map(([k, rs]) => ({
    k,
    rows: rs.sort((a, b) => b.o - a.o || b.c - a.c || b.g - a.g),
    ...agg(rs, days),
  }));
}
const vidKey = (r: Row) => `${r.site}|${r.vid}|${r.vid === "-1" ? r.spu : ""}`;
const creatorKey = (r: Row) =>
  `${r.site}|${r.acct === "card" ? "商品卡" : (r.handle ?? `vid:${r.vid}`)}`;

const ACCT: Record<Row["acct"], [string, string]> = {
  ext: ["达人", "bg-muted text-muted-foreground"],
  mk: ["营销号", "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"],
  own: ["官号", "bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300"],
  oc: ["自有渠道号", "bg-violet-50 text-violet-600 dark:bg-violet-900/25 dark:text-violet-300"],
  card: ["商品卡", "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300"],
};
const ACCT_KEYS: Row["acct"][] = ["ext", "mk", "own", "oc", "card"];
const Tag = ({ a }: { a: Row["acct"] }) => (
  <span className={`ml-1 rounded px-1 text-[11px] leading-[17px] ${ACCT[a][1]}`}>{ACCT[a][0]}</span>
);
const Help = ({ text }: { text: string }) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <button
        type="button"
        aria-label={`说明：${text}`}
        className="ml-1 inline-grid h-[15px] w-[15px] place-items-center rounded-full border border-muted-foreground text-[10px] text-muted-foreground"
        onClick={(e) => e.stopPropagation()}
      >
        ?
      </button>
    </TooltipTrigger>
    <TooltipContent className="max-w-60 text-xs">{text}</TooltipContent>
  </Tooltip>
);

const MET: Record<"g" | "o" | "c" | "roi", { label: string; money: boolean }> = {
  g: { label: "GMV (USD)", money: true },
  o: { label: "订单", money: false },
  c: { label: "花费", money: true },
  roi: { label: "ROI", money: false },
};
type MetKey = keyof typeof MET;
const C1 = "#0f8a84",
  C2 = "#e8a317";

function niceMax(x: number) {
  if (!(x > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(x)),
    n = x / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

function Chart({ tot, days, pick }: { tot: Agg; days: string[]; pick: MetKey[] }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [w, setW] = React.useState(1000);
  const [hover, setHover] = React.useState<number | null>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(320, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = 230,
    L = 56,
    R = 56,
    T = 14,
    B = 26;
  const ser = (k: MetKey) => tot.daily.map((d) => (k === "roi" ? (d.roi ?? 0) : d[k]));
  const [k1, k2] = pick;
  const same = !!k2 && MET[k1].money && MET[k2].money;
  const m1 = niceMax(Math.max(...ser(k1), ...(same ? ser(k2) : [])));
  const m2 = k2 ? (same ? m1 : niceMax(Math.max(...ser(k2)))) : m1;
  const x = (i: number) => L + (days.length <= 1 ? 0 : (i * (w - L - R)) / (days.length - 1));
  const y = (v: number, m: number) => T + (H - T - B) * (1 - v / m);
  const step = Math.ceil(days.length / 10);
  const lines: [MetKey | undefined, number, string][] = [
    [k1, m1, C1],
    [k2, m2, C2],
  ];
  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const r = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const px = e.clientX - r.left;
    setHover(
      Math.max(
        0,
        Math.min(
          days.length - 1,
          Math.round((px - L) / ((w - L - R) / Math.max(1, days.length - 1))),
        ),
      ),
    );
  };
  const hd = hover != null ? tot.daily[hover] : null;
  return (
    <div ref={ref} className="relative rounded-lg border bg-card px-3 py-2">
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>
          <i className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: C1 }} />
          {MET[k1].label}
        </span>
        {k2 && (
          <span>
            <i className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: C2 }} />
            {MET[k2].label}
            {same ? "（与左轴同刻度）" : ""}
          </span>
        )}
      </div>
      <svg
        width={w}
        height={H}
        viewBox={`0 0 ${w} ${H}`}
        role="img"
        aria-label="所选指标按日走势"
        className="block max-w-full"
      >
        {[0, 1, 2, 3, 4].map((t) => {
          const yy = T + ((H - T - B) * t) / 4;
          return (
            <g key={t} className="fill-muted-foreground text-[11px]">
              <line x1={L} x2={w - R} y1={yy} y2={yy} className="stroke-border" />
              <text x={L - 6} y={yy + 4} textAnchor="end">
                {f(m1 * (1 - t / 4))}
              </text>
              {k2 && (
                <text x={w - R + 6} y={yy + 4}>
                  {f(m2 * (1 - t / 4))}
                </text>
              )}
            </g>
          );
        })}
        {days.map((d, i) =>
          i % step === 0 || i === days.length - 1 ? (
            <text
              key={d}
              x={x(i)}
              y={H - 8}
              textAnchor="middle"
              className="fill-muted-foreground text-[11px]"
            >
              {d.slice(5)}
            </text>
          ) : null,
        )}
        {lines.map(
          ([k, m, c]) =>
            k && (
              <polyline
                key={k}
                fill="none"
                stroke={c}
                strokeWidth={2}
                points={ser(k)
                  .map((v, i) => `${x(i).toFixed(1)},${y(v, m).toFixed(1)}`)
                  .join(" ")}
              />
            ),
        )}
        {hover != null && (
          <>
            <line
              x1={x(hover)}
              x2={x(hover)}
              y1={T}
              y2={H - B}
              className="stroke-muted-foreground"
              strokeDasharray="3 3"
            />
            {lines.map(
              ([k, m, c]) =>
                k && (
                  <circle
                    key={k}
                    cx={x(hover)}
                    cy={y(ser(k)[hover], m)}
                    r={4}
                    fill={c}
                    className="stroke-card"
                    strokeWidth={2}
                  />
                ),
            )}
          </>
        )}
        <rect
          x={L}
          y={T}
          width={Math.max(0, w - L - R)}
          height={H - T - B}
          fill="transparent"
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
        />
      </svg>
      {hd && hover != null && (
        <div
          className="pointer-events-none absolute top-8 z-10 min-w-36 rounded-md border bg-popover px-3 py-2 text-xs shadow-md"
          style={x(hover) + 170 > w ? { left: x(hover) - 170 } : { left: x(hover) + 14 }}
        >
          <b className="mb-1 block">{days[hover]}</b>
          {(
            [
              ["g", "GMV", money(hd.g)],
              ["o", "订单", f(hd.o)],
              ["c", "消耗", money(hd.c)],
              ["roi", "ROI", f(hd.roi, 2)],
            ] as const
          ).map(([k, n, v]) => (
            <div
              key={k}
              className={`flex justify-between gap-4 tabular-nums ${pick.includes(k) ? "font-bold" : ""}`}
            >
              <span>{n}</span>
              <span>{v}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Spark({ daily, hot }: { daily: { o: number }[]; hot: boolean }) {
  const pts = daily.map((d) => d.o),
    m = Math.max(1, ...pts),
    w = 60,
    h = 16;
  const p = pts.map(
    (v, i) =>
      `${((i * (w - 4)) / Math.max(1, pts.length - 1) + 2).toFixed(1)},${(h - 2 - (v / m) * (h - 4)).toFixed(1)}`,
  );
  const [lx, ly] = (p[p.length - 1] ?? "0,0").split(",");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden className="ml-auto">
      <polyline
        points={p.join(" ")}
        fill="none"
        className="stroke-muted-foreground"
        strokeWidth={1.2}
      />
      <circle cx={lx} cy={ly} r={2.3} fill={hot ? "#d9480f" : C1} />
    </svg>
  );
}

/** 列：名称、排序键、是否数字列、宽度、「?」说明、只给读屏（头像 / 封面列不显示表头文字） */
type Col = [string, string | null, boolean, string, string?, boolean?];
const SKU_TIP = "货号 = SKU匹配表里该商品的第一行（去包装后缀 +B4）；下行为 PID";
const SKU_ROW_TIP = "按 站点 + 货号 合并，不按商品 ID 分行 · 只算视频，不含商品卡 · 一个链接含两个货号时单独一行，如 AR402+AR406";
const MET_COLS: Col[] = [
  ["归属", null, false, "8.5em"],
  ["订单", "o", true, "5%"],
  ["GMV (USD)", "g", true, "7%"],
  ["花费", "c", true, "6%"],
  ["ROI", "roi", true, "4.5%", "GMV ÷ 花费"],
  ["CTR", "ctr", true, "6em", "商品点击 ÷ 商品曝光"],
  ["CVR", "cvr", true, "6em", "订单 ÷ 商品点击"],
  ["CPM", "cpm", true, "4.5%", "花费 ÷ 商品曝光 × 1000"],
  ["CPA", "cpa", true, "4.5%", "花费 ÷ 订单"],
  ["走势", null, true, "6%"],
];
// 素材 / SKU 多两列：自然|广告、广告 ROI（负责人 2026-12-29）；METS(split) 与 metrics() 的顺序必须一致
const metCols = (dim: "creator" | "vid" | "sku"): Col[] =>
  dim === "creator"
    ? MET_COLS
    : MET_COLS.flatMap((c): Col[] =>
        c[0] === "订单"
          ? [c, ["自然 | 广告", null, true, "9.5em", "左 = 自然，右 = 广告，按联盟订单数（10-24 起） · 广告 = 按广告佣金计佣的单 · 官号拆不出，显示 —"]]
          : c[0] === "ROI"
            ? [["总 ROI", "roi", true, "6.5em", "GMV ÷ 花费"], ["广告 ROI", null, true, "6.5em", "GMV × 广告单金额占比 ÷ 花费"]]
            : [c],
      );
// 各维度左侧列（1209.595 负责人：达人表加头像列；素材表 = 封面 / VID / 站点 / 达人 / SKU；SKU 表 = SKU→PID→达人→VID）
const LEAD: Record<"creator" | "vid" | "sku", Col[]> = {
  creator: [
    ["头像", null, false, "44px", undefined, true],
    ["达人", "handle", false, "14%"],
    ["站点", null, false, "4.5%"],
    ["素材 VID", null, false, "14%"],
    ["SKU/PID", null, false, "11.5em", SKU_TIP],
  ],
  vid: [
    ["封面", null, false, "78px", undefined, true],
    [
      "素材 VID",
      null,
      false,
      "11.5%",
      "下行 = GMV Max 素材投放状态 · 新加坡时间每天 06:00 开始同步",
    ],
    ["站点", null, false, "4.5%"],
    ["达人", "handle", false, "13.5%"],
    ["发布时间", null, false, "8em", "站点当地时间"],
    ["SKU/PID", null, false, "11.5em", SKU_TIP],
    ["混剪到", null, false, "12em"],
  ],
  sku: [
    ["SKU", "sku", false, "14em", SKU_ROW_TIP],
    ["站点", null, false, "4.5%"],
    ["达人", null, false, "11%"],
    ["素材 VID", null, false, "15%"],
    ["混剪到", null, false, "12em"],
  ],
};

function CreatorOrdersPage() {
  const isAdmin = useIsAdmin(); // 1221.713：同步 / 改门槛只给管理员
  const [tab, setTab] = React.useState<"data" | "set" | "help">("data");
  const [dim, setDim] = React.useState<"creator" | "vid" | "sku">("creator");
  const COLS = [...LEAD[dim], ...metCols(dim)];
  // 视图：区间（按天数据）/ 月度（mat_month，2025-04 起）
  const [mode, setMode] = React.useState<"range" | "month">("range");
  const [met, setMet] = React.useState<Met>("o");
  const [nMonth, setNMonth] = React.useState(6); // 0 = 全部
  const monthRef = React.useRef<MonthHandle>(null);
  const [exporting, setExporting] = React.useState(false);
  const mix = useMix(api);
  const [mixFilter, setMixFilter] = React.useState<MixFilterValue>({ has: "", site: "" });
  // 封面 / 头像 / 主图 / 视频预览与投放分析共用（src/components/VideoMedia.tsx）
  const vm = useMedia((req) => api<MediaResp>({ action: "media", ...req }), mix.aside);
  const { media, px, broken, imgFail } = vm;
  const [imgPreview, setImgPreview] = React.useState<{ pid: string; url: string } | null>(null);
  const [span, setSpan] = React.useState("7"); // DATE_PRESETS 的 k；空 = 自选（custom）
  const [custom, setCustom] = React.useState<DateRange>(() => [sgToday(), sgToday()]);
  const [sites, setSites] = React.useState<string[]>([]); // 空 = 全部
  // 账号类型 / 归属同事：多选（负责人 2026-12-03），空 = 全部；账号存显示名，过滤时换成代码
  const [acct, setAcct] = React.useState<string[]>([]);
  const [owner, setOwner] = React.useState<string[]>([]);
  const [q, setQ] = React.useState("");
  const [sort, setSort] = React.useState<{ k: string; dir: number }>({ k: "o", dir: -1 });
  const [open, setOpen] = React.useState<Set<string>>(new Set());
  const [subPage, setSubPage] = React.useState<Record<string, number>>({});
  const [pick, setPick] = React.useState<MetKey[]>(["o", "roi"]);
  const [data, setData] = React.useState<Resp | null>(null);
  const [partial, setPartial] = React.useState<FirstScreen | null>(null);
  const reqId = React.useRef(0);
  const [loading, setLoading] = React.useState(true);
  const [err, setErr] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [setForm, setSetForm] = React.useState({ t_vid: 10, t_cr: 20, own_kw: "artphro" });
  const [progress, setProgress] = React.useState("");
  const [page, setPage] = React.useState(0);
  // 申样审核「出单 7/30 天」点击跳转（1218.680）：达人视图 + 近 30 天 + 搜索该达人，清掉其他筛选；页面保活时靠事件接收
  React.useEffect(() => {
    const take = () => {
      let j: { q?: string; span?: string; t?: number } | null = null;
      try { j = JSON.parse(sessionStorage.getItem(CO_JUMP_KEY) ?? "null"); sessionStorage.removeItem(CO_JUMP_KEY); } catch { /* 忽略 */ }
      if (!j?.q || Date.now() - (j.t ?? 0) > 60_000) return;
      setTab("data"); setMode("range"); setDim("creator"); setSpan(j.span ?? "30"); setSites([]); setAcct([]); setOwner([]); setQ(j.q); setPage(0);
    };
    take();
    window.addEventListener(CO_JUMP_KEY, take);
    return () => window.removeEventListener(CO_JUMP_KEY, take);
  }, []);
  const [pageSize, setPageSize] = React.useState(15);
  const tableRef = React.useRef<HTMLElement>(null);
  const theadRef = React.useRef<HTMLTableSectionElement>(null);
  const footRef = React.useRef<HTMLDivElement>(null);

  // 快捷项按当天重算（页面保活过夜后仍是「今天」）；自选日期固定
  const spanPreset = DATE_PRESETS.find((p) => p.k === span);
  const [start, end] = (spanPreset && presetRange(spanPreset)) ?? custom;
  const days = React.useMemo(() => daysBetween(start, end), [start, end]);
  // 先出第一屏（1201.436）：①只取合计 + 走势 + 订单前几页达人 ②后台再取全量，到达后切换维度/排序/筛选才可用
  const load = React.useCallback(() => {
    const id = ++reqId.current;
    type QR = Omit<Resp, "rows"> & {
      rows?: Row[];
      packed?: Packed;
      partial?: FirstScreen | null;
      stale?: string | null;
    };
    const apply = (r: QR) => {
      if (id !== reqId.current) return;
      setData({ ...r, rows: r.packed ? unpackRows(r.packed) : (r.rows ?? []) });
      setSetForm(r.settings);
    };
    setLoading(true);
    setErr("");
    const topN = Math.max(30, pageSize * 3);
    api<QR>({ action: "query", start, end, top: topN })
      .then(async (r) => {
        apply(r);
        if (id !== reqId.current) return;
        setPartial(r.partial ?? null);
        setLoading(false); // 第一屏出来即停转圈；全量在后台继续
        // 旧缓存秒开（stale）或第一屏（partial）后，后台再取最新全量；两者都没有 = 已是最新全量
        if (!r.partial && !r.stale) return;
        // 1202.454：缓存 5 分钟内就不再取全量
        if (!r.partial && r.stale && Date.now() - Date.parse(r.stale) < 5 * 60_000) return;
        const full = await api<QR>({ action: "query", start, end });
        apply(full);
        if (id === reqId.current) setPartial(null);
      })
      .catch((e) => {
        if (id === reqId.current) setErr((e as Error).message);
      })
      .finally(() => {
        if (id === reqId.current) setLoading(false);
      });
    // pageSize 只用于第一屏取多少，不因窗口大小变化重新读取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, end]);
  React.useEffect(load, [load]);
  const [own, setOwn] = React.useState<{ n: number; at: string | null } | null>(null);
  const loadOwn = React.useCallback(() => {
    api<{ n: number; at: string | null }>({ action: "own_status" })
      .then(setOwn)
      .catch(() => setOwn(null));
  }, []);
  React.useEffect(() => {
    if (tab === "set") loadOwn();
  }, [tab, loadOwn]);

  const allSites = React.useMemo(() => {
    const s = new Set<string>([
      ...(data?.rows ?? []).map((r) => r.site),
      ...(data?.states ?? []).map((x) => x.country),
    ]);
    return [...s].sort(bySiteOrder);
  }, [data]);
  const on = React.useMemo(() => new Set(sites.length ? sites : allSites), [sites, allSites]);
  const st = data?.settings ?? { t_vid: 10, t_cr: 20, own_kw: "artphro" };
  // 第一屏数据只对默认视图（达人维度、按订单降序、不筛选）成立；其他视图等全量
  const defaultView =
    dim === "creator" &&
    sort.k === "o" &&
    sort.dir === -1 &&
    !sites.length &&
    !acct.length &&
    !owner.length &&
    !q.trim();
  const waitFull = !!partial && !defaultView;
  // 蒙版：读取中，或筛选后在等全量；读取失败后收起并显示原因
  const refreshing = !err && (loading || waitFull);
  const rows = React.useMemo(() => {
    const qq = q.trim().toLowerCase();
    if (waitFull) return [];
    return (data?.rows ?? []).filter(
      (r) =>
        on.has(r.site) &&
        (dim !== "sku" || r.vid !== "-1") && // SKU 只算视频（负责人 2026-12-29）
        (dim !== "vid" || !mixFilter.has || (r.vid !== "-1" && mixPass(mixFilter, mix.byVid.get(r.vid)))) &&
        (!acct.length || acct.includes(ACCT[r.acct][0])) &&
        (!owner.length || owner.includes(r.owner ?? "未归属")) &&
        (!qq ||
          [r.handle, r.nick, r.vid, r.sku, r.spu, r.pname].some((x) =>
            String(x ?? "")
              .toLowerCase()
              .includes(qq),
          )),
    );
  }, [data, on, acct, owner, q, waitFull, dim, mixFilter, mix.byVid]);
  // 素材 / SKU：联盟订单拆自然 / 广告，主数据之外单独取
  const [split, setSplit] = React.useState<{ k: string; m: Map<string, Split> } | null>(null);
  const splitKey = `${start}|${end}`;
  React.useEffect(() => {
    if (dim === "creator" || mode !== "range" || split?.k === splitKey) return;
    let live = true;
    api<{ rows: [string, string, string, number, number, number, number][] }>({ action: "split", start, end })
      .then((r) => live && setSplit({ k: splitKey, m: new Map(r.rows.map((x) => [`${x[0]}|${x[1]}|${x[2]}`, [x[3], x[4], x[5], x[6]]])) }))
      .catch((e) => live && toast.error(`自然 / 广告没读到：${(e as Error).message}`));
    return () => { live = false; };
  }, [dim, mode, splitKey, split?.k, start, end]);
  const splitOf = (rs: Row[]): Split | null => {
    if (!split || split.k !== splitKey) return null;
    const t: Split = [0, 0, 0, 0];
    for (const r of rs) split.m.get(`${r.site}|${r.vid}|${r.spu}`)?.forEach((v, i) => { t[i] += v; });
    return t[0] ? t : null;
  };
  // 同事下拉：BD → 剪辑 → 官号 → 其他 → 未归属（负责人 2026-12-03），组内按中文名
  const owners = React.useMemo(() => {
    const rank = (o: string) =>
      o === "官号" ? 2 : data?.roles?.[o] === "BD" ? 0 : data?.roles?.[o] === "EDITOR" ? 1 : 3;
    return [...new Set((data?.rows ?? []).map((r) => r.owner).filter(Boolean) as string[])].sort(
      (a, b) => rank(a) - rank(b) || a.localeCompare(b, "zh"),
    );
  }, [data]);
  // 所选日期起点所在月已离职（1227.813 负责人定）：下拉里收进「离职」、表格里置灰
  const isOff = (o: string) => {
    const l = data?.left;
    return !!l && o in l && !onStaff({ active: false, left_date: l[o] }, start);
  };
  const tot = React.useMemo((): Agg => {
    if (!partial || waitFull) return agg(rows, days);
    const p = partial;
    const daily = days.map((d) => {
      const v = p.daily[d] ?? [0, 0, 0];
      return { o: v[0], g: v[1], c: v[2], roi: v[2] ? v[1] / v[2] : null };
    });
    return {
      o: p.o,
      g: p.g,
      c: p.c,
      imp: p.imp,
      clk: p.clk,
      daily,
      roi: p.c ? p.g / p.c : null,
      ctr: p.imp ? p.clk / p.imp : null,
      cvr: p.clk ? p.o / p.clk : null,
      cpm: p.imp ? (p.c / p.imp) * 1000 : null,
      cpa: p.o ? p.c / p.o : null,
      peak: Math.max(0, ...daily.map((d) => d.o)),
    };
  }, [rows, days, partial, waitFull]);
  const crG = React.useMemo(() => by(rows, creatorKey, days), [rows, days]);
  const vidG = React.useMemo(() => by(rows, vidKey, days), [rows, days]);
  // 素材维度按 VID × SKU 分行（负责人 2026-12-03：同一 VID 可能多个 SKU 出单，不汇总成一行）；爆单仍按 VID 合计判
  const vidSkuG = React.useMemo(
    () => by(rows, (r) => `${r.site}|${r.vid}|${r.spu}`, days),
    [rows, days],
  );
  const hotC = new Set(
    crG.filter((g) => g.rows[0].acct !== "card" && g.peak >= st.t_cr).map((g) => g.k),
  );
  const hotV = new Set(
    vidG.filter((g) => g.rows[0].vid !== "-1" && g.peak >= st.t_vid).map((g) => g.k),
  );
  const multi = days.length > 1;

  const groups = React.useMemo(() => {
    const gs =
      dim === "creator"
        ? crG
        : dim === "vid"
          ? vidSkuG
          : by(rows, (r) => `${r.site}|${r.sku}`, days);
    const k = sort.k;
    const val = (g: Group): string | number =>
      k === "handle"
        ? (g.rows[0].nick || g.rows[0].handle || "").toLowerCase()
        : k === "sku"
          ? g.rows[0].sku || g.rows[0].spu
          : ((g as unknown as Record<string, number | null>)[k] ?? -1);
    return [...gs].sort((a, b) => {
      const va = val(a),
        vb = val(b);
      return (va > vb ? 1 : va < vb ? -1 : 0) * sort.dir;
    });
  }, [dim, crG, vidSkuG, rows, days, sort]);

  React.useEffect(() => setPage(0), [dim, mode, start, end, sites, acct, owner, q, sort, mixFilter]);
  // 每页行数：表头贴住屏幕顶部、拉到底刚好看到本页最后一行和页脚
  React.useLayoutEffect(() => {
    const calc = () => {
      // 主行固定 42px（两行字的达人行也一样高）；一页 = 表头 + 全部行 + 页脚 正好一屏（负责人 2026-12-01）
      const rows = tableRef.current?.querySelectorAll("tbody tr:not(.co-child)") ?? [];
      const rowH = Math.max(42, ...[...rows].map((r) => (r as HTMLElement).offsetHeight));
      const avail =
        window.innerHeight -
        (theadRef.current?.offsetHeight ?? 36) -
        (footRef.current?.offsetHeight ?? 36) -
        16;
      setPageSize(Math.max(5, Math.floor(avail / rowH)));
    };
    calc();
    window.addEventListener("resize", calc);
    return () => window.removeEventListener("resize", calc);
  }, [data, dim, tab, mode]);
  const totalGroups = partial && !waitFull ? partial.groups : groups.length;
  const pages = Math.max(1, Math.ceil(totalGroups / pageSize));
  // 第一屏只带了前几页：翻到未加载的页先等全量
  const loadedPages = Math.max(1, Math.ceil(groups.length / pageSize));
  const cur = Math.min(page, pages - 1);
  const goPage = (n: number) => {
    setPage(n);
    requestAnimationFrame(() =>
      tableRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }),
    );
  };

  const toggle = (k: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  // 归属：显示最新素材（VID 越大发布越晚）的归属同事；多位时显示「最新 +N」，悬停 / 聚焦列出全部（新 → 旧）（负责人 2026-12-01）
  const ownerCell = (rs: Row[]) => {
    const vidNum = (v: string) => (/^\d+$/.test(v) ? BigInt(v) : 0n);
    const k = [
      ...new Set(
        rs
          .filter((r) => r.owner)
          .sort((a, b) =>
            vidNum(b.vid) > vidNum(a.vid) ? 1 : vidNum(b.vid) < vidNum(a.vid) ? -1 : 0,
          )
          .map((r) => r.owner as string),
      ),
    ];
    return k.length > 1 ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0} aria-label={`归属：${k.join("、")}`} className="cursor-default">
            <span className={isOff(k[0]) ? "text-muted-foreground" : undefined}>{k[0]}</span>
            <span className="text-muted-foreground"> +{k.length - 1}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent className="text-xs">
          {k.map((x, i) => (
            <div key={x}>
              {x}
              {isOff(x) ? <span className="text-muted-foreground">（离职）</span> : null}
              {i === 0 ? <span className="text-muted-foreground">（最新）</span> : null}
            </div>
          ))}
        </TooltipContent>
      </Tooltip>
    ) : k.length ? (
      <span className={isOff(k[0]) ? "text-muted-foreground" : undefined} title={isOff(k[0]) ? "离职" : undefined}>{k[0]}</span>
    ) : (
      <span className="text-amber-600">未归属</span>
    );
  };
  // 页面显示到的 VID / 达人，渲染后统一去取封面与头像
  const { creators: needA, pids: needP } = vm.need;
  // PID 主图缩略图（1214.614）：点开看原图；没有图时留空格子
  const pidImg = (site: string, pid: string) => {
    const k = `${site}|${pid}`;
    const m = media.p[k];
    if (m === undefined && pid !== "-1") needP.push([site, pid]);
    const thumb = m?.[0] ?? m?.[1] ?? null;
    if (!thumb || broken.has(thumb))
      return <span aria-hidden className="mr-2 block h-8 w-8 shrink-0 rounded bg-muted" />;
    return (
      <button
        type="button"
        aria-label={`查看主图 ${pid}`}
        onClick={(e) => {
          e.stopPropagation();
          setImgPreview({ pid, url: m?.[1] ?? thumb });
        }}
        className="mr-2 block h-8 w-8 shrink-0 overflow-hidden rounded bg-muted ring-primary hover:ring-2 focus-visible:ring-2"
      >
        <img
          src={px(thumb)}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => imgFail(thumb)}
          className="h-full w-full object-cover"
        />
      </button>
    );
  };
  const avatar = (r: Row) => {
    const name = r.nick || r.handle || "";
    if (r.acct === "card" || !r.handle)
      return <span aria-hidden className="h-7 w-7 shrink-0 rounded-full bg-muted" />;
    const k = `${r.site}|${r.handle}`;
    const url = media.a[k];
    if (url === undefined) needA.push([r.site, r.handle]);
    return url && !broken.has(url) ? (
      <img
        src={px(url)}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => imgFail(url)}
        className="h-7 w-7 shrink-0 rounded-full bg-muted object-cover"
      />
    ) : (
      <span
        aria-hidden
        className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-muted text-xs text-muted-foreground"
      >
        {[...name][0]?.toUpperCase() ?? ""}
      </span>
    );
  };
  const info = (r: Row): VideoInfo => ({ site: r.site, vid: r.vid, sku: r.sku, name: r.handle || r.nick });
  const cover = (r: Row) => vm.cover(r.site, r.vid, info(r));
  const mixCell = (r: Row) => (r.vid === "-1" ? "" : <MixCell vid={r.vid} list={mix.byVid.get(r.vid)} onAdd={() => vm.open(info(r))} />);
  // 达人：主行昵称、副行用户名（1209.595 负责人，**变更**：原主行用户名）；无昵称时主行用户名
  const who = (r: Row, withAvatar = false) =>
    r.acct === "card" ? (
      <span className="inline-flex min-w-0 items-center gap-2">
        {withAvatar && avatar(r)}
        <span className="text-muted-foreground">商品卡</span>
      </span>
    ) : (
      <span className="inline-flex min-w-0 items-center gap-2">
        {withAvatar && avatar(r)}
        <span className="inline-flex min-w-0 flex-col leading-tight select-text">
          <span className="truncate">
            {r.nick || r.handle || <span className="text-amber-600">未识别</span>}
            <Tag a={r.acct} />
          </span>
          <small className="truncate text-[11.5px] text-muted-foreground">
            {r.nick ? (r.handle ?? "") : ""}
          </small>
        </span>
      </span>
    );
  const vidCell = (r: Row, withCover = true, withTitle = true) =>
    r.vid === "-1" ? (
      <span className="inline-flex min-w-0 items-center gap-2">
        {withCover && cover(r)}
        <span className="text-muted-foreground">商品卡</span>
      </span>
    ) : (
      <span className="inline-flex min-w-0 items-center gap-2">
        {withCover && cover(r)}
        <span className="inline-flex min-w-0 flex-col leading-tight select-text">
          <span className="truncate font-mono text-[12.5px]">{r.vid}</span>
          {/* 下行：投放状态（1209.599）+ 商品名 */}
          {(withTitle || media.s[r.vid]) && (
            <small
              className="flex min-w-0 items-center gap-1 text-[11.5px] text-muted-foreground"
              title={r.pname ?? undefined}
            >
              {media.s[r.vid] && <DeliveryTag s={media.s[r.vid]} />}
              {withTitle && (
                <span className="truncate">
                  <ListingTitle title={r.pname} />
                </span>
              )}
            </small>
          )}
        </span>
      </span>
    );
  // 发布时间（站点当地）：日期主行、时分副行；商品卡 / 未取到显示 —
  const postedCell = (vid: string) => {
    const t = vid === "-1" ? null : media.t[vid];
    if (!t) return <span className="text-muted-foreground">—</span>;
    return (
      <span className="inline-flex flex-col leading-tight tabular-nums select-text">
        <span>{t.slice(0, 10)}</span>
        <small className="text-[11.5px] text-muted-foreground">{t.slice(11, 16)}</small>
      </span>
    );
  };
  const skuCell = (r: Row) => (
    <span
      className="inline-flex min-w-0 flex-col leading-tight select-text"
      title={r.pname ?? undefined}
    >
      <span className="truncate">{r.sku || <span className="text-muted-foreground">—</span>}</span>
      <small className="truncate font-mono text-[11.5px] text-muted-foreground">{r.spu}</small>
    </span>
  );
  const Tog = ({ k }: { k: string }) => (
    <button
      type="button"
      onClick={() => toggle(k)}
      aria-expanded={open.has(k)}
      aria-label={open.has(k) ? "收起" : "展开"}
      className="mr-1 inline-grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <ChevronRight className={`h-5 w-5 transition-transform ${open.has(k) ? "rotate-90" : ""}`} />
    </button>
  );
  const adRoi = (x: Agg & { rows?: Row[] }) => {
    const t = splitOf(x.rows ?? []);
    return t && t[2] && x.c ? ((x.g * t[3]) / t[2] / x.c).toFixed(2) : "—";
  };
  const metrics = (x: Agg & { rows?: Row[] }, hot: boolean) => [
    <>
      {hot && <span className="text-orange-600">🔥 </span>}
      {f(x.o)}
    </>,
    ...(dim === "creator" ? [] : [<RatioBar s={splitOf(x.rows ?? [])} />]),
    money(x.g),
    x.c ? money(x.c) : "—",
    x.roi == null ? (
      "—"
    ) : (
      <span
        className={
          x.roi >= 3
            ? "font-medium text-green-700 dark:text-green-400"
            : x.roi < 1.5
              ? "text-red-600"
              : ""
        }
      >
        {x.roi.toFixed(2)}
      </span>
    ),
    ...(dim === "creator" ? [] : [adRoi(x)]),
    pct(x.ctr),
    pct(x.cvr),
    f(x.cpm, 2),
    f(x.cpa, 2),
    <Spark daily={x.daily} hot={hot} />,
  ];
  const tr = (cells: React.ReactNode[], cls: string, key: string) => (
    <tr key={key} className={`${cls.includes("co-child") ? "" : "h-[42px]"} ${cls}`}>
      {cells.map((c, i) => (
        <td
          key={i}
          className={`overflow-hidden text-ellipsis whitespace-nowrap border-b px-2.5 py-1.5 align-middle ${COLS[i][2] ? "text-right tabular-nums" : ""}`}
        >
          {c}
        </td>
      ))}
    </tr>
  );

  // 展开行内分页：每组 20 行一页（负责人 2026-11-30）
  const SUB = 20;
  const subSlice = <T,>(k: string, xs: T[]) => {
    const n = Math.max(1, Math.ceil(xs.length / SUB));
    const p = Math.min(subPage[k] ?? 0, n - 1);
    return { list: xs.slice(p * SUB, (p + 1) * SUB), p, n };
  };
  const subPager = (k: string, p: number, n: number) =>
    n > 1 ? (
      <tr key={`${k}/pager`} className="co-child bg-muted/50">
        <td colSpan={COLS.length} className="border-b px-2.5 py-1 text-right text-xs">
          <PageNav compact page={p} pages={n} onPage={(x) => setSubPage((s) => ({ ...s, [k]: x }))} />
        </td>
      </tr>
    ) : null;
  const CHILD = "co-child bg-muted/50 text-[13px] shadow-[inset_3px_0_0_hsl(var(--primary))]";

  const body: React.ReactNode[] = [];
  const nCre = (rs: Row[]) => (
    <span className="text-muted-foreground">{new Set(rs.map(creatorKey)).size} 位</span>
  );
  const nVid = (rs: Row[]) => (
    <span className="text-muted-foreground">{new Set(rs.map((y) => y.vid)).size} 个</span>
  );
  for (const g of groups.slice(cur * pageSize, (cur + 1) * pageSize)) {
    const r = g.rows[0];
    const isHot =
      dim === "creator" ? hotC.has(g.k) : dim === "vid" ? hotV.has(vidKey(g.rows[0])) : false;
    const hotCls = isHot ? "shadow-[inset_3px_0_0_#d9480f]" : "";
    if (dim === "creator") {
      body.push(
        tr(
          [
            avatar(r),
            <span className="flex items-center">
              <Tog k={g.k} />
              {who(r)}
            </span>,
            <SiteTag s={r.site} />,
            nVid(g.rows),
            r.acct === "card" ? "" : r.sku || "—",
            ownerCell(g.rows),
            ...metrics(g, isHot),
          ],
          hotCls,
          g.k,
        ),
      );
      if (open.has(g.k) && r.acct === "card") {
        // 商品卡：按商品订单量取前 10，其余合并为「其他」
        // 第一屏时库内已把第 11 名以后合并成 spu = other:N 的一行
        const isOther = (y: Row) => y.spu.startsWith("other:");
        const ps = by(
          g.rows.filter((y) => !isOther(y)),
          (y) => y.spu,
          days,
        ).sort((a, b) => b.o - a.o);
        const merged = g.rows.filter(isOther);
        for (const x of ps.slice(0, 10))
          body.push(
            tr(
              ["", "", "", "", skuCell(x.rows[0]), ownerCell(x.rows), ...metrics(x, false)],
              CHILD,
              `${g.k}/${x.k}`,
            ),
          );
        const rest = ps.slice(10);
        const restN = rest.length + merged.reduce((n, y) => n + (Number(y.spu.slice(6)) || 0), 0);
        if (restN) {
          const restRows = [...rest.flatMap((x) => x.rows), ...merged];
          body.push(
            tr(
              [
                "",
                "",
                "",
                "",
                <span className="text-muted-foreground">其他 {restN} 个商品</span>,
                ownerCell(restRows),
                ...metrics(agg(restRows, days), false),
              ],
              CHILD,
              `${g.k}/其他`,
            ),
          );
        }
      } else if (open.has(g.k)) {
        const { list, p, n } = subSlice(
          g.k,
          by(g.rows, (y) => y.vid, days).sort((a, b) => b.o - a.o),
        );
        for (const x of list)
          body.push(
            tr(
              [
                "",
                "",
                "",
                vidCell(x.rows[0]),
                skuCell(x.rows[0]),
                ownerCell(x.rows),
                ...metrics(x, false),
              ],
              CHILD,
              `${g.k}/${x.k}`,
            ),
          );
        body.push(subPager(g.k, p, n));
      }
    } else if (dim === "vid") {
      body.push(
        tr(
          [
            <span className="flex items-center gap-2">{r.vid !== "-1" && mix.check(info(r))}{cover(r)}</span>,
            <span className="inline-flex min-w-0 flex-col leading-tight select-text">
              <span className="truncate font-mono text-[12.5px]">
                {r.vid === "-1" ? "" : r.vid}
              </span>
              {r.vid === "-1" ? (
                <span className="text-muted-foreground">商品卡</span>
              ) : (
                <DeliveryTag s={media.s[r.vid]} />
              )}
            </span>,
            <SiteTag s={r.site} />,
            who(r, true),
            postedCell(r.vid),
            skuCell(r),
            mixCell(r),
            ownerCell(g.rows),
            ...metrics(g, isHot),
          ],
          hotCls,
          g.k,
        ),
      );
    } else {
      // 站点 + 货号一行（负责人 2026-12-29，**变更**：原 SKU → PID → 达人 → VID 四层）；展开 = 下单规格 + 素材，数字只算该视频 × 该货号
      const pm = new Map<string, number>();
      for (const y of g.rows) pm.set(y.spu, (pm.get(y.spu) ?? 0) + y.o);
      const pids = [...pm.entries()].sort((a, b) => b[1] - a[1]);
      body.push(
        tr(
          [
            <span className="flex items-center">
              <Tog k={g.k} />
              {pidImg(r.site, pids[0][0])}
              <span className="inline-flex min-w-0 flex-col items-start leading-tight select-text">
                <span className="truncate">{r.sku || <span className="text-muted-foreground">未匹配</span>}</span>
                <PidPeek pids={pids} render={(pid) => pidImg(r.site, pid)} />
              </span>
            </span>,
            <SiteTag s={r.site} />,
            nCre(g.rows),
            nVid(g.rows.filter((y) => y.o > 0)),
            "",
            ownerCell(g.rows),
            ...metrics(g, false),
          ],
          "",
          g.k,
        ),
      );
      if (!open.has(g.k)) continue;
      if (r.sku) body.push(<SpecsLine key={`${g.k}/specs`} api={api} site={r.site} sku={r.sku} start={start} end={end} cols={COLS.length} />);
      const vl = subSlice(
        g.k,
        by(g.rows, (y) => y.vid, days).sort((a, b) => b.o - a.o),
      );
      for (const x of vl.list)
        body.push(
          tr(
            [
              <span className="flex justify-end">{mix.check(info(x.rows[0]))}</span>,
              "",
              who(x.rows[0], true),
              vidCell(x.rows[0], true, false),
              mixCell(x.rows[0]),
              ownerCell(x.rows),
              ...metrics(x, false),
            ],
            CHILD,
            `${g.k}/${x.k}`,
          ),
        );
      body.push(subPager(g.k, vl.p, vl.n));
    }
  }
  const nowMonth = +sgToday().slice(0, 7).replace("-", "");
  const monthSites = SITE_ORDER.filter((x) => x !== "BR") as string[];
  // 按当前筛选导出全部行；素材表列序同飞书「素材表现表」
  const doExport = async () => {
    setExporting(true);
    try {
      if (mode === "month") return await monthRef.current?.exportXlsx();
      const r2 = (x: number | null) => (x == null ? "" : Math.round(x * 100) / 100), r4 = (x: number | null) => (x == null ? "" : Math.round(x * 1e4) / 1e4);
      const ratio = (x: Group) => { const t = splitOf(x.rows); return [t ? r4(1 - t[1] / t[0]) : "", t ? r4(t[1] / t[0]) : ""]; };
      const roi2 = (x: Group) => { const v = adRoi(x); return v === "—" ? "" : +v; };
      const period = start === end ? start : `${start} ~ ${end}`;
      let head: string[], aoa: unknown[][];
      if (dim === "vid") {
        const gs = groups.filter((x) => x.rows[0].vid !== "-1");
        const pd = await api<Record<string, string>>({ action: "posted", vids: gs.map((x) => x.rows[0].vid) });
        head = ["站点", "商品 ID", "TikTok 账号", "视频 ID", "发布时间", "日期", "SKU", "SKU订单数", "成本", "ROI", "CTR", "CVR", "总收入", "商品广告曝光数", "商品广告点击数", "混剪账号", "混剪人员", "昵称", "归属", "自然占比", "广告占比", "广告 ROI"];
        aoa = gs.map((x) => {
          const r = x.rows[0], mx = mix.byVid.get(r.vid) ?? [];
          return [r.site, r.spu, r.handle ?? "", r.vid, pd[r.vid] ?? "", period, r.sku, x.o, r2(x.c), r2(x.roi), r4(x.ctr), r4(x.cvr), r2(x.g), x.imp, x.clk,
            mx.map((m) => `${m[2]}-${m[3]}`).join(","), [...new Set(mx.map((m) => m[4]).filter(Boolean))].join(","), r.nick ?? "", r.owner ?? "", ...ratio(x), roi2(x)];
        });
      } else {
        const c = dim === "creator";
        head = [...(c ? ["站点", "用户名", "昵称", "账号类型"] : ["站点", "SKU", "商品 ID", "达人数"]), "出单素材", "订单", "GMV (USD)", "花费", "ROI", "CTR", "CVR", "CPM", "CPA", ...(c ? [] : ["自然占比", "广告占比", "广告 ROI"])];
        aoa = groups.map((x) => {
          const r = x.rows[0];
          return [...(c ? [r.site, r.handle ?? (r.acct === "card" ? "商品卡" : ""), r.nick ?? "", ACCT[r.acct][0]] : [r.site, r.sku || "未匹配", [...new Set(x.rows.map((y) => y.spu))].join(","), new Set(x.rows.map(creatorKey)).size]),
            new Set(x.rows.filter((y) => y.o > 0 && y.vid !== "-1").map((y) => y.vid)).size, x.o, r2(x.g), r2(x.c), r2(x.roi), r4(x.ctr), r4(x.cvr), r2(x.cpm), r2(x.cpa), ...(c ? [] : [...ratio(x), roi2(x)])];
        });
      }
      const XLSX = await import("xlsx");
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...aoa]), "区间");
      XLSX.writeFile(wb, exportName(`${{ creator: "达人", vid: "素材", sku: "SKU" }[dim]}_${start}_${end}.xlsx`));
      toast.success(`已导出 ${aoa.length.toLocaleString("en-US")} 行`);
    } catch (e) {
      toast.error(`导出失败：${(e as Error).message}`);
    } finally {
      setExporting(false);
    }
  };
  const kpi = (k: MetKey, val: string) => {
    const sel = multi && pick.includes(k),
      color = pick[0] === k ? C1 : C2;
    return (
      <button
        key={k}
        type="button"
        disabled={!multi}
        aria-pressed={sel}
        onClick={() =>
          setPick((p) =>
            p.includes(k) ? (p.length > 1 ? p.filter((x) => x !== k) : p) : [...p, k].slice(-2),
          )
        }
        className="relative grid min-w-0 gap-0.5 rounded-lg border bg-card px-3 py-2 text-left disabled:cursor-default"
        style={
          sel
            ? { borderColor: color, background: `color-mix(in srgb, ${color} 9%, transparent)` }
            : undefined
        }
      >
        <small className="text-xs text-muted-foreground">{MET[k].label}</small>
        <strong className="truncate text-xl font-bold tabular-nums">{val}</strong>
        {multi && (
          <span
            aria-hidden
            className="absolute right-2.5 top-2.5 h-3.5 w-3.5 rounded-[3px] border-[1.5px]"
            style={sel ? { background: color, borderColor: color } : undefined}
          />
        )}
      </button>
    );
  };
  const plain = (n: string, v: string, s2?: string) => (
    <div className="grid min-w-0 gap-0.5 rounded-lg border bg-card px-3 py-2">
      <small className="text-xs text-muted-foreground">{n}</small>
      <strong className="truncate text-xl font-bold tabular-nums">{v}</strong>
      {s2 && <span className="truncate text-xs text-muted-foreground">{s2}</span>}
    </div>
  );
  const lastOk = (data?.states ?? [])
    .map((s) => s.last_ok_at)
    .filter(Boolean)
    .sort()
    .pop();

  return (
    <TooltipProvider delayDuration={150}>
      <div className="grid w-full gap-3 p-4">
        <div className={`flex items-end gap-5 border-b ${ABOVE_MASK}`}>
          {(["data", "set", "help"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`-mb-px border-b-2 px-0.5 pb-2 pt-1 text-sm ${tab === t ? "border-primary font-medium" : "border-transparent text-muted-foreground"}`}
            >
              {{ data: "数据", set: "设置", help: "说明" }[t]}
            </button>
          ))}
          <span
            className="ml-auto pb-2 text-xs text-muted-foreground"
            title={lastTiming || undefined}
          >
            {lastOk
              ? `GMV Max 更新于 ${new Date(lastOk).toLocaleString("zh-CN", { hour12: false })}`
              : ""}
          </span>
        </div>

        {tab === "data" && (
          <>
            <div
              role="toolbar"
              aria-label="筛选"
              className="relative z-[35] flex flex-wrap items-center gap-y-2 rounded-lg border bg-card px-2 py-1.5 [&>*]:border-l [&>*]:px-3 [&>*:first-child]:border-l-0 [&>*:first-child]:pl-0"
            >
              <div className="flex gap-0.5 rounded-md bg-muted p-0.5" aria-label="维度">
                {(["creator", "vid", "sku"] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={dim === d}
                    onClick={() => {
                      setDim(d);
                      setOpen(new Set());
                    }}
                    className={`rounded px-3.5 py-0.5 text-sm ${dim === d ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
                  >
                    {{ creator: "达人", vid: "素材", sku: "SKU" }[d]}
                  </button>
                ))}
              </div>
              <div className="flex gap-0.5 rounded-md bg-muted p-0.5" aria-label="视图">
                {(["range", "month"] as const).map((m) => (
                  <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={`rounded px-3 py-0.5 text-sm ${mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>
                    {{ range: "区间", month: "月度" }[m]}
                  </button>
                ))}
              </div>
              {mode === "month" && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex gap-0.5 rounded-md bg-muted p-0.5" aria-label="月度指标">
                    {(["o", "g", "c", "r"] as const).map((m) => (
                      <button key={m} type="button" aria-pressed={met === m} onClick={() => setMet(m)} className={`rounded px-3 py-0.5 text-sm ${met === m ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>
                        {{ o: "订单", g: "GMV", c: "花费", r: "ROI" }[m]}
                      </button>
                    ))}
                  </div>
                  <select aria-label="月份范围" value={nMonth} onChange={(e) => setNMonth(+e.target.value)} className="h-7 rounded-md border bg-background px-1.5 text-sm">
                    <option value={6}>近 6 个月</option>
                    <option value={12}>近 12 个月</option>
                    <option value={0}>2025-04 起</option>
                  </select>
                </div>
              )}
              {mode === "range" && <div className="flex flex-wrap items-center gap-1.5">
                <DateRangePicker
                  className="h-7"
                  start={start}
                  end={end}
                  onChange={(s, e, preset) => {
                    setSpan(preset ?? "");
                    setCustom([s, e]);
                  }}
                />
                <MultiSelect
                  hideLabel
                  label="全部账号"
                  options={ACCT_KEYS.map((k) => ACCT[k][0])}
                  value={acct}
                  onChange={setAcct}
                />
                <MultiSelect
                  hideLabel
                  label="全部同事"
                  options={[...owners.filter((o) => !isOff(o)), "未归属"]}
                  folded={{ label: "离职", options: owners.filter(isOff) }}
                  value={owner}
                  onChange={setOwner}
                />
                <button
                  type="button"
                  aria-label="重新读取"
                  title="重新读取"
                  onClick={load}
                  className="grid h-7 w-7 place-items-center rounded-md border hover:bg-muted"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                </button>
              </div>}
              <div className="ml-auto flex items-center gap-2">
                {mix.batch}
                <input
                  aria-label="搜索"
                  type="search"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="达人名称 / VID / SKU"
                  className="h-7 w-56 rounded-md border bg-background px-2 text-sm"
                />
                <button type="button" disabled={exporting || (mode === "range" && (!data || !!partial))} aria-label="按当前筛选导出 Excel" title="按当前筛选导出 Excel" onClick={() => void doExport()} className="grid h-7 w-7 place-items-center rounded-md border hover:bg-muted disabled:opacity-50">
                  <FileDown className={`h-3.5 w-3.5 ${exporting ? "animate-pulse" : ""}`} />
                </button>
              </div>
            </div>

            {mode === "month" ? (
              <MonthView
                ref={monthRef} api={api} dim={dim} met={met} q={q}
                from={nMonth ? shiftMonth(nowMonth, 1 - nMonth) : 202504} to={nowMonth}
                siteList={monthSites} sites={sites} onSites={setSites} mixFilter={mixFilter} onMixFilter={setMixFilter}
                mixes={mix.byVid} mixRev={mix.byVid} check={mix.check} aside={mix.aside}
                onJump={(m, s, k) => {
                  const a = `${Math.floor(m / 100)}-${String(m % 100).padStart(2, "0")}`, t = sgToday();
                  const z = new Date(Date.UTC(Math.floor(m / 100), m % 100, 0)).toISOString().slice(0, 10);
                  setSpan(""); setCustom([`${a}-01`, z > t ? t : z]); setSites([s]); setQ(k); setMode("range");
                }}
              />
            ) : (
            <>
            {/* 换日期 / 筛选后等数据期间：盖住旧数据，免得误以为数据没变（负责人 2026-12-03） */}
            <PageLoading show={refreshing} error={err} onRetry={load} text={!loading && waitFull ? "正在读取全部数据，请稍后…" : undefined} />
            <div className="grid min-w-0 gap-3" aria-busy={refreshing}>
              <section
                aria-label="汇总"
                className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8"
              >
                {kpi("g", money(tot.g))}
                {kpi("o", f(tot.o))}
                {kpi("c", money(tot.c))}
                {kpi("roi", f(tot.roi, 2))}
                {plain("CTR", pct(tot.ctr))}
                {plain("CVR", pct(tot.cvr))}
                {plain("CPA", f(tot.cpa, 2))}
                {partial
                  ? plain("爆单", "—", "读取全部数据中…")
                  : plain(
                      "爆单",
                      String(hotC.size + hotV.size),
                      `达人 ${hotC.size} · 素材 ${hotV.size}`,
                    )}
              </section>

              {multi && <Chart tot={tot} days={days} pick={pick} />}

              <section ref={tableRef} className="min-w-0 scroll-mt-0 rounded-lg border bg-card">
                <div className="overflow-x-auto">
                  <table className={`w-full ${dim === "creator" ? "min-w-[1640px]" : dim === "vid" ? "min-w-[2080px]" : "min-w-[1840px]"} table-fixed border-collapse text-sm`}>
                    <colgroup>
                      {COLS.map((c) => (
                        <col key={c[0]} style={{ width: c[0] === "站点" ? (sites.length ? "10em" : "6.5em") : c[3] }} />
                      ))}
                    </colgroup>
                    <thead ref={theadRef}>
                      <tr>
                        {COLS.map(([n, k, num, , tip, sr]) => (
                          <th
                            key={n}
                            aria-label={sr ? n : undefined}
                            className={`border-b px-2.5 py-2 text-xs font-medium text-muted-foreground ${num ? "text-right" : "text-left"} ${k ? "cursor-pointer hover:text-foreground" : ""}`}
                            onClick={
                              k
                                ? () => setSort((s) => ({ k, dir: s.k === k ? -s.dir : -1 }))
                                : undefined
                            }
                          >
                            {sr ? (
                              <span className="sr-only">{n}</span>
                            ) : n === "站点" ? (
                              <SiteFilter sites={allSites} value={sites} onChange={setSites} />
                            ) : n === "混剪到" && dim === "vid" ? (
                              <MixFilter value={mixFilter} onChange={setMixFilter} />
                            ) : (
                              n
                            )}
                            {tip && <Help text={tip} />}
                            {sort.k === k ? (sort.dir < 0 ? " ↓" : " ↑") : ""}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {body.length ? (
                        body
                      ) : (
                        <tr>
                          <td
                            colSpan={COLS.length}
                            className="p-8 text-center text-muted-foreground"
                          >
                            {refreshing
                              ? ""
                              : err
                                ? "读取失败"
                                : on.size
                                ? "所选日期没有数据"
                                : "未选站点"}
                          </td>
                        </tr>
                      )}
                      {/* 不满一页用空行占位，页脚位置不变（负责人 2026-12-24）；有展开行时不补 */}
                      {!open.size && (
                        <PadRows
                          n={pageSize - Math.max(1, groups.slice(cur * pageSize, (cur + 1) * pageSize).length)}
                          cols={COLS.length}
                          h={42}
                          className="co-child"
                        />
                      )}
                    </tbody>
                  </table>
                </div>
                <div
                  ref={footRef}
                  className="flex flex-wrap items-center gap-3 px-3 py-2 text-xs text-muted-foreground"
                >
                  <span>{totalGroups} 行</span>
                  <PageNav
                    className="ml-auto"
                    page={cur}
                    pages={pages}
                    limit={partial ? loadedPages - 1 : undefined}
                    onPage={goPage}
                  />
                </div>
              </section>
            </div>
            </>
            )}
          </>
        )}

        {tab === "set" && (
          <div className="grid max-w-4xl gap-4 rounded-lg border bg-card p-4 text-sm">
            <h3 className="font-medium">爆单标记（所选日期内任一天达到即标）</h3>
            <div className="grid grid-cols-[max-content_110px_auto] items-center gap-x-3 gap-y-2">
              <label htmlFor="co-tvid">单素材单日订单 ≥</label>
              <input
                id="co-tvid"
                type="number"
                min={1}
                className="h-8 rounded-md border bg-background px-2"
                value={setForm.t_vid}
                onChange={(e) => setSetForm({ ...setForm, t_vid: +e.target.value })}
              />
              <span className="text-muted-foreground">单</span>
              <label htmlFor="co-tcr">单达人单日订单 ≥</label>
              <input
                id="co-tcr"
                type="number"
                min={1}
                className="h-8 rounded-md border bg-background px-2"
                value={setForm.t_cr}
                onChange={(e) => setSetForm({ ...setForm, t_cr: +e.target.value })}
              />
              <span className="text-muted-foreground">单</span>
              <label htmlFor="co-kw">官号：账号名包含</label>
              <input
                id="co-kw"
                className="h-8 rounded-md border bg-background px-2"
                value={setForm.own_kw}
                onChange={(e) => setSetForm({ ...setForm, own_kw: e.target.value })}
              />
              <span className="text-muted-foreground">另加接口标为官号的账号</span>
            </div>
            <div>
              <button
                type="button"
                disabled={busy || !isAdmin}
                title={isAdmin ? undefined : ADMIN_ONLY_TIP}
                className="h-8 rounded-md bg-primary px-4 text-primary-foreground disabled:opacity-60"
                onClick={() => {
                  setBusy(true);
                  api({ action: "settings", ...setForm })
                    .then(() => {
                      toast.success("已保存");
                      load();
                    })
                    .catch((e) => toast.error((e as Error).message))
                    .finally(() => setBusy(false));
                }}
              >
                保存
              </button>
            </div>
            <div className="flex items-center gap-3 border-t pt-3">
              <h3 className="font-medium">自有账号</h3>
              <Help text="飞书剪辑素材登记表「发布账号表」A 区域 · D 用户名 · E 昵称；代号含「主号」= 官号，其余 = 自有渠道号；每晚 23:00 自动同步" />
              <span className="text-muted-foreground tabular-nums">
                {own
                  ? `${own.n} 个${own.at ? ` · ${new Date(own.at).toLocaleString("zh-CN", { hour12: false })}` : ""}`
                  : ""}
              </span>
              <button
                type="button"
                disabled={busy || !isAdmin}
                title={isAdmin ? undefined : ADMIN_ONLY_TIP}
                className="ml-auto h-8 rounded-md border px-3 hover:bg-muted disabled:opacity-60"
                onClick={() => {
                  setBusy(true);
                  api<{ n: number }>({ action: "own_sync" })
                    .then((r) => {
                      toast.success(`已同步 ${r.n} 个自有账号`);
                      loadOwn();
                      load();
                    })
                    .catch((e) => toast.error(`同步失败：${(e as Error).message}`))
                    .finally(() => setBusy(false));
                }}
              >
                立即同步
              </button>
            </div>
            <div className="flex items-center gap-3 border-t pt-3">
              <h3 className="font-medium">月度数据</h3>
              <Help text="当月每天新加坡 08:56 更新，每月 1–5 号顺带重算上月 · 导入 = 重算 2026-01 至今 + 从飞书「素材表现表」读 2025-04～12 和混剪登记（只读飞书，网页已有的登记不覆盖）" />
              <button
                type="button"
                disabled={busy || !isAdmin}
                title={isAdmin ? undefined : ADMIN_ONLY_TIP}
                className="ml-auto h-8 rounded-md border px-3 hover:bg-muted disabled:opacity-60"
                onClick={async () => {
                  setBusy(true);
                  const bad = new Set<string>();
                  try {
                    let cursor: number | null = 0;
                    while (cursor != null) {
                      const r: { next: number | null; total: number; label: string; bad: string[] } = await api({ action: "mat_import", cursor });
                      r.bad.forEach((x) => bad.add(x));
                      cursor = r.next;
                      setProgress(`导入 ${cursor ?? r.total} / ${r.total} · ${r.label}`);
                    }
                    await mix.load();
                    if (bad.size) toast.warning(`已导入；${bad.size} 个混剪账号认不出国家，没导入：${[...bad].slice(0, 5).join("、")}`, { duration: 20_000 });
                    else toast.success("已导入飞书历史");
                  } catch (e) {
                    toast.error(`导入中断，请重新点一次：${(e as Error).message}`, { duration: 20_000 });
                  } finally {
                    setBusy(false);
                    setProgress("");
                  }
                }}
              >
                {busy && progress.startsWith("导入") ? progress : "导入飞书历史"}
              </button>
            </div>
            <div className="flex items-center gap-3 border-t pt-3">
              <h3 className="font-medium">各广告户同步</h3>
              <button
                type="button"
                disabled={busy || !isAdmin}
                title={isAdmin ? undefined : ADMIN_ONLY_TIP}
                className="ml-auto h-8 rounded-md border px-3 hover:bg-muted disabled:opacity-60"
                onClick={async () => {
                  setBusy(true);
                  try {
                    let cursor: number | null = 0,
                      errs = 0;
                    while (cursor != null) {
                      const r: {
                        next: number | null;
                        total: number;
                        report: { error?: string }[];
                      } = await api({ action: "refresh_step", cursor });
                      errs += r.report.filter((x) => x.error).length;
                      cursor = r.next;
                      setProgress(`同步 ${cursor ?? r.total} / ${r.total}（广告户 × 天）`);
                    }
                    cursor = 0;
                    while (cursor != null) {
                      const r: { next: number | null; total: number } = await api({
                        action: "names_step",
                        cursor,
                      });
                      cursor = r.next;
                      setProgress(`补达人名 ${cursor ?? r.total} / ${r.total} 个站点`);
                    }
                    if (errs) toast.warning(`已刷新，${errs} 个户有问题，见下表`);
                    else toast.success("已刷新今天和昨天");
                    load();
                  } catch (e) {
                    toast.error((e as Error).message);
                  } finally {
                    setBusy(false);
                    setProgress("");
                  }
                }}
              >
                {busy && !progress.startsWith("导入") ? progress || "刷新中…" : "立即刷新"}
              </button>
            </div>
            <table className="w-full table-fixed border-collapse text-[13px]">
              <thead>
                <tr className="text-left text-muted-foreground">
                  {["站点", "广告户", "最近成功", "行数", "问题"].map((h) => (
                    <th key={h} className="border bg-muted/50 px-2 py-1 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...(data?.states ?? [])]
                  .sort(
                    (a, b) =>
                      Number(!!b.active) - Number(!!a.active) ||
                      bySiteOrder(a.country, b.country) ||
                      (a.advertiser_name ?? "").localeCompare(b.advertiser_name ?? ""),
                  )
                  .map((s) => (
                    <tr key={s.advertiser_id} className={s.active ? "" : "text-muted-foreground"}>
                      <td className="border px-2 py-1">{s.country}</td>
                      <td className="border px-2 py-1">{s.advertiser_name ?? s.advertiser_id}</td>
                      <td className="border px-2 py-1">
                        {s.last_ok_at
                          ? new Date(s.last_ok_at).toLocaleString("zh-CN", { hour12: false })
                          : "—"}
                      </td>
                      <td
                        className="border px-2 py-1 text-right tabular-nums"
                        title={s.rows_date ?? undefined}
                      >
                        {s.active && busy ? (
                          <span className="text-muted-foreground">读取中</span>
                        ) : (
                          (s.rows_n ?? s.last_rows ?? "—")
                        )}
                      </td>
                      <td className="border px-2 py-1 text-amber-700 dark:text-amber-400">
                        {s.last_error ?? ""}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === "help" && (
          <div className="grid max-w-4xl gap-3 rounded-lg border bg-card p-4 text-[13px]">
            <h3 className="text-sm font-medium">数据来源</h3>
            <table className="w-full table-fixed border-collapse">
              <colgroup>
                <col className="w-[22%]" />
                <col className="w-[42%]" />
                <col className="w-[12%]" />
                <col />
              </colgroup>
              <thead>
                <tr className="text-left text-muted-foreground">
                  {["列", "来源", "更新", "备注"].map((h) => (
                    <th key={h} className="border bg-muted/50 px-2 py-1 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="[&_td]:border [&_td]:px-2 [&_td]:py-1 [&_td]:align-top [&_td:first-child]:font-medium">
                <tr>
                  <td>订单、GMV、花费、ROI、CTR、CVR</td>
                  <td>GMV Max 报表（素材 × 商品 × 天）</td>
                  <td>新加坡时间每天 06:00 开始</td>
                  <td>含自然流量，今天的数据截至最近一次同步</td>
                </tr>
                <tr>
                  <td>CPM、CPA</td>
                  <td>花费 ÷ 商品曝光 × 1000；花费 ÷ 订单</td>
                  <td>同上</td>
                  <td>曝光为商品广告曝光</td>
                </tr>
                <tr>
                  <td>达人用户名、昵称、账号类型</td>
                  <td>TikTok Shop 视频分析（按 VID）</td>
                  <td>每天取数后补新 VID</td>
                  <td>昵称只有出单视频才有</td>
                </tr>
                <tr>
                  <td>官号 / 自有渠道号</td>
                  <td>
                    飞书剪辑素材登记表「发布账号表」（A 区域 · D 用户名 · E 昵称）：代号含「主号」=
                    官号，其余 = 自有渠道号
                  </td>
                  <td>每晚</td>
                  <td>用户名优先，无用户名才比昵称；接口标官号的也算官号</td>
                </tr>
                <tr>
                  <td>素材投放状态</td>
                  <td>GMV Max 报表 creative_delivery_status（同一 VID 多组时取花费最大的组）</td>
                  <td>新加坡时间每天 06:00 开始</td>
                  <td>后台的 Performing / Outstanding 档位接口没有</td>
                </tr>
                <tr>
                  <td>SKU</td>
                  <td>飞书「SKU匹配表-TK」该商品的第一行，去掉包装后缀 +B4；两个货号写成 AR402+AR406</td>
                  <td>每晚</td>
                  <td>报表只到商品（PID）</td>
                </tr>
                <tr>
                  <td>月度数据</td>
                  <td>2025-04～12 飞书「素材表现表」（只有出单素材）· 2026-01～10 归因上传表 · 2026-11 起 GMV Max 报表</td>
                  <td>新加坡时间每天 08:56</td>
                  <td>只算视频，不含商品卡</td>
                </tr>
                <tr>
                  <td>自然 | 广告</td>
                  <td>联盟订单：有广告佣金比例 = 广告单，其余 = 自然单</td>
                  <td>新加坡时间每天 08:00 开始</td>
                  <td>2026-10-24 起；官号不走联盟，拆不出</td>
                </tr>
                <tr>
                  <td>混剪到</td>
                  <td>网页登记；历史从飞书导入（飞书没有日期）</td>
                  <td>实时</td>
                  <td>只能删自己登记的，站长 / 管理员可删全部</td>
                </tr>
                <tr>
                  <td>归属</td>
                  <td>VID 登记人优先，其次达人归属（用户名、昵称）</td>
                  <td>每晚</td>
                  <td>官号显示「官号」</td>
                </tr>
              </tbody>
            </table>
            <h3 className="text-sm font-medium">口径</h3>
            <table className="w-full table-fixed border-collapse">
              <colgroup>
                <col className="w-[22%]" />
                <col />
              </colgroup>
              <tbody className="[&_td]:border [&_td]:px-2 [&_td]:py-1 [&_td:first-child]:font-medium">
                <tr>
                  <td>日期</td>
                  <td>按各广告户时区的自然日（GMV Max 素材数据只能按天取）</td>
                </tr>
                <tr>
                  <td>ROI</td>
                  <td>GMV ÷ 花费；广告 ROI = GMV × 广告单金额占比 ÷ 花费</td>
                </tr>
                <tr>
                  <td>CTR / CVR</td>
                  <td>商品点击 ÷ 商品曝光；订单 ÷ 商品点击</td>
                </tr>
                <tr>
                  <td>金额</td>
                  <td>广告户币种（当前全部为 USD）</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
      {vm.dialog}
      <Dialog open={!!imgPreview} onOpenChange={(o) => !o && setImgPreview(null)}>
        <DialogContent className="w-auto max-w-[min(92vw,640px)] gap-2 p-3">
          <DialogTitle className="pr-6 font-mono text-sm font-normal">
            {imgPreview?.pid}
          </DialogTitle>
          {imgPreview && (
            <img
              src={px(imgPreview.url)}
              alt={`主图 ${imgPreview.pid}`}
              referrerPolicy="no-referrer"
              className="max-h-[80vh] w-full rounded object-contain"
            />
          )}
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}
