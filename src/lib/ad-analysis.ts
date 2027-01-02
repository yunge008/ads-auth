// 投放分析（0102.864，取代 GMV Max 日报）：数据解包、分组规则、默认门槛。页面与「需要授权」飞书同步共用。
// 金额在库里是分（USD），解包后一律是美元。规则说明见 docs/AD_ANALYSIS.md。
import { deliveryLabel } from "@/lib/delivery-status";

export type Num = { c: number; g: number; o: number; i: number; k: number };
export type Raw = {
  days: [string, string, number, number, number][];
  prev: [string, number, number, number][];
  groups: [string, string, string | null, string | null, number, number, number, number, number, number][];
  pids: [string, string | null, string | null][];
  gp: [number, number, number, number, number][];
  mats: [string, string, number, number, number, number, number, number, number, number, string | null, string | null, string | null, string | null, string | null][];
  min: string | null;
  synced: string | null;
};
export type Pid = { pid: string; title: string | null; sku: string | null };
export type GroupPid = Pid & { c: number; g: number; o: number };
export type Group = Num & { idx: number; site: string; id: string; name: string; on: boolean; known: boolean; vids: number; pids: GroupPid[] };
export type Mat = Num & { site: string; vid: string; pid: Pid; nPid: number; group: Group; status: string; raw: string | null; handle: string | null; nick: string | null; posted: string | null; acct: string | null };
export type Data = { days: { site: string; d: string; c: number; g: number; o: number }[]; prev: Map<string, { c: number; g: number; n: number }>; groups: Group[]; mats: Mat[]; min: string | null; synced: string | null };

export function unpack(r: Raw): Data {
  const pids: Pid[] = r.pids.map(([pid, title, sku]) => ({ pid, title, sku }));
  const groups: Group[] = r.groups.map(([site, id, name, st, c, g, o, i, k, vids], idx) => ({
    idx, site, id, name: id === "0" ? "未记录组" : name || id, on: st === "ENABLE", known: !!st, c: c / 100, g: g / 100, o, i, k, vids, pids: [],
  }));
  for (const [gi, pi, c, g, o] of r.gp) groups[gi].pids.push({ ...pids[pi], c: c / 100, g: g / 100, o });
  return {
    days: r.days.map(([site, d, c, g, o]) => ({ site, d, c: c / 100, g: g / 100, o })),
    prev: new Map(r.prev.map(([s, c, g, n]) => [s, { c: c / 100, g: g / 100, n }])),
    groups,
    mats: r.mats.map(([site, vid, c, g, o, i, k, pi, nPid, gi, raw, handle, nick, posted, acct]) => ({
      site, vid, c: c / 100, g: g / 100, o, i, k, pid: pids[pi], nPid, group: groups[gi], raw, status: deliveryLabel(raw), handle, nick, posted, acct,
    })),
    min: r.min,
    synced: r.synced,
  };
}

export const roiOf = (x: { c: number; g: number }) => (x.c > 0 ? x.g / x.c : null);

// ── 分组与门槛 ──
export type MatKind = "all" | "auth" | "heat" | "low";
export type GroupKind = "all" | "glow" | "split";
export type Kind = Exclude<MatKind | GroupKind, "all">;
/** 每个门槛：默认值、显示名、比较方向、单位 */
export type Field = { k: string; label: string; op: "≥" | "≤"; unit?: "$" | "%"; def: number };
export const RULES: Record<Kind, { label: string; fields: Field[]; help: string[] }> = {
  auth: {
    label: "需要授权",
    fields: [{ k: "o", label: "订单", op: "≥", def: 2 }, { k: "c", label: "花费", op: "≥", unit: "$", def: 0 }],
    help: ["状态 = 需要授权 / 不可用 / 已拒绝", "每天 08:13（新加坡）按默认门槛 · 近 7 天写入飞书「素材重新授权」，与这里改的门槛无关"],
  },
  heat: {
    label: "待加热",
    fields: [{ k: "o", label: "订单", op: "≥", def: 5 }, { k: "c", label: "花费", op: "≥", unit: "$", def: 5 }, { k: "r", label: "ROI", op: "≥", def: 3 }],
    help: ["状态 = 未投放 / 不活跃 / 学习中 / 排队中", "GMV、订单含自然流量（GMV Max 报表口径）"],
  },
  low: {
    label: "ROI 过低",
    fields: [{ k: "c", label: "花费", op: "≥", unit: "$", def: 10 }, { k: "r", label: "ROI", op: "≤", def: 1.5 }],
    help: ["状态 = 投放中 / 学习中 / 排队中"],
  },
  glow: {
    label: "ROI 过低",
    fields: [{ k: "c", label: "花费", op: "≥", unit: "$", def: 30 }, { k: "r", label: "ROI", op: "≤", def: 2 }],
    help: ["只看启用的组"],
  },
  split: {
    label: "建议拆分",
    fields: [
      { k: "c", label: "花费", op: "≥", unit: "$", def: 50 },
      { k: "p5", label: "5 品以上占比", op: "≥", unit: "%", def: 40 },
      { k: "p2", label: "2–4 品占比", op: "≥", unit: "%", def: 80 },
    ],
    help: ["只看启用的组", "占比 = 组内最大单品：单品花费 ÷ 组花费，或单品 GMV ÷ 组 GMV，任一达到即列出", "品数 = 所选日期有数据的商品数"],
  },
};
export const KINDS = Object.keys(RULES) as Kind[];
export type Limits = Record<Kind, Record<string, number>>;
export const DEFAULT_LIMITS = Object.fromEntries(KINDS.map((k) => [k, Object.fromEntries(RULES[k].fields.map((f) => [f.k, f.def]))])) as Limits;

/** 账号存的设置 → 完整门槛：缺的、不是数字的、负数一律用默认值；没登记的键丢掉 */
export function cleanLimits(x: unknown): Limits {
  const src = (x && typeof x === "object" ? x : {}) as Record<string, Record<string, unknown> | undefined>;
  return Object.fromEntries(KINDS.map((k) => [k, Object.fromEntries(RULES[k].fields.map((f) => {
    const v = src[k]?.[f.k];
    return [f.k, typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1e7 ? v : f.def];
  }))])) as Limits;
}

const AUTH = new Set(["需要授权", "不可用", "已拒绝"]);
const HEAT = new Set(["未投放", "不活跃", "学习中", "排队中"]);
const LIVE = new Set(["投放中", "学习中", "排队中"]);

export function matchMat(k: MatKind, m: Pick<Mat, "status" | "c" | "g" | "o">, L: Limits): boolean {
  if (k === "all") return true;
  const t = L[k];
  const r = roiOf(m);
  if (k === "auth") return AUTH.has(m.status) && m.o >= t.o && m.c >= t.c;
  if (k === "heat") return HEAT.has(m.status) && m.o >= t.o && m.c >= t.c && r != null && r >= t.r;
  return LIVE.has(m.status) && m.c > 0 && m.c >= t.c && r != null && r <= t.r;
}

/** 组内单品最大占比（花费、GMV 取高的） */
export function topShare(g: Group): { p: GroupPid; share: number } | null {
  let best: { p: GroupPid; share: number } | null = null;
  for (const p of g.pids) {
    const share = Math.max(g.c > 0 ? p.c / g.c : 0, g.g > 0 ? p.g / g.g : 0);
    if (!best || share > best.share) best = { p, share };
  }
  return best;
}
export function matchGroup(k: GroupKind, g: Group, L: Limits): boolean {
  if (k === "all") return true;
  if (!g.on) return false;
  const t = L[k];
  if (k === "glow") { const r = roiOf(g); return g.c > 0 && g.c >= t.c && r != null && r <= t.r; }
  const n = g.pids.length;
  if (n < 2 || g.c < t.c) return false;
  return (topShare(g)?.share ?? 0) * 100 >= (n >= 5 ? t.p5 : t.p2);
}
