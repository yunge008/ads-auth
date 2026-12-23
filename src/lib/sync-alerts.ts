// 订单/财务入库的飞书提醒规则（负责人 2026-12-23：不要每天一堆报错占用飞书）。
// 只发：①缺字段 / 瘦身不一致 ②全店铺第一次出现的非 0 金额字段 ③同一店铺同一部分连续 2 轮没入库成功。
// 不发、只留在 tts_sync_state.unknown_fields：非金额新字段、值为 0 的金额字段、别的店已出现过的字段。

const MONEY = /price|discount|fee|amount|tax/;

/** tts-export 返回的一条「path（例 订单号=值）」→ 要发的文案；不用发返回 null。seen = 之前各店已记录的 path，会被补上本条 */
export function fieldAlert(entry: string, label: string, seen: Set<string>): string | null {
  const m = /^(.+?)（例 (.*)）$/s.exec(entry);
  const path = m?.[1] ?? entry, sample = m?.[2] ?? "";
  // 缺字段、瘦身不一致可能丢数，每店都提醒（tts-export 每店每字段只返回一次）
  if (path.startsWith("orders.缺字段.")) return `${label}：订单缺少必有字段 ${path.slice("orders.缺字段.".length)}（例 ${sample}）`;
  if (path === "orders.瘦身不一致") return `${label}：订单瘦身前后不一致（例 ${sample}）`;
  if (seen.has(path)) return null;
  seen.add(path);
  if (path.startsWith("orders.新字段.")) {
    const key = path.slice("orders.新字段.".length);
    // 商品行的非 0 金额字段另有一条 orders.line_item.*，这里不重复发
    if (key.startsWith("line_items.") || !MONEY.test(key)) return null;
    const v = Number(sample.slice(sample.indexOf("=") + 1).replace(/"/g, ""));
    if (!v) return null;
  }
  return `${label}：新金额字段 ${path}（例 ${sample}）`;
}

export type JobState = { key: string; label: string; failed: boolean; reason: string };

/** 连续失败计数：第 1 轮失败先不发（12 分钟后会自动续跑），第 2、4、6… 轮发；成功即清零 */
export function failAlerts(prev: Record<string, number>, jobs: JobState[]): { next: Record<string, number>; alerts: string[] } {
  const next = { ...prev };
  const alerts: string[] = [];
  for (const j of jobs) {
    if (!j.failed) { delete next[j.key]; continue; }
    const n = (next[j.key] ?? 0) + 1;
    next[j.key] = n;
    if (n % 2 === 0) alerts.push(`${j.label}：连续 ${n} 轮没入库成功，${j.reason}`);
  }
  return { next, alerts };
}
