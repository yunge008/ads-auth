// 设置 → Shopee授权 的取数
import { getAdminName, getPasscode, setPasscode } from "@/lib/api";
import type { listShops, AuthHost } from "@/lib/shopee.server";

export type ShopeeList = Awaited<ReturnType<typeof listShops>>;
export type SetupResult = { ads: { days: number; errors: string[] }; samples: Record<string, string> };

async function post<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/public/hooks/shopee", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-admin-passcode": getPasscode(), "x-admin-name": encodeURIComponent(getAdminName()) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401 && j.error === "用户名或密码错误") { setPasscode(""); window.dispatchEvent(new Event("tt-passcode-invalid")); }
  if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}
export const shopeeApi = {
  list: () => post<ShopeeList>({ action: "list" }),
  saveApp: (v: { partner_id: string; partner_key: string; key_until: string }) => post<ShopeeList>({ action: "saveApp", ...v }),
  authUrl: (host: AuthHost) => post<{ url: string }>({ action: "authUrl", host }).then((r) => r.url),
  exchange: (v: CodeLink) => post<{ shops: number[] }>({ action: "exchange", ...v }).then((r) => r.shops),
  setup: (shop_id: number) => post<SetupResult>({ action: "setup", shop_id }),
  sync: (shop_id: number, on: boolean) => post<ShopeeList>({ action: "sync", shop_id, on }),
  step: () => post<{ pages: number; left: number; err?: string }>({ action: "step" }),
  refresh: (shop_id: number) => post<{ ok: true }>({ action: "refresh", shop_id }),
};

export type CodeLink = { code: string; state: string; shop_id: string; main_account_id: string };
/** 授权后跳回的完整链接 → 参数；没有 code 返回 null */
export function parseLink(link: string): CodeLink | null {
  let q: URLSearchParams;
  try { q = new URL(link.trim()).searchParams; } catch { return null; }
  const g = (k: string) => q.get(k) ?? "";
  return g("code") ? { code: g("code"), state: g("state"), shop_id: g("shop_id"), main_account_id: g("main_account_id") } : null;
}

/** 授权完逐店：店铺信息 → 6 个月日广告费 → 字段样例。一家失败不影响其他 */
export async function setupShops(ids: number[], onStep: (done: number) => void): Promise<string[]> {
  const bad: string[] = [];
  for (const [i, id] of ids.entries()) {
    onStep(i);
    try { const r = await shopeeApi.setup(id); if (r.ads.errors.length) bad.push(`${id} 广告费：${r.ads.errors[0]}`); } catch (e) { bad.push(`${id}：${(e as Error).message}`); }
  }
  onStep(ids.length);
  return bad;
}
