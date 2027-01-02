// 达人出单 · 月度视图 / 混剪登记 / 自然广告拆分 服务端（migration 20270102180000；口径 docs/CREATOR_ORDERS_PLAN.md §12）。
// 飞书「素材表现表」只读：管理员点「导入飞书历史」时分步读取，不回写。
import type { SupabaseClient } from "@supabase/supabase-js";
import { feishuToken, fs } from "./sample-digest-sheet.server";
import { accountSite, parseMixCell } from "./mat";
import { SITE_ORDER } from "./sites";

const SHEET = "OL8Ssne1khx3Byt2AGrcjEp4nYf";
const MAIN = "kyxmnw"; // 明细
const EXTRA = "XK88eg"; // 「没有找到VID的这里登记一下」
const CHUNK = 4000;
const FIRST_MONTH = 202601; // 更早由飞书导入
const HEAD = ["站点", "商品 ID", "TikTok 账号", "视频 ID", "发布时间", "月份", "SKU", "SKU订单数", "成本", "ROI", "CTR", "CVR", "总收入", "商品广告曝光数", "商品广告点击数", "混剪账号", "混剪人员"];

async function rpc<T>(db: SupabaseClient, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    if (/PGRST202|schema cache|does not exist|Could not find/i.test(error.message)) throw new Error("数据表还没建：先执行 20270102180000_mat_month.sql");
    throw new Error(error.message);
  }
  return data as T;
}

/** 登录人：站长 / 管理员 power=true（口令已由 checkCoPasscode 校验过）；Root 无账号行 → power */
export async function whoami(db: SupabaseClient, request: Request): Promise<{ name: string; power: boolean }> {
  let name = (request.headers.get("x-admin-name") ?? "").trim();
  try { name = decodeURIComponent(name); } catch { /* 原样 */ }
  const got = (request.headers.get("x-admin-passcode") ?? "").trim();
  if (process.env.ADMIN_PASSCODE && got === process.env.ADMIN_PASSCODE) return { name: name || "管理员", power: true };
  const { data } = await db.from("app_accounts").select("is_admin,tab_permissions").eq("name", name).maybeSingle();
  const tabs = Array.isArray(data?.tab_permissions) ? (data.tab_permissions as string[]) : [];
  return { name, power: !!data?.is_admin || tabs.includes("site-lead") };
}

/** 商品 → 货号（SKU匹配表第一行）覆盖原「出现最多」的货号；表未建时保持原值 */
export async function applySku(db: SupabaseClient, rows: { spu: string; sku: string }[]) {
  const ids = [...new Set(rows.map((r) => r.spu))].filter((s) => /^\d+$/.test(s));
  if (!ids.length) return;
  const { data, error } = await db.rpc("mat_pid_map", { p_spus: ids });
  if (error) return;
  const m = data as Record<string, string>;
  for (const r of rows) r.sku = m[r.spu] ?? r.sku;
}

const str = (x: unknown, n = 80) => String(x ?? "").trim().slice(0, n);
const month = (x: unknown) => {
  const n = Number(x);
  if (!Number.isInteger(n) || n < 202501 || n > 209912 || n % 100 < 1 || n % 100 > 12) throw new Error("月份格式应为 YYYYMM");
  return n;
};
const site = (x: unknown) => ((SITE_ORDER as readonly string[]).includes(String(x)) ? String(x) : "");

export function monthQuery(db: SupabaseClient, b: Record<string, unknown>) {
  const sites = (Array.isArray(b.sites) ? b.sites : []).map(site).filter(Boolean);
  return rpc<unknown>(db, "mat_month_query", {
    p_dim: ["C", "M", "S"].includes(String(b.dim)) ? b.dim : "M",
    p_met: ["o", "g", "c", "r"].includes(String(b.met)) ? b.met : "o",
    p_from: month(b.from), p_to: month(b.to),
    p_countries: sites.length ? sites : null,
    p_q: str(b.q), p_mix: b.mix === "0" || b.mix === "1" ? b.mix : "", p_mix_site: site(b.mixSite), p_sku: str(b.sku, 60),
    p_sort: Number(b.sort) ? month(b.sort) : 0, p_dir: b.dir === "asc" ? "asc" : "desc",
    p_offset: Math.max(0, Math.round(Number(b.offset) || 0)), p_limit: Math.min(10_000, Math.max(1, Math.round(Number(b.limit) || 15))),
  });
}
export const split = (db: SupabaseClient, start: string, end: string) => rpc<unknown>(db, "mat_split", { p_start: start, p_end: end });
export const specs = (db: SupabaseClient, country: string, sku: string, start: string, end: string) =>
  rpc<unknown>(db, "mat_specs", { p_country: country, p_sku: sku, p_start: start, p_end: end });

export const posted = (db: SupabaseClient, vids: unknown) =>
  rpc<unknown>(db, "mat_posted", { p_vids: (Array.isArray(vids) ? vids : []).map(String).filter((v) => /^\d{6,19}$/.test(v)).slice(0, 50_000) });

// ───────── 混剪登记 ─────────
export async function mixList(db: SupabaseClient, me: { name: string; power: boolean }) {
  const [rows, own] = await Promise.all([
    rpc<[number, string, string, string, string | null, string | null, string | null, string][]>(db, "mat_mix_list"),
    db.from("co_own_accounts").select("country,handle,code"),
  ]);
  const acc = new Map<string, [string, string]>();
  const add = (s: string, a: string | null) => { if (a) acc.set(`${s}|${a.toLowerCase()}`, [s, a]); };
  for (const r of rows) add(r[2], r[3]);
  for (const r of own.data ?? []) if (!/已封/.test(r.code ?? "")) add(r.country, String(r.handle ?? "").replace(/^@+/, "").trim());
  return { rows, accounts: [...acc.values()], me };
}
export async function mixAdd(db: SupabaseClient, me: { name: string }, b: Record<string, unknown>) {
  const vid = str(b.vid), s = site(b.site), account = str(b.account, 60).replace(/^@+/, ""), out = str(b.out_vid, 25);
  if (!/^\d{6,19}$/.test(vid) || !s || !account) throw new Error("缺 VID / 国家 / 账号");
  if (out && !/^\d{6,19}$/.test(out)) throw new Error("成片 VID 只能是数字");
  const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const row = { person: me.name, mixed_on: day, out_vid: out || null, created_by: me.name, created_at: new Date().toISOString(), deleted_at: null, deleted_by: null };
  const { error } = await db.from("mat_mix").insert({ vid, site: s, account, ...row });
  if (!error) return { ok: true };
  if (error.code !== "23505") throw new Error(error.message);
  // 删过的同一条：重新启用；没删的：已登记
  const { data, error: e2 } = await db.from("mat_mix").update(row).eq("vid", vid).eq("site", s).eq("account", account).not("deleted_at", "is", null).select("id");
  if (e2) throw new Error(e2.message);
  if (!data?.length) throw new Error(`${s} ${account} 已登记过`);
  return { ok: true };
}
export async function mixDelete(db: SupabaseClient, me: { name: string; power: boolean }, id: number) {
  const { data, error } = await db.from("mat_mix").select("created_by,person").eq("id", id).is("deleted_at", null).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("这条登记已删除");
  if (!me.power && data.created_by !== me.name && data.person !== me.name) throw new Error("只能删除自己登记的");
  const { error: e } = await db.from("mat_mix").update({ deleted_at: new Date().toISOString(), deleted_by: me.name }).eq("id", id);
  if (e) throw new Error(e.message);
  return { ok: true };
}

// ───────── 导入 ─────────
const cell = (v: unknown): string =>
  Array.isArray(v) ? v.map(cell).join("") : v && typeof v === "object" ? String((v as { text?: unknown }).text ?? "") : v == null ? "" : String(v).trim();

async function readRange(tok: string, sid: string, a1: string): Promise<unknown[][]> {
  const d = await fs<{ valueRange: { values: unknown[][] | null } }>(tok, "GET", `/sheets/v2/spreadsheets/${SHEET}/values/${encodeURIComponent(`${sid}!${a1}`)}`);
  return d.valueRange.values ?? [];
}

/** 混剪账号 / 人员单元格 → 登记行（日期飞书没有，留空）；已有的（含网页上删掉的）不覆盖 */
async function saveMix(db: SupabaseClient, rows: unknown[][]) {
  const out = new Map<string, Record<string, unknown>>();
  const bad = new Set<string>();
  for (const r of rows) {
    const vid = cell(r[3]);
    if (!/^\d{6,19}$/.test(vid)) continue;
    for (const a of parseMixCell(cell(r[15]))) {
      const s = accountSite(a);
      if (!s) { bad.add(a); continue; }
      out.set(`${vid}|${a}`, { vid, site: s, account: a.slice(s.length + 1), person: cell(r[16]) || null, created_by: "飞书" });
    }
  }
  if (out.size) {
    const { error } = await db.from("mat_mix").upsert([...out.values()], { onConflict: "vid,site,account", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  return { mix: out.size, bad: [...bad] };
}

/**
 * 分步导入，页面按 next 续跑：① 2026-01 至今逐月汇总 ② 飞书明细每批 4000 行（2025 年订单 + 达人名 + 混剪）③ 补登记 sheet + 达人归并。
 * 中途失败必须从头再来（2025 年按批累加）。
 */
export async function importStep(db: SupabaseClient, cursor: number): Promise<{ next: number | null; total: number; label: string; bad: string[] }> {
  const now = new Date(Date.now() + 8 * 3600_000);
  const end = now.getUTCFullYear() * 100 + now.getUTCMonth() + 1;
  const months: number[] = [];
  for (let m = FIRST_MONTH; m <= end; m = m % 100 === 12 ? m + 89 : m + 1) months.push(m);
  const tok = await feishuToken();
  const meta = await fs<{ sheets: { sheet_id: string; grid_properties?: { row_count?: number } }[] }>(tok, "GET", `/sheets/v3/spreadsheets/${SHEET}/sheets/query`);
  const count = (id: string) => meta.sheets.find((x) => x.sheet_id === id)?.grid_properties?.row_count ?? 0;
  const chunks = Math.max(1, Math.ceil((count(MAIN) - 2) / CHUNK));
  const total = months.length + chunks + 1;

  if (cursor < months.length) {
    if (cursor === 0) {
      const head = (await readRange(tok, MAIN, "A2:Q2"))[0]?.map(cell) ?? [];
      const diff = HEAD.filter((h, i) => h !== head[i]);
      if (diff.length) throw new Error(`飞书表头变了，未导入：缺 ${diff.join("、")}`);
      await rpc(db, "mat_pid_refresh");
    }
    await rpc(db, "mat_refresh", { p_month: months[cursor] });
    return { next: cursor + 1, total, label: `汇总 ${months[cursor]}`, bad: [] };
  }
  const i = cursor - months.length;
  if (i < chunks) {
    const from = 3 + i * CHUNK;
    const rows = (await readRange(tok, MAIN, `A${from}:Q${Math.min(from + CHUNK - 1, count(MAIN))}`)).filter((r) => /^\d{6,19}$/.test(cell(r?.[3])));
    const cents = (v: unknown) => Math.round((Number(cell(v)) || 0) * 100);
    const p = rows.map((r) => [cell(r[0]), /^\d{1,19}$/.test(cell(r[1])) ? cell(r[1]) : "0", cell(r[2]), cell(r[3]), cell(r[4]), Number(cell(r[5])), cell(r[6]), Math.round(Number(cell(r[7])) || 0), cents(r[8]), cents(r[12])]);
    const badMonth = p.find((x) => !/^20\d{4}$/.test(String(x[5])));
    if (badMonth) throw new Error(`飞书第 ${from} 行起有月份不是 YYYYMM：VID ${badMonth[3]}`);
    await rpc(db, "mat_import_rows", { p, p_first: i === 0 });
    const m = await saveMix(db, rows);
    return { next: cursor + 1, total, label: `飞书第 ${from} 行起`, bad: m.bad };
  }
  const m = count(EXTRA) > 1 ? await saveMix(db, await readRange(tok, EXTRA, `A2:Q${count(EXTRA)}`)) : { bad: [] };
  await rpc(db, "mat_ck_refresh");
  return { next: null, total, label: "完成", bad: m.bad };
}
