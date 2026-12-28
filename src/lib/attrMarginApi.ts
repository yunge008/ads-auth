// 归因结果「预估毛利」取数与汇总（仅管理员）。口径见 docs/ATTR_MARGIN.md
import { getAdminName, getPasscode, setPasscode } from "@/lib/api";
import type { MarginItem, MarginKey, MarginPayload } from "@/lib/attr-margin.server";

async function post<T>(body: unknown): Promise<T> {
  const res = await fetch("/api/public/hooks/attr-margin", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-admin-passcode": getPasscode(), "x-admin-name": encodeURIComponent(getAdminName()) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(320_000),
  });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401 && j.error === "用户名或密码错误") {
    setPasscode("");
    window.dispatchEvent(new Event("tt-passcode-invalid"));
  }
  if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}

/** 已读过且不需要重算的月份，切回来直接用（同页面的 reportCache） */
const cache = new Map<string, MarginItem[]>();
const remember = (months: string[], items: MarginItem[], stale: MarginKey[]) => {
  for (const m of months) if (!stale.some((k) => k.month === m)) cache.set(m, items.filter((x) => x.month === m));
};

/** 读库里已算好的（每天早上定时算），附要重算的 站点 × 月份 */
export async function readMargins(months: string[], force = false): Promise<MarginPayload> {
  if (force) months.forEach((m) => cache.delete(m));
  const need = months.filter((m) => !cache.has(m)), hit = months.flatMap((m) => cache.get(m) ?? []);
  if (!need.length) return { items: hit, stale: [] };
  const r = await post<MarginPayload>({ months: need });
  remember(need, r.items, r.stale);
  return { items: [...hit, ...r.items], stale: r.stale };
}

/** 过期的逐个重算，每算完一个回调一次。返回失败的 站点 × 月份 说明；live() = false（切了月份）时停止 */
export async function recalcMargins({ items, stale }: MarginPayload, onItems: (items: MarginItem[], left: number) => void, live: () => boolean): Promise<string[]> {
  const all = new Map(items.map((x) => [`${x.month}|${x.site}`, x])), errors: string[] = [];
  let left = stale.length;
  for (const k of stale) {
    if (!live()) return errors;
    try {
      const x = await post<MarginItem>({ action: "refresh", ...k });
      all.set(`${x.month}|${x.site}`, x);
    } catch (e) {
      errors.push(`${k.month} ${k.site}：${(e as Error).message}`);
    }
    left--;
    if (live()) onItems([...all.values()], left);
  }
  if (!errors.length) remember([...new Set(stale.map((k) => k.month))], [...all.values()], []);
  return errors;
}
