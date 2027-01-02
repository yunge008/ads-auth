// 上月重抓后要不要重算归因（0103.907，负责人 2027-01-03：重抓后数据一致就不重算）。纯函数，单测 refetch-diff.test.ts。
// 一致 = 每个站点的 GMV、花费、缺达人名的素材数都与上次快照所用的那份相同。缺达人名的数要比：补上用户名会改变归因，金额不变。
export type Build = { gmv_usd?: number; cost_usd?: number; video_rows_without_identity?: number };
export type Fetched = { country: string; updated_at: string; detail: { build?: Build } | null };

/** rows = 该月所有已完成的抓取；since = 上次成功快照的开始时间。返回有变化的站点，空 = 一致 */
export function changedSites(rows: Fetched[], since: string): string[] {
  const t = Date.parse(since);
  const before = new Map<string, Fetched>(), now = new Map<string, Fetched>();
  for (const r of [...rows].sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at))) {
    if (Date.parse(r.updated_at) < t) before.set(r.country, r);
    now.set(r.country, r);
  }
  const key = (r?: Fetched) => {
    const b = r?.detail?.build;
    return b ? [b.gmv_usd, b.cost_usd, b.video_rows_without_identity].join("|") : "";
  };
  return [...now.keys()].filter((c) => key(now.get(c)) !== key(before.get(c))).sort();
}
