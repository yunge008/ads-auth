// GMV 归因引擎（纯函数，无 IO）。月度报表(attribution-run)与 Excel 上传(attribution-upload)共用。
//
// 【入库口径】广告表的每一行都入库，不筛掉任何内容类型，只是按「创意作品类型」分四类走不同的归因路径：
//   · 商品卡片 → PRODUCT_CARD 桶：不归人，但 GMV/成本照样统计，可按站点看占比
//   · 视频 / 图片 / 直播 → VID 强匹配（BD 与剪辑都可）+ 达人昵称/用户名路径（仅 BD）（2026-12-01 起直播、图片也先过 VID）
//   · 其他     → OTHER 桶：不归人，同样保留 GMV/成本（类型无法识别时落这里，不再默认当成视频）
//
// 归因瀑布（一行数据全局只归一个人；2026-12-01 负责人口径）：
//   0. 人工白名单（人工归因意见）最高优先级
//   1. VID 强匹配（BD/EDITOR）→ 该同事；双登记冲突进审查表。自有账号（剪辑表「发布账号表」）只认剪辑登记
//   2. 商品卡 → PRODUCT_CARD 桶（代码里先分出：商品卡行没有 VID，10 月实测 10 行 VID 全空，顺序不影响结果）
//   3. 昵称/用户名路径（仅 BD，自有账号不走）：人工别名 > 建联表归属（保护期解析）> VID 推断别名；再叠加站点交接分段。
//      当前归属 BD 本人对该达人从没登记过 VID → REGISTRY_NOVID（BD-账号（无素材），照常归 BD、单列）
//   4. 都不中 → 自有账号的视频 OWN（未归因自有素材）/ 其他视频 UNMATCHED（未建联达人）/ 图片、直播 OTHER（图片/直播）
//   「手动授权」表只供执行授权，不参与任何一步（_shared/authOnly.ts）
//
// 站点匹配：昵称类查表 key = 「站点\u001f归一化名」，站点按字母精确匹配，**不做任何跨站点兜底**。
// 飞书建联表 C 列、剪辑表 D 列填的都是站点代码（PH / TH / VN / US / MX-AR…），与上传文件名解析出的站点同源。
// 名字对得上但站点对不上的行，一律归 UNMATCHED；这类行由 attribution-upload 的 `site_mismatch` action
// 单独列表出来供人工确认，不在归因里静默改判。

export type Role = "BD" | "EDITOR";
/** 人工白名单「归给」（最高优先级，2026-12-01 起）：MANUAL_VID = 按 VID 指定 → 计入 VID 归因；MANUAL = 按达人昵称/用户名指定 → 计入达人归因（1227.807，负责人 12-27） */
/** REGISTRY_NOVID = 按建联归属归到 BD，但该 BD 对这个达人只发样、没回收过素材（1201.439，单列不排除） */
export type MatchType = "VID" | "ALIAS_MANUAL" | "REGISTRY" | "REGISTRY_NOVID" | "ALIAS_VID" | "MANUAL" | "MANUAL_VID";
/** OWN = 未归因自有素材（自有主号/小号/渠道号的素材，剪辑表没登记 VID；2026-12-01 起，原先算 UNMATCHED） */
export type Bucket = "STAFF" | "PRODUCT_CARD" | "OTHER" | "UNMATCHED" | "OWN";
/** image = 图片（2026-12-01 起单列；原先算 other）。other = 认不出的类型 */
export type CreativeType = "video" | "product_card" | "live" | "image" | "other";

// ---------- 归一化 ----------

/** 昵称/用户名归一化：NFKC + trim + 空白折叠 + 小写；'-' / 'N/A' 等占位视为空。 */
export function normalizeName(s: string | null | undefined): string {
  if (!s) return "";
  const t = s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  if (t === "-" || t === "n/a" || t === "na" || t === "none" || t === "null") return "";
  return t;
}

/** 创意作品类型归一化：上传路径精确映射中英文；数据库路径对 shop_content_type 防御性判断。 */
/**
 * 站点写法全系统统一用英文简写（PH / TH / VN / MY / SG / MX-AR / US / JP…）。
 * 含汉字 = 数据填错：归因不做任何汉字站点的匹配或换算，这类值永远匹配不上，只能在源头改。
 */
export function hasCjk(s: string | null | undefined): boolean {
  return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(s ?? "");
}

/**
 * 站点等效写法映射：极少数历史写法在飞书里已经沉淀了很多行，逐条改不现实，
 * 就在读取时归一到标准代码。**这不是「汉字匹配」**——只是把已知的旧写法翻译成代码，
 * 表里没列出的汉字站点一律不认，仍旧报错让人去飞书改。
 */
const SITE_ALIASES: Record<string, string> = {
  "PH本土": "PHL",
  "PH 本土": "PHL",
};

/**
 * 明显是表头/占位而不是站点的单元格。建联表有的 sheet 有多行表头，
 * 从 A2 开始读会把「地区/店铺」这种标题当成站点收进来，不该报成「汉字站点写法」。
 */
const SITE_HEADER_WORDS = new Set([
  "地区/店铺", "地区", "店铺", "国家", "站点", "国家/地区", "地区/国家", "站点/地区", "所属站点", "（空）", "(空)",
]);

export function isHeaderLikeSite(s: string | null | undefined): boolean {
  const t = (s ?? "").normalize("NFKC").trim().replace(/\s+/g, "");
  return t === "" || SITE_HEADER_WORDS.has(t);
}

/**
 * 站点归一：NFKC + trim + 折叠空白 + 大写，再套等效写法映射。
 * 归一后仍含汉字 = 数据填错，调用方负责计数并提示回飞书改，不做任何猜测性匹配。
 */
export function normalizeSiteCode(s: string | null | undefined): string {
  const t = (s ?? "").normalize("NFKC").trim().replace(/\s+/g, " ");
  if (!t) return "";
  const mapped = SITE_ALIASES[t] ?? SITE_ALIASES[t.toUpperCase()] ?? t;
  return mapped.toUpperCase();
}

/** Map key used for every nickname/username alias lookup.  Country is mandatory. */
export function identityKey(country: string | null | undefined, normalizedName: string): string {
  const site = (country ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase();
  return `${site}\u001f${normalizedName}`;
}

/**
 * 昵称类查表统一入口：「站点 + 归一化名」精确匹配，站点不同即视为不同的人，不做跨站点兜底。
 * （站点写法本身由 identityKey 归一：NFKC + trim + 折叠空白 + 大写。）
 */
export function lookupIdentity<T>(map: Map<string, T>, country: string, normalizedName: string): T | undefined {
  if (!normalizedName) return undefined;
  return map.get(identityKey(country, normalizedName));
}

export function splitIdentityKey(key: string): { country: string; normalizedName: string } {
  const at = key.indexOf("\u001f");
  return at < 0 ? { country: "", normalizedName: key } : { country: key.slice(0, at), normalizedName: key.slice(at + 1) };
}

/**
 * 创意作品类型归一化：**只做精确匹配**（中英文两种写法都列全）。
 *
 * 内容类型是 TikTok 导出的受控取值，不做任何包含式兜底：猜中一次不存在的写法，
 * 代价是真出现新类型时被静默归进已知类型、再也暴露不出来。
 * 认不出来的一律归 "other"（不归人但金额照样统计），在「内容类型」面板里看得见。
 * 与 src/lib/adExcel.ts 的 normCreativeType 同口径，两边改动必须同步。
 */
export function normalizeCreativeType(raw: string | null | undefined): CreativeType {
  const s = (raw ?? "").trim();
  if (!s) return "other";
  const low = s.toLowerCase();
  if (low === "视频" || low === "video") return "video";
  if (low === "商品卡片" || low === "product card" || low === "product_card" || low === "商品卡") return "product_card";
  if (low === "直播" || low === "live") return "live";
  if (low === "图片" || low === "image" || low === "images") return "image";
  return "other";
}

/**
 * TikTok 视频 ID 高 32 位 = Unix 秒时间戳。
 *
 * **这个函数不再参与归因判定**（2026-09-18）：它算出来的是 UTC，而站点日期是当地时间，
 * MX（UTC-6）与东南亚（UTC+7/8）必然跨日误判。发布时间的来源顺序见 attributeRows：
 * GMV MAX 导出列 → 飞书素材登记日期，没有就是没有。
 * 这里只剩交接边界抽查提示（isHandoverBoundary）在用，那只是提示、不改判定。
 *
 * 合理区间收窄到 2022-01-01 ~ 2030-12-31：业务上不可能出现这之外的发布时间，
 * 落在区间外说明这串数字根本不是 TikTok VID，返回 null 比返回一个荒谬日期强。
 */
export function vidToPostedAt(vid: string): Date | null {
  if (!/^\d{15,20}$/.test(vid)) return null;
  try {
    const sec = Number(BigInt(vid) >> 32n);
    // 2022-01-01T00:00:00Z .. 2030-12-31T23:59:59Z
    if (sec < 1640995200 || sec > 1924991999) return null;
    const d = new Date(sec * 1000);
    return isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

// ---------- 类型 ----------

export type VidRegistration = {
  staff: string;
  role: Role;
  registerDate: string | null; // 'YYYY-MM-DD'
  /** 该同事第一次登记这条 VID 的日期（registerDate 是最近一次）；多人登记同一 VID 时按它比先后 */
  firstRegisterDate?: string | null;
  country: string;
  /** 登记人这几行登记里最早的发样日（N1′：VID 从发布日起算，但不早于登记人自己的发样日）；没有 = 只有登记、没发样 */
  sampleDate?: string | null;
  /** 这些登记行上的达人键（identityKey(站点, 昵称/用户名)）：N1′ 按登记行本身的达人查发样日，不按广告表昵称（昵称会改、会重名） */
  creatorKeys?: string[];
};

export type Handover = { fromBd: string; toBd: string; date: string }; // date: 'YYYY-MM-DD'

/** 某人在某站点有权限开发达人的时间区间，半开 [start, end)；end 为空 = 至今。 */
export type SitePermission = { staff: string; country: string; start: string; end: string | null };

/**
 * 「谁在什么时候对哪个达人有过登记动作」。
 * key = identityKey(站点, 归一化名) → 同事 → 该同事对这个达人的全部登记动作日期（升序去重）。
 * 动作日期取 register_date，没有就退回 sample_date（发样）。站点交接判定要用它。
 */
export type CreatorActions = Map<string, Map<string, string[]>>;

/** recovered=false：归属 BD 对该达人只发样、没回收过素材 */
export type OwnershipRecord = { bd: string; keyType: "NICKNAME" | "HANDLE"; country: string; recovered?: boolean };
export type AliasRecord = { bd: string; country: string };

export type AttrContext = {
  /** vid → 全部登记（staff_vid_map ∪ creator_registry 含归档） */
  vidRegs: Map<string, VidRegistration[]>;
  /** 归一化名 → 人工判定别名（creator_alias source=MANUAL），优先级最高 */
  manualAlias: Map<string, AliasRecord>;
  /** 归一化名 → 建联表归属（creator_ownership，NICKNAME 优先于 HANDLE 合并） */
  ownership: Map<string, OwnershipRecord>;
  /** 归一化名 → VID 推断别名（creator_alias source=VID_INFERRED） */
  vidAlias: Map<string, AliasRecord>;
  /** country → 交接记录（按日期升序） */
  handovers: Map<string, Handover[]>;
  /** 达人登记动作时间线，站点交接按「新 BD 何时真正接手这个达人」判定 */
  creatorActions: CreatorActions;
  /** review_key → 人工判定 BD（attribution_review.manual_bd） */
  reviewOverrides: Map<string, string>;
  /** country → 站点权限区间（staff_site_permissions）。VID 双登记按「谁是站点负责人」判。 */
  sitePermissions?: Map<string, SitePermission[]>;
  /** 判定「站点负责人」用哪一天，默认今天。重跑历史月份时由调用方传当月月末，保证可重放。 */
  asOfDate?: string;
  /** 人工白名单索引（buildWhitelistIndex），最高优先级；不传 = 没有白名单 */
  whitelist?: WhitelistIndex;
  /** 本次判定的月份 YYYY-MM（快照按月跑），行上没有 month 时用它判白名单生效区间 */
  month?: string;
  /** 自有账号（co_own_accounts），key = identityKey(站点, 归一化昵称/用户名)；没归到人的这类行进 OWN 桶 */
  ownAccounts?: Set<string>;
  /**
   * 达人 × BD 第一次回收素材（登记 VID）的日期：key = identityKey(站点, 归一化昵称/用户名) + "\u001f" + BD 名，
   * 值 = 最早的 VID 登记日期（"" = 登记行没有日期，视为一直回收过）。不在表里 = 从没回收过。
   * 判「无素材」只看截至本月月末（ctx.month）：之后的回收不改变以前月份（负责人 2026-12-01）。
   * 不传 = 退回 ownership.recovered（同步时的全历史标记，交接后不判）。
   */
  creatorRecovered?: Map<string, string>;
  /**
   * 达人 × BD 的全部接触日期（只算 BD 角色、不含「手动授权」）：发样日与登记日都算一次动作，升序去重。
   * 给了就按「归属时间线」判达人路径（1204.549：发样日起算、非负责人无保护期、转移当月按天拆、交接前视频按发布时归属）；
   * 不给 = 退回 ownership（同步时算好的当前归属，整行归一人）。
   */
  creatorBdActions?: CreatorActions;
  /** key = identityKey(站点, 归一化名) + "\u001f" + BD → 该 BD 对这个达人最早的发样日（N1′，1204.550） */
  creatorFirstSample?: Map<string, string>;
};

/**
 * 接口来源（阶段 B ②，负责人 2026-11-30 D1：用户名优先 + 昵称对照，**变更**）：接口行的达人名是用户名（handle），
 * 用户名键本身有登记动作就直接用（用户名优先）；用户名键没有任何 BD 动作、但同一 VID 的接口昵称有 → 把昵称键的
 * 时间线 / 最早发样 / 回收 / 建联归属复制到用户名键。只补空缺，不覆盖用户名键已有的数据。
 * pairs：identityKey(站点, 用户名) → 该用户名在接口里出现过的昵称键集合（co_vid）。返回补了多少个用户名键。
 */
export function mapHandlesToNicknames(
  pairs: Map<string, Set<string>>,
  ctx: Pick<AttrContext, "ownership" | "manualAlias" | "vidAlias" | "creatorBdActions" | "creatorFirstSample" | "creatorRecovered">,
): number {
  let mapped = 0;
  const sep = "\u001f";
  for (const [hk, nks] of pairs) {
    const nicks = [...nks].filter((nk) => nk !== hk);
    if (!nicks.length) continue;
    let changed = false;
    const hasActions = (ctx.creatorBdActions?.get(hk)?.size ?? 0) > 0;
    if (!hasActions && ctx.creatorBdActions) {
      const out = new Map<string, string[]>();
      for (const nk of nicks) {
        for (const [staff, list] of ctx.creatorBdActions.get(nk) ?? []) out.set(staff, [...(out.get(staff) ?? []), ...list]);
      }
      if (out.size) {
        for (const [staff, list] of out) out.set(staff, Array.from(new Set(list)).sort());
        ctx.creatorBdActions.set(hk, out);
        changed = true;
        const copyByStaff = (m: Map<string, string> | undefined) => {
          if (!m) return;
          for (const staff of out.keys()) {
            const target = `${hk}${sep}${staff}`;
            if (m.has(target)) continue;
            const vals = nicks.map((nk) => m.get(`${nk}${sep}${staff}`)).filter((v): v is string => v !== undefined);
            if (!vals.length) continue;
            // "" = 登记没日期视为一直回收过，排序时最早
            m.set(target, vals.sort()[0]);
          }
        };
        copyByStaff(ctx.creatorFirstSample);
        copyByStaff(ctx.creatorRecovered);
      }
    }
    // 建联归属 / 人工别名 / VID 推断别名：昵称键只指向一个人时才补（指向多人 = 有歧义，不猜）
    for (const m of [ctx.ownership, ctx.manualAlias, ctx.vidAlias] as Array<Map<string, { bd: string }>>) {
      if (m.has(hk)) continue;
      const bds = new Map<string, { bd: string }>();
      for (const nk of nicks) {
        const r = m.get(nk);
        if (r) bds.set(r.bd, r);
      }
      if (bds.size === 1) {
        m.set(hk, [...bds.values()][0]);
        changed = true;
      }
    }
    if (changed) mapped++;
  }
  return mapped;
}

/** 该 BD 截至 cutoff（含）是否回收过这个达人；日期为空的 VID 登记视为一直回收过 */
export function recoveredBy(m: Map<string, string>, key: string, cutoff: string | null): boolean {
  const d = m.get(key);
  if (d === undefined) return false;
  return !d || !cutoff || d <= cutoff;
}

// ---------- 人工白名单（2026-12-01，负责人要求：最高优先级） ----------

export type WhitelistDim = "VID" | "NICKNAME" | "HANDLE";
export type WhitelistAction = "ASSIGN" | "EXCLUDE";
export type WhitelistRule = {
  id: string;
  dim: WhitelistDim;
  /** 已归一化：VID 原样去空白；昵称/用户名 normalizeName 后去开头 @ */
  key: string;
  /** '' = 全部站点 */
  country: string;
  action: WhitelistAction;
  staff: string;
  role: Role;
  /** YYYY-MM，含；null = 不限 */
  monthFrom: string | null;
  monthTo: string | null;
};
export type WhitelistIndex = {
  byVid: Map<string, WhitelistRule[]>;
  /** key = `${country}|${昵称}`，country 为 '*' 表示规则不限站点 */
  byNick: Map<string, WhitelistRule[]>;
  /** 通配规则（值以 * 结尾，按前缀匹配，1204）：行的昵称/用户名以 prefix 开头即命中 */
  prefix?: Array<{ prefix: string; rule: WhitelistRule }>;
};

/** 昵称/用户名规则的值以「*」结尾 = 通配（前缀匹配），返回前缀；不是通配返回 null。VID 不支持通配。 */
export function whitelistPrefix(dim: WhitelistDim, key: string): string | null {
  if (dim === "VID" || !key.endsWith("*")) return null;
  return key.replace(/\*+$/, "");
}

/** 白名单键归一化：昵称/用户名小写、去首尾空白、去开头 @；VID 只去空白 */
export function whitelistKey(dim: WhitelistDim, raw: string | null | undefined): string {
  if (dim === "VID") return String(raw ?? "").replace(/\s+/g, "").replace(/^'+/, "");
  return normalizeName(raw).replace(/^@+/, "");
}

/**
 * 建索引。用户名规则按两条线展开，因为 GMV MAX 导出表只有昵称：
 *   · handleNicks：建联登记里同一行的「用户名 → 昵称」（带站点）
 *   · handleVids：TikTok Shop 视频接口查到的「VID → 用户名」（co_vid）
 * 用户名本身也当昵称再挂一次（不少达人昵称 = 用户名）。
 */
export function buildWhitelistIndex(
  rules: WhitelistRule[],
  handleNicks?: Map<string, Array<{ country: string; nick: string }>>,
  handleVids?: Map<string, string[]>,
): WhitelistIndex {
  const byVid = new Map<string, WhitelistRule[]>();
  const byNick = new Map<string, WhitelistRule[]>();
  const push = <K>(m: Map<K, WhitelistRule[]>, k: K, r: WhitelistRule) => {
    const arr = m.get(k) ?? [];
    if (!arr.includes(r)) arr.push(r);
    m.set(k, arr);
  };
  const nickKey = (country: string, nick: string) => `${country || "*"}|${nick}`;
  const prefix: Array<{ prefix: string; rule: WhitelistRule }> = [];
  for (const r of rules) {
    if (!r.key) continue;
    const p = whitelistPrefix(r.dim, r.key);
    if (p) {
      // 通配：行上的昵称/用户名直接按前缀比；用户名通配再经 建联登记昵称 / VID↔用户名 展开到所有匹配的具体用户名
      prefix.push({ prefix: p, rule: r });
      if (r.dim === "HANDLE") {
        for (const [h, nicks] of handleNicks ?? []) {
          if (!h.startsWith(p)) continue;
          for (const n of nicks) {
            if (r.country && n.country && n.country !== r.country) continue;
            push(byNick, nickKey(r.country || n.country, n.nick), r);
          }
        }
        for (const [h, vids] of handleVids ?? []) if (h.startsWith(p)) for (const v of vids) push(byVid, v, r);
      }
      continue;
    }
    if (r.dim === "VID") push(byVid, r.key, r);
    else if (r.dim === "NICKNAME") push(byNick, nickKey(r.country, r.key), r);
    else {
      push(byNick, nickKey(r.country, r.key), r);
      for (const n of handleNicks?.get(r.key) ?? []) {
        if (r.country && n.country && n.country !== r.country) continue;
        push(byNick, nickKey(r.country || n.country, n.nick), r);
      }
      for (const v of handleVids?.get(r.key) ?? []) push(byVid, v, r);
    }
  }
  return { byVid, byNick, prefix };
}

const DIM_RANK: Record<WhitelistDim, number> = { VID: 3, HANDLE: 2, NICKNAME: 1 };

/** 「不归给 任何人」的同事写法：这一行不归给任何同事（落到无建联） */
export const WL_ANYONE = "任何人";
/** 白名单排除集合里是否排除了这位同事（含「任何人」） */
export function wlExcluded(set: Set<string> | undefined, staff: string): boolean {
  return !!set && (set.has(staff) || set.has(WL_ANYONE));
}

/**
 * 一行命中的白名单：
 *   assign   最具体维度（VID > 用户名 > 昵称）上的「归给」；同一维度指向多人 = 冲突，不归给任何人
 *   exclude  所有命中的「不归给」同事（不分维度，全部生效）
 * 「归给 A」与「不归给 A」同时命中时，「归给」优先。
 * 「不归给 任何人」所在维度 ≥ 最具体的「归给」维度时，「归给」不生效（例：VID 不归给任何人 > 昵称归给 A）。
 */
export function matchWhitelist(
  idx: WhitelistIndex | undefined,
  row: Pick<AttrInputRow, "vid" | "accountName" | "country" | "month">,
  ctxMonth?: string,
): { assign: WhitelistRule | null; exclude: Set<string>; conflict: WhitelistRule[] | null } {
  const empty = { assign: null, exclude: new Set<string>(), conflict: null };
  if (!idx) return empty;
  const nick = whitelistKey("NICKNAME", row.accountName);
  const hits = new Set<WhitelistRule>();
  for (const r of (row.vid ? idx.byVid.get(row.vid) : undefined) ?? []) hits.add(r);
  if (nick) {
    for (const r of idx.byNick.get(`*|${nick}`) ?? []) hits.add(r);
    if (row.country) for (const r of idx.byNick.get(`${row.country}|${nick}`) ?? []) hits.add(r);
    for (const x of idx.prefix ?? []) if (nick.startsWith(x.prefix)) hits.add(x.rule);
  }
  if (!hits.size) return empty;
  const month = row.month || ctxMonth || "";
  const active = [...hits].filter((r) =>
    (!r.country || !row.country || r.country === row.country) &&
    (!month || ((!r.monthFrom || month >= r.monthFrom) && (!r.monthTo || month <= r.monthTo)))
  );
  const exclude = new Set(active.filter((r) => r.action === "EXCLUDE").map((r) => r.staff));
  const assigns = active.filter((r) => r.action === "ASSIGN");
  if (!assigns.length) return { assign: null, exclude, conflict: null };
  // 「经 VID 命中的用户名规则」按 VID 级别算
  const rankOf = (r: WhitelistRule) => (r.dim === "HANDLE" && row.vid && idx.byVid.get(row.vid)?.includes(r) ? DIM_RANK.VID : DIM_RANK[r.dim]);
  const top = Math.max(...assigns.map(rankOf));
  const anyRank = Math.max(0, ...active.filter((r) => r.action === "EXCLUDE" && r.staff === WL_ANYONE).map(rankOf));
  if (anyRank >= top) return { assign: null, exclude, conflict: null };
  const best = assigns.filter((r) => rankOf(r) === top);
  const staffs = new Set(best.map((r) => r.staff));
  if (staffs.size > 1) return { assign: null, exclude, conflict: best };
  return { assign: best[0], exclude, conflict: null };
}

export type AttrInputRow = {
  key: string; // 月度: `${vid}|${acct}|...`；上传: `${upload_id}:${row_no}`
  creativeType: CreativeType;
  vid: string; // '' = 无 VID
  accountName: string; // 原文
  country: string; // 已知站点（数据库路径=广告户国家；上传路径=文件名站点），可为 ''
  postedAt: string | null; // ISO datetime
  /**
   * 发布时间从哪来（A7，2026-09-18 起）：
   *   sheet    GMV MAX 导出表的「发布时间」列 —— **首选，站点当地时间，直接取前 10 位**
   *   registry 飞书建联表的素材登记日期 —— 次选，导出表没有这一列时的替代
   *   meta     gmv_max_vid_meta（官方 API 数据链路，目前前端不走）
   *   vid      VID 高 32 位反推 —— **禁止用于归因判定**：它是 UTC，当站点日期用必跨日误判
   */
  postedAtSource: "sheet" | "registry" | "meta" | "vid" | null;
  currency: string; // '' 视为 USD
  cost: number;
  grossRevenue: number;
  orders: number;
  /** YYYY-MM，可选；白名单按月生效时用，没有就用 ctx.month */
  month?: string;
  /** 引擎内部用：只判本月 1..dayTo 号这几天（N1′ 发样日之前那几天走达人路径），份额 = dayTo / 月天数 */
  dayTo?: number;
};

export type AttrRowResult = {
  key: string;
  bucket: Bucket;
  staff?: string;
  source?: Role;
  matchType?: MatchType;
  /** 有效站点：行自带国家，否则用归属记录的国家 */
  country: string;
  handoverApplied?: boolean;
  /**
   * 按天折算（2026-12-04，负责人 N2/D9）：同一输入行可拆给多人，引擎对同一个 key 依次输出多条结果，
   * share = 这一段占整行的比例（各段相加 = 1）；part = 段号（0 起，按时间先后）。不拆的行两项都不给（= 整行）。
   * 金额按 share 拆，订单按累计比例取整拆（scaleInput），各段相加恰好等于原值。
   */
  share?: number;
  part?: number;
};

/** 同一 key 的各段 → 累计区间 [from, to)；最后一段 to 固定为 1，避免浮点误差丢金额 */
export function splitRanges(results: AttrRowResult[]): Map<string, Array<{ result: AttrRowResult; from: number; to: number; part: number }>> {
  const out = new Map<string, Array<{ result: AttrRowResult; from: number; to: number; part: number }>>();
  for (const r of results) {
    const arr = out.get(r.key) ?? [];
    arr.push({ result: r, from: 0, to: 1, part: arr.length });
    out.set(r.key, arr);
  }
  for (const arr of out.values()) {
    if (arr.length === 1) continue;
    let cum = 0;
    arr.forEach((x, i) => {
      x.from = cum;
      x.to = i === arr.length - 1 ? 1 : Math.min(1, cum + (x.result.share ?? 0));
      cum = x.to;
    });
  }
  return out;
}

/** 输入行按 [from, to) 拆：金额乘比例，订单 = floor(总×to) − floor(总×from)（各段相加 = 原订单数） */
export function scaleInput(input: AttrInputRow, from: number, to: number): AttrInputRow {
  if (from === 0 && to === 1) return input;
  const f = to - from;
  const ord = (x: number) => Math.floor(input.orders * x + 1e-9);
  return { ...input, cost: input.cost * f, grossRevenue: input.grossRevenue * f, orders: ord(to) - ord(from) };
}

/** 输入 + 结果 → (拆分后的输入, 结果) 对；没有结果的输入不出现 */
export function pairResults(inputs: AttrInputRow[], results: AttrRowResult[]): Array<{ input: AttrInputRow; result: AttrRowResult }> {
  const ranges = splitRanges(results);
  const out: Array<{ input: AttrInputRow; result: AttrRowResult }> = [];
  for (const input of inputs) {
    for (const x of ranges.get(input.key) ?? []) out.push({ input: scaleInput(input, x.from, x.to), result: x.result });
  }
  return out;
}

export type ReviewItem = {
  reviewKey: string;
  type: "VID_DUAL_SOURCE" | "ALIAS_VOTE_CONFLICT" | "PROTECTION_GRAB" | "KEYTYPE_CONFLICT" | "HANDOVER_BOUNDARY" | "WHITELIST_CONFLICT";
  subject: string;
  detail: unknown;
  defaultResolution: string;
  /**
   * true = 规则已经定了怎么处理，不用人判（落库 status=AUTO，审查页默认不列、不计「待处理」）。
   * 负责人 2026-12-03：能按规则判的不要再让人判；只有规则真判不了的才留 OPEN。
   */
  auto?: boolean;
};

export type NewAlias = {
  aliasNorm: string;
  aliasDisplay: string;
  bd: string;
  country: string;
  evidenceVids: string[];
};

export type AttrRunResult = {
  rows: AttrRowResult[];
  reviews: ReviewItem[];
  newAliases: NewAlias[];
};

// ---------- 日期与保护期 ----------

/**
 * 达人归属保护期 = **90 自然天**（2026-09-16 起，全系统统一，归因与报表同口径）。
 *
 * 之前是「3 个自然月」：月份长度不一，1/10 起算落在 4/10、3/1 起算落在 6/1，
 * 实际长度在 89–92 天之间来回漂，同一条规则在不同月份松紧不一样。改成自然天后边界唯一。
 *
 * 窗口是半开的 `[ownerLast, ownerLast+90)`：
 * 异 BD 动作落在窗口内 = 抢注无效（归属不变 + 记审查项）；
 * 落在窗口外（即距 ownerLast **满 90 天**）= 归属转移。
 * 从新动作日 D 往回看就是计划里写的 `[D-90, D)`，两种说法等价。
 */
export const PROTECTION_DAYS = 90;

/** 日期加天数（按 UTC 自然天，不受运行环境时区影响）。 */
export function addDaysISO(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** b - a 的自然天数。 */
export function diffDays(a: string, b: string): number {
  const ms = new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime();
  return Math.round(ms / 86400000);
}

// ---------- 站点交接分段 ----------

/** 某个同事对某个达人、在 `from`（含）之后的第一次登记动作日期；没有则返回 null。 */
function firstActionAfter(dates: string[] | undefined, handoverDate: string): string | null {
  if (!dates?.length) return null;
  for (const d of dates) if (d > handoverDate) return d; // dates 已升序；交接当天归旧人 → 只认交接日之后的动作
  return null;
}

/**
 * 站点交接：**交接日是旧 BD 的最后一天（交接当天归旧人，负责人 2026-11-30 定，变更：原来交接日当天新 BD 的动作就算转移）**，
 * 交接日之后才「允许转移」，但也不是转移生效日。
 *
 * 真正的转移日 = 新 BD 在交接日（不含）之后，对**这个具体达人**第一次产生登记动作（登记/发样）的日期。
 *   · 新 BD 没对这个达人动过手 → 这次交接对该达人永不生效，仍归原 BD（不因为交接日到了就批量转移历史达人）
 *   · 动过手 → 只有发布时间 ≥ 该转移日的行才切给新 BD，之前的行仍归原 BD
 *   · 发布时间未知（null）→ 视为「当前归属」，只要新 BD 动过手就按已转移处理
 *
 * 只剩正向（1204.549 删除反向回拨）；现在只用于人工别名 / VID 推断别名，建联归属改走 ownerTimeline。
 */
export function applyHandover(
  baseBd: string,
  country: string,
  normalizedName: string,
  postedAt: string | null,
  handoversForCountry: Handover[] | undefined,
  creatorActions?: CreatorActions,
): { bd: string; applied: boolean; transferDate: string | null; handover: Handover | null } {
  if (!handoversForCountry?.length) return { bd: baseBd, applied: false, transferDate: null, handover: null };

  const actions = normalizedName ? creatorActions?.get(identityKey(country, normalizedName)) : undefined;
  /** 这次交接对该达人的实际转移日；null = 新 BD 没接手过，这次交接不生效 */
  const transferDateOf = (h: Handover) => firstActionAfter(actions?.get(h.toBd), h.date);

  let bd = baseBd;
  const p = postedAt ? postedAt.slice(0, 10) : null;
  let transferDate: string | null = null;
  let hit: Handover | null = null;

  // 正向：按日期升序
  for (const h of handoversForCountry) {
    if (bd !== h.fromBd) continue;
    const t = transferDateOf(h);
    if (!t) continue; // 新 BD 从未接手这个达人 → 交接不生效
    if (p === null || p >= t) {
      bd = h.toBd;
      transferDate = t;
      hit = h;
    }
  }

  // 反向回拨（发布日早于转移日 → 归原 BD）1204.549 删除（负责人 12-04 N3/D11）：它按站点交接回拨、不看原 BD 碰没碰过这个达人
  // （Ivan Mateo：阿木零记录，11 月 664.40 却回拨给阿木）。建联归属改走 ownerTimeline，「交接前发布的视频归发布时归属人」只认真有动作的人。

  return { bd, applied: bd !== baseBd, transferDate, handover: hit };
}

/**
 * 发布时间来自 VID 推算、且落在**实际转移日** ±N 天内 → 需要人工抽查。
 * 注意这里用的是转移日（新 BD 首次接手该达人的日期），不是交接表上的交接日 ——
 * 提示必须落在真正会改判的那个时间点上，否则等于提示在一个不会发生切换的日期附近。
 */
export function isHandoverBoundary(
  postedAt: string | null,
  postedAtSource: AttrInputRow["postedAtSource"],
  transferDate: string | null,
  days = 5,
): boolean {
  if (!postedAt || postedAtSource !== "vid" || !transferDate) return false;
  const p = new Date(postedAt).getTime();
  const d = new Date(`${transferDate}T00:00:00Z`).getTime();
  return Math.abs(p - d) <= days * 86400 * 1000;
}

// ---------- 保护期解析（昵称/用户名 → 当前 owner BD） ----------

export type RegistryEntry = {
  /** Unscoped normalized nickname/handle stored in the database. */
  matchKey?: string;
  staff: string;
  date: string | null; // register_date ?? sample_date
  sheet: string;
  rowNumber: number | null;
  display: string; // 原文昵称/用户名
  country: string;
  /**
   * 该 BD 对这个达人是否回收过素材（登记过 VID）。只做标记、照常参与归属（1201.439 撤回 1201.435 的排除）；
   * 归属 BD 没回收过 → ownerRecovered=false，归因时记 REGISTRY_NOVID 单列。undefined 视为回收过。
   */
  recovered?: boolean;
};

export type OwnershipResolution = {
  matchKey: string;
  ownerBd: string;
  country: string;
  displayName: string;
  firstDate: string | null;
  ownerLastDate: string | null;
  transferCount: number;
  /** 最终归属 BD 对该达人是否回收过素材（同时写进 evidence.ownerRecovered） */
  ownerRecovered: boolean;
  evidence: unknown;
};

/**
 * 每个 matchKey 独立解析：按登记日期升序迭代（无日期行排最前）。
 * owner=最早登记 BD；同 BD 再登记刷新最后建联日期；
 * 异 BD 登记距 owner 最后日期 ≥ protectionDays 个自然天 → 归属转移，否则为保护期抢注（记审查项）。
 */
export function resolveOwnership(
  groups: Map<string, RegistryEntry[]>,
  keyType: "NICKNAME" | "HANDLE",
  protectionDays = PROTECTION_DAYS,
  /**
   * 给了 = 1204.551 新口径（与引擎 ownerTimeline 一致，负责人 12-04 N4/D10）：登记当天是站点负责人才有保护期；
   * 站点交接后继任者首次登记直接接手。不给 = 旧口径（任何人登记都有 90 天保护期）。
   */
  opts?: { perms?: Map<string, SitePermission[]>; handovers?: Map<string, Handover[]> },
): { owners: OwnershipResolution[]; reviews: ReviewItem[] } {
  const owners: OwnershipResolution[] = [];
  const reviews: ReviewItem[] = [];

  for (const [matchKey, entriesRaw] of groups) {
    // A4：**无日期的登记行不参与归属判定**。
    // 以前把它们按 '0000-00-00' 排最前，等于「没填日期的人最早建联」，
    // 会凭空抢到归属；而且 owner 无日期时无法主张保护期，后面任何人一登记就转移。
    // 现在直接跳过：没有日期就没有可比较的先后，宁可不判，也不要判错。
    const skipped = entriesRaw.filter((e) => !e.date);
    const entries = entriesRaw
      .filter((e) => !!e.date)
      .sort((a, b) => (a.date! < b.date! ? -1 : a.date! > b.date! ? 1 : 0));
    if (!entries.length) continue;
    let owner = "";
    let ownerLast: string | null = null;
    let firstDate: string | null = null;
    let transferCount = 0;
    /** 新口径：当前归属人的保护期截止日（不含）；null = 没有保护期 */
    let protectedUntil: string | null = null;
    const steps: string[] = [];
    const site = (entries[entries.length - 1]?.country ?? "").toUpperCase();
    const ownerOnDay = (staff: string, d: string) => !!opts && isSiteOwner(opts.perms, site, staff, d);
    if (opts) {
      // 同一天：非负责人排前（负责人同日登记总归负责人），与 ownerTimeline 一致
      entries.sort((a, b) => a.date!.localeCompare(b.date!) || Number(ownerOnDay(a.staff, a.date!)) - Number(ownerOnDay(b.staff, b.date!)) || a.staff.localeCompare(b.staff));
    }
    const grabs: Array<{ bd: string; date: string | null; sheet: string; row: number | null }> = [];
    const timeline: Array<{ bd: string; date: string | null; sheet: string; row: number | null }> = [];

    for (const e of entries) {
      timeline.push({ bd: e.staff, date: e.date, sheet: e.sheet, row: e.rowNumber });
      if (opts) {
        const so = ownerOnDay(e.staff, e.date!);
        const until = so ? addDaysISO(e.date!, protectionDays) : null;
        if (!owner) {
          owner = e.staff; ownerLast = e.date; firstDate = e.date; protectedUntil = until;
          steps.push(`${e.date} ${e.staff} 首次接触${so ? "（站点负责人，保护到 " + until + "）" : "（非站点负责人，无保护期）"}`);
          continue;
        }
        if (e.staff === owner) {
          if (e.date! > (ownerLast ?? "")) ownerLast = e.date;
          if (until && (!protectedUntil || until > protectedUntil)) {
            protectedUntil = until;
            // 1219：续期写进判定过程（原来只记首次接触，悬浮窗一直显示首次接触 +90 天；例 JP bibian1201 9-28 → 10-12 回素材，实际保护到 2027-01-10）
            steps.push(`${e.date} ${e.staff} 再次互动（站点负责人）→ 保护期续到 ${until}`);
          }
          continue;
        }
        const handedOver = !!opts.handovers?.get(site)?.some((h) => h.fromBd === owner && h.toBd === e.staff && e.date! > h.date);
        const stillOwner = ownerOnDay(owner, e.date!); // 离职 / 不再负责该站点 → 保护期失效（R9 离职公共池）
        if (protectedUntil && e.date! < protectedUntil && !handedOver && stillOwner) {
          grabs.push({ bd: e.staff, date: e.date, sheet: e.sheet, row: e.rowNumber });
          steps.push(`${e.date} ${e.staff} 登记：${owner} 保护期到 ${protectedUntil} → 无效`);
          continue;
        }
        steps.push(`${e.date} ${e.staff} 登记${handedOver ? "（站点交接后首次接触）" : protectedUntil ? "（" + owner + " 保护期已过）" : "（" + owner + " 无保护期）"} → 转给 ${e.staff}${so ? "，保护到 " + until : "，无保护期"}`);
        owner = e.staff; ownerLast = e.date; protectedUntil = until; transferCount++;
        continue;
      }
      if (!owner) {
        owner = e.staff;
        ownerLast = e.date;
        firstDate = e.date;
        continue;
      }
      if (e.staff === owner) {
        if (e.date && (!ownerLast || e.date > ownerLast)) ownerLast = e.date;
        continue;
      }
      // 异 BD 登记（无日期行已在上面过滤掉，ownerLast 必有值）
      if (e.date && diffDays(ownerLast!, e.date) >= protectionDays) {
        owner = e.staff;
        ownerLast = e.date;
        transferCount++;
      } else {
        grabs.push({ bd: e.staff, date: e.date, sheet: e.sheet, row: e.rowNumber });
      }
    }
    if (!owner) continue;

    const last = entries[entries.length - 1];
    const ownerRecovered = entriesRaw.some((e) => e.staff === owner && e.recovered !== false);
    owners.push({
      matchKey: entries[0]?.matchKey ?? matchKey,
      ownerBd: owner,
      country: last?.country ?? "",
      displayName: last?.display ?? matchKey,
      firstDate,
      ownerLastDate: ownerLast,
      transferCount,
      ownerRecovered,
      evidence: {
        timeline,
        grabs,
        skippedNoDate: skipped.map((e) => ({ bd: e.staff, sheet: e.sheet, row: e.rowNumber })),
        ownerRecovered,
        ...(opts ? { steps, rule: "1204.551" } : {}),
      },
    });

    if (grabs.length) {
      reviews.push({
        reviewKey: `GRAB:${keyType}:${matchKey}`,
        type: "PROTECTION_GRAB",
        subject: last?.display ?? matchKey,
        detail: { keyType, owner, ownerLastDate: ownerLast, grabs },
        defaultResolution: opts
          ? `站点负责人保护期（90 自然天）内登记无效，归属维持 ${owner}（保护到 ${protectedUntil ?? "—"}）`
          : `保护期（90 自然天）内抢注无效，归属维持 ${owner}（最后建联 ${ownerLast ?? "无日期"}）`,
        auto: true,
      });
    }
  }
  return { owners, reviews };
}

/**
 * 归属分类：把 (桶, 角色, 匹配方式) 折成月度 Excel 流程「归属角色」列那五档，两边对数据不用再互相翻译。
 * 「其他」是本系统后加的桶（创意类型认不出来的行），Excel 流程里没有对应项。
 */
export type OwnershipClass = "商品卡片" | "剪辑" | "BD-VID" | "BD-账号" | "未建联达人" | "其他";

export function classifyAttribution(
  bucket: Bucket,
  role?: Role | null,
  matchType?: MatchType | null,
): OwnershipClass {
  if (bucket === "PRODUCT_CARD") return "商品卡片";
  if (bucket === "OTHER") return "其他";
  if (bucket !== "STAFF") return "未建联达人";
  if (role === "EDITOR") return "剪辑";
  return matchType === "VID" || matchType === "MANUAL_VID" ? "BD-VID" : "BD-账号";
}

// ---------- 归因主流程 ----------

/**
 * 某人在给定日期是不是该站点的负责人（staff_site_permissions 闭区间 [start, end]）。
 *
 * 【交接当天归旧人，负责人 2026-11-30 定，**变更**】end_date = 旧人的最后一天（含当天），
 * 新人的 start_date 应填交接日的次日。原来是半开区间 [start, end)，end 当天不算旧人。
 * 与达人建联离职规则（outreach.ts：end_date = 最后工作日 L）口径一致。
 */
export function isSiteOwner(
  perms: Map<string, SitePermission[]> | undefined,
  country: string,
  staff: string,
  onDate: string,
): boolean {
  const list = perms?.get((country ?? "").toUpperCase());
  if (!list?.length) return false;
  return list.some((p) => p.staff === staff && p.start <= onDate && (!p.end || onDate <= p.end));
}

// ---------- 达人归属时间线（1204.549，负责人 2026-12-04 N2/N4/D8/D9/D10/D11） ----------

export type OwnerSegment = { bd: string; from: string };

/**
 * 按接触动作（发样日、登记日）重放出「哪天起归谁」。规则：
 *   · 第一个有动作的 BD 从他的第一次动作日起归他（N2：之前的 GMV 不归任何人）；
 *   · 动作当天是该站点负责人（staff_site_permissions）→ 从这天起 90 天保护期，期间别人登记无效（D10）；
 *     不是负责人 → 照样算归属，但**没有保护期**（N4），下一个登记的人（负责人或不是）从他的登记日接手；
 *   · 站点交接（site_handovers）：交接日之后继任者对这个达人的第一次动作直接接手，不受保护期限制（原规则延续）；
 *   · 归属人离职 / 不再负责该站点（站点权限到期）→ 保护期随之失效，之后任何人第一次接触即接手（R9 离职公共池）。
 * 返回按日期升序的分段；空数组 = 没有任何 BD 动作。
 */
export function ownerTimeline(
  byStaff: Map<string, string[]> | undefined,
  site: string,
  perms: Map<string, SitePermission[]> | undefined,
  handovers: Handover[] | undefined,
  protectionDays = PROTECTION_DAYS,
): OwnerSegment[] {
  if (!byStaff?.size) return [];
  const events: Array<{ staff: string; date: string; owner: boolean }> = [];
  for (const [staff, dates] of byStaff) {
    for (const d of dates) events.push({ staff, date: d, owner: isSiteOwner(perms, site, staff, d) });
  }
  // 同一天：非负责人排前、负责人排后（负责人同日登记总归负责人）；再按名字定序，保证可重放
  events.sort((a, b) => a.date.localeCompare(b.date) || Number(a.owner) - Number(b.owner) || a.staff.localeCompare(b.staff));
  const segs: OwnerSegment[] = [];
  let holder = "";
  let protectedUntil: string | null = null;
  for (const e of events) {
    if (!holder) {
      holder = e.staff;
      protectedUntil = e.owner ? addDaysISO(e.date, protectionDays) : null;
      segs.push({ bd: holder, from: e.date });
      continue;
    }
    if (e.staff === holder) {
      if (e.owner) {
        const until = addDaysISO(e.date, protectionDays);
        if (!protectedUntil || until > protectedUntil) protectedUntil = until;
      }
      continue;
    }
    const handedOver = !!handovers?.some((h) => h.fromBd === holder && h.toBd === e.staff && e.date > h.date);
    // 保护期只在归属人仍负责该站点时有效：离职 / 不再负责（权限到期）→ 回公共池，谁先接触归谁（R9 离职公共池，与 skill 一致）
    const stillOwner = isSiteOwner(perms, site, holder, e.date);
    if (protectedUntil && e.date < protectedUntil && !handedOver && stillOwner) continue; // 负责人保护期内，登记无效
    holder = e.staff;
    protectedUntil = e.owner ? addDaysISO(e.date, protectionDays) : null;
    if (segs[segs.length - 1].from === e.date) segs[segs.length - 1] = { bd: holder, from: e.date };
    else segs.push({ bd: holder, from: e.date });
  }
  return segs;
}

export function daysInMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 某天归谁；早于第一次动作 → null */
export function ownerOn(segs: OwnerSegment[], day: string): string | null {
  let bd: string | null = null;
  for (const s of segs) {
    if (s.from <= day) bd = s.bd;
    else break;
  }
  return bd;
}

/** 某月（YYYY-MM）按自然日拆：连续同一归属人合并成一段，bd=null 是还没人接触的日子（D8：动作当天算进去） */
export function monthSplit(segs: OwnerSegment[], month: string, toDay?: number): Array<{ bd: string | null; days: number; total: number }> {
  const total = daysInMonth(month);
  const out: Array<{ bd: string | null; days: number; total: number }> = [];
  for (let d = 1; d <= Math.min(total, toDay ?? total); d++) {
    const day = `${month}-${String(d).padStart(2, "0")}`;
    const bd = ownerOn(segs, day);
    const last = out[out.length - 1];
    if (last && last.bd === bd) last.days++;
    else out.push({ bd, days: 1, total });
  }
  return out;
}

/** 某同事登记该 VID 的日期：他在该 VID 上日期最新的一条登记；没填日期 → null，不参与「当时是否站点负责人」的判断（负责人 2026-12-25：不能拿视频发布日代替） */
export function vidRegDate(ctx: Pick<AttrContext, "vidRegs">, vid: string, staff: string): string | null {
  let d: string | null = null;
  for (const r of ctx.vidRegs.get(vid) ?? []) {
    if (r.staff === staff && r.registerDate && (!d || r.registerDate > d)) d = r.registerDate;
  }
  return d;
}

/** 占位昵称（导出表缺昵称时填的 0 / - / n/a）：不是某个达人，不参与别名推断 */
export function isPlaceholderName(norm: string): boolean {
  return /^(0|-|—|n\/a|#n\/a|null|undefined)$/i.test(norm);
}

/**
 * 一组同事是否构成该站点的交接链（A→B、B→C…，site_handovers）。是 → 返回链头（最早的前任），否则 null。
 * 别名归链头后，昵称路径的 applyHandover 会按发布时间与继任者首次接手日自动分段。
 */
export function handoverChainHead(handovers: Handover[] | undefined, staff: string[]): string | null {
  if (staff.length < 2 || !handovers?.length) return null;
  const set = new Set(staff);
  const tos = new Set<string>();
  for (const h of handovers) if (set.has(h.fromBd) && set.has(h.toBd)) tos.add(h.toBd);
  const heads = staff.filter((s) => !tos.has(s));
  return heads.length === 1 && tos.size === staff.length - 1 ? heads[0] : null;
}

/**
 * 同一个 VID 被多个同事登记时归谁（负责人 2026-12-25，**变更**：取代 2026-12-04 D6「一律人工判」）。
 *
 *   ① 人工判定优先；人工判「忽略」= VID 层不归人，本行走达人路径；
 *   ② 有人登记当天是（登记站点的）站点负责人 → 只在这些人里比，归**最早登记**的人；
 *   ③ 都不是负责人 → 归最早登记的人；
 *   · VID 没有「90 天后被后者接手」：视频是一次性产出，重复登记不改变归属；
 *   · 没有登记日期的不参与比较，也不用视频发布日代替；
 *   · 候选全是剪辑（没有站点负责人可比）→ 按默认：不归人，走达人路径 / 未归因自有素材；
 *   · 剪辑与 BD 混合、同一天登记、全都没有日期 → 规则判不了，等人判。
 *
 * 例：…688136 阿木 2026-01-21、李汝华 2026-09-02 都是当时的 PH 负责人 → 归阿木；
 *     …376084 阿木 2026-05-07（不负责 PH2）、李汝华 2026-05-09（负责）→ 归李汝华。
 */
function pickVidOwner(
  vid: string,
  regs: VidRegistration[],
  ctx: AttrContext,
  rowCountry: string,
  accountName = "",
): { staff: string; role: Role; country: string; review: ReviewItem | null } | { staff: null; review: ReviewItem } {
  const distinctStaff = new Map<string, VidRegistration>();
  for (const r of regs) {
    const prev = distinctStaff.get(r.staff);
    // 同一同事多条登记取日期最新的，另记最早一次
    const first = [prev?.firstRegisterDate ?? prev?.registerDate, r.firstRegisterDate ?? r.registerDate].filter((d): d is string => !!d).sort()[0] ?? null;
    const keep = !prev || (r.registerDate ?? "") > (prev.registerDate ?? "") ? r : prev;
    distinctStaff.set(r.staff, { ...keep, firstRegisterDate: first });
  }
  const candidates = Array.from(distinctStaff.values());
  if (candidates.length === 1) {
    const c = candidates[0];
    return { staff: c.staff, role: c.role, country: c.country, review: null };
  }

  const reviewKey = `VID_DUAL:${vid}`;
  const asOf = ctx.asOfDate ?? new Date().toISOString().slice(0, 10);
  const detailBase = {
    candidates: candidates.map((c) => ({ staff: c.staff, role: c.role, registerDate: c.firstRegisterDate ?? null, country: c.country })),
  };

  // 人工判定优先于任何自动规则
  const override = ctx.reviewOverrides.get(reviewKey);
  if (override) {
    const c = candidates.find((x) => x.staff === override);
    if (c) {
      return {
        staff: c.staff,
        role: c.role,
        country: c.country,
        review: {
          reviewKey,
          type: "VID_DUAL_SOURCE",
          subject: vid,
          detail: { ...detailBase, chosen: c.staff, overridden: true, asOf },
          defaultResolution: `人工判定归 ${c.staff}`,
        },
      };
    }
  }

  // 证据：各人登记这条 VID 的日期、登记当天/现在是否负责登记站点、对这个达人的历史动作（发样/登记日期）
  const site = rowCountry || candidates.find((c) => c.country)?.country || "";
  // 历史动作：广告表昵称 + 这条 VID 各登记行上的昵称 / 用户名，一起找（达人会改昵称，只按昵称会漏计用户名登记的动作；只影响证据显示）
  const actKeys = [...new Set([...(accountName ? [identityKey(site, normalizeName(accountName))] : []), ...regs.flatMap((r) => r.creatorKeys ?? [])])];
  const evidence = candidates.map((c) => {
    const d = c.firstRegisterDate ?? null;
    const at = c.country || site;
    const hist = [...new Set(actKeys.flatMap((k) => ctx.creatorActions?.get(k)?.get(c.staff) ?? []))].sort();
    return {
      staff: c.staff,
      role: c.role,
      date: d,
      siteOwner: !!d && isSiteOwner(ctx.sitePermissions, at, c.staff, d),
      ownerNow: isSiteOwner(ctx.sitePermissions, at, c.staff, asOf),
      actions: hist.length,
      firstAction: hist[0] ?? null,
      lastAction: hist[hist.length - 1] ?? null,
    };
  });
  const review = (rule: string, chosen: string | null, resolution: string, auto: boolean): ReviewItem => ({
    reviewKey,
    type: "VID_DUAL_SOURCE",
    subject: vid,
    detail: {
      ...detailBase,
      atRegistration: evidence,
      chosen,
      overridden: false,
      rule,
      site,
      asOf,
      siteOwners: evidence.filter((e) => e.ownerNow).map((e) => e.staff),
    },
    defaultResolution: resolution,
    auto,
  });

  if (candidates.every((c) => c.role === "EDITOR")) {
    return { staff: null, review: review("EDITORS_ONLY", null, "都是剪辑登记 → 按默认，本行走达人路径", true) };
  }
  // auto=false：保留 RESOLVED 状态，人工记录不被规则冲掉
  if (override === "") {
    return { staff: null, review: review("MANUAL_IGNORED", null, "人工已判忽略：VID 层不归人，本行走达人路径", false) };
  }
  if (candidates.every((c) => c.role === "BD")) {
    const dated = evidence.filter((e) => e.date);
    const owners = dated.filter((e) => e.siteOwner);
    const pool = [...(owners.length ? owners : dated)].sort((a, b) => a.date!.localeCompare(b.date!));
    if (pool.length && (pool.length === 1 || pool[0].date! < pool[1].date!)) {
      const c = candidates.find((x) => x.staff === pool[0].staff)!;
      const rule = !owners.length ? "EARLIEST" : owners.length === 1 ? "ONE_SITE_OWNER" : "EARLIEST_SITE_OWNER";
      const why = rule === "ONE_SITE_OWNER" ? "登记时只有他负责该站点" : rule === "EARLIEST" ? "都不是站点负责人，按最早登记" : "多人都是站点负责人，按最早登记";
      return { staff: c.staff, role: c.role, country: c.country, review: review(rule, c.staff, `${why} → 归 ${c.staff}`, true) };
    }
  }
  return {
    staff: null,
    review: review("MANUAL_REQUIRED", null, "同一 VID 多人登记，规则判不了（同日登记 / 没有登记日期 / BD 与剪辑混合）→ 人工判定；判定前本行走达人路径", false),
  };
}

/**
 * 两阶段归因：
 * Pass 1 — 商品卡分桶 + VID 强匹配 + 别名投票收集；
 * 别名推断 — 票全指向同一 BD 且不与人工别名/建联归属冲突 → 新别名（当次生效）；
 * Pass 2 — 昵称路径（人工别名 > 建联归属 > VID 推断别名）+ 站点交接分段。
 */
export function attributeRows(rows: AttrInputRow[], ctx: AttrContext): AttrRunResult {
  const results: AttrRowResult[] = [];
  const reviewByKey = new Map<string, ReviewItem>();
  const pending: AttrInputRow[] = [];

  // norm → bd → Set<vid>（仅 BD 的 VID 强匹配行投票）
  const votes = new Map<string, Map<string, Set<string>>>();
  const displayByNorm = new Map<string, string>();
  // 交接边界聚合：country|实际转移日 → 样本
  const boundaryAgg = new Map<string, { handover: Handover; transferDate: string; count: number; samples: string[] }>();

  // 白名单「不归给」：行 key → 被排除的同事
  const excludedByRow = new Map<string, Set<string>>();
  /** 自有账号（主号/小号/渠道号）的行：不按达人维度归因、不参与别名推断（负责人 2026-12-01：自有号素材都是剪辑做的） */
  const isOwnRow = (row: AttrInputRow): boolean => {
    if (!ctx.ownAccounts?.size) return false;
    const k = whitelistKey("NICKNAME", row.accountName);
    return !!k && ctx.ownAccounts.has(identityKey(row.country, k));
  };

  // ---- Pass 1 ----
  for (const row of rows) {
    // 商品卡与无法识别的类型：不归人，但金额已经在库里，报表按桶单独展示
    if (row.creativeType === "product_card") {
      results.push({ key: row.key, bucket: "PRODUCT_CARD", country: row.country });
      continue;
    }
    if (row.creativeType === "other") {
      results.push({ key: row.key, bucket: "OTHER", country: row.country });
      continue;
    }
    // 人工白名单：最高优先级，先于 VID 强匹配与一切自动规则
    const wl = matchWhitelist(ctx.whitelist, row, ctx.month);
    if (wl.conflict) {
      const rk = `WL:${row.vid || `${row.country}|${normalizeName(row.accountName)}`}`;
      reviewByKey.set(rk, {
        reviewKey: rk,
        type: "WHITELIST_CONFLICT",
        subject: row.vid || row.accountName,
        detail: { rules: wl.conflict.map((r) => ({ id: r.id, dim: r.dim, key: r.key, staff: r.staff })) },
        defaultResolution: "白名单同一维度指向多人，本行不按白名单「归给」，走自动规则",
      });
    }
    if (wl.assign) {
      results.push({
        key: row.key,
        bucket: "STAFF",
        staff: wl.assign.staff,
        source: wl.assign.role,
        matchType: wl.assign.dim === "VID" ? "MANUAL_VID" : "MANUAL",
        country: row.country || wl.assign.country || "",
      });
      continue;
    }
    const excluded = wl.exclude;
    if (excluded.size) excludedByRow.set(row.key, excluded);
    // 2026-12-01（变更，负责人口径）：任何创意类型都先过 VID 这一步（原先直播不走 VID 强匹配）；图片同视频走 VID → 用户名
    const regsAll = row.vid ? ctx.vidRegs.get(row.vid) : undefined;
    // 白名单「不归给 B」：B 的登记不参与 VID 匹配；
    // 自有账号的素材只认剪辑登记，BD 的 VID 登记一律不算（1201.436，负责人 2026-12-01：自有号不会出现 BD）
    const own = isOwnRow(row);
    const regs = regsAll && (excluded.size || own)
      ? regsAll.filter((r) => !wlExcluded(excluded, r.staff) && (!own || r.role === "EDITOR"))
      : regsAll;
    if (regs?.length) {
      const picked = pickVidOwner(row.vid, regs, ctx, row.country, row.accountName);
      if (picked.review) reviewByKey.set(picked.review.reviewKey, picked.review);
      if (picked.staff === null) {
        // A5：多人登记且规则判不了 → VID 层放弃，这一行落到昵称路径，等人工判定
        pending.push(row);
        continue;
      }
      const country = row.country || picked.country || "";
      // N1′（1204.550，负责人 12-04，**变更**）：BD 登记的 VID 从发布日起算，但不早于登记人自己对这个达人的最早发样日；
      // 发样日之前的 GMV 走达人路径。只有登记（授权记录）没发样 → 不限；剪辑登记 → 不限。月度表按日历天数拆。
      const vidMonth = row.month || ctx.month;
      let vidFrom = 1;
      if (picked.role === "BD" && vidMonth) {
        const mine = regs.filter((r) => r.staff === picked.staff);
        const dates = mine.map((r) => r.sampleDate).filter((d): d is string => !!d);
        for (const k of new Set(mine.flatMap((r) => r.creatorKeys ?? []))) {
          const d = ctx.creatorFirstSample?.get(`${k}\u001f${picked.staff}`);
          if (d) dates.push(d);
        }
        const first = dates.sort()[0];
        if (first && first > `${vidMonth}-01`) {
          const total = daysInMonth(vidMonth);
          vidFrom = first.slice(0, 7) > vidMonth ? total + 1 : Number(first.slice(8, 10));
        }
      }
      if (vidFrom > 1) {
        const total = daysInMonth(vidMonth!);
        if (vidFrom > total) {
          pending.push(row); // 整月都在发样日之前 → 整行走达人路径
          continue;
        }
        pending.push({ ...row, dayTo: vidFrom - 1 });
      }
      results.push({
        key: row.key,
        bucket: "STAFF",
        staff: picked.staff,
        source: picked.role,
        matchType: "VID",
        country,
        ...(vidFrom > 1 ? { share: (daysInMonth(vidMonth!) - vidFrom + 1) / daysInMonth(vidMonth!) } : {}),
      });
      // 别名投票：仅 BD 的 VID 匹配行；自有账号不投票（不能因为 BD 登记过一条就把整个账号推成该 BD 的别名）
      const norm = normalizeName(row.accountName);
      const scoped = identityKey(row.country, norm);
      if (picked.role === "BD" && norm && !isPlaceholderName(norm) && !isOwnRow(row)) {
        if (!displayByNorm.has(scoped)) displayByNorm.set(scoped, row.accountName.trim());
        const byBd = votes.get(scoped) ?? new Map<string, Set<string>>();
        const set = byBd.get(picked.staff) ?? new Set<string>();
        set.add(row.vid);
        byBd.set(picked.staff, set);
        votes.set(scoped, byBd);
      }
      continue;
    }
    pending.push(row);
  }

  // ---- 别名推断 ----
  const newAliases: NewAlias[] = [];
  const newAliasMap = new Map<string, AliasRecord>();
  /** 多人证据且规则判「不归任何人」的昵称：已落库的旧 VID 推断别名本次也不用 */
  const aliasBlocked = new Set<string>();
  /** 多人证据判为交接链的昵称：按发布时间取当时那一任 */
  const aliasSegments = new Map<string, Array<{ bd: string; from: string }>>();
  for (const [scoped, byBd] of votes) {
    const { country: aliasCountry, normalizedName: norm } = splitIdentityKey(scoped);
    if (lookupIdentity(ctx.manualAlias, aliasCountry, norm)) continue;
    const bds = Array.from(byBd.keys());
    const display = displayByNorm.get(scoped) ?? norm;
    const own = lookupIdentity(ctx.ownership, aliasCountry, norm);
    /** 每个候选 BD 的 VID 证据带上登记日期、当天是不是该站点负责人：审查页按时间线看，规则也按它判 */
    const evidenceOf = (bd: string) => {
      const all = Array.from(byBd.get(bd) ?? []).map((vid) => {
        const date = vidRegDate(ctx, vid, bd);
        return { vid, date, siteOwner: !!date && isSiteOwner(ctx.sitePermissions, aliasCountry, bd, date) };
      }).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
      return { bd, count: all.length, eligible: all.some((e) => e.siteOwner), vids: all.slice(0, 20).map((e) => e.vid), evidence: all.slice(0, 20), allEvidence: all };
    };
    const rk = `ALIAS:${scoped}`;
    if (bds.length > 1) {
      // 2026-12-03（负责人口径，变更）：同一达人昵称的 VID 证据分属多人时按规则判，不再一律等人判。
      //   ① 建联表已有归属 → 无 VID 的行本来就按建联表走，别名用不上；
      //   ② 只认「登记该 VID 当天是该站点负责人」的人（之后不负责了也算）：
      //      0 人 → 不归任何人；1 人 → 别名归他；几人恰是站点交接前后任 → 别名归最早的前任，昵称路径按交接分段；
      //   ③ 其余（多人登记时都是负责人、又不是交接关系）→ 按时间线：先登记者有 90 天保护期（再次登记续期），
      //      期满或他不再负责该站点后，由之后登记的负责人从登记日接手，昵称路径按发布时间分段
      //      （2026-12-25 负责人定，**变更**：原来等人判）。
      // 人工判过「忽略」的保持不归任何人。
      const votesDetail = bds.map(evidenceOf);
      const ignored = ctx.reviewOverrides.get(rk) === "";
      const eligible = votesDetail.filter((v) => v.eligible).map((v) => v.bd);
      let chosen: string | null = null;
      /** 交接链：各任从哪天起接手（继任者 = 他第一条「登记当天是站点负责人」的 VID 证据日） */
      let segments: Array<{ bd: string; from: string }> | null = null;
      let rule: string;
      let resolution: string;
      let auto = true;
      if (own) {
        rule = "REGISTRY";
        resolution = `建联表已归 ${own.bd}，无 VID 的行按建联表`;
      } else if (!eligible.length) {
        rule = "NO_SITE_OWNER";
        resolution = "登记时都不是该站点负责人 → 不归任何人";
      } else if (eligible.length === 1) {
        chosen = eligible[0];
        rule = "ONE_SITE_OWNER";
        resolution = `只有 ${chosen} 登记时是站点负责人 → 归 ${chosen}`;
      } else {
        const head = handoverChainHead(ctx.handovers.get(aliasCountry), eligible);
        if (head) {
          chosen = head;
          rule = "HANDOVER_CHAIN";
          segments = votesDetail
            .filter((v) => v.eligible)
            .map((v) => ({ bd: v.bd, from: v.bd === head ? "" : (v.allEvidence.find((e) => e.siteOwner)?.date ?? "") }))
            .sort((a, b) => a.from.localeCompare(b.from));
          resolution = `站点交接前后任 → 按发布时间分段：${segments.map((x) => (x.from ? `${x.from} 起 ${x.bd}` : x.bd)).join(" → ")}`;
        } else {
          rule = "OWNER_TIMELINE";
          const byStaff = new Map(votesDetail.filter((v) => v.eligible).map((v) => [v.bd, v.allEvidence.filter((e) => e.siteOwner).map((e) => e.date!)]));
          const line = ownerTimeline(byStaff, aliasCountry, ctx.sitePermissions, ctx.handovers.get(aliasCountry));
          segments = line.map((x, i) => ({ bd: x.bd, from: i ? x.from : "" }));
          chosen = segments[segments.length - 1].bd;
          resolution = segments.length === 1
            ? `多人都是站点负责人，${chosen} 先登记且在 90 天保护期内 → 归 ${chosen}`
            : `多人都是站点负责人，按登记先后与 90 天保护期分段：${segments.map((x) => (x.from ? `${x.from} 起 ${x.bd}` : x.bd)).join(" → ")}`;
        }
      }
      if (ignored && chosen) {
        chosen = null;
        auto = false;
        resolution = "人工已判忽略：不归任何人";
      }
      if (!chosen && !own) aliasBlocked.add(scoped);
      reviewByKey.set(rk, {
        reviewKey: rk,
        type: "ALIAS_VOTE_CONFLICT",
        subject: display,
        detail: {
          kind: "multi_bd",
          country: aliasCountry,
          votes: votesDetail.map(({ allEvidence: _a, ...v }) => v),
          registryOwner: own?.bd ?? null,
          rule,
          chosen,
          segments,
        },
        defaultResolution: resolution,
        auto,
      });
      if (chosen && segments) {
        // 交接链只在本次生效、不落库：落库的别名是单个 BD，没有时间分段
        aliasSegments.set(scoped, segments);
        newAliasMap.set(scoped, { bd: chosen, country: aliasCountry });
      } else if (chosen) {
        newAliases.push({ aliasNorm: norm, aliasDisplay: display, bd: chosen, country: aliasCountry, evidenceVids: Array.from(byBd.get(chosen) ?? []) });
        newAliasMap.set(scoped, { bd: chosen, country: aliasCountry });
      }
      continue;
    }
    const bd = bds[0];
    const vids = Array.from(byBd.get(bd) ?? []);
    if (own && own.bd !== bd) {
      reviewByKey.set(rk, {
        reviewKey: rk,
        type: "ALIAS_VOTE_CONFLICT",
        subject: display,
        detail: { kind: "vs_registry", country: aliasCountry, vidEvidence: evidenceOf(bd), registryOwner: own.bd },
        defaultResolution: `建联表归 ${own.bd}，按建联表`,
        auto: true,
      });
      continue;
    }
    if (own) continue; // 建联表已覆盖同一 BD，无需别名
    const existing = lookupIdentity(ctx.vidAlias, aliasCountry, norm);
    if (existing && existing.bd !== bd) {
      reviewByKey.set(rk, {
        reviewKey: rk,
        type: "ALIAS_VOTE_CONFLICT",
        subject: display,
        detail: { kind: "vs_existing_alias", country: aliasCountry, newVote: evidenceOf(bd), existingBd: existing.bd },
        defaultResolution: `保持已有别名归 ${existing.bd}`,
        auto: true,
      });
      continue;
    }
    // 站点：优先使用投票时的行站点，兜底取 VID 登记站点。
    const anyVid = vids[0];
    const country = aliasCountry || (ctx.vidRegs.get(anyVid)?.find((r) => r.staff === bd)?.country ?? "");
    newAliases.push({ aliasNorm: norm, aliasDisplay: display, bd, country, evidenceVids: vids });
    newAliasMap.set(scoped, { bd, country });
  }

  /** 回收判定截止日：行所属月份（没有则快照月份）月末；都没有时用 asOfDate；再没有 = 不限 */
  const recoveryCutoff = (row: AttrInputRow): string | null => {
    const m = row.month || ctx.month;
    return m ? `${m}-31` : ctx.asOfDate ?? null;
  };

  /** 没归到人：图片/直播 → OTHER（图片/直播）；自有账号的视频 → OWN（未归因自有素材）；其余 → UNMATCHED（未建联达人） */
  const unmatchedBucket = (row: AttrInputRow): Bucket => {
    if (row.creativeType === "image" || row.creativeType === "live") return "OTHER";
    if (!ctx.ownAccounts?.size) return "UNMATCHED";
    const k = whitelistKey("NICKNAME", row.accountName);
    return k && ctx.ownAccounts.has(identityKey(row.country, k)) ? "OWN" : "UNMATCHED";
  };

  // ---- Pass 2：昵称路径（仅 BD）----
  for (const row of pending) {
    const norm = normalizeName(row.accountName);
    // N1′ 拆出来的「发样日之前那几天」：只判本月 1..dayTo 号，份额 = dayTo / 月天数
    const subMonth = row.month || ctx.month;
    const sub: { share?: number } = row.dayTo && subMonth ? { share: row.dayTo / daysInMonth(subMonth) } : {};
    // A7 发布时间来源顺序：GMV MAX 导出列 → 飞书素材登记日期。**没有就是没有**，不用 VID 反推。
    //
    // 「飞书素材登记日期」按两条线找，取最早的一条 —— 最早那次才代表「这条素材什么时候有的」：
    //   · 该 VID 的登记行（走到这里的带 VID 行是 A5 判不了或直播类型）
    //   · 该达人（站点 + 归一化昵称）的全部登记动作 —— 昵称路径上多数行没有 VID 登记，
    //     只有这条线能给出日期
    let postedAt = row.postedAt;
    if (!postedAt) {
      const dates: string[] = [];
      if (row.vid) {
        for (const r of ctx.vidRegs.get(row.vid) ?? []) if (r.registerDate) dates.push(r.registerDate);
      }
      const byStaff = ctx.creatorActions?.get(identityKey(row.country, norm));
      if (byStaff) for (const list of byStaff.values()) dates.push(...list);
      if (dates.length) postedAt = dates.sort()[0];
    }
    if (!norm) {
      results.push({ key: row.key, bucket: unmatchedBucket(row), country: row.country, ...sub });
      continue;
    }
    // 自有账号：达人维度（人工别名 / 建联归属 / VID 推断别名）一律不用 → 未归因自有素材（1201.434，变更）
    if (isOwnRow(row)) {
      results.push({ key: row.key, bucket: unmatchedBucket(row), country: row.country, ...sub });
      continue;
    }
    const excluded = excludedByRow.get(row.key);
    const manual = lookupIdentity(ctx.manualAlias, row.country, norm);
    const own = lookupIdentity(ctx.ownership, row.country, norm);
    // 本次推断（含多人证据按规则判出的）优先于库里旧的 VID 推断别名；单人证据与旧别名不一致时本次不会推断，所以只影响多人证据那批
    const scopedKey = identityKey(row.country || "", norm);
    const segs = aliasSegments.get(scopedKey);
    let alias = aliasBlocked.has(scopedKey) || isPlaceholderName(norm)
      ? undefined
      : lookupIdentity(newAliasMap, row.country, norm) ?? lookupIdentity(ctx.vidAlias, row.country, norm);
    if (segs && alias) {
      // 没有发布时间 → 取最后一任（当前负责人）
      const day = postedAt ? postedAt.slice(0, 10) : null;
      const seg = [...segs].reverse().find((x) => day === null || !x.from || x.from <= day) ?? segs[0];
      alias = { bd: seg.bd, country: alias.country };
    }
    // 建联归属走时间线（1204.549，负责人 12-04 N2/N4/D8/D9/D10/D11，**变更**）：人工别名仍最优先；
    // 这个达人只要有 BD 动作，就只按时间线判，不再落到 VID 推断别名（与原来「建联归属优先于别名」一致）。
    //   · 有真实发布时间（导出表 / 接口）且发布当天已有归属人 → 整行归发布时的归属人（D11：交接前发布的视频归原来真接触过的人）；
    //   · 否则按 GMV 所在月逐日拆：哪天归谁就拿哪天的份额，还没人接触的日子不归人（N2 + D8 当天算 + D9 转移当月拆）。
    //     月度表没有按日 GMV，按日历天数拆（负责人 Q3：没有日数据时按日历天数）。
    const tlSite = row.country || "";
    const manualUsable = !!manual?.bd && !wlExcluded(excluded, manual.bd);
    const segsOwn = ctx.creatorBdActions && tlSite && !manualUsable
      ? ownerTimeline(ctx.creatorBdActions.get(identityKey(tlSite, norm)), tlSite, ctx.sitePermissions, ctx.handovers.get(tlSite))
      : null;
    if (segsOwn?.length) {
      const pubDay = row.postedAt && (row.postedAtSource === "sheet" || row.postedAtSource === "meta") ? row.postedAt.slice(0, 10) : null;
      const atPub = pubDay ? ownerOn(segsOwn, pubDay) : null;
      const month = row.month || ctx.month;
      let parts: Array<{ bd: string | null; w: number }>;
      if (atPub) parts = [{ bd: atPub, w: sub.share ?? 1 }];
      else if (month) parts = monthSplit(segsOwn, month, row.dayTo).map((x) => ({ bd: x.bd, w: x.days / x.total }));
      else parts = [{ bd: ownerOn(segsOwn, ctx.asOfDate ?? new Date().toISOString().slice(0, 10)), w: 1 }];
      const merged: Array<{ bd: string | null; w: number }> = [];
      for (const p of parts) {
        const bd = p.bd && !wlExcluded(excluded, p.bd) ? p.bd : null; // 白名单「不归给」→ 这段不归人
        const last = merged[merged.length - 1];
        if (last && last.bd === bd) last.w += p.w;
        else merged.push({ bd, w: p.w });
      }
      const multi = merged.length > 1 || !!row.dayTo;
      merged.forEach((p, i) => {
        const split = multi ? { share: p.w, part: i } : {};
        if (!p.bd) {
          results.push({ key: row.key, bucket: unmatchedBucket(row), country: row.country, ...split });
          return;
        }
        const novid = !!ctx.creatorRecovered &&
          !recoveredBy(ctx.creatorRecovered, `${identityKey(tlSite, norm)}\u001f${p.bd}`, recoveryCutoff(row));
        results.push({
          key: row.key,
          bucket: "STAFF",
          staff: p.bd,
          source: "BD",
          matchType: novid ? "REGISTRY_NOVID" : "REGISTRY",
          country: tlSite,
          handoverApplied: segsOwn.length > 1,
          ...split,
        });
      });
      continue;
    }
    // 依次取 人工别名 → 建联归属 → VID 推断别名；白名单「不归给」的同事（含交接后落到他）跳到下一个来源
    const sources: Array<[AliasRecord | OwnershipRecord | undefined, MatchType]> = [
      [manual, "ALIAS_MANUAL"],
      [own, "REGISTRY"],
      [alias, "ALIAS_VID"],
    ];
    let picked: null | {
      matchType: MatchType;
      country: string;
      finalBd: string;
      applied: boolean;
      transferDate: string | null;
      handover: Handover | null;
    } = null;
    for (const [rec, mt] of sources) {
      if (!rec?.bd) continue;
      if (wlExcluded(excluded, rec.bd)) continue;
      const c = row.country || rec.country || "";
      const h = applyHandover(rec.bd, c, norm, postedAt, ctx.handovers.get(c), ctx.creatorActions);
      if (wlExcluded(excluded, h.bd)) continue;
      // 建联归属的 BD 只发样没回收过素材 → 照常归他，但单列为「达人归因（无素材）」
      // 只看「当前归属 BD」本人（交接后 = 新 BD），且只看截至本月月末有没有登记过 VID：之后的回收不改以前月份
      const novid = mt === "REGISTRY" &&
        (ctx.creatorRecovered
          ? !recoveredBy(ctx.creatorRecovered, `${identityKey(c, norm)}\u001f${h.bd}`, recoveryCutoff(row))
          : h.bd === rec.bd && (rec as OwnershipRecord).recovered === false);
      const mt2: MatchType = novid ? "REGISTRY_NOVID" : mt;
      picked = { matchType: mt2, country: c, finalBd: h.bd, applied: h.applied, transferDate: h.transferDate ?? null, handover: h.handover ?? null };
      break;
    }
    if (!picked) {
      results.push({ key: row.key, bucket: unmatchedBucket(row), country: row.country, ...sub });
      continue;
    }
    const { matchType, country, finalBd, applied, transferDate, handover } = picked;
    // 发布时间是 VID 推算出来的、又正好卡在实际转移日附近 → 记一条抽查提示
    if (handover && transferDate && isHandoverBoundary(row.postedAt, row.postedAtSource, transferDate)) {
      const k = `${country}|${transferDate}`;
      const agg = boundaryAgg.get(k) ?? { handover, transferDate, count: 0, samples: [] };
      agg.count++;
      if (agg.samples.length < 20) agg.samples.push(row.vid || row.accountName);
      boundaryAgg.set(k, agg);
    }
    results.push({
      key: row.key,
      bucket: "STAFF",
      staff: finalBd,
      source: "BD",
      matchType,
      country,
      handoverApplied: applied,
      ...sub,
    });
  }

  // 交接边界审查项（聚合）
  for (const [k, agg] of boundaryAgg) {
    const [country] = k.split("|");
    reviewByKey.set(`HND:${k}`, {
      reviewKey: `HND:${k}`,
      type: "HANDOVER_BOUNDARY",
      subject: `${country} ${agg.transferDate} 实际转移（${agg.handover.fromBd}→${agg.handover.toBd}，交接表日期 ${agg.handover.date}）`,
      detail: {
        country,
        transferDate: agg.transferDate,
        handoverDate: agg.handover.date,
        count: agg.count,
        samples: agg.samples,
      },
      defaultResolution: `${agg.count} 行发布时间来自 VID 推算且落在实际转移日 ±5 天内，可能误归，建议人工抽查`,
    });
  }

  // 同一行拆成多段（N2/D9 按天、N1′ 发样日前后）：统一编段号，份额缺省视为 0（不会出现，防御）
  const byKey = new Map<string, AttrRowResult[]>();
  for (const r of results) {
    const arr = byKey.get(r.key) ?? [];
    arr.push(r);
    byKey.set(r.key, arr);
  }
  for (const arr of byKey.values()) {
    if (arr.length < 2) {
      if (arr[0] && arr[0].share !== undefined && Math.abs(arr[0].share - 1) < 1e-9) { delete arr[0].share; delete arr[0].part; }
      continue;
    }
    arr.forEach((r, i) => { r.part = i; r.share = r.share ?? 0; });
  }

  return { rows: results, reviews: Array.from(reviewByKey.values()), newAliases };
}
