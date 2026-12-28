// 「商品表现」页取数：只在内存里留 10 分钟，换站点 / 日期 / TAB 切回来不重读
import { accountStore } from "@/lib/account";
import { getAdminName, getPasscode, setPasscode } from "@/lib/api";
import type { FeishuTables } from "@/lib/fin-panel/types";
import { loadFinTables } from "@/lib/finPanelApi";
import { unpack, type ProdPacked } from "@/lib/prod-report";

const KEEP_MS = 10 * 60_000;
type Hit = { at: number; p: Promise<unknown> };
const cache = new Map<string, Hit>();
let who = accountStore.get()?.id;
accountStore.subscribe(() => { if (accountStore.get()?.id !== who) { who = accountStore.get()?.id; cache.clear(); } });

function once<T>(key: string, fresh: boolean, load: () => Promise<T>): Promise<T> {
  const old = cache.get(key);
  if (!fresh && old && Date.now() - old.at < KEEP_MS) return old.p as Promise<T>;
  const p = load().catch((e) => { if (cache.get(key)?.p === p) cache.delete(key); throw e; });
  cache.set(key, { at: Date.now(), p });
  if (cache.size > 12) cache.delete(cache.keys().next().value!);
  return p;
}

export const loadProd = (site: string, from: string, to: string, money: boolean, fresh = false) =>
  once(`${site}|${from}|${to}|${money}`, fresh, async () => {
    const res = await fetch("/api/public/hooks/prod-report", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-passcode": getPasscode(), "x-admin-name": encodeURIComponent(getAdminName()) },
      body: JSON.stringify({ site, from, to, money }),
      signal: AbortSignal.timeout(60_000),
    });
    const j = (await res.json().catch(() => ({}))) as ProdPacked & { sites: string[]; error?: string };
    if (res.status === 401 && j.error === "用户名或密码错误") {
      setPasscode("");
      window.dispatchEvent(new Event("tt-passcode-invalid"));
    }
    if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
    return unpack(j, from);
  });

export const loadProdTables = (): Promise<FeishuTables> => once("tables", false, async () => (await loadFinTables(false)).tables);
