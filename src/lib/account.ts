// Current account store (set on login, cleared on logout).
import { useSyncExternalStore } from "react";
import { LEAD_KEY, TABS } from "@/lib/tabs";

export type CurrentAccount = {
  id: string;
  name: string;
  isAdmin: boolean;
  tabs: string[];
  /** 还在用管理员设的初始密码，必须先改（1230.854） */
  mustChange?: boolean;
};

const KEY = "tt_current_account";

function read(): CurrentAccount | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as CurrentAccount) : null;
  } catch {
    return null;
  }
}

let value: CurrentAccount | null = read();
const listeners = new Set<() => void>();

export const accountStore = {
  get: () => value,
  set: (v: CurrentAccount | null) => {
    value = v;
    if (typeof window !== "undefined") {
      if (v) window.localStorage.setItem(KEY, JSON.stringify(v));
      else window.localStorage.removeItem(KEY);
    }
    for (const l of listeners) l();
  },
  subscribe: (cb: () => void) => {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  },
};

export function useCurrentAccount(): CurrentAccount | null {
  return useSyncExternalStore(accountStore.subscribe, accountStore.get, () => null);
}

export function hasTab(account: CurrentAccount | null, tab: string): boolean {
  if (!account) return false;
  if (account.isAdmin) return true;
  const def = TABS.find((t) => t.key === tab);
  if (def?.adminOnly) return false; // 只给管理员的页面（1221.713）
  return account.tabs.includes(def?.perm ?? tab);
}

/** 三级权限（1221.713）：管理员 / 站长 / 一般用户。 */
export type Role = "admin" | "lead" | "user";
export function roleOf(account: CurrentAccount | null): Role {
  if (account?.isAdmin) return "admin";
  return account?.tabs.includes(LEAD_KEY) ? "lead" : "user";
}
export function useIsAdmin(): boolean {
  return !!useCurrentAccount()?.isAdmin;
}
/** 管理员才能点的按钮：非管理员变灰 + 悬停提示。 */
export const ADMIN_ONLY_TIP = "仅管理员";
