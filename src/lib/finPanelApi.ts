// 营收利润表页取数：服务端返回月度事实 + 飞书配置，合并计算在浏览器做（src/lib/fin-panel/compute.ts）
import { getAdminName, getPasscode, setPasscode } from "@/lib/api";
import type { DayPayload, PanelPayload, WritebackDone } from "@/lib/fin-panel.server";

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
  if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}

export const loadFinPanel = (months: string[]) => post<PanelPayload>({ action: "load", months });
export const loadFinDays = () => post<DayPayload>({ action: "days" });

/** dry = true 只返回会写哪些行；allowMissing = 已确认往月缺费用也写 */
export async function finWriteback(months: string[], sites: string[], dry: boolean, allowMissing = false): Promise<WritebackDone> {
  const r = await post<WritebackDone | { skipped: string }>({ action: "writeback", months, sites, dry, allowMissing });
  if ("skipped" in r) throw new Error(r.skipped);
  return r;
}
