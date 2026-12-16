// Central registry of app tabs (UI nav + permission keys).
// To add a new tab: add an entry here (pick a `group`), create the route file,
// then admin assigns the tab key in the account permissions UI.
// `key` is the permission key stored in app_accounts.tab_permissions — never rename.
// `label` = full name (permissions UI, toasts); `navLabel` = short name shown
// inside its sidebar group.
import { BellRing, Wallet, Boxes, FileDown, Flame, Handshake, Megaphone, MessageSquareText, PlusCircle, Settings, Store, Target, TerminalSquare, TrendingUp, Users, Zap, type LucideIcon } from "lucide-react";

export type NavGroupKey = "creator" | "gmv-max" | "attribution" | "shop";

export type NavGroup = { key: NavGroupKey; label: string; icon: LucideIcon };

// 2026-12-01 负责人定：按业务主线分 达人 / 投放 / 业绩 / 店铺（+ 底部设置）。tab key 是权限键，一律不改名。
export const NAV_GROUPS: NavGroup[] = [
  { key: "creator", label: "达人", icon: Handshake },
  { key: "gmv-max", label: "投放", icon: Megaphone },
  { key: "attribution", label: "业绩", icon: Target },
  { key: "shop", label: "店铺", icon: Store },
];

export type TabDef = {
  key: string;
  label: string;
  navLabel?: string;
  to: string;
  icon: LucideIcon;
  group?: NavGroupKey;
  position?: "main" | "bottom";
};

export const TABS: TabDef[] = [
  { key: "outreach", label: "达人建联", to: "/outreach", icon: Handshake, group: "creator" },
  { key: "connection-stats", label: "发样与素材", to: "/connection-stats", icon: Users, group: "creator" },
  { key: "creator-orders", label: "达人出单日报", navLabel: "达人出单", to: "/creator-orders", icon: Flame, group: "creator" },
  { key: "home", label: "素材授权", to: "/", icon: Zap, group: "gmv-max" },
  // 2026-12-01：素材成效 + 数据查阅·GMV Max 合并为「GMV Max 日报」（读 co_daily），沿用 material-performance 权限键
  { key: "material-performance", label: "GMV Max 日报", to: "/material-performance", icon: TrendingUp, group: "gmv-max" },
  { key: "gmv-max-create", label: "GMV MAX新建", navLabel: "新建广告组", to: "/gmv-max-create", icon: PlusCircle, group: "gmv-max" },
  { key: "gmv-max-monitor", label: "GMV MAX监控规则", navLabel: "监控规则", to: "/gmv-max-monitor", icon: BellRing, group: "gmv-max" },
  { key: "balance-alert", label: "账户余额预警", navLabel: "余额预警", to: "/balance-alert", icon: Wallet, group: "gmv-max" },
  { key: "gmv-attribution", label: "GMV 归因", navLabel: "归因结果", to: "/gmv-attribution", icon: Target, group: "attribution" },
  { key: "gmv-attribution-admin", label: "GMV 归因·管理", navLabel: "归因管理", to: "/gmv-attribution-admin", icon: Target, group: "attribution" },
  { key: "tts-export", label: "店铺数据导出", navLabel: "数据导出", to: "/tts-export", icon: FileDown, group: "shop" },
  { key: "reviews", label: "评论查看", to: "/reviews", icon: MessageSquareText, group: "shop" },
  { key: "sea-inventory", label: "SEA库存监控", navLabel: "SEA 库存", to: "/sea-inventory", icon: Boxes, group: "shop" },
  // 「数据查阅」（feishu-data）不再进导航：两张飞书表预览移到 设置 → 飞书数据；路由保留，旧权限键保留
  { key: "settings", label: "设置", to: "/settings", icon: Settings, position: "bottom" },
  { key: "api-test", label: "API测试", to: "/api-test", icon: TerminalSquare, position: "bottom" },
];

// 只作权限、不进导航的键（服务账号用）。key 同样存进 app_accounts.tab_permissions。
export const PERMISSION_ONLY: { key: string; label: string }[] = [
  { key: "kol-relay", label: "插件中转（kol-relay）" },
];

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
