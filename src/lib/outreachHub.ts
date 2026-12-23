import { invokeFn } from "@/lib/api";

/** 达人建联第 3–5 步（1223.743）：页面 ↔ Edge Function outreach-hub。全部只读 TikTok */
export type Kind = "TC" | "OPEN" | "TAP" | "OTHER";
export const KIND: Record<Kind, string> = { TC: "定向计划", OPEN: "公开计划", TAP: "TAP", OTHER: "其他" };
export type Combo = [shop: string, kind: Kind, plan: string, pid: string, handle: string, owner: string, n: number, ok: number, qty: number, gmv: number, base: number, nat: number, ads: number, both: number];
export type Plan = {
  tc_id: string; shop_id: string; name: string; start_at: string | null; end_at: string | null; live: boolean;
  invited: number | null; showcase: number | null; content: number | null; products: number | null;
  creator_bd: string; creator_src: "name" | "alias" | "site" | "manual" | "none"; detail_at: string | null;
};
export type PlansRes = {
  rows: Combo[]; total: { n: number; ok: number; gmv: number; no_rate: number } | null;
  samples: [shop: string, pid: string, handle: string, n: number][];
  days: [shop: string, day: string, api: number | null, stored: number | null][];
  plans: Plan[]; sites: Record<string, string>; sku: Record<string, string>; expire_days: number; own_only: boolean;
};
export type VidRow = { content_id: string; content_type: string | null; n: number; ok: number; gmv: number; comm: number; bd: string };
export type CommShop = {
  shop_id: string; n: number; nat: number; nat_ok: number; nat_ratio: number | null; ads: number; ads_ok: number; ads_ratio: number | null;
  both_n: number; none_n: number; plan_n: number; plan_ok: number;
};
export type CommLine = {
  shop_id: string; order_id: string; sku_id: string; order_date: string; product_id: string; handle: string; kind: Kind; plan: string | null; currency: string;
  est_base: number | null; nat_rate: number; nat_est: number; calc_nat?: number | null; ads_rate: number | null; est_ads: number | null; calc_ads?: number | null;
  rate?: number | null; plan_rate?: number | null;
};
/** 佣金默认范围，单位 %；空 = 不检查 */
export type CommRange = { nat_lo: number | null; nat_hi: number | null; ads_lo: number | null; ads_hi: number | null };
export type CommRule = { all: CommRange; sites: Record<string, CommRange> };
export type CommPlanRow = {
  tc_id: string; shop_id: string; site: string; name: string; bd: string; end_at: string | null; pid: string; title: string | null;
  rate: number | null; ads_rate: number | null; out_nat: boolean; out_ads: boolean; range: CommRange;
};
export type CommPlans = {
  rows: CommPlanRow[]; rule: CommRule; total: number; plans: number; unread: number; sku: Record<string, string>;
  usual: Record<string, [rate: number, ads: number, n: number][]>; sites: string[];
};
export type CommRes = { shops: CommShop[]; both: CommLine[]; diff: CommLine[]; sites: Record<string, string> };
export type ChatStat = { g: string; bd: string; msgs: number; convs: number; replied: number; med_min: number | null; sc: number; sm: number; od: number; text: string | null };
export type ChatMsg = {
  id: string; shop_id: string; at: string; who: "creator" | "shop" | "system"; type: string; ref: string | null;
  bd: string | null; src: "plugin" | "card" | "none" | null; content: string | null;
};
export type ChatRes = { handle: string; rows: ChatMsg[]; sites: Record<string, string>; owners: Record<string, string>; hidden: number };
export type KeyRow = {
  shop_id: string; h: string; owner_bd: string; samples: number; sample_at: string | null; orders: number; order_at: string | null; gmv: number; comm: number;
  plans: number; plan_end: string | null; in_at: string | null; out_at: string | null; in_text: string | null; reminded: string | null;
};
export type KeySet = { days: number; min_samples: number; min_orders: number; min_gmv: number; mode: "and" | "or"; remind: boolean; remind_days: number; quiet_days: number };
export type TcSet = { expire_days: number; aliases: Record<string, string> };
export type SyncRow = { shop_id: string; site: string; day: string | null; done: Record<string, boolean>; errors: Record<string, string>; ok_at: Record<string, string>; last_step_at: string | null };

export async function hub<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  try {
    return await invokeFn<T>("outreach-hub", { action, ...body }, { timeout: 150_000 });
  } catch (e) {
    const m = (e as Error).message;
    throw new Error(/NOT_FOUND|HTTP 404/.test(m) ? "后台函数 outreach-hub 尚未部署（待 Lovable 部署）" : m);
  }
}

export const siteList = (sites: Record<string, string>, ids: Iterable<string>) => [...new Set([...ids].map((x) => sites[x] ?? x))].sort();
export const sgTime = (iso: string | null | undefined) => (iso ? new Date(Date.parse(iso) + 8 * 3600e3).toISOString().slice(5, 16).replace("T", " ") : "");
export const sgDay = (iso: string | null | undefined) => (iso ? new Date(Date.parse(iso) + 8 * 3600e3).toISOString().slice(0, 10) : "");
export const daysTo = (iso: string) => Math.ceil((Date.parse(iso) - Date.now()) / 864e5);
export const daysAgo = (iso: string | null) => (iso ? Math.floor((Date.now() - Date.parse(iso)) / 864e5) : null);
export const usd = (n: number, d = 0) => `$${n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
export const pct = (a: number, b: number, d = 1) => (b > 0 ? `${((a / b) * 100).toFixed(d)}%` : "—");

/** 一组订单合计：佣金 = 自然 + 广告（同一行两种都有时只有自然）；佣金率 = 佣金 ÷ 计佣金额 */
export type Sum = { n: number; ok: number; qty: number; gmv: number; base: number; comm: number };
export const zero = (): Sum => ({ n: 0, ok: 0, qty: 0, gmv: 0, base: 0, comm: 0 });
export function add(s: Sum, r: Combo): Sum {
  s.n += r[6]; s.ok += r[7]; s.qty += r[8]; s.gmv += r[9]; s.base += r[10]; s.comm += r[11] + r[12];
  return s;
}

/** 归属列：定向计划且建立人 ≠ 归属人才写两个名字（最终计划第 10 条） */
export function whoText(r: Combo, planBd: Map<string, string>): string {
  const p = r[1] === "TC" ? planBd.get(r[2]) ?? "" : "";
  const o = r[5] || "未归属";
  return p && p !== r[5] ? `计划 ${p} · 归属 ${o}` : o;
}

export type GroupBy = "pid" | "handle" | "plan";
export type Group = { key: string; shop: string; id: string; sum: Sum; plans: Set<string>; others: Set<string>; pids: Set<string>; owners: Set<string>; samples: number; rows: Combo[] };
/** pid：商品 → 计划 × 达人；handle：达人 → 计划 × 商品；plan：计划 → 商品 × 达人（others = 达人，寄样不分计划 → 不给数）。几种切法用同一批组合，合计必然相等 */
export function groupBy(rows: Combo[], samples: PlansRes["samples"], by: GroupBy): Group[] {
  const m = new Map<string, Group>();
  for (const r of rows) {
    const [id, other] = by === "pid" ? [r[3], r[4]] : by === "plan" ? [r[2], r[4]] : [r[4], r[3]];
    const key = `${r[0]}|${id}`;
    const g: Group = m.get(key) ?? { key, shop: r[0], id, sum: zero(), plans: new Set(), others: new Set(), pids: new Set(), owners: new Set(), samples: 0, rows: [] };
    m.set(key, g);
    add(g.sum, r);
    g.rows.push(r);
    if (r[1] === "TC") g.plans.add(r[2]);
    if (other) g.others.add(other);
    if (r[3]) g.pids.add(r[3]);
    if (r[5]) g.owners.add(r[5]);
  }
  if (by !== "plan") for (const s of samples) {
    const g = m.get(`${s[0]}|${by === "pid" ? s[1] : s[2]}`);
    if (g) g.samples += s[3];
  }
  return [...m.values()];
}
