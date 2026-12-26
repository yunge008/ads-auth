// 归因结果「预估毛利」取数与汇总（仅管理员）。口径见 docs/ATTR_MARGIN.md
import { getAdminName, getPasscode, setPasscode } from "@/lib/api";
import type { MarginItem, MarginKey, MarginPayload } from "@/lib/attr-margin.server";

async function post<T>(body: unknown): Promise<T> {
  const res = await fetch("/api/public/hooks/attr-margin", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-admin-passcode": getPasscode(), "x-admin-name": encodeURIComponent(getAdminName()) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(150_000),
  });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401 && j.error === "用户名或密码错误") {
    setPasscode("");
    window.dispatchEvent(new Event("tt-passcode-invalid"));
  }
  if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}

/**
 * 先给已算好的，再逐个重算过期的（同时 2 个，数据库实例小），每算完一个回调一次。
 * 返回失败的 站点 × 月份 说明；live() = false（切了月份）时停止。
 */
export async function loadMargins(months: string[], onItems: (items: MarginItem[], left: number) => void, live: () => boolean): Promise<string[]> {
  const first = await post<MarginPayload>({ months });
  if (!live()) return [];
  const all = new Map(first.items.map((x) => [`${x.month}|${x.site}`, x]));
  const queue = [...first.stale], errors: string[] = [];
  let left = queue.length;
  onItems([...all.values()], left);
  const worker = async () => {
    for (let k = queue.shift(); k && live(); k = queue.shift()) {
      try {
        const x = await post<MarginItem>({ action: "refresh", ...(k as MarginKey) });
        all.set(`${x.month}|${x.site}`, x);
      } catch (e) {
        errors.push(`${k.month} ${k.site}：${(e as Error).message}`);
      }
      left--;
      if (live()) onItems([...all.values()], left);
    }
  };
  await Promise.all([worker(), worker()]);
  return errors;
}
