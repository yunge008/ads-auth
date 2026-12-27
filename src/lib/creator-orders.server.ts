// 达人出单日报（docs/CREATOR_ORDERS_PLAN.md）服务端逻辑。
// - sync：GMV Max 报表 素材 × 商品，按天（广告户时区）拉今天及前两天，覆盖写 co_daily（只存非 0 行）。
// - enrichNames：新出现的 VID 查 TikTok Shop 视频接口补用户名 / 昵称 / 账号类型 → co_vid。
// - query：页面查询（区间聚合 + 达人名 + 主 SKU + 归属同事）。
// TikTok Business 调用复用 _shared 的 ttGet / fetchReport / fetchCampaigns（限速 + 退避 + 无效 metric 剔除）。
// TikTok Shop 调用只用 GET（只读），签名算法与 supabase/functions/_shared/tts.ts 的 ttsSign 相同（那边依赖 Deno，不能在这里 import）。
import { loadStaffStatus } from "../../supabase/functions/_shared/onStaff.ts";
import { attributeOwners } from "./attribution-owner.server";
import { createHash, createHmac } from "node:crypto";
import process from "node:process";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { ttGet } from "../../supabase/functions/_shared/tiktok.ts";
import { fetchCampaigns, fetchReport } from "../../supabase/functions/_shared/gmv-max-report.ts";

export const CO_TAB = "creator-orders";

export function adminDb(): SupabaseClient {
  return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/** 口令校验（与 _shared/auth.ts verifyPasscode 的数据库路径一致：先明文、再 sha256；需启用且有本页权限或管理员）。tab 传 "" = 仅管理员。 */
export async function checkCoPasscode(
  db: SupabaseClient,
  request: Request,
  tab: string = CO_TAB,
  tabLabel = "达人出单",
): Promise<string | null> {
  const got = (request.headers.get("x-admin-passcode") ?? "").trim();
  if (!got) return "未登录";
  let name = (request.headers.get("x-admin-name") ?? "").trim();
  try {
    name = decodeURIComponent(name);
  } catch {
    /* keep raw */
  }
  // Root 救援口令（与 _shared/auth.ts 一致：env ADMIN_PASSCODE 始终是管理员；1201.419 补，原只认库内账号致 Root 登录报「请输入用户名」）
  const envCode = process.env.ADMIN_PASSCODE;
  const isRoot = !!envCode && got === envCode;
  // 用户名 + 密码一起校验（负责人 2026-11-30）：用户名唯一、密码可重复
  if (!name) return isRoot ? null : "请输入用户名";
  const { data, error } = await db
    .from("app_accounts")
    .select("is_admin,tab_permissions,active,passcode,passcode_hash")
    .eq("name", name)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const hash = createHash("sha256").update(got).digest("hex");
  if (!data || !(data.passcode === got || data.passcode_hash === hash))
    return isRoot ? null : "用户名或密码错误";
  const a = data as { is_admin: boolean; tab_permissions: unknown; active: boolean };
  if (!a.active) return "账号已停用";
  const tabs = Array.isArray(a.tab_permissions) ? (a.tab_permissions as string[]) : [];
  if (!a.is_admin && !tab) return "仅管理员可执行该操作";
  if (!a.is_admin && !tabs.includes(tab)) return `没有「${tabLabel}」页面权限`;
  return null;
}

// ───────────────────────── 日期 ─────────────────────────
/** 新加坡（UTC+8）日期，offset 天 */
export function sgDate(offset = 0, base = Date.now()): string {
  return new Date(base + 8 * 3600_000 + offset * 86400_000).toISOString().slice(0, 10);
}

/** 回补日期：bf_to 往前到 bf_from（新→旧） */
export function backfillDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${to}T00:00:00Z`); t >= Date.parse(`${from}T00:00:00Z`); t -= 86400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/**
 * 历史回补的「户 × 天」顺序（1225.781）：按天从近到远，先补完最近一天的全部户再往前。
 * 当天有启用记录（co_adv_active，2026-11-25 起）→ 只查当天启用的户；没有记录的更早日期 → 全部户都查（换户前的旧户当时在投）。
 */
export function backfillUnits<A extends { advertiser_id: string }>(
  advs: A[],
  days: string[],
  activeOn: Set<string>,
): { adv: A; day: string }[] {
  const recorded = new Set([...activeOn].map((k) => k.split("|")[1]));
  return days.flatMap((day) =>
    advs
      .filter((a) => !recorded.has(day) || activeOn.has(`${a.advertiser_id}|${day}`))
      .map((adv) => ({ adv, day })),
  );
}

/** 与 attribution.ts normalizeName 相同：NFKC + trim + 空白折叠 + 小写 */
export function normName(s: string | null | undefined): string {
  if (!s) return "";
  const t = s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  return t === "-" || t === "n/a" || t === "na" || t === "none" || t === "null" ? "" : t;
}
const normHandle = (s: string | null | undefined) =>
  String(s ?? "")
    .trim()
    .replace(/^@+/, "")
    .replace(/\s+/g, "")
    .toLowerCase();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chunk = <T>(a: T[], n: number) =>
  Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const cents = (v: unknown) => Math.round(num(v) * 100);
/** PostgREST 单次最多 1000 行：按页取到不足 1000 为止（调用方须带固定排序 + range） */
async function pageAll(
  page: (
    from: number,
  ) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
): Promise<unknown[]> {
  const out: unknown[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

// ───────────────────────── GMV Max 同步 ─────────────────────────
type Adv = {
  advertiser_id: string;
  country: string;
  shop_id: string;
  advertiser_name: string | null;
};

const MONEY = [
  "cost",
  "orders",
  "gross_revenue",
  "product_impressions",
  "product_clicks",
  "currency",
];

export async function tokensFor(db: SupabaseClient, advId: string): Promise<string[]> {
  const { data } = await db
    .from("tiktok_connections")
    .select("access_token")
    .contains("advertiser_ids", [advId]);
  return ((data ?? []) as { access_token: string }[]).map((c) => c.access_token).filter(Boolean);
}

/** TikTok 报「timed out」时把 ID 列表对半拆开重试（大户一次查太多商品会超时，11-27 ECO9B-PH 实测）。 */
export async function splitting<T>(
  items: string[],
  run: (part: string[]) => Promise<T[]>,
): Promise<T[]> {
  try {
    return await run(items);
  } catch (e) {
    if (items.length > 1 && /timed out|timeout/i.test((e as Error).message)) {
      const h = Math.ceil(items.length / 2);
      return [
        ...(await splitting(items.slice(0, h), run)),
        ...(await splitting(items.slice(h), run)),
      ];
    }
    throw e;
  }
}

/** 拉一个广告户一天的 素材 × 商品 数据（不带 stat_time_day 维度：区间=当天，返回含 0 花费的素材，口径与导出表一致）。 */
async function fetchAdvDay(token: string, adv: Adv, day: string, campaignIds: string[]) {
  // ① 商品级：该日有数据的 系列 × 商品
  const pairs: { cid: string; spu: string }[] = [];
  for (const cb of chunk(campaignIds, 50)) {
    const rows = await splitting(cb, (part) =>
      fetchReport(
        token,
        adv.advertiser_id,
        adv.shop_id,
        day,
        day,
        ["campaign_id", "item_group_id"],
        { campaign_ids: part },
        ["cost", "orders", "gross_revenue"],
        ttGet,
      ),
    );
    for (const r of rows) {
      const d = (r.dimensions ?? {}) as Record<string, unknown>;
      const m = (r.metrics ?? {}) as Record<string, unknown>;
      if (num(m.cost) > 0 || num(m.orders) > 0 || num(m.gross_revenue) > 0)
        pairs.push({ cid: String(d.campaign_id), spu: String(d.item_group_id) });
    }
  }
  // ② 素材级：系列 ≤100、商品 ≤100 一批（多 ID 过滤拿不到属性字段，这里只要金额）
  const out = new Map<
    string,
    {
      vid: string;
      spu: string;
      cost: number;
      gmv: number;
      orders: number;
      imps: number;
      clicks: number;
      cid: string;
      cidCost: number;
    }
  >();
  let currency = "";
  const status = new Map<string, [string, number]>();
  const bySpu = new Map<string, Set<string>>();
  for (const p of pairs) (bySpu.get(p.spu) ?? bySpu.set(p.spu, new Set()).get(p.spu)!).add(p.cid);
  for (const spus of chunk([...bySpu.keys()], 20)) {
    {
      const rows = await splitting(spus, async (part) => {
        const cids = [...new Set(part.flatMap((x) => [...bySpu.get(x)!]))];
        const acc = [];
        for (const cb of chunk(cids, 100))
          acc.push(
            ...(await fetchReport(
              token,
              adv.advertiser_id,
              adv.shop_id,
              day,
              day,
              ["campaign_id", "item_group_id", "item_id"],
              { campaign_ids: cb, item_group_ids: part },
              // 素材投放状态（1209.597）：接口判无效时 fetchReport 自动去掉该指标重试，不影响金额
              [...MONEY, "creative_delivery_status"],
              ttGet,
            )),
          );
        return acc;
      });
      for (const r of rows) {
        const d = (r.dimensions ?? {}) as Record<string, unknown>;
        const m = (r.metrics ?? {}) as Record<string, unknown>;
        if (m.currency) currency = String(m.currency);
        const vid = String(d.item_id ?? "");
        const spu = String(d.item_group_id ?? "");
        if (!vid || !spu) continue;
        // 投放状态按 VID 记花费最大那行的（同一 VID 在多个组 / 商品时）
        if (m.creative_delivery_status && /^\d+$/.test(vid)) {
          const st = status.get(vid);
          if (!st || cents(m.cost) > st[1])
            status.set(vid, [String(m.creative_delivery_status), cents(m.cost)]);
        }
        const k = `${vid}|${spu}`;
        const x = out.get(k) ?? {
          vid,
          spu,
          cost: 0,
          gmv: 0,
          orders: 0,
          imps: 0,
          clicks: 0,
          cid: "",
          cidCost: -1,
        };
        // 同一 素材×商品 落在多个组时，记花费最大的那个组（1203.474）
        const c0 = cents(m.cost);
        if (c0 > x.cidCost) {
          x.cid = String(d.campaign_id ?? "");
          x.cidCost = c0;
        }
        x.cost += cents(m.cost);
        x.gmv += cents(m.gross_revenue);
        x.orders += num(m.orders);
        x.imps += num(m.product_impressions);
        x.clicks += num(m.product_clicks);
        out.set(k, x);
      }
    }
  }
  const rowsNz = [...out.values()].filter((x) => x.cost || x.gmv || x.orders);
  // 只留当天有花费 / 订单的 VID 的状态（约 4,500 个/天），0 值素材不落库
  const nz = new Set(rowsNz.map((x) => x.vid));
  for (const v of [...status.keys()]) if (!nz.has(v)) status.delete(v);
  return { rows: rowsNz, currency, status };
}

/** 按 advertiser_id 顺序逐户同步；到 deadline 返回 next（下一户的序号），调用方从 next 续跑；全部完成 next=null。 */
export async function syncAll(
  db: SupabaseClient,
  opts: {
    days?: string[];
    deadline: number;
    only?: string[];
    start?: number;
    skipAt?: number;
    backfill?: boolean;
    /** 回补重试上次没跑完的那一步：不看库里是否已补好，直接重跑（可能写到一半被掐断） */
    retry?: boolean;
    /** 只刷指定日期，不按监控站点时区补当地日期（1215.625 午间/傍晚轮） */
    noTzFill?: boolean;
  },
) {
  // 最小步 = 广告户 × 天（大户单日数据量大，整户跑可能超过单次请求时长）；cursor = 步序号
  // 只查「当天启用」的广告户（负责人 2026-11-27）：co_adv_active 记 广告户 × 新加坡日期。
  // 每轮第一步把此刻启用的户记到今天；设置里停用时触发器记停用当天 → 回看那天仍会查它。
  const days = opts.days ?? [sgDate(-2), sgDate(-1), sgDate(0)];
  const { data: advRows, error } = await db
    .from("advertiser_countries")
    .select("advertiser_id,country,shop_id,advertiser_name,active");
  if (error) throw new Error(error.message);
  const all = (advRows ?? []) as (Adv & { active: boolean | null })[];
  if (!opts.start && !opts.backfill) {
    const today = sgDate(0);
    const marks = all
      .filter((a) => a.active)
      .map((a) => ({ d: today, advertiser_id: a.advertiser_id }));
    if (marks.length) {
      const { error: me } = await db
        .from("co_adv_active")
        .upsert(marks, { onConflict: "d,advertiser_id", ignoreDuplicates: true });
      if (me) throw new Error(`记录启用户：${me.message}`);
    }
  }
  const { data: actRows, error: ae } = await db
    .from("co_adv_active")
    .select("d,advertiser_id")
    .in("d", days);
  if (ae) throw new Error(ae.message);
  const activeOn = new Set(
    ((actRows ?? []) as { d: string; advertiser_id: string }[]).map(
      (r) => `${r.advertiser_id}|${r.d}`,
    ),
  );
  const advs = all
    .filter((a) => a.shop_id && (!opts.only || opts.only.includes(a.advertiser_id)))
    .sort((a, b) => a.advertiser_id.localeCompare(b.advertiser_id));
  const units = opts.backfill
    ? backfillUnits(advs, days, activeOn)
    : advs.flatMap((adv) =>
        days
          .filter((day) => activeOn.has(`${adv.advertiser_id}|${day}`))
          .map((day) => ({ adv, day })),
      );
  // 日常任务默认抓前天、昨天和今天，不额外读取已停用的监控配置。手动指定日期时保留原有时区补齐。
  if (opts.days && !opts.backfill && !opts.only && !opts.noTzFill) {
    const { data: gs } = await db
      .from("gmm_settings")
      .select("countries")
      .eq("id", 1)
      .maybeSingle();
    const mc = new Set(((gs?.countries as string[] | null) ?? []).map(String));
    if (mc.size) {
      const { data: tzs } = await db.from("gmm_adv").select("advertiser_id::text,timezone");
      const tzOf = new Map(
        ((tzs ?? []) as { advertiser_id: string; timezone: string | null }[]).map((r) => [
          r.advertiser_id,
          r.timezone,
        ]),
      );
      for (const adv of advs) {
        const tz = tzOf.get(adv.advertiser_id);
        if (
          !mc.has(adv.country) ||
          !tz ||
          !all.find((a) => a.advertiser_id === adv.advertiser_id)?.active
        )
          continue;
        let local = "";
        try {
          local = new Intl.DateTimeFormat("en-CA", {
            timeZone: tz,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).format(new Date());
        } catch {
          continue;
        }
        if (!units.some((u) => u.adv.advertiser_id === adv.advertiser_id && u.day === local))
          units.push({ adv, day: local });
      }
    }
  }
  const deadAdv = new Set<string>(); // 回补时取不到组列表（无授权 / 已删）的户，本次请求内跳过它其余日期
  const report: { advertiser: string; day: string; rows?: number; error?: string }[] = [];
  const campCache = new Map<string, { token: string; campaigns: string[] }>();
  for (let i = opts.start ?? 0; i < units.length; i++) {
    const { adv, day } = units[i];
    if (Date.now() > opts.deadline) return { report, next: i, total: units.length };
    const state: Record<string, unknown> = {
      advertiser_id: adv.advertiser_id,
      country: adv.country,
      advertiser_name: adv.advertiser_name,
      last_run_at: new Date().toISOString(),
    };
    const name = adv.advertiser_name ?? adv.advertiser_id;
    if (opts.backfill && deadAdv.has(adv.advertiser_id)) {
      report.push({ advertiser: name, day, error: "无授权，跳过" });
      continue;
    }
    // 回补：这一户×天的行都已有组 id → 不再调接口，整段重跑时只补缺的
    if (opts.backfill && !(opts.retry && i === (opts.start ?? 0))) {
      const base = () =>
        db
          .from("co_daily")
          .select("vid", { count: "exact", head: true })
          .eq("stat_date", day)
          .eq("advertiser_id", adv.advertiser_id);
      const [all1, miss] = await Promise.all([base(), base().is("campaign_id", null)]);
      if (!all1.error && !miss.error && (all1.count ?? 0) > 0 && miss.count === 0) continue;
    }
    try {
      if (opts.skipAt === i)
        throw new Error(`${day} 连续两次未跑完（单次请求超时），已跳过，下一轮重试`);
      let ctx = campCache.get(adv.advertiser_id);
      if (!ctx) {
        const tokens = await tokensFor(db, adv.advertiser_id);
        if (!tokens.length) throw new Error("没有授权连接包含此广告户");
        let lastErr = "";
        for (const token of tokens) {
          try {
            const list = await fetchCampaigns(token, adv.advertiser_id, ttGet);
            ctx = { token, campaigns: list.map((c) => c.id) };
            // 组名 / 状态（全部组，含已关闭）→ co_campaign，GMV Max 日报「广告组」用；表未建时忽略
            if (list.length)
              await db.from("co_campaign").upsert(
                list.map((c) => ({
                  advertiser_id: adv.advertiser_id,
                  campaign_id: c.id,
                  country: adv.country,
                  name: c.name,
                  status: c.operation_status,
                  seen_at: new Date().toISOString(),
                })),
                { onConflict: "advertiser_id,campaign_id" },
              );
            break;
          } catch (e) {
            lastErr = (e as Error).message;
            if (!/40001|permission/i.test(lastErr)) break;
          }
        }
        if (!ctx) throw new Error(lastErr || "全部授权连接均无权限");
        campCache.set(adv.advertiser_id, ctx);
      }
      const { rows, currency, status } = ctx.campaigns.length
        ? await fetchAdvDay(ctx.token, adv, day, ctx.campaigns)
        : { rows: [], currency: "", status: new Map<string, [string, number]>() };
      if (currency) state.currency = currency;
      const { error: de } = await db
        .from("co_daily")
        .delete()
        .eq("stat_date", day)
        .eq("advertiser_id", adv.advertiser_id);
      if (de) throw new Error(de.message);
      for (const part of chunk(rows, 1000)) {
        const recs = part.map((x) => ({
          stat_date: day,
          advertiser_id: adv.advertiser_id,
          vid: x.vid,
          spu: x.spu,
          country: adv.country,
          cost_c: x.cost,
          gmv_c: x.gmv,
          orders: x.orders,
          imps: x.imps,
          clicks: x.clicks,
          campaign_id: x.cid || null,
        }));
        let { error: ie } = await db.from("co_daily").insert(recs);
        // migration 20261203140000 未执行（无 campaign_id 列）→ 不带组 id 再写一次
        if (ie && /campaign_id/i.test(ie.message))
          ({ error: ie } = await db
            .from("co_daily")
            .insert(recs.map(({ campaign_id: _c, ...r }) => r)));
        if (ie) throw new Error(ie.message);
      }
      // 素材投放状态（1209.597）：当前状态，后同步的覆盖先同步的；表未建（migration 20261209210000）时跳过
      if (!opts.backfill && status.size && day === [...days].sort()[days.length - 1]) {
        const now = new Date().toISOString();
        for (const part of chunk([...status.entries()], 1000)) {
          const { error: se } = await db.from("co_vid_status").upsert(
            part.map(([vid, [st]]) => ({
              advertiser_id: adv.advertiser_id,
              vid,
              status: st,
              updated_at: now,
            })),
            { onConflict: "advertiser_id,vid" },
          );
          if (se) break;
        }
      }
      state.last_ok_at = new Date().toISOString();
      state.last_rows = rows.length;
      state.last_error =
        state.currency && state.currency !== "USD"
          ? `币种 ${state.currency}：页面按 USD 显示，金额未换算`
          : null;
      report.push({ advertiser: name, day, rows: rows.length });
    } catch (e) {
      state.last_error = `${day}：${(e as Error).message}`.slice(0, 500);
      report.push({ advertiser: name, day, error: state.last_error as string });
      if (opts.backfill && !campCache.has(adv.advertiser_id)) deadAdv.add(adv.advertiser_id);
    }
    // 回补不写 co_state（那是页面「同步状态」，只反映日常同步）
    if (!opts.backfill) await db.from("co_state").upsert(state, { onConflict: "advertiser_id" });
  }
  return { report, next: null as number | null, total: units.length };
}

// ───────────────────────── TikTok Shop（只读 GET） ─────────────────────────
export type Shop = {
  shop_id: string;
  access_token: string;
  shop_cipher: string | null;
  app_key: string;
  app_secret: string;
};

export type TtsRes<T> = { code: number | null; message: string; data: T | null };

export const ttsGet = <T>(shop: Shop, path: string, query: Record<string, string>) =>
  ttsReq<T>(shop, path, query);

/** 传 body = 查询类 POST（如 Inventory Search）；不要用来调写接口 */
export async function ttsReq<T>(
  shop: Shop,
  path: string,
  query: Record<string, string>,
  body?: unknown,
): Promise<TtsRes<T>> {
  const bodyText = body === undefined ? "" : JSON.stringify(body);
  const q: Record<string, string> = {
    ...query,
    app_key: shop.app_key,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  if (shop.shop_cipher) q.shop_cipher = shop.shop_cipher;
  const keys = Object.keys(q)
    .filter((k) => k !== "sign" && k !== "access_token")
    .sort();
  let s = path;
  for (const k of keys) s += k + q[k];
  s += bodyText;
  q.sign = createHmac("sha256", shop.app_secret)
    .update(shop.app_secret + s + shop.app_secret)
    .digest("hex");
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(
      `https://open-api.tiktokglobalshop.com${path}?${new URLSearchParams(q)}`,
      {
        method: bodyText ? "POST" : "GET",
        body: bodyText || undefined,
        headers: { "content-type": "application/json", "x-tts-access-token": shop.access_token },
        signal: AbortSignal.timeout(30_000),
      },
    ).catch(
      (e) =>
        ({
          ok: false,
          status: 0,
          text: async () => JSON.stringify({ message: String(e) }),
        }) as unknown as Response,
    );
    const j = (await res.json().catch(() => ({}))) as { code?: number; message?: string; data?: T };
    const limited = res.status === 429 || j.code === 36009002;
    if ((limited || res.status >= 500 || res.status === 0) && attempt < 4) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
      continue;
    }
    return {
      code: typeof j.code === "number" ? j.code : null,
      message: j.message ?? `HTTP ${res.status}`,
      data: (j.data ?? null) as T | null,
    };
  }
  return { code: null, message: "重试用完", data: null };
}

export async function shopsByCountry(db: SupabaseClient): Promise<Map<string, Shop>> {
  const [{ data: advs }, { data: shops }, { data: apps }] = await Promise.all([
    db.from("advertiser_countries").select("country,shop_id"),
    db.from("tts_shops").select("shop_id,access_token,shop_cipher,app_code"),
    db.from("tts_apps").select("code,app_key,app_secret"),
  ]);
  const appBy = new Map(
    ((apps ?? []) as { code: string; app_key: string; app_secret: string }[]).map((a) => [
      a.code,
      a,
    ]),
  );
  const shopBy = new Map(
    (
      (shops ?? []) as {
        shop_id: string;
        access_token: string;
        shop_cipher: string | null;
        app_code: string;
      }[]
    ).map((s) => [String(s.shop_id), s]),
  );
  const out = new Map<string, Shop>();
  for (const a of (advs ?? []) as { country: string; shop_id: string | null }[]) {
    const s = shopBy.get(String(a.shop_id ?? ""));
    const app = s ? appBy.get(s.app_code) : undefined;
    if (s && app?.app_key && app.app_secret && !out.has(a.country))
      out.set(a.country, {
        shop_id: s.shop_id,
        access_token: s.access_token,
        shop_cipher: s.shop_cipher,
        app_key: app.app_key,
        app_secret: app.app_secret,
      });
  }
  return out;
}

/** co_vid 写入：open_id 列（migration 20261209200000）未建时去掉该字段重试，不影响补名 */
async function upsertVids(db: SupabaseClient, up: Record<string, unknown>[]) {
  const { error } = await db.from("co_vid").upsert(up, { onConflict: "vid" });
  if (error && /open_id/.test(error.message))
    await db.from("co_vid").upsert(
      up.map(({ open_id: _o, ...x }) => x),
      { onConflict: "vid" },
    );
}

/** 补达人名：①视频列表（昨天，按 GMV 倒序到 0 为止，最多 5 页）给用户名 + 昵称 + 账号类型；②仍缺用户名的 VID 用 batch_performance 补用户名。 */
/** 按站点顺序补名；到 deadline 返回 next（下一个站点序号），全部完成 next=null。 */
export async function enrichNames(db: SupabaseClient, deadline: number, start = 0) {
  const since = sgDate(-3);
  const need = new Map<string, Set<string>>(); // country → vids
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from("co_daily")
      .select("vid::text,country")
      .gte("stat_date", since)
      .gt("vid", 0)
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as { vid: string; country: string }[])
      (need.get(r.country) ?? need.set(r.country, new Set()).get(r.country)!).add(String(r.vid));
    if (!data || data.length < 1000) break;
  }
  const shops = await shopsByCountry(db);
  const report: Record<string, string> = {};
  const today = sgDate(0);
  const list = [...need.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (let ci = start; ci < list.length; ci++) {
    const [country, vidSet] = list[ci];
    if (Date.now() > deadline) return { report, next: ci, total: list.length };
    const shop = shops.get(country);
    if (!shop) {
      report[country] = "无 TikTok Shop 授权";
      continue;
    }
    const vids = [...vidSet];
    const known = new Map<
      string,
      { handle: string | null; nickname: string | null; checked_at: string | null }
    >();
    for (const part of chunk(vids, 500)) {
      const { data } = await db
        .from("co_vid")
        .select("vid::text,handle,nickname,checked_at")
        .in("vid", part);
      for (const r of (data ?? []) as {
        vid: string;
        handle: string | null;
        nickname: string | null;
        checked_at: string | null;
      }[])
        known.set(String(r.vid), r);
    }
    const stale = (k?: { checked_at: string | null }) =>
      !k?.checked_at || Date.now() - Date.parse(k.checked_at) > 86400_000;
    const missing = vids.filter((v) => !known.get(v)?.nickname && stale(known.get(v)));
    let filled = 0;
    if (missing.length) {
      // ① 视频列表
      let token = "";
      for (let page = 0; page < 5; page++) {
        const r = await ttsGet<{ next_page_token?: string; videos?: Record<string, unknown>[] }>(
          shop,
          "/analytics/202605/shop_videos/performance",
          {
            // 1209.599：近 30 天（原只看昨天）→ 首轮就能补到近一个月出单达人的 open_id（头像用），调用次数不变
            start_date_ge: sgDate(-30),
            end_date_lt: today,
            page_size: "100",
            sort_field: "gmv",
            sort_order: "DESC",
            currency: "LOCAL",
            account_type: "ALL",
            ...(token ? { page_token: token } : {}),
          },
        );
        if (r.code !== 0) {
          report[country] = `视频列表：${r.message}`;
          break;
        }
        const list = r.data?.videos ?? [];
        const up = list.map((v) => {
          const c = (v.creator ?? {}) as Record<string, unknown>;
          return {
            vid: String(v.id),
            country,
            handle: (c.user_name ?? v.username ?? null) as string | null,
            nickname: (c.nick_name ?? null) as string | null,
            author_type: (c.author_type ?? null) as string | null,
            posted_local: (v.video_post_time ?? null) as string | null,
            open_id: (c.open_id ?? c.creator_id ?? null) as string | null,
            checked_at: new Date().toISOString(),
          };
        });
        if (up.length) await upsertVids(db, up);
        filled += up.filter((x) => vidSet.has(x.vid)).length;
        token = r.data?.next_page_token ?? "";
        if (
          !token ||
          !list.length ||
          num((list[list.length - 1].gmv as { amount?: string } | undefined)?.amount) === 0
        )
          break;
      }
      // ② 仍缺用户名的：batch_performance
      const still: string[] = [];
      for (const part of chunk(missing, 500)) {
        const { data } = await db.from("co_vid").select("vid::text,handle").in("vid", part);
        const has = new Set(
          ((data ?? []) as { vid: string; handle: string | null }[])
            .filter((r) => r.handle)
            .map((r) => String(r.vid)),
        );
        still.push(...part.filter((v) => !has.has(v)));
      }
      for (const part of chunk(still, 100)) {
        if (Date.now() > deadline) break;
        const r = await ttsGet<{
          videos?: { video_id?: string; video?: Record<string, unknown> }[];
        }>(shop, "/analytics/202609/shop_videos/batch_performance", {
          video_ids: part.join(","),
          start_date_ge: sgDate(-59),
          end_date_lt: today,
          currency: "LOCAL",
        });
        if (r.code !== 0) {
          report[country] = `批量查询：${r.message}`;
          break;
        }
        const got = new Map(
          (r.data?.videos ?? []).map((v) => [
            String(v.video_id ?? v.video?.id ?? ""),
            v.video ?? {},
          ]),
        );
        const up = part.map((vid) => {
          const v = got.get(vid);
          return v
            ? {
                vid,
                country,
                handle: (v.username ?? null) as string | null,
                posted_local: (v.video_post_time ?? null) as string | null,
                checked_at: new Date().toISOString(),
              }
            : { vid, country, checked_at: new Date().toISOString() };
        });
        await db.from("co_vid").upsert(up, { onConflict: "vid" });
        filled += up.filter((x) => "handle" in x && x.handle).length;
      }
    }
    report[country] ??= `需补 ${missing.length}，补到 ${filled}`;
  }
  return { report, next: null as number | null, total: list.length };
}

// ───────────────────────── 页面查询 ─────────────────────────
/** 主 SKU：取 AR / NE 开头 + 3–4 位数字的基础货号；同一商品多行时取出现最多的（负责人定的「第一行」现表无行号，见计划 §2） */
export function baseSku(s: string | null | undefined): string {
  const m = String(s ?? "")
    .toUpperCase()
    .match(/\b(AR|NE)\d{3,4}/);
  return m ? m[0] : "";
}

type CoRow = {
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
const dayMap = (days: Record<string, [number, number, number]> | null) =>
  Object.fromEntries(
    Object.entries(days ?? {}).map(([k, v]) => [k, [num(v[0]), num(v[1]) / 100, num(v[2]) / 100]]),
  ) as Record<string, [number, number, number]>;

/** co_query2 原始行 → CoRow（账号类型判定：发布账号表代号 / 接口官号 / 官号关键词） */
function mapRaw(raw: unknown[][], ownKwRaw: string): CoRow[] {
  const ownKw = ownKwRaw.toLowerCase();
  return raw.map((a) => {
    const [country, vid, spu, cost, gmv, orders, imps, clicks, days] = a as [
      string,
      string,
      string,
      number,
      number,
      number,
      number,
      number,
      Record<string, [number, number, number]>,
    ];
    const [handle, nick, authorType, sku, pname, vidOwner, ownH, ownN, ownCode] = a.slice(9) as (
      string | null
    )[];
    const isOwn =
      (!!ownCode && ownCode.includes("主号")) ||
      authorType === "OFFICIAL_ACCOUNTS" ||
      (!!handle && !!ownKw && handle.toLowerCase().includes(ownKw));
    const acct: CoRow["acct"] =
      vid === "-1"
        ? "card"
        : isOwn
          ? "own"
          : ownCode
            ? "oc"
            : authorType === "MARKETING_ACCOUNTS"
              ? "mk"
              : "ext";
    return {
      site: country,
      vid,
      spu,
      handle,
      nick,
      acct,
      owner: acct === "own" ? "官号" : (vidOwner ?? ownH ?? ownN ?? null),
      sku: sku ?? "",
      pname,
      c: num(cost) / 100,
      g: num(gmv) / 100,
      o: num(orders),
      imp: num(imps),
      clk: num(clicks),
      d: dayMap(days),
    };
  });
}

/** 页面「各广告户同步」：co_state + 今天（新加坡）是否启用（co_adv_active），投放中的户排前、行数取最近有数据日 */
async function loadStates(db: SupabaseClient) {
  const [{ data, error }, { data: act }, staff] = await Promise.all([
    db
      .from("co_state")
      .select("advertiser_id::text,country,advertiser_name,last_ok_at,last_error,last_rows"),
    db.from("co_adv_active").select("advertiser_id::text").eq("d", sgDate(0)),
    loadStaffStatus(db).catch(() => []), // 只影响下拉排序 / 置灰，读不到不挡页面
  ]);
  // 同事下拉排序用：BD 优先（同时是 BD 和剪辑的算 BD）
  const roles: Record<string, string> = {};
  // 离职同事 → 离职日（没登记 = null）；任一角色还启用的不算离职（1227.813）
  const left: Record<string, string | null> = {};
  for (const r of staff) {
    if (roles[r.name] !== "BD") roles[r.name] = r.role;
    if (staff.some((x) => x.name === r.name && x.active)) continue;
    left[r.name] = [left[r.name], r.left_date].filter(Boolean).sort().at(-1) ?? null;
  }
  const on = new Set(((act ?? []) as { advertiser_id: string }[]).map((r) => r.advertiser_id));
  // 投放中 = 今天启用 且 近 3 天（新加坡日期）co_daily 有数据；行数取最近一个有数据日。
  // 不直接用 co_state.last_rows：它是最后同步那天（新加坡今天）的行数，凌晨当天未出数据、MX 等时区晚于新加坡的户都会是 0
  const latest = new Map<string, { d: string; n: number }>();
  await Promise.all(
    [...on].map(async (id) => {
      const { data: top } = await db
        .from("co_daily")
        .select("stat_date")
        .eq("advertiser_id", id)
        .gte("stat_date", sgDate(-2))
        .order("stat_date", { ascending: false })
        .limit(1);
      const d = (top?.[0] as { stat_date?: string } | undefined)?.stat_date;
      if (!d) return;
      const { count } = await db
        .from("co_daily")
        .select("advertiser_id", { count: "exact", head: true })
        .eq("stat_date", d)
        .eq("advertiser_id", id);
      latest.set(id, { d, n: count ?? 0 });
    }),
  );
  return {
    data: ((data ?? []) as { advertiser_id: string }[]).map((r) => {
      const l = latest.get(r.advertiser_id);
      return { ...r, active: !!l, rows_date: l?.d ?? null, rows_n: l?.n ?? null };
    }),
    roles,
    left,
    error,
  };
}

/**
 * 秒开（1201.443）：同步每 5 分钟跑一次，会让 co_query_cache 几乎每次都判为过期，
 * 首屏于是要等整份 co_query2 重算。这里直接读最近一份缓存（1 天内、不论是否过期）先出整页，
 * 页面随后再取最新全量替换。没有缓存返回 null。
 */
export async function queryStale(
  db: SupabaseClient,
  start: string,
  end: string,
  countries: string[] | null,
) {
  // 与 co_query_cached 的 site_key 一致：站点排序后逗号连接，不筛站点时为空串
  const k = countries ? [...countries].sort().join(",") : "";
  const [{ data: c }, { data: st }, { data: states, roles, left }] = await Promise.all([
    db
      .from("co_query_cache")
      .select("built_at,data")
      .eq("d_start", start)
      .eq("d_end", end)
      .eq("site_key", k)
      .gt("built_at", new Date(Date.now() - 86400_000).toISOString())
      .maybeSingle(),
    db.from("co_settings").select("t_vid,t_cr,own_kw").eq("id", 1).maybeSingle(),
    loadStates(db),
  ]);
  if (!c?.data) return null;
  const rows = mapRaw(c.data as unknown[][], String(st?.own_kw ?? "artphro"));
  const ownerMs = await fillOwners(db, rows, end);
  return {
    rows,
    ownerMs,
    builtAt: String(c.built_at),
    settings: { t_vid: st?.t_vid ?? 10, t_cr: st?.t_cr ?? 20, own_kw: st?.own_kw ?? "artphro" },
    states: states ?? [],
    roles,
    left,
  };
}

/**
 * 第一屏（1201.436，负责人 2026-12-01 定「先出第一屏」）：库内 co_query_top 只返回 合计 + 按日走势 + 订单前 limit 个达人的行
 * （商品卡只留前 10 个商品，其余合并为 spu = other:N），页面先渲染，全量随后再取。函数不存在（SQL 未执行）返回 null。
 */
export async function queryTop(
  db: SupabaseClient,
  start: string,
  end: string,
  countries: string[] | null,
  limit: number,
) {
  const [{ data, error }, { data: st }, { data: states, roles, left }] = await Promise.all([
    db.rpc("co_query_top", { p_start: start, p_end: end, p_countries: countries, p_limit: limit }),
    db.from("co_settings").select("t_vid,t_cr,own_kw").eq("id", 1).maybeSingle(),
    loadStates(db),
  ]);
  if (error) {
    if (/PGRST202|schema cache|does not exist|Could not find/i.test(error.message)) return null;
    throw new Error(error.message);
  }
  const r = (data ?? {}) as {
    tot?: number[];
    daily?: Record<string, number[]>;
    groups?: number;
    rows?: unknown[][];
  };
  const rows = mapRaw(r.rows ?? [], String(st?.own_kw ?? "artphro"));
  const ownerMs = await fillOwners(db, rows, end);
  const t = r.tot ?? [0, 0, 0, 0, 0];
  return {
    rows,
    partial: {
      o: num(t[0]),
      g: num(t[1]) / 100,
      c: num(t[2]) / 100,
      imp: num(t[3]),
      clk: num(t[4]),
      daily: Object.fromEntries(
        Object.entries(r.daily ?? {}).map(([k, v]) => [
          k,
          [num(v[0]), num(v[1]) / 100, num(v[2]) / 100],
        ]),
      ),
      groups: num(r.groups),
    },
    ownerMs,
    settings: { t_vid: st?.t_vid ?? 10, t_cr: st?.t_cr ?? 20, own_kw: st?.own_kw ?? "artphro" },
    states: states ?? [],
    roles,
    left,
  };
}

/**
 * 页面查询（1130.399）：一次 RPC co_query2 在库里完成聚合 + 达人名 + 主 SKU + 归属 + 自有账号，
 * 取代原来约 115 次串行请求。co_query2 未建（SQL 未执行）时回落到旧路径 queryRangeLegacy。
 * 账号类型：发布账号表代号含「主号」或 TikTok 标官号 / 用户名含官号关键词 → 官号；表里其他代号 → 自有渠道号（oc）。
 */
export async function queryRange(
  db: SupabaseClient,
  start: string,
  end: string,
  countries: string[] | null,
) {
  // 优先读缓存函数（1201.418，SQL 未执行时回落 co_query2）
  const rpcArgs = { p_start: start, p_end: end, p_countries: countries };
  const cached = await db.rpc("co_query_cached", rpcArgs);
  const missing = (m: string) => /PGRST202|schema cache|does not exist|Could not find/i.test(m);
  const [{ data, error }, { data: st }, { data: states, roles, left }] = await Promise.all([
    cached.error && missing(cached.error.message)
      ? db.rpc("co_query2", rpcArgs)
      : Promise.resolve(cached),
    db.from("co_settings").select("t_vid,t_cr,own_kw").eq("id", 1).maybeSingle(),
    loadStates(db),
  ]);
  if (error) {
    if (/co_query2/i.test(error.message) && missing(error.message))
      return queryRangeLegacy(db, start, end, countries);
    throw new Error(error.message);
  }
  const rows = mapRaw((data ?? []) as unknown[][], String(st?.own_kw ?? "artphro"));
  const ownerMs = await fillOwners(db, rows, end);
  return {
    rows,
    ownerMs,
    settings: { t_vid: st?.t_vid ?? 10, t_cr: st?.t_cr ?? 20, own_kw: st?.own_kw ?? "artphro" },
    states: states ?? [],
    roles,
    left,
  };
}

/**
 * 归属同事与 GMV 归因统一口径（1201.433，**变更**）：用归因引擎重判 co_query2 给的简化归属
 * （原规则：VID 登记 → 用户名 → 昵称，不含白名单 / 多人登记判定 / 站点交接 / 手动授权排除 / 自有素材）。
 * 没归到人的官号仍显示「官号」，其余没归到人 = 未归属。引擎失败时保留原归属并打日志，不让页面整体报错。
 */
async function fillOwners(
  db: SupabaseClient,
  rows: Array<{
    site: string;
    vid: string;
    handle: string | null;
    nick: string | null;
    acct: string;
    owner: string | null;
  }>,
  end: string,
): Promise<number> {
  const t0 = Date.now();
  const month = end.slice(0, 7);
  const apply = (staffOf: Map<string, string | null>) => {
    for (const r of rows) {
      if (r.vid === "-1") continue;
      const k = `${r.site}|${r.vid}`;
      if (staffOf.has(k)) r.owner = staffOf.get(k) ?? (r.acct === "own" ? "官号" : null);
    }
  };
  try {
    // 1201.442：先读缓存（1 小时内 + 用户名/昵称未变），只对缺的 VID 跑归因引擎
    const items = new Map<
      string,
      { site: string; vid: string; handle: string | null; nick: string | null }
    >();
    for (const r of rows)
      if (r.vid !== "-1")
        items.set(`${r.site}|${r.vid}`, {
          site: r.site,
          vid: r.vid,
          handle: r.handle,
          nick: r.nick,
        });
    const staffOf = new Map<string, string | null>();
    const cached = await db.rpc("co_owner_cache_get", {
      p_month: month,
      p_keys: [...items.keys()],
    });
    const cacheOk = !cached.error;
    if (cacheOk)
      for (const [k, h, n, st] of (cached.data ?? []) as [
        string,
        string | null,
        string | null,
        string | null,
      ][]) {
        const it = items.get(k);
        if (it && (it.handle ?? null) === (h ?? null) && (it.nick ?? null) === (n ?? null))
          staffOf.set(k, st);
      }
    const todo = [...items.entries()].filter(([k]) => !staffOf.has(k));
    if (todo.length) {
      const res = await attributeOwners(
        db,
        todo.map(([key, it]) => ({ key, ...it })),
        month,
      );
      const up: Record<string, unknown>[] = [];
      const now = new Date().toISOString();
      for (const [k, it] of todo) {
        const st = res.get(k)?.staff ?? null;
        staffOf.set(k, st);
        up.push({
          month,
          site: it.site,
          vid: it.vid,
          handle: it.handle,
          nick: it.nick,
          staff: st,
          computed_at: now,
        });
      }
      if (cacheOk)
        for (const part of chunk(up, 1000)) {
          const { error } = await db
            .from("co_owner_cache")
            .upsert(part, { onConflict: "month,site,vid" });
          if (error) {
            console.error("[creator-orders] 归属缓存写入失败", error.message);
            break;
          }
        }
    }
    apply(staffOf);
  } catch (e) {
    console.error("[creator-orders] 归因口径归属失败，保留原归属", e);
  }
  return Date.now() - t0;
}

/**
 * 返回体压缩（1201.418）：原每行带全部字段（商品名、达人名重复上万次），全站点 7 天约 4–5MB。
 * 改为 字典 + 紧凑数组：vids[site|vid] = [handle, nick, acct, owner]；spus[spu] = [sku, pname]；
 * rows = [site, vid, spu, c, g, o, imp, clk, d]，d 按 days 顺序，每天 [o,g,c] 或 0。页面 unpackRows 还原。
 */
export function packRows(
  rows: (Omit<CoRow, "acct" | "d"> & { acct: string; d: Record<string, number[]> })[],
  start: string,
  end: string,
) {
  const days: string[] = [];
  for (
    let t = Date.parse(`${start}T00:00:00Z`);
    t <= Date.parse(`${end}T00:00:00Z`);
    t += 86400_000
  )
    days.push(new Date(t).toISOString().slice(0, 10));
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const vids: Record<string, [string | null, string | null, string, string | null]> = {};
  const spus: Record<string, [string, string | null]> = {};
  const out = rows.map((r) => {
    vids[`${r.site}|${r.vid}`] ??= [r.handle, r.nick, r.acct, r.owner];
    spus[r.spu] ??= [r.sku, r.pname];
    return [
      r.site,
      r.vid,
      r.spu,
      r2(r.c),
      r2(r.g),
      r.o,
      r.imp,
      r.clk,
      days.map((d) => {
        const v = r.d[d];
        return v && (v[0] || v[1] || v[2]) ? [v[0], r2(v[1]), r2(v[2])] : 0;
      }),
    ];
  });
  return { days, vids, spus, rows: out };
}

async function queryRangeLegacy(
  db: SupabaseClient,
  start: string,
  end: string,
  countries: string[] | null,
) {
  // PostgREST 每次最多返回 1000 行，必须按固定顺序分页取全（上轮错误：PH 近 7 天 4,852 行只取到 1000 行，订单只显示约 1/7）
  const data = await pageAll((from) =>
    db
      .rpc("co_query", { p_start: start, p_end: end, p_countries: countries })
      .order("country")
      .order("vid")
      .order("spu")
      .range(from, from + 999),
  );
  const rows = data as {
    country: string;
    vid: string;
    spu: string;
    cost_c: number;
    gmv_c: number;
    orders: number;
    imps: number;
    clicks: number;
    days: Record<string, [number, number, number]>;
  }[];
  const vids = [...new Set(rows.map((r) => String(r.vid)).filter((v) => v !== "-1"))];
  const spus = [...new Set(rows.map((r) => String(r.spu)))];

  const vidInfo = new Map<
    string,
    { handle: string | null; nickname: string | null; author_type: string | null }
  >();
  for (const part of chunk(vids, 500)) {
    const { data: d } = await db
      .from("co_vid")
      .select("vid::text,handle,nickname,author_type")
      .in("vid", part);
    for (const r of (d ?? []) as {
      vid: string;
      handle: string | null;
      nickname: string | null;
      author_type: string | null;
    }[])
      vidInfo.set(String(r.vid), r);
  }
  const skuOf = new Map<string, { sku: string; name: string | null }>();
  for (const part of chunk(spus, 100)) {
    // 一个商品平均 5 个、最多 78 个 SKU，单次 1000 行会截断 → 分页
    const d = await pageAll((from) =>
      db
        .from("sku_product_map")
        .select("product_id,merchant_sku,product_name")
        .in("product_id", part)
        .order("product_id")
        .order("merchant_sku")
        .range(from, from + 999),
    );
    const cnt = new Map<string, Map<string, number>>();
    const nameBy = new Map<string, string | null>();
    for (const r of (d ?? []) as {
      product_id: string;
      merchant_sku: string | null;
      product_name: string | null;
    }[]) {
      const b = baseSku(r.merchant_sku);
      if (!nameBy.has(r.product_id)) nameBy.set(r.product_id, r.product_name);
      if (!b) continue;
      const m = cnt.get(r.product_id) ?? new Map<string, number>();
      m.set(b, (m.get(b) ?? 0) + 1);
      cnt.set(r.product_id, m);
    }
    for (const pid of part) {
      const m = cnt.get(pid);
      const best = m ? [...m.entries()].sort((a, b) => b[1] - a[1])[0][0] : "";
      skuOf.set(pid, { sku: best, name: nameBy.get(pid) ?? null });
    }
  }
  // 归属：VID 登记（staff_vid_map）优先，其次达人（creator_ownership HANDLE → NICKNAME）
  const vidOwner = new Map<string, string>();
  for (const part of chunk(vids, 400)) {
    const { data: d } = await db
      .from("staff_vid_map")
      .select("country,vid,staff_name")
      .in("vid", part);
    for (const r of (d ?? []) as { country: string; vid: string; staff_name: string }[])
      vidOwner.set(`${r.country}|${r.vid}`, r.staff_name);
  }
  const keys = new Set<string>();
  for (const v of vidInfo.values()) {
    if (v.handle) keys.add(normHandle(v.handle));
    if (v.nickname) keys.add(normName(v.nickname));
  }
  const own = new Map<string, string>();
  for (const part of chunk([...keys].filter(Boolean), 300)) {
    // 同一 key 可在多个站点/类型登记（最多 6 行），分页防截断
    const d = await pageAll((from) =>
      db
        .from("creator_ownership")
        .select("country,key_type,match_key,owner_bd")
        .in("match_key", part)
        .order("country")
        .order("key_type")
        .order("match_key")
        .range(from, from + 999),
    );
    for (const r of (d ?? []) as {
      country: string;
      key_type: string;
      match_key: string;
      owner_bd: string | null;
    }[])
      if (r.owner_bd) own.set(`${r.country}|${r.key_type}|${r.match_key}`, r.owner_bd);
  }
  const { data: st } = await db
    .from("co_settings")
    .select("t_vid,t_cr,own_kw")
    .eq("id", 1)
    .maybeSingle();
  const ownKw = String(st?.own_kw ?? "artphro").toLowerCase();

  const out = rows.map((r) => {
    const vid = String(r.vid);
    const info = vidInfo.get(vid);
    const handle = info?.handle ?? null;
    const isOwn =
      info?.author_type === "OFFICIAL_ACCOUNTS" ||
      (!!handle && !!ownKw && handle.toLowerCase().includes(ownKw));
    const acct =
      vid === "-1"
        ? "card"
        : isOwn
          ? "own"
          : info?.author_type === "MARKETING_ACCOUNTS"
            ? "mk"
            : "ext";
    const owner =
      acct === "own"
        ? "官号"
        : (vidOwner.get(`${r.country}|${vid}`) ??
          (handle ? own.get(`${r.country}|HANDLE|${normHandle(handle)}`) : undefined) ??
          (info?.nickname
            ? own.get(`${r.country}|NICKNAME|${normName(info.nickname)}`)
            : undefined) ??
          null);
    const sku = skuOf.get(String(r.spu));
    return {
      site: r.country,
      vid,
      spu: String(r.spu),
      handle,
      nick: info?.nickname ?? null,
      acct,
      owner,
      sku: sku?.sku ?? "",
      pname: sku?.name ?? null,
      c: num(r.cost_c) / 100,
      g: num(r.gmv_c) / 100,
      o: num(r.orders),
      imp: num(r.imps),
      clk: num(r.clicks),
      d: Object.fromEntries(
        Object.entries(r.days ?? {}).map(([k, v]) => [
          k,
          [num(v[0]), num(v[1]) / 100, num(v[2]) / 100],
        ]),
      ),
    };
  });
  const { data: states, roles, left } = await loadStates(db);
  const ownerMs = await fillOwners(db, out, end);
  return {
    rows: out,
    ownerMs,
    settings: { t_vid: st?.t_vid ?? 10, t_cr: st?.t_cr ?? 20, own_kw: st?.own_kw ?? "artphro" },
    states: states ?? [],
    roles,
    left,
  };
}

// ───────────────────────── 封面 / 视频 / 头像（1209.595） ─────────────────────────
/** co-media 中转签名（1214.613） */
export function mediaSig(u: string): string {
  return createHmac("sha256", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "")
    .update(`co-media|${u}`)
    .digest("hex")
    .slice(0, 32);
}

/** 签名地址的过期时间：x-expires=秒 */
function urlExpiry(u: string): string | null {
  const m = /[?&]x-expires=(\d{9,11})/.exec(u);
  return m ? new Date(Number(m[1]) * 1000).toISOString() : null;
}

/**
 * 页面当前显示的素材封面 / 视频直链 + 达人头像。
 * - 封面、视频：Shop `batch_performance`（每站点每 100 个 VID 1 次）；地址约 6 小时过期，不落库，页面内存缓存。
 * - 头像：co_vid.open_id（视频列表补名时写入）→ co_avatar 缓存 → 缺的查达人资料 `marketplace_creators/{open_id}`（并发 4，到 deadline 停）。
 *   没有 open_id 的达人返回 null（页面显示首字母）。
 */
export async function fetchMedia(
  db: SupabaseClient,
  vids: [string, string][],
  creators: [string, string][],
  deadline: number,
  pids: [string, string][] = [],
) {
  const shops = await shopsByCountry(db);
  const v: Record<string, [string | null, string | null]> = {};
  const st: Record<string, string> = {};
  const pt: Record<string, string> = {}; // 发布时间（站点当地，1216）
  const a: Record<string, string | null> = {};
  const byC = new Map<string, string[]>();
  for (const [c, id] of vids)
    if (/^\d{6,25}$/.test(id)) (byC.get(c) ?? byC.set(c, []).get(c)!).push(id);
  const today = sgDate(0);
  await Promise.all(
    [...byC.entries()].map(async ([c, ids]) => {
      const shop = shops.get(c);
      if (!shop) return;
      for (const part of chunk([...new Set(ids)], 100)) {
        if (Date.now() > deadline) return;
        const r = await ttsGet<{
          videos?: { video_id?: string; video?: Record<string, unknown> }[];
        }>(shop, "/analytics/202609/shop_videos/batch_performance", {
          video_ids: part.join(","),
          start_date_ge: sgDate(-59),
          end_date_lt: today,
          currency: "LOCAL",
        });
        for (const x of r.data?.videos ?? []) {
          const vv = x.video ?? {};
          const id = String(x.video_id ?? vv.id ?? "");
          if (id) {
            v[id] = [
              (vv.thumbnail_url as string | undefined) ?? null,
              (vv.play_url as string | undefined) ?? null,
            ];
            const t = vv.video_post_time ?? vv.post_time;
            if (typeof t === "string" && t) pt[id] = t;
          }
        }
      }
    }),
  );

  // 投放状态：同一 VID 多个户时取最近更新的
  const allVids = [...new Set(vids.map(([, id]) => id).filter((id) => /^\d{6,25}$/.test(id)))];
  for (const part of chunk(allVids, 300)) {
    const { data, error } = await db
      .from("co_vid_status")
      .select("vid::text,status,updated_at")
      .in("vid", part)
      .order("updated_at", { ascending: true });
    if (error) break;
    for (const r of (data ?? []) as { vid: string; status: string }[]) st[String(r.vid)] = r.status;
  }
  // 发布时间：co_vid.posted_local（补名时写入）优先
  for (const part of chunk(allVids, 300)) {
    const { data, error } = await db
      .from("co_vid")
      .select("vid::text,posted_local")
      .in("vid", part)
      .not("posted_local", "is", null);
    if (error) break;
    for (const r of (data ?? []) as { vid: string; posted_local: string }[])
      pt[String(r.vid)] = r.posted_local;
  }

  // 头像：先找 open_id
  const want = new Map<string, { c: string; h: string }>();
  for (const [c, h] of creators) if (h) want.set(`${c}|${h}`, { c, h });
  if (want.size) {
    const openOf = new Map<string, string>(); // c|h → open_id
    const handles = [...new Set([...want.values()].map((x) => x.h))];
    for (const part of chunk(handles, 200)) {
      const { data, error } = await db
        .from("co_vid")
        .select("country,handle,open_id")
        .in("handle", part)
        .not("open_id", "is", null);
      if (error) break; // open_id 列未建：不给头像
      for (const r of (data ?? []) as { country: string; handle: string; open_id: string }[])
        openOf.set(`${r.country}|${r.handle}`, r.open_id);
    }
    const cache = new Map<string, string | null>(); // c|open_id → url
    const pairs = [...want.keys()].filter((k) => openOf.has(k));
    const ids = [...new Set(pairs.map((k) => openOf.get(k)!))];
    for (const part of chunk(ids, 200)) {
      const { data, error } = await db
        .from("co_avatar")
        .select("country,open_id,url,expires_at")
        .in("open_id", part)
        .gt("expires_at", new Date(Date.now() + 3600_000).toISOString());
      if (error) break;
      for (const r of (data ?? []) as { country: string; open_id: string; url: string | null }[])
        cache.set(`${r.country}|${r.open_id}`, r.url);
    }
    const todo = [
      ...new Set(
        pairs.map((k) => `${want.get(k)!.c}|${openOf.get(k)!}`).filter((ck) => !cache.has(ck)),
      ),
    ];
    const save: {
      country: string;
      open_id: string;
      url: string | null;
      expires_at: string;
      checked_at: string;
    }[] = [];
    let i = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (i < todo.length && Date.now() < deadline) {
          const ck = todo[i++];
          const [c, oid] = [ck.slice(0, ck.indexOf("|")), ck.slice(ck.indexOf("|") + 1)];
          const shop = shops.get(c);
          if (!shop) {
            cache.set(ck, null);
            continue;
          }
          const r = await ttsGet<{ creator?: { avatar?: { url?: string } } }>(
            shop,
            `/affiliate_seller/202608/marketplace_creators/${encodeURIComponent(oid)}`,
            {},
          );
          const url = r.data?.creator?.avatar?.url ?? null;
          if (r.code !== 0 && r.code !== null && !url) {
            // 查不到（达人注销 / open_id 失效）：记 1 天空值，避免每次打开页面重查
            save.push({
              country: c,
              open_id: oid,
              url: null,
              expires_at: new Date(Date.now() + 86400_000).toISOString(),
              checked_at: new Date().toISOString(),
            });
            cache.set(ck, null);
            continue;
          }
          if (!url) continue;
          cache.set(ck, url);
          save.push({
            country: c,
            open_id: oid,
            url,
            expires_at: urlExpiry(url) ?? new Date(Date.now() + 86400_000).toISOString(),
            checked_at: new Date().toISOString(),
          });
        }
      }),
    );
    if (save.length) await db.from("co_avatar").upsert(save, { onConflict: "country,open_id" });
    for (const k of want.keys()) {
      const oid = openOf.get(k);
      if (!oid)
        a[k] = null; // 没有 open_id：页面显示首字母
      else if (cache.has(`${want.get(k)!.c}|${oid}`)) a[k] = cache.get(`${want.get(k)!.c}|${oid}`)!;
      // 有 open_id 但到时限没查完：不返回，页面下次再要
    }
  }
  const p = await pidImages(db, shops, pids, deadline);
  // 中转签名（1214.613）：浏览器直连 TikTok CDN 失败时改走 /api/public/hooks/co-media
  const sig: Record<string, string> = {};
  for (const [t, pl] of Object.values(v)) for (const u of [t, pl]) if (u) sig[u] = mediaSig(u);
  for (const u of Object.values(a)) if (u) sig[u] = mediaSig(u);
  for (const x of Object.values(p)) for (const u of x ?? []) if (u) sig[u] = mediaSig(u);
  return { v, a, s: st, sig, p, t: pt };
}

/**
 * SKU 表 PID 主图（1214.614）：co_pid_img 缓存 → 缺的 / 超过 30 天的 / 失败超过 1 天的查 Get Product（同站点串行、间隔 350ms，到 deadline 停）。
 * 返回 站点|PID → [缩略图, 原图]；null = 查不到（页面显示空格子）；没返回 = 本次没查完，页面下次再要。
 * 表未建（migration 未跑）：不查接口，全部不返回。
 */
async function pidImages(
  db: SupabaseClient,
  shops: Map<string, Shop>,
  pids: [string, string][],
  deadline: number,
) {
  const out: Record<string, [string | null, string | null] | null> = {};
  const want = new Map<string, { c: string; id: string }>();
  for (const [c, id] of pids) if (/^\d{6,25}$/.test(id)) want.set(`${c}|${id}`, { c, id });
  if (!want.size) return out;
  const have = new Map<
    string,
    { thumb: string | null; url: string | null; checked_at: string; error: string | null }
  >();
  for (const part of chunk([...new Set([...want.values()].map((x) => x.id))], 200)) {
    const { data, error } = await db
      .from("co_pid_img")
      .select("country,pid,thumb,url,checked_at,error")
      .in("pid", part);
    if (error) return out;
    for (const r of (data ?? []) as {
      country: string;
      pid: string;
      thumb: string | null;
      url: string | null;
      checked_at: string;
      error: string | null;
    }[])
      have.set(`${r.country}|${r.pid}`, r);
  }
  const todo = new Map<string, string[]>(); // 站点 → PID
  for (const [k, { c, id }] of want) {
    const h = have.get(k);
    const age = h ? Date.now() - Date.parse(h.checked_at) : Infinity;
    if (h && (h.url || h.thumb)) out[k] = [h.thumb, h.url];
    else if (h) out[k] = null;
    const stale = !h || age > (h.error ? 86400_000 : 30 * 86400_000);
    if (stale && shops.has(c)) (todo.get(c) ?? todo.set(c, []).get(c)!).push(id);
  }
  const save: {
    country: string;
    pid: string;
    thumb: string | null;
    url: string | null;
    checked_at: string;
    error: string | null;
  }[] = [];
  await Promise.all(
    [...todo.entries()].map(async ([c, ids]) => {
      const shop = shops.get(c)!;
      for (const id of ids) {
        if (Date.now() > deadline) return;
        const r = await ttsGet<{ main_images?: { thumb_urls?: string[]; urls?: string[] }[] }>(
          shop,
          `/product/202309/products/${id}`,
          {},
        );
        const img = r.data?.main_images?.[0];
        const thumb = img?.thumb_urls?.[0] ?? null;
        const url = img?.urls?.[0] ?? thumb;
        const ok = r.code === 0;
        save.push({
          country: c,
          pid: id,
          thumb: ok ? thumb : null,
          url: ok ? url : null,
          checked_at: new Date().toISOString(),
          error: ok ? null : r.message.slice(0, 300),
        });
        // 接口失败但有旧图：继续用旧图
        if (ok) out[`${c}|${id}`] = thumb || url ? [thumb, url] : null;
        else if (!(`${c}|${id}` in out)) out[`${c}|${id}`] = null;
        await sleep(350);
      }
    }),
  );
  // 失败时不覆盖已有图片地址
  const keep = save.filter((x) => !x.error || !have.get(`${x.country}|${x.pid}`)?.url);
  const failOld = save.filter((x) => x.error && have.get(`${x.country}|${x.pid}`)?.url);
  if (keep.length) await db.from("co_pid_img").upsert(keep, { onConflict: "country,pid" });
  for (const x of failOld)
    await db
      .from("co_pid_img")
      .update({ checked_at: x.checked_at, error: x.error })
      .eq("country", x.country)
      .eq("pid", x.pid);
  return out;
}
