// 投放分析取数：同一日期范围只在内存里留 10 分钟；切站点 / 分组 / 门槛 / 搜索不再请求
import { accountStore } from "@/lib/account";
import { unpack, type Data, type Raw } from "@/lib/ad-analysis";
import { getAdminName, getPasscode, setPasscode } from "@/lib/api";

const KEEP_MS = 10 * 60_000;
const cache = new Map<string, { at: number; p: Promise<Data> }>();
let who = accountStore.get()?.id;
accountStore.subscribe(() => { if (accountStore.get()?.id !== who) { who = accountStore.get()?.id; cache.clear(); } });

export async function adApi<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/public/hooks/ad-analysis", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-admin-passcode": getPasscode(), "x-admin-name": encodeURIComponent(getAdminName()) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401 && j.error === "用户名或密码错误") {
    setPasscode("");
    window.dispatchEvent(new Event("tt-passcode-invalid"));
  }
  if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}

export function loadAnalysis(start: string, end: string, fresh = false): Promise<Data> {
  const key = `${start}|${end}`;
  const old = cache.get(key);
  if (!fresh && old && Date.now() - old.at < KEEP_MS) return old.p;
  const p = adApi<Raw>({ action: "query", start, end }).then(unpack).catch((e) => { if (cache.get(key)?.p === p) cache.delete(key); throw e; });
  cache.set(key, { at: Date.now(), p });
  if (cache.size > 4) cache.delete(cache.keys().next().value!);
  return p;
}
