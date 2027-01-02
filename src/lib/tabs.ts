// Central registry of app tabs (UI nav + permission keys).
// To add a new tab: add an entry here (pick a `group`), create the route file,
// then admin assigns the tab key in the account permissions UI.
// `key` is the permission key stored in app_accounts.tab_permissions — never rename.
// `label` = full name (permissions UI, toasts); `navLabel` = short name shown
// inside its sidebar group.
import { BellRing, ShoppingBag, ChartNoAxesCombined, Calculator, Wallet, Tags, Boxes, FileDown, Flame, Handshake, Megaphone, MessageSquareText, PlusCircle, Send, Settings, Store, Target, TerminalSquare, TrendingUp, Users, Video, Zap, type LucideIcon } from "lucide-react";

export type NavGroupKey = "creator" | "gmv-max" | "attribution" | "shop" | "sp";

export type NavGroup = { key: NavGroupKey; label: string; icon: LucideIcon };

// 2026-12-01 负责人定：按业务主线分 达人 / 投放 / 业绩 / 店铺（+ 底部设置）。tab key 是权限键，一律不改名。
export const NAV_GROUPS: NavGroup[] = [
  { key: "creator", label: "达人", icon: Handshake },
  { key: "gmv-max", label: "投放", icon: Megaphone },
  { key: "attribution", label: "业绩", icon: Target },
  { key: "shop", label: "店铺", icon: Store },
  // 1230.850（负责人 12-30）：Shopee 板块；现在只有一页时导航直接显示该页
  { key: "sp", label: "Shopee", icon: ShoppingBag },
];

export type TabDef = {
  key: string;
  label: string;
  navLabel?: string;
  to: string;
  icon: LucideIcon;
  group?: NavGroupKey;
  position?: "main" | "bottom";
  /** 只给管理员（1221.713）：导航只对管理员显示、账号权限里不能勾；后端 ADMIN_ONLY_TABS 同步 */
  adminOnly?: boolean;
  /** 沿用另一页的权限键（1223.748）：有那一页权限就能看，账号权限里不单独勾 */
  perm?: string;
};

export const TABS: TabDef[] = [
  { key: "outreach", label: "达人建联", to: "/outreach", icon: Handshake, group: "creator" },
  // 1223.748（负责人 12-23）：从达人建联拆出；后端仍按 outreach 判权限
  { key: "outreach-plans", label: "群发及定向", to: "/outreach-plans", icon: Send, group: "creator", perm: "outreach" },
  { key: "connection-stats", label: "发样与素材", to: "/connection-stats", icon: Users, group: "creator" },
  { key: "creator-orders", label: "达人出单日报", navLabel: "达人出单", to: "/creator-orders", icon: Flame, group: "creator" },
  // 1221.713（负责人 12-21）：达人侧只给管理员的维护操作（达人标签 / 导入 360 等）
  { key: "creator-admin", label: "达人管理", to: "/creator-admin", icon: Tags, group: "creator", adminOnly: true },
  { key: "home", label: "素材授权", to: "/", icon: Zap, group: "gmv-max" },
  // 2026-12-01：素材成效 + 数据查阅·GMV Max 合并为「GMV Max 日报」（读 co_daily），沿用 material-performance 权限键
  { key: "material-performance", label: "GMV Max 日报", to: "/material-performance", icon: TrendingUp, group: "gmv-max" },
  { key: "gmv-max-create", label: "GMV MAX新建", navLabel: "新建广告组", to: "/gmv-max-create", icon: PlusCircle, group: "gmv-max" },
  { key: "gmv-max-monitor", label: "GMV MAX监控规则", navLabel: "监控规则", to: "/gmv-max-monitor", icon: BellRing, group: "gmv-max" },
  { key: "balance-alert", label: "账户余额预警", navLabel: "余额预警", to: "/balance-alert", icon: Wallet, group: "gmv-max" },
  { key: "gmv-attribution", label: "GMV 归因", navLabel: "归因结果", to: "/gmv-attribution", icon: Target, group: "attribution" },
  { key: "gmv-attribution-admin", label: "GMV 归因·管理", navLabel: "归因管理", to: "/gmv-attribution-admin", icon: Target, group: "attribution", adminOnly: true },
  { key: "fin-report", label: "营收利润表", to: "/fin-report", icon: Calculator, group: "shop" },
  // 1228.839（负责人 12-28）：listing / SKU 每日取消退货率、毛利率；毛利率 TAB 仅管理员
  { key: "prod-report", label: "商品表现", to: "/prod-report", icon: ChartNoAxesCombined, group: "shop" },
  { key: "tts-export", label: "店铺数据导出", navLabel: "数据导出", to: "/tts-export", icon: FileDown, group: "shop" },
  { key: "reviews", label: "评论查看", to: "/reviews", icon: MessageSquareText, group: "shop" },
  { key: "sea-inventory", label: "SEA库存监控", navLabel: "SEA 库存", to: "/sea-inventory", icon: Boxes, group: "shop" },
  // 1230.850（负责人 12-30）：Shopee API 申请用的概览原型，示例数据，英文界面；可单独勾给审核测试账号
  { key: "sp-overview", label: "Shopee 概览", to: "/sp-overview", icon: ShoppingBag, group: "sp" },
  // 1223.741（负责人 12-23）：自有号定时发布挂车视频，独立入口、只按页面权限
  { key: "video-post", label: "视频发布", to: "/video-post", icon: Video },
  // 「数据查阅」（feishu-data）不再进导航；设置里的两张飞书表预览 1225.798 已去掉（数据表与每晚同步照旧）；路由保留，旧权限键保留
  { key: "settings", label: "设置", to: "/settings", icon: Settings, position: "bottom", adminOnly: true },
  { key: "api-test", label: "API测试", to: "/api-test", icon: TerminalSquare, position: "bottom", adminOnly: true },
];

// 只作权限、不进导航的键（服务账号用）。key 同样存进 app_accounts.tab_permissions。
export const PERMISSION_ONLY: { key: string; label: string }[] = [
  // 1221.713：站长 = 页面权限同一般用户，但看所有同事数据（后端 _shared/auth.ts LEAD_KEY）；1221.714 起在账号编辑里作为角色选，不在页面勾选中显示
  { key: "site-lead", label: "站长（看所有同事数据）" },
  { key: "kol-relay", label: "插件中转（kol-relay）" },
  // 0102.863（负责人 2027-01-02）：同事先只用插件上传 Excel 群发，不开放网页 → 只勾这一项
  { key: "plugin-send", label: "只用插件群发（网页不开放）" },
  // 1222.715：紫鸟评价自动采集上传抓取表（reviews upload_*），只给服务账号「评论自动采集」
  { key: "review-upload", label: "评论采集入库（review-upload）" },
];

export const LEAD_KEY = "site-lead";

/** 给非管理员勾选的页面（去掉只给管理员的、沿用别页权限的）。 */
export const ASSIGNABLE_TABS = TABS.filter((t) => !t.adminOnly && !t.perm);

export function tabByPath(path: string): TabDef | undefined {
  // longest-prefix match (so /settings/foo matches /settings)
  return [...TABS]
    .sort((a, b) => b.to.length - a.to.length)
    .find((t) => (t.to === "/" ? path === "/" : path.startsWith(t.to)));
}

export type NavEntry =
  | { kind: "tab"; tab: TabDef }
  | { kind: "group"; group: NavGroup; tabs: TabDef[] };

/** Sidebar entries in TABS order; a group appears where its first tab is.
 *  A group with only one visible tab collapses to that tab (no header). */
export function buildNav(tabs: TabDef[]): NavEntry[] {
  const out: NavEntry[] = [];
  const seen = new Set<string>();
  for (const t of tabs) {
    if (!t.group) { out.push({ kind: "tab", tab: t }); continue; }
    if (seen.has(t.group)) continue;
    seen.add(t.group);
    const members = tabs.filter((x) => x.group === t.group);
    const group = NAV_GROUPS.find((g) => g.key === t.group)!;
    out.push(members.length === 1 ? { kind: "tab", tab: members[0] } : { kind: "group", group, tabs: members });
  }
  return out;
}
