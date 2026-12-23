// 达人建联第 3–5 步的纯计算（无 IO，便于单测）：计划建立人解析、订单当天归属、每日该重读哪些订单日、聊天消息归类。
import { addDays, sitePool } from "./ownership.ts";
import { dutyStaff, type SitePermission } from "./siteDuty.ts";

// ── 计划建立人 ─────────────────────────────────────────────────────────────
export type CreatorSrc = "name" | "alias" | "site" | "none";
/**
 * 计划名 → 建立人。顺序：① 名字里有同事全名 ② 名字里有简称（按非字母数字汉字切词，整词相等）③ 建计划当天该站点只有一个负责人 → 归他 ④ 未登记。
 * 简称只认在该站点任过负责人的同事；命中两个不同的人 → 当作没解析到。
 * 例：TH「TH-AR141-20261105-林丽洪-01」→ 林丽洪(name)；PH「cxt-主推-15-5-261221-270201」→ 陈晓桃(alias)；MY「海外仓15%」→ 林乐欣(site)；PH「T队-3 15%」→ 未登记。
 */
export function planCreator(name: string, site: string, createdDay: string, perms: SitePermission[], aliases: Record<string, string>): { bd: string; src: CreatorSrc } {
  const staff = [...new Set(perms.map((p) => p.staff_name))];
  const full = staff.filter((s) => name.includes(s));
  if (full.length === 1) return { bd: full[0], src: "name" };
  if (!full.length) {
    const here = new Set(perms.filter((p) => sitePool(p.country) === sitePool(site)).map((p) => p.staff_name));
    const words = name.toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/);
    const hit = [...new Set(Object.entries(aliases).filter(([k, v]) => k && here.has(v) && words.includes(k.toLowerCase())).map(([, v]) => v))];
    if (hit.length === 1) return { bd: hit[0], src: "alias" };
    if (hit.length > 1) return { bd: "", src: "none" };
    const duty = dutyStaff(perms, site, createdDay);
    if (duty.length === 1) return { bd: duty[0], src: "site" };
  }
  return { bd: "", src: "none" };
}

// ── 某天的归属人 ───────────────────────────────────────────────────────────
export type OwnRow = { country: string; match_key: string; owner_bd: string; first_register_date: string | null; owner_last_register_date: string | null; evidence: { steps?: string[] } | null };
/**
 * creator_ownership 只存当前归属人，历史从判定过程 evidence.steps 还原：
 * 「2026-02-06 甲 首次接触…」「2026-04-01 乙 登记（…） → 转给 乙，…」→ 03-01 的订单归甲，04-02 的归乙，02-01 的没有归属。
 */
export function ownerAt(r: OwnRow, day: string): string {
  let cur = "", last = "";
  for (const s of r.evidence?.steps ?? []) {
    const d = s.slice(0, 10);
    const who = s.match(/^\d{4}-\d{2}-\d{2} (.+?) 首次接触/)?.[1] ?? s.match(/→ 转给 (.+?)，/)?.[1];
    if (!who) continue;
    last = who;
    if (d <= day) cur = who;
  }
  if (!last) return r.first_register_date && r.first_register_date <= day ? r.owner_bd : "";
  // 判定过程的最后一个人和归属表不一致（人工改判）→ 当前段以归属表为准
  return cur === last && last !== r.owner_bd ? r.owner_bd : cur;
}
/** 同一达人在站点池里有多行（PH / PH2 / PHL）：取最后登记日最新的；同一天两个人 → 待判定 */
export function ownerOf(rows: OwnRow[], day: string): string {
  const c = rows.map((r) => ({ bd: ownerAt(r, day), last: r.owner_last_register_date ?? "" })).filter((x) => x.bd);
  if (!c.length) return "";
  const top = c.reduce((m, x) => (x.last > m ? x.last : m), "");
  const bds = new Set(c.filter((x) => x.last === top).map((x) => x.bd));
  return bds.size > 1 ? "待判定" : [...bds][0];
}

// ── 订单日 ────────────────────────────────────────────────────────────────
/** 一个订单日读几次：第 1 / 3 / 7 / 14 / 35 天各一次（取消、退货、结算会变） */
export const CHECKPOINTS = [1, 3, 7, 14, 35];
export const BACKFILL_DAYS = 60;
const diff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
/** 今天该读的订单日，新的在前；readOn = 订单日 → 上次读的日期 */
export function dueDays(today: string, readOn: Map<string, string>, back = BACKFILL_DAYS): string[] {
  const out: string[] = [];
  for (let age = 1; age <= back; age++) {
    const d = addDays(today, -age), r = readOn.get(d);
    const need = CHECKPOINTS.filter((c) => c <= age).pop()!;
    if (!r || diff(d, r) < need) out.push(d);
  }
  return out;
}

// ── 聊天 ──────────────────────────────────────────────────────────────────
export type RawMsg = { conversation_index?: string; message_body?: { id?: string; type?: string; content?: string; create_time?: number; sender_id?: string } };
export type Msg = { id: string; c: string; t: number; w: "creator" | "shop" | "system"; y: string; x: string | null; r: string | null };
/** 平台通知（NOTIFICATION / SYSTEM，发送人写的是达人，不能算达人回复）、申样卡片（系统自动发）→ system */
const SYSTEM_TYPES = new Set(["NOTIFICATION", "SYSTEM", "FREE_SAMPLE_CARD"]);
export function toMsg(conv: string, creatorIm: string, m: RawMsg): Msg | null {
  const b = m.message_body;
  if (!b?.id || !b.create_time) return null;
  let j: Record<string, unknown> = {};
  try { j = JSON.parse(b.content ?? "{}"); } catch { j = { content: b.content }; }
  const y = b.type ?? "";
  const text = [j.title, j.content].filter((v) => typeof v === "string" && v).join("\n").trim();
  const ref = j.invitation_group_id ?? j.product_id ?? j.apply_id ?? (Array.isArray(j.product_ids) ? j.product_ids.join(",") : null);
  return {
    id: b.id, c: conv, t: b.create_time, y,
    w: SYSTEM_TYPES.has(y) ? "system" : b.sender_id === creatorIm ? "creator" : "shop",
    x: text && y !== "IMAGE" && y !== "EMOTICONS" ? text.slice(0, 4000) : null, r: ref ? String(ref) : null,
  };
}

// ── 定向计划佣金规则（负责人 12-23）────────────────────────────────────────────
/** 默认范围，单位 %；空 = 不检查。站点没填的那一项用「全部站点」的 */
export type CommRange = { nat_lo: number | null; nat_hi: number | null; ads_lo: number | null; ads_hi: number | null };
export type CommRule = { all: CommRange; sites: Record<string, CommRange> };
export const NO_RANGE: CommRange = { nat_lo: null, nat_hi: null, ads_lo: null, ads_hi: null };
export function rangeFor(rule: CommRule, site: string): CommRange {
  const s = rule.sites[site] ?? NO_RANGE, a = rule.all;
  const nat = s.nat_lo !== null || s.nat_hi !== null ? s : a, ads = s.ads_lo !== null || s.ads_hi !== null ? s : a;
  return { nat_lo: nat.nat_lo, nat_hi: nat.nat_hi, ads_lo: ads.ads_lo, ads_hi: ads.ads_hi };
}
/** 接口佣金率是万分比；没设 = 0%。例：默认自然 15–17、广告 5–6：1200/500 → 自然超出；1500/空 → 广告超出 */
export function commOut(rate: number | null, ads: number | null, r: CommRange): { nat: boolean; ads: boolean } {
  const out = (v: number | null, lo: number | null, hi: number | null) => { const x = (v ?? 0) / 100; return (lo !== null && x < lo) || (hi !== null && x > hi); };
  return { nat: out(rate, r.nat_lo, r.nat_hi), ads: out(ads, r.ads_lo, r.ads_hi) };
}
/** 校验页面传来的范围；全空的站点去掉 */
export function cleanRule(v: Record<string, unknown>, sites: string[]): CommRule {
  const one = (x: unknown, name: string): CommRange => {
    const o = (x ?? {}) as Record<string, unknown>;
    const n = (k: string) => {
      if (o[k] === null || o[k] === undefined || o[k] === "") return null;
      const y = Number(o[k]);
      if (!Number.isFinite(y) || y < 0 || y > 100) throw Object.assign(new Error(`${name}：佣金须在 0–100% 之间`), { status: 400 });
      return Math.round(y * 100) / 100;
    };
    const r = { nat_lo: n("nat_lo"), nat_hi: n("nat_hi"), ads_lo: n("ads_lo"), ads_hi: n("ads_hi") };
    for (const [a, b] of [[r.nat_lo, r.nat_hi], [r.ads_lo, r.ads_hi]]) if (a !== null && b !== null && a > b) throw Object.assign(new Error(`${name}：下限大于上限`), { status: 400 });
    return r;
  };
  const raw = (v.sites ?? {}) as Record<string, unknown>;
  return {
    all: one(v.all, "全部站点"),
    sites: Object.fromEntries(sites.filter((s) => raw[s]).map((s) => [s, one(raw[s], s)] as const).filter(([, r]) => Object.values(r).some((x) => x !== null))),
  };
}
