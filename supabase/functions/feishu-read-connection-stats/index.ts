// Sync BD 建联表 (5 sheets) + 剪辑登记表 (2 sheets) -> connection_material_registry.
// Read-only against Feishu (no writeback); only writes our own Supabase cache table.
// Per source_sheet: delete existing rows then bulk insert fresh ones (avoids stale rows
// when a Feishu row is edited/removed upstream).
//
// BD sheet columns (1-indexed, 建联-xxx layout, same as feishu-read):
//   A=同事 B=发样日期 C=国家 D=达人用户名 F=粉丝数(K) H=30天GMV(USD)
//   K=SKU N=视频登记日期 O=视频发布日期 P=VID Q=授权码
// EDITOR sheet columns (1-indexed, same as feishu-read-editors):
//   B=同事 C=日期(发布日期) D=国家 E=账号 F=SKU G=VID
import { loadStaffStatus } from "../_shared/onStaff.ts";
import { AUTH_ONLY_STAFF, isAuthOnlyStaff } from "../_shared/authOnly.ts";
import {
  corsHeaders,
  getSpreadsheetToken,
  getTenantAccessToken,
  listSheets,
  readRange,
} from "../_shared/feishu.ts";
import { admin, requireAdmin } from "../_shared/auth.ts";
import { cronAuthed } from "../_shared/cron.ts";
import { cellText, parseDate } from "../_shared/cells.ts";
import { isSheetEnabled, loadSheetConfig, makeOptionalResolver, staffSheetName } from "../_shared/sheetConfig.ts";

const VID_RE = /^7\d{18}$/;
const COUNTRY_RE = /^[\u4e00-\u9fa5A-Za-z0-9\-\s]{1,10}$/;

type Row = {
  source_type: "BD" | "EDITOR";
  source_sheet: string;
  row_number: number;
  staff_name: string;
  staff_active: boolean;
  country: string;
  handle: string;
  sku: string | null;
  fan_count: number | null;
  gmv_usd: number | null;
  sample_date: string | null;
  register_date: string | null;
  post_date: string | null;
  vid: string;
  auth_code: string | null;
};

function toNum(v: unknown): number | null {
  const s = cellText(v);
  if (!s) return null;
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    // cron 免口令：pg_cron 经服务端路由 /api/public/hooks/feishu-sync-cron 带上 x-cron-key（vault secret）。
    // 本函数只读飞书 + 重建自己库里的 connection_material_registry，不回写飞书。
    if (!(await cronAuthed(req))) await requireAdmin(req); // 1221.713：整表重写飞书同步只给管理员（原「发样与素材」权限即可）
    const db = admin();

    const { data: staffRows, error: staffErr } = await db
      .from("staff_sheets")
      .select("name, sheet_name, active, role")
      .in("role", ["BD", "EDITOR"]);
    if (staffErr) throw new Error(staffErr.message);
    const allStaff = ((staffRows ?? []) as { name: string; sheet_name: string; active: boolean; role: "BD" | "EDITOR" }[]).filter((s) => !isAuthOnlyStaff(s.name));
    // 离职同事（1227.813）：离职日 + 30 天内照常每晚读，之后只在库里还没读到那一版时补读一次（表不再变，不必每晚重读）。
    // 例：何莎莎 10-15 离职，库里停在 09-16 → 补读一次；阿木 06-30 离职、09-16 读过 → 不读。
    const leftOf = new Map((await loadStaffStatus(db)).map((s) => [`${s.name}|${s.role}`, s.left_date]));
    const staff: typeof allStaff = [];
    for (const s of allStaff) {
      if (s.active) { staff.push(s); continue; }
      const left = leftOf.get(`${s.name}|${s.role}`);
      if (!left) continue;
      const { data: last, error } = await db.from("connection_material_registry").select("synced_at")
        .eq("source_type", s.role).eq("staff_name", s.name).order("synced_at", { ascending: false }).limit(1);
      if (error) throw new Error(error.message);
      const settled = new Date(Date.parse(`${left}T00:00:00Z`) + 30 * 86400000).toISOString();
      const syncedAt = (last?.[0] as { synced_at: string } | undefined)?.synced_at;
      if (!syncedAt || new Date(syncedAt).toISOString() < settled) staff.push(s);
    }
    const bdTargets = staff.filter((s) => s.role === "BD");
    const editorTargets = staff.filter((s) => s.role === "EDITOR");

    // sheet 名统一走配置表（设置 → 飞书表名称）。这两路读的都是「每人一张」的 sheet：
    // 人员表 staff_sheets 里填了名字就用填的，留空则用配置表的模板（建联-{同事姓名} / {剪辑姓名}）
    // 把占位符换成姓名生成 —— 飞书整批改名时改一行模板即可。此外配置还能控制**启不启用**：
    // 在设置里停用 CONNECTION_STATS / EDITOR，这一路就整个不读，而不是读回一堆空行。
    // 匹配本身统一用 makeOptionalResolver：只归一空白后精确比较，不做别名猜测；
    // 找不到不抛错（离职同事的 sheet 可能真被删了），记进 missing 一起汇报。
    const sheetCfg = await loadSheetConfig(db);
    // BD 建联 sheet 的模板只认 JIANLIAN 那一行（CONNECTION_STATS 读的是同一批 sheet，
    // 两行各有各的模板会导致改了一个没改另一个、两个函数去读不同的表且都不报错）。
    const unnamedStaff: string[] = [];
    const sheetOf = (t: { name: string; sheet_name: string }, key: "JIANLIAN" | "EDITOR") => {
      const r = staffSheetName(sheetCfg, key, t.name, t.sheet_name);
      if (!r.name) unnamedStaff.push(t.name || "(无姓名)");
      return r.name;
    };
    const bdEnabled = isSheetEnabled(sheetCfg, "CONNECTION_STATS");
    const editorEnabled = isSheetEnabled(sheetCfg, "EDITOR");
    const disabledSources: string[] = [];
    if (!bdEnabled) disabledSources.push("CONNECTION_STATS");
    if (!editorEnabled) disabledSources.push("EDITOR");

    const token = await getTenantAccessToken();
    const rows: Row[] = [];
    const missing: string[] = [];
    const touchedSheets = new Set<string>();

    if (bdEnabled && bdTargets.length) {
      const mainToken = getSpreadsheetToken();
      const resolve = makeOptionalResolver(await listSheets(token, mainToken));
      for (const t of bdTargets) {
        const sheetName = sheetOf(t, "JIANLIAN");
        if (!sheetName) continue;
        const sid = resolve(sheetName);
        if (!sid) { missing.push(sheetName); continue; }
        touchedSheets.add(sheetName);
        const data = await readRange(token, mainToken, `${sid}!A2:Q`, 250);
        for (let i = 0; i < data.length; i++) {
          const r = data[i] ?? [];
          const country = cellText(r[2]).toUpperCase();
          const handle = cellText(r[3]);
          if (!COUNTRY_RE.test(country) || !handle) continue;
          const vidRaw = cellText(r[15]);
          const vid = VID_RE.test(vidRaw) ? vidRaw : "";
          rows.push({
            source_type: "BD",
            source_sheet: sheetName,
            row_number: i + 2,
            staff_name: t.name,
            staff_active: !!t.active,
            country,
            handle,
            sku: cellText(r[10]) || null,
            fan_count: toNum(r[5]),
            gmv_usd: toNum(r[7]),
            sample_date: parseDate(r[1]),
            register_date: parseDate(r[13]),
            post_date: parseDate(r[14]),
            vid,
            auth_code: cellText(r[16]) || null,
          });
        }
      }
    }

    if (editorEnabled && editorTargets.length) {
      const edToken = getSpreadsheetToken("FEISHU_EDITOR_SPREADSHEET_TOKEN");
      const resolve = makeOptionalResolver(await listSheets(token, edToken));
      for (const t of editorTargets) {
        const sheetName = sheetOf(t, "EDITOR");
        if (!sheetName) continue;
        const sid = resolve(sheetName);
        if (!sid) { missing.push(sheetName); continue; }
        touchedSheets.add(sheetName);
        const data = await readRange(token, edToken, `${sid}!A2:G`, 500);
        for (let i = 0; i < data.length; i++) {
          const r = data[i] ?? [];
          const rowStaff = cellText(r[1]);
          if (!rowStaff || rowStaff !== t.name) continue;
          const vidRaw = cellText(r[6]);
          if (!vidRaw || !VID_RE.test(vidRaw)) continue;
          rows.push({
            source_type: "EDITOR",
            source_sheet: sheetName,
            row_number: i + 2,
            staff_name: t.name,
            staff_active: !!t.active,
            country: cellText(r[3]).toUpperCase(),
            handle: cellText(r[4]),
            sku: cellText(r[5]) || null,
            fan_count: null,
            gmv_usd: null,
            sample_date: null,
            register_date: null,
            post_date: parseDate(r[2]),
            vid: vidRaw,
            auth_code: null,
          });
        }
      }
    }

    let inserted = 0;
    // 「手动授权」只供执行授权：不读，也清掉以前写进来的行
    {
      const { error } = await db.from("connection_material_registry").delete().in("staff_name", [...AUTH_ONLY_STAFF]);
      if (error) throw new Error(error.message);
    }
    if (touchedSheets.size) {
      const { error: delErr } = await db
        .from("connection_material_registry")
        .delete()
        .in("source_sheet", Array.from(touchedSheets));
      if (delErr) throw new Error(delErr.message);
    }
    if (rows.length) {
      const CHUNK = 500;
      for (let i = 0; i < rows.length; i += CHUNK) {
        const batch = rows.slice(i, i + CHUNK);
        const { error: insErr } = await db.from("connection_material_registry").insert(batch);
        if (insErr) throw new Error(insErr.message);
        inserted += batch.length;
      }
    }

    return new Response(
      JSON.stringify({
        inserted,
        sheets_synced: touchedSheets.size,
        missing_sheets: missing,
        // 人员表没填 sheet 名、模板也生成不出名字的同事
        unnamed_staff: unnamedStaff,
        // 配置表里被停用、这一轮整个没读的数据源
        disabled_sources: disabledSources,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (e) {
    const status = (e as Error & { status?: number }).status ?? 400;
    console.error("feishu-read-connection-stats", e);
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
