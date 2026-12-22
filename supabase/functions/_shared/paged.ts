// PostgREST 单次最多回 1000 行，`.limit(5000)` 不生效、也不报错（12-19 寄样跟踪、12-22 申样审核都因此漏行）。
// 要读全就按 1000 一页翻到底；q 里必须带能唯一定序的 .order(...)，否则翻页会漏行 / 重复。
export const PAGE_ROWS = 1000;

type PageResult = { data: unknown; error: { message: string } | null };

export async function readPaged<T>(q: (from: number, to: number) => PromiseLike<PageResult>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE_ROWS) {
    const { data, error } = await q(from, from + PAGE_ROWS - 1);
    if (error) throw error;
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE_ROWS) return out;
  }
}
