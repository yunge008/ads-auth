// Read editor feishu sheets -> upsert staff_vid_map (source_type='EDITOR').
// Body: { sheets?: {name, sheet_name}[] }  default: all active staff_sheets with role='EDITOR' + sheet「其他同事」（离职剪辑，B 列=同事）.
// Editor sheet columns (1-indexed):
//   B=同事 C=日期 D=国家 E=账号 F=SKU G=VID H=备注
// 另：同表「发布账号表」（A 区域 / D 账户 / E 昵称 / F 代号，第 3 行起）整表替换写入 co_own_accounts，
// 供「达人出单」判定自有账号（负责人 2026-11-30）。body {action:"own_accounts"} 只跑这一步（每晚定时用）。
import { normalizeSiteCode } from "../_shared/attribution.ts";
import {
  corsHeaders,
  getSpreadsheetToken,
  getTenantAccessToken,
  listSheets,
  readRange,
} from "../_shared/feishu.ts";
import { admin, checkAdminPasscode } from "../_shared/auth.ts";
import { cronAuthed } from "../_shared/cron.ts";
import { loadSheetConfig, makeOptionalResolver, staffSheetName } from "../_shared/sheetConfig.ts";

const VID_RE = /^7\d{18}$/;
const OWN_SHEET = "发布账号表";
// 离职剪辑合表（负责人 2026-12-03）：B 列写谁就归谁（剪辑、非在职），不进人员表
const OTHER_SHEET = "其他同事";
const OTHER_SKIP = new Set(["", "其他"]);
const normHandle = (x: string) => x.trim().replace(/^@+/, "").replace(/\s+/g, "").toLowerCase();
const normName = (x: string) => {
  const t = x.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  return ["-", "n/a", "na", "none", "null"].includes(t) ? "" : t;
};

const OWN_SITE_CODES = new Set(["PH", "TH", "VN", "MY", "SG", "PH2", "PHL", "JP", "US", "MX-AR", "MX-NE", "MX-SJ", "BR"]);

/** 读「发布账号表」整表替换 co_own_accounts；返回写入行数 */
async function syncOwnAccounts(
  db: ReturnType<typeof admin>,
  token: string,
  spreadsheetToken: string,
  sheets: Array<{ sheet_id: string; title: string }>,
): Promise<number> {
  const sid = makeOptionalResolver(sheets)(OWN_SHEET);
  if (!sid) throw new Error(`剪辑表里找不到 sheet「${OWN_SHEET}」`);
  const data = await readRange(token, spreadsheetToken, `${sid}!A3:F`);
  const rows = new Map<string, Record<string, string | null>>();
  for (const r of data) {
    const row = r ?? [];
    // 1201.434：表里混有公式行（FILTER(...)）、表头行（站点代码横排）、「暂未注册」、汉字站点（PH本土）——
    // 这些会把真达人误判成自有账号（例如 PH 昵称「SG」），一律跳过 / 规范化
    const country = normalizeSiteCode(cellText(row[0]));
    if (!/^[A-Z]{2,3}(-[A-Z]{2})?$/.test(country)) continue;
    const clean = (v: string) => (/^=|^FILTER\(|未注册/i.test(v) ? "" : v);
    const handle = clean(cellText(row[3]));
    const nickname = clean(cellText(row[4]));
    const codeRaw = cellText(row[5]);
    if ([handle, nickname, codeRaw].some((v) => OWN_SITE_CODES.has(v.toUpperCase()))) continue;
    if (!handle && !nickname) continue;
    const hk = handle ? normHandle(handle) : "";
    const nk = nickname ? normName(nickname) : "";
    rows.set(`${country}|${hk}|${nk}`, {
      country,
      handle: handle || null,
      nickname: nickname || null,
      code: cellText(row[5]) || null,
      hk: hk || null,
      nk: nk || null,
    });
  }
  if (!rows.size) throw new Error(`「${OWN_SHEET}」没读到任何账号，未覆盖旧数据`);
  const { error: de } = await db.from("co_own_accounts").delete().neq("country", "");
  if (de) throw new Error(de.message);
  const { error } = await db.from("co_own_accounts").insert([...rows.values()]);
  if (error) throw new Error(error.message);
  return rows.size;
}

function cellText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  if (Array.isArray(v))
    return v
      .map((s) => (s && typeof s === "object" && "text" in s ? String((s as { text: unknown }).text ?? "") : String(s ?? "")))
      .join("")
      .trim();
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.text === "string") return (o.text as string).trim();
  }
  return String(v).trim();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    // 每晚 feishu-sync-cron 免口令调用（x-cron-key，只跑 own_accounts），否则走原口令校验
    if (!(await cronAuthed(req))) await checkAdminPasscode(req, ["settings", "gmv-attribution-admin"]); // 1221.712 收紧：原「GMV Max 日报」权限即可触发同步，该页不用
    const { sheets: bodySheets, action } = (await req.json().catch(() => ({}))) as {
      sheets?: { name: string; sheet_name: string }[];
      action?: string;
    };
    const db = admin();
    if (action === "own_accounts") {
      const token = await getTenantAccessToken();
      const st = getSpreadsheetToken("FEISHU_EDITOR_SPREADSHEET_TOKEN");
      const n = await syncOwnAccounts(db, token, st, await listSheets(token, st));
      return new Response(JSON.stringify({ own_accounts: n }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    let targets = bodySheets;
    if (!targets || !targets.length) {
      const { data, error } = await db
        .from("staff_sheets")
        .select("name, sheet_name, active, role")
        .eq("active", true)
        .eq("role", "EDITOR");
      if (error) throw new Error(error.message);
      targets = (data ?? []).map((d) => ({ name: d.name, sheet_name: d.sheet_name }));
    }
    if (!targets.length) {
      return new Response(JSON.stringify({ upserted: 0, missing_sheets: [], note: "无启用的剪辑同事" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const token = await getTenantAccessToken();
    const spreadsheetToken = getSpreadsheetToken("FEISHU_EDITOR_SPREADSHEET_TOKEN");
    // sheet 名解析统一走 _shared/sheetConfig：只归一空白后精确比较，不做别名猜测。
    // 人员表 sheet名 留空的同事，用「设置 → 飞书表名称」里的模板按姓名生成。
    const sheetList = await listSheets(token, spreadsheetToken);
    const resolve = makeOptionalResolver(sheetList);
    const sheetCfg = await loadSheetConfig(db);
    const unnamedStaff: string[] = [];
    const sheetOf = (t: { name: string; sheet_name: string }) => {
      const r = staffSheetName(sheetCfg, "EDITOR", t.name, t.sheet_name);
      if (!r.name) unnamedStaff.push(t.name || "(无姓名)");
      return r.name;
    };

    const rows: Array<{
      country: string;
      staff_name: string;
      vid: string;
      source_type: "EDITOR";
      source_sheet: string;
      registered_sku: string | null;
    }> = [];
    const missing: string[] = [];

    for (const t of targets) {
      const sheetName = sheetOf(t);
      if (!sheetName) continue;
      const sid = resolve(sheetName);
      if (!sid) {
        missing.push(sheetName);
        continue;
      }
      const data = await readRange(token, spreadsheetToken, `${sid}!A2:H`);
      for (const r of data) {
        const row = r ?? [];
        const staff = cellText(row[1]);
        // Only rows where B 列同事 = 表对应同事姓名
        if (!staff || staff !== t.name) continue;
        const vid = cellText(row[6]);
        if (!vid || !VID_RE.test(vid)) continue;
        const country = cellText(row[3]);
        rows.push({
          country,
          staff_name: staff,
          vid,
          source_type: "EDITOR",
          source_sheet: sheetName,
          registered_sku: cellText(row[5]) || null,
        });
      }
    }

    // 「其他同事」：默认全量同步时一起读；B 列已在上面单独读过的同事跳过，避免重复
    let otherRows = 0;
    if (!bodySheets?.length) {
      const sid = resolve(OTHER_SHEET);
      if (!sid) missing.push(OTHER_SHEET);
      else {
        const done = new Set(targets.map((t) => t.name));
        for (const r of await readRange(token, spreadsheetToken, `${sid}!A2:H`)) {
          const row = r ?? [];
          const staff = cellText(row[1]);
          if (OTHER_SKIP.has(staff) || done.has(staff)) continue;
          const vid = cellText(row[6]);
          if (!VID_RE.test(vid)) continue;
          rows.push({
            country: normalizeSiteCode(cellText(row[3])),
            staff_name: staff,
            vid,
            source_type: "EDITOR",
            source_sheet: OTHER_SHEET,
            registered_sku: cellText(row[5]) || null,
          });
          otherRows++;
        }
      }
    }

    // Dedupe by unique key (country, staff_name, vid, source_type) — last wins
    const dedup = new Map<string, (typeof rows)[number]>();
    for (const r of rows) dedup.set(`${r.country}|${r.staff_name}|${r.vid}|${r.source_type}`, r);
    const finalRows = Array.from(dedup.values());

    let upserted = 0;
    if (finalRows.length) {
      const CHUNK = 500;
      for (let i = 0; i < finalRows.length; i += CHUNK) {
        const batch = finalRows.slice(i, i + CHUNK);
        const { error } = await db
          .from("staff_vid_map")
          .upsert(batch, { onConflict: "country,staff_name,vid,source_type" });
        if (error) throw new Error(error.message);
        upserted += batch.length;
      }
    }


    // 自有账号表：失败只记在返回里，不影响上面的 VID 登记
    let ownAccounts: number | string;
    try {
      ownAccounts = await syncOwnAccounts(db, token, spreadsheetToken, sheetList);
    } catch (e) {
      ownAccounts = `失败：${(e as Error).message}`;
    }

    return new Response(
      JSON.stringify({ upserted, other_rows: otherRows, missing_sheets: missing, unnamed_staff: unnamedStaff, own_accounts: ownAccounts }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (e) {
    const status = (e as Error & { status?: number }).status ?? 400;
    console.error("feishu-read-editors", e);
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
