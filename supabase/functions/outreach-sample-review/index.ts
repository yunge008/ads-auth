// 批样通过 + 登记到飞书建联表（1215.629，负责人 12-15 要求）。需「达人建联」页面权限；批样另按站点（1222.727）：
// 一般用户只能批自己负责站点的样品（staff_site_permissions 当天在任），站长 / 管理员全部可批。查看和写备注不限站点。
// Body: { action: "approve", shop_id, items: RegisterItem[] }（每条 = 一张申样单 = 建联表一行）
//     ① 逐条调 TikTok Review a Sample Application（review_result=APPROVE，写接口，超时不重试）
//     ② 通过的按 _shared/sampleRegister.ts 写进「建联-自动」sheet 最后数据行之后（1215.630 负责人定：网页批样统一登记这张，
//        A 列负责同事 = 自动、备注 = 网页批样 · 操作账号；预留行用完则补行并平移复制公式）
//     → { results: [{ application_id, ok, error?, row? }], sheet, register_error? }
//   飞书写失败不回滚批样（已通过的申样无法撤回），返回 register_error，页面提示手动登记。
// Body: { action: "note", shop_id, ids: string[], note }（1218.690）：写申样备注（sample_applications.note），按申样单（= 一个 SKU）存；
//     1222.727 起页面每次只传 1 张单，ids 仍收数组
//     → { note, by, at }；不调 TikTok、不写飞书
// Body: { action: "can_approve", shop_id } → { site, allowed, staff }：页面据此把批样按钮变灰
import { corsHeaders, getSpreadsheetToken, getTenantAccessToken, listSheets, readRange, writeValues } from "../_shared/feishu.ts";
import { admin, sameName, seesAll, verifyPasscode } from "../_shared/auth.ts";
import { ttsCall } from "../_shared/tts.ts";
import { makeOptionalResolver } from "../_shared/sheetConfig.ts";
import { dutyStaff, type SitePermission } from "../_shared/siteDuty.ts";
import { buildWrites, colLetter, headerMap, lastDataRow, type RegisterItem, REQUIRED_COLS } from "../_shared/sampleRegister.ts";

const AUTO_SHEET = "建联-自动";
const AUTO_STAFF = "自动";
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

/** 能否批这个站点的样品；staff = 当天在任的站点负责人（账号名 = 同事名） */
async function approveDuty(acc: Awaited<ReturnType<typeof verifyPasscode>>, site: string): Promise<{ allowed: boolean; staff: string[] }> {
  if (seesAll(acc)) return { allowed: true, staff: [] };
  const { data, error } = await admin().from("staff_site_permissions").select("staff_name,country,start_date,end_date").eq("country", site);
  if (error) throw new Error(`读站点负责人失败：${error.message}`);
  const staff = dutyStaff((data ?? []) as SitePermission[], site, sgtToday());
  return { allowed: staff.some((n) => sameName(n, acc.name)), staff };
}

async function feishuCall(tok: string, method: string, path: string, body: unknown) {
  const r = await fetch(`${FEISHU_BASE}${path}`, { method, headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ code: -1, msg: `HTTP ${r.status}` }));
  if (j.code !== 0) throw new Error(`${path}：${j.msg ?? j.code}`);
  return j.data;
}

async function register(site: string, items: RegisterItem[], by: string) {
  const tok = await getTenantAccessToken();
  const st = getSpreadsheetToken();
  const sheetName = AUTO_SHEET;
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
  const targets = Array.from({ length: items.length }, (_, i) => block[i + 1] ?? []);
  // 空表（「建联-自动」首次写）：没有数据行可当模板，用第 3 行预置公式行（H/T 等）当模板，往下平移
  const template = last >= 3 ? (block[0] ?? []) : (targets[0] ?? []);
  const templateRow = last >= 3 ? last : 3;
  const writes = buildWrites({ cols, staff: AUTO_STAFF, site, ymd: sgtToday(), items, note: `网页批样 · ${by}`, firstRow: first, templateRow, template, targets });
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
    const acc = await verifyPasscode(req, "outreach"); // 1221.712：原仅管理员 → 有「达人建联」权限即可批样 / 写备注
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(b.action ?? "");
    const shop = await loadShop(String(b.shop_id ?? "").trim() || bad("shop_id 必填"));
    const site = siteOf(shop);

    if (action === "can_approve") return json({ site, ...(await approveDuty(acc, site)) });
    if (action === "approve") {
      const duty = await approveDuty(acc, site);
      if (!duty.allowed) {
        const e = new Error(`只能批自己负责站点的样品：${site} 负责人 ${duty.staff.join("、") || "未登记"}`) as Error & { status: number };
        e.status = 403;
        throw e;
      }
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
      // 1218.685：批样 = 改申样单状态列（sample_applications，一单一行）+ 记操作人、时间；表未建（SQL 未跑）时不影响批样
      if (okItems.length) {
        const now = new Date().toISOString();
        const { error } = await admin().from("sample_applications").upsert(
          okItems.map((it) => ({
            application_id: String(it.application_id), shop_id: shop.shop_id, status: "AWAITING_SHIPMENT", status_time: now,
            review_result: "APPROVED", reviewed_by: acc.name, reviewed_at: now, review_via: "网页",
          })),
          { onConflict: "application_id" });
        if (error) console.error("sample_applications", error.message);
      }
      let reg: Awaited<ReturnType<typeof register>> | null = null, registerError = "";
      if (okItems.length) {
        try { reg = await register(site, okItems, acc.name); } catch (e) { registerError = (e as Error).message; }
        if (reg) okItems.forEach((it, i) => { const r = results.find((x) => x.application_id === String(it.application_id)); if (r) r.row = reg!.first + i; });
      }
      return json({ site, results, sheet: reg?.sheet ?? null, register_error: registerError || null, style_error: reg?.styleError || null });
    }
    if (action === "note") {
      const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map((x) => String(x ?? "").trim()))];
      if (!ids.length) bad("没有申样单");
      if (ids.length > 50) bad("一次最多 50 张申样单");
      if (ids.some((id) => !/^\d+$/.test(id))) bad("申样单 ID 不合法");
      const note = String(b.note ?? "").trim();
      if (note.length > 500) bad("备注最多 500 字");
      const { error } = await admin().rpc("sample_note_set", { p_shop: shop.shop_id, p_ids: ids, p_note: note, p_by: acc.name });
      if (error) throw new Error(/sample_note_set|function|column/.test(error.message) ? `备注 SQL 未执行（20261218150000）：${error.message}` : error.message);
      return json({ note, by: acc.name, at: new Date().toISOString() });
    }
    return bad("action 只能是 approve / can_approve / note");
  } catch (e) {
    const err = e as Error & { status?: number };
    return json({ error: err.message }, err.status ?? 500);
  }
});
