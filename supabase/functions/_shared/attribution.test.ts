// 归因纯函数测试（Deno.test，零依赖，不引 vitest/jest）。
//
// 【这份测试固化的是「2026-09-16 的现有行为」，不是 V3 规范的目标行为。】
// GMV_ATTRIBUTION_V3_PLAN 阶段 1 的用意就是先把现状钉死：阶段 3 每改一条规则，
// 就把对应用例从「现状」改成「新规范」，改动影响一眼可见。
// 凡是与 V3 规范不一致的现状，用例里都用 `// V3:` 注明将来要改成什么。
//
// 跑法（仓库根目录）：
//   deno test supabase/functions/_shared/attribution.test.ts
import { recoveryDate } from "./attribution-report.ts";
import {
  type AttrContext,
  type AttrInputRow,
  type Handover,
  type RegistryEntry,
  type Role,
  PROTECTION_DAYS,
  addDaysISO,
  applyHandover,
  isSiteOwner,
  attributeRows,
  pairResults,
  ownerTimeline,
  resolveOwnership as resolveOwnership2,
  ownerOn,
  monthSplit,
  diffDays,
  classifyAttribution,
  hasCjk,
  identityKey,
  isHandoverBoundary,
  isHeaderLikeSite,
  lookupIdentity,
  normalizeCreativeType,
  normalizeName,
  normalizeSiteCode,
  resolveOwnership,
  splitIdentityKey,
  vidToPostedAt,
} from "./attribution.ts";

// ---------- 零依赖断言 ----------
// 不引 std/assert：deno.land 在部分运行环境（含本仓库的云端会话）不可达，
// 测试本身只需要这两个断言，自带实现比多一个远程依赖更稳。

function assert(cond: unknown, msg = "断言失败"): asserts cond {
  if (!cond) throw new Error(msg);
}

function assertEquals<T>(actual: T, expected: T, msg?: string): void {
  // 键顺序不参与比较：这里比的是值，不是对象字面量的写法
  const stable = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(stable)
      : v && typeof v === "object"
      ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])]))
      : v;
  const a = JSON.stringify(stable(actual));
  const e = JSON.stringify(stable(expected));
  if (a !== e) throw new Error(`${msg ? msg + "：" : ""}实际 ${a} ≠ 预期 ${e}`);
}

// ---------- normalizeName ----------

Deno.test("normalizeName: NFKC + trim + 折叠空白 + 小写", () => {
  assertEquals(normalizeName("  Wang   Jie  "), "wang jie");
  assertEquals(normalizeName("ＷＡＮＧ８８８"), "wang888"); // 全角 → 半角
  assertEquals(normalizeName("王姐\t好物"), "王姐 好物");
});

Deno.test("normalizeName: 占位值视为空", () => {
  for (const v of [null, undefined, "", "  ", "-", "N/A", "n/a", "NA", "none", "NULL"]) {
    assertEquals(normalizeName(v), "", `占位值 ${String(v)} 应归一成空`);
  }
});

// ---------- 站点 ----------

Deno.test("normalizeSiteCode: 大写 + 折叠空白 + 等效写法映射", () => {
  assertEquals(normalizeSiteCode(" ph "), "PH");
  assertEquals(normalizeSiteCode("mx-ar"), "MX-AR");
  assertEquals(normalizeSiteCode("PH本土"), "PHL"); // SITE_ALIASES
  assertEquals(normalizeSiteCode("PH 本土"), "PHL");
  assertEquals(normalizeSiteCode(""), "");
  assertEquals(normalizeSiteCode(null), "");
});

Deno.test("hasCjk / isHeaderLikeSite：汉字站点是数据填错，表头词不算站点", () => {
  assert(hasCjk("菲律宾"));
  assert(!hasCjk("PH"));
  assert(isHeaderLikeSite("地区/店铺"));
  assert(isHeaderLikeSite(""));
  assert(!isHeaderLikeSite("PH"));
});

Deno.test("identityKey / splitIdentityKey：站点必带，往返一致", () => {
  const k = identityKey("ph", "wang888");
  assertEquals(k, "PH\u001fwang888");
  assertEquals(splitIdentityKey(k), { country: "PH", normalizedName: "wang888" });
  // 站点不同即视为不同的人，不做跨站点兜底
  assert(identityKey("PH", "x") !== identityKey("PH2", "x"));
});

Deno.test("lookupIdentity：空名字永不命中", () => {
  const m = new Map([[identityKey("PH", "wang888"), 1]]);
  assertEquals(lookupIdentity(m, "PH", "wang888"), 1);
  assertEquals(lookupIdentity(m, "PH2", "wang888"), undefined);
  assertEquals(lookupIdentity(m, "PH", ""), undefined);
});

// ---------- 创意类型 ----------

Deno.test("normalizeCreativeType: 只认精确值，不做包含式兜底", () => {
  assertEquals(normalizeCreativeType("视频"), "video");
  assertEquals(normalizeCreativeType("Video"), "video");
  assertEquals(normalizeCreativeType("商品卡片"), "product_card");
  assertEquals(normalizeCreativeType("商品卡"), "product_card");
  assertEquals(normalizeCreativeType("Product Card"), "product_card");
  assertEquals(normalizeCreativeType("product_card"), "product_card");
  assertEquals(normalizeCreativeType("直播"), "live");
  assertEquals(normalizeCreativeType("live"), "live");
  // 受控取值之外的写法一律 other，不猜：真出现新类型时必须暴露出来，不能被静默归进已知类型
  assertEquals(normalizeCreativeType("LIVE_ROOM"), "other");
  assertEquals(normalizeCreativeType("直播带货"), "other");
  assertEquals(normalizeCreativeType("商品卡片推广"), "other");
  assertEquals(normalizeCreativeType("图文"), "other");
  assertEquals(normalizeCreativeType("图片"), "image");
  assertEquals(normalizeCreativeType("Images"), "image");
  assertEquals(normalizeCreativeType(""), "other");
  assertEquals(normalizeCreativeType(null), "other");
});

// ---------- vidToPostedAt ----------

Deno.test("B7：vidToPostedAt 合理区间收窄到 2022–2030，且已不参与归因判定", () => {
  const d = vidToPostedAt("7400000000000000000");
  assert(d instanceof Date);
  assertEquals(d!.toISOString().slice(0, 4), "2024");
  assertEquals(vidToPostedAt("123"), null); // 位数不够
  assertEquals(vidToPostedAt("abc"), null);
  assertEquals(vidToPostedAt("100000000000000000"), null); // 换算出来早于 2022
  assertEquals(vidToPostedAt("999999999999999999"), null); // 换算出来晚于 2030
});

Deno.test("A7：导出表没有发布时间时退到飞书登记日期（取最早一条），不再 VID 反推", () => {
  const norm = normalizeName("王姐好物");
  const ownership = new Map([[identityKey("PH", norm), { bd: "阿木", keyType: "NICKNAME" as const, country: "PH" }]]);
  const handovers = new Map([["PH", HANDOVER]]);

  // 昵称线：creatorActions 里这个达人的登记动作日期就是「素材登记日期」
  // 转移日 = 李汝华在交接日(7-01)后对该达人的首次动作 = 2026-07-20
  const early = attributeRows(
    [row({ vid: "", postedAt: null, postedAtSource: null })],
    ctx({
      ownership,
      handovers,
      creatorActions: actions([["阿木", ["2026-06-10"]], ["李汝华", ["2026-07-20"]]], norm),
    }),
  );
  // 最早登记日 2026-06-10 早于转移日 → 仍归原 BD
  assertEquals(early.rows[0].staff, "阿木");

  const late = attributeRows(
    [row({ vid: "", postedAt: null, postedAtSource: null })],
    ctx({
      ownership,
      handovers,
      creatorActions: actions([["李汝华", ["2026-07-20", "2026-09-01"]]], norm),
    }),
  );
  // 全部登记日都在转移日之后 → 切给新 BD
  assertEquals(late.rows[0].staff, "李汝华");
});

Deno.test("A7：VID 层判不了的行，登记日期也能从该 VID 的登记行取到", () => {
  const norm = normalizeName("王姐好物");
  const ownership = new Map([[identityKey("PH", norm), { bd: "阿木", keyType: "NICKNAME" as const, country: "PH" }]]);
  const handovers = new Map([["PH", HANDOVER]]);
  // 两个人同一天登记同一 VID → 规则判不了 → 落到昵称路径，此时 VID 登记日期可用
  const vidRegs = new Map([[
    "7400000000000000000",
    [
      { staff: "甲", role: "BD" as const, registerDate: "2026-06-10", country: "PH" },
      { staff: "乙", role: "BD" as const, registerDate: "2026-06-10", country: "PH" },
    ],
  ]]);
  const r = attributeRows(
    [row({ postedAt: null, postedAtSource: null })],
    ctx({
      ownership,
      handovers,
      vidRegs,
      sitePermissions: new Map(),
      creatorActions: actions([["李汝华", ["2026-07-20"]]], norm),
    }),
  );
  // 最早的 VID 登记日 2026-06-10 早于转移日 2026-07-20 → 归原 BD
  assertEquals(r.rows[0].staff, "阿木");
  assertEquals(r.rows[0].matchType, "REGISTRY");
});
// ---------- classifyAttribution ----------

Deno.test("classifyAttribution: 桶/角色/匹配方式 → 归属角色", () => {
  assertEquals(classifyAttribution("PRODUCT_CARD"), "商品卡片");
  assertEquals(classifyAttribution("OTHER"), "其他");
  assertEquals(classifyAttribution("UNMATCHED"), "未建联达人");
  assertEquals(classifyAttribution("STAFF", "EDITOR", "VID"), "剪辑");
  assertEquals(classifyAttribution("STAFF", "BD", "VID"), "BD-VID");
  assertEquals(classifyAttribution("STAFF", "BD", "REGISTRY"), "BD-账号");
  assertEquals(classifyAttribution("STAFF", "BD", "ALIAS_MANUAL"), "BD-账号");
  // V3 §六：将来要拆成一级 4 类 / 二级 8 类，并与 SQL 侧 attribution_ownership_class() 一一对应
});

// ---------- resolveOwnership ----------

function entry(staff: string, date: string | null, extra: Partial<RegistryEntry> = {}): RegistryEntry {
  return {
    matchKey: "wang888",
    staff,
    date,
    sheet: "建联-" + staff,
    rowNumber: 2,
    display: "王姐好物",
    country: "PH",
    ...extra,
  };
}

Deno.test("resolveOwnership: owner = 最早登记 BD，同 BD 再登记刷新最后建联日", () => {
  const groups = new Map([[
    identityKey("PH", "wang888"),
    [entry("李汝华", "2026-01-10"), entry("李汝华", "2026-03-01")],
  ]]);
  const { owners, reviews } = resolveOwnership(groups, "NICKNAME");
  assertEquals(owners.length, 1);
  assertEquals(owners[0].ownerBd, "李汝华");
  assertEquals(owners[0].firstDate, "2026-01-10");
  assertEquals(owners[0].ownerLastDate, "2026-03-01");
  assertEquals(owners[0].transferCount, 0);
  assertEquals(reviews.length, 0);
});

Deno.test("resolveOwnership: 异 BD 登记满保护期 → 转移", () => {
  // 保护期 = 90 自然天（2026-09-16 起；此前是 3 个自然月，长度在 89–92 天之间漂）
  const groups = new Map([[
    identityKey("PH", "wang888"),
    [entry("李汝华", "2026-01-10"), entry("何莎莎", "2026-04-10")],
  ]]);
  const { owners, reviews } = resolveOwnership(groups, "NICKNAME");
  assertEquals(owners[0].ownerBd, "何莎莎");
  assertEquals(owners[0].transferCount, 1);
  assertEquals(reviews.length, 0);
});

Deno.test("resolveOwnership: 保护期内抢注 → 归属不变 + PROTECTION_GRAB 审查项", () => {
  const groups = new Map([[
    identityKey("PH", "wang888"),
    [entry("李汝华", "2026-01-10"), entry("何莎莎", "2026-02-01")],
  ]]);
  const { owners, reviews } = resolveOwnership(groups, "NICKNAME");
  assertEquals(owners[0].ownerBd, "李汝华");
  assertEquals(owners[0].transferCount, 0);
  assertEquals(reviews.length, 1);
  assertEquals(reviews[0].type, "PROTECTION_GRAB");
  assertEquals(reviews[0].reviewKey, "GRAB:NICKNAME:PH\u001fwang888");
});

Deno.test("A4：无日期的登记行完全不参与判定，不再凭空抢到归属", () => {
  const groups = new Map([[
    identityKey("PH", "wang888"),
    [entry("何莎莎", "2026-02-01"), entry("李汝华", null)],
  ]]);
  const { owners } = resolveOwnership(groups, "NICKNAME");
  // 旧行为：无日期行按 '0000-00-00' 排最前 → 李汝华先当 owner，又因无 ownerLast 立刻被转走
  // 新行为：无日期行直接跳过，只有何莎莎这条有日期的算数
  assertEquals(owners.length, 1);
  assertEquals(owners[0].ownerBd, "何莎莎");
  assertEquals(owners[0].transferCount, 0);
  assertEquals(owners[0].firstDate, "2026-02-01");
  // 被跳过的行留在 evidence 里，方便回飞书查异常
  const ev = owners[0].evidence as { skippedNoDate: Array<{ bd: string }> };
  assertEquals(ev.skippedNoDate.map((x) => x.bd), ["李汝华"]);
});

Deno.test("A4：一个达人全部登记行都没日期 → 不产生任何归属", () => {
  const groups = new Map([[
    identityKey("PH", "wang888"),
    [entry("李汝华", null), entry("何莎莎", null)],
  ]]);
  assertEquals(resolveOwnership(groups, "NICKNAME").owners.length, 0);
});

Deno.test("resolveOwnership: 保护期边界 = 「距最近动作满 90 自然天」，天数可调", () => {
  const mk = (first: string, second: string) =>
    new Map([[identityKey("PH", "wang888"), [entry("李汝华", first), entry("何莎莎", second)]]]);
  // 恰好第 90 天 → 转移；第 89 天 → 抢注
  assertEquals(resolveOwnership(mk("2026-01-10", "2026-04-10"), "NICKNAME").owners[0].ownerBd, "何莎莎");
  assertEquals(resolveOwnership(mk("2026-01-10", "2026-04-09"), "NICKNAME").owners[0].ownerBd, "李汝华");
  // 跨 2 月也是整 90 天，不再受月份长度影响（旧的 3 个自然月在这里只有 89 天，会判成抢注）
  assertEquals(resolveOwnership(mk("2026-02-01", "2026-05-02"), "NICKNAME").owners[0].ownerBd, "何莎莎");
  assertEquals(resolveOwnership(mk("2026-02-01", "2026-04-30"), "NICKNAME").owners[0].ownerBd, "李汝华");
  // 天数可调
  assertEquals(resolveOwnership(mk("2026-01-10", "2026-04-10"), "NICKNAME", 180).owners[0].ownerBd, "李汝华");
});

Deno.test("PROTECTION_DAYS / diffDays / addDaysISO：全系统同一份口径", () => {
  assertEquals(PROTECTION_DAYS, 90);
  assertEquals(addDaysISO("2026-01-10", 90), "2026-04-10");
  assertEquals(diffDays("2026-01-10", "2026-04-10"), 90);
  assertEquals(diffDays("2026-02-01", "2026-05-01"), 89); // 旧的「3 个自然月」在这里只有 89 天
  assertEquals(addDaysISO("2026-12-31", 1), "2027-01-01");
});

// ---------- applyHandover ----------

const HANDOVER: Handover[] = [{ fromBd: "阿木", toBd: "李汝华", date: "2026-07-01" }];

/** creatorActions: identityKey(站点, 归一化名) → staff → 升序日期 */
function actions(pairs: Array<[string, string[]]>, normalizedName = "wang888", country = "PH") {
  return new Map([[identityKey(country, normalizedName), new Map(pairs)]]);
}

Deno.test("applyHandover: 新 BD 从未接手这个达人 → 交接不生效", () => {
  const r = applyHandover("阿木", "PH", "wang888", "2026-08-01", HANDOVER, actions([["阿木", ["2026-01-01"]]]));
  assertEquals(r.bd, "阿木");
  assertEquals(r.applied, false);
  assertEquals(r.transferDate, null);
});

Deno.test("applyHandover: 转移日 = 新 BD 在交接日之后对该达人的首次动作", () => {
  const act = actions([["李汝华", ["2026-06-01", "2026-07-20"]]]);
  // 交接日 7-1 之前的 6-01 不算，取 7-20
  const after = applyHandover("阿木", "PH", "wang888", "2026-08-01", HANDOVER, act);
  assertEquals(after.bd, "李汝华");
  assertEquals(after.applied, true);
  assertEquals(after.transferDate, "2026-07-20");
  // 发布时间早于转移日 → 仍归原 BD
  const before = applyHandover("阿木", "PH", "wang888", "2026-07-10", HANDOVER, act);
  assertEquals(before.bd, "阿木");
  assertEquals(before.applied, false);
});

Deno.test("applyHandover: 交接当天归旧人 —— 新 BD 在交接日当天的动作不算转移（2026-11-30 起）", () => {
  // 交接日 7-01：新 BD 当天登记不触发转移，次日 7-02 起才算
  const onDay = applyHandover("阿木", "PH", "wang888", "2026-08-01", HANDOVER, actions([["李汝华", ["2026-07-01"]]]));
  assertEquals(onDay.bd, "阿木");
  assertEquals(onDay.applied, false);
  const nextDay = applyHandover("阿木", "PH", "wang888", "2026-08-01", HANDOVER, actions([["李汝华", ["2026-07-01", "2026-07-02"]]]));
  assertEquals(nextDay.bd, "李汝华");
  assertEquals(nextDay.transferDate, "2026-07-02");
});

Deno.test("applyHandover: 发布时间未知 → 按「当前归属」处理，即已转移", () => {
  const r = applyHandover("阿木", "PH", "wang888", null, HANDOVER, actions([["李汝华", ["2026-07-20"]]]));
  assertEquals(r.bd, "李汝华");
  assertEquals(r.applied, true);
  // V3 §四：无 posted_site_date 且无 VID 归因的行将改为进 PENDING，不再走这条兜底
});

Deno.test("applyHandover: 1204.549 删除反向回拨 —— 交接前发布的视频不再按站点交接退回原 BD", () => {
  const r = applyHandover("李汝华", "PH", "wang888", "2026-05-01", HANDOVER, actions([["李汝华", ["2026-07-20"]]]));
  assertEquals(r.bd, "李汝华");
  assertEquals(r.applied, false);
});

Deno.test("applyHandover: 无交接记录 / 空名字 → 原样返回", () => {
  assertEquals(applyHandover("阿木", "PH", "wang888", "2026-08-01", undefined, undefined).bd, "阿木");
  assertEquals(applyHandover("阿木", "PH", "", "2026-08-01", HANDOVER, actions([["李汝华", ["2026-07-20"]]])).bd, "阿木");
});

Deno.test("applyHandover: 链式交接按日期升序逐段应用", () => {
  const chain: Handover[] = [
    { fromBd: "阿木", toBd: "李汝华", date: "2026-07-01" },
    { fromBd: "李汝华", toBd: "何莎莎", date: "2026-09-15" },
  ];
  const act = actions([["李汝华", ["2026-07-20"]], ["何莎莎", ["2026-09-20"]]]);
  assertEquals(applyHandover("阿木", "PH", "wang888", "2026-10-01", chain, act).bd, "何莎莎");
  assertEquals(applyHandover("阿木", "PH", "wang888", "2026-08-01", chain, act).bd, "李汝华");
  assertEquals(applyHandover("阿木", "PH", "wang888", "2026-06-01", chain, act).bd, "阿木");
});

// ---------- isHandoverBoundary ----------

Deno.test("isHandoverBoundary: 仅 VID 推算来源、且落在转移日 ±5 天内", () => {
  assert(isHandoverBoundary("2026-07-18T00:00:00Z", "vid", "2026-07-20"));
  assert(!isHandoverBoundary("2026-07-01T00:00:00Z", "vid", "2026-07-20"));
  assert(!isHandoverBoundary("2026-07-18T00:00:00Z", "sheet", "2026-07-20"));
  assert(!isHandoverBoundary(null, "vid", "2026-07-20"));
  assert(!isHandoverBoundary("2026-07-18T00:00:00Z", "vid", null));
});

// ---------- attributeRows（端到端瀑布）----------

function ctx(over: Partial<AttrContext> = {}): AttrContext {
  return {
    vidRegs: new Map(),
    manualAlias: new Map(),
    ownership: new Map(),
    vidAlias: new Map(),
    handovers: new Map(),
    creatorActions: new Map(),
    reviewOverrides: new Map(),
    ...over,
  };
}

function row(over: Partial<AttrInputRow> = {}): AttrInputRow {
  return {
    key: "k1",
    creativeType: "video",
    vid: "7400000000000000000",
    accountName: "王姐好物",
    country: "PH",
    postedAt: "2026-08-01T00:00:00Z",
    postedAtSource: "sheet",
    currency: "USD",
    cost: 1,
    grossRevenue: 10,
    orders: 1,
    ...over,
  };
}

Deno.test("attributeRows: 商品卡 / 其他类型不归人", () => {
  const { rows } = attributeRows(
    [row({ key: "a", creativeType: "product_card" }), row({ key: "b", creativeType: "other" })],
    ctx(),
  );
  assertEquals(rows.map((r) => r.bucket), ["PRODUCT_CARD", "OTHER"]);
});

Deno.test("attributeRows: VID 强归因全局生效（登记站点与行站点不同也命中）", () => {
  const vidRegs = new Map([[
    "7400000000000000000",
    [{ staff: "阿南", role: "EDITOR" as const, registerDate: "2026-05-01", country: "VN" }],
  ]]);
  const { rows } = attributeRows([row({ country: "PH" })], ctx({ vidRegs }));
  assertEquals(rows[0].bucket, "STAFF");
  assertEquals(rows[0].staff, "阿南");
  assertEquals(rows[0].source, "EDITOR");
  assertEquals(rows[0].matchType, "VID");
  assertEquals(rows[0].country, "PH"); // 行站点优先
  // V3 §3.5：VID 强归因维持全局，身份层才按站点隔离 —— 这是有意保留的差异
});

Deno.test("attributeRows: 直播/图片也先过 VID 强归因（2026-12-01 变更）；没命中 → OTHER（图片/直播）", () => {
  const vidRegs = new Map([[
    "7400000000000000000",
    [{ staff: "阿南", role: "EDITOR" as const, registerDate: "2026-05-01", country: "PH" }],
  ]]);
  const { rows } = attributeRows([row({ key: "a", creativeType: "live" }), row({ key: "b", creativeType: "image" }), row({ key: "c", creativeType: "image", vid: "" }), row({ key: "d", creativeType: "live", vid: "" })], ctx({ vidRegs }));
  const by = new Map(rows.map((r) => [r.key, r.staff ? `${r.staff}/${r.source}` : r.bucket]));
  assertEquals(["a", "b", "c", "d"].map((k) => by.get(k)), ["阿南/EDITOR", "阿南/EDITOR", "OTHER", "OTHER"]);
});

const DUAL_REGS = new Map([[
  "7400000000000000000",
  [
    { staff: "李汝华", role: "BD" as const, registerDate: "2026-05-01", country: "PH" },
    { staff: "何莎莎", role: "BD" as const, registerDate: "2026-06-01", country: "PH" },
  ],
]]);

/** 同一天登记：规则判不了，VID 层放弃 */
const SAME_DAY_REGS = new Map(Array.from(DUAL_REGS, ([v, rs]) => [v, rs.map((r) => ({ ...r, registerDate: "2026-05-01" }))]));

/** staff_site_permissions：李汝华 2026-07-01 起负责 PH，何莎莎 2026-09-15 起也在 PH */
const PH_PERMS = new Map([[
  "PH",
  [
    { staff: "李汝华", country: "PH", start: "2026-07-01", end: null },
    { staff: "何莎莎", country: "PH", start: "2026-09-15", end: null },
  ],
]]);

Deno.test("isSiteOwner: 结束日当天仍是旧人、新人从次日起（交接当天归旧人，2026-11-30 起）", () => {
  const perms = new Map([["US", [
    { staff: "李汝华", country: "US", start: "2026-04-01", end: "2026-11-30" },
    { staff: "黄汝桦", country: "US", start: "2026-12-01", end: null },
  ]]]);
  assertEquals(isSiteOwner(perms, "US", "李汝华", "2026-11-30"), true);
  assertEquals(isSiteOwner(perms, "US", "黄汝桦", "2026-11-30"), false);
  assertEquals(isSiteOwner(perms, "US", "李汝华", "2026-12-01"), false);
  assertEquals(isSiteOwner(perms, "US", "黄汝桦", "2026-12-01"), true);
  assertEquals(isSiteOwner(perms, "us", "黄汝桦", "2027-01-01"), true);
});

/** 2026-12-25 规则：VID 双登记自动判，取 [归谁, 规则, 是否自动] */
const dual = (regs: Array<[string, string | null] | [string, string | null, Role]>, sitePermissions: AttrContext["sitePermissions"], extra: Partial<AttrContext> = {}) => {
  const vidRegs = new Map([[
    "7400000000000000000",
    regs.map(([staff, registerDate, role = "BD"]) => ({ staff, role, registerDate, country: "PH" })),
  ]]);
  const { rows, reviews } = attributeRows([row()], ctx({ vidRegs, sitePermissions, asOfDate: "2026-12-25", ...extra }));
  const r = reviews.find((x) => x.type === "VID_DUAL_SOURCE")!;
  return [rows[0].matchType === "VID" ? rows[0].staff : null, (r.detail as { rule: string }).rule, r.auto];
};

Deno.test("VID 双登记（2026-12-25，变更）：只有后登记的人登记当天是站点负责人 → 归他", () => {
  const p = new Map([["PH", [{ staff: "何莎莎", country: "PH", start: "2026-05-15", end: null }]]]);
  assertEquals(dual([["李汝华", "2026-05-01"], ["何莎莎", "2026-06-01"]], p), ["何莎莎", "ONE_SITE_OWNER", true]);
});

Deno.test("VID 双登记：都是站点负责人 → 归最早登记，隔多久都不被后者接手（没有 90 天）", () => {
  const p = new Map([["PH", ["阿木", "李汝华"].map((staff) => ({ staff, country: "PH", start: "2025-06-13", end: null }))]]);
  assertEquals(dual([["李汝华", "2026-09-02"], ["阿木", "2026-01-21"]], p), ["阿木", "EARLIEST_SITE_OWNER", true]);
});

Deno.test("VID 双登记：都不是站点负责人 → 归最早登记；同一人多次登记按他第一次比", () => {
  assertEquals(dual([["李汝华", "2026-05-01"], ["何莎莎", "2026-06-01"]], new Map()), ["李汝华", "EARLIEST", true]);
  assertEquals(dual([["李汝华", "2026-05-01"], ["何莎莎", "2026-06-01"], ["李汝华", "2026-07-01"]], new Map()), ["李汝华", "EARLIEST", true]);
});

Deno.test("VID 双登记：没有登记日期的不参与比较；同日 / 全无日期 / BD 与剪辑混合 → 人工；全是剪辑 → 按默认", () => {
  assertEquals(dual([["阿木", null], ["林乐欣", "2026-02-10"]], new Map()), ["林乐欣", "EARLIEST", true]);
  assertEquals(dual([["阿木", "2026-02-10"], ["林乐欣", "2026-02-10"]], new Map()), [null, "MANUAL_REQUIRED", false]);
  assertEquals(dual([["阿木", null], ["林乐欣", null]], new Map()), [null, "MANUAL_REQUIRED", false]);
  assertEquals(dual([["阿木", "2026-02-10", "EDITOR"], ["林乐欣", "2026-03-10"]], new Map()), [null, "MANUAL_REQUIRED", false]);
  assertEquals(dual([["阿木", "2026-02-10", "EDITOR"], ["林乐欣", "2026-03-10", "EDITOR"]], new Map()), [null, "EDITORS_ONLY", true]);
});

Deno.test("VID 双登记：人工判忽略 → 不归人，且不标自动（保住人工记录）", () => {
  const reviewOverrides = new Map([["VID_DUAL:7400000000000000000", ""]]);
  assertEquals(dual([["李汝华", "2026-05-01"], ["何莎莎", "2026-06-01"]], new Map(), { reviewOverrides }), [null, "MANUAL_IGNORED", false]);
});

Deno.test("A5：VID 层放弃后昵称路径照常生效（不是直接丢弃这一行）", () => {
  const norm = normalizeName("王姐好物");
  const ownership = new Map([[identityKey("PH", norm), { bd: "林乐欣", keyType: "NICKNAME" as const, country: "PH" }]]);
  const { rows } = attributeRows(
    [row()],
    ctx({ vidRegs: SAME_DAY_REGS, ownership, sitePermissions: PH_PERMS, asOfDate: "2026-09-20" }),
  );
  assertEquals(rows[0].staff, "林乐欣");
  assertEquals(rows[0].matchType, "REGISTRY");
});

Deno.test("attributeRows: VID_DUAL_SOURCE 的人工判定优先于默认规则", () => {
  const vidRegs = new Map([[
    "7400000000000000000",
    [
      { staff: "李汝华", role: "BD" as const, registerDate: "2026-05-01", country: "PH" },
      { staff: "何莎莎", role: "BD" as const, registerDate: "2026-06-01", country: "PH" },
    ],
  ]]);
  const reviewOverrides = new Map([["VID_DUAL:7400000000000000000", "李汝华"]]);
  const { rows } = attributeRows([row()], ctx({ vidRegs, reviewOverrides }));
  assertEquals(rows[0].staff, "李汝华");
});

Deno.test("attributeRows: pickVidOwner 按姓名去重（双角色 bug，V3 7.3 要改成 staff+role）", () => {
  // 阿南既以剪辑身份、又以 BD 身份登记过同一 VID：
  // 现状按姓名折叠成一条并取日期较新者 → 角色被判成 BD，且不产生 VID_DUAL_SOURCE 审查项
  const vidRegs = new Map([[
    "7400000000000000000",
    [
      { staff: "阿南", role: "EDITOR" as const, registerDate: "2026-05-01", country: "VN" },
      { staff: "阿南", role: "BD" as const, registerDate: "2026-06-01", country: "VN" },
    ],
  ]]);
  const { rows, reviews } = attributeRows([row({ country: "VN" })], ctx({ vidRegs }));
  assertEquals(rows[0].staff, "阿南");
  assertEquals(rows[0].source, "BD"); // V3 7.3：改成 staff+role 去重后这里应产生 VID_DUAL_SOURCE 审查项
  assertEquals(reviews.length, 0);
});

Deno.test("attributeRows: 昵称路径优先级 人工别名 > 建联归属 > VID 推断别名", () => {
  const norm = normalizeName("王姐好物");
  const base = {
    manualAlias: new Map([[identityKey("PH", norm), { bd: "手动", country: "PH" }]]),
    ownership: new Map([[identityKey("PH", norm), { bd: "建联", keyType: "NICKNAME" as const, country: "PH" }]]),
    vidAlias: new Map([[identityKey("PH", norm), { bd: "别名", country: "PH" }]]),
  };
  const r0 = attributeRows([row({ vid: "" })], ctx(base)).rows[0];
  assertEquals([r0.staff, r0.matchType], ["手动", "ALIAS_MANUAL"]);
  const r1 = attributeRows([row({ vid: "" })], ctx({ ...base, manualAlias: new Map() })).rows[0];
  assertEquals([r1.staff, r1.matchType], ["建联", "REGISTRY"]);
  const r2 = attributeRows([row({ vid: "" })], ctx({ ...base, manualAlias: new Map(), ownership: new Map() })).rows[0];
  assertEquals([r2.staff, r2.matchType], ["别名", "ALIAS_VID"]);
});

Deno.test("attributeRows: 站点对不上不做跨站点兜底 → UNMATCHED", () => {
  const norm = normalizeName("王姐好物");
  const ownership = new Map([[identityKey("PH", norm), { bd: "李汝华", keyType: "NICKNAME" as const, country: "PH" }]]);
  const { rows } = attributeRows([row({ vid: "", country: "PH2" })], ctx({ ownership }));
  assertEquals(rows[0].bucket, "UNMATCHED");
});

Deno.test("attributeRows: 账号名为空 → UNMATCHED", () => {
  const { rows } = attributeRows([row({ vid: "", accountName: "-" })], ctx());
  assertEquals(rows[0].bucket, "UNMATCHED");
});

Deno.test("attributeRows: 别名投票 —— 同一 BD 的 VID 命中行推断出新别名", () => {
  const vidRegs = new Map([[
    "7400000000000000000",
    [{ staff: "李汝华", role: "BD" as const, registerDate: "2026-05-01", country: "PH" }],
  ]]);
  const { newAliases, rows } = attributeRows(
    [row({ key: "a" }), row({ key: "b", vid: "", accountName: "王姐好物" })],
    ctx({ vidRegs }),
  );
  assertEquals(newAliases.length, 1);
  assertEquals(newAliases[0].bd, "李汝华");
  assertEquals(newAliases[0].aliasNorm, normalizeName("王姐好物"));
  // 当次生效：无 VID 的那行立刻用上新别名
  assertEquals(rows[1].staff, "李汝华");
  assertEquals(rows[1].matchType, "ALIAS_VID");
  // V3 §事实 2：将来别名要改成「别名 → 达人实体 → 按发布时间查区间」，不再直接定 BD
});

Deno.test("attributeRows: 同一昵称投给两个 BD → ALIAS_VOTE_CONFLICT，别名不生效", () => {
  const vidRegs = new Map([
    ["7400000000000000001", [{ staff: "李汝华", role: "BD" as const, registerDate: "2026-05-01", country: "PH" }]],
    ["7400000000000000002", [{ staff: "何莎莎", role: "BD" as const, registerDate: "2026-05-01", country: "PH" }]],
  ]);
  const { newAliases, reviews } = attributeRows(
    [row({ key: "a", vid: "7400000000000000001" }), row({ key: "b", vid: "7400000000000000002" })],
    ctx({ vidRegs }),
  );
  assertEquals(newAliases.length, 0);
  assertEquals(reviews.filter((r) => r.type === "ALIAS_VOTE_CONFLICT").length, 1);
});

Deno.test("attributeRows: 投票与建联表归属冲突 → 审查项，按建联表", () => {
  const norm = normalizeName("王姐好物");
  const vidRegs = new Map([[
    "7400000000000000000",
    [{ staff: "李汝华", role: "BD" as const, registerDate: "2026-05-01", country: "PH" }],
  ]]);
  const ownership = new Map([[identityKey("PH", norm), { bd: "何莎莎", keyType: "NICKNAME" as const, country: "PH" }]]);
  const { reviews, newAliases, rows } = attributeRows(
    [row({ key: "a" }), row({ key: "b", vid: "" })],
    ctx({ vidRegs, ownership }),
  );
  assertEquals(newAliases.length, 0);
  assertEquals(reviews.filter((r) => r.type === "ALIAS_VOTE_CONFLICT").length, 1);
  assertEquals(rows[1].staff, "何莎莎");
});

Deno.test("attributeRows: 昵称路径叠加站点交接分段", () => {
  const norm = normalizeName("王姐好物");
  const ownership = new Map([[identityKey("PH", norm), { bd: "阿木", keyType: "NICKNAME" as const, country: "PH" }]]);
  const handovers = new Map([["PH", HANDOVER]]);
  const creatorActions = actions([["李汝华", ["2026-07-20"]]], norm);
  const after = attributeRows([row({ vid: "", postedAt: "2026-08-01T00:00:00Z" })], ctx({ ownership, handovers, creatorActions })).rows[0];
  assertEquals(after.staff, "李汝华");
  assertEquals(after.handoverApplied, true);
  const before = attributeRows([row({ vid: "", postedAt: "2026-07-10T00:00:00Z" })], ctx({ ownership, handovers, creatorActions })).rows[0];
  assertEquals(before.staff, "阿木");
});

Deno.test("attributeRows: VID 推算发布时间卡在转移日附近 → HANDOVER_BOUNDARY 抽查项（聚合）", () => {
  const norm = normalizeName("王姐好物");
  const ownership = new Map([[identityKey("PH", norm), { bd: "阿木", keyType: "NICKNAME" as const, country: "PH" }]]);
  const handovers = new Map([["PH", HANDOVER]]);
  const creatorActions = actions([["李汝华", ["2026-07-20"]]], norm);
  const { reviews } = attributeRows(
    [row({ vid: "", postedAt: "2026-07-21T00:00:00Z", postedAtSource: "vid" })],
    ctx({ ownership, handovers, creatorActions }),
  );
  const b = reviews.filter((r) => r.type === "HANDOVER_BOUNDARY");
  assertEquals(b.length, 1);
  assertEquals(b[0].reviewKey, "HND:PH|2026-07-20");
});

// ---------- 人工白名单（2026-12-01） ----------
import { buildWhitelistIndex, matchWhitelist, whitelistKey, type WhitelistRule } from "./attribution.ts";

function wlCtx(rules: WhitelistRule[], extra?: Partial<AttrContext>, handleNicks?: Map<string, Array<{ country: string; nick: string }>>, handleVids?: Map<string, string[]>): AttrContext {
  return {
    vidRegs: new Map(),
    manualAlias: new Map(),
    ownership: new Map(),
    vidAlias: new Map(),
    handovers: new Map(),
    creatorActions: new Map(),
    reviewOverrides: new Map(),
    whitelist: buildWhitelistIndex(rules, handleNicks, handleVids),
    month: "2026-10",
    ...extra,
  };
}
function wlRow(p: Partial<AttrInputRow>): AttrInputRow {
  return { key: "r1", creativeType: "video", vid: "", accountName: "", country: "PH", postedAt: null, postedAtSource: null, currency: "USD", cost: 0, grossRevenue: 0, orders: 0, ...p };
}
const rule = (p: Partial<WhitelistRule>): WhitelistRule => ({ id: "w", dim: "VID", key: "", country: "", action: "ASSIGN", staff: "", role: "BD", monthFrom: null, monthTo: null, ...p });

Deno.test("白名单①：VID 归给 A，A 没登记过也归 A，且优先于他人 VID 登记", () => {
  const ctx = wlCtx([rule({ key: "111", staff: "A" })], {
    vidRegs: new Map([["111", [{ staff: "B", role: "BD", registerDate: "2026-10-01", country: "PH" }]]]),
  });
  const r = attributeRows([wlRow({ vid: "111", accountName: "kuya" })], ctx).rows[0];
  assertEquals([r.bucket, r.staff, r.matchType], ["STAFF", "A", "MANUAL_VID"]);
});

Deno.test("白名单②：达人不归给 B，B 登记了 VID 也不算 B → 落到昵称路径/无建联", () => {
  const ctx = wlCtx([rule({ dim: "NICKNAME", key: "kuya", action: "EXCLUDE", staff: "B" })], {
    vidRegs: new Map([["111", [{ staff: "B", role: "BD", registerDate: "2026-10-01", country: "PH" }]]]),
    ownership: new Map([[identityKey("PH", "kuya"), { bd: "B", keyType: "NICKNAME", country: "PH" }]]),
  });
  const r = attributeRows([wlRow({ vid: "111", accountName: "Kuya" })], ctx).rows[0];
  assertEquals(r.bucket, "UNMATCHED");
});

Deno.test("白名单②：排除 B 后有其他来源 → 归下一个来源", () => {
  const ctx = wlCtx([rule({ dim: "NICKNAME", key: "kuya", action: "EXCLUDE", staff: "B" })], {
    vidRegs: new Map([["111", [{ staff: "B", role: "BD", registerDate: "2026-10-01", country: "PH" }]]]),
    ownership: new Map([[identityKey("PH", "kuya"), { bd: "C", keyType: "NICKNAME", country: "PH" }]]),
  });
  const r = attributeRows([wlRow({ vid: "111", accountName: "kuya" })], ctx).rows[0];
  assertEquals([r.staff, r.matchType], ["C", "REGISTRY"]);
});

Deno.test("白名单：用户名规则经 登记昵称 / co_vid 两条线命中", () => {
  const ctx = wlCtx([rule({ dim: "HANDLE", key: "kuya_ph", staff: "A" })], {},
    new Map([["kuya_ph", [{ country: "PH", nick: "kuya jewelry" }]]]), new Map([["kuya_ph", ["222"]]]));
  const rows = attributeRows([wlRow({ key: "a", accountName: "Kuya Jewelry" }), wlRow({ key: "b", vid: "222", accountName: "other" })], ctx).rows;
  assertEquals(rows.map((r) => r.staff), ["A", "A"]);
});

Deno.test("白名单：站点与月份范围、同维度冲突", () => {
  const idx = buildWhitelistIndex([
    rule({ id: "1", key: "111", staff: "A", country: "TH" }),
    rule({ id: "2", key: "333", staff: "A", monthFrom: "2026-11" }),
    rule({ id: "3", key: "444", staff: "A" }),
    rule({ id: "4", key: "444", staff: "B" }),
  ]);
  assertEquals(matchWhitelist(idx, { vid: "111", accountName: "", country: "PH" }, "2026-10").assign, null);
  assertEquals(matchWhitelist(idx, { vid: "333", accountName: "", country: "PH" }, "2026-10").assign, null);
  assertEquals(matchWhitelist(idx, { vid: "333", accountName: "", country: "PH" }, "2026-11").assign?.staff, "A");
  const c = matchWhitelist(idx, { vid: "444", accountName: "", country: "PH" }, "2026-10");
  assertEquals([c.assign, c.conflict?.length], [null, 2]);
  assertEquals(whitelistKey("HANDLE", " @Kuya_PH "), "kuya_ph");
});

Deno.test("白名单：VID 归给优先于昵称归给；商品卡不受影响", () => {
  const ctx = wlCtx([rule({ key: "111", staff: "A" }), rule({ dim: "NICKNAME", key: "kuya", staff: "B" })]);
  const rows = attributeRows([wlRow({ key: "a", vid: "111", accountName: "kuya" }), wlRow({ key: "b", accountName: "kuya" }), wlRow({ key: "c", creativeType: "product_card", accountName: "kuya" })], ctx).rows;
  assertEquals(rows.map((r) => r.staff ?? r.bucket), ["A", "B", "PRODUCT_CARD"]);
  assertEquals(rows.map((r) => r.matchType ?? null), ["MANUAL_VID", "MANUAL", null]);
});

Deno.test("白名单：不归给任何人 → 无建联；VID 级压过昵称级归给，昵称级不压 VID 级归给", () => {
  const regs = new Map([["111", [{ staff: "B", role: "BD" as const, registerDate: "2026-10-01", country: "PH" }]]]);
  const own = new Map([[identityKey("PH", "kuya"), { bd: "C", keyType: "NICKNAME" as const, country: "PH" }]]);
  const a = attributeRows([wlRow({ vid: "111", accountName: "kuya" })], wlCtx([rule({ key: "111", action: "EXCLUDE", staff: "任何人" }), rule({ dim: "NICKNAME", key: "kuya", staff: "A" })], { vidRegs: regs, ownership: own })).rows[0];
  assertEquals(a.bucket, "UNMATCHED");
  const b = attributeRows([wlRow({ vid: "111", accountName: "kuya" })], wlCtx([rule({ dim: "NICKNAME", key: "kuya", action: "EXCLUDE", staff: "任何人" }), rule({ key: "111", staff: "A" })], { vidRegs: regs, ownership: own })).rows[0];
  assertEquals([b.staff, b.matchType], ["A", "MANUAL_VID"]);
});

Deno.test("未归因自有素材：自有账号没归到人 → OWN；归到剪辑的不变；其他达人仍 UNMATCHED", () => {
  const ctx = wlCtx([], {
    vidRegs: new Map([["9", [{ staff: "小莫", role: "EDITOR", registerDate: "2026-10-01", country: "PH" }]]]),
    ownAccounts: new Set([identityKey("PH", "eagle")]),
  });
  const rows = attributeRows([wlRow({ key: "a", accountName: "Eagle" }), wlRow({ key: "b", vid: "9", accountName: "Eagle" }), wlRow({ key: "c", accountName: "Kuya" }), wlRow({ key: "d", accountName: "Eagle", country: "TH" })], ctx).rows;
  const by = new Map(rows.map((r) => [r.key, r.staff ?? r.bucket]));
  assertEquals(["a", "b", "c", "d"].map((k) => by.get(k)), ["OWN", "小莫", "UNMATCHED", "UNMATCHED"]);
});

Deno.test("自有账号不按达人维度归因：BD 发过样（建联归属）也不归 BD → OWN；剪辑登记 VID 照常归剪辑", () => {
  const ctx = wlCtx([], {
    vidRegs: new Map([["9", [{ staff: "王诗蔓", role: "EDITOR", registerDate: "2026-10-01", country: "PH" }]]]),
    ownership: new Map([[identityKey("PH", "look991zy"), { bd: "林乐欣", keyType: "HANDLE", country: "PH" }], [identityKey("PH", "eagle"), { bd: "林乐欣", keyType: "NICKNAME", country: "PH" }]]),
    ownAccounts: new Set([identityKey("PH", "eagle"), identityKey("PH", "look991zy")]),
  });
  const rows = attributeRows([wlRow({ key: "a", vid: "1", accountName: "look991zy" }), wlRow({ key: "b", accountName: "Eagle" }), wlRow({ key: "c", vid: "9", accountName: "Eagle" })], ctx).rows;
  const by = new Map(rows.map((r) => [r.key, r.staff ?? r.bucket]));
  assertEquals(["a", "b", "c"].map((k) => by.get(k)), ["OWN", "OWN", "王诗蔓"]);
});

Deno.test("建联归属：只发样没回收素材的 BD 照常拿归属，但标 ownerRecovered=false（1201.439）", () => {
  const g = new Map([
    ["PH\u001fkuya", [
      { matchKey: "kuya", staff: "A", date: "2026-01-01", sheet: "建联-A", rowNumber: 1, display: "kuya", country: "PH", recovered: false },
      { matchKey: "kuya", staff: "B", date: "2026-02-01", sheet: "建联-B", rowNumber: 2, display: "kuya", country: "PH", recovered: true },
      { matchKey: "kuya", staff: "B", date: "2026-03-01", sheet: "建联-B", rowNumber: 3, display: "kuya", country: "PH", recovered: true },
    ]],
    ["PH\u001fsolo", [{ matchKey: "solo", staff: "A", date: "2026-01-01", sheet: "建联-A", rowNumber: 4, display: "solo", country: "PH", recovered: false }]],
  ]);
  const { owners } = resolveOwnership(g, "NICKNAME");
  assertEquals(owners.map((o) => [o.matchKey, o.ownerBd, o.ownerRecovered]), [["kuya", "A", false], ["solo", "A", false]]);
  const ctx = wlCtx([], { ownership: new Map([[identityKey("PH", "kuya"), { bd: "A", keyType: "NICKNAME", country: "PH", recovered: false }], [identityKey("PH", "rec"), { bd: "B", keyType: "NICKNAME", country: "PH", recovered: true }]]) });
  const rows = attributeRows([wlRow({ key: "a", accountName: "kuya" }), wlRow({ key: "b", accountName: "rec" })], ctx).rows;
  const by = new Map(rows.map((r) => [r.key, `${r.staff}/${r.matchType}`]));
  assertEquals([by.get("a"), by.get("b")], ["A/REGISTRY_NOVID", "B/REGISTRY"]);
});

Deno.test("自有账号：BD 的 VID 登记不算（只认剪辑）→ 没剪辑登记就是 OWN", () => {
  const ctx = wlCtx([], {
    vidRegs: new Map([
      ["1", [{ staff: "阿木", role: "BD", registerDate: "2025-06-05", country: "PH" }]],
      ["2", [{ staff: "阿木", role: "BD", registerDate: "2025-06-05", country: "PH" }, { staff: "小莫", role: "EDITOR", registerDate: "2025-06-06", country: "PH" }]],
      ["3", [{ staff: "阿木", role: "BD", registerDate: "2025-06-05", country: "PH" }]],
    ]),
    ownAccounts: new Set([identityKey("PH", "accessoryplug")]),
  });
  const rows = attributeRows([wlRow({ key: "a", vid: "1", accountName: "Accessoryplug" }), wlRow({ key: "b", vid: "2", accountName: "Accessoryplug" }), wlRow({ key: "c", vid: "3", accountName: "realcreator" })], ctx).rows;
  const by = new Map(rows.map((r) => [r.key, r.staff ?? r.bucket]));
  assertEquals(["a", "b", "c"].map((k) => by.get(k)), ["OWN", "小莫", "阿木"]);
});

Deno.test("图片按用户名归 BD；自有账号的图片没命中 → OTHER（不是 OWN）", () => {
  const c = wlCtx([], {
    ownership: new Map([[identityKey("PH", "kuya"), { bd: "A", keyType: "NICKNAME", country: "PH", recovered: true }]]),
    ownAccounts: new Set([identityKey("PH", "eagle")]),
  });
  const rows = attributeRows([wlRow({ key: "a", creativeType: "image", accountName: "kuya" }), wlRow({ key: "b", creativeType: "image", accountName: "Eagle" }), wlRow({ key: "c", accountName: "Eagle" })], c).rows;
  const by = new Map(rows.map((r) => [r.key, r.staff ?? r.bucket]));
  assertEquals(["a", "b", "c"].map((k) => by.get(k)), ["A", "OTHER", "OWN"]);
});

Deno.test("同一人 BD + 剪辑：剪辑登记的 VID 记剪辑角色，达人归属记 BD 角色", () => {
  const c = wlCtx([], {
    vidRegs: new Map([["9", [{ staff: "阿南", role: "EDITOR", registerDate: "2026-10-01", country: "PH" }]]]),
    ownership: new Map([[identityKey("PH", "kuya"), { bd: "阿南", keyType: "NICKNAME", country: "PH", recovered: true }]]),
  });
  const rows = attributeRows([wlRow({ key: "a", vid: "9", accountName: "x" }), wlRow({ key: "b", vid: "1", accountName: "kuya" })], c).rows;
  const by = new Map(rows.map((r) => [r.key, `${r.staff}/${r.source}`]));
  assertEquals([by.get("a"), by.get("b")], ["阿南/EDITOR", "阿南/BD"]);
});

Deno.test("无素材看当前归属 BD 本人：交接后落到新 BD，新 BD 没登记过 VID → REGISTRY_NOVID", () => {
  const base = {
    ownership: new Map([[identityKey("PH", "kuya"), { bd: "A", keyType: "NICKNAME" as const, country: "PH", recovered: true }]]),
    handovers: new Map([["PH", [{ fromBd: "A", toBd: "B", date: "2026-07-01" }]]]),
    creatorActions: new Map([[identityKey("PH", "kuya"), new Map([["A", ["2026-01-01"]], ["B", ["2026-07-05"]]])]]),
  };
  const r = (rec?: Map<string, string>) => attributeRows([wlRow({ key: "a", vid: "1", accountName: "kuya", postedAt: "2026-08-01T00:00:00Z" })], wlCtx([], { ...base, creatorRecovered: rec })).rows[0];
  const a = r(new Map());
  assertEquals([a.staff, a.matchType], ["B", "REGISTRY_NOVID"]);
  const b = r(new Map([[`${identityKey("PH", "kuya")}\u001fB`, "2026-07-20"]]));
  assertEquals([b.staff, b.matchType], ["B", "REGISTRY"]);
});

Deno.test("白名单全部剔除：达人视频 → UNMATCHED，自有账号视频 → OWN", () => {
  const c = wlCtx([rule({ dim: "NICKNAME", key: "kuya", action: "EXCLUDE", staff: "任何人" }), rule({ dim: "NICKNAME", key: "eagle", action: "EXCLUDE", staff: "任何人" })], {
    ownership: new Map([[identityKey("PH", "kuya"), { bd: "A", keyType: "NICKNAME", country: "PH" }]]),
    ownAccounts: new Set([identityKey("PH", "eagle")]),
  });
  const rows = attributeRows([wlRow({ key: "a", accountName: "kuya" }), wlRow({ key: "b", accountName: "Eagle" })], c).rows;
  assertEquals(rows.map((x) => x.bucket), ["UNMATCHED", "OWN"]);
});

Deno.test("交接 4 案例（负责人 2026-12-01）+ 回收不改以前月份", () => {
  const K = identityKey("PH", "kuya");
  // bActs = BD2 交接后的动作日期；aRec / bRec = BD1 / BD2 第一次登记 VID 的日期（undefined = 从没回收）
  const run = (month: string, bActs: string[] | null, bRec?: string, aRec?: string) =>
    attributeRows(
      [wlRow({ key: "a", vid: "1", accountName: "kuya", postedAt: "2026-08-01T00:00:00Z" })],
      wlCtx([], {
        month,
        ownership: new Map([[K, { bd: "BD1", keyType: "NICKNAME" as const, country: "PH", recovered: false }]]),
        handovers: new Map([["PH", [{ fromBd: "BD1", toBd: "BD2", date: "2026-07-01" }]]]),
        creatorActions: new Map([[K, new Map([["BD1", ["2026-01-01"]], ...(bActs ? [["BD2", bActs] as [string, string[]]] : [])])]]),
        creatorRecovered: new Map([
          ...(aRec ? [[`${K}\u001fBD1`, aRec] as [string, string]] : []),
          ...(bRec ? [[`${K}\u001fBD2`, bRec] as [string, string]] : []),
        ]),
      }),
    ).rows[0];
  const f = (r: { staff?: string; matchType?: string }) => `${r.staff}/${r.matchType}`;
  assertEquals(f(run("2026-08", null)), "BD1/REGISTRY_NOVID"); // ①② BD1 只发样；BD2 没动作 → 仍归 BD1（无素材）
  assertEquals(f(run("2026-08", ["2026-07-10"], "2026-07-10")), "BD2/REGISTRY"); // ③ BD2 回收（登记 VID 也算接手）→ BD2 正常
  assertEquals(f(run("2026-08", ["2026-07-10"])), "BD2/REGISTRY_NOVID"); // ④ BD2 只发样 → BD2 无素材
  assertEquals(f(run("2026-08", ["2026-07-10"], "2026-09-15")), "BD2/REGISTRY_NOVID"); // ④ 9 月才回收：8 月仍是无素材（重算也不变）
  assertEquals(f(run("2026-09", ["2026-07-10"], "2026-09-15")), "BD2/REGISTRY"); // 9 月起正常
  assertEquals(f(run("2026-08", null, undefined, "2026-10-01")), "BD1/REGISTRY_NOVID"); // 未交接同理：BD1 10 月才回收，8 月仍无素材
});

Deno.test("回收日期：没填登记日期用发样日期，但不早于 VID 发布日；都没有用发布日；VID 解不出且无日期 → 不算", () => {
  const vid = "7672371522777907200"; // 发布日 2026-08-10（UTC）
  assertEquals(recoveryDate("2026-09-01", "2026-01-01", vid), "2026-09-01");
  assertEquals(recoveryDate(null, "2026-01-01", vid), "2026-08-10"); // 发样早于发布 → 取发布日
  assertEquals(recoveryDate(null, "2026-08-20", vid), "2026-08-20");
  assertEquals(recoveryDate(null, null, vid), "2026-08-10");
  assertEquals(recoveryDate(null, null, "123"), null);
  assertEquals(recoveryDate(null, "2026-03-01", "123"), "2026-03-01");
});

// ---------- 2026-12-03：多人证据 / VID 双登记按「登记当天是否站点负责人」自动判（负责人口径，变更） ----------
import { handoverChainHead } from "./attribution.ts";

/** 同一昵称两条 VID：李汝华 05-01 登记、何莎莎 06-01 登记，另有一行无 VID */
function multiRows() {
  return [
    row({ key: "a", vid: "7400000000000000001" }),
    row({ key: "b", vid: "7400000000000000002" }),
    row({ key: "c", vid: "" }),
  ];
}
function multiRegs(d1 = "2026-05-01", d2 = "2026-06-01", s1 = "李汝华", s2 = "何莎莎") {
  return new Map([
    ["7400000000000000001", [{ staff: s1, role: "BD" as const, registerDate: d1, country: "PH" }]],
    ["7400000000000000002", [{ staff: s2, role: "BD" as const, registerDate: d2, country: "PH" }]],
  ]);
}
const perms = (list: Array<[string, string, string | null]>) =>
  new Map([["PH", list.map(([staff, start, end]) => ({ staff, country: "PH", start, end }))]]);
const aliasReview = (reviews: { type: string; detail: unknown; auto?: boolean }[]) =>
  reviews.find((r) => r.type === "ALIAS_VOTE_CONFLICT") as { detail: { rule: string; chosen: string | null }; auto?: boolean };

Deno.test("多人证据：登记时都不是站点负责人 → 不归任何人、不等人判；库里旧别名也不用", () => {
  const norm = normalizeName("王姐好物");
  const vidAlias = new Map([[identityKey("PH", norm), { bd: "李汝华", country: "PH" }]]);
  const { rows, reviews, newAliases } = attributeRows(multiRows(), ctx({ vidRegs: multiRegs(), vidAlias, sitePermissions: new Map() }));
  const r = aliasReview(reviews);
  assertEquals([r.detail.rule, r.auto], ["NO_SITE_OWNER", true]);
  assertEquals(newAliases.length, 0);
  assertEquals(rows.find((x) => x.key === "c")!.bucket, "UNMATCHED");
  // VID 行照常归登记人
  assertEquals(rows.find((x) => x.key === "a")!.staff, "李汝华");
});

Deno.test("多人证据：只有一人登记时是站点负责人（之后不负责也算）→ 别名归他", () => {
  const { rows, reviews, newAliases } = attributeRows(
    multiRows(),
    ctx({ vidRegs: multiRegs(), sitePermissions: perms([["何莎莎", "2026-05-15", "2026-07-31"]]) }),
  );
  const r = aliasReview(reviews);
  assertEquals([r.detail.rule, r.detail.chosen, r.auto], ["ONE_SITE_OWNER", "何莎莎", true]);
  assertEquals(newAliases.map((a) => a.bd), ["何莎莎"]);
  assertEquals(rows.find((x) => x.key === "c")!.staff, "何莎莎");
});

Deno.test("多人证据：前后任交接链 → 别名归前任，按发布时间分段", () => {
  const norm = normalizeName("王姐好物");
  const ctx0 = ctx({
    vidRegs: multiRegs("2026-05-01", "2026-07-20", "阿木", "李汝华"),
    sitePermissions: perms([["阿木", "2024-01-01", "2026-06-30"], ["李汝华", "2026-07-01", null]]),
    handovers: new Map([["PH", HANDOVER]]),
    creatorActions: actions([["阿木", ["2026-05-01"]], ["李汝华", ["2026-07-20"]]], norm),
  });
  const r = aliasReview(attributeRows(multiRows(), ctx0).reviews);
  assertEquals([r.detail.rule, r.detail.chosen, r.auto], ["HANDOVER_CHAIN", "阿木", true]);
  const after = attributeRows([...multiRows().slice(0, 2), row({ key: "c", vid: "", postedAt: "2026-08-01T00:00:00Z" })], ctx0).rows;
  assertEquals(after.find((x) => x.key === "c")!.staff, "李汝华");
  const before = attributeRows([...multiRows().slice(0, 2), row({ key: "c", vid: "", postedAt: "2026-06-01T00:00:00Z" })], ctx0).rows;
  assertEquals(before.find((x) => x.key === "c")!.staff, "阿木");
});

Deno.test("多人证据（2026-12-25，变更）：都是负责人且非交接 → 先登记者 90 天保护期，期满或他不再负责后由后者接手", () => {
  const run = (d2: string, end1: string | null, postedAt: string) => {
    const { rows, reviews } = attributeRows(
      [...multiRows().slice(0, 2), row({ key: "c", vid: "", postedAt })],
      ctx({ vidRegs: multiRegs("2026-05-01", d2), sitePermissions: perms([["李汝华", "2026-01-01", end1], ["何莎莎", "2026-01-01", null]]) }),
    );
    const r = aliasReview(reviews);
    assertEquals([r.detail.rule, r.auto], ["OWNER_TIMELINE", true]);
    return rows.find((x) => x.key === "c")!.staff;
  };
  assertEquals(run("2026-06-01", null, "2026-10-01T00:00:00Z"), "李汝华"); // 第 31 天登记，保护期内无效
  assertEquals(run("2026-09-01", null, "2026-10-01T00:00:00Z"), "何莎莎"); // 第 123 天登记，期满接手
  assertEquals(run("2026-09-01", null, "2026-07-01T00:00:00Z"), "李汝华"); // 接手前发布的仍归前者
  assertEquals(run("2026-06-01", "2026-05-20", "2026-10-01T00:00:00Z"), "何莎莎"); // 前者 05-20 离职，保护即失效
});

Deno.test("占位昵称（0 / - / n/a）不推断别名", () => {
  const { reviews, newAliases } = attributeRows(multiRows().map((r) => ({ ...r, accountName: "0" })), ctx({ vidRegs: multiRegs(), sitePermissions: new Map() }));
  assertEquals([reviews.length, newAliases.length], [0, 0]);
});

Deno.test("多人证据：建联表已有归属 → 按建联表，不等人判", () => {
  const norm = normalizeName("王姐好物");
  const ownership = new Map([[identityKey("PH", norm), { bd: "林乐欣", keyType: "NICKNAME" as const, country: "PH" }]]);
  const { rows, reviews } = attributeRows(multiRows(), ctx({ vidRegs: multiRegs(), ownership }));
  const r = aliasReview(reviews);
  assertEquals([r.detail.rule, r.auto], ["REGISTRY", true]);
  assertEquals(rows.find((x) => x.key === "c")!.staff, "林乐欣");
});

Deno.test("多人证据：人工判过忽略 → 规则想归人也不归", () => {
  const scoped = identityKey("PH", normalizeName("王姐好物"));
  const { rows, reviews } = attributeRows(
    multiRows(),
    ctx({ vidRegs: multiRegs(), sitePermissions: perms([["何莎莎", "2026-05-15", null]]), reviewOverrides: new Map([[`ALIAS:${scoped}`, ""]]) }),
  );
  assertEquals(aliasReview(reviews).auto, false);
  assertEquals(rows.find((x) => x.key === "c")!.bucket, "UNMATCHED");
});

Deno.test("VID 双登记：证据带登记当天是否负责（登记后不再负责也算）", () => {
  const { rows, reviews } = attributeRows(
    [row()],
    ctx({ vidRegs: DUAL_REGS, sitePermissions: perms([["李汝华", "2026-04-01", "2026-05-31"]]), asOfDate: "2026-09-20" }),
  );
  assertEquals([rows[0].staff, rows[0].matchType], ["李汝华", "VID"]);
  const ev = (reviews[0].detail as { atRegistration: Array<{ staff: string; siteOwner: boolean }> }).atRegistration;
  assertEquals(ev.map((e) => e.siteOwner), [true, false]);
});

Deno.test("handoverChainHead", () => {
  const hs: Handover[] = [{ fromBd: "湘红", toBd: "林乐欣", date: "2026-05-01" }, { fromBd: "阿木", toBd: "李汝华", date: "2026-07-01" }];
  assertEquals(handoverChainHead(hs, ["林乐欣", "湘红"]), "湘红");
  assertEquals(handoverChainHead(hs, ["林乐欣", "阿木"]), null);
  assertEquals(handoverChainHead(hs, ["阿木"]), null);
});

Deno.test("白名单通配（1204）：用户名 winfamily* 前缀匹配；经 VID 展开命中 Excel 昵称；不误中其他 win 开头", () => {
  const rule: WhitelistRule = { id: "w", dim: "HANDLE", key: whitelistKey("HANDLE", "winfamily*"), country: "TH", action: "EXCLUDE", staff: "任何人", role: "BD", monthFrom: null, monthTo: null };
  const handleVids = new Map([["winfamily_mookda01", ["9001"]], ["winsaksit", ["9002"]]]);
  const handleNicks = new Map([["winfamily_eve01", [{ country: "TH", nick: "eve nick" }]]]);
  const idx = buildWhitelistIndex([rule], handleNicks, handleVids);
  const hit = (vid: string, accountName: string, country = "TH") => matchWhitelist(idx, { vid, accountName, country }, "2026-11").exclude.has("任何人");
  assertEquals(hit("1", "winfamily_rnv16"), true); // 接口行：昵称位置就是用户名
  assertEquals(hit("9001", "Win family (Mookda)"), true); // Excel 行：经 VID→用户名
  assertEquals(hit("1", "Eve Nick"), true); // 经建联登记 用户名→昵称
  assertEquals(hit("9002", "Win มิวสิค Live.รีวิว"), false); // winsaksit 不是 winfamily 开头
  assertEquals(hit("1", "winmarmyint04"), false);
  assertEquals(hit("1", "winfamily_rnv16", "PH"), false); // 规则限 TH
});

Deno.test("白名单通配校验：* 只能在末尾、前缀 ≥3、VID 不支持", async () => {
  const { parseWlRow } = await import("./whitelist-sheet.ts");
  const staff = new Set(["林丽洪"]);
  const ok = parseWlRow(["达人用户名", "winfamily*", "TH", "不归给", "任何人"], staff);
  assertEquals(ok && "row" in ok ? ok.row.match_key : null, "winfamily*");
  const bad = (v: string, dim = "达人用户名") => { const r = parseWlRow([dim, v, "", "不归给", "任何人"], staff); return !!r && "error" in r; };
  assertEquals(bad("win*fam"), true);
  assertEquals(bad("wi*"), true);
  assertEquals(bad("75000000000000000*", "VID"), true);
});

// ---------- 1204.548 按天拆分基础 ----------
Deno.test("pairResults：一行拆两段，金额按比例、订单取整后相加等于原值", () => {
  const input = { key: "a", creativeType: "video", vid: "1", accountName: "x", country: "PH", postedAt: null, postedAtSource: null, currency: "USD", cost: 31, grossRevenue: 310, orders: 7 } as AttrInputRow;
  const pairs = pairResults([input], [
    { key: "a", bucket: "UNMATCHED", country: "PH", share: 28 / 31, part: 0 },
    { key: "a", bucket: "STAFF", staff: "李汝华", country: "PH", share: 3 / 31, part: 1 },
  ]);
  assertEquals(pairs.length, 2);
  assertEquals(Math.round(pairs[1].input.grossRevenue * 100) / 100, 30);
  assertEquals(Math.round((pairs[0].input.grossRevenue + pairs[1].input.grossRevenue) * 100) / 100, 310);
  assertEquals(pairs[0].input.orders + pairs[1].input.orders, 7);
});

Deno.test("pairResults：不拆的行原样返回", () => {
  const input = { key: "b", creativeType: "video", vid: "", accountName: "y", country: "PH", postedAt: null, postedAtSource: null, currency: "USD", cost: 1, grossRevenue: 2, orders: 3 } as AttrInputRow;
  const pairs = pairResults([input], [{ key: "b", bucket: "UNMATCHED", country: "PH" }]);
  assertEquals(pairs[0].input, input);
});

// ---------- 1204.549 达人归属时间线 ----------
const TL_PERMS = new Map([["PH", [
  { staff: "阿木", country: "PH", start: "2024-01-01", end: "2026-06-30" },
  { staff: "李汝华", country: "PH", start: "2026-07-01", end: null },
]]]);
const PH_HO: Handover[] = [{ fromBd: "阿木", toBd: "李汝华", date: "2026-07-01" }];

Deno.test("时间线 N2：Ivan Mateo 只有李汝华 7-29 发样 → 7 月 3/31 归她，之前不归人", () => {
  const segs = ownerTimeline(actions([["李汝华", ["2026-07-29", "2026-08-10"]]]).get(identityKey("PH", "wang888")), "PH", TL_PERMS, PH_HO);
  assertEquals(segs, [{ bd: "李汝华", from: "2026-07-29" }]);
  assertEquals(monthSplit(segs, "2026-07"), [{ bd: null, days: 28, total: 31 }, { bd: "李汝华", days: 3, total: 31 }]);
  assertEquals(monthSplit(segs, "2026-08"), [{ bd: "李汝华", days: 31, total: 31 }]);
  assertEquals(ownerOn(segs, "2026-06-24"), null);
});

Deno.test("时间线 保护期满转移：jclyde 阿木 2026-02-02 最后发样，李汝华 9-07 接手；交接前发布日归阿木", () => {
  const segs = ownerTimeline(actions([["阿木", ["2025-05-16", "2026-02-02"]], ["李汝华", ["2026-09-07"]]]).get(identityKey("PH", "wang888")), "PH", TL_PERMS, PH_HO);
  assertEquals(segs, [{ bd: "阿木", from: "2025-05-16" }, { bd: "李汝华", from: "2026-09-07" }]);
  assertEquals(ownerOn(segs, "2025-11-04"), "阿木");
  assertEquals(monthSplit(segs, "2026-09"), [{ bd: "阿木", days: 6, total: 30 }, { bd: "李汝华", days: 24, total: 30 }]);
});

Deno.test("时间线 N4：非负责人登记无保护期，负责人次日登记即接手", () => {
  const segs = ownerTimeline(actions([["林乐欣", ["2026-01-02"]], ["阿木", ["2026-01-03"]]]).get(identityKey("PH", "wang888")), "PH", TL_PERMS, undefined);
  assertEquals(segs, [{ bd: "林乐欣", from: "2026-01-02" }, { bd: "阿木", from: "2026-01-03" }]);
});

Deno.test("时间线 D10：非负责人之间后登记接手；负责人保护期内非负责人登记无效", () => {
  const a = ownerTimeline(actions([["林乐欣", ["2026-01-02"]], ["湘红", ["2026-01-10"]], ["阿木", ["2026-01-20"]]]).get(identityKey("PH", "wang888")), "PH", TL_PERMS, undefined);
  assertEquals(a.map((x) => x.bd), ["林乐欣", "湘红", "阿木"]);
  const b = ownerTimeline(actions([["阿木", ["2026-01-03"]], ["林乐欣", ["2026-02-01"]]]).get(identityKey("PH", "wang888")), "PH", TL_PERMS, undefined);
  assertEquals(b, [{ bd: "阿木", from: "2026-01-03" }]);
});

Deno.test("时间线 站点交接：继任者交接后第一次动作直接接手，不受保护期限制", () => {
  const segs = ownerTimeline(actions([["阿木", ["2026-06-20"]], ["李汝华", ["2026-07-20"]]]).get(identityKey("PH", "wang888")), "PH", TL_PERMS, PH_HO);
  assertEquals(segs, [{ bd: "阿木", from: "2026-06-20" }, { bd: "李汝华", from: "2026-07-20" }]);
});

function tlRow(over: Partial<AttrInputRow>): AttrInputRow {
  return { key: "r", creativeType: "video", vid: "", accountName: "Ivan Mateo", country: "PH", postedAt: null, postedAtSource: null, currency: "USD", cost: 0, grossRevenue: 0, orders: 0, ...over };
}
function tlCtx(acts: Array<[string, string[]]>, month: string): AttrContext {
  const a = new Map([[identityKey("PH", "ivan mateo"), new Map(acts)]]);
  return { vidRegs: new Map(), manualAlias: new Map(), ownership: new Map(), vidAlias: new Map(), handovers: new Map([["PH", PH_HO]]),
    creatorActions: a, creatorBdActions: a, reviewOverrides: new Map(), sitePermissions: TL_PERMS, month };
}

Deno.test("引擎 D11：有发布时间且发布时已有归属人 → 整行归他；发布时没人 → 按 GMV 月逐日拆", () => {
  const ctx = tlCtx([["阿木", ["2025-05-16", "2026-02-02"]], ["李汝华", ["2026-09-07"]]], "2026-11");
  const before = attributeRows([tlRow({ postedAt: "2025-11-04", postedAtSource: "sheet" })], ctx).rows;
  assertEquals(before.map((r) => [r.staff, r.share]), [["阿木", undefined]]);
  const ivan = tlCtx([["李汝华", ["2026-07-29"]]], "2026-07");
  const r = attributeRows([tlRow({ postedAt: "2026-06-24", postedAtSource: "sheet" })], ivan).rows;
  assertEquals(r.map((x) => [x.bucket, x.staff ?? null, Math.round((x.share ?? 1) * 31)]), [["UNMATCHED", null, 28], ["STAFF", "李汝华", 3]]);
});

Deno.test("引擎：发布时间只认导出表/接口，登记日期推出来的不算（按月逐日拆）", () => {
  const ctx = tlCtx([["阿木", ["2025-05-16"]], ["李汝华", ["2026-09-07"]]], "2026-09");
  const r = attributeRows([tlRow({ postedAt: "2025-06-01", postedAtSource: "registry" })], ctx).rows;
  assertEquals(r.map((x) => x.staff), ["阿木", "李汝华"]);
});

// ---------- 1204.550 N1′ VID 起算不早于登记人发样日 ----------
Deno.test("N1′：VID 登记人 8-10 才发样 → 8 月 1–9 日走达人路径，10–31 日归登记人", () => {
  const ctx = tlCtx([["李汝华", ["2026-07-29"]]], "2026-08");
  ctx.vidRegs = new Map([["7670999043413183762", [{ staff: "阿木", role: "BD", registerDate: "2026-08-20", country: "PH", sampleDate: "2026-08-10" }]]]);
  const r = attributeRows([tlRow({ vid: "7670999043413183762" })], ctx).rows;
  const got = r.map((x) => [x.staff, x.matchType, Math.round((x.share ?? 1) * 31)]).sort();
  assertEquals(got, [["李汝华", "REGISTRY", 9], ["阿木", "VID", 22]]);
});

Deno.test("N1′：只有登记没发样（授权记录）→ VID 整行归登记人；剪辑同样不限", () => {
  const ctx = tlCtx([["李汝华", ["2026-07-29"]]], "2026-08");
  ctx.vidRegs = new Map([["1", [{ staff: "阿木", role: "BD", registerDate: "2026-08-20", country: "PH" }]], ["2", [{ staff: "小莫", role: "EDITOR", registerDate: "2026-08-20", country: "PH", sampleDate: "2026-08-25" }]]]);
  const r = attributeRows([tlRow({ key: "a", vid: "1" }), tlRow({ key: "b", vid: "2" })], ctx).rows;
  assertEquals(r.map((x) => [x.staff, x.share]), [["阿木", undefined], ["小莫", undefined]]);
});

Deno.test("N1′：发样日在下个月 → 本月整行走达人路径", () => {
  const ctx = tlCtx([["李汝华", ["2026-07-29"]]], "2026-08");
  ctx.vidRegs = new Map([["1", [{ staff: "阿木", role: "BD", registerDate: "2026-09-20", country: "PH", sampleDate: "2026-09-02" }]]]);
  const r = attributeRows([tlRow({ vid: "1" })], ctx).rows;
  assertEquals(r.map((x) => [x.staff, x.matchType, x.share]), [["李汝华", "REGISTRY", undefined]]);
});

// ---------- 1204.551 当前归属表同口径 ----------
Deno.test("resolveOwnership 新口径：非负责人无保护期、负责人保护期内登记无效", () => {
  const e = (staff: string, date: string) => ({ staff, date, sheet: "s", rowNumber: 1, display: "x", country: "PH" });
  const g = new Map([["k1", [e("林乐欣", "2026-01-02"), e("阿木", "2026-01-03")]], ["k2", [e("阿木", "2026-01-03"), e("林乐欣", "2026-02-01")]]]);
  const { owners, reviews } = resolveOwnership2(g, "NICKNAME", 90, { perms: TL_PERMS });
  assertEquals(owners.map((o) => o.ownerBd), ["阿木", "阿木"]);
  assertEquals(reviews.length, 1);
  const old = resolveOwnership2(g, "NICKNAME");
  assertEquals(old.owners.map((o) => o.ownerBd), ["林乐欣", "阿木"]);
});

Deno.test("resolveOwnership 续期写进判定过程（1219，例 JP bibian1201：9-28 发样、10-12 回素材 → 保护到 2027-01-10）", () => {
  const e = (staff: string, date: string) => ({ staff, date, sheet: "s", rowNumber: 1, display: "bibian1201", country: "JP" });
  const perms = new Map([["JP", [{ staff: "湘红", country: "JP", start: "2025-06-01", end: null }]]]);
  const g = new Map([["k", [e("湘红", "2026-09-28"), e("湘红", "2026-10-12")]]]);
  const { owners } = resolveOwnership2(g, "HANDLE", 90, { perms });
  const steps = (owners[0].evidence as { steps: string[] }).steps;
  assertEquals(steps, ["2026-09-28 湘红 首次接触（站点负责人，保护到 2026-12-27）", "2026-10-12 湘红 再次互动（站点负责人）→ 保护期续到 2027-01-10"]);
});

Deno.test("时间线 离职公共池：何莎莎 PH 负责到 10-15，10-19 李汝华发样即接手（保护期随离职失效）", () => {
  const perms = new Map([["PH", [
    { staff: "何莎莎", country: "PH", start: "2026-09-15", end: "2026-10-15" },
    { staff: "李汝华", country: "PH", start: "2026-07-01", end: null },
  ]]]);
  const segs = ownerTimeline(actions([["何莎莎", ["2026-10-01"]], ["李汝华", ["2026-10-19"]]]).get(identityKey("PH", "wang888")), "PH", perms, undefined);
  assertEquals(segs, [{ bd: "何莎莎", from: "2026-10-01" }, { bd: "李汝华", from: "2026-10-19" }]);
});

// ---------- 1205 阶段 B ②：接口用户名优先 + 昵称对照（D1，变更） ----------
import { mapHandlesToNicknames, type CreatorActions } from "./attribution.ts";

Deno.test("接口用户名：用户名键没动作 → 用 co_vid 昵称键的时间线，整行归昵称登记人", () => {
  const ctx = tlCtx([["李汝华", ["2026-09-07"]]], "2026-11"); // 只有昵称「ivan mateo」有登记
  ctx.creatorFirstSample = new Map([[`${identityKey("PH", "ivan mateo")}\u001f李汝华`, "2026-09-07"]]);
  const hk = identityKey("PH", "ivan_m88");
  const n = mapHandlesToNicknames(new Map([[hk, new Set([identityKey("PH", "ivan mateo")])]]), ctx);
  assertEquals(n, 1);
  assertEquals(ctx.creatorFirstSample.get(`${hk}\u001f李汝华`), "2026-09-07");
  const r = attributeRows([tlRow({ accountName: "ivan_m88", postedAt: "2026-11-02", postedAtSource: "sheet" })], ctx).rows;
  assertEquals(r.map((x) => x.staff), ["李汝华"]);
});

Deno.test("接口用户名：用户名键自己有动作 → 不用昵称（用户名优先），不覆盖", () => {
  const nk = identityKey("PH", "ivan mateo");
  const hk = identityKey("PH", "ivan_m88");
  const a: CreatorActions = new Map([[nk, new Map([["李汝华", ["2026-09-07"]]])], [hk, new Map([["阿木", ["2026-02-02"]]])]]);
  const ctx = { ...tlCtx([], "2026-11"), creatorActions: a, creatorBdActions: a };
  assertEquals(mapHandlesToNicknames(new Map([[hk, new Set([nk])]]), ctx), 0);
  assertEquals([...ctx.creatorBdActions!.get(hk)!.keys()], ["阿木"]);
});

Deno.test("接口用户名：昵称键建联归属指向两人 → 有歧义不补", () => {
  const ctx = tlCtx([], "2026-11");
  ctx.ownership.set(identityKey("PH", "a"), { bd: "阿木", keyType: "NICKNAME", country: "PH" });
  ctx.ownership.set(identityKey("PH", "b"), { bd: "李汝华", keyType: "NICKNAME", country: "PH" });
  const hk = identityKey("PH", "h1");
  assertEquals(mapHandlesToNicknames(new Map([[hk, new Set([identityKey("PH", "a"), identityKey("PH", "b")])]]), ctx), 0);
  assertEquals(ctx.ownership.has(hk), false);
});
