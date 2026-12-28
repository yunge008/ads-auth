// 店铺「商品表现」计算（浏览器内）：库里每日结果 prod_day → 按天 / 按周的取消退货率、毛利率。口径与例子见 docs/PRODUCT_REPORT.md
import { titleMark, shortSku } from "@/components/ListingTitle";
import { feeOf, unitCosts, type SkuKey } from "./attr-margin";
import { shiftDay } from "./date-range";
import { parseConfig } from "./fin-panel/config";
import { SETTLED_ENOUGH } from "./fin-panel/settle";
import type { FeishuTables } from "./fin-panel/types";

/** 订单从 2026-08 起入库；广告费（按 listing）从 2026-09-02 起 */
export const PROD_FROM = "2026-08-01", MARGIN_FROM = "2026-09-02";
/** 近 14 天的取消、退款还没发生完 */
export const SOFT_DAYS = 14;
const REBATE = 0.045;

/** [日, listing, SKU ID, 商家SKU, 变体名, 订单, 发货前取消, 发货后取消, 退款申请, （以下只有毛利率读）已结算单, 样品单, 样品已结算单, GMV, 结算额, 财务收入, 财务退款, 样品结算额, 广告费USD, 对不到商品的结算额, 仓库件数] */
export type ProdRow = [string, string, string, string, string, number, number, number, number,
  number?, number?, number?, number?, number?, number?, number?, number?, number?, number?, Record<string, [number, number, number, number]>?];
/** 库函数 prod_day_read 的返回：商品、仓库名只传一次，行 = [第几天, 商品序号, 各数字…, [[仓库序号, 4 种件数]…]] */
export type ProdPacked = { min: string | null; max: string | null; at: string | null; keys: [string, string, string, string][]; whs: string[]; rows: (number | null | number[][])[][]; titles: Record<string, string> };
export function unpack(p: ProdPacked & { sites: string[] }, from: string): ProdPayload {
  const days = new Map<number, string>(), { keys, whs, rows, ...rest } = p;
  const day = (i: number) => days.get(i) ?? (days.set(i, shiftDay(from, i)), days.get(i)!);
  return {
    ...rest,
    rows: rows.map((r) => {
      const w = r[16] as number[][] | null | undefined;
      return [day(r[0] as number), ...keys[r[1] as number], ...r.slice(2, 16), w ? Object.fromEntries(w.map(([h, ...q]) => [whs[h], q])) : undefined] as unknown as ProdRow;
    }),
  };
}
export type ProdPayload = { min: string | null; max: string | null; at: string | null; rows: ProdRow[]; titles: Record<string, string>; sites: string[] };

export type Pick = { pid: string | null; sku: string | null };
const skuOf = (r: ProdRow) => r[3] || r[4] || r[2];

// ── 时间分段 ──
export type Bucket = { from: string; to: string; label: string };
/** 按周 = 周一到周日；首尾不满一周的按实际日期合计 */
export function buckets(from: string, to: string, weekly: boolean): Bucket[] {
  const out: Bucket[] = [];
  for (let d = from; d <= to;) {
    const wd = (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7;
    const end = weekly ? shiftDay(d, 6 - wd) : d, e = end > to ? to : end;
    out.push({ from: d, to: e, label: d.slice(5) });
    d = shiftDay(e, 1);
  }
  return out;
}

// ── 下拉选项：订单量 · SKU · 【~-链接】 ──
export type Option = Pick & { key: string; n: number; name: string; mark: string; title: string };

export function listingOptions(rows: ProdRow[], titles: Record<string, string>, from: string, to: string): Option[] {
  const n = new Map<string, number>(), top = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (!r[1] || r[0] < from || r[0] > to) continue;
    if (!r[2]) n.set(r[1], (n.get(r[1]) ?? 0) + r[5]);
    else { const m = top.get(r[1]) ?? new Map<string, number>(); m.set(skuOf(r), (m.get(skuOf(r)) ?? 0) + r[5]); top.set(r[1], m); }
  }
  const out = [...n].filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]).map(([pid, c]): Option => {
    const best = [...(top.get(pid) ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0] ?? pid;
    return { key: pid, pid, sku: null, n: c, name: shortSku(best), mark: titleMark(titles[pid]) ?? "", title: titles[pid] ?? pid };
  });
  return tellApart(out, (o) => `${o.name}|${o.mark}`);
}

/** 一个 SKU 只在一条链接 → 一行；在多条链接 → 先合计，再每条链接一行 */
export function skuOptions(rows: ProdRow[], titles: Record<string, string>, from: string, to: string): Option[] {
  const by = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (!r[2] || !r[5] || r[0] < from || r[0] > to) continue;
    const m = by.get(skuOf(r)) ?? new Map<string, number>();
    m.set(r[1], (m.get(r[1]) ?? 0) + r[5]);
    by.set(skuOf(r), m);
  }
  const out: Option[] = [];
  for (const [sku, m] of by) {
    const links = tellApart([...m].map(([pid, n]): Option => ({ key: `${sku}|${pid}`, pid, sku, n, name: sku, mark: titleMark(titles[pid]) ?? "", title: titles[pid] ?? pid })), (o) => o.mark);
    if (links.length > 1) out.push({ key: sku, pid: null, sku, n: links.reduce((a, l) => a + l.n, 0), name: sku, mark: `${links.length} 条链接合计`, title: "" });
    out.push(...links);
  }
  return out.sort((a, b) => b.n - a.n || Number(!!a.pid) - Number(!!b.pid));
}
/** 名称和链接标记都一样时补商品 ID 后 4 位 */
function tellApart(list: Option[], id: (o: Option) => string): Option[] {
  const c = new Map<string, number>();
  for (const o of list) c.set(id(o), (c.get(id(o)) ?? 0) + 1);
  return list.map((o) => (c.get(id(o))! > 1 ? { ...o, mark: `${o.mark} …${o.pid!.slice(-4)}`.trim() } : o));
}

// ── 取消退货率 ──
/** 站点、listing 用已去重的合计行；SKU 各行相加 */
const hit = (r: ProdRow, p: Pick) => (p.sku == null ? r[2] === "" && r[1] === (p.pid ?? "") : r[2] !== "" && skuOf(r) === p.sku && (p.pid == null || r[1] === p.pid));

export type CancelPoint = Bucket & { n: number; b: number; a: number; r: number; soft: boolean };
export function cancelSeries(rows: ProdRow[], p: Pick, bs: Bucket[], last: string): CancelPoint[] {
  const by = new Map<string, [number, number, number, number]>();
  for (const r of rows) if (hit(r, p)) { const x = by.get(r[0]) ?? [0, 0, 0, 0]; for (let i = 0; i < 4; i++) x[i] += r[5 + i] as number; by.set(r[0], x); }
  const softFrom = shiftDay(last, 1 - SOFT_DAYS);
  return bs.map((k) => {
    const o = { ...k, n: 0, b: 0, a: 0, r: 0, soft: k.to >= softFrom };
    for (let d = k.from; d <= k.to; d = shiftDay(d, 1)) { const x = by.get(d); if (x) { o.n += x[0]; o.b += x[1]; o.a += x[2]; o.r += x[3]; } }
    return o;
  });
}

// ── 毛利 ──
/** 金额 USD。goods = 结算额 − 商品成本（非样品单）；其余为正数成本 */
export type Money = { gmv: number; goods: number; ad: number; sample: number; fees: number };
export type MarginPoint = Bucket & Money & { profit: number; est: boolean };
export type MarginModel = {
  /** 日 → listing → SKU */
  sku: { d: string; pid: string; sku: string; m: Money }[];
  /** 日|listing → 广告费（已扣返点）；日|'' → 对不到商品的结算额（负数成本） */
  ad: Map<string, number>; rest: Map<string, number>;
  /** listing → 日 → SKU → GMV，用来分广告费 */
  g: Map<string, Map<string, Map<string, number>>>;
  est: Set<string>;
};
const nil = (): Money => ({ gmv: 0, goods: 0, ad: 0, sample: 0, fees: 0 });

type Agg = { n: number; g: number; G: number; R: number; S: number; c: number; sc: number };
const ratios = (a: Agg) => ({ keep: a.G / a.g, refund: -a.R / a.G, fee: (a.G + a.R - a.S) / a.G, cost: a.c > 0 ? a.sc / a.c : 0 });

/** 毛利率要读的范围：参照窗口（现在往前 45 天）、广告分摊（往前 30 天）、整月订单（分仓储费、税筹） */
export function marginWindow(from: string, to: string, last: string): [string, string] {
  const lo = [shiftDay(from, -30), shiftDay(last, -45), `${from.slice(0, 7)}-01`].sort()[0];
  const [y, m] = to.split("-").map(Number), end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return [lo < PROD_FROM ? PROD_FROM : lo, end > last ? last : end];
}

export function marginModel(site: string, rows: ProdRow[], tables: FeishuTables, last: string): MarginModel {
  const cfg = parseConfig(tables), fx = cfg.params[site]?.rate ?? 0, cn = cfg.cnRate;
  if (!(fx > 0) || !(cn > 0)) throw new Error(`飞书「默认配置表」没有 ${site} 汇率`);
  const lines = rows.filter((r) => r[2] !== "");
  const keys: SkuKey[] = lines.flatMap((r) => Object.keys(r[19] ?? {}).map((wh): SkuKey => [r[2], r[3], r[4], wh]));
  const cost = unitCosts(site, keys, tables);
  /** 四种件数各自的货本 USD */
  const goodsCost = (r: ProdRow) => {
    const o = [0, 0, 0, 0];
    for (const [wh, q] of Object.entries(r[19] ?? {})) { const c = (cost.get([r[2], r[3], r[4], wh].join("|")) ?? 0) / cn; q.forEach((x, i) => { o[i] += x * c; }); }
    return o;
  };
  const costs = lines.map(goodsCost);

  // 结算满 99% 的日子用实际结算；45 天前的不再等
  const est = new Set<string>(), old = shiftDay(last, -45);
  for (const r of rows) if (!r[1] && !r[2] && r[0] >= old && r[5] - r[6] > 0 && r[9]! / (r[5] - r[6]) < SETTLED_ENOUGH) est.add(r[0]);

  // 没结算完：售价 × 留存 × (1 − 退款率 − 费率) − 货本 × 成本发生率；比率取往前 45～15 天，单少的 listing 往全站靠 n ÷ (n + 100)
  const refTo = shiftDay(last, -15);
  const zero = (): Agg => ({ n: 0, g: 0, G: 0, R: 0, S: 0, c: 0, sc: 0 });
  const refOf = (use: (d: string) => boolean) => {
    const by = new Map<string, Agg>(), all = zero(); let sn = 0, ss = 0;
    lines.forEach((r, i) => {
      if (!use(r[0])) return;
      const a = by.get(r[1]) ?? zero(); by.set(r[1], a);
      for (const x of [a, all]) { x.n += r[5]; x.g += r[12]!; x.S += r[13]!; x.G += r[14]!; x.R += r[15]!; x.c += costs[i][0]; x.sc += costs[i][1]; }
      sn += r[11]!; ss += r[16]!;
    });
    return { by, all, freight: sn >= 5 ? -ss / sn / fx : 1.5 };
  };
  let ref = refOf((d) => d >= old && d < refTo);
  if (ref.all.n < 30 || ref.all.G <= 0) ref = refOf((d) => !est.has(d));
  const base = ref.all.G > 0 && ref.all.g > 0 ? ratios(ref.all) : null;
  const memo = new Map<string, ReturnType<typeof ratios> | null>();
  const rate = (pid: string) => {
    if (!memo.has(pid)) {
      const a = ref.by.get(pid), own = base && a && a.G > 0 && a.g > 0 && a.c > 0 ? ratios(a) : null, w = own ? a!.n / (a!.n + 100) : 0;
      memo.set(pid, base && own ? { keep: w * own.keep + (1 - w) * base.keep, refund: w * own.refund + (1 - w) * base.refund, fee: w * own.fee + (1 - w) * base.fee, cost: w * own.cost + (1 - w) * base.cost } : base);
    }
    return memo.get(pid)!;
  };

  // 仓储费、税筹：当月金额 ÷ 当月订单，每单一样多；没过完的月份按已过天数折
  const perOrder = new Map<string, number>(), monthN = new Map<string, number>();
  for (const r of lines) monthN.set(r[0].slice(0, 7), (monthN.get(r[0].slice(0, 7)) ?? 0) + r[5]);
  for (const [ym, n] of monthN) {
    const [y, m] = ym.split("-").map(Number), dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const elapsed = last.slice(0, 7) === ym ? Number(last.slice(8)) / dim : 1;
    perOrder.set(ym, n > 0 ? (feeOf(cfg.storage, ym, site)[0] / fx + feeOf(cfg.tax, ym, site)[0] / cn) * elapsed / n : 0);
  }

  const out: MarginModel = { sku: [], ad: new Map(), rest: new Map(), g: new Map(), est };
  for (const r of rows) {
    if (r[17]) out.ad.set(`${r[0]}|${r[1]}`, r[17] * (1 - REBATE));
    if (r[18]) out.rest.set(r[0], r[18] / fx);
  }
  lines.forEach((r, i) => {
    const [c, sc, su, sus] = costs[i], m = nil(), soft = est.has(r[0]), q = soft ? rate(r[1]) : null;
    m.gmv = r[12]! / fx;
    m.goods = q ? m.gmv * q.keep * (1 - q.refund - q.fee) - c * q.cost : r[13]! / fx - sc;
    m.sample = -r[16]! / fx + (soft ? su + (r[10]! - r[11]!) * ref.freight : sus);
    m.fees = r[5] * (perOrder.get(r[0].slice(0, 7)) ?? 0);
    out.sku.push({ d: r[0], pid: r[1], sku: skuOf(r), m });
    const p = out.g.get(r[1]) ?? new Map<string, Map<string, number>>(); out.g.set(r[1], p);
    const d = p.get(r[0]) ?? new Map<string, number>(); p.set(r[0], d);
    d.set(skuOf(r), (d.get(skuOf(r)) ?? 0) + r[12]!);
  });
  return out;
}

/** 广告费只到 listing：按该 listing 近 30 天各 SKU 的 GMV 占比分给 SKU */
function adShare(g: MarginModel["g"], pid: string, sku: string, day: string): number {
  const p = g.get(pid);
  if (!p) return 0;
  let own = 0, all = 0;
  for (let i = 0, d = day; i < 30; i++, d = shiftDay(d, -1)) for (const [s, v] of p.get(d) ?? []) { all += v; if (s === sku) own += v; }
  return all > 0 ? own / all : 0;
}

export function marginSeries(model: MarginModel, p: Pick, bs: Bucket[]): MarginPoint[] {
  const by = new Map<string, Money>();
  const at = (d: string) => { let m = by.get(d); if (!m) by.set(d, (m = nil())); return m; };
  const pids = new Set<string>();
  for (const x of model.sku) {
    if ((p.pid != null && x.pid !== p.pid) || (p.sku != null && x.sku !== p.sku)) continue;
    pids.add(x.pid);
    const m = at(x.d);
    m.gmv += x.m.gmv; m.goods += x.m.goods; m.sample += x.m.sample; m.fees += x.m.fees;
  }
  const lo = bs[0]?.from ?? "", hi = bs.at(-1)?.to ?? "";
  for (const [k, v] of model.ad) {
    const [d, pid] = k.split("|");
    if (d < lo || d > hi) continue;
    if (p.sku == null ? p.pid == null || pid === p.pid : pids.has(pid)) at(d).ad += p.sku == null ? v : v * adShare(model.g, pid, p.sku, d);
  }
  if (p.pid == null && p.sku == null) for (const [d, v] of model.rest) at(d).goods += v;
  return bs.map((k) => {
    const o = { ...k, ...nil(), profit: 0, est: false };
    for (let d = k.from; d <= k.to; d = shiftDay(d, 1)) {
      if (model.est.has(d)) o.est = true;
      const m = by.get(d);
      if (m) for (const f of Object.keys(m) as (keyof Money)[]) o[f] += m[f];
    }
    o.profit = o.goods - o.ad - o.sample - o.fees;
    return o;
  });
}

// ── 双轴：0 线对齐，比率轴截到 ±100% ──
const nice = (v: number) => { const p = 10 ** Math.floor(Math.log10(v || 1)); return [1, 2, 2.5, 5, 10].find((m) => m * p >= v - 1e-12)! * p; };
export type Axes = { rate: number[]; bar: number[] };
export function axes(rates: (number | null)[], bars: number[]): Axes {
  const rs = rates.filter((v): v is number => v != null && Number.isFinite(v));
  const rMax = nice(Math.min(1, Math.max(0.04, ...rs))), bMax = nice(Math.max(4, ...bars));
  const lo = Math.max(-Math.min(0, ...bars) / bMax, -Math.max(-1, Math.min(0, ...rs)) / rMax);
  const k = lo <= 0 ? [0, 0.25, 0.5, 0.75, 1] : lo <= 0.5 ? [-0.5, 0, 0.5, 1] : [-1, -0.5, 0, 0.5, 1];
  // 亏损比盈利大得多时放大整个轴，保证负柱不出界
  const s = lo > 1 ? nice(lo * bMax) / bMax : 1, t = lo > 1 ? Math.min(1 / rMax, s) : 1;
  return { rate: k.map((x) => x * rMax * Math.max(1, t)), bar: k.map((x) => x * bMax * s) };
}
