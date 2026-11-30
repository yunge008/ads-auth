// 本地重放归因判定。用法：node --experimental-strip-types sim.mts rows.json ctx.json out.json [identity.json] [asOf]
import fs from "node:fs";
import { attributeRows, identityKey, normalizeCreativeType, normalizeName } from "../../supabase/functions/_shared/attribution.ts";
const [rowsF, ctxF, outF, identF, asOf] = process.argv.slice(2);
const rows = JSON.parse(fs.readFileSync(rowsF, "utf8"));
const C = JSON.parse(fs.readFileSync(ctxF, "utf8"));
// identity: { "COUNTRY|vid": {username, api_post} } —— 有则替换达人名与发布时间（接口口径试算）
const ident: Record<string, { username: string | null; api_post: string | null }> = identF && identF !== "-" ? JSON.parse(fs.readFileSync(identF, "utf8")) : {};
const useIdent = Object.keys(ident).length > 0;

// 1) 按 (country,vid,account_name,creative_type) 合并成判定键，posted_at 取最小（同 attribution_month_keys_ext）
type K = { country: string; vid: string; account_name: string; creative_type: string; posted_at: string | null; acct2: string; posted2: string | null; swapped: boolean };
const keys = new Map<string, K>();
const kid = (r: any) => `${r.country}\u0001${r.vid}\u0001${r.account_name}\u0001${r.creative_type}`;
for (const r of rows) {
  const id = kid(r);
  const k = keys.get(id);
  if (!k) keys.set(id, { country: r.country ?? "", vid: r.vid ?? "", account_name: r.account_name ?? "", creative_type: r.creative_type ?? "", posted_at: r.posted_at, acct2: "", posted2: null, swapped: false });
  else if (r.posted_at && (!k.posted_at || r.posted_at < k.posted_at)) k.posted_at = r.posted_at;
}
for (const k of keys.values()) {
  k.acct2 = k.account_name; k.posted2 = k.posted_at;
  const it = useIdent && k.vid ? ident[`${k.country}|${k.vid}`] : undefined;
  if (it) {
    k.swapped = true;
    if (it.username && process.env.ONLY !== "time") k.acct2 = it.username;
    if (it.api_post && process.env.ONLY !== "name") k.posted2 = it.api_post.replace(" ", "T") + "Z"; // 站点当地时间，前 10 位即当地日期
  }
}

// 1b) MAP=1：同一 VID 的「导出昵称 ↔ 接口 handle」对照（本月行），handle 查不到归属时用对应昵称的归属/别名
const HF = process.env.HF === "1"; // handle 先查用户名键（HANDLE），再查昵称键
const MAP = process.env.MAP === "1";
const pairMap = new Map<string, Set<string>>(); // country|handle → 昵称集合
if (MAP) for (const k of keys.values()) if (k.swapped && k.acct2 !== k.account_name) {
  const h = normalizeName(k.acct2), n = normalizeName(k.account_name);
  if (!h || !n) continue;
  const id = identityKey(k.country, h); const set = pairMap.get(id) ?? new Set(); set.add(n); pairMap.set(id, set);
}

// 2) 每站点一份上下文（同 loadAttrContext(country) + attribution_vid_regs_for_country）
function buildCtx(country: string, vids: Set<string>) {
  const vidRegs = new Map<string, any[]>();
  const addReg = (vid: string, reg: any) => {
    if (!vid) return;
    const arr = vidRegs.get(vid) ?? [];
    const idx = arr.findIndex((x) => x.staff === reg.staff && x.role === reg.role);
    if (idx >= 0) { if ((reg.registerDate ?? "") > (arr[idx].registerDate ?? "")) arr[idx] = reg; }
    else arr.push(reg);
    vidRegs.set(vid, arr);
  };
  const svm = C.staff_vid_map.filter((r: any) => r.country === country);
  const extraSvm = C.staff_vid_map.filter((r: any) => r.country !== country && r.vid && vids.has(r.vid));
  for (const r of [...svm, ...extraSvm]) addReg(r.vid, { staff: r.staff_name, role: r.source_type, registerDate: null, country: r.country ?? "" });
  const reg = C.creator_registry.filter((r: any) => r.country === country && r.vid !== "");
  const extraReg = C.creator_registry.filter((r: any) => r.country !== country && r.vid && vids.has(r.vid));
  for (const r of [...reg, ...extraReg]) addReg(r.vid, { staff: r.staff_name, role: r.role, registerDate: r.register_date, country: r.country ?? "" });
  const ownership = new Map<string, any>();
  const own = C.creator_ownership.filter((r: any) => r.country === country);
  const [first, second] = HF ? ["HANDLE", "NICKNAME"] : ["NICKNAME", "HANDLE"];
  for (const r of own) if (r.key_type === first) ownership.set(identityKey(r.country, r.match_key), { bd: r.owner_bd, keyType: first, country: r.country ?? "" });
  for (const r of own) { const s = identityKey(r.country, r.match_key); if (r.key_type === second && !ownership.has(s)) ownership.set(s, { bd: r.owner_bd, keyType: second, country: r.country ?? "" }); }
  // 昵称归属（不受 HF 影响），给 MAP 回退用
  const nickOwn = new Map<string, any>();
  for (const r of own) if (r.key_type === "NICKNAME") nickOwn.set(identityKey(r.country, r.match_key), { bd: r.owner_bd, keyType: "NICKNAME", country: r.country ?? "" });
  const manualAlias = new Map(), vidAlias = new Map();
  for (const r of C.creator_alias.filter((r: any) => r.country === country)) {
    const rec = { bd: r.bd_name, country: r.country ?? "" };
    (r.source === "MANUAL" ? manualAlias : vidAlias).set(identityKey(r.country, r.alias_norm), rec);
  }
  if (MAP) for (const [hid, nicks] of pairMap) {
    if (!hid.startsWith(identityKey(country, ""))) continue;
    // 只有昵称一个归属人时才映射（多个昵称指向不同人 → 不猜）
    const pick = (m: Map<string, any>) => { const bds = new Map<string, any>(); for (const n of nicks) { const r = m.get(identityKey(country, n)); if (r) bds.set(r.bd, r); } return bds.size === 1 ? [...bds.values()][0] : undefined; };
    if (!ownership.has(hid)) { const r = pick(nickOwn); if (r) ownership.set(hid, r); }
    if (!manualAlias.has(hid)) { const r = pick(manualAlias); if (r) manualAlias.set(hid, r); }
    if (!vidAlias.has(hid)) { const r = pick(vidAlias); if (r) vidAlias.set(hid, r); }
  }
  const handovers = new Map<string, any[]>();
  for (const r of C.site_handovers.filter((r: any) => r.country === country)) {
    const a = handovers.get(r.country) ?? []; a.push({ fromBd: r.from_bd, toBd: r.to_bd, date: r.handover_date }); handovers.set(r.country, a);
  }
  for (const a of handovers.values()) a.sort((x, y) => x.date.localeCompare(y.date));
  const creatorActions = new Map<string, Map<string, string[]>>();
  for (const r of C.creator_registry.filter((r: any) => r.country === country)) {
    const date = r.register_date ?? r.sample_date;
    if (!date || !r.staff_name) continue;
    for (const norm of [r.nickname_norm, r.handle_norm]) {
      if (!norm) continue;
      const key = identityKey(r.country, norm);
      const bs = creatorActions.get(key) ?? new Map(); const l = bs.get(r.staff_name) ?? []; l.push(date); bs.set(r.staff_name, l); creatorActions.set(key, bs);
    }
  }
  // MAP：handle 没有登记动作时，用对应昵称的动作时间线（站点交接按它判定「新 BD 何时接手」）
  if (MAP) for (const [hid, nicks] of pairMap) {
    if (!hid.startsWith(identityKey(country, "")) || creatorActions.has(hid)) continue;
    const merged = new Map<string, string[]>();
    for (const n of nicks) for (const [st, l] of creatorActions.get(identityKey(country, n)) ?? []) merged.set(st, [...(merged.get(st) ?? []), ...l]);
    if (merged.size) creatorActions.set(hid, merged);
  }
  for (const bs of creatorActions.values()) for (const [s, l] of bs) bs.set(s, Array.from(new Set(l)).sort());
  const sitePermissions = new Map<string, any[]>();
  for (const r of C.staff_site_permissions.filter((r: any) => r.country === country)) {
    const k = (r.country ?? "").toUpperCase(); const a = sitePermissions.get(k) ?? [];
    a.push({ staff: r.staff_name, country: k, start: r.start_date, end: r.end_date }); sitePermissions.set(k, a);
  }
  const reviewOverrides = new Map(C.attribution_review.map((r: any) => [r.review_key, r.manual_bd]));
  return { vidRegs, manualAlias, ownership, vidAlias, handovers, creatorActions, reviewOverrides, sitePermissions, asOfDate: asOf || undefined };
}

const byCountry = new Map<string, K[]>();
for (const k of keys.values()) { const a = byCountry.get(k.country) ?? []; a.push(k); byCountry.set(k.country, a); }
const result = new Map<string, any>();
for (const [country, ks] of byCountry) {
  const ctx = buildCtx(country, new Set(ks.map((k) => k.vid).filter(Boolean)));
  const inputs = ks.map((k, i) => ({
    key: String(i), creativeType: normalizeCreativeType(k.creative_type), vid: k.vid, accountName: k.acct2, country: k.country,
    postedAt: k.posted2, postedAtSource: k.posted2 ? "sheet" : null, currency: "USD", cost: 0, grossRevenue: 0, orders: 0,
  }));
  const run = attributeRows(inputs as any, ctx as any);
  for (const r of run.rows) { const k = ks[Number(r.key)]; result.set(kid(k), { bucket: r.bucket, staff: r.staff ?? null, role: r.source ?? null, match_type: r.matchType ?? null, swapped: k.swapped }); }
}
// 3) 输出逐行：原快照结果 vs 本地结果
const out = rows.map((r: any) => { const n = result.get(kid(r)); return [r.country, r.vid, r.creative_type, r.bucket, r.staff, r.match_type, n.bucket, n.staff, n.match_type, +r.gmv_usd || 0, +r.cost_usd || 0, +r.orders || 0, n.swapped ? 1 : 0, r.role, n.role]; });
fs.writeFileSync(outF, JSON.stringify(out));
console.log("keys", keys.size, "rows", rows.length);
