// 达人出单的「归属同事」与 GMV 归因统一口径（负责人 2026-12-01）：
// 直接调用归因引擎 attributeRows（supabase/functions/_shared/attribution.ts，纯函数，Deno / Node 通用），
// 上下文只加载本次查询涉及的 VID 与达人名（全量登记表六万行，逐次全读太重）。
// 规则与归因快照完全相同：人工白名单 > VID 登记（含多人登记判定、人工判定）> 人工别名 > 建联归属（含站点交接）> VID 推断别名；
// 「手动授权」表不参与；没归到人的自有账号素材 = 未归因自有素材。
// 唯一差别：归因上传表只有达人昵称，这里还有接口给的用户名 —— 昵称判不出时再用用户名判一次（阶段 B 切到用户名优先后两边一致）。
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  type AttrContext,
  type AttrInputRow,
  type CreatorActions,
  type Handover,
  type Role,
  type SitePermission,
  type VidRegistration,
  type WhitelistRule,
  attributeRows,
  buildWhitelistIndex,
  identityKey,
  normalizeName,
  whitelistKey,
} from "../../supabase/functions/_shared/attribution.ts";
import { isAuthOnlyStaff } from "../../supabase/functions/_shared/authOnly.ts";

const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

type RangeQuery = { range: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }> };
/** 按 key 分批 .in()，每批再按 1000 行翻页（PostgREST 单次上限 1000，同一达人可能登记上百次） */
async function inChunks<T>(keys: string[], size: number, q: (part: string[]) => RangeQuery): Promise<T[]> {
  const out: T[] = [];
  for (const part of chunk(keys, size)) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await q(part).range(from, from + 999);
      if (error) throw new Error(error.message);
      const page = (data ?? []) as T[];
      out.push(...page);
      if (page.length < 1000) break;
    }
  }
  return out;
}

export type OwnerInput = { key: string; site: string; vid: string; handle: string | null; nick: string | null };
export type OwnerResult = { staff: string | null; bucket: string; matchType: string | null };

export async function attributeOwners(db: SupabaseClient, items: OwnerInput[], month: string): Promise<Map<string, OwnerResult>> {
  const out = new Map<string, OwnerResult>();
  const rows = items.filter((r) => r.vid !== "-1");
  if (!rows.length) return out;
  const vids = [...new Set(rows.map((r) => r.vid))];
  const names = [...new Set(rows.flatMap((r) => [normalizeName(r.nick), normalizeName(r.handle).replace(/^@+/, "")]).filter(Boolean))];

  // 1)+2) 登记、归属、别名、动作时间线、发布时间：优先一次 RPC（migration 20261201200000），未建时回退分批查询
  type Reg = { vid: string; staff_name: string; role: string; register_date: string | null; country: string };
  type Svm = { country: string; staff_name: string; vid: string; source_type: string };
  type Own = { key_type: string; match_key: string; owner_bd: string; country: string };
  type Ali = { alias_norm: string; bd_name: string; country: string; source: string };
  type Act = { staff_name: string; country: string; nickname_norm: string | null; handle_norm: string | null; register_date: string | null; sample_date: string | null };
  let svm: Svm[], reg: Reg[], posted: Array<{ vid: string; posted_local: string | null }>, ownRows: Own[], aliasRows: Ali[], acts: Act[];
  const rpc = await db.rpc("attr_ctx_for_keys", { _vids: vids, _names: names });
  if (!rpc.error && rpc.data) {
    const d = rpc.data as Record<string, unknown[][]>;
    svm = (d.svm ?? []).map((x) => ({ country: String(x[0] ?? ""), staff_name: String(x[1]), vid: String(x[2]), source_type: String(x[3]) }));
    reg = (d.reg ?? []).map((x) => ({ vid: String(x[0]), staff_name: String(x[1]), role: String(x[2]), register_date: (x[3] as string) ?? null, country: String(x[4] ?? "") }));
    posted = (d.posted ?? []).map((x) => ({ vid: String(x[0]), posted_local: (x[1] as string) ?? null }));
    ownRows = (d.own ?? []).map((x) => ({ key_type: String(x[0]), match_key: String(x[1]), owner_bd: String(x[2]), country: String(x[3] ?? "") }));
    aliasRows = (d.alias ?? []).map((x) => ({ alias_norm: String(x[0]), bd_name: String(x[1]), country: String(x[2] ?? ""), source: String(x[3]) }));
    acts = (d.acts ?? []).map((x) => ({ staff_name: String(x[0]), country: String(x[1] ?? ""), nickname_norm: (x[2] as string) ?? null, handle_norm: (x[3] as string) ?? null, register_date: (x[4] as string) ?? null, sample_date: (x[5] as string) ?? null }));
  } else {
    if (rpc.error && !/PGRST202|schema cache|does not exist|Could not find/i.test(rpc.error.message)) throw new Error(rpc.error.message);
    [svm, reg, posted, ownRows, aliasRows, acts] = await Promise.all([
      inChunks<Svm>(vids, 200, (p) => db.from("staff_vid_map").select("country, staff_name, vid, source_type").in("vid", p)),
      inChunks<Reg>(vids, 200, (p) => db.from("creator_registry").select("vid, staff_name, role, register_date, country").in("vid", p)),
      inChunks<{ vid: string; posted_local: string | null }>(vids, 300, (p) => db.from("co_vid").select("vid::text, posted_local").in("vid", p)),
      inChunks<Own>(names, 150, (p) => db.from("creator_ownership").select("key_type, match_key, owner_bd, country").in("match_key", p)),
      inChunks<Ali>(names, 150, (p) => db.from("creator_alias").select("alias_norm, bd_name, country, source").in("alias_norm", p)),
      Promise.all([
        inChunks<Act>(names, 100, (p) => db.from("creator_registry").select("staff_name, country, nickname_norm, handle_norm, register_date, sample_date").in("nickname_norm", p)),
        inChunks<Act>(names, 100, (p) => db.from("creator_registry").select("staff_name, country, nickname_norm, handle_norm, register_date, sample_date").in("handle_norm", p)),
      ]).then(([a, b]) => [...a, ...b]),
    ]);
  }
  const postedOf = new Map(posted.map((r) => [String(r.vid), r.posted_local]));
  const vidRegs = new Map<string, VidRegistration[]>();
  const addReg = (vid: string, r: VidRegistration) => {
    if (!vid || isAuthOnlyStaff(r.staff)) return;
    const arr = vidRegs.get(vid) ?? [];
    const i = arr.findIndex((x) => x.staff === r.staff && x.role === r.role);
    if (i >= 0) { if ((r.registerDate ?? "") > (arr[i].registerDate ?? "")) arr[i] = r; } else arr.push(r);
    vidRegs.set(vid, arr);
  };
  for (const r of svm) addReg(r.vid, { staff: r.staff_name, role: r.source_type as Role, registerDate: null, country: r.country ?? "" });
  for (const r of reg) addReg(r.vid, { staff: r.staff_name, role: r.role as Role, registerDate: r.register_date, country: r.country ?? "" });

  const ownership = new Map<string, { bd: string; keyType: "NICKNAME" | "HANDLE"; country: string }>();
  for (const r of ownRows) if (r.key_type === "NICKNAME" && !isAuthOnlyStaff(r.owner_bd)) ownership.set(identityKey(r.country, r.match_key), { bd: r.owner_bd, keyType: "NICKNAME", country: r.country ?? "" });
  for (const r of ownRows) {
    const k = identityKey(r.country, r.match_key);
    if (r.key_type === "HANDLE" && !ownership.has(k) && !isAuthOnlyStaff(r.owner_bd)) ownership.set(k, { bd: r.owner_bd, keyType: "HANDLE", country: r.country ?? "" });
  }
  const manualAlias = new Map<string, { bd: string; country: string }>();
  const vidAlias = new Map<string, { bd: string; country: string }>();
  for (const r of aliasRows) {
    if (isAuthOnlyStaff(r.bd_name)) continue;
    (r.source === "MANUAL" ? manualAlias : vidAlias).set(identityKey(r.country, r.alias_norm), { bd: r.bd_name, country: r.country ?? "" });
  }
  const creatorActions: CreatorActions = new Map();
  for (const r of acts) {
    const date = r.register_date ?? r.sample_date;
    if (!date || !r.staff_name || isAuthOnlyStaff(r.staff_name)) continue;
    for (const norm of [r.nickname_norm, r.handle_norm]) {
      if (!norm) continue;
      const key = identityKey(r.country, norm);
      const byStaff = creatorActions.get(key) ?? new Map<string, string[]>();
      byStaff.set(r.staff_name, [...(byStaff.get(r.staff_name) ?? []), date]);
      creatorActions.set(key, byStaff);
    }
  }
  for (const byStaff of creatorActions.values()) for (const [st, l] of byStaff) byStaff.set(st, [...new Set(l)].sort());

  // 3) 小表：交接、站点权限、人工判定、白名单、自有账号、人员角色
  const [hs, perms, rv, wl, ownAcc, staff] = await Promise.all([
    db.from("site_handovers").select("country, from_bd, to_bd, handover_date"),
    db.from("staff_site_permissions").select("staff_name, country, start_date, end_date"),
    db.from("attribution_review").select("review_key, manual_bd").not("manual_bd", "is", null),
    db.from("attribution_whitelist").select("id, dim, match_key, country, action, staff_name, month_from, month_to").eq("enabled", true),
    db.from("co_own_accounts").select("country, nickname, nk, handle, hk"),
    db.from("staff_sheets").select("name, role"),
  ]);
  const handovers = new Map<string, Handover[]>();
  for (const r of (hs.data ?? []) as Array<{ country: string; from_bd: string; to_bd: string; handover_date: string }>) {
    handovers.set(r.country, [...(handovers.get(r.country) ?? []), { fromBd: r.from_bd, toBd: r.to_bd, date: r.handover_date }]);
  }
  for (const a of handovers.values()) a.sort((x, y) => x.date.localeCompare(y.date));
  const sitePermissions = new Map<string, SitePermission[]>();
  for (const r of (perms.data ?? []) as Array<{ staff_name: string; country: string; start_date: string; end_date: string | null }>) {
    const k = (r.country ?? "").toUpperCase();
    sitePermissions.set(k, [...(sitePermissions.get(k) ?? []), { staff: r.staff_name, country: k, start: r.start_date, end: r.end_date }]);
  }
  const reviewOverrides = new Map<string, string>();
  for (const r of (rv.data ?? []) as Array<{ review_key: string; manual_bd: string | null }>) if (r.manual_bd) reviewOverrides.set(r.review_key, r.manual_bd);
  const roleOf = new Map<string, Role>();
  for (const r of (staff.data ?? []) as Array<{ name: string; role: string }>) if (!roleOf.has(r.name)) roleOf.set(r.name, r.role as Role);
  const rules: WhitelistRule[] = ((wl.data ?? []) as Array<{ id: string; dim: string; match_key: string; country: string; action: string; staff_name: string; month_from: string | null; month_to: string | null }>).map((r) => ({
    id: r.id, dim: r.dim as WhitelistRule["dim"], key: whitelistKey(r.dim as WhitelistRule["dim"], r.match_key), country: r.country ?? "",
    action: r.action as WhitelistRule["action"], staff: r.staff_name, role: roleOf.get(r.staff_name) ?? "BD", monthFrom: r.month_from, monthTo: r.month_to,
  }));
  // 白名单用户名规则：本次行里的 VID ↔ 用户名、用户名 ↔ 昵称 足够覆盖（只会命中本次出现的素材）
  const handleVids = new Map<string, string[]>();
  const handleNicks = new Map<string, Array<{ country: string; nick: string }>>();
  for (const r of rows) {
    const h = whitelistKey("HANDLE", r.handle);
    if (!h) continue;
    handleVids.set(h, [...(handleVids.get(h) ?? []), r.vid]);
    const n = whitelistKey("NICKNAME", r.nick);
    if (n) handleNicks.set(h, [...(handleNicks.get(h) ?? []), { country: r.site, nick: n }]);
  }
  const ownAccounts = new Set<string>();
  for (const r of (ownAcc.data ?? []) as Array<{ country: string; nickname: string | null; nk: string | null; handle: string | null; hk: string | null }>) {
    for (const v of [r.nickname, r.nk, r.handle, r.hk]) { const k = whitelistKey("NICKNAME", v); if (k) ownAccounts.add(identityKey(r.country, k)); }
  }
  const ctx: AttrContext = {
    vidRegs, manualAlias, ownership, vidAlias, handovers, creatorActions, reviewOverrides, sitePermissions,
    whitelist: rules.length ? buildWhitelistIndex(rules, handleNicks, handleVids) : undefined, month, ownAccounts,
  };

  const toInput = (r: OwnerInput, name: string | null, key: string): AttrInputRow => ({
    key, creativeType: "video", vid: r.vid, accountName: name ?? "", country: r.site,
    postedAt: postedOf.get(r.vid) ?? null, postedAtSource: postedOf.get(r.vid) ? "meta" : null, currency: "USD", cost: 0, grossRevenue: 0, orders: 0, month,
  });
  // 第一遍按昵称（与归因上传表同口径）
  const first = attributeRows(rows.map((r) => toInput(r, r.nick || r.handle, r.key)), ctx);
  const firstBy = new Map(first.rows.map((x) => [x.key, x]));
  // 第二遍：昵称判不出、且有用户名的，再按用户名判
  const retry = rows.filter((r) => r.handle && r.nick && firstBy.get(r.key)?.bucket !== "STAFF");
  const second = retry.length ? attributeRows(retry.map((r) => toInput(r, r.handle, r.key)), ctx) : { rows: [] };
  const secondBy = new Map(second.rows.map((x) => [x.key, x]));
  for (const r of rows) {
    const a = firstBy.get(r.key);
    const b = secondBy.get(r.key);
    const pick = b?.bucket === "STAFF" ? b : a;
    out.set(r.key, { staff: pick?.staff ?? null, bucket: pick?.bucket ?? "UNMATCHED", matchType: pick?.matchType ?? null });
  }
  return out;
}
