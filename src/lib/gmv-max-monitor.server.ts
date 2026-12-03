// GMV MAX监控规则（docs/GMV_MAX_MONITOR_PLAN.md）服务端逻辑。
// - runStep：定时（每 30 分钟一轮，分步 ≤25 秒）：广告户时区 → 广告组列表/商品 → 当天累计快照（素材×商品×组）→ 商品详情（listing 名、第一个 SKU）。
// - compute：页面打开时按当前设置算 7 条规则（不存结果）。
// 只读：TikTok Business 只调 GET（ttGet 限速 + 退避），TikTok Shop 只调商品详情 GET。
import type { SupabaseClient } from "@supabase/supabase-js";
import { ttGet } from "../../supabase/functions/_shared/tiktok.ts";
import { fetchCampaigns, fetchReport } from "../../supabase/functions/_shared/gmv-max-report.ts";
import {
  baseSku,
  shopsByCountry,
  splitting,
  syncAll,
  tokensFor,
  ttsGet,
} from "./creator-orders.server";

export const GMM_TAB = "gmv-max-monitor";

// ───────────────────────── 参数（默认值，可在页面「设置」改） ─────────────────────────
export const DEFAULT_PARAMS = {
  // ① 低 ROI 高消耗（组）：window 0 = 今天截至此刻，N = 近 N 个完整日
  r1_window: 0,
  r1_mode: "target" as "target" | "fixed", // target：ROI < 组目标 ROI × r1_pct%；fixed：ROI < r1_roi
  r1_pct: 80,
  r1_roi: 2,
  r1_cost: 30,
  // ② 建议拆分（组 × PID）：组内 ≥ r2_big_n 个品时 花费占比 或 GMV 占比 ≥ r2_share%；不足 r2_big_n 个品时门槛 r2_share_small%
  r2_days: 7,
  r2_share: 40,
  r2_big_n: 5,
  r2_share_small: 80,
  r2_min_cost: 50,
  // ③ 建议合并（PID）：连续 r3_days 个完整日每天花费 < r3_cost
  r3_days: 7,
  r3_cost: 1,
  // ④ 重分组（户）：商品数 ≥ r4_min_group 的组参与；每组 r4_size_min–r4_size_max 个
  r4_days: 14,
  r4_min_group: 6,
  r4_size_min: 20,
  r4_size_max: 30,
  r4_low_cost: 5, // 区间合计花费 < 此值的 PID 进「低消耗池」
  r4_tiers: 3,
  // ⑤ 素材爆款：今天截至此刻 vs 昨天同时段，任一 ≥ 昨天 × (1 + r5_pct%)
  r5_pct: 100,
  r5_min_orders: 5,
  r5_min_cost: 10,
  // ⑥ 素材衰退：订单或 GMV ≤ 昨天同时段 × (1 − r6_pct%)
  r6_pct: 50,
  r6_min_base_orders: 3,
  // ⑦ 建议加热：近 r7_days 个完整日 ROI ≥ r7_roi，花费在 [r7_cost_min, r7_cost_max]
  r7_days: 3,
  r7_roi: 3,
  r7_cost_min: 5,
  r7_cost_max: 30,
  r7_min_orders: 2,
};
export type Params = typeof DEFAULT_PARAMS;

export function cleanParams(p: unknown): Params {
  const src = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_PARAMS } as Record<string, unknown>;
  for (const [k, v] of Object.entries(DEFAULT_PARAMS)) {
    if (!(k in src)) continue;
    if (typeof v === "number") {
      const n = Number(src[k]);
      if (Number.isFinite(n) && n >= 0) out[k] = n;
    } else if (k === "r1_mode") out[k] = src[k] === "fixed" ? "fixed" : "target";
  }
  return out as Params;
}

// ───────────────────────── 工具 ─────────────────────────
const chunk = <T>(a: T[], n: number) =>
  Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const cents = (v: unknown) => Math.round(num(v) * 100);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 某时区的当地日期 YYYY-MM-DD 与时刻 HH:MM */
export function localParts(tz: string, t = Date.now()): { day: string; time: string } {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz || "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const addDays = (d: string, n: number) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** 本轮时刻：最近一个 :17 或 :47（UTC 分钟，新加坡与 UTC 差整小时，分钟相同） */
/** 快照时刻：每小时 :47 一份（1203.479 负责人定：改为每小时，数据取自达人出单该小时的同步，:47 时一般已同步完） */
export function currentSlot(t = Date.now()): string {
  const d = new Date(t);
  let s = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours()) + 47 * 60_000;
  if (s > t) s -= 3600_000;
  return new Date(s).toISOString();
}

type Adv = { advertiser_id: string; country: string; shop_id: string; advertiser_name: string | null };

export async function loadSettings(db: SupabaseClient) {
  const { data, error } = await db
    .from("gmm_settings")
    .select("countries,params,run_slot,run_cursor,run_tries,updated_at")
    .eq("id", 1)
    .maybeSingle();
  if (error) throw new Error(`读取设置：${error.message}（是否已执行 migration 20261130130000？）`);
  return {
    countries: ((data?.countries as string[] | null) ?? ["MX-AR"]).filter(Boolean),
    params: cleanParams(data?.params),
    run_slot: (data?.run_slot as string | null) ?? null,
    run_cursor: (data?.run_cursor as number | null) ?? null,
    run_tries: (data?.run_tries as number | null) ?? 0,
  };
}

async function monitoredAdvs(db: SupabaseClient, countries: string[]): Promise<Adv[]> {
  const { data, error } = await db
    .from("advertiser_countries")
    .select("advertiser_id,country,shop_id,advertiser_name,active")
    .in("country", countries.length ? countries : ["-"]);
  if (error) throw new Error(error.message);
  return ((data ?? []) as (Adv & { active: boolean | null })[])
    .filter((a) => a.active && a.shop_id)
    .sort((a, b) => a.advertiser_id.localeCompare(b.advertiser_id));
}

async function tokenWorking(db: SupabaseClient, advId: string): Promise<string> {
  const tokens = await tokensFor(db, advId);
  if (!tokens.length) throw new Error("没有授权连接包含此广告户");
  let last = "";
  for (const t of tokens) {
    try {
      // filtering 必填（1201.445：漏了它首轮报「parameter "filtering" is required」）
      await ttGet(t, "/gmv_max/campaign/get/", {
        advertiser_id: advId,
        filtering: JSON.stringify({ gmv_max_promotion_types: ["PRODUCT_GMV_MAX"] }),
        page: "1",
        page_size: "1",
      });
      return t;
    } catch (e) {
      last = (e as Error).message;
      if (!/40001|permission/i.test(last)) break;
    }
  }
  throw new Error(last || "全部授权连接均无权限");
}

// ───────────────────────── 定时步骤 ─────────────────────────
type StepKind = "tz" | "campaigns" | "intraday" | "products" | "cleanup";
type Step = { kind: StepKind; adv?: Adv; country?: string };

async function stepTz(db: SupabaseClient, adv: Adv, token: string) {
  const { data: have } = await db
    .from("gmm_adv")
    .select("timezone,checked_at")
    .eq("advertiser_id", adv.advertiser_id)
    .maybeSingle();
  if (have?.timezone && have.checked_at && Date.now() - Date.parse(have.checked_at) < 86400_000)
    return have.timezone as string;
  const data = await ttGet(token, "/advertiser/info/", {
    advertiser_ids: JSON.stringify([adv.advertiser_id]),
    fields: JSON.stringify(["advertiser_id", "timezone", "display_timezone"]),
  });
  const it = ((data.list ?? []) as Record<string, unknown>[])[0] ?? {};
  const tz = String(it.display_timezone || it.timezone || "");
  if (!tz) throw new Error("advertiser/info 未返回时区");
  // 时区名需能被 Intl 识别（如 America/Mexico_City）；不能识别时 localParts 会报错，这里先试一次
  localParts(tz);
  await db.from("gmm_adv").upsert({
    advertiser_id: adv.advertiser_id,
    country: adv.country,
    timezone: tz,
    checked_at: new Date().toISOString(),
  });
  return tz;
}

async function stepCampaigns(db: SupabaseClient, adv: Adv, token: string, deadline: number) {
  const list = await fetchCampaigns(token, adv.advertiser_id, ttGet);
  const now = new Date().toISOString();
  if (list.length)
    await db.from("gmm_campaign").upsert(
      list.map((c) => ({
        advertiser_id: adv.advertiser_id,
        campaign_id: c.id,
        country: adv.country,
        name: c.name,
        status: c.operation_status,
        seen_at: now,
      })),
      { onConflict: "advertiser_id,campaign_id" },
    );
  // 启用组的商品列表：info 超过 6 小时才重取
  const { data: rows } = await db
    .from("gmm_campaign")
    .select("campaign_id::text,status,info_at")
    .eq("advertiser_id", adv.advertiser_id)
    .eq("status", "ENABLE");
  const stale = ((rows ?? []) as { campaign_id: string; info_at: string | null }[]).filter(
    (r) => !r.info_at || Date.now() - Date.parse(r.info_at) > 6 * 3600_000,
  );
  let done = 0;
  for (const r of stale) {
    if (Date.now() > deadline) break;
    try {
      const info = await ttGet(token, "/campaign/gmv_max/info/", {
        advertiser_id: adv.advertiser_id,
        campaign_id: r.campaign_id,
      });
      const ids = (Array.isArray(info.item_group_ids) ? info.item_group_ids : []).map(String);
      await db
        .from("gmm_campaign")
        .update({
          specific_type: String(info.product_specific_type ?? "") || null,
          roas_bid: info.roas_bid == null ? null : num(info.roas_bid),
          spus: ids.filter((x) => /^\d+$/.test(x)),
          info_at: new Date().toISOString(),
          info_error: null,
        })
        .eq("advertiser_id", adv.advertiser_id)
        .eq("campaign_id", r.campaign_id);
      done++;
    } catch (e) {
      await db
        .from("gmm_campaign")
        .update({ info_error: (e as Error).message.slice(0, 300) })
        .eq("advertiser_id", adv.advertiser_id)
        .eq("campaign_id", r.campaign_id);
    }
  }
  return { campaigns: list.length, info: done, info_pending: stale.length - done };
}

/** 当天（广告户时区）截至此刻的 组 × 商品 × 素材 累计。
 *  1203.479（负责人定）：优先直接读达人出单每小时同步的 co_daily（同一份 BC 报表，带组 id），不再自己调报表；
 *  co_daily 里还没有该户当天带组 id 的数据（列未建 / 本小时还没同步到）时，才退回自己调报表（原写法）。 */
async function stepIntraday(db: SupabaseClient, adv: Adv, token: string, slot: string, tz: string) {
  const { day, time } = localParts(tz, Date.parse(slot));
  {
    const fromCo: { cid: string; spu: string; vid: string; cost: number; gmv: number; orders: number }[] = [];
    let ok = true;
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db
        .from("co_daily")
        .select("campaign_id::text,spu::text,vid::text,cost_c,gmv_c,orders")
        .eq("advertiser_id", adv.advertiser_id)
        .eq("stat_date", day)
        .not("campaign_id", "is", null)
        .order("vid")
        .order("spu")
        .range(from, from + 999);
      if (error) { ok = false; break; }
      for (const r of (data ?? []) as { campaign_id: string; spu: string; vid: string; cost_c: number; gmv_c: number; orders: number }[])
        fromCo.push({ cid: r.campaign_id, spu: r.spu, vid: r.vid, cost: r.cost_c, gmv: r.gmv_c, orders: r.orders });
      if (!data || data.length < 1000) break;
    }
    if (ok && fromCo.length) {
      await db.from("gmm_intraday").delete().eq("snap_at", slot).eq("advertiser_id", adv.advertiser_id);
      for (const part of chunk(fromCo, 1000)) {
        const { error } = await db.from("gmm_intraday").insert(
          part.map((x) => ({ snap_at: slot, advertiser_id: adv.advertiser_id, local_day: day, campaign_id: x.cid, vid: x.vid, spu: x.spu, cost_c: x.cost, gmv_c: x.gmv, orders: x.orders })),
        );
        if (error) throw new Error(error.message);
      }
      await db.from("gmm_snap").upsert({ snap_at: slot, advertiser_id: adv.advertiser_id, local_day: day, local_time: time, rows: fromCo.length, error: null });
      return { local: `${day} ${time}`, rows: fromCo.length, source: "co_daily" };
    }
  }
  const { data: cs } = await db
    .from("gmm_campaign")
    .select("campaign_id::text")
    .eq("advertiser_id", adv.advertiser_id);
  const campaignIds = ((cs ?? []) as { campaign_id: string }[]).map((c) => c.campaign_id);
  const rows: { cid: string; spu: string; vid: string; cost: number; gmv: number; orders: number }[] = [];
  if (campaignIds.length) {
    const pairs: { cid: string; spu: string }[] = [];
    for (const cb of chunk(campaignIds, 50)) {
      const r = await splitting(cb, (part) =>
        fetchReport(token, adv.advertiser_id, adv.shop_id, day, day, ["campaign_id", "item_group_id"],
          { campaign_ids: part }, ["cost", "orders", "gross_revenue"], ttGet),
      );
      for (const x of r) {
        const d = (x.dimensions ?? {}) as Record<string, unknown>;
        const m = (x.metrics ?? {}) as Record<string, unknown>;
        if (num(m.cost) > 0 || num(m.orders) > 0 || num(m.gross_revenue) > 0)
          pairs.push({ cid: String(d.campaign_id), spu: String(d.item_group_id) });
      }
    }
    const bySpu = new Map<string, Set<string>>();
    for (const p of pairs) (bySpu.get(p.spu) ?? bySpu.set(p.spu, new Set()).get(p.spu)!).add(p.cid);
    const acc = new Map<string, (typeof rows)[number]>();
    for (const spus of chunk([...bySpu.keys()], 20)) {
      const r = await splitting(spus, async (part) => {
        const cids = [...new Set(part.flatMap((x) => [...bySpu.get(x)!]))];
        const out = [];
        for (const cb of chunk(cids, 100))
          out.push(...(await fetchReport(token, adv.advertiser_id, adv.shop_id, day, day,
            ["campaign_id", "item_group_id", "item_id"], { campaign_ids: cb, item_group_ids: part },
            ["cost", "orders", "gross_revenue"], ttGet)));
        return out;
      });
      for (const x of r) {
        const d = (x.dimensions ?? {}) as Record<string, unknown>;
        const m = (x.metrics ?? {}) as Record<string, unknown>;
        const cid = String(d.campaign_id ?? ""), spu = String(d.item_group_id ?? ""), vid = String(d.item_id ?? "");
        if (!cid || !spu || !vid) continue;
        const k = `${cid}|${spu}|${vid}`;
        const a = acc.get(k) ?? { cid, spu, vid, cost: 0, gmv: 0, orders: 0 };
        a.cost += cents(m.cost);
        a.gmv += cents(m.gross_revenue);
        a.orders += num(m.orders);
        acc.set(k, a);
      }
    }
    rows.push(...[...acc.values()].filter((x) => x.cost || x.gmv || x.orders));
  }
  await db.from("gmm_intraday").delete().eq("snap_at", slot).eq("advertiser_id", adv.advertiser_id);
  for (const part of chunk(rows, 1000)) {
    const { error } = await db.from("gmm_intraday").insert(
      part.map((x) => ({
        snap_at: slot,
        advertiser_id: adv.advertiser_id,
        local_day: day,
        campaign_id: x.cid,
        vid: x.vid,
        spu: x.spu,
        cost_c: x.cost,
        gmv_c: x.gmv,
        orders: x.orders,
      })),
    );
    if (error) throw new Error(error.message);
  }
  await db.from("gmm_snap").upsert({
    snap_at: slot,
    advertiser_id: adv.advertiser_id,
    local_day: day,
    local_time: time,
    rows: rows.length,
    error: null,
  });
  return { local: `${day} ${time}`, rows: rows.length };
}

/** 商品详情：listing 名称 + 第一个 SKU（接口 skus[0]）。缺的或超过 7 天的才查。 */
async function stepProducts(db: SupabaseClient, country: string, deadline: number) {
  const { data: cs } = await db
    .from("gmm_campaign")
    .select("spus")
    .eq("country", country)
    .eq("status", "ENABLE");
  const ids = new Set<string>();
  for (const c of (cs ?? []) as { spus: (string | number)[] | null }[])
    for (const s of c.spus ?? []) ids.add(String(s));
  const { data: rec } = await db
    .from("gmm_intraday")
    .select("spu::text")
    .gte("snap_at", new Date(Date.now() - 3 * 3600_000).toISOString())
    .limit(5000);
  for (const r of (rec ?? []) as { spu: string }[]) if (r.spu !== "-1") ids.add(String(r.spu));
  const have = new Map<string, string | null>();
  for (const part of chunk([...ids], 300)) {
    const { data } = await db.from("gmm_product").select("product_id::text,checked_at").in("product_id", part);
    for (const r of (data ?? []) as { product_id: string; checked_at: string | null }[])
      have.set(String(r.product_id), r.checked_at);
  }
  const need = [...ids].filter((id) => {
    const t = have.get(id);
    return !t || Date.now() - Date.parse(t) > 7 * 86400_000;
  });
  if (!need.length) return { need: 0, done: 0 };
  const shop = (await shopsByCountry(db)).get(country);
  if (!shop) return { need: need.length, done: 0, error: "无 TikTok Shop 授权" };
  let done = 0;
  for (const id of need) {
    if (Date.now() > deadline) break;
    const r = await ttsGet<{ title?: string; skus?: { seller_sku?: string }[] }>(
      shop,
      `/product/202309/products/${id}`,
      {},
    );
    await db.from("gmm_product").upsert({
      product_id: id,
      country,
      title: r.code === 0 ? (r.data?.title ?? null) : null,
      first_sku: r.code === 0 ? (r.data?.skus?.[0]?.seller_sku ?? null) : null,
      checked_at: new Date().toISOString(),
      error: r.code === 0 ? null : r.message.slice(0, 300),
    });
    done++;
    await sleep(350);
  }
  return { need: need.length, done };
}

async function stepCleanup(db: SupabaseClient) {
  const cut = new Date(Date.now() - 50 * 3600_000).toISOString();
  await db.from("gmm_intraday").delete().lt("snap_at", cut);
  await db.from("gmm_snap").delete().lt("snap_at", new Date(Date.now() - 4 * 86400_000).toISOString());
  return { cleaned_before: cut };
}

/** 执行本轮从 start 开始的步骤，到 deadline 返回 next；全部完成 next=null。 */
export async function runSteps(db: SupabaseClient, slot: string, start: number, deadline: number) {
  const st = await loadSettings(db);
  const advs = await monitoredAdvs(db, st.countries);
  const steps: Step[] = [
    ...advs.flatMap((adv) => (["tz", "campaigns", "intraday"] as const).map((kind) => ({ kind, adv }))),
    ...st.countries.map((country) => ({ kind: "products" as const, country })),
    { kind: "cleanup" },
  ];
  const report: Record<string, unknown>[] = [];
  const tokenCache = new Map<string, string>();
  for (let i = start; i < steps.length; i++) {
    if (Date.now() > deadline) return { slot, report, next: i, total: steps.length };
    const s = steps[i];
    const label = `${s.kind}${s.adv ? ` ${s.adv.advertiser_name ?? s.adv.advertiser_id}` : s.country ? ` ${s.country}` : ""}`;
    try {
      let out: unknown;
      if (s.adv) {
        let token = tokenCache.get(s.adv.advertiser_id);
        if (!token) {
          token = await tokenWorking(db, s.adv.advertiser_id);
          tokenCache.set(s.adv.advertiser_id, token);
        }
        if (s.kind === "tz") out = { tz: await stepTz(db, s.adv, token) };
        else if (s.kind === "campaigns") out = await stepCampaigns(db, s.adv, token, deadline - 8000);
        else {
          const { data: a } = await db.from("gmm_adv").select("timezone").eq("advertiser_id", s.adv.advertiser_id).maybeSingle();
          if (!a?.timezone) throw new Error("广告户时区未知（tz 步骤失败）");
          out = await stepIntraday(db, s.adv, token, slot, a.timezone as string);
        }
      } else if (s.kind === "products") out = await stepProducts(db, s.country!, deadline);
      else out = await stepCleanup(db);
      report.push({ step: label, ok: true, out });
    } catch (e) {
      const msg = (e as Error).message.slice(0, 400);
      report.push({ step: label, ok: false, error: msg });
      if (s.adv && s.kind === "intraday")
        await db.from("gmm_snap").upsert({ snap_at: slot, advertiser_id: s.adv.advertiser_id, error: msg });
    }
  }
  return { slot, report, next: null as number | null, total: steps.length };
}

/** 回补完整日（复用达人出单同步写 co_daily）：给该站点有授权的广告户把指定日期记为启用后逐户×天同步。 */
export async function backfillStep(db: SupabaseClient, country: string, days: string[], start: number, deadline: number) {
  const { data } = await db.from("advertiser_countries").select("advertiser_id").eq("country", country);
  const ids: string[] = [];
  for (const r of (data ?? []) as { advertiser_id: string }[])
    if ((await tokensFor(db, r.advertiser_id)).length) ids.push(r.advertiser_id);
  if (!ids.length) throw new Error(`${country} 没有带授权的广告户`);
  if (!start) {
    const marks = ids.flatMap((advertiser_id) => days.map((d) => ({ d, advertiser_id })));
    const { error } = await db.from("co_adv_active").upsert(marks, { onConflict: "d,advertiser_id", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  return syncAll(db, { days, deadline, only: ids, start });
}

// ───────────────────────── 规则计算 ─────────────────────────
export type Alert = {
  rule: number;
  advertiser_id: string;
  campaign_id: string;
  campaign_name: string;
  pid: string;
  pid_more: number; // 该素材 / 该组另外还有几个商品
  title: string;
  sku: string;
  sku_feishu: string;
  vid: string;
  nick: string;
  handle: string;
  // 数字：c 花费、g GMV、o 订单（金额为广告户币种）；b* = 比较基线（昨天同时段 / 组合计 / 阈值）
  c: number;
  g: number;
  o: number;
  roi: number | null;
  bc?: number;
  bg?: number;
  bo?: number;
  share_c?: number;
  share_g?: number;
  threshold?: number;
  tag?: string;
};

type Camp = {
  advertiser_id: string;
  campaign_id: string;
  name: string;
  status: string;
  specific_type: string | null;
  roas_bid: number | null;
  spus: string[];
};
type M = { c: number; g: number; o: number };
const add = (a: M, c: number, g: number, o: number) => {
  a.c += c;
  a.g += g;
  a.o += o;
};
const roiOf = (m: M) => (m.c > 0 ? m.g / m.c : null);

async function pageAll<T>(q: (from: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q(from);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

export async function compute(db: SupabaseClient, country: string, paramsOverride?: unknown) {
  const st = await loadSettings(db);
  const P = paramsOverride ? cleanParams(paramsOverride) : st.params;
  const advs = await monitoredAdvs(db, [country]);
  const advIds = advs.map((a) => a.advertiser_id);
  if (!advIds.length) return { country, error: `${country} 没有启用的广告户`, alerts: [], regroup: [], params: P, countries: st.countries };

  const { data: tzRows } = await db.from("gmm_adv").select("advertiser_id::text,timezone").in("advertiser_id", advIds);
  const tzOf = new Map(((tzRows ?? []) as { advertiser_id: string; timezone: string }[]).map((r) => [String(r.advertiser_id), r.timezone]));
  const tz = tzOf.get(advIds[0]) ?? "";

  const camps = ((await db
    .from("gmm_campaign")
    .select("advertiser_id::text,campaign_id::text,name,status,specific_type,roas_bid,spus")
    .in("advertiser_id", advIds)).data ?? []) as (Omit<Camp, "spus"> & { spus: (string | number)[] | null })[];
  const campBy = new Map<string, Camp>();
  const spuCamp = new Map<string, Camp>(); // 启用的指定商品组：PID → 组（TikTok：一个商品只能在一个启用组）
  for (const c of camps) {
    const cc: Camp = { ...c, advertiser_id: String(c.advertiser_id), campaign_id: String(c.campaign_id), roas_bid: c.roas_bid == null ? null : Number(c.roas_bid), spus: (c.spus ?? []).map(String) };
    campBy.set(cc.campaign_id, cc);
    if (cc.status === "ENABLE") for (const s of cc.spus) spuCamp.set(s, cc);
  }
  const enabled = [...campBy.values()].filter((c) => c.status === "ENABLE");
  // 全店组（每店最多一个启用）：不在任何启用指定商品组里的 PID，完整日数据归到它（info 不返回全店组的商品列表）
  const allCamp = enabled.find((c) => c.specific_type === "ALL");
  const campOfSpu = (spu: string) => spuCamp.get(spu) ?? (spu !== "-1" ? allCamp : undefined);

  // 快照：每个户最新一份成功快照 + 24 小时前（±20 分钟）那一份
  const snaps = ((await db
    .from("gmm_snap")
    .select("snap_at,advertiser_id::text,local_day,local_time,rows,error")
    .in("advertiser_id", advIds)
    .order("snap_at", { ascending: false })
    .limit(500)).data ?? []) as { snap_at: string; advertiser_id: string; local_day: string; local_time: string; rows: number; error: string | null }[];
  const nowRows: { advertiser_id: string; campaign_id: string; vid: string; spu: string; cost_c: number; gmv_c: number; orders: number }[] = [];
  const ydRows: typeof nowRows = [];
  const snapInfo: { advertiser_id: string; now?: string; yday?: string; local?: string; error?: string | null }[] = [];
  for (const a of advIds) {
    const mine = snaps.filter((s) => String(s.advertiser_id) === a);
    const cur = mine.find((s) => !s.error && s.local_day);
    const info: (typeof snapInfo)[number] = { advertiser_id: a, error: mine[0]?.error ?? null };
    if (cur) {
      const target = Date.parse(cur.snap_at) - 86400_000;
      const yd = mine
        .filter((s) => !s.error && Math.abs(Date.parse(s.snap_at) - target) <= 20 * 60_000)
        .sort((x, y) => Math.abs(Date.parse(x.snap_at) - target) - Math.abs(Date.parse(y.snap_at) - target))[0];
      info.now = cur.snap_at;
      info.local = `${cur.local_day} ${cur.local_time}`;
      const load = (s: string) => pageAll<(typeof nowRows)[number]>((from) =>
        db.from("gmm_intraday").select("advertiser_id::text,campaign_id::text,vid::text,spu::text,cost_c,gmv_c,orders").eq("snap_at", s).eq("advertiser_id", a).range(from, from + 999));
      nowRows.push(...(await load(cur.snap_at)));
      if (yd) {
        info.yday = yd.snap_at;
        ydRows.push(...(await load(yd.snap_at)));
      }
    }
    snapInfo.push(info);
  }

  // 完整日：co_daily（素材 × 商品 × 广告户时区日），本站全部广告户合计（含换户前的旧户）
  const today = tz ? localParts(tz).day : new Date().toISOString().slice(0, 10);
  const maxDays = Math.max(P.r2_days, P.r3_days, P.r4_days, P.r7_days, P.r1_window, 1);
  const from = addDays(today, -maxDays);
  const daily = await pageAll<{ stat_date: string; vid: string; spu: string; cost_c: number; gmv_c: number; orders: number }>((f) =>
    db.from("co_daily").select("stat_date,vid::text,spu::text,cost_c,gmv_c,orders").eq("country", country).gte("stat_date", from).lt("stat_date", today).range(f, f + 999));
  const dataDays = new Set(daily.map((r) => r.stat_date));
  const lastDays = (n: number) => Array.from({ length: n }, (_, i) => addDays(today, -n + i));

  // 名称 / SKU / 达人
  const vids = new Set<string>(), spus = new Set<string>();
  for (const r of [...nowRows, ...ydRows, ...daily]) {
    if (r.vid !== "-1") vids.add(r.vid);
    spus.add(r.spu);
  }
  for (const c of enabled) for (const s of c.spus) spus.add(s);
  const vidName = new Map<string, { nick: string; handle: string }>();
  for (const part of chunk([...vids], 400)) {
    const { data } = await db.from("co_vid").select("vid::text,handle,nickname").in("vid", part);
    for (const r of (data ?? []) as { vid: string; handle: string | null; nickname: string | null }[])
      vidName.set(String(r.vid), { nick: r.nickname ?? "", handle: r.handle ?? "" });
  }
  // 昵称兜底：广告户后台导出表（归因上传，按月取最新）
  const needNick = [...vids].filter((v) => !vidName.get(v)?.nick);
  for (const part of chunk(needNick, 300)) {
    const { data } = await db.from("ad_upload_agg_nz").select("vid,account_name,month").in("vid", part).neq("account_name", "").order("month", { ascending: false });
    for (const r of (data ?? []) as { vid: string; account_name: string }[]) {
      const cur = vidName.get(String(r.vid)) ?? { nick: "", handle: "" };
      if (!cur.nick && r.account_name) vidName.set(String(r.vid), { ...cur, nick: r.account_name });
    }
  }
  const prod = new Map<string, { title: string; sku: string; feishu: string }>();
  for (const part of chunk([...spus].filter((s) => s !== "-1"), 300)) {
    const [{ data: g }, { data: m }] = await Promise.all([
      db.from("gmm_product").select("product_id::text,title,first_sku").in("product_id", part),
      db.from("sku_product_map").select("product_id,product_name,merchant_sku,row_no").eq("country", country).in("product_id", part),
    ]);
    const fs = new Map<string, { name: string; sku: string; row: number }>();
    for (const r of (m ?? []) as { product_id: string; product_name: string | null; merchant_sku: string; row_no: number | null }[]) {
      const row = r.row_no ?? Number.MAX_SAFE_INTEGER;
      const cur = fs.get(r.product_id);
      if (!cur || row < cur.row) fs.set(r.product_id, { name: r.product_name ?? "", sku: r.row_no == null ? "" : baseSku(r.merchant_sku), row });
    }
    const gm = new Map(((g ?? []) as { product_id: string; title: string | null; first_sku: string | null }[]).map((r) => [String(r.product_id), r]));
    for (const id of part) {
      const a = gm.get(id), b = fs.get(id);
      prod.set(id, { title: a?.title || b?.name || "", sku: baseSku(a?.first_sku), feishu: b?.sku ?? "" });
    }
  }

  const base = (camp: Camp | undefined, pid: string, vid: string): Omit<Alert, "rule" | "c" | "g" | "o" | "roi"> => {
    const p = prod.get(pid);
    const n = vid && vid !== "-1" ? vidName.get(vid) : undefined;
    return {
      advertiser_id: camp?.advertiser_id ?? "",
      campaign_id: camp?.campaign_id ?? "",
      campaign_name: camp?.name ?? "（不在启用的指定商品组）",
      pid: pid === "-1" ? "" : pid,
      pid_more: 0,
      title: p?.title ?? "",
      sku: p?.sku ?? "",
      sku_feishu: p?.feishu ?? "",
      vid: vid === "-1" ? "商品卡" : vid,
      nick: vid === "-1" ? "" : (n?.nick ?? ""),
      handle: vid === "-1" ? "" : (n?.handle ?? ""),
    };
  };
  const alerts: Alert[] = [];

  // 组 × PID 汇总（完整日窗口，PID 归到它现在所在的启用组）
  const campPidDaily = (n: number) => {
    const days = new Set(lastDays(n));
    const m = new Map<string, Map<string, M>>();
    for (const r of daily) {
      if (!days.has(r.stat_date)) continue;
      const camp = campOfSpu(r.spu);
      if (!camp) continue;
      const pm = m.get(camp.campaign_id) ?? m.set(camp.campaign_id, new Map()).get(camp.campaign_id)!;
      const x = pm.get(r.spu) ?? pm.set(r.spu, { c: 0, g: 0, o: 0 }).get(r.spu)!;
      add(x, r.cost_c / 100, r.gmv_c / 100, r.orders);
    }
    return m;
  };
  const campPidToday = () => {
    const m = new Map<string, Map<string, M>>();
    for (const r of nowRows) {
      const pm = m.get(r.campaign_id) ?? m.set(r.campaign_id, new Map()).get(r.campaign_id)!;
      const x = pm.get(r.spu) ?? pm.set(r.spu, { c: 0, g: 0, o: 0 }).get(r.spu)!;
      add(x, r.cost_c / 100, r.gmv_c / 100, r.orders);
    }
    return m;
  };
  const sum = (pm: Map<string, M>) => {
    const t = { c: 0, g: 0, o: 0 };
    for (const x of pm.values()) add(t, x.c, x.g, x.o);
    return t;
  };
  const topPids = (pm: Map<string, M>) => [...pm.entries()].sort((a, b) => b[1].c - a[1].c);

  // ① 低 ROI 高消耗
  {
    const m = P.r1_window > 0 ? campPidDaily(P.r1_window) : campPidToday();
    for (const [cid, pm] of m) {
      const camp = campBy.get(cid);
      if (!camp || camp.status !== "ENABLE") continue;
      const t = sum(pm);
      const roi = roiOf(t);
      const thr = P.r1_mode === "target" && camp.roas_bid ? (camp.roas_bid * P.r1_pct) / 100 : P.r1_roi;
      if (t.c > P.r1_cost && (roi ?? 0) < thr) {
        const top = topPids(pm);
        alerts.push({ ...base(camp, top[0]?.[0] ?? "", ""), vid: "", rule: 1, pid_more: Math.max(0, top.length - 1), c: t.c, g: t.g, o: t.o, roi, threshold: thr, tag: P.r1_window > 0 ? `近${P.r1_window}天` : "今天截至此刻" });
      }
    }
  }
  // ② 建议拆分
  {
    for (const [cid, pm] of campPidDaily(P.r2_days)) {
      const camp = campBy.get(cid);
      const isAll = camp?.specific_type === "ALL";
      const n = camp ? (isAll ? pm.size : camp.spus.length) : 0;
      if (!camp || n < 2) continue;
      const t = sum(pm);
      if (t.c < P.r2_min_cost) continue;
      const thr = n >= P.r2_big_n ? P.r2_share : P.r2_share_small;
      for (const [pid, x] of pm) {
        const sc = t.c ? (x.c / t.c) * 100 : 0, sg = t.g ? (x.g / t.g) * 100 : 0;
        if (sc >= thr || sg >= thr)
          alerts.push({ ...base(camp, pid, ""), vid: "", rule: 2, c: x.c, g: x.g, o: x.o, roi: roiOf(x), bc: t.c, bg: t.g, share_c: sc, share_g: sg, threshold: thr, tag: `${isAll ? "全店组 · " : ""}${n} 个品`});
      }
    }
  }
  // ③ 建议合并：单品组（启用的指定商品组里只有 1 个 PID）连续 N 个完整日每天花费 < X（只在这 N 天都有同步数据时判）
  const lowPids = new Set<string>();
  {
    const days = lastDays(P.r3_days);
    if (days.every((d) => dataDays.has(d))) {
      const per = new Map<string, Map<string, number>>();
      for (const r of daily) {
        if (!days.includes(r.stat_date)) continue;
        const m = per.get(r.spu) ?? per.set(r.spu, new Map()).get(r.spu)!;
        m.set(r.stat_date, (m.get(r.stat_date) ?? 0) + r.cost_c / 100);
      }
      for (const [spu, camp] of spuCamp) {
        if (camp.spus.length !== 1) continue;
        const m = per.get(spu);
        if (days.every((d) => (m?.get(d) ?? 0) < P.r3_cost)) {
          let c = 0;
          for (const d of days) c += m?.get(d) ?? 0;
          lowPids.add(spu);
          alerts.push({ ...base(camp, spu, ""), vid: "", rule: 3, pid_more: 0, c, g: 0, o: 0, roi: null, threshold: P.r3_cost, tag: "单品组" });
        }
      }
    }
  }
  // ④ 重分组
  const regroup: {
    advertiser_id: string;
    groups: { name: string; tier: string; pids: { pid: string; title: string; sku: string; from: string; c: number; roi: number | null }[]; c: number; roi_min: number | null; roi_max: number | null; moved: number }[];
    source_groups: { campaign_id: string; name: string; n: number }[];
    days: number;
  }[] = [];
  {
    const days = lastDays(P.r4_days).filter((d) => dataDays.has(d));
    const agg = new Map<string, M>();
    for (const r of daily) {
      if (!days.includes(r.stat_date)) continue;
      add(agg.get(r.spu) ?? agg.set(r.spu, { c: 0, g: 0, o: 0 }).get(r.spu)!, r.cost_c / 100, r.gmv_c / 100, r.orders);
    }
    for (const adv of advIds) {
      const src = enabled.filter((c) => c.advertiser_id === adv && c.specific_type !== "ALL" && c.spus.length >= P.r4_min_group);
      if (!src.length) continue;
      const items = src.flatMap((c) => c.spus.map((pid) => {
        const m = agg.get(pid) ?? { c: 0, g: 0, o: 0 };
        return { pid, from: c.name, c: m.c, roi: roiOf(m) };
      }));
      const sizes = src.map((c) => c.spus.length).sort((a, b) => a - b);
      const med = sizes[Math.floor((sizes.length - 1) / 2)];
      const k = Math.min(P.r4_size_max, Math.max(P.r4_size_min, med));
      const low = items.filter((x) => x.c < P.r4_low_cost);
      const act = items.filter((x) => x.c >= P.r4_low_cost);
      // 按花费（对数）等宽分档，档内按 ROI 排序后切块
      const tiers: { label: string; list: typeof items }[] = [];
      if (act.length) {
        const logs = act.map((x) => Math.log10(x.c));
        const lo = Math.min(...logs), hi = Math.max(...logs);
        const T = Math.max(1, Math.min(P.r4_tiers, Math.ceil(act.length / k)));
        const names = T === 1 ? ["消耗"] : T === 2 ? ["高消耗", "中消耗"] : ["高消耗", "中消耗", "较低消耗", "低消耗", "很低消耗"];
        for (let t = 0; t < T; t++) tiers.push({ label: names[t] ?? `档${t + 1}`, list: [] });
        for (const x of act) {
          const pos = hi > lo ? (hi - Math.log10(x.c)) / (hi - lo) : 0;
          tiers[Math.min(T - 1, Math.floor(pos * T))].list.push(x);
        }
      }
      if (low.length) tiers.push({ label: "低消耗池", list: low });
      const groups: (typeof regroup)[number]["groups"] = [];
      for (const t of tiers) {
        if (!t.list.length) continue;
        // 低消耗池 ROI 不可信（花费极小时 ROI 可到几百），按花费排
        const isLow = t.label === "低消耗池";
        const sorted = [...t.list].sort((a, b) => (isLow ? b.c - a.c : (b.roi ?? -1) - (a.roi ?? -1) || b.c - a.c));
        let n = Math.max(1, Math.round(sorted.length / k));
        const size = Math.ceil(sorted.length / n);
        n = Math.ceil(sorted.length / size);
        for (let i = 0; i < n; i++) {
          const part = sorted.slice(i * size, i * size + size);
          const rois = part.map((x) => x.roi).filter((x): x is number => x != null);
          const rmin = rois.length ? Math.min(...rois) : null, rmax = rois.length ? Math.max(...rois) : null;
          const fromCount = new Map<string, number>();
          for (const x of part) fromCount.set(x.from, (fromCount.get(x.from) ?? 0) + 1);
          const main = [...fromCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
          groups.push({
            name: isLow ? `${t.label}${n > 1 ? i + 1 : ""}` : `${t.label}${rmin != null ? `-R${rmin.toFixed(1)}~${(rmax ?? rmin).toFixed(1)}` : ""}`,
            tier: t.label,
            pids: part.map((x) => ({ pid: x.pid, title: prod.get(x.pid)?.title ?? "", sku: prod.get(x.pid)?.sku ?? "", from: x.from, c: x.c, roi: x.roi })),
            c: part.reduce((s, x) => s + x.c, 0),
            roi_min: rmin,
            roi_max: rmax,
            moved: part.filter((x) => x.from !== main).length,
          });
        }
      }
      regroup.push({ advertiser_id: adv, groups, source_groups: src.map((c) => ({ campaign_id: c.campaign_id, name: c.name, n: c.spus.length })), days: days.length });
    }
  }
  // ⑤⑥ 素材：今天截至此刻 vs 昨天同时段（组 × 素材）
  const vidAgg = (rows: typeof nowRows) => {
    const m = new Map<string, { camp: string; vid: string; t: M; bySpu: Map<string, number> }>();
    for (const r of rows) {
      const k = `${r.campaign_id}|${r.vid}`;
      const x = m.get(k) ?? m.set(k, { camp: r.campaign_id, vid: r.vid, t: { c: 0, g: 0, o: 0 }, bySpu: new Map() }).get(k)!;
      add(x.t, r.cost_c / 100, r.gmv_c / 100, r.orders);
      x.bySpu.set(r.spu, (x.bySpu.get(r.spu) ?? 0) + r.cost_c + r.gmv_c);
    }
    return m;
  };
  const vNow = vidAgg(nowRows), vYd = vidAgg(ydRows);
  const hasYd = snapInfo.some((s) => s.yday);
  const mainSpu = (bySpu: Map<string, number>) => [...bySpu.entries()].sort((a, b) => b[1] - a[1]);
  const hot = new Set<string>();
  if (hasYd) {
    for (const [k, x] of vNow) {
      const y = vYd.get(k)?.t ?? { c: 0, g: 0, o: 0 };
      const camp = campBy.get(x.camp);
      const ms = mainSpu(x.bySpu);
      const row = () => ({ ...base(camp, ms[0]?.[0] ?? "", x.vid), pid_more: Math.max(0, ms.length - 1), c: x.t.c, g: x.t.g, o: x.t.o, roi: roiOf(x.t), bc: y.c, bg: y.g, bo: y.o });
      const f = 1 + P.r5_pct / 100;
      if (x.t.o >= P.r5_min_orders || x.t.c >= P.r5_min_cost) {
        const isNew = y.c === 0 && y.g === 0 && y.o === 0;
        if (isNew || (y.c > 0 && x.t.c >= y.c * f) || (y.g > 0 && x.t.g >= y.g * f) || (y.o > 0 && x.t.o >= y.o * f)) {
          hot.add(k);
          alerts.push({ ...row(), rule: 5, tag: isNew ? "昨天同时段为 0" : undefined });
        }
      }
    }
    const f6 = 1 - P.r6_pct / 100;
    for (const [k, y] of vYd) {
      if (y.t.o < P.r6_min_base_orders) continue;
      const x = vNow.get(k);
      const t = x?.t ?? { c: 0, g: 0, o: 0 };
      if (t.o <= y.t.o * f6 || t.g <= y.t.g * f6) {
        const camp = campBy.get(y.camp);
        const ms = mainSpu((x ?? y).bySpu);
        alerts.push({ ...base(camp, ms[0]?.[0] ?? "", y.vid), pid_more: Math.max(0, ms.length - 1), rule: 6, c: t.c, g: t.g, o: t.o, roi: roiOf(t), bc: y.t.c, bg: y.t.g, bo: y.t.o });
      }
    }
  }
  // ⑦ 建议加热（完整日窗口；素材归到 PID 现在所在的启用组）
  {
    const days = new Set(lastDays(P.r7_days));
    const m = new Map<string, { camp: Camp; vid: string; t: M; bySpu: Map<string, number> }>();
    for (const r of daily) {
      if (!days.has(r.stat_date) || r.vid === "-1") continue;
      const camp = campOfSpu(r.spu);
      if (!camp) continue;
      const k = `${camp.campaign_id}|${r.vid}`;
      const x = m.get(k) ?? m.set(k, { camp, vid: r.vid, t: { c: 0, g: 0, o: 0 }, bySpu: new Map() }).get(k)!;
      add(x.t, r.cost_c / 100, r.gmv_c / 100, r.orders);
      x.bySpu.set(r.spu, (x.bySpu.get(r.spu) ?? 0) + r.cost_c + r.gmv_c);
    }
    for (const [k, x] of m) {
      if (hot.has(k)) continue;
      const roi = roiOf(x.t);
      if (roi != null && roi >= P.r7_roi && x.t.c >= P.r7_cost_min && x.t.c <= P.r7_cost_max && x.t.o >= P.r7_min_orders) {
        const ms = mainSpu(x.bySpu);
        alerts.push({ ...base(x.camp, ms[0]?.[0] ?? "", x.vid), pid_more: Math.max(0, ms.length - 1), rule: 7, c: x.t.c, g: x.t.g, o: x.t.o, roi, tag: `近${P.r7_days}天` });
      }
    }
  }

  // 输出字段覆盖率（核对用）
  const vidAlerts = alerts.filter((a) => a.vid && a.vid !== "商品卡");
  const coverage = {
    vid_rows: vidAlerts.length,
    nick: vidAlerts.filter((a) => a.nick).length,
    handle: vidAlerts.filter((a) => a.handle).length,
    pid_rows: alerts.filter((a) => a.pid).length,
    title: alerts.filter((a) => a.pid && a.title).length,
    sku: alerts.filter((a) => a.pid && a.sku).length,
    sku_mismatch: alerts.filter((a) => a.sku && a.sku_feishu && a.sku !== a.sku_feishu).length,
  };
  return {
    country,
    timezone: tz,
    today,
    data_days: [...dataDays].sort(),
    snaps: snapInfo,
    campaigns: { total: campBy.size, enabled: enabled.length, info_missing: enabled.filter((c) => !c.specific_type).length },
    params: P,
    countries: st.countries,
    alerts,
    regroup,
    coverage,
  };
}
