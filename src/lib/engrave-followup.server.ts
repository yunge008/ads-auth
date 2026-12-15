// 刻字订单客服跟进（负责人 2026-12-05）：整单 ≥3 件且含刻字的订单，下单即登记到飞书表，
// 直到出现商家备注 / 客服在飞书标「已解决」/ 已发货 / 已取消。每天北京 07:50、12:50、16:50 检查（pg_cron `engrave-followup`）。
// 规则纯函数在 supabase/functions/_shared/engrave.ts（含单测）。
//
// 负载控制（Tiny 实例 + Shop 限流）：
//   · 只调 `/order/202309/orders/search`（ON_HOLD、AWAITING_SHIPMENT 各一遍，近 lookback_days 天下单）+ 已登记单离开待发货后
//     `/order/202309/orders`（每 50 单 1 次）；店铺串行、每次调用间隔 ≥350ms，429/36009002/5xx 退避 1/2/4/8s。
//   · 不读 tts_orders；库内只存 engrave_followups（不存备注/留言原文，飞书表每轮从接口现取）。
//   · 关闭满 30 天删除。
// dry_run：只取数、只返回结果，不写库、不写飞书。
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  bjTime,
  closeReason,
  compareSheetRows,
  countLines,
  hoursSince,
  matchesRule,
  orderSkus,
  parseSkuText,
  SHEET_CLOSE,
  SHEET_OPTIONS,
  skuText,
  STATUS_CN,
  type CloseReason,
  type EngOrder,
} from "../../supabase/functions/_shared/engrave.ts";

export type EngSettings = {
  id: number;
  enabled: boolean;
  min_items: number;
  min_engraved: number;
  single_no_msg: boolean;
  lookback_days: number;
  shop_ids: string[];
  feishu_spreadsheet: string | null;
  feishu_sheet_id: string | null;
  last_run_at: string | null;
  last_ok_at: string | null;
  running_until: string | null;
};

export type ShopCred = {
  shop_id: string;
  shop_name: string | null;
  region: string | null;
  access_token: string;
  shop_cipher: string | null;
  app_key: string;
  app_secret: string;
};

type Row = {
  shop_id: string;
  order_id: string;
  region: string | null;
  shop_name: string | null;
  create_time: string | null;
  item_qty: number;
  engrave_qty: number;
  engrave_skus: string;
  order_status: string | null;
  status: "OPEN" | "CLOSED";
  close_reason: CloseReason | "不符合规则" | null;
  first_flagged_at: string;
  last_checked_at: string;
  closed_at: string | null;
  check_count: number;
  cs_status: string | null; // 上次读到的飞书「客服处理」值
  cs_changed_at: string | null; // 系统发现「客服处理」变化的时间 → 飞书「最近检查」列
};

type Order = EngOrder & { create_time?: number };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;

/** TikTok Shop 签名调用（GET/POST，签名含请求体） */
async function tts<T>(
  shop: ShopCred,
  method: "GET" | "POST",
  path: string,
  query: Record<string, string>,
  body?: unknown,
): Promise<{ code: number | null; message: string; data: T | null }> {
  const bodyText = body === undefined ? "" : JSON.stringify(body);
  for (let attempt = 1; attempt <= 5; attempt++) {
    const wait = 350 - (Date.now() - lastCall);
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    const q: Record<string, string> = { ...query, app_key: shop.app_key, timestamp: String(Math.floor(Date.now() / 1000)) };
    if (shop.shop_cipher) q.shop_cipher = shop.shop_cipher;
    let s = path;
    for (const k of Object.keys(q).filter((k) => k !== "sign" && k !== "access_token").sort()) s += k + q[k];
    s += bodyText;
    q.sign = createHmac("sha256", shop.app_secret).update(shop.app_secret + s + shop.app_secret).digest("hex");
    let status = 0;
    let j: { code?: number; message?: string; data?: T } = {};
    try {
      const res = await fetch(`https://open-api.tiktokglobalshop.com${path}?${new URLSearchParams(q)}`, {
        method,
        headers: { "content-type": "application/json", "x-tts-access-token": shop.access_token },
        body: method === "POST" ? bodyText : undefined,
        signal: AbortSignal.timeout(30_000),
      });
      status = res.status;
      j = (await res.json().catch(() => ({}))) as typeof j;
    } catch (e) {
      j = { message: String(e) };
    }
    const retry = status === 429 || j.code === 36009002 || status >= 500 || status === 0;
    if (retry && attempt < 5) {
      await sleep(1000 * 2 ** (attempt - 1));
      continue;
    }
    return { code: typeof j.code === "number" ? j.code : null, message: j.message ?? `HTTP ${status}`, data: (j.data ?? null) as T | null };
  }
  return { code: null, message: "重试用完", data: null };
}

async function searchUnshipped(shop: ShopCred, lookbackDays: number, errors: string[]): Promise<Order[]> {
  const out: Order[] = [];
  const ge = Math.floor(Date.now() / 1000) - lookbackDays * 86400;
  for (const order_status of ["ON_HOLD", "AWAITING_SHIPMENT"]) {
    let page_token = "";
    for (let page = 0; page < 50; page++) {
      const r = await tts<{ orders?: Order[]; next_page_token?: string }>(
        shop, "POST", "/order/202309/orders/search",
        { page_size: "100", sort_field: "create_time", sort_order: "ASC", ...(page_token ? { page_token } : {}) },
        { order_status, create_time_ge: ge },
      );
      if (r.code !== 0) {
        errors.push(`orders/search ${order_status}：${r.code ?? ""} ${r.message}`);
        break;
      }
      out.push(...(r.data?.orders ?? []));
      page_token = r.data?.next_page_token ?? "";
      if (!page_token) break;
    }
  }
  return out;
}

async function orderDetails(shop: ShopCred, ids: string[], errors: string[]): Promise<Map<string, Order>> {
  const m = new Map<string, Order>();
  for (let i = 0; i < ids.length; i += 50) {
    const r = await tts<{ orders?: Order[] }>(shop, "GET", "/order/202309/orders", { ids: ids.slice(i, i + 50).join(",") });
    if (r.code !== 0) {
      errors.push(`orders 详情：${r.code ?? ""} ${r.message}`);
      continue;
    }
    for (const o of r.data?.orders ?? []) m.set(String(o.id), o);
  }
  return m;
}

// ───────────── 飞书 ─────────────
const FS = "https://open.feishu.cn/open-apis";
async function feishuToken(): Promise<string> {
  const app_id = process.env.FEISHU_APP_ID, app_secret = process.env.FEISHU_APP_SECRET;
  if (!app_id || !app_secret) throw new Error("服务端未读到 FEISHU_APP_ID / FEISHU_APP_SECRET");
  const r = await fetch(`${FS}/auth/v3/tenant_access_token/internal`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ app_id, app_secret }),
  });
  const j = (await r.json()) as { code: number; msg: string; tenant_access_token?: string };
  if (j.code !== 0 || !j.tenant_access_token) throw new Error(`飞书 token：${j.code} ${j.msg}`);
  return j.tenant_access_token;
}
async function fs<T>(tok: string, method: string, path: string, body?: unknown): Promise<T> {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(FS + path, {
      method, headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${tok}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = (await r.json().catch(() => ({ code: -1, msg: `HTTP ${r.status}` }))) as { code: number; msg: string; data?: T };
    if (j.code === 90235 || r.status === 429) { await sleep(2000 * (i + 1)); continue; }
    if (j.code !== 0) throw new Error(`飞书 ${path.split("?")[0]}：${j.code} ${j.msg}`);
    return j.data as T;
  }
  throw new Error(`飞书 ${path}：限流重试用完`);
}

/** 表头（A–M 系统生成；N「客服处理」、O「客服记录」由客服填，整表重排时随订单号搬动）。负责人 2026-12-05：去掉店铺列（站点代码已区分，如 PH / PH2 / MX-AR）；
 *  「刻字SKU」改「订单SKU」= 全部 SKU，刻字的排前面并加粗标红；订单状态用中文。 */
export const SHEET_HEADER = ["订单号", "站点", "下单时间(北京)", "总件数", "刻字件数", "订单SKU", "订单状态",
  "下单至今/至备注(时)", "商家备注", "客户留言", "系统状态", "首次登记", "最近检查", "客服处理", "客服记录"];
const COL_RESOLVED = 13; // N「客服处理」（0 起）

type Cell = string | number | { type: "text"; text: string; segmentStyle?: { style: { bold?: boolean; foreColor?: string } } }[];
/** 订单 SKU 富文本：刻字段加粗标红；无订单原文时用库内文本 */
function skuCell(o: Order | null, fallback: string): Cell {
  if (!o) return fallback;
  const list = orderSkus(o);
  if (!list.length) return fallback;
  return list.map((x, i) => ({
    type: "text" as const,
    text: (i ? ", " : "") + skuText(x),
    segmentStyle: { style: x.eng ? { bold: true, foreColor: "#D83931" } : { bold: false } },
  }));
}

type SheetLine = { row: Row; order: Order | null; noteAtMs: number };

function sheetValues(x: SheetLine): Cell[] {
  const r = x.row, o = x.order;
  const createSec = r.create_time ? Math.floor(Date.parse(r.create_time) / 1000) : null;
  const until = r.status === "CLOSED" && r.closed_at ? Date.parse(r.closed_at) : x.noteAtMs;
  return [
    r.order_id, r.region ?? "", bjTime(createSec), r.item_qty, r.engrave_qty, skuCell(o, r.engrave_skus),
    STATUS_CN[r.order_status ?? ""] ?? (r.order_status ?? ""), hoursSince(createSec, until) ?? "", (o?.seller_note ?? "").slice(0, 500), (o?.buyer_message ?? "").slice(0, 500),
    r.status === "OPEN" ? "跟进中" : (r.close_reason ?? "已关闭"), bjTime(Math.floor(Date.parse(r.first_flagged_at) / 1000)),
    r.cs_changed_at ? bjTime(Math.floor(Date.parse(r.cs_changed_at) / 1000)) : "",
  ];
}

const NCOL = SHEET_HEADER.length; // A–O 15 列
const colName = (i: number) => String.fromCharCode(65 + i);

/** 读表：数据行（A–O，表头除外）、订单号 → 「客服处理」当前值 */
async function readSheet(tok: string, ss: string, sid: string) {
  const q = await fs<{ sheets: { sheet_id: string; grid_properties?: { row_count?: number } }[] }>(tok, "GET", `/sheets/v3/spreadsheets/${ss}/sheets/query`);
  const meta = q.sheets.find((x) => x.sheet_id === sid);
  if (!meta) throw new Error(`飞书表里没有 sheet ${sid}`);
  const n = Math.max(meta.grid_properties?.row_count ?? 1, 1);
  const d = await fs<{ valueRange: { values: (string | number | null)[][] } }>(
    tok, "GET", `/sheets/v2/spreadsheets/${ss}/values/${encodeURIComponent(`${sid}!A1:${colName(NCOL - 1)}${n}`)}?valueRenderOption=ToString`,
  );
  const body: Cell[][] = [];
  const csOf = new Map<string, string>(); // 订单号 → 「客服处理」当前值
  (d.valueRange.values ?? []).slice(1).forEach((v) => {
    const r = Array.from({ length: NCOL }, (_, i) => (v?.[i] ?? "") as Cell);
    if (!r.some((c) => c !== "")) return; // 空行丢掉，重排时自然压实
    body.push(r);
    const id = String(r[0]).trim();
    const cs = String(r[COL_RESOLVED] ?? "").trim();
    if (id && cs) csOf.set(id, cs);
  });
  return { body, csOf, gridRows: n };
}

/** 订单SKU 单元格：已是富文本就原样；纯文本（读表得到的）按 SKU 还原加粗标红 */
function richSku(c: Cell): Cell {
  if (Array.isArray(c) || typeof c !== "string" || !c) return c;
  return parseSkuText(c).map((x, i) => ({
    type: "text" as const, text: (i ? ", " : "") + skuText(x),
    segmentStyle: { style: x.eng ? { bold: true, foreColor: "#D83931" } : { bold: false } },
  }));
}

type FilterInfo = { range: string; filter_infos: { col: string; conditions: { filter_type: string; compare_type?: string; expected: string[] }[] }[] };

/** 整表重写（负责人 2026-12-15）：合并本轮变化 → 按 compareSheetRows 排序 → 覆盖 A2:O；
 *  原有筛选按同样条件、扩到最新行数重新建（= 重新筛选）。N「客服处理」、O「客服记录」写前再读一次，跟着订单号走。 */
async function writeSheet(tok: string, ss: string, sid: string, lines: SheetLine[], first: { body: Cell[][]; gridRows: number }) {
  const byId = new Map<string, Cell[]>();
  const noId: Cell[][] = [];
  for (const r of first.body) {
    const id = String(r[0]).trim();
    if (id && !byId.has(id)) byId.set(id, r); else noId.push(r);
  }
  let appended = 0;
  for (const x of lines) {
    const prev = byId.get(x.row.order_id);
    const sys = sheetValues(x);
    if (!prev) appended++;
    byId.set(x.row.order_id, [...sys, prev?.[COL_RESOLVED] ?? "", prev?.[COL_RESOLVED + 1] ?? ""]);
  }
  // 写前再读 N/O，减少覆盖客服刚填内容的窗口
  const latest = await readSheet(tok, ss, sid);
  for (const r of latest.body) {
    const cur = byId.get(String(r[0]).trim());
    if (cur) { cur[COL_RESOLVED] = r[COL_RESOLVED]; cur[COL_RESOLVED + 1] = r[COL_RESOLVED + 1]; }
  }
  const rows = [...byId.values()].sort(compareSheetRows).concat(noId).map((r) => { const c = [...r]; c[5] = richSku(c[5]); return c; });
  const lastRow = rows.length + 1;
  const oldLast = Math.max(first.body.length, latest.body.length) + 1;
  const endRow = Math.max(lastRow, oldLast); // 行数变少时把多出的旧行清空
  const grid = Math.max(first.gridRows, latest.gridRows);
  if (endRow > grid) {
    await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/dimension_range`, { dimension: { sheetId: sid, majorDimension: "ROWS", length: endRow - grid } });
  }
  const blank = Array.from({ length: NCOL }, () => "" as Cell);
  const all = rows.concat(Array.from({ length: endRow - lastRow }, () => blank));
  await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/values_batch_update`, { valueRanges: [{ range: `${sid}!A1:${colName(NCOL - 1)}1`, values: [SHEET_HEADER] }] });
  for (let i = 0; i < all.length; i += 1000) {
    const part = all.slice(i, i + 1000);
    await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/values_batch_update`, {
      valueRanges: [{ range: `${sid}!A${i + 2}:${colName(NCOL - 1)}${i + 1 + part.length}`, values: part }],
    });
  }
  // 「客服处理」下拉覆盖全部数据行（重复设置会覆盖，不报错，2026-12-15 实测）
  if (rows.length) {
    await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/dataValidation`, {
      range: `${sid}!N2:N${lastRow}`, dataValidationType: "list",
      dataValidation: { conditionValues: SHEET_OPTIONS, options: { highlightValidData: true, colors: SHEET_OPTIONS.map((x) => ((SHEET_CLOSE as readonly string[]).includes(x) ? "#2EA121" : "#F5A623")) } },
    }).catch(() => undefined);
  }
  // 重新筛选：保留现有条件，范围扩到最新行；没有筛选就不建
  let refiltered = false;
  const f = await fs<{ sheet_filter_info?: FilterInfo }>(tok, "GET", `/sheets/v3/spreadsheets/${ss}/sheets/${sid}/filter`).catch(() => ({} as { sheet_filter_info?: FilterInfo }));
  const info = f.sheet_filter_info;
  if (info?.range) {
    const m = info.range.match(/!([A-Z]+)\d+:([A-Z]+)\d+$/);
    const range = `${sid}!${m?.[1] ?? "A"}1:${m?.[2] ?? colName(NCOL - 1)}${lastRow}`;
    const conds = (info.filter_infos ?? []).filter((x) => x.conditions?.length);
    await fs(tok, "DELETE", `/sheets/v3/spreadsheets/${ss}/sheets/${sid}/filter`);
    if (conds.length) {
      await fs(tok, "POST", `/sheets/v3/spreadsheets/${ss}/sheets/${sid}/filter`, { range, col: conds[0].col, condition: conds[0].conditions[0] });
      for (const c of conds.slice(1)) await fs(tok, "PUT", `/sheets/v3/spreadsheets/${ss}/sheets/${sid}/filter`, { col: c.col, condition: c.conditions[0] });
    } else {
      await fs(tok, "POST", `/sheets/v3/spreadsheets/${ss}/sheets/${sid}/filter`, { range });
    }
    refiltered = true;
  }
  return { updated: lines.length - appended, appended, total: rows.length, refiltered };
}

// ───────────── 主流程 ─────────────
export type RunReport = {
  dry_run: boolean;
  shops: { shop: string; unshipped: number; matched: number; new: number; closed: Record<string, number>; open: number; errors: string[] }[];
  sheet?: { updated: number; appended: number; total: number; refiltered: boolean; closed_by_cs: number } | { error: string };
  candidates?: { shop: string; order_id: string; create_bj: string; status: string | null; items: number; engraved: number; skus: string; seller_note: string; buyer_message: string; hours: number | null }[];
  problems: string[];
};

export async function loadSettings(db: SupabaseClient): Promise<EngSettings> {
  const { data, error } = await db.from("engrave_followup_settings").select("*").eq("id", 1).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("engrave_followup_settings 无配置行（migration 未执行？）");
  return data as EngSettings;
}

export async function loadShops(db: SupabaseClient, ids: string[]): Promise<ShopCred[]> {
  const [{ data: shops, error: e1 }, { data: apps, error: e2 }, { data: sites }] = await Promise.all([
    db.from("tts_shops").select("shop_id,shop_name,region,access_token,shop_cipher,app_code").in("shop_id", ids),
    db.from("tts_apps").select("code,app_key,app_secret"),
    db.from("advertiser_countries").select("country,shop_id").in("shop_id", ids),
  ]);
  if (e1 || e2) throw new Error((e1 ?? e2)!.message);
  // 站点代码（PH / PH2 / PHL / MX-AR …）取 advertiser_countries；查不到退回 tts_shops.region
  const siteBy = new Map<string, string>();
  for (const a of (sites ?? []) as { country: string; shop_id: string }[]) if (!siteBy.has(String(a.shop_id))) siteBy.set(String(a.shop_id), a.country);
  const appBy = new Map(((apps ?? []) as { code: string; app_key: string; app_secret: string }[]).map((a) => [a.code, a]));
  return ((shops ?? []) as (Omit<ShopCred, "app_key" | "app_secret"> & { app_code: string })[])
    .map((s) => ({ ...s, shop_id: String(s.shop_id), region: siteBy.get(String(s.shop_id)) ?? s.region, app_key: appBy.get(s.app_code)?.app_key ?? "", app_secret: appBy.get(s.app_code)?.app_secret ?? "" }))
    .sort((a, b) => ids.indexOf(a.shop_id) - ids.indexOf(b.shop_id));
}

export async function runEngraveFollowup(
  db: SupabaseClient,
  opts: { dryRun: boolean; shopIds?: string[]; settings: EngSettings },
): Promise<RunReport> {
  const st = opts.settings;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const report: RunReport = { dry_run: opts.dryRun, shops: [], problems: [], candidates: opts.dryRun ? [] : undefined };
  const shopIds = opts.shopIds?.length ? opts.shopIds : st.shop_ids;
  const shops = await loadShops(db, shopIds);
  for (const id of shopIds) if (!shops.some((s) => s.shop_id === id)) report.problems.push(`店铺 ${id} 不在 tts_shops`);

  // 飞书「已解决」（dry_run 也读，便于核对；读失败不影响取数）
  let sheet: Awaited<ReturnType<typeof readSheet>> | null = null;
  let tok = "";
  if (st.feishu_spreadsheet && st.feishu_sheet_id) {
    try {
      tok = await feishuToken();
      sheet = await readSheet(tok, st.feishu_spreadsheet, st.feishu_sheet_id);
    } catch (e) {
      report.problems.push(`读飞书表失败：${(e as Error).message}`);
    }
  }

  const { data: openData, error: openErr } = await db.from("engrave_followups").select("*").eq("status", "OPEN").in("shop_id", shopIds);
  if (openErr) throw new Error(openErr.message);
  const openBy = new Map(((openData ?? []) as Row[]).map((r) => [`${r.shop_id}|${r.order_id}`, r]));

  const lines: SheetLine[] = [];
  const upserts: Row[] = [];
  for (const shop of shops) {
    const label = `${shop.region ?? ""} ${shop.shop_name ?? shop.shop_id}`;
    const errors: string[] = [];
    const closed: Record<string, number> = {};
    let fresh = 0, matched = 0;
    if (!shop.app_key || !shop.app_secret || !shop.access_token) {
      report.problems.push(`${label}：缺应用凭据或 token`);
      continue;
    }
    const orders = await searchUnshipped(shop, st.lookback_days, errors);
    const seen = new Map<string, Order>();
    for (const o of orders) seen.set(String(o.id), o);
    // 已登记、本轮不在待发货列表里的 → 查详情拿最终状态
    const gone = [...openBy.values()].filter((r) => r.shop_id === shop.shop_id && !seen.has(r.order_id)).map((r) => r.order_id);
    const detail = gone.length && !errors.length ? await orderDetails(shop, gone, errors) : new Map<string, Order>();

    const handle = (orderId: string, o: Order | null) => {
      const key = `${shop.shop_id}|${orderId}`;
      const prev = openBy.get(key);
      const c = o ? countLines(o) : null;
      const cs = sheet?.csOf.get(orderId) ?? "";
      const reason = closeReason(o, cs);
      // 客服处理列变了（含首次填写）→ 记变化时间，写到飞书「最近检查」；读表失败时沿用上次
      const csChanged = !!sheet && (prev?.cs_status ?? "") !== cs;
      if (!prev && reason) return; // 首次见到就已有备注 / 已解决 → 不登记
      const row: Row = {
        shop_id: shop.shop_id, order_id: orderId, region: shop.region, shop_name: shop.shop_name,
        create_time: o?.create_time ? new Date(o.create_time * 1000).toISOString() : (prev?.create_time ?? null),
        item_qty: c?.items ?? prev?.item_qty ?? 0, engrave_qty: c?.engraved ?? prev?.engrave_qty ?? 0,
        engrave_skus: o ? orderSkus(o).map(skuText).join(", ") : (prev?.engrave_skus ?? ""), order_status: o?.status ?? prev?.order_status ?? null,
        status: reason ? "CLOSED" : "OPEN", close_reason: reason,
        first_flagged_at: prev?.first_flagged_at ?? nowIso, last_checked_at: nowIso, closed_at: reason ? nowIso : null,
        check_count: (prev?.check_count ?? 0) + 1,
        cs_status: sheet ? cs || null : (prev?.cs_status ?? null),
        cs_changed_at: csChanged && prev ? nowIso : (prev?.cs_changed_at ?? null),
      };
      if (!prev) fresh++;
      if (reason) closed[reason] = (closed[reason] ?? 0) + 1;
      upserts.push(row);
      lines.push({ row, order: o, noteAtMs: nowMs });
      if (report.candidates) {
        report.candidates.push({
          shop: label, order_id: orderId, create_bj: bjTime(o?.create_time), status: o?.status ?? null,
          items: row.item_qty, engraved: row.engrave_qty, skus: row.engrave_skus,
          seller_note: o?.seller_note ?? "", buyer_message: (o?.buyer_message ?? "").slice(0, 200),
          hours: hoursSince(o?.create_time, nowMs),
        });
      }
    };
    for (const [id, o] of seen) {
      if (!matchesRule(o, { minItems: st.min_items, minEngraved: st.min_engraved ?? 2, singleNoMsg: st.single_no_msg ?? true })) {
        // 已登记但不再符合规则（部分取消 / 规则调整）→ 关闭
        const prev = openBy.get(`${shop.shop_id}|${id}`);
        if (prev) {
          const row: Row = { ...prev, order_status: o.status ?? prev.order_status, status: "CLOSED", close_reason: "不符合规则", last_checked_at: nowIso, closed_at: nowIso, check_count: prev.check_count + 1 };
          upserts.push(row);
          lines.push({ row, order: o, noteAtMs: nowMs });
          closed["不符合规则"] = (closed["不符合规则"] ?? 0) + 1;
        }
        continue;
      }
      matched++;
      handle(id, o);
    }
    if (!errors.length) for (const id of gone) handle(id, detail.get(id) ?? null);
    const stillOpen = upserts.filter((r) => r.shop_id === shop.shop_id && r.status === "OPEN").length;
    report.shops.push({ shop: label, unshipped: seen.size, matched, new: fresh, closed, open: stillOpen, errors });
    for (const e of errors) report.problems.push(`${label}：${e}`);
  }

  if (opts.dryRun) return report;

  // 写库（每店一批 upsert）+ 清理关闭满 30 天
  for (let i = 0; i < upserts.length; i += 500) {
    const { error } = await db.from("engrave_followups").upsert(upserts.slice(i, i + 500), { onConflict: "shop_id,order_id" });
    if (error) report.problems.push(`写库失败：${error.message}`);
  }
  const cutoff = new Date(nowMs - 30 * 86400_000).toISOString();
  const { error: delErr } = await db.from("engrave_followups").delete().eq("status", "CLOSED").lt("closed_at", cutoff);
  if (delErr) report.problems.push(`清理失败：${delErr.message}`);

  // 写飞书
  if (st.feishu_spreadsheet && st.feishu_sheet_id && sheet && tok) {
    try {
      const w = await writeSheet(tok, st.feishu_spreadsheet, st.feishu_sheet_id, lines, sheet);
      report.sheet = { ...w, closed_by_cs: upserts.filter((x) => (SHEET_CLOSE as readonly string[]).includes(x.close_reason ?? "")).length };
    } catch (e) {
      report.sheet = { error: (e as Error).message };
      report.problems.push(`写飞书表失败：${(e as Error).message}`);
    }
  } else if (!st.feishu_spreadsheet) {
    report.problems.push("未配置飞书表（engrave_followup_settings.feishu_spreadsheet）");
  }
  return report;
}
