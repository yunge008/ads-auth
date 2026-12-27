import { useEffect, useState, useCallback, useSyncExternalStore } from "react";
import { invokeFn } from "./api";
import type { AuthAccount, BCAdvertiser, Material, StaffSheet } from "./types";

const ACC_KEY = "tt_auth_accounts";

function read<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

// ============== Generic module-level store ==============
function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (v: T | ((prev: T) => T)) => {
      value =
        typeof v === "function"
          ? (v as (p: T) => T)(value)
          : v;
      for (const l of listeners) l();
    },
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}

// 列表读取状态：没读完时页面显示蒙版，不把空表当成「没有数据」
type LoadState = { ready: boolean; error: string | null };
const newLoad = () => createStore<LoadState>({ ready: false, error: null });
async function track<T>(st: ReturnType<typeof newLoad>, fn: () => Promise<T>): Promise<T> {
  st.set((s) => ({ ...s, error: null }));
  try {
    const r = await fn();
    st.set({ ready: true, error: null });
    return r;
  } catch (e) {
    st.set((s) => ({ ...s, error: (e as Error).message }));
    throw e;
  }
}
const LOAD_INIT: LoadState = { ready: false, error: null };
const useLoad = (st: ReturnType<typeof newLoad>) => {
  const s = useSyncExternalStore(st.subscribe, st.get, () => LOAD_INIT);
  return { loading: !s.ready && !s.error, error: s.error };
};

// ============== Accounts (localStorage only) ==============
export function useAccounts() {
  const [accounts, setAccounts] = useState<AuthAccount[]>([]);
  useEffect(() => {
    setAccounts(read<AuthAccount[]>(ACC_KEY, []));
  }, []);
  const save = useCallback((next: AuthAccount[]) => {
    setAccounts(next);
    localStorage.setItem(ACC_KEY, JSON.stringify(next));
  }, []);
  return { accounts, save };
}
export function loadAccounts(): AuthAccount[] {
  return read<AuthAccount[]>(ACC_KEY, []);
}

// ============== Staff (Supabase) ==============
const staffStore = createStore<StaffSheet[]>([]);
let staffLoaded = false;
const staffLoad = newLoad();
export const refreshStaff = () => track(staffLoad, async () => {
  const { staff } = await invokeFn<{ staff: StaffSheet[] }>("staff-sheets", {
    action: "list",
  });
  staffStore.set(staff ?? []);
  staffLoaded = true;
});
/**
 * 保存人员表（整表替换）：页面立刻用新名单，后台再写库。
 * 连续保存按先后排队（替换 = 先删后插，不能并行）；只有最后一次写完才用库里的名单覆盖页面，防旧结果盖掉新改动。
 * 失败抛错，页面名单还原成库里的。
 */
let staffSaveQueue: Promise<unknown> = Promise.resolve();
let staffSaveSeq = 0;
async function saveStaff(next: StaffSheet[]) {
  const prev = staffStore.get();
  const seq = ++staffSaveSeq;
  staffStore.set(next);
  // resolved_sheet_name / sheet_name_source 是后端算出来的只读字段，不回传
  const staff = next.map(({ id, name, sheet_name, active, role, left_date }) => ({ id, name, sheet_name, active, role, left_date }));
  const write = staffSaveQueue.then(() => invokeFn("staff-sheets", { action: "replace", staff }));
  staffSaveQueue = write.catch(() => {});
  try {
    await write;
  } catch (e) {
    if (seq === staffSaveSeq) {
      staffStore.set(prev);
      await refreshStaff().catch(() => {});
    }
    throw e;
  }
  // 已写入；重读失败不算保存失败
  if (seq === staffSaveSeq) {
    const { staff: saved } = await invokeFn<{ staff: StaffSheet[] }>("staff-sheets", { action: "list" }).catch(() => ({ staff: null }));
    if (saved && seq === staffSaveSeq) staffStore.set(saved);
  }
}
export function useStaff() {
  const staff = useSyncExternalStore(
    staffStore.subscribe,
    staffStore.get,
    () => [] as StaffSheet[],
  );
  useEffect(() => {
    if (!staffLoaded) {
      refreshStaff().catch((e) => console.warn("load staff", (e as Error).message));
    }
  }, []);
  const save = useCallback(saveStaff, []);
  return { staff, save, ...useLoad(staffLoad) };
}
export function loadStaff(): StaffSheet[] {
  return staffStore.get();
}

// ============== BC Advertisers (TikTok BC API) ==============
const bcStore = createStore<BCAdvertiser[]>([]);
let bcLoaded = false;
export async function refreshBCAdvertisers(): Promise<{ count: number; warning?: string }> {
  const data = await invokeFn<{ advertisers: BCAdvertiser[]; warning?: string }>(
    "bc-list-advertisers",
  );
  const list = data?.advertisers ?? [];
  bcStore.set(list);
  bcLoaded = true;
  return { count: list.length, warning: data?.warning };
}
export function useBCAdvertisers() {
  const list = useSyncExternalStore(
    bcStore.subscribe,
    bcStore.get,
    () => [] as BCAdvertiser[],
  );
  useEffect(() => {
    if (!bcLoaded) {
      refreshBCAdvertisers().catch((e) =>
        console.warn("load BC advertisers", (e as Error).message),
      );
    }
  }, []);
  const save = useCallback((next: BCAdvertiser[]) => {
    bcStore.set(next);
  }, []);
  return { advertisers: list, save };
}

// ============== TikTok Connections (Supabase) ==============
export type Connection = {
  id: string;
  label: string;
  bc_id: string | null;
  bc_name: string | null;
  advertiser_ids: string[];
  expires_at: string | null;
  created_at: string;
  updated_at: string;
};
export type ShopInfo = { shop_id: string | null; shop_name: string | null };
type ConnectionsState = {
  connections: Connection[];
  countries: Record<string, string>;
  shops: Record<string, ShopInfo>;
  active: Record<string, boolean>;
};
const connStore = createStore<ConnectionsState>({ connections: [], countries: {}, shops: {}, active: {} });
let connLoaded = false;
const connLoad = newLoad();
export const refreshConnections = () => track(connLoad, async () => {
  const data = await invokeFn<{
    connections: Connection[];
    countries: Record<string, string>;
    shops?: Record<string, ShopInfo>;
    active?: Record<string, boolean>;
  }>("tiktok-connections", { op: "list" });
  connStore.set({
    connections: data?.connections ?? [],
    countries: data?.countries ?? {},
    shops: data?.shops ?? {},
    active: data?.active ?? {},
  });
  connLoaded = true;
});
export function useConnections() {
  const state = useSyncExternalStore(
    connStore.subscribe,
    connStore.get,
    () => ({ connections: [], countries: {}, shops: {}, active: {} }) as ConnectionsState,
  );
  useEffect(() => {
    if (!connLoaded) {
      refreshConnections().catch((e) =>
        console.warn("load connections", (e as Error).message),
      );
    }
  }, []);
  const setCountries = useCallback(
    (updater: (prev: Record<string, string>) => Record<string, string>) => {
      connStore.set((prev) => ({ ...prev, countries: updater(prev.countries) }));
    },
    [],
  );
  const setShops = useCallback(
    (updater: (prev: Record<string, ShopInfo>) => Record<string, ShopInfo>) => {
      connStore.set((prev) => ({ ...prev, shops: updater(prev.shops) }));
    },
    [],
  );
  const setActive = useCallback(
    (updater: (prev: Record<string, boolean>) => Record<string, boolean>) => {
      connStore.set((prev) => ({ ...prev, active: updater(prev.active) }));
    },
    [],
  );
  return { ...state, setCountries, setShops, setActive, ...useLoad(connLoad) };
}

// ============== Global materials store ==============
let _materials: Material[] = [];
const _listeners = new Set<() => void>();
function emit() {
  for (const l of _listeners) l();
}

export const materialsStore = {
  get: () => _materials,
  set: (next: Material[] | ((prev: Material[]) => Material[])) => {
    _materials =
      typeof next === "function" ? (next as (p: Material[]) => Material[])(_materials) : next;
    emit();
  },
  subscribe: (cb: () => void) => {
    _listeners.add(cb);
    return () => _listeners.delete(cb);
  },
};

export function useMaterials() {
  const materials = useSyncExternalStore(
    materialsStore.subscribe,
    materialsStore.get,
    () => [] as Material[],
  );
  return { materials, setMaterials: materialsStore.set };
}
