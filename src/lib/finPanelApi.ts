// 营收利润表页取数：服务端返回月度事实 + 飞书配置，合并计算在浏览器做（src/lib/fin-panel/compute.ts）
import { getAdminName, getPasscode, setPasscode } from "@/lib/api";
import type { DayPayload, FactsPayload, TablesPayload, WritebackDone } from "@/lib/fin-panel.server";

async function post<T>(body: unknown): Promise<T> {
  const res = await fetch("/api/public/hooks/fin-panel", {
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
  if (!res.ok || j.error) throw Object.assign(new Error(j.error ?? `HTTP ${res.status}`), { status: res.status });
  return j;
}

export const loadFinFacts = (months: string[]) => post<FactsPayload>({ action: "facts", months });
/** live = 现读飞书；否则读库里每天存的一份 */
export const loadFinTables = (live: boolean) => post<TablesPayload>({ action: "tables", live });
export const loadFinDays = () => post<DayPayload>({ action: "days" });

/** dry = true 只返回会写哪些行；allowMissing = 已确认往月缺费用也写 */
export async function finWriteback(months: string[], sites: string[], dry: boolean, allowMissing = false): Promise<WritebackDone> {
  const r = await post<WritebackDone | { skipped: string }>({ action: "writeback", months, sites, dry, allowMissing });
  if ("skipped" in r) throw new Error(r.skipped);
  return r;
}
