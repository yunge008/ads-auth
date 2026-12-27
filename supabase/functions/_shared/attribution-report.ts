// 归因报表模块：上下文加载 / 引擎产物落库 / 汇总聚合 / 月度报表构建。
// attribution-run 与 attribution-feishu(write-progress)、attribution-upload(finalize/get) 共用，
// 避免 Edge Function 之间 HTTP 互调。
import { loadStaffStatus, onStaff } from "./onStaff.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { isAuthOnlyStaff } from "./authOnly.ts";
import {
  type AttrContext,
  type CreatorActions,
  type AttrInputRow,
  type AttrRowResult,
  type AttrRunResult,
  type Handover,
  type MatchType,
  type NewAlias,
  type ReviewItem,
  type Role,
  type SitePermission,
  type VidRegistration,
  attributeRows,
  pairResults,
  identityKey,
  normalizeCreativeType,
  normalizeName,
  vidToPostedAt,
  buildWhitelistIndex,
  matchWhitelist,
  whitelistKey,
  whitelistPrefix,
  type WhitelistRule,
  mapHandlesToNicknames,
} from "./attribution.ts";

/**
 * 用户视图 KPI 阈值：同事×站点归因 GMV 低于该值不展示、不计入 KPI。
 * 0 = 关闭阈值，全部格子都计入（2026-09-09 按项目负责人要求暂时关闭，前端在阈值 <=0 时不显示相关提示）。
 */
export const KPI_MIN_SITE_USD = 0;

// ---------- 分页工具 ----------

const PAGE = 1000;

/**
 * 分页读全表。**每个调用方都必须带 `.order(<唯一列>)`**：
 * LIMIT/OFFSET 不带 ORDER BY 时，Postgres 不保证两次请求的行序一致（并行顺序扫描尤其会变），
 * 结果是翻页之间既可能重复、也可能整段漏掉行——而漏掉登记数据的表现就是「大批达人归不上」。
 */
async function pageAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) break;
    from += PAGE;
  }
  return out;
}

// ---------- 上下文加载 ----------

export type StaffMeta = Map<string, { role: Role; active: boolean; left_date: string | null }>; // key: `${name}|${role}`

export async function loadStaffMeta(db: SupabaseClient): Promise<StaffMeta> {
  const m: StaffMeta = new Map();
  for (const r of await loadStaffStatus(db)) if (!isAuthOnlyStaff(r.name)) m.set(`${r.name}|${r.role}`, { ...r, role: r.role as Role });
  return m;
}

/**
 * 上下文加载。
 *
 * `scope.country` 给定时只加载那个站点的登记/归属/别名/交接数据——判定分片是按站点切的，
 * 全量上下文（登记表六万行 + 归属表三万行）每片都解析一遍同样会吃掉 CPU 配额。
 * 唯一的例外是 VID 强匹配：引擎允许「VID 登记在别的站点」也算命中，收窄站点会漏，
 * 所以调用方要把 `scope.extraVidRegs` 一起传进来（由 attribution_vid_regs_for_country 捞出）。
 */
export type AttrContextScope = {
  country?: string;
  /** YYYY-MM：白名单按月生效（快照按月跑） */
  month?: string;
  extraVidRegs?: {
    registry: Array<{ vid: string; staff_name: string; role: string; register_date: string | null; country: string }>;
    vid_map: Array<{ vid: string; staff_name: string; source_type: string; country: string }>;
  };
};

/** VID 登记行的回收日期（见 loadAttrContext 里的说明）；null = 无法确定，不算回收 */
export function recoveryDate(register: string | null, sample: string | null, vid: string): string | null {
  if (register) return register;
  const posted = vidToPostedAt(vid);
  const pd = posted ? posted.toISOString().slice(0, 10) : null;
  if (sample && pd) return sample > pd ? sample : pd;
  return sample ?? pd;
}

export async function loadAttrContext(db: SupabaseClient, scope?: AttrContextScope): Promise<AttrContext> {
  const only = scope?.country;
  /** 有站点范围时给查询加上 country 过滤；没有就原样返回。 */
  const scoped = <T extends { eq: (c: string, v: string) => T }>(q: T): T => (only ? q.eq("country", only) : q);
  // 1) VID 登记：staff_vid_map（无日期）∪ creator_registry（含日期与归档）
  const vidRegs = new Map<string, VidRegistration[]>();
  const addReg = (vid: string, reg: VidRegistration) => {
    if (!vid) return;
    const arr = vidRegs.get(vid) ?? [];
    // 同 (staff, role) 去重，保留日期较新的
    const idx = arr.findIndex((r) => r.staff === reg.staff && r.role === reg.role);
    if (idx >= 0) {
      const minSample = [arr[idx].sampleDate, reg.sampleDate].filter((d): d is string => !!d).sort()[0];
      const keys = [...new Set([...(arr[idx].creatorKeys ?? []), ...(reg.creatorKeys ?? [])])];
      const first = [arr[idx].firstRegisterDate, reg.registerDate].filter((d): d is string => !!d).sort()[0] ?? null;
      if ((reg.registerDate ?? "") > (arr[idx].registerDate ?? "")) arr[idx] = reg;
      arr[idx] = { ...arr[idx], firstRegisterDate: first, sampleDate: minSample ?? null, creatorKeys: keys };
    } else {
      arr.push({ ...reg, firstRegisterDate: reg.registerDate });
    }
    vidRegs.set(vid, arr);
  };

  const svm = await pageAll<{ country: string; staff_name: string; vid: string; source_type: string }>((f, t) =>
    scoped(db.from("staff_vid_map").select("country, staff_name, vid, source_type")).order("id").range(f, t),
  );
  for (const r of scope?.extraVidRegs?.vid_map ?? []) svm.push(r);
  for (const r of svm) {
    if (isAuthOnlyStaff(r.staff_name)) continue; // 「手动授权」只供执行授权，不参与归因
    addReg(r.vid, { staff: r.staff_name, role: r.source_type as Role, registerDate: null, country: r.country ?? "" });
  }
  const regRows = await pageAll<{
    vid: string;
    staff_name: string;
    role: string;
    register_date: string | null;
    country: string;
    sample_date?: string | null;
    nickname_norm?: string | null;
    handle_norm?: string | null;
  }>((f, t) =>
    scoped(db.from("creator_registry").select("vid, staff_name, role, register_date, country, sample_date, nickname_norm, handle_norm"))
      .neq("vid", "")
      .order("id")
      .range(f, t),
  );
  for (const r of scope?.extraVidRegs?.registry ?? []) regRows.push(r);
  for (const r of regRows) {
    if (isAuthOnlyStaff(r.staff_name)) continue;
    addReg(r.vid, {
      staff: r.staff_name,
      role: r.role as Role,
      registerDate: r.register_date,
      country: r.country ?? "",
      sampleDate: r.sample_date ?? null,
      creatorKeys: [r.nickname_norm, r.handle_norm].filter((n): n is string => !!n).map((n) => identityKey(r.country, n)),
    });
  }

  // 2) 建联表归属：NICKNAME 优先，HANDLE 补缺
  const ownership = new Map<string, { bd: string; keyType: "NICKNAME" | "HANDLE"; country: string; recovered?: boolean }>();
  // rec = evidence.ownerRecovered（1201.439 起写入；旧归属没有此字段 → 视为回收过）
  const ownRows = await pageAll<{ key_type: string; match_key: string; owner_bd: string; country: string; rec: boolean | null }>((f, t) =>
    scoped(db.from("creator_ownership").select("key_type, match_key, owner_bd, country, rec:evidence->ownerRecovered")).order("id").range(f, t),
  );
  for (const r of ownRows) {
    if (r.key_type !== "NICKNAME" || isAuthOnlyStaff(r.owner_bd)) continue;
    ownership.set(identityKey(r.country, r.match_key), { bd: r.owner_bd, keyType: "NICKNAME", country: r.country ?? "", recovered: r.rec !== false });
  }
  for (const r of ownRows) {
    const scoped = identityKey(r.country, r.match_key);
    if (r.key_type !== "HANDLE" || ownership.has(scoped) || isAuthOnlyStaff(r.owner_bd)) continue;
    ownership.set(scoped, { bd: r.owner_bd, keyType: "HANDLE", country: r.country ?? "", recovered: r.rec !== false });
  }

  // 3) 别名
  const manualAlias = new Map<string, { bd: string; country: string }>();
  const vidAlias = new Map<string, { bd: string; country: string }>();
  const aliasRows = await pageAll<{ alias_norm: string; bd_name: string; country: string; source: string }>((f, t) =>
    scoped(db.from("creator_alias").select("alias_norm, bd_name, country, source")).order("id").range(f, t),
  );
  for (const r of aliasRows) {
    if (isAuthOnlyStaff(r.bd_name)) continue;
    const rec = { bd: r.bd_name, country: r.country ?? "" };
    const scoped = identityKey(r.country, r.alias_norm);
    if (r.source === "MANUAL") manualAlias.set(scoped, rec);
    else vidAlias.set(scoped, rec);
  }

  // 4) 站点交接（按日期升序）
  const handovers = new Map<string, Handover[]>();
  const hRows = await pageAll<{ country: string; from_bd: string; to_bd: string; handover_date: string }>((f, t) =>
    scoped(db.from("site_handovers").select("country, from_bd, to_bd, handover_date")).order("id").range(f, t),
  );
  for (const r of hRows) {
    const arr = handovers.get(r.country) ?? [];
    arr.push({ fromBd: r.from_bd, toBd: r.to_bd, date: r.handover_date });
    handovers.set(r.country, arr);
  }
  for (const arr of handovers.values()) arr.sort((a, b) => a.date.localeCompare(b.date));

  // 5) 达人登记动作时间线：站点交接要按「新 BD 何时真正接手这个达人」判定，
  //    光有交接日不够，得知道 toBd 对这个具体达人在交接日之后有没有动过手。
  const creatorActions: CreatorActions = new Map();
  const creatorBdActions: CreatorActions = new Map();
  const creatorFirstSample = new Map<string, string>();
  // 达人 × BD 第一次回收素材的日期（登记 VID 的最早日期）：引擎按快照月末判「无素材」
  const creatorRecovered = new Map<string, string>();
  {
    const rows = await pageAll<{
      staff_name: string;
      country: string;
      nickname_norm: string | null;
      handle_norm: string | null;
      register_date: string | null;
      sample_date: string | null;
      vid: string | null;
      role: string | null;
    }>((f, t) =>
      scoped(db.from("creator_registry").select("staff_name, country, nickname_norm, handle_norm, register_date, sample_date, vid, role"))
        .order("id")
        .range(f, t),
    );
    // 回收判定与 attribution-sync-creators 同口径：同一 BD + 站点下，同一行出现的昵称与用户名连成同一个达人（并查集），
    // 这个达人任一行登记了 VID 就算该 BD 回收过 —— 昵称、用户名都认（负责人 2026-12-01）
    {
      const parent = new Map<string, string>();
      const find = (x: string): string => { let p = parent.get(x) ?? x; if (p !== x) { p = find(p); parent.set(x, p); } return p; };
      const nodes = (r: (typeof rows)[number]) =>
        [r.nickname_norm, r.handle_norm].filter((n): n is string => !!n).map((n) => `${identityKey(r.country, n)}\u001f${r.staff_name}`);
      const bdRows = rows.filter((r) => r.staff_name && r.role !== "EDITOR" && !isAuthOnlyStaff(r.staff_name));
      for (const r of bdRows) {
        const ks = nodes(r);
        for (const k of ks) if (!parent.has(k)) parent.set(k, k);
        if (ks.length === 2) { const a = find(ks[0]), b = find(ks[1]); if (a !== b) parent.set(a, b); }
      }
      // root → 最早回收日期。回收日期 = 登记日期；没填登记日期 → 用 B 列发样日期，但不早于该 VID 的发布日
      // （VID 高 32 位，UTC 日期；视频发布前不可能回收 → 不无限回溯）；两样都没有 → 只用发布日；仍没有 → 这行不算回收
      // （负责人 2026-12-02）
      const first = new Map<string, string>();
      for (const r of bdRows) {
        if (!r.vid) continue;
        const d = recoveryDate(r.register_date, r.sample_date, r.vid);
        if (!d) continue;
        for (const k of nodes(r)) {
          const root = find(k);
          const cur = first.get(root);
          if (cur === undefined || d < cur) first.set(root, d);
        }
      }
      for (const k of parent.keys()) {
        const d = first.get(find(k));
        if (d !== undefined) creatorRecovered.set(k, d);
      }
    }
    for (const r of rows) {
      const date = r.register_date ?? r.sample_date;
      if (!date || !r.staff_name || isAuthOnlyStaff(r.staff_name)) continue;
      for (const norm of [r.nickname_norm, r.handle_norm]) {
        if (!norm) continue;
        const key = identityKey(r.country, norm);
        const byStaff = creatorActions.get(key) ?? new Map<string, string[]>();
        const list = byStaff.get(r.staff_name) ?? [];
        list.push(date);
        byStaff.set(r.staff_name, list);
        creatorActions.set(key, byStaff);
      }
    }
    // 归属时间线（1204.549）：只算 BD，发样日与登记日都是一次接触（发样日起算 GMV，最后一次接触起算保护期）
    for (const r of rows) {
      if (!r.staff_name || r.role === "EDITOR" || isAuthOnlyStaff(r.staff_name)) continue;
      const dates = [r.sample_date, r.register_date].filter((d): d is string => !!d);
      if (!dates.length) continue;
      for (const norm of [r.nickname_norm, r.handle_norm]) {
        if (!norm) continue;
        const key = identityKey(r.country, norm);
        const byStaff = creatorBdActions.get(key) ?? new Map<string, string[]>();
        const list = byStaff.get(r.staff_name) ?? [];
        list.push(...dates);
        byStaff.set(r.staff_name, list);
        creatorBdActions.set(key, byStaff);
      }
    }
    // 昵称 → 同一行登记过的用户名：昵称键的时间线并入这些用户名下的全部动作（单跳，用户名键不反向并昵称）。
    // 例 jclyde（PH）：阿木 22 行昵称列填成了粉丝数（10.63 等）、用户名 jclyde_；李汝华的行昵称 jclyde + 用户名 jclyde_
    // → 广告表昵称「jclyde」的时间线要带上阿木 2025-05-16 起的发样，否则看不到他接触过（1204.549）。
    {
      const nickHandles = new Map<string, Set<string>>();
      for (const r of rows) {
        if (!r.staff_name || r.role === "EDITOR" || isAuthOnlyStaff(r.staff_name) || !r.nickname_norm || !r.handle_norm) continue;
        const nk = identityKey(r.country, r.nickname_norm);
        const hk = identityKey(r.country, r.handle_norm);
        if (nk === hk) continue;
        const set = nickHandles.get(nk) ?? new Set<string>();
        set.add(hk);
        nickHandles.set(nk, set);
      }
      const merged = new Map<string, Map<string, string[]>>();
      for (const [nk, hks] of nickHandles) {
        const out = new Map<string, string[]>();
        for (const k of [nk, ...hks]) {
          for (const [staff, list] of creatorBdActions.get(k) ?? []) out.set(staff, [...(out.get(staff) ?? []), ...list]);
        }
        merged.set(nk, out);
      }
      for (const [nk, m] of merged) creatorBdActions.set(nk, m);
      // N1′（1204.550）：BD × 达人最早发样日（只算发样日，不算登记日）；昵称键同样并入同一行的用户名
      const firstByKey = new Map<string, Map<string, string>>(); // 达人键 → 同事 → 最早发样日
      for (const r of rows) {
        if (!r.staff_name || r.role === "EDITOR" || isAuthOnlyStaff(r.staff_name) || !r.sample_date) continue;
        for (const norm of [r.nickname_norm, r.handle_norm]) {
          if (!norm) continue;
          const k = identityKey(r.country, norm);
          const m = firstByKey.get(k) ?? new Map<string, string>();
          const cur = m.get(r.staff_name);
          if (!cur || r.sample_date < cur) m.set(r.staff_name, r.sample_date);
          firstByKey.set(k, m);
        }
      }
      for (const [k, m] of firstByKey) {
        const all = new Map(m);
        for (const hk of nickHandles.get(k) ?? []) {
          for (const [staff, d] of firstByKey.get(hk) ?? []) {
            const cur = all.get(staff);
            if (!cur || d < cur) all.set(staff, d);
          }
        }
        for (const [staff, d] of all) creatorFirstSample.set(`${k}\u001f${staff}`, d);
      }
    }
    // 每个 (达人, 同事) 的日期升序去重，applyHandover 靠顺序取「第一次动作」
    for (const m of [creatorActions, creatorBdActions]) {
      for (const byStaff of m.values()) {
        for (const [staff, list] of byStaff) {
          byStaff.set(staff, Array.from(new Set(list)).sort());
        }
      }
    }
  }

  // 5b) 接口来源用户名 → 昵称对照（阶段 B ②，D1，**变更**；只在本月有已生效的接口上传时才做，Excel 月份零影响）
  await mapApiHandles(db, scope, { ownership, manualAlias, vidAlias, creatorBdActions, creatorFirstSample, creatorRecovered });

  // 6) 站点权限区间：A5 的「VID 双登记归谁」要按「谁是该站点当前负责人」判。
  //    表为空 = 规则判不了任何冲突 → 全部落到人工判定，这正是「不设兜底」想要的行为。
  const sitePermissions = new Map<string, SitePermission[]>();
  {
    const rows = await pageAll<{ staff_name: string; country: string; start_date: string; end_date: string | null }>(
      (f, t) =>
        scoped(db.from("staff_site_permissions").select("staff_name, country, start_date, end_date"))
          .order("id")
          .range(f, t),
    );
    for (const r of rows) {
      const key = (r.country ?? "").toUpperCase();
      const arr = sitePermissions.get(key) ?? [];
      arr.push({ staff: r.staff_name, country: key, start: r.start_date, end: r.end_date });
      sitePermissions.set(key, arr);
    }
  }

  // 7) 人工判定（审查表读回）
  // 值 "" = 人工判了「忽略（不归任何人）」：规则想归给某人时以人工为准
  const reviewOverrides = new Map<string, string>();
  const rvRows = await pageAll<{ review_key: string; manual_bd: string | null }>((f, t) =>
    db.from("attribution_review").select("review_key, manual_bd").eq("status", "RESOLVED").order("id").range(f, t),
  );
  for (const r of rvRows) reviewOverrides.set(r.review_key, r.manual_bd ?? "");

  // 8) 人工白名单（最高优先级）。表很小，不按站点收窄（规则可以「不限站点」）
  const whitelist = await loadWhitelistIndex(db);

  // 9) 自有账号（剪辑表「发布账号表」→ co_own_accounts）：没归到人的这类素材进「未归因自有素材」
  const ownAccounts = new Set<string>();
  {
    const { data, error } = await db.from("co_own_accounts").select("country, nickname, nk, handle, hk");
    if (error && !/does not exist|schema cache/i.test(error.message)) throw new Error(`读取自有账号失败：${error.message}`);
    for (const r of (data ?? []) as Array<{ country: string; nickname: string | null; nk: string | null; handle: string | null; hk: string | null }>) {
      for (const v of [r.nickname, r.nk, r.handle, r.hk]) {
        const k = whitelistKey("NICKNAME", v);
        if (k) ownAccounts.add(identityKey(r.country, k));
      }
    }
  }

  return { vidRegs, manualAlias, ownership, vidAlias, handovers, creatorActions, creatorBdActions, creatorFirstSample, creatorRecovered, reviewOverrides, sitePermissions, whitelist, month: scope?.month, ownAccounts };
}

/** 读启用中的白名单并建索引；用户名规则展开到登记昵称与 co_vid 的 VID。表不存在（migration 未跑）时视为空。 */
export async function loadWhitelistIndex(db: SupabaseClient) {
  const { data, error } = await db
    .from("attribution_whitelist")
    .select("id, dim, match_key, country, action, staff_name, month_from, month_to")
    .eq("enabled", true);
  if (error) {
    if (/does not exist|schema cache/i.test(error.message)) return undefined;
    throw new Error(`读取人工白名单失败：${error.message}`);
  }
  const rows = (data ?? []) as Array<{ id: string; dim: string; match_key: string; country: string; action: string; staff_name: string; month_from: string | null; month_to: string | null }>;
  if (!rows.length) return undefined;
  return indexWhitelistRules(db, rows);
}

/** 白名单行 → 规则 + 用户名展开 → 索引（loadWhitelistIndex 与「预览命中」共用） */
export async function indexWhitelistRules(
  db: SupabaseClient,
  rows: Array<{ id: string; dim: string; match_key: string; country: string; action: string; staff_name: string; month_from: string | null; month_to: string | null }>,
) {
  const { data: staff } = await db.from("staff_sheets").select("name, role");
  const roleOf = new Map<string, Role>();
  for (const r of (staff ?? []) as Array<{ name: string; role: string }>) if (!roleOf.has(r.name)) roleOf.set(r.name, r.role as Role);
  const rules: WhitelistRule[] = rows.map((r) => ({
    id: r.id,
    dim: r.dim as WhitelistRule["dim"],
    key: whitelistKey(r.dim as WhitelistRule["dim"], r.match_key),
    country: r.country ?? "",
    action: r.action as WhitelistRule["action"],
    staff: r.staff_name,
    role: roleOf.get(r.staff_name) ?? "BD",
    monthFrom: r.month_from,
    monthTo: r.month_to,
  }));
  const handles = [...new Set(rules.filter((r) => r.dim === "HANDLE").map((r) => r.key))];
  const handleNicks = new Map<string, Array<{ country: string; nick: string }>>();
  const handleVids = new Map<string, string[]>();
  if (handles.length) {
    const variants = handles.flatMap((h) => [h, `@${h}`]);
    const reg = await pageAll<{ handle_norm: string; nickname_norm: string | null; country: string }>((f, t) =>
      db.from("creator_registry").select("handle_norm, nickname_norm, country").in("handle_norm", variants).order("id").range(f, t),
    );
    for (const r of reg) {
      const h = whitelistKey("HANDLE", r.handle_norm);
      const nick = whitelistKey("NICKNAME", r.nickname_norm);
      if (!nick) continue;
      const arr = handleNicks.get(h) ?? [];
      if (!arr.some((x) => x.country === r.country && x.nick === nick)) arr.push({ country: r.country ?? "", nick });
      handleNicks.set(h, arr);
    }
    const cv = await pageAll<{ vid: string; handle: string }>((f, t) =>
      db.from("co_vid").select("vid::text, handle").in("handle", variants).order("vid").range(f, t),
    );
    for (const r of cv) {
      const h = whitelistKey("HANDLE", r.handle);
      handleVids.set(h, [...(handleVids.get(h) ?? []), String(r.vid)]);
    }
  }
  await expandWildcardHandles(db, rules, handleNicks, handleVids);
  return Object.assign(buildWhitelistIndex(rules, handleNicks, handleVids), { handleNicks, handleVids });
}

/** LIKE 里的 % _ \ 转义，前缀按字面匹配 */
const likePrefix = (p: string) => `${p.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * 用户名通配规则（如 winfamily*，1204）展开到具体用户名：
 *   · 建联登记的 用户名 → 昵称（GMV MAX 导出表只有昵称）
 *   · co_vid 与接口虚拟上传（source=api）的 VID → 用户名
 * 结果并入 handleNicks / handleVids，buildWhitelistIndex 按前缀挂到规则上。
 */
export async function expandWildcardHandles(
  db: SupabaseClient,
  rules: WhitelistRule[],
  handleNicks: Map<string, Array<{ country: string; nick: string }>>,
  handleVids: Map<string, string[]>,
) {
  const prefixes = [...new Set(rules.filter((r) => r.dim === "HANDLE").map((r) => whitelistPrefix("HANDLE", r.key)).filter((p): p is string => !!p))];
  if (!prefixes.length) return;
  const addNick = (hRaw: string, nickRaw: string | null, country: string) => {
    const h = whitelistKey("HANDLE", hRaw);
    const nick = whitelistKey("NICKNAME", nickRaw);
    if (!h || !nick || !prefixes.some((p) => h.startsWith(p))) return;
    const arr = handleNicks.get(h) ?? [];
    if (!arr.some((x) => x.country === country && x.nick === nick)) arr.push({ country, nick });
    handleNicks.set(h, arr);
  };
  const addVid = (hRaw: string, vid: string) => {
    const h = whitelistKey("HANDLE", hRaw);
    if (!h || !vid || !prefixes.some((p) => h.startsWith(p))) return;
    const arr = handleVids.get(h) ?? [];
    if (!arr.includes(vid)) arr.push(vid);
    handleVids.set(h, arr);
  };
  const { data: apiUps } = await db.from("ad_uploads").select("id").eq("source", "api");
  const apiIds = ((apiUps ?? []) as Array<{ id: string }>).map((u) => u.id);
  for (const p of prefixes) {
    for (const pat of [likePrefix(p), likePrefix(`@${p}`)]) {
      const reg = await pageAll<{ handle_norm: string; nickname_norm: string | null; country: string }>((f, t) =>
        db.from("creator_registry").select("handle_norm, nickname_norm, country").ilike("handle_norm", pat).order("id").range(f, t),
      );
      for (const r of reg) {
        addNick(r.handle_norm, r.nickname_norm, r.country ?? "");
        addNick(r.handle_norm, r.handle_norm, r.country ?? ""); // 用户名本身也可能就是昵称
      }
      const cv = await pageAll<{ vid: string; handle: string }>((f, t) =>
        db.from("co_vid").select("vid::text, handle").ilike("handle", pat).order("vid").range(f, t),
      );
      for (const r of cv) addVid(r.handle, String(r.vid));
    }
    if (apiIds.length) {
      const api = await pageAll<{ id: string; vid: string; account_name: string }>((f, t) =>
        db.from("ad_upload_agg_nz").select("id, vid, account_name").in("upload_id", apiIds).ilike("account_name", likePrefix(p)).order("id").range(f, t),
      );
      for (const r of api) addVid(r.account_name, String(r.vid ?? ""));
    }
  }
}

/**
 * 接口虚拟上传（source=api、status=READY）里的达人名是用户名（co_vid.handle）。用户名键在登记里查不到动作时，
 * 用同一 VID 在 co_vid 里的昵称对照（mapHandlesToNicknames）。没有生效的接口上传 → 直接返回，不读任何表。
 */
async function mapApiHandles(
  db: SupabaseClient,
  scope: AttrContextScope | undefined,
  ctx: Pick<AttrContext, "ownership" | "manualAlias" | "vidAlias" | "creatorBdActions" | "creatorFirstSample" | "creatorRecovered">,
): Promise<number> {
  let q = db.from("ad_uploads").select("id, country").eq("source", "api").eq("status", "READY");
  if (scope?.month) q = q.eq("month", scope.month);
  if (scope?.country) q = q.eq("country", scope.country);
  const { data: ups, error } = await q;
  if (error) {
    if (/column .*source.* does not exist|schema cache/i.test(error.message)) return 0;
    throw new Error(`读取接口上传失败：${error.message}`);
  }
  const uploads = (ups ?? []) as Array<{ id: string; country: string }>;
  if (!uploads.length) return 0;
  const vidHandle = new Map<string, { country: string; handle: string }>();
  for (const u of uploads) {
    const rows = await pageAll<{ vid: string | null; account_name: string | null }>((f, t) =>
      db.from("ad_upload_agg_nz").select("vid, account_name").eq("upload_id", u.id).neq("vid", "").order("id").range(f, t),
    );
    for (const r of rows) {
      const h = normalizeName(r.account_name);
      if (r.vid && h && /^\d{1,19}$/.test(r.vid)) vidHandle.set(r.vid, { country: u.country, handle: h });
    }
  }
  const pairs = new Map<string, Set<string>>();
  const vids = [...vidHandle.keys()];
  for (let i = 0; i < vids.length; i += 300) {
    const { data, error: e2 } = await db.from("co_vid").select("vid::text, nickname").in("vid", vids.slice(i, i + 300)).not("nickname", "is", null);
    if (e2) throw new Error(`读取 co_vid 昵称失败：${e2.message}`);
    for (const r of (data ?? []) as Array<{ vid: string | number; nickname: string | null }>) {
      const vh = vidHandle.get(String(r.vid));
      const nk = normalizeName(r.nickname);
      if (!vh || !nk) continue;
      const hk = identityKey(vh.country, vh.handle);
      const set = pairs.get(hk) ?? new Set<string>();
      set.add(identityKey(vh.country, nk));
      pairs.set(hk, set);
    }
  }
  return mapHandlesToNicknames(pairs, ctx);
}

// ---------- 引擎产物落库 ----------

export async function persistRunArtifacts(db: SupabaseClient, result: AttrRunResult): Promise<{ aliases: number; reviews: number }> {
  let aliases = 0;
  if (result.newAliases.length) {
    // 双保险：MANUAL 行永不被自动覆盖（引擎已跳过，再查一次防并发写入）
    const aliasByKey = new Map<string, NewAlias>();
    for (const a of result.newAliases) {
      aliasByKey.set(`${identityKey(a.country, a.aliasNorm)}\u001fVID_INFERRED`, a);
    }
    const aliasesToPersist = Array.from(aliasByKey.values());
    // 全表拉取 MANUAL 别名（人工判定表通常很小）比按 alias_norm 分块 .in() 更稳：
    // 大文件推断出的别名可能上千个、含中日文/emoji 昵称，chunked GET 请求的 URL 会被撑到超长导致网络层报错。
    const manualRows = await pageAll<{ alias_norm: string; country: string }>((f, t) =>
      db.from("creator_alias").select("alias_norm, country").eq("source", "MANUAL").order("id").range(f, t),
    );
    const manualNorms = new Set(manualRows.map((r) => identityKey(r.country, r.alias_norm)));
    const rows = aliasesToPersist
      .filter((a) => !manualNorms.has(identityKey(a.country, a.aliasNorm)))
      .map((a: NewAlias) => ({
        alias_norm: a.aliasNorm,
        alias_display: a.aliasDisplay,
        bd_name: a.bd,
        country: a.country,
        source: "VID_INFERRED",
        evidence_vids: a.evidenceVids.length,
        evidence: { vids: a.evidenceVids.slice(0, 50) },
      }));
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await db.from("creator_alias").upsert(rows.slice(i, i + 500), { onConflict: "country,alias_norm,source" });
      if (error) throw new Error(error.message);
    }
    aliases = rows.length;
  }

  if (result.reviews.length) {
    const now = new Date().toISOString();
    type Row = {
      review_key: string;
      review_type: ReviewItem["type"];
      subject: string;
      detail: unknown;
      default_resolution: string;
      last_seen_at: string;
      status?: "OPEN" | "AUTO";
    };
    const byKey = new Map<string, ReviewItem>();
    for (const r of result.reviews) byKey.set(r.reviewKey, r);
    const items = Array.from(byKey.values());
    // 人工判过的（RESOLVED）不动状态；只有「忽略」且规则也判不归任何人的，转成 AUTO —— 规则已覆盖，不必再留人工记录（负责人 2026-12-03）
    // 人工判过的通常只有几十条，整表拉 RESOLVED 比按 key 分块 .in() 稳（key 含 emoji/控制符，URL 易超长）
    const resolved = new Map<string, string | null>();
    const resolvedRows = await pageAll<{ review_key: string; manual_bd: string | null }>((f, t) =>
      db.from("attribution_review").select("review_key, manual_bd").eq("status", "RESOLVED").order("id").range(f, t),
    );
    for (const r of resolvedRows) resolved.set(r.review_key, r.manual_bd);
    const withStatus: Row[] = [];
    const keepStatus: Row[] = [];
    for (const r of items) {
      const row: Row = {
        review_key: r.reviewKey,
        review_type: r.type,
        subject: r.subject,
        detail: r.auto ? { ...(r.detail as object), auto: true } : r.detail,
        default_resolution: r.defaultResolution,
        last_seen_at: now,
      };
      const man = resolved.get(r.reviewKey);
      const ignoredSameAsRule = man === null && r.auto && (r.detail as { chosen?: string | null })?.chosen == null;
      if (man !== undefined && !ignoredSameAsRule) keepStatus.push(row);
      else withStatus.push({ ...row, status: r.auto ? "AUTO" : "OPEN" });
    }
    const upsert = async (rows: Row[]) => {
      for (let i = 0; i < rows.length; i += 500) {
        // onConflict 只更新 payload 内字段：keepStatus 那批不带 status，manual_bd / first_seen_at 始终不动
        const chunk = rows.slice(i, i + 500);
        let { error } = await db.from("attribution_review").upsert(chunk, { onConflict: "review_key" });
        // 20261203240000 未执行时 status 不认 AUTO：退回 OPEN（审查页按 detail.auto 识别），不让快照失败
        if (error && /check constraint|violates/i.test(error.message) && chunk.some((r) => r.status === "AUTO")) {
          ({ error } = await db.from("attribution_review").upsert(chunk.map((r) => (r.status === "AUTO" ? { ...r, status: "OPEN" as const } : r)), { onConflict: "review_key" }));
        }
        if (error) throw new Error(error.message);
      }
    };
    await upsert(withStatus);
    await upsert(keepStatus);
  }
  return { aliases, reviews: result.reviews.length };
}

// ---------- 汇总聚合 ----------

/** vids / creators = 该格子里去重后的归因 VID 数与归因达人昵称数，和 GMV 并列展示。 */
export type StaffCell = {
  country: string;
  gmv: number;
  cost: number;
  orders: number;
  vids: number;
  creators: number;
  counted: boolean;
};
export type StaffAgg = {
  staff_name: string;
  role: Role;
  active: boolean;
  gmv: number;
  cost: number;
  orders: number;
  counted_gmv: number;
  target_usd: number | null;
  progress: number | null;
  by_match: Partial<Record<MatchType, number>>;
  by_country: StaffCell[];
  /** 全站点合计的去重计数 */
  vids: number;
  creators: number;
};
export type BucketAgg = { gmv: number; cost: number; orders: number; rows: number; vids?: number; creators?: number };
export type AttributionReport = {
  period: { start: string; end: string };
  month?: string;
  kpi_threshold: number;
  staff: StaffAgg[];
  product_card: BucketAgg;
  /** 图片/直播（没归到人的；2026-12-01 起）+ 无法识别的创意类型（不归人，但金额照样统计） */
  other: BucketAgg;
  /** 未归因自有素材（2026-12-01 起；旧快照没有此字段） */
  own?: BucketAgg;
  unmatched: BucketAgg & { top: Array<{ country?: string; account_name: string; gmv: number; rows: number }> };
  /**
   * 每个非美元币种一行。`usd_rate` 为 null = 缺汇率、这些行未计入任何汇总；
   * 有值 = 已按 本币/usd_rate 折美元并计入，`gmv_usd` 是折算后的金额，供人工核对量级。
   */
  non_usd: Array<{ currency: string; gmv: number; cost: number; rows: number; usd_rate: number | null; gmv_usd: number }>;
  totals: { gmv: number; cost: number; orders: number; rows: number; vids: number; creators: number };
};

export type TargetMap = Map<string, number>; // `${staff}|${role}` ? target_usd
export type ExchangeRateMap = Map<string, number>; // currency ? USD rate

/** Load enabled front-end maintained USD conversion rates for the calculation. */
export async function loadExchangeRates(db: SupabaseClient): Promise<ExchangeRateMap> {
  const rows = await pageAll<{ currency: string; usd_rate: number; enabled: boolean }>((f, t) =>
    db.from("gmv_exchange_rates").select("currency, usd_rate, enabled").eq("enabled", true).order("currency").range(f, t),
  );
  const rates: ExchangeRateMap = new Map([["USD", 1]]);
  for (const row of rows) {
    const rate = Number(row.usd_rate);
    if (row.currency && Number.isFinite(rate) && rate > 0) rates.set(row.currency.toUpperCase(), rate);
  }
  return rates;
}


export async function loadTargets(db: SupabaseClient, month: string): Promise<TargetMap> {
  // month='*' = 每月沿用（绩效配置表无月份列时）；同一人同月有按月的行以按月为准
  const rows = await pageAll<{ staff_name: string; role: string; target_usd: number; month: string }>((f, t) =>
    db.from("gmv_targets").select("staff_name, role, target_usd, month").in("month", [month, "*"]).order("id").range(f, t),
  );
  const m: TargetMap = new Map();
  for (const r of rows) if (r.month === "*") m.set(`${r.staff_name}|${r.role}`, Number(r.target_usd) || 0);
  for (const r of rows) if (r.month !== "*") m.set(`${r.staff_name}|${r.role}`, Number(r.target_usd) || 0);
  return m;
}

/** 找出一批输入行里出现的、但 exchangeRates 未配置的币种（USD 恒有效）。 */
export function findMissingCurrencies(
  inputs: Array<{ currency: string }>,
  exchangeRates: ExchangeRateMap,
): string[] {
  const missing = new Set<string>();
  for (const input of inputs) {
    const cur = (input.currency || "USD").toUpperCase();
    if (!exchangeRates.get(cur)) missing.add(cur);
  }
  return Array.from(missing).sort();
}

export function aggregateResults(
  pairs: Array<{ input: AttrInputRow; result: AttrRowResult }>,
  opts: { period: { start: string; end: string }; month?: string; targets?: TargetMap; exchangeRates?: ExchangeRateMap; staffMeta?: StaffMeta },
): AttributionReport {
  const staffMap = new Map<string, StaffAgg>();
  const cellMap = new Map<string, StaffCell>(); // `${staff}|${role}|${country}`
  const productCard: BucketAgg = { gmv: 0, cost: 0, orders: 0, rows: 0 };
  const other: BucketAgg = { gmv: 0, cost: 0, orders: 0, rows: 0 };
  const own: BucketAgg = { gmv: 0, cost: 0, orders: 0, rows: 0 };
  const unmatched: BucketAgg = { gmv: 0, cost: 0, orders: 0, rows: 0 };
  const unmatchedTop = new Map<string, { account_name: string; gmv: number; rows: number }>();
  const nonUsd = new Map<string, { currency: string; gmv: number; cost: number; rows: number; usd_rate: number | null; gmv_usd: number }>();
  const totals = { gmv: 0, cost: 0, orders: 0, rows: 0, vids: 0, creators: 0 };

  for (const { input, result } of pairs) {
    const cur = (input.currency || "USD").toUpperCase();
    const rate = opts.exchangeRates?.get(cur) ?? (cur === "USD" ? 1 : 0);
    if (!rate) {
      const e = nonUsd.get(cur) ?? { currency: cur, gmv: 0, cost: 0, rows: 0, usd_rate: null, gmv_usd: 0 };
      e.gmv += input.grossRevenue;
      e.cost += input.cost;
      e.rows++;
      nonUsd.set(cur, e);
      continue;
    }
    // usd_rate 语义：1 美元 = 多少本币（如 THB 填 33）。折美元 = 本币金额 / 汇率。
    const gmvUsd = input.grossRevenue / rate;
    const costUsd = input.cost / rate;
    if (cur !== "USD") {
      const e = nonUsd.get(cur) ?? { currency: cur, gmv: 0, cost: 0, rows: 0, usd_rate: rate, gmv_usd: 0 };
      e.gmv += input.grossRevenue;
      e.cost += input.cost;
      e.gmv_usd += gmvUsd;
      e.rows++;
      nonUsd.set(cur, e);
    }
    totals.gmv += gmvUsd;
    totals.cost += costUsd;
    totals.orders += input.orders;
    if (!result.part) totals.rows++; // 按天拆开的行只在第一段计行数

    if (result.bucket === "PRODUCT_CARD") {
      productCard.gmv += gmvUsd;
      productCard.cost += costUsd;
      productCard.orders += input.orders;
      productCard.rows++;
      continue;
    }
    if (result.bucket === "OTHER") {
      other.gmv += gmvUsd;
      other.cost += costUsd;
      other.orders += input.orders;
      other.rows++;
      continue;
    }
    if (result.bucket === "OWN") {
      own.gmv += gmvUsd;
      own.cost += costUsd;
      own.orders += input.orders;
      own.rows++;
      continue;
    }
    if (result.bucket === "UNMATCHED") {
      unmatched.gmv += gmvUsd;
      unmatched.cost += costUsd;
      unmatched.orders += input.orders;
      unmatched.rows++;
      const norm = normalizeName(input.accountName) || "（无账号）";
      const e = unmatchedTop.get(norm) ?? { account_name: input.accountName.trim() || "（无账号）", gmv: 0, rows: 0 };
      e.gmv += gmvUsd;
      e.rows++;
      unmatchedTop.set(norm, e);
      continue;
    }
    // STAFF
    const staff = result.staff!;
    const role = result.source!;
    const sKey = `${staff}|${role}`;
    let agg = staffMap.get(sKey);
    if (!agg) {
      agg = {
        staff_name: staff,
        role,
        active: false,
        gmv: 0,
        cost: 0,
        orders: 0,
        counted_gmv: 0,
        target_usd: null,
        progress: null,
        by_match: {},
        by_country: [],
        vids: 0,
        creators: 0,
      };
      staffMap.set(sKey, agg);
    }
    agg.gmv += gmvUsd;
    agg.cost += costUsd;
    agg.orders += input.orders;
    const mt = result.matchType!;
    agg.by_match[mt] = (agg.by_match[mt] ?? 0) + gmvUsd;

    const country = result.country || "未知站点";
    const cKey = `${sKey}|${country}`;
    let cell = cellMap.get(cKey);
    if (!cell) {
      cell = { country, gmv: 0, cost: 0, orders: 0, vids: 0, creators: 0, counted: false };
      cellMap.set(cKey, cell);
      agg.by_country.push(cell);
    }
    cell.gmv += gmvUsd;
    cell.cost += costUsd;
    cell.orders += input.orders;
  }

  // KPI 阈值：同事×站点 < 阈值的格子不计入 counted_gmv
  for (const agg of staffMap.values()) {
    for (const cell of agg.by_country) {
      cell.counted = KPI_MIN_SITE_USD <= 0 || cell.gmv >= KPI_MIN_SITE_USD;
      if (cell.counted) agg.counted_gmv += cell.gmv;
    }
    agg.by_country.sort((a, b) => b.gmv - a.gmv);
    const meta = opts.staffMeta?.get(`${agg.staff_name}|${agg.role}`);
    agg.active = !!meta && onStaff(meta, opts.month || opts.period.start); // 当月有一天在职即在职（1227.813）
    const target = opts.targets?.get(`${agg.staff_name}|${agg.role}`);
    if (target != null && target > 0) {
      agg.target_usd = target;
      agg.progress = agg.counted_gmv / target;
    } else if (target != null) {
      agg.target_usd = target;
    }
  }

  const staff = Array.from(staffMap.values()).sort((a, b) => b.gmv - a.gmv);
  const top = Array.from(unmatchedTop.values()).sort((a, b) => b.gmv - a.gmv);


  return {
    period: opts.period,
    month: opts.month,
    kpi_threshold: KPI_MIN_SITE_USD,
    staff,
    product_card: productCard,
    other,
    own,
    unmatched: { ...unmatched, top },
    non_usd: Array.from(nonUsd.values()).sort((a, b) => b.gmv - a.gmv),
    totals,
  };
}

/**
 * 数据库 RPC `attribution_apply_run` 返回的紧凑汇总行。
 * 一行 = 一个 (桶, 同事, 角色, 匹配方式, 站点, 币种, 是否有汇率) 组合，整月最多几百行。
 */
export type CompactRow = {
  bucket: string;
  staff: string | null;
  role: string | null;
  match_type: string | null;
  country: string;
  currency: string;
  has_rate: boolean;
  gmv_native: number;
  cost_native: number;
  gmv_usd: number;
  cost_usd: number;
  orders: number;
  rows_count: number;
  /** 恒为 0：去重计数改由 attribution_run_distinct 按「只按同事+国家」的口径单独给 */
  vids: number;
  creators: number;
};

/** attribution_run_distinct 的一行。scope = CELL(同事×国家) / STAFF(同事) / TOTAL(整月)。 */
export type DistinctRow = {
  scope: "CELL" | "STAFF" | "TOTAL";
  staff: string | null;
  role: string | null;
  country: string | null;
  vids: number;
  creators: number;
};

const n = (v: unknown): number => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

/**
 * 用数据库算好的紧凑汇总拼出报表 JSON。
 * 几十万行的求和与去重计数都在数据库里完成，这里只做「几百行 → 报表结构」的整形，
 * 所以整月多大都跑得动。
 *
 * 注意去重计数不能跨格子相加（同一个 VID 可能出现在多个币种/匹配方式的格子里），
 * 所以同事合计、站点格子、总计三层各自取数据库给的对应粒度：这里对同一站点内的多个
 * (币种×匹配方式) 行取 max 作为该格子的去重数，同事合计与总计由调用方另传。
 */
export function buildReportFromCompact(
  rows: CompactRow[],
  opts: {
    period: { start: string; end: string };
    month?: string;
    targets?: TargetMap;
    staffMeta?: StaffMeta;
    exchangeRates?: ExchangeRateMap;
    unmatchedTop?: Array<{ country?: string; account_name: string; gmv: number; rows: number }>;
    /** 数据库按「只按同事+国家」口径算出的精确去重数（CELL / STAFF / TOTAL 三个粒度） */
    distinct?: DistinctRow[];
  },
): AttributionReport {
  const staffMap = new Map<string, StaffAgg>();
  const cellMap = new Map<string, StaffCell>();
  // 去重数一律用数据库按 (同事, 国家) 算好的精确值，绝不在这里相加或取最大值估算
  const cellDistinct = new Map<string, { vids: number; creators: number }>();
  const staffDistinct = new Map<string, { vids: number; creators: number }>();
  let totalDistinct = { vids: 0, creators: 0 };
  for (const d of opts.distinct ?? []) {
    const role = d.role === "EDITOR" ? "EDITOR" : "BD";
    if (d.scope === "TOTAL") {
      totalDistinct = { vids: n(d.vids), creators: n(d.creators) };
    } else if (d.scope === "STAFF" && d.staff) {
      staffDistinct.set(`${d.staff}|${role}`, { vids: n(d.vids), creators: n(d.creators) });
    } else if (d.scope === "CELL" && d.staff) {
      cellDistinct.set(`${d.staff}|${role}|${d.country || "未知站点"}`, { vids: n(d.vids), creators: n(d.creators) });
    }
  }
  const productCard: BucketAgg = { gmv: 0, cost: 0, orders: 0, rows: 0, vids: 0, creators: 0 };
  const other: BucketAgg = { gmv: 0, cost: 0, orders: 0, rows: 0, vids: 0, creators: 0 };
  const own: BucketAgg = { gmv: 0, cost: 0, orders: 0, rows: 0, vids: 0, creators: 0 };
  const unmatched: BucketAgg = { gmv: 0, cost: 0, orders: 0, rows: 0, vids: 0, creators: 0 };
  const nonUsd = new Map<string, { currency: string; gmv: number; cost: number; rows: number; usd_rate: number | null; gmv_usd: number }>();
  const totals = { gmv: 0, cost: 0, orders: 0, rows: 0, vids: 0, creators: 0 };

  for (const r of rows) {
    const cur = (r.currency || "USD").toUpperCase();
    const gmvUsd = n(r.gmv_usd);
    const costUsd = n(r.cost_usd);
    const rowsCount = n(r.rows_count);

    // 归并时就已折美元；这里只为「非美元币种」留一份原币种对照，缺汇率的单独标出来
    if (cur !== "USD" || !r.has_rate) {
      const e = nonUsd.get(cur) ?? {
        currency: cur,
        gmv: 0,
        cost: 0,
        rows: 0,
        usd_rate: r.has_rate ? (opts.exchangeRates?.get(cur) ?? null) : null,
        gmv_usd: 0,
      };
      e.gmv += n(r.gmv_native);
      e.cost += n(r.cost_native);
      e.rows += rowsCount;
      e.gmv_usd += gmvUsd;
      nonUsd.set(cur, e);
    }
    // 缺汇率的行折不出美元，不进任何美元口径的汇总（上面的 non_usd 里已单列出来提示）
    if (!r.has_rate) continue;

    totals.gmv += gmvUsd;
    totals.cost += costUsd;
    totals.orders += n(r.orders);
    totals.rows += rowsCount;

    if (r.bucket === "PRODUCT_CARD") {
      productCard.gmv += gmvUsd;
      productCard.cost += costUsd;
      productCard.orders += n(r.orders);
      productCard.rows += rowsCount;
      continue;
    }
    if (r.bucket === "OTHER") {
      other.gmv += gmvUsd;
      other.cost += costUsd;
      other.orders += n(r.orders);
      other.rows += rowsCount;
      continue;
    }
    if (r.bucket === "OWN") {
      own.gmv += gmvUsd;
      own.cost += costUsd;
      own.orders += n(r.orders);
      own.rows += rowsCount;
      continue;
    }
    if (r.bucket !== "STAFF" || !r.staff) {
      unmatched.gmv += gmvUsd;
      unmatched.cost += costUsd;
      unmatched.orders += n(r.orders);
      unmatched.rows += rowsCount;
      continue;
    }

    const role = (r.role === "EDITOR" ? "EDITOR" : "BD") as Role;
    const sKey = `${r.staff}|${role}`;
    let agg = staffMap.get(sKey);
    if (!agg) {
      agg = {
        staff_name: r.staff,
        role,
        active: false,
        gmv: 0,
        cost: 0,
        orders: 0,
        counted_gmv: 0,
        target_usd: null,
        progress: null,
        by_match: {},
        by_country: [],
        vids: 0,
        creators: 0,
      };
      staffMap.set(sKey, agg);
    }
    agg.gmv += gmvUsd;
    agg.cost += costUsd;
    agg.orders += n(r.orders);
    if (r.match_type) {
      const mt = r.match_type as MatchType;
      agg.by_match[mt] = (agg.by_match[mt] ?? 0) + gmvUsd;
    }

    const country = r.country || "未知站点";
    const cKey = `${sKey}|${country}`;
    let cell = cellMap.get(cKey);
    if (!cell) {
      cell = { country, gmv: 0, cost: 0, orders: 0, vids: 0, creators: 0, counted: false };
      cellMap.set(cKey, cell);
      agg.by_country.push(cell);
    }
    cell.gmv += gmvUsd;
    cell.cost += costUsd;
    cell.orders += n(r.orders);
  }

  for (const [cKey, cell] of cellMap) {
    const cd = cellDistinct.get(cKey);
    cell.vids = cd?.vids ?? 0;
    cell.creators = cd?.creators ?? 0;
  }

  for (const [sKey, agg] of staffMap) {
    for (const cell of agg.by_country) {
      cell.counted = KPI_MIN_SITE_USD <= 0 || cell.gmv >= KPI_MIN_SITE_USD;
      if (cell.counted) agg.counted_gmv += cell.gmv;
    }
    agg.by_country.sort((a, b) => b.gmv - a.gmv);
    // 同事合计：用数据库按同事粒度单独去重的结果（不是把各站点格子相加）
    const sd = staffDistinct.get(sKey);
    agg.vids = sd?.vids ?? 0;
    agg.creators = sd?.creators ?? 0;
    const meta = opts.staffMeta?.get(sKey);
    agg.active = !!meta && onStaff(meta, opts.month || opts.period.start); // 当月有一天在职即在职（1227.813）
    const target = opts.targets?.get(sKey);
    if (target != null && target > 0) {
      agg.target_usd = target;
      agg.progress = agg.counted_gmv / target;
    } else if (target != null) {
      agg.target_usd = target;
    }
  }

  totals.vids = totalDistinct.vids;
  totals.creators = totalDistinct.creators;

  return {
    period: opts.period,
    month: opts.month,
    kpi_threshold: KPI_MIN_SITE_USD,
    staff: Array.from(staffMap.values()).sort((a, b) => b.gmv - a.gmv),
    product_card: productCard,
    other,
    own,
    unmatched: { ...unmatched, top: opts.unmatchedTop ?? [] },
    non_usd: Array.from(nonUsd.values()).sort((a, b) => b.gmv - a.gmv),
    totals,
  };
}

/** 用户视图：仅在职同事；低于阈值的站点格子整体隐藏；GMV 展示口径 = counted_gmv。 */
export function applyUserView(report: AttributionReport): AttributionReport {
  return {
    ...report,
    staff: report.staff
      .filter((s) => s.active)
      .map((s) => ({
        ...s,
        gmv: s.counted_gmv,
        by_country: s.by_country.filter((c) => c.counted),
        by_match: {},
      }))
      .filter((s) => s.by_country.length > 0),
    product_card: { gmv: 0, cost: 0, orders: 0, rows: 0 },
    other: { gmv: 0, cost: 0, orders: 0, rows: 0 },
    own: { gmv: 0, cost: 0, orders: 0, rows: 0 },
    unmatched: { gmv: 0, cost: 0, orders: 0, rows: 0, top: [] },
    non_usd: [],
  };
}

// ---------- 月度报表 ----------

export function monthRange(month: string): { start: string; end: string } {
  const m = month.match(/^(\d{4})-(\d{2})$/);
  if (!m) throw new Error(`month 格式应为 YYYY-MM，收到: ${month}`);
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const start = `${month}-01`;
  const end = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  return { start, end };
}

export type MonthlyDetailRow = {
  input: AttrInputRow;
  result: AttrRowResult;
  activeDays: number;
};

export type MonthlyRunOutput = {
  report: AttributionReport;
  detail: MonthlyDetailRow[];
  persisted: { aliases: number; reviews: number };
};

/** 月度归因：RPC 分页拉聚合行 → 引擎 → 产物落库 → 汇总。 */
export async function buildMonthlyReport(db: SupabaseClient, month: string): Promise<MonthlyRunOutput> {
  const { start, end } = monthRange(month);

  type RpcRow = {
    vid: string;
    tt_account_name: string;
    shop_content_type: string;
    country: string;
    currency: string;
    posted_at: string | null;
    cost: number;
    gross_revenue: number;
    orders: number;
    active_days: number;
  };
  const rpcRows: RpcRow[] = [];
  {
    const LIMIT = 1000;
    let offset = 0;
    for (;;) {
      const { data, error } = await db.rpc("gmv_attr_monthly_agg", {
        _start: start,
        _end: end,
        _limit: LIMIT,
        _offset: offset,
      });
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as RpcRow[];
      rpcRows.push(...rows);
      if (rows.length < LIMIT) break;
      offset += LIMIT;
    }
  }

  const inputs: AttrInputRow[] = rpcRows.map((r, i) => {
    // A7：官方 API 链路同样禁止 VID 反推；没有 meta 发布时间就留空，引擎会退到登记日期
    const postedAt: string | null = r.posted_at ?? null;
    const postedAtSource: AttrInputRow["postedAtSource"] = r.posted_at ? "meta" : null;
    return {
      key: `m:${i}`,
      creativeType: normalizeCreativeType(r.shop_content_type),
      vid: r.vid ?? "",
      accountName: r.tt_account_name ?? "",
      country: r.country ?? "",
      postedAt,
      postedAtSource,
      currency: r.currency ?? "USD",
      cost: Number(r.cost) || 0,
      grossRevenue: Number(r.gross_revenue) || 0,
      orders: Number(r.orders) || 0,
    };
  });

  const ctx = await loadAttrContext(db, { month });
  const run = attributeRows(inputs, ctx);
  const persisted = await persistRunArtifacts(db, run);

  // 一行可能按天拆给多人（share）：金额按比例拆开再汇总
  const activeByKey = new Map(inputs.map((input, i) => [input.key, rpcRows[i]?.active_days ?? 0]));
  const pairs = pairResults(inputs, run.rows);

  const [targets, exchangeRates, staffMeta] = await Promise.all([loadTargets(db, month), loadExchangeRates(db), loadStaffMeta(db)]);
  const report = aggregateResults(pairs, { period: { start, end }, month, targets, exchangeRates, staffMeta });

  const detail: MonthlyDetailRow[] = pairs.map((p) => ({ ...p, activeDays: activeByKey.get(p.input.key) ?? 0 }));
  return { report, detail, persisted };
}

// ---------- 白名单「预览命中」（1204，负责人：设好通配即能看到匹配了哪些达人 + 近 3 个月命中 GMV） ----------

export type WhitelistPreview = {
  months: string[];
  /** 展开出来的具体用户名（用户名规则 / 通配） */
  handles: string[];
  accounts: Array<{ country: string; account: string; vids: number; gmv: Record<string, number>; total: number }>;
  totals: Record<string, number>;
  total: number;
};

/**
 * 用一条规则（不必已保存）按归因同一套匹配逻辑扫最近 3 个月已入库的广告数据（status=READY），
 * 统计命中的账号与 GMV（USD）。白名单是最高优先级，命中即生效，所以这就是跑完归因后这条规则管到的 GMV。
 */
export async function previewWhitelistRule(
  db: SupabaseClient,
  rule: { dim: string; match_key: string; country: string; action: string; staff_name: string },
): Promise<WhitelistPreview> {
  const idx = await indexWhitelistRules(db, [{ id: "preview", ...rule, month_from: null, month_to: null }]);
  const { data: ups, error } = await db.from("ad_uploads").select("id, country, month").eq("status", "READY").order("month", { ascending: false });
  if (error) throw new Error(error.message);
  const all = (ups ?? []) as Array<{ id: string; country: string; month: string }>;
  const months = [...new Set(all.map((u) => u.month))].slice(0, 3).sort();
  const pick = all.filter((u) => months.includes(u.month) && (!rule.country || u.country === rule.country));
  const acc = new Map<string, WhitelistPreview["accounts"][number] & { vidSet: Set<string> }>();
  const totals: Record<string, number> = Object.fromEntries(months.map((m) => [m, 0]));
  const queue = [...pick];
  const worker = async () => {
    for (let u = queue.shift(); u; u = queue.shift()) {
      const up = u;
      const rows = await pageAll<{ id: string; vid: string | null; account_name: string | null; gmv_usd: number | null }>((f, t) =>
        db.from("ad_upload_agg_nz").select("id, vid, account_name, gmv_usd").eq("upload_id", up.id).order("id").range(f, t),
      );
      for (const r of rows) {
        const m = matchWhitelist(idx, { vid: String(r.vid ?? ""), accountName: r.account_name ?? "", country: up.country, month: up.month }, up.month);
        if (!m.assign && !m.exclude.size && !m.conflict) continue;
        const k = `${up.country}|${r.account_name ?? ""}`;
        const a = acc.get(k) ?? { country: up.country, account: r.account_name ?? "", vids: 0, gmv: {}, total: 0, vidSet: new Set<string>() };
        const g = Number(r.gmv_usd ?? 0);
        a.gmv[up.month] = (a.gmv[up.month] ?? 0) + g;
        a.total += g;
        if (r.vid) a.vidSet.add(String(r.vid));
        acc.set(k, a);
        totals[up.month] = (totals[up.month] ?? 0) + g;
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const accounts = [...acc.values()]
    .map(({ vidSet, ...a }) => ({ ...a, vids: vidSet.size, total: r2(a.total), gmv: Object.fromEntries(Object.entries(a.gmv).map(([m, v]) => [m, r2(v)])) }))
    .sort((a, b) => b.total - a.total);
  const handles = [...new Set([...idx.handleNicks.keys(), ...idx.handleVids.keys()])].sort();
  for (const m of months) totals[m] = r2(totals[m] ?? 0);
  return { months, handles, accounts, totals, total: r2(Object.values(totals).reduce((s, v) => s + v, 0)) };
}
