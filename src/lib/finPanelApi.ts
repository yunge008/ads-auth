// 财务订单页取数：服务端返回月度事实 + 飞书配置，合并计算在浏览器做（src/lib/fin-panel/compute.ts）
import { getAdminName, getPasscode, setPasscode } from "@/lib/api";
import type { PanelPayload } from "@/lib/fin-panel.server";

export async function loadFinPanel(months: string[]): Promise<PanelPayload> {
  const res = await fetch("/api/public/hooks/fin-panel", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-admin-passcode": getPasscode(), "x-admin-name": encodeURIComponent(getAdminName()) },
    body: JSON.stringify({ action: "load", months }),
    signal: AbortSignal.timeout(90_000),
  });
  const j = (await res.json().catch(() => ({}))) as PanelPayload & { error?: string };
  if (res.status === 401 && j.error === "用户名或密码错误") {
    setPasscode("");
    window.dispatchEvent(new Event("tt-passcode-invalid"));
  }
  if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}
