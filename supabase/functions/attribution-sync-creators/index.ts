// 同步飞书达人登记 3 处数据 → creator_registry，并做保护期归属解析 → creator_ownership。
// 数据源：
//   1. BD 建联表（FEISHU_SPREADSHEET_TOKEN，「建联-姓名」sheets，含离职）
//      A=BD B=发样日期 C=国家 D=用户名 E=昵称 K=SKU N=登记日期 P=VID
//   2. 「授权记录」归档 M3:S（同表格，J:K 现为广告户名称/ID）：M=BD N=登记日期 O=国家 P=达人名字 Q=VID
//   3. 剪辑表（FEISHU_EDITOR_SPREADSHEET_TOKEN）：B=同事 C=日期 D=国家 E=账号 F=SKU G=VID
// Body: { sheets?: string[], resolve_only?: boolean }
//   · 不传    → 从头开始，按时间预算能跑多少 sheet 跑多少
//   · sheets  → 只处理这几个 sheet（续跑用，调用方把上次返回的 remaining 传回来）
//   · resolve_only → 跳过读飞书，只做「归属解析 + 重建 creator_ownership」这一步
//
// 【为什么要分片】Supabase Edge Function 有 150 秒墙钟上限，超了直接被平台掐断，
// 连错误体都返回不了（前端只看到「非 2XX」）。登记数据涨到六万行后，
// 「读十来个飞书 sheet + 全量重建登记表 + 解析归属 + 重建归属表」一次做完必然超时。
// 现在按 sheet 分片：每片先删后插自己那个 source_sheet 的行（粒度安全，中断不会留下半张表），
// 时间预算用完就返回 remaining，由调用方（前端/cron）继续调，全部 sheet 处理完才做归属解析。
import { AUTH_ONLY_STAFF, isAuthOnlyStaff } from "../_shared/authOnly.ts";
import {
  corsHeaders,
  getSpreadsheetToken,
  getTenantAccessToken,
  listSheets,
  readRange,
} from "../_shared/feishu.ts";
import { admin, checkAdminPasscode } from "../_shared/auth.ts";
import { cronAuthed } from "../_shared/cron.ts";
import { cellText, isPrecisionLostNumber, parseDate } from "../_shared/cells.ts";
import {
  configuredSheetName,
  isSheetEnabled,
  loadSheetConfig,
  makeOptionalResolver,
  makeSheetResolver,
  staffSheetName,
} from "../_shared/sheetConfig.ts";
import {
  type Handover,
  type RegistryEntry,
  type ReviewItem,
  type SitePermission,
  PROTECTION_DAYS,
  hasCjk,
  identityKey,
  isHeaderLikeSite,
  normalizeSiteCode,
  normalizeName,
  resolveOwnership,
} from "../_shared/attribution.ts";
import { persistRunArtifacts } from "../_shared/attribution-report.ts";

const VID_RE = /^7\d{18}$/;

/** 表头里认这些词就是「粉丝量」列（前台暂不展示，先把数据存下来）。 */
const FOLLOWER_HEADER_RE = /(粉丝|fans|follower)/i;

/**
 * 粉丝量单元格 → 整数。兼容「12.3万」「1.2w」「850K」「1,234」这些写法。
 * 存的是绝对值，前台要按 K 显示时自己除。
 */
function parseFollowerCount(v: unknown): number | null {
  const raw = cellText(v);
  if (!raw) return null;
  const t = raw.normalize("NFKC").replace(/[\s,]/g, "");
  const m = t.match(/^([\d.]+)\s*(万|w|W|k|K|m|M)?/);
  if (!m) return null;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return null;
  const unit = m[2] ?? "";
  const mult = unit === "万" || unit === "w" || unit === "W" ? 10000
    : unit === "k" || unit === "K" ? 1000
    : unit === "m" || unit === "M" ? 1000000
    : 1;
  const n = Math.round(base * mult);
  return n >= 0 && n < 1e12 ? n : null;
}
/** 旧建联总表（2024～2026 各 BD 混在一张表，A 列为负责同事） */
const OLD_SHEET_TITLE = "\u8fbe\u4eba\u5efa\u8054\u8868\uff08\u65e7\uff09"; // 达人建联表（旧）

/**
 * 归档 sheet 的默认名。实际用哪个名字由配置表 `feishu_sheet_config` 的 ARCHIVE 行决定
 * （设置 → 飞书表名称），这里只是配置表还没跑 migration 时的退路。
 */
const LOG_SHEET_TITLE_DEFAULT = "授权记录";

/**
 * 归属解析按站点分组，一组一次调用（1225.783）：9.4 万行一次读入，CPU 贴着平台 2 秒上限，写暂存途中 546。
 * 昵称 / 用户名 / 回收判定的键都带站点，跨站点互不影响，分组后结果与整批逐行一致。
 * 前几组点名站点，最后一组 = 其余全部（新站点自动落入，不会漏）。某组再逼近上限时在这里再拆。
 */
const RESOLVE_GROUPS: string[][] = [["PH"], ["TH", "VN"]];
const RESOLVE_GROUP_COUNT = RESOLVE_GROUPS.length + 1;

type RegRow = {
  source: "JIANLIAN" | "ARCHIVE" | "EDITOR";
  source_sheet: string;
  row_number: number;
  role: "BD" | "EDITOR";
  staff_name: string;
  staff_active: boolean;
  register_date: string | null;
  sample_date: string | null;
  country: string;
  handle_raw: string;
  handle_norm: string;
  nickname_raw: string;
  nickname_norm: string;
  vid: string;
  registered_sku: string | null;
  follower_count: number | null;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    // cron 免口令：pg_cron 经服务端路由 /api/public/hooks/feishu-sync-cron 带上 x-cron-key（vault secret）。
    // 本函数只读飞书 + 重建自己库里的登记/归属表，不回写飞书。
    if (!(await cronAuthed(req))) await checkAdminPasscode(req, "gmv-attribution-admin");
    const db = admin();
    const body = (await req.json().catch(() => ({}))) as { sheets?: string[]; resolve_only?: boolean; resolve_part?: string; resolve_group?: number; batch_id?: string };
    const onlySheets = Array.isArray(body.sheets) && body.sheets.length ? new Set(body.sheets) : null;
    const resolveOnly = !!body.resolve_only;
    // 归属解析拆多次调用（一次做完撞 546 WORKER_RESOURCE_LIMIT；1205.574 按键类型拆，1225.783 再按站点分组）：
    // ① 昵称第 0 组（无 resolve_part，新建暂存批次）→ 昵称其余组 { resolve_part:"NICKNAME", resolve_group, batch_id }
    // ② 用户名各组 { resolve_part:"HANDLE", resolve_group, batch_id }，每次只读本组站点的登记行、写暂存
    // ③ { resolve_part:"FINISH" } 不读登记表：只读暂存的昵称 / 用户名归属（不含 evidence）做 KEYTYPE 冲突 → 审查落库 → 一次事务替换正式表。
    // 两个调用方都按 next 通用续调，无需改。
    const handlePart = resolveOnly && body.resolve_part === "HANDLE";
    const finishPart = resolveOnly && body.resolve_part === "FINISH";
    const partBatch = typeof body.batch_id === "string" && /^[0-9a-f-]{36}$/i.test(body.batch_id) ? body.batch_id : null;
    const resolveGroup = Number(body.resolve_group ?? 0);
    if (!Number.isInteger(resolveGroup) || resolveGroup < 0 || resolveGroup >= RESOLVE_GROUP_COUNT) throw new Error(`resolve_group=${body.resolve_group} 无效`);
    if ((handlePart || finishPart || resolveGroup > 0) && !partBatch) throw new Error(`resolve_part=${body.resolve_part} 缺 batch_id`);

    // 时间预算：平台 150 秒硬上限，留 40 秒余量，做完一个 sheet 就检查一次。
    const T0 = Date.now();
    const BUDGET_MS = 110_000;
    const leftMs = () => BUDGET_MS - (Date.now() - T0);

    // 全部人员（含离职 active=false），归因需要覆盖历史数据
    const { data: staffRows, error: staffErr } = await db
      .from("staff_sheets")
      .select("name, sheet_name, active, role");
    if (staffErr) throw new Error(staffErr.message);
    // 「手动授权」只供执行授权，不是达人表（负责人 2026-12-01）
    const staff = ((staffRows ?? []) as { name: string; sheet_name: string; active: boolean; role: string }[]).filter((s) => !isAuthOnlyStaff(s.name));
    // 同一个人可有 BD 与剪辑两行（如阿南：现 BD、曾任剪辑），在职状态按 姓名+角色 取，不能按姓名互相覆盖
    const activeByNameRole = new Map(staff.map((s) => [`${s.name}|${s.role}`, !!s.active]));
    const activeByName = { get: (name: string, role = "BD") => activeByNameRole.get(`${name}|${role}`) ?? activeByNameRole.get(`${name}|${role === "BD" ? "EDITOR" : "BD"}`) };

    const token = await getTenantAccessToken();
    const missing: string[] = [];
    /** VID 单元格被飞书按数字返回导致丢精度的次数（读取已统一走 ToString，这里是最后一道保险） */
    let vidPrecisionLost = 0;
    /** 含汉字的站点写法（站点统一用英文简写，汉字永远匹配不上，必须回飞书改） */
    const cjkSites = new Map<string, number>();
    const readSite = (cell: unknown): string => {
      const raw = cellText(cell);
      // 表头/占位单元格（「地区/店铺」这类）不是站点，既不上报也不入库
      if (isHeaderLikeSite(raw)) return "";
      // 先套等效写法映射（PH本土 → PHL），映射完仍含汉字才算填错
      const site = normalizeSiteCode(raw);
      if (site && hasCjk(site)) cjkSites.set(site, (cjkSites.get(site) ?? 0) + 1);
      return site;
    };
    /** 读一个 VID 单元格：丢精度的直接当空处理，避免把错的 VID 写进登记表 */
    const readVid = (cell: unknown): string => {
      if (isPrecisionLostNumber(cell)) {
        vidPrecisionLost++;
        return "";
      }
      const raw = cellText(cell);
      return VID_RE.test(raw) ? raw : "";
    };
    // ---- 工作清单：一个 sheet 一片，按顺序处理，时间用完就交给下一次调用 ----
    // sheet 名统一走配置表（设置 → 飞书表名称），匹配只归一空白后**精确比较**，不猜别名。
    //   · 归档 sheet「授权记录」是固定名字 → 由配置表 ARCHIVE 行给，改名改配置即可；
    //   · 每人一张的建联/剪辑 sheet：人员表里填了名字就用填的（该人单独指定），
    //     留空则用配置表的模板（建联-{同事姓名}）把占位符换成姓名生成 —— 整批改名改一行模板即可；
    //   · 配置里把某一行停用 → 这一路数据源整个跳过，而不是读回一堆空行。
    const sheetCfg = await loadSheetConfig(db);
    const LOG_SHEET_TITLE = configuredSheetName(sheetCfg, "ARCHIVE", LOG_SHEET_TITLE_DEFAULT);
    const jianlianEnabled = isSheetEnabled(sheetCfg, "JIANLIAN");
    const archiveEnabled = isSheetEnabled(sheetCfg, "ARCHIVE");
    const editorEnabled = isSheetEnabled(sheetCfg, "EDITOR");
    /** 被配置停用而没读的数据源，如实返回，免得「数字少了一截」查不到原因 */
    const disabledSources: string[] = [];
    if (!jianlianEnabled) disabledSources.push("JIANLIAN");
    if (!archiveEnabled) disabledSources.push("ARCHIVE");
    if (!editorEnabled) disabledSources.push("EDITOR");

    const mainToken = getSpreadsheetToken();
    const mainSheets = await listSheets(token, mainToken);
    /** 每人一张的 sheet：找不到不抛错（离职同事的 sheet 可能真被删了），记进 missing 汇报 */
    const mainOptional = makeOptionalResolver(mainSheets);
    /** 固定名字的 sheet：找不到就是配置不对，直接抛错并列出现有 sheet */
    const mainRequired = makeSheetResolver(mainSheets, "飞书主表格");
    const editors = editorEnabled ? staff.filter((s) => s.role === "EDITOR") : [];
    let edOptional: (t: string) => string | null = () => null;
    let edToken = "";
    if (editors.length) {
      edToken = getSpreadsheetToken("FEISHU_EDITOR_SPREADSHEET_TOKEN");
      edOptional = makeOptionalResolver(await listSheets(token, edToken));
    }

    // 每人一张的 sheet 叫什么：人员表填了就用填的，留空则用配置表的模板按姓名生成。
    // 两样都给不出名字的人（姓名为空 / 模板缺失）记进 unnamed_staff 汇报，不静默跳过。
    const unnamedStaff: string[] = [];
    const sheetOf = (t: { name: string; sheet_name: string }, key: "JIANLIAN" | "EDITOR") => {
      const r = staffSheetName(sheetCfg, key, t.name, t.sheet_name);
      if (!r.name) unnamedStaff.push(t.name || "(无姓名)");
      return r.name;
    };

    type Job = { sheet: string; kind: "JIANLIAN" | "ARCHIVE" | "EDITOR" | "OLD"; staffName: string; active: boolean };
    const jobs: Job[] = [
      ...(jianlianEnabled ? staff.filter((s) => s.role === "BD") : [])
        .map((t): Job => ({ sheet: sheetOf(t, "JIANLIAN"), kind: "JIANLIAN", staffName: t.name, active: !!t.active }))
        .filter((j) => !!j.sheet),
      ...(archiveEnabled ? [{ sheet: LOG_SHEET_TITLE, kind: "ARCHIVE" as const, staffName: "", active: false }] : []),
      ...editors
        .map((t): Job => ({ sheet: sheetOf(t, "EDITOR"), kind: "EDITOR", staffName: t.name, active: !!t.active }))
        .filter((j) => !!j.sheet),
      // 「达人建联表（旧）」（负责人 2026-12-04 定 D1：作为历史发样动作参与归属）。旧数据不再更新 →
      // 只在点名时读（{ sheets: [OLD_SHEET_TITLE] }，归因管理「同步旧建联表」按钮），每晚不读；已入库的行每晚照常参与归属解析。
      ...(jianlianEnabled ? [{ sheet: OLD_SHEET_TITLE, kind: "OLD" as const, staffName: "", active: false }] : []),
    ];
    const todo = onlySheets ? jobs.filter((j) => onlySheets.has(j.sheet)) : jobs.filter((j) => j.kind !== "OLD");
    /** 旧建联表里不在人员表的同事（小梁等离职，负责人 12-03 定不加人员表）→ 跳过，按人计数汇报 */
    const oldSkipped = new Map<string, number>();
    const staffNames = new Set(staff.filter((s) => s.role === "BD").map((s) => s.name));

    /** 网关抖动（521/502/503/504、HTML 错误页、fetch failed）自动重试，业务错误立即抛出 */
    const isTransient = (msg: string) =>
      /<!DOCTYPE html|<html|\b5\d\d\b|fetch failed|timeout|ECONNRESET|Web server is down/i.test(msg);
    const withRetry = async <T,>(label: string, fn: () => Promise<{ error: { message: string } | null }>) => {
      let last = "";
      for (let a = 0; a < 3; a++) {
        const { error } = await fn();
        if (!error) return;
        last = error.message;
        if (!isTransient(last)) break;
        await new Promise((r) => setTimeout(r, 1000 * 2 ** a));
      }
      throw new Error(`${label}：${isTransient(last) ? "数据库网关暂时不可用，请稍后重试" : last}`);
    };

    /** 处理完一个 sheet 就把它那一段登记行先删后插：中断也不会留下半张表 */
    const rewriteSheet = async (sheetName: string, rows: RegRow[]) => {
      await withRetry(`删除 ${sheetName} 旧登记行失败`, async () =>
        await db.from("creator_registry").delete().eq("source_sheet", sheetName),
      );
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500);
        await withRetry(`写入 ${sheetName} 登记行失败`, async () => await db.from("creator_registry").insert(chunk));
      }
    };

    // 「手动授权」等只供执行授权的表不读，也把它以前写进来的登记行清掉（归属由下一次解析按登记表重建，自然一并消失）
    await withRetry("清理只供授权用的登记行失败", async () =>
      await db.from("creator_registry").delete().in("staff_name", [...AUTH_ONLY_STAFF]),
    );

    const processed: string[] = [];
    let remaining: string[] = [];
    let writtenRows = 0;
    let writtenVidRows = 0;
    let followerRows = 0;

    if (!resolveOnly) {
      for (let ji = 0; ji < todo.length; ji++) {
        const job = todo[ji];
        // 预算用完 → 剩下的交给下一次调用。判断放在每个 sheet 开头，保证当前 sheet 要么没开始、要么整段写完。
        if (leftMs() < 20_000) {
          remaining = todo.slice(ji).map((j) => j.sheet);
          break;
        }
        const rows: RegRow[] = [];

        if (job.kind === "JIANLIAN") {
          const sid = mainOptional(job.sheet);
          if (!sid) {
            missing.push(job.sheet);
            continue;
          }
          // 先读表头找「粉丝量」列：各人的建联表列位并不完全一致，写死列号迟早读错
          let followerIdx = -1;
          try {
            const header = await readRange(token, mainToken, `${sid}!A1:Z1`);
            followerIdx = (header[0] ?? []).findIndex((c) => FOLLOWER_HEADER_RE.test(cellText(c)));
          } catch {
            /* 读不到表头就当没有粉丝量列，不影响主流程 */
          }
          // 26 列 × 180 行 ≈ 4680 cells，低于飞书 ~5000 上限
          const raw = await readRange(token, mainToken, `${sid}!A2:Z`, 180);
          for (let i = 0; i < raw.length; i++) {
            const r = raw[i] ?? [];
            const handleRaw = cellText(r[3]);
            const nicknameRaw = cellText(r[4]);
            const vid = readVid(r[15]);
            const handleNorm = normalizeName(handleRaw);
            const nicknameNorm = normalizeName(nicknameRaw);
            if (!handleNorm && !nicknameNorm && !vid) continue;
            rows.push({
              source: "JIANLIAN",
              source_sheet: job.sheet,
              row_number: i + 2,
              role: "BD",
              staff_name: job.staffName,
              staff_active: job.active,
              register_date: parseDate(r[13]),
              sample_date: parseDate(r[1]),
              country: readSite(r[2]),
              handle_raw: handleRaw,
              handle_norm: handleNorm,
              nickname_raw: nicknameRaw,
              nickname_norm: nicknameNorm,
              vid,
              registered_sku: cellText(r[10]) || null,
              follower_count: followerIdx >= 0 ? parseFollowerCount(r[followerIdx]) : null,
            });
          }
        } else if (job.kind === "OLD") {
          const sid = mainOptional(job.sheet);
          if (!sid) {
            missing.push(job.sheet);
            continue;
          }
          // 列同「建联-*」：A 负责同事 B 发样日期 C 站点 D 用户名 E 昵称 K SKU N 登记日期 P VID；第 1 行「必填」、第 2 行表头
          const raw = await readRange(token, mainToken, `${sid}!A3:P`, 300);
          for (let i = 0; i < raw.length; i++) {
            const r = raw[i] ?? [];
            const bd = cellText(r[0]);
            const handleRaw = cellText(r[3]);
            const nicknameRaw = cellText(r[4]);
            const vid = readVid(r[15]);
            const handleNorm = normalizeName(handleRaw);
            const nicknameNorm = normalizeName(nicknameRaw);
            if (!handleNorm && !nicknameNorm && !vid) continue;
            if (!bd || !staffNames.has(bd)) {
              oldSkipped.set(bd || "(空)", (oldSkipped.get(bd || "(空)") ?? 0) + 1);
              continue;
            }
            rows.push({
              source: "JIANLIAN",
              source_sheet: job.sheet,
              row_number: i + 3,
              role: "BD",
              staff_name: bd,
              staff_active: activeByName.get(bd) ?? false,
              register_date: parseDate(r[13]),
              sample_date: parseDate(r[1]),
              country: readSite(r[2]),
              handle_raw: handleRaw,
              handle_norm: handleNorm,
              nickname_raw: nicknameRaw,
              nickname_norm: nicknameNorm,
              vid,
              registered_sku: cellText(r[10]) || null,
              follower_count: null,
            });
          }
        } else if (job.kind === "ARCHIVE") {
          // 归档 sheet 是固定名字，读不到就是配置不对（不像每人一张的 sheet 可能真被删）。
          // 这里抛错而不是记进 missing：静默少读两万行历史登记，归属会大面积改判且没人知道。
          const sid = mainRequired(LOG_SHEET_TITLE);
          const raw = await readRange(token, mainToken, `${sid}!M3:S`);
          for (let i = 0; i < raw.length; i++) {
            const r = raw[i] ?? [];
            const bd = cellText(r[0]) || "原数据";
            const nicknameRaw = cellText(r[3]);
            const vid = readVid(r[4]);
            const nicknameNorm = normalizeName(nicknameRaw);
            if (!nicknameNorm && !vid) continue;
            // P 列「达人名字」实际是用户名（负责人 2026-12-04 定 D2；21,153 行里 99.93% 是用户名格式）。
            // **变更**：像用户名的同时写进 handle（按用户名匹配），昵称照旧保留作后备；含空格等不像用户名的只当昵称。
            const looksHandle = /^@?[a-z0-9._]{2,30}$/.test(nicknameNorm);
            rows.push({
              source: "ARCHIVE",
              source_sheet: LOG_SHEET_TITLE,
              row_number: i + 3,
              role: "BD",
              staff_name: bd,
              staff_active: activeByName.get(bd) ?? false,
              register_date: parseDate(r[1]),
              sample_date: null,
              country: readSite(r[2]),
              handle_raw: looksHandle ? nicknameRaw : "",
              handle_norm: looksHandle ? nicknameNorm : "",
              nickname_raw: nicknameRaw,
              nickname_norm: nicknameNorm,
              vid,
              registered_sku: cellText(r[6]) || null,
              follower_count: null,
            });
          }
        } else {
          const sid = edOptional(job.sheet);
          if (!sid) {
            missing.push(job.sheet);
            continue;
          }
          const raw = await readRange(token, edToken, `${sid}!A2:H`);
          for (let i = 0; i < raw.length; i++) {
            const r = raw[i] ?? [];
            const who = cellText(r[1]);
            if (!who || who !== job.staffName) continue; // 与 feishu-read-editors 同规则：B 列同事须等于表名对应姓名
            const vid = readVid(r[6]);
            if (!vid) continue;
            const acctRaw = cellText(r[4]);
            rows.push({
              source: "EDITOR",
              source_sheet: job.sheet,
              row_number: i + 2,
              role: "EDITOR",
              staff_name: job.staffName,
              staff_active: job.active,
              register_date: parseDate(r[2]),
              sample_date: null,
              country: readSite(r[3]),
              handle_raw: "",
              handle_norm: "",
              nickname_raw: acctRaw,
              nickname_norm: normalizeName(acctRaw),
              vid,
              registered_sku: cellText(r[5]) || null,
              follower_count: null,
            });
          }
        }

        await rewriteSheet(job.sheet, rows);
        processed.push(job.sheet);
        writtenRows += rows.length;
        writtenVidRows += rows.filter((r) => r.vid).length;
        followerRows += rows.filter((r) => r.follower_count != null).length;
      }
    }

    const json = (b: unknown) =>
      new Response(JSON.stringify(b), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    const cjkList = Array.from(cjkSites.entries())
      .map(([site, rows]) => ({ site, rows }))
      .sort((a, b) => b.rows - a.rows)
      .slice(0, 20);

    // 读表这一趟到此为止：归属解析**永远单独一次调用**（resolve_only）。
    // 2026-11-28 读完最后一张 sheet 后接着解析，CPU/内存叠加触发 546 WORKER_RESOURCE_LIMIT。
    if (!resolveOnly) {
      return json({
        done: false,
        phase: "READ",
        processed,
        remaining,
        // remaining 为空 → 下一次只做归属解析
        next: remaining.length ? { sheets: remaining } : { resolve_only: true },
        registry_rows: writtenRows,
        registry_vid_rows: writtenVidRows,
        follower_rows: followerRows,
        missing_sheets: missing,
        old_sheet_skipped: Object.fromEntries(oldSkipped),
        unnamed_staff: unnamedStaff,
        disabled_sources: disabledSources,
        vid_precision_lost: vidPrecisionLost,
        cjk_sites: cjkList,
      });
    }

    // ---- 盘点「已经不属于任何数据源」的登记行（只报告，不删）----
    // 正常改名已经不会走到这里：改 sheet 名时（人员表或配置表）会就地把旧 source_sheet
    // UPDATE 成新名字，数据连续迁移，不产生孤儿（见 _shared/sheetRename.ts）。
    // 剩下的触发场景是人员表删了人、或某一路数据源被停用 —— 那属于「这批历史数据还要不要」
    // 的业务决定，代码不替人决定，更不自动删：这是六万行量级的历史登记，删错无法回滚。
    // 所以这里只出清单，不出 DELETE。
    const liveSheets = new Set(jobs.map((j) => j.sheet));
    const orphanSheets: string[] = [];
    {
      // 库里去重（creator_registry_source_sheets），不再把 7 万行读进函数
      const { data: existing, error } = await db.rpc("creator_registry_source_sheets");
      if (error) throw new Error(`盘点登记来源失败：${error.message}`);
      for (const sh of (existing ?? []) as string[]) if (sh && !liveSheets.has(sh)) orphanSheets.push(sh);
    }

    if (finishPart) {
      // ---- ③ FINISH：读暂存（不含 evidence）→ 昵称/用户名互冲检查 → 审查落库 → 替换正式表 ----
      const batchId = partBatch!;
      type Staged = { matchKey: string; ownerBd: string; country: string; displayName: string; firstDate: string | null; ownerLastDate: string | null };
      type SR = { match_key: string; owner_bd: string; country: string; display_name: string | null; first_register_date: string | null; owner_last_register_date: string | null };
      const staged: Record<"NICKNAME" | "HANDLE", Staged[]> = { NICKNAME: [], HANDLE: [] };
      const SPAGE = 1000;
      for (const kt of ["NICKNAME", "HANDLE"] as const) {
        const { count: total, error: ce } = await db
          .from("creator_ownership_next")
          .select("match_key", { count: "exact", head: true })
          .eq("batch_id", batchId)
          .eq("key_type", kt);
        if (ce) throw new Error(`读取归属暂存失败：${ce.message}`);
        if (!total) throw new Error(`${kt === "NICKNAME" ? "昵称" : "用户名"}暂存批次为空（可能已过期或被并发同步替换），请重新点「同步达人登记」`);
        const n = Math.ceil(total / SPAGE);
        const parts: Staged[][] = new Array(n);
        let np = 0;
        const readPart = async () => {
          while (np < n) {
            const p = np++;
            let rows: SR[] | null = null;
            let lastErr = "";
            for (let a = 0; a < 3 && !rows; a++) {
              const { data, error } = await db
                .from("creator_ownership_next")
                .select("match_key, owner_bd, country, display_name, first_register_date, owner_last_register_date")
                .eq("batch_id", batchId)
                .eq("key_type", kt)
                .order("country")
                .order("match_key")
                .range(p * SPAGE, p * SPAGE + SPAGE - 1);
              if (!error) { rows = (data ?? []) as SR[]; break; }
              lastErr = error.message;
              if (!isTransient(lastErr)) break;
              await new Promise((r) => setTimeout(r, 1000 * 2 ** a));
            }
            if (!rows) throw new Error(`读取归属暂存失败：${lastErr}`);
            parts[p] = rows.map((r) => ({
              matchKey: r.match_key, ownerBd: r.owner_bd, country: r.country, displayName: r.display_name ?? "",
              firstDate: r.first_register_date, ownerLastDate: r.owner_last_register_date,
            }));
          }
        };
        await Promise.all(Array.from({ length: 6 }, readPart));
        for (const pt of parts) staged[kt].push(...(pt ?? []));
        if (staged[kt].length !== total) throw new Error(`归属暂存读到 ${staged[kt].length} / ${total} 行，请重试`);
      }

    // 同一字符串同时作为昵称和用户名、归属不同 BD → KEYTYPE_CONFLICT
    const reviews: ReviewItem[] = [];
    const nickOwnerByKey = new Map(staged.NICKNAME.map((o) => [identityKey(o.country, o.matchKey), o]));
    for (const h of staged.HANDLE) {
      const n = nickOwnerByKey.get(identityKey(h.country, h.matchKey));
      if (n && n.ownerBd !== h.ownerBd) {
        reviews.push({
          reviewKey: `KEYTYPE:${identityKey(h.country, h.matchKey)}`,
          type: "KEYTYPE_CONFLICT",
          subject: n.displayName || h.displayName,
          // 带上国家与两边各自的建联日期：人在审查页要判「归谁」，光看两个名字判不了，
          // 必须知道各自是什么时候、在哪个站点登记的。
          detail: {
            keyType: "BOTH",
            country: h.country || n.country,
            matchKey: h.matchKey,
            nicknameOwner: n.ownerBd,
            nicknameFirstDate: n.firstDate,
            nicknameLastDate: n.ownerLastDate,
            nicknameDisplay: n.displayName,
            handleOwner: h.ownerBd,
            handleFirstDate: h.firstDate,
            handleLastDate: h.ownerLastDate,
            handleDisplay: h.displayName,
          },
          defaultResolution: `匹配时昵称归属优先，归 ${n.ownerBd}`,
          auto: true,
        });
      }
    }

      // 先落审查再替换：任何一步失败正式表都保持上一版，调用方重试本步无副作用
      if (reviews.length) await persistRunArtifacts(db, { rows: [], reviews, newAliases: [] });
      let ownershipKeys = 0;
      {
        const { data, error } = await db.rpc("swap_creator_ownership", { p_batch: batchId });
        if (error) throw new Error(`替换归属表失败（正式表保持上一版）：${error.message}`);
        ownershipKeys = Number(data ?? 0);
      }
      const { count: reviewsOpen } = await db
        .from("attribution_review")
        .select("id", { count: "exact", head: true })
        .eq("status", "OPEN");
      const { count: bdTotalFinish } = await db
        .from("creator_registry")
        .select("id", { count: "exact", head: true })
        .eq("role", "BD");
      // 报表口径统一成「整张登记表有多少行」：分片之后内存里只有最后一片，
      // 而归属解析只读 BD 行，两个数都不能代表全库，所以单独 count 一次。
      const { count: registryTotal } = await db
        .from("creator_registry")
        .select("id", { count: "exact", head: true });

      return json({
        done: true,
        phase: "RESOLVE",
        processed,
        remaining: [],
        registry_rows: registryTotal ?? 0,
        registry_bd_rows: bdTotalFinish ?? 0,
        registry_vid_rows: writtenVidRows,
        registry_rows_written: writtenRows,
        ownership_keys: ownershipKeys,
        reviews_open: reviewsOpen ?? 0,
        missing_sheets: missing,
        // 人员表没填 sheet 名、模板也生成不出名字的同事
        unnamed_staff: unnamedStaff,
        // 配置表里被停用、这一轮整个没读的数据源
        disabled_sources: disabledSources,
        // 库里还留着、但已经不属于任何数据源的 source_sheet。
        // 改名已由 sheetRename 就地迁移，所以这里不空通常意味着人员表删过人或数据源被停用。
        orphan_sheets: orphanSheets,
        vid_precision_lost: vidPrecisionLost,
        follower_rows: followerRows,
        cjk_sites: cjkList,
      });
    }

    // ---- 归属解析：从**数据库**读全部 BD 登记行（分片跑完后内存里只有最后一片）----
    const PAGE = 1000;
    const bdRows: Array<{
      staff_name: string;
      country: string;
      nickname_raw: string;
      nickname_norm: string;
      handle_raw: string;
      handle_norm: string;
      register_date: string | null;
      sample_date: string | null;
      source_sheet: string;
      row_number: number | null;
      follower_count: number | null;
      vid: string | null;
    }> = [];
    // 1202.451：原来 60 页串行读（6 万行 BD 登记）+ 解析 + 写暂存超过 150 秒，12-01 23:05 定时同步 504 IDLE_TIMEOUT、
    // 22:59 手动那次暂存写到 33,000 键被掐断 → 归属表停在 12-01 16:53 那版。先 count，再 6 路并发按页读，顺序仍按 id。
    const BD_COLS = "staff_name, country, nickname_raw, nickname_norm, handle_raw, handle_norm, register_date, sample_date, source_sheet, row_number, follower_count, vid";
    const groupSites = RESOLVE_GROUPS[resolveGroup]; // undefined = 最后一组「其余站点」（country 列 NOT NULL，not in 不漏行）
    const namedSites = `(${RESOLVE_GROUPS.flat().join(",")})`;
    const cntQ = db.from("creator_registry").select("id", { count: "exact", head: true }).eq("role", "BD");
    const { count: bdTotal, error: cntErr } = await (groupSites ? cntQ.in("country", groupSites) : cntQ.not("country", "in", namedSites));
    if (cntErr) throw new Error(`统计登记表行数失败：${cntErr.message}`);
    // 多读一页兜底：count 与读取之间若有新行写入，最后一页不满即说明已读完
    const pageCount = Math.ceil((bdTotal ?? 0) / PAGE) + 1;
    const pages: (typeof bdRows)[] = new Array(pageCount);
    let nextPage = 0;
    const readPage = async () => {
      while (nextPage < pageCount) {
        const p = nextPage++;
        const from = p * PAGE;
        let lastErr = "";
        for (let a = 0; a < 3; a++) {
          const q = db.from("creator_registry").select(BD_COLS).eq("role", "BD");
          const { data, error } = await (groupSites ? q.in("country", groupSites) : q.not("country", "in", namedSites))
            .order("id")
            .range(from, from + PAGE - 1);
          if (!error) { pages[p] = (data ?? []) as typeof bdRows; lastErr = ""; break; }
          lastErr = error.message;
          if (!isTransient(lastErr)) break;
          await new Promise((r) => setTimeout(r, 1000 * 2 ** a));
        }
        if (lastErr) throw new Error(`读取登记表失败：${lastErr}`);
      }
    };
    await Promise.all(Array.from({ length: 6 }, readPage));
    if ((pages[pageCount - 1]?.length ?? 0) === PAGE) throw new Error("读取登记表时行数在变（有别的同步正在写），请稍后重试");
    for (const pg of pages) bdRows.push(...(pg ?? []));

    // ---- 「回收过素材」判定（1201.439：只发样没回收素材的照常归 BD，记 evidence.ownerRecovered=false，归因单列「BD-账号（无素材）」）----
    // 同一 BD、同一站点下，出现在同一行里的昵称与用户名视为同一个达人（并查集连起来）；
    // 看全部历史：这个达人只要有一行登记了 VID 就算回收过。
    const parent = new Map<string, string>();
    const find = (x: string): string => { let p = parent.get(x) ?? x; if (p !== x) { p = find(p); parent.set(x, p); } return p; };
    const union = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    const nodeOf = (r: { staff_name: string; country: string }, t: "N" | "H", k: string) => `${r.staff_name}\u001f${r.country}\u001f${t}:${k}`;
    for (const r of bdRows) {
      const ks = [r.nickname_norm ? nodeOf(r, "N", r.nickname_norm) : "", r.handle_norm ? nodeOf(r, "H", r.handle_norm) : ""].filter(Boolean);
      for (const k of ks) if (!parent.has(k)) parent.set(k, k);
      if (ks.length === 2) union(ks[0], ks[1]);
    }
    const recoveredRoots = new Set<string>();
    for (const r of bdRows) {
      if (!r.vid) continue;
      const k = r.nickname_norm ? nodeOf(r, "N", r.nickname_norm) : r.handle_norm ? nodeOf(r, "H", r.handle_norm) : "";
      if (k) recoveredRoots.add(find(k));
    }
    const recoveredOf = (r: (typeof bdRows)[number], t: "N" | "H", k: string) => recoveredRoots.has(find(nodeOf(r, t, k)));

    // ---- 保护期归属解析（仅 BD 行；NICKNAME / HANDLE 各一遍）----
    const nickGroups = new Map<string, RegistryEntry[]>();
    const handleGroups = new Map<string, RegistryEntry[]>();
    // 1204.551：发样日与登记日各算一次接触（与引擎 ownerTimeline 同口径；原来只取 登记日 ?? 发样日）
    // 1205.555：同一达人键下「同一同事 + 同一日期」只留一条（recovered 取或）。旧建联表并入后 8.5 万行、单键最多 389 条，
    // 解析撞 546 WORKER_RESOURCE_LIMIT；同人同日重复对时间线判定无影响（本地用线上 85,397 行核对 46,733 个归属逐键一致）。
    // 1205.574：12-05 起 RESOLVE 再次 546（9 万行）。分组循环原来每个日期都重算 identityKey（NFKC + 正则）与并查集 find，
    // 且先建对象再去重 → 改为每行只算一次键与 recovered、站点归一化按站点缓存、重复先判再建对象，粉丝量同一遍收集。
    // 结果与原写法逐键一致（本地用线上 90,021 行核对）。
    const sitePrefix = new Map<string, string>();
    const keyOf = (country: string, norm: string) => {
      let p = sitePrefix.get(country);
      if (p === undefined) { p = identityKey(country, ""); sitePrefix.set(country, p); }
      return p + norm; // = identityKey(country, norm)
    };
    const seenEntry = new Map<string, RegistryEntry>();
    const pushEntry = (groups: Map<string, RegistryEntry[]>, t: "N" | "H", groupKey: string, staff: string, date: string | null, recovered: boolean, make: () => RegistryEntry) => {
      const dk = `${t}\u001e${groupKey}\u001e${staff}\u001e${date ?? ""}`;
      const prev = seenEntry.get(dk);
      if (prev) {
        if (recovered) prev.recovered = true;
        return;
      }
      const e = make();
      seenEntry.set(dk, e);
      const arr = groups.get(groupKey);
      if (arr) arr.push(e); else groups.set(groupKey, [e]);
    };
    // 昵称 → 已知粉丝量（同名多行取最大值，缺失为 null）
    const followerByNick = new Map<string, number>();
    for (const r of bdRows) {
      const sd = r.sample_date || null, rd = r.register_date || null;
      const dates: Array<string | null> = sd && rd ? (sd === rd ? [sd] : [sd, rd]) : [sd ?? rd];
      if (!handlePart && r.nickname_norm) {
        const gk = keyOf(r.country, r.nickname_norm);
        const rec = recoveredOf(r, "N", r.nickname_norm);
        for (const date of dates) {
          pushEntry(nickGroups, "N", gk, r.staff_name, date, rec, () => ({ matchKey: r.nickname_norm, staff: r.staff_name, date, sheet: r.source_sheet, rowNumber: r.row_number, display: r.nickname_raw, country: r.country, recovered: rec }));
        }
        if (r.follower_count != null) followerByNick.set(gk, Math.max(followerByNick.get(gk) ?? 0, r.follower_count));
      }
      if (handlePart && r.handle_norm) {
        const gk = keyOf(r.country, r.handle_norm);
        const rec = recoveredOf(r, "H", r.handle_norm);
        for (const date of dates) {
          pushEntry(handleGroups, "H", gk, r.staff_name, date, rec, () => ({ matchKey: r.handle_norm, staff: r.staff_name, date, sheet: r.source_sheet, rowNumber: r.row_number, display: r.handle_raw, country: r.country, recovered: rec }));
        }
      }
    }
    seenEntry.clear();
    parent.clear();
    recoveredRoots.clear();
    const bdRowCount = bdRows.length;
    bdRows.length = 0; // 9 万行原始登记不再需要，先放掉内存再做解析与写入

    // 1204.551（负责人 12-04 N4/D10，**变更**）：只有登记当天是站点负责人才有保护期；站点交接后继任者首次接触直接接手
    const perms = new Map<string, SitePermission[]>();
    const hos = new Map<string, Handover[]>();
    {
      const [{ data: pr, error: pe }, { data: hr, error: he }] = await Promise.all([
        db.from("staff_site_permissions").select("staff_name, country, start_date, end_date"),
        db.from("site_handovers").select("country, from_bd, to_bd, handover_date"),
      ]);
      if (pe) throw new Error(`读取站点权限失败：${pe.message}`);
      if (he) throw new Error(`读取站点交接失败：${he.message}`);
      for (const r of (pr ?? []) as Array<{ staff_name: string; country: string; start_date: string; end_date: string | null }>) {
        const k = (r.country ?? "").toUpperCase();
        perms.set(k, [...(perms.get(k) ?? []), { staff: r.staff_name, country: k, start: r.start_date, end: r.end_date }]);
      }
      for (const r of (hr ?? []) as Array<{ country: string; from_bd: string; to_bd: string; handover_date: string }>) {
        const k = (r.country ?? "").toUpperCase();
        hos.set(k, [...(hos.get(k) ?? []), { fromBd: r.from_bd, toBd: r.to_bd, date: r.handover_date }]);
      }
    }
    const writeNext = async (batchId: string, rows: Array<Record<string, unknown>>) => {
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500).map((r) => ({ batch_id: batchId, ...r }));
        await withRetry("写入归属暂存表失败", async () => await db.from("creator_ownership_next").insert(chunk));
      }
    };

    // 重试本组时（546 / 网关超时）先清掉本批本组已写的行，避免重复；只清本组，别组已写好的不动
    const clearStagedGroup = async (batchId: string, keyType: "NICKNAME" | "HANDLE") =>
      await withRetry("清理归属暂存失败", async () => {
        const q = db.from("creator_ownership_next").delete().eq("batch_id", batchId).eq("key_type", keyType);
        return await (groupSites ? q.in("country", groupSites) : q.not("country", "in", namedSites));
      });
    const lastGroup = resolveGroup === RESOLVE_GROUP_COUNT - 1;

    if (!handlePart) {
      // ---- ① 昵称 ----
      const nickRes = resolveOwnership(nickGroups, "NICKNAME", PROTECTION_DAYS, { perms, handovers: hos });
      nickGroups.clear();
      // 先写暂存表，全部写完再由 FINISH 一个事务替换（swap_creator_ownership）；中途失败正式表保持上一版，残留 1 天后清掉
      const batchId = partBatch ?? crypto.randomUUID();
      if (partBatch) await clearStagedGroup(batchId, "NICKNAME");
      await writeNext(batchId, nickRes.owners.map((o) => ({
        key_type: "NICKNAME",
        ...ownRow(o),
        follower_count: followerByNick.get(identityKey(o.country, o.matchKey)) ?? null,
      })));
      await persistRunArtifacts(db, { rows: [], reviews: nickRes.reviews, newAliases: [] });
      return json({
        done: false,
        phase: "RESOLVE_NICKNAME",
        processed,
        remaining: [],
        registry_vid_rows: writtenVidRows,
        resolve_group: resolveGroup,
        nickname_keys: nickRes.owners.length,
        next: lastGroup
          ? { resolve_only: true, resolve_part: "HANDLE", resolve_group: 0, batch_id: batchId }
          : { resolve_only: true, resolve_part: "NICKNAME", resolve_group: resolveGroup + 1, batch_id: batchId },
      });
    }

    // ---- ② 用户名 → 写暂存 → 最后一组做完交给 FINISH 替换 ----
    const batchId = partBatch!;
    const handleRes = resolveOwnership(handleGroups, "HANDLE", PROTECTION_DAYS, { perms, handovers: hos });
    handleGroups.clear();
    await clearStagedGroup(batchId, "HANDLE");
    await writeNext(batchId, handleRes.owners.map((o) => ({ key_type: "HANDLE", ...ownRow(o) })));
    if (handleRes.reviews.length) await persistRunArtifacts(db, { rows: [], reviews: handleRes.reviews, newAliases: [] });
    return json({
      done: false,
      phase: "RESOLVE_HANDLE",
      processed,
      remaining: [],
      registry_vid_rows: writtenVidRows,
      resolve_group: resolveGroup,
      handle_keys: handleRes.owners.length,
      registry_bd_rows: bdRowCount,
      next: lastGroup
        ? { resolve_only: true, resolve_part: "FINISH", batch_id: batchId }
        : { resolve_only: true, resolve_part: "HANDLE", resolve_group: resolveGroup + 1, batch_id: batchId },
    });
  } catch (e) {
    const status = (e as Error & { status?: number }).status ?? 400;
    console.error("attribution-sync-creators", e);
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

function ownRow(o: {
  matchKey: string;
  ownerBd: string;
  country: string;
  displayName: string;
  firstDate: string | null;
  ownerLastDate: string | null;
  transferCount: number;
  evidence: unknown;
}) {
  return {
    match_key: o.matchKey,
    display_name: o.displayName,
    country: o.country,
    owner_bd: o.ownerBd,
    first_register_date: o.firstDate,
    owner_last_register_date: o.ownerLastDate,
    transfer_count: o.transferCount,
    // 1205.555：有 steps（新口径）时 timeline 与之重复，且只有在没有 steps 时才被读取（attribution-feishu 判定过程）→ 不存，归属表体积约减半
    evidence: (() => {
      const ev = o.evidence as { steps?: unknown[]; timeline?: unknown } | null;
      if (!ev?.steps?.length) return o.evidence;
      const { timeline: _t, ...rest } = ev;
      return rest;
    })(),
    resolved_at: new Date().toISOString(),
  };
}
