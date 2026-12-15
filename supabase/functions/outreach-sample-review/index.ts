// 批样通过 + 登记到飞书建联表（1215.629，负责人 12-15 要求）。仅管理员（与申样审核读取 tts-export kind=samples 一致）。
// Body: { action, ... }
//   staff   { shop_id }  → { site, bds: [BD 姓名], site_owners: [当前负责该站点的 BD] }（「登记到」下拉 + 默认值）
//   approve { shop_id, staff, items: RegisterItem[] }（每条 = 一张申样单 = 建联表一行）
//     ① 逐条调 TikTok Review a Sample Application（review_result=APPROVE，写接口，超时不重试）
//     ② 通过的按 _shared/sampleRegister.ts 写进「建联-{staff}」表最后数据行之后（预留行用完则补行并平移复制公式）
//     → { results: [{ application_id, ok, error?, row? }], sheet, register_error? }
//   飞书写失败不回滚批样（已通过的申样无法撤回），返回 register_error，页面提示手动登记。
import { corsHeaders, getSpreadsheetToken, getTenantAccessToken, listSheets, readRange, writeValues } from "../_shared/feishu.ts";
import { admin, requireAdmin } from "../_shared/auth.ts";
import { ttsCall } from "../_shared/tts.ts";
import { isAuthOnlyStaff } from "../_shared/authOnly.ts";
import { loadSheetConfig, makeOptionalResolver, staffSheetName } from "../_shared/sheetConfig.ts";
import { buildWrites, colLetter, headerMap, lastDataRow, type RegisterItem, REQUIRED_COLS } from "../_shared/sampleRegister.ts";

const FEISHU_BASE = "https://open.feishu.cn/open-apis";
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const bad = (m: string): never => { const e = new Error(m) as Error & { status: number }; e.status = 400; throw e; };

type Shop = { shop_id: string; shop_cipher: string; region: string | null; app_code: string | null; access_token: string };
async function loadShop(id: string): Promise<Shop> {
  const { data, error } = await admin().from("tts_shops").select("shop_id,shop_cipher,region,app_code,access_token").eq("shop_id", id).maybeSingle();
  if (error) throw error;
  if (!data) bad(`tts_shops 里没有 shop_id=${id}`);
  return data as Shop;
}
const siteOf = (s: Shop) => {
  const app = (s.app_code ?? "").trim();
  return app && app !== "sea" ? app.toUpperCase() : String(s.region ?? "").toUpperCase();
};
/** 新加坡日期 YYYY-MM-DD（发样日期按新加坡时间，项目统一口径） */
const sgtToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

async function bdList(): Promise<Array<{ name: string; sheet_name: string }>> {
  const { data, error } = await admin().from("staff_sheets").select("name,sheet_name,active,role").eq("active", true).eq("role", "BD");
  if (error) throw error;
  return ((data ?? []) as Array<{ name: string; sheet_name: string }>).filter((s) => s.name && !isAuthOnlyStaff(s.name));
}

async function feishuCall(tok: string, method: string, path: string, body: unknown) {
  const r = await fetch(`${FEISHU_BASE}${path}`, { method, headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ code: -1, msg: `HTTP ${r.status}` }));
  if (j.code !== 0) throw new Error(`${path}：${j.msg ?? j.code}`);
  return j.data;
}

async function register(staff: { name: string; sheet_name: string }, site: string, items: RegisterItem[]) {
  const tok = await getTenantAccessToken();
  const st = getSpreadsheetToken();
  const sheetName = staffSheetName(await loadSheetConfig(admin()), "JIANLIAN", staff.name, staff.sheet_name).name;
  if (!sheetName) throw new Error(`人员表里 ${staff.name} 没有建联 sheet 名`);
  const sheets = (await listSheets(tok, st)) as Array<{ sheet_id: string; title: string; grid_properties?: { row_count?: number } }>;
  const sid = makeOptionalResolver(sheets)(sheetName);
  if (!sid) throw new Error(`飞书里找不到 sheet「${sheetName}」`);
  const rowCount = sheets.find((s) => s.sheet_id === sid)?.grid_properties?.row_count ?? 0;

  const header = (await readRange(tok, st, `${sid}!A2:AZ2`, 1, "ToString"))[0] ?? [];
  const cols = headerMap(header);
  const miss = REQUIRED_COLS.filter((k) => cols[k] === undefined);
  if (miss.length) throw new Error(`「${sheetName}」第 2 行表头缺少：${miss.join("、")}`);
  const lastCol = colLetter(Math.max(header.length - 1, 0));
  const uCol = colLetter(cols.username!);
  // 写前再读一次用户名列定位最后数据行（BD 可能刚在表里手填了几行）
  const dVals = await readRange(tok, st, `${sid}!${uCol}3:${uCol}${Math.max(rowCount, 3)}`, 4000, "ToString");
  const last = lastDataRow(dVals);
  const first = last + 1, end = last + items.length;
  if (end > rowCount) await feishuCall(tok, "POST", `/sheets/v2/spreadsheets/${st}/dimension_range`, { dimension: { sheetId: sid, majorDimension: "ROWS", length: end - rowCount } });
  const block = await readRange(tok, st, `${sid}!A${last}:${lastCol}${end}`, 50, "Formula");
  const template = last >= 3 ? (block[0] ?? []) : [];
  const targets = Array.from({ length: items.length }, (_, i) => block[i + 1] ?? []);
  const writes = buildWrites({ cols, staff: staff.name, site, ymd: sgtToday(), items, firstRow: first, templateRow: last, template, targets });
  for (let i = 0; i < writes.length; i += 100) {
    await writeValues(tok, st, writes.slice(i, i + 100).map((w) => ({ range: `${sid}!${colLetter(w.col)}${w.row}:${colLetter(w.col)}${w.row}`, values: [[w.v]] })));
  }
  // 发样日期写的是日期序列号：补「yyyy/MM/dd」格式，防止新补的行显示成 46372（尽力而为，失败不影响登记）
  let styleError = "";
  try {
    const dc = colLetter(cols.date!);
    await feishuCall(tok, "PUT", `/sheets/v2/spreadsheets/${st}/style`, { appendStyle: { range: `${sid}!${dc}${first}:${dc}${end}`, style: { formatter: "yyyy/MM/dd" } } });
  } catch (e) { styleError = (e as Error).message; }
  return { sheet: sheetName, first, end, styleError };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    await requireAdmin(req);
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(b.action ?? "");
    const shop = await loadShop(String(b.shop_id ?? "").trim() || bad("shop_id 必填"));
    const site = siteOf(shop);

    if (action === "staff") {
      const today = sgtToday();
      const pool = site.startsWith("PH") ? ["PH", "PH2", "PHL"] : [site];
      const { data, error } = await admin().from("staff_site_permissions").select("staff_name,country,start_date,end_date").in("country", pool);
      if (error) throw error;
      const owners = ((data ?? []) as Array<{ staff_name: string; country: string; start_date: string | null; end_date: string | null }>)
        .filter((r) => (!r.start_date || r.start_date <= today) && (!r.end_date || r.end_date >= today))
        .sort((a, b) => (a.country === site ? 0 : 1) - (b.country === site ? 0 : 1) || String(b.start_date).localeCompare(String(a.start_date)))
        .map((r) => r.staff_name);
      return json({ site, bds: (await bdList()).map((s) => s.name), site_owners: [...new Set(owners)] });
    }

    if (action === "approve") {
      const staff = (await bdList()).find((s) => s.name === String(b.staff ?? "").trim());
      if (!staff) bad("「登记到」必须是人员表里在职的 BD");
      const items = (Array.isArray(b.items) ? b.items : []) as RegisterItem[];
      if (!items.length) bad("没有要批的申样");
      if (items.length > 100) bad("一次最多 100 条");
      const results: Array<{ application_id: string; ok: boolean; error?: string; row?: number }> = [];
      for (const it of items) {
        const id = String(it.application_id ?? "");
        if (!/^\d+$/.test(id)) { results.push({ application_id: id, ok: false, error: "申样单 ID 不合法" }); continue; }
        const r = await ttsCall({
          accessToken: shop.access_token, shopCipher: shop.shop_cipher, method: "POST", write: true,
          path: `/affiliate_seller/202507/sample_applications/${id}/review`, body: { review_result: "APPROVE" },
        });
        results.push(r.code === 0 ? { application_id: id, ok: true } : { application_id: id, ok: false, error: `code=${r.code} ${r.message}` });
      }
      const okItems = items.filter((it) => results.find((r) => r.application_id === String(it.application_id))?.ok);
      let reg: Awaited<ReturnType<typeof register>> | null = null, registerError = "";
      if (okItems.length) {
        try { reg = await register(staff!, site, okItems); } catch (e) { registerError = (e as Error).message; }
        if (reg) okItems.forEach((it, i) => { const r = results.find((x) => x.application_id === String(it.application_id)); if (r) r.row = reg!.first + i; });
      }
      return json({ site, results, sheet: reg?.sheet ?? null, register_error: registerError || null, style_error: reg?.styleError || null });
    }
    return bad("action 只能是 staff / approve");
  } catch (e) {
    const err = e as Error & { status?: number };
    return json({ error: err.message }, err.status ?? 500);
  }
});
