// 投放分析服务端：读 ad_analysis（库内缓存）、账号门槛、需要授权素材写飞书。
import type { SupabaseClient } from "@supabase/supabase-js";
import { attributeOwners } from "@/lib/attribution-owner.server";
import { cleanLimits, DEFAULT_LIMITS, matchMat, unpack, type Mat, type Raw } from "@/lib/ad-analysis";
import { AUTH_SHEET, planAuthSheet, type AuthPlan } from "@/lib/auth-sheet";
import { sgDate } from "@/lib/creator-orders.server";
import { deliveryLabel } from "@/lib/delivery-status";
import { feishuToken, fs } from "@/lib/sample-digest-sheet.server";

/** 整页数据的 JSON 文本（直接转给页面，不在服务端解析，省 CPU） */
export async function analysisText(db: SupabaseClient, start: string, end: string): Promise<string> {
  const { data, error } = await db.rpc("ad_analysis", { p_start: start, p_end: end });
  if (error) throw new Error(/ad_analysis/.test(error.message) && /schema cache|does not exist/i.test(error.message) ? "数据库还没执行 20270102140000_ad_analysis.sql" : error.message);
  return String(data);
}

export async function readPrefs(db: SupabaseClient, name: string): Promise<{ limits: unknown }> {
  const { data, error } = await db.from("ad_prefs").select("prefs").eq("account_name", name).maybeSingle();
  if (error) { console.warn("[ad-analysis] prefs", error.message); return { limits: null }; }
  return { limits: (data?.prefs as { limits?: unknown } | undefined)?.limits ?? null };
}
export async function savePrefs(db: SupabaseClient, name: string, limits: unknown) {
  const { error } = await db.from("ad_prefs").upsert({ account_name: name, prefs: { limits: cleanLimits(limits) }, updated_at: new Date().toISOString() }, { onConflict: "account_name" });
  if (error) throw new Error(error.message);
}

/** 负责人：先按 GMV 归因判（与达人出单「归属同事」同口径）；判不出的写该站点当前负责人（多人用「、」隔开） */
async function ownersOf(db: SupabaseClient, items: Mat[], today: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const at = await attributeOwners(db, items.map((m) => ({ key: m.vid, site: m.site, vid: m.vid, handle: m.handle, nick: m.nick })), today.slice(0, 7));
  const { data, error } = await db.from("staff_site_permissions").select("staff_name,country,start_date,end_date");
  if (error) throw new Error(`读站点负责人：${error.message}`);
  const duty = new Map<string, string[]>();
  for (const r of (data ?? []) as { staff_name: string; country: string; start_date: string | null; end_date: string | null }[]) {
    if ((r.start_date && r.start_date > today) || (r.end_date && r.end_date < today)) continue;
    const a = duty.get(r.country) ?? duty.set(r.country, []).get(r.country)!;
    if (!a.includes(r.staff_name)) a.push(r.staff_name);
  }
  for (const m of items) out.set(m.vid, at.get(m.vid)?.staff || (duty.get(m.site) ?? []).join("、"));
  return out;
}

export type AuthSyncResult = { found: number; appended: number; updated: number; skipped: number; plan?: AuthPlan };
/** 近 7 天（到昨天）需要授权的素材写飞书；dry = 只算不写 */
export async function syncAuthSheet(db: SupabaseClient, dry = false): Promise<AuthSyncResult> {
  const today = sgDate(0);
  const data = unpack(JSON.parse(await analysisText(db, sgDate(-7), sgDate(-1))) as Raw);
  const items = data.mats.filter((m) => matchMat("auth", m, DEFAULT_LIMITS));
  const owners = items.length ? await ownersOf(db, items, today) : new Map<string, string>();

  const tok = await feishuToken();
  const { token: ss, id: sid } = AUTH_SHEET;
  const meta = (await fs<{ sheets: { sheet_id: string; grid_properties?: { row_count?: number } }[] }>(tok, "GET", `/sheets/v3/spreadsheets/${ss}/sheets/query`)).sheets.find((x) => x.sheet_id === sid);
  if (!meta) throw new Error(`飞书表里没有 sheet ${sid}`);
  const rows = meta.grid_properties?.row_count ?? 1;
  const values = (await fs<{ valueRange: { values: unknown[][] | null } }>(tok, "GET", `/sheets/v2/spreadsheets/${ss}/values/${encodeURIComponent(`${sid}!A1:L${rows}`)}?valueRenderOption=ToString`)).valueRange.values ?? [];

  const vids = [...new Set(values.slice(1).map((r) => String(r?.[3] ?? "").trim()).filter((v) => /^\d{6,25}$/.test(v)))];
  const latest = new Map<string, string>();
  const since = new Date(Date.now() - 7 * 86400_000).toISOString();
  for (let i = 0; i < vids.length; i += 200) {
    const { data: st, error } = await db.from("co_vid_status").select("vid::text,status,updated_at").in("vid", vids.slice(i, i + 200)).gte("updated_at", since).order("updated_at", { ascending: true });
    if (error) throw new Error(`读投放状态：${error.message}`);
    for (const r of (st ?? []) as unknown as { vid: string; status: string }[]) latest.set(String(r.vid), deliveryLabel(r.status));
  }

  const plan = planAuthSheet(values, items, owners, latest, today);
  const res: AuthSyncResult = { found: items.length, appended: plan.append.length, updated: plan.updates.length, skipped: plan.skipped };
  if (dry) return { ...res, plan };

  if (plan.append.length) {
    const end = plan.at + plan.append.length - 1;
    // 在末尾插行并继承上一行格式（国家 / 负责人 / 进度的下拉）
    if (end > rows) await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/insert_dimension_range`, { dimension: { sheetId: sid, majorDimension: "ROWS", startIndex: rows, endIndex: end }, inheritStyle: "BEFORE" });
    await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/values_batch_update`, { valueRanges: [{ range: `${sid}!A${plan.at}:J${end}`, values: plan.append }] });
    for (const c of ["F", "J"]) await fs(tok, "PUT", `/sheets/v2/spreadsheets/${ss}/style`, { appendStyle: { range: `${sid}!${c}${plan.at}:${c}${end}`, style: { formatter: "yyyy/MM/dd" } } });
  }
  for (let i = 0; i < plan.updates.length; i += 80)
    await fs(tok, "POST", `/sheets/v2/spreadsheets/${ss}/values_batch_update`, { valueRanges: plan.updates.slice(i, i + 80).map((u) => ({ range: `${sid}!G${u.row}:G${u.row}`, values: [[u.status]] })) });
  return res;
}
