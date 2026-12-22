// 申样审核判定规则（纯函数，页面与定时任务共用）：1216.634 从 sampleAdvice.ts 拆出，服务端路由
// /api/public/hooks/sample-digest-cron 也用它按默认规则判「推荐批准」，口径与页面一致。
//
// 判定（2026-11-17 负责人要求：多选框勾选才生效，条件之间为「且」）：
//   ① 任一勾选的「不批准条件」命中 → 不批准
//   ② 否则：勾选的「推荐条件」全部满足 → 推荐批准（一个都没勾 → 待审核）
//   ③ 其余 → 待审核
export type Cond = { on: boolean; v: number };
export type SampleRules = {
  rejectNotApprovable: boolean; // 平台标记不可审批 → 不批准
  rejectFulfillBelow: Cond; // 平台履约率 < v% → 不批准
  rejectUnfulfilled: Cond; // 建联表发样未出素材 ≥ v 次 → 不批准
  okFulfill: Cond; // 履约率 ≥ v%
  okNoFulfillPass: boolean; // 无履约率记录视为满足「履约率」条件
  okGmvUsd: Cond; // 达人 GMV ≥ v USD
  okFollowers: Cond; // 粉丝 ≥ v
  okUnits: Cond; // 销量 ≥ v 件
};
export const DEFAULT_RULES: SampleRules = {
  rejectNotApprovable: true,
  rejectFulfillBelow: { on: true, v: 30 },
  rejectUnfulfilled: { on: true, v: 2 },
  okFulfill: { on: true, v: 85 }, // 1218.679 负责人改：60 → 85
  okNoFulfillPass: true,
  okGmvUsd: { on: true, v: 1000 }, // 1218.679：100 → 1000
  okFollowers: { on: false, v: 5000 },
  okUnits: { on: true, v: 100 }, // 1218.679：不勾 10 → 勾 100
};
/** 缓存有效期（1218.679 负责人：1 天，除非手动重新读取；服务器每天早晨预拉一份） */
export const CACHE_HOURS = 24;

export type SampleRaw = {
  appId: string; status: string; username: string; nickname: string; ttUid: string; openId: string; avatar: string;
  followers: number | null; gmvLocal: number | null; currency: string; gmvUsd: number | null; units: number | null;
  contentCount: number | null; fulfill: number | null; postRate: number | null; plays: number | null; videos30: number | null;
  regSamples: number; regVid: number; regOpen: number; regLast: string; regStaff: string; regItems: RegItem[];
  /** 接口有发样、飞书建联表没登记的次数（不含已批待发） */
  apiOnly: number;
  productId: string; product: string; skuId: string; sku: string; merchantSku: string; commission: string;
  approvable: boolean | null; disReasons: string; partner: string; deadline: string;
  /** 归因 BD（当前归属表 creator_ownership，与归因同口径）+ 依据；最近互动 = 建联表最近一次发样 / 回素材 */
  ownerBd: string; ownerWhy: string; actDate: string; actType: string; site: string; deadlineTs: number | null;
  /** 达人广场接口补充字段（1216.632，只在达人列悬停展示）；接口没返回的键不存在 */
  detail: CreatorDetail | null;
};
export type CreatorDetail = {
  lv?: number; sample?: number; ful90?: number; rising?: boolean; vgpm?: number; gpmCur?: string; vids?: number; prods?: number; brands?: number;
  video?: number; live?: number; card?: number; cat?: { id?: string; pct: number }; female?: number; male?: number; age?: { k?: string; pct: number };
  eng?: string; like?: number; cmt?: number; shr?: number; comm?: number | string; rating?: number | string; gmvRange?: string; aov?: string;
};
function parseDetail(raw: string): CreatorDetail | null {
  if (!raw) return null;
  try { const v = JSON.parse(raw); return v && typeof v === "object" ? v : null; } catch { return null; }
}
/** 飞书建联表的一条发样记录（悬停展示） */
/** src（1216.632）：飞书 = 只在建联表；接口 = 只在 TikTok 申样单（BD 未登记）；两边 = 同一次发样两边都有（api = 接口状态） */
/** vids（1216.635）：同一次发样的全部素材，按视频发布日倒序；vid/post = 第一条（旧数据只有这两个） */
export type RegItem = { d: string; sku: string; staff: string; vid: string; post: string; vids?: { v: string; p: string }[]; st: string; src?: "飞书" | "接口" | "两边"; api?: string };
/** 每个指标对当前条件的判定：pass 满足（绿）/ fail 不满足或命中不批准（红）/ none 未勾选相关条件 */
export type Mark = "pass" | "fail" | "none";
export type Marks = { approvable: Mark; fulfill: Mark; unfulfilled: Mark; gmv: Mark; followers: Mark; units: Mark };
export type Classified = SampleRaw & { advice: string; reasons: string; marks: Marks };
export type SampleCreatorRow = Classified & { skus: string[]; appIds: string[]; apps: Classified[] };

export type Cell = string | number | null;
export type Chunk = {
  columns: string[]; rows: Cell[][]; next_cursor: Record<string, unknown> | null; progress: { done: number; total: number | null }; errors: string[];
  meta?: { missing_currencies?: string[] };
};

function parseItems(raw: string): RegItem[] {
  try { const v = JSON.parse(raw || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
const n = (v: Cell) => (v === null || v === "" || v === undefined ? null : Number(v));
/** post_rate 单位 = 万分之一（官方文档：3000 = 30%）→ 百分数 */
const pctOf = (v: number | null) => (v === null ? null : v / 100);
export function parse(columns: string[], rows: Cell[][]): SampleRaw[] {
  const ix = new Map(columns.map((c, i) => [c, i]));
  return rows.map((r) => {
    const g = (c: string) => r[ix.get(c) ?? -1] ?? null;
    const s = (c: string) => String(g(c) ?? "");
    return {
      appId: s("申样单 ID"), status: s("申请状态"), username: s("达人用户名"), nickname: s("达人昵称"), ttUid: s("TikTok用户ID"),
      openId: s("creator_open_id"), avatar: s("头像"), followers: n(g("粉丝数")), gmvLocal: n(g("达人GMV(本币)") ?? g("达人GMV")), currency: s("GMV币种"),
      gmvUsd: n(g("达人GMV(USD)")), units: n(g("达人销量(件)")), contentCount: n(g("带货内容数")), fulfill: n(g("平台履约率(%)")),
      postRate: pctOf(n(g("带货率(post_rate)"))), plays: n(g("电商视频平均播放")), videos30: n(g("近30天发视频数(中位)")),
      regSamples: Number(g("建联表发样次数") ?? 0), regVid: Number(g("建联表有VID次数") ?? 0), regOpen: Number(g("建联表未出素材次数") ?? 0),
      regLast: s("最近发样日"), regStaff: s("建联同事"), regItems: parseItems(s("建联表明细")), apiOnly: Number(g("接口发样未登记") ?? 0), productId: s("商品 ID"), product: s("商品名称"), skuId: s("SKU ID"),
      sku: s("SKU 名称"), merchantSku: s("商家SKU"), commission: s("申请佣金率"),
      approvable: g("平台可审批") === "是" ? true : g("平台可审批") === "否" ? false : null,
      disReasons: s("不可审批原因"), partner: s("服务商"), deadline: s("审核截止时间"),
      ownerBd: s("归因BD"), ownerWhy: s("归因依据"), actDate: s("最近互动日"), actType: s("最近互动"), site: s("站点"), deadlineTs: n(g("审核截止戳")),
      detail: parseDetail(s("达人详情")),
    };
  });
}

export function classifySample(r: SampleRaw, k: SampleRules): { advice: string; reasons: string; marks: Marks } {
  const marks: Marks = { approvable: "none", fulfill: "none", unfulfilled: "none", gmv: "none", followers: "none", units: "none" };
  const rejects: string[] = [];
  if (k.rejectNotApprovable) {
    marks.approvable = r.approvable === false ? "fail" : "pass";
    if (r.approvable === false) rejects.push(`平台不可审批（${r.disReasons || "未给原因"}）`);
  }
  if (k.rejectUnfulfilled.on) {
    marks.unfulfilled = r.regOpen >= k.rejectUnfulfilled.v ? "fail" : "pass";
    if (marks.unfulfilled === "fail") rejects.push(`发样未出素材 ${r.regOpen} 次 ≥ ${k.rejectUnfulfilled.v}`);
  }
  if (k.rejectFulfillBelow.on && r.fulfill !== null && r.fulfill < k.rejectFulfillBelow.v) {
    marks.fulfill = "fail";
    rejects.push(`履约率 ${r.fulfill}% < ${k.rejectFulfillBelow.v}%`);
  }
  if (rejects.length) return { advice: "不批准", reasons: rejects.join("；"), marks };

  const fails: string[] = [], passes: string[] = [];
  const check = (on: boolean, ok: boolean, key: keyof Marks, okText: string, failText: string) => {
    if (!on) return;
    marks[key] = ok ? "pass" : "fail";
    (ok ? passes : fails).push(ok ? okText : failText);
  };
  const fulfillOk = r.fulfill === null ? k.okNoFulfillPass : r.fulfill >= k.okFulfill.v;
  check(k.okFulfill.on, fulfillOk, "fulfill", r.fulfill === null ? "无履约率记录（视为满足）" : `履约率 ${r.fulfill}% ≥ ${k.okFulfill.v}%`,
    r.fulfill === null ? "无履约率记录" : `履约率 ${r.fulfill}% < ${k.okFulfill.v}%`);
  check(k.okGmvUsd.on, (r.gmvUsd ?? -1) >= k.okGmvUsd.v, "gmv", `GMV $${r.gmvUsd} ≥ $${k.okGmvUsd.v}`,
    r.gmvUsd === null ? "GMV 无数据或缺汇率" : `GMV $${r.gmvUsd} < $${k.okGmvUsd.v}`);
  check(k.okFollowers.on, (r.followers ?? -1) >= k.okFollowers.v, "followers", `粉丝 ${r.followers} ≥ ${k.okFollowers.v}`, `粉丝 ${r.followers ?? "无"} < ${k.okFollowers.v}`);
  check(k.okUnits.on, (r.units ?? -1) >= k.okUnits.v, "units", `销量 ${r.units} ≥ ${k.okUnits.v}`, `销量 ${r.units ?? "无"} < ${k.okUnits.v}`);
  if (!passes.length && !fails.length) return { advice: "待审核", reasons: "未勾选推荐条件", marks };
  if (!fails.length) return { advice: "推荐批准", reasons: passes.join("；"), marks };
  return { advice: "待审核", reasons: `不满足：${fails.join("；")}`, marks };
}

const RANK: Record<string, number> = { "不批准": 0, "待审核": 1, "推荐批准": 2 };
/** 一行一个达人；同一达人多条申样取最保守的结论 */
export function groupByCreator(raws: SampleRaw[], k: SampleRules): SampleCreatorRow[] {
  const by = new Map<string, SampleCreatorRow>();
  for (const r of raws) {
    const c: Classified = { ...r, ...classifySample(r, k) };
    const key = r.openId || r.username;
    const label = r.merchantSku || r.sku || r.skuId;
    const cur = by.get(key);
    if (!cur) { by.set(key, { ...c, skus: [label], appIds: [r.appId], apps: [c] }); continue; }
    if (!cur.skus.includes(label)) cur.skus.push(label);
    cur.appIds.push(r.appId); cur.apps.push(c);
    if (r.deadlineTs !== null && (cur.deadlineTs === null || r.deadlineTs < cur.deadlineTs)) { cur.deadlineTs = r.deadlineTs; cur.deadline = r.deadline; }
    if ((RANK[c.advice] ?? 1) < (RANK[cur.advice] ?? 1)) { cur.advice = c.advice; cur.reasons = c.reasons; cur.marks = c.marks; }
  }
  return [...by.values()].sort((a, b) => (RANK[b.advice] ?? 1) - (RANK[a.advice] ?? 1) || (b.gmvUsd ?? 0) - (a.gmvUsd ?? 0));
}
