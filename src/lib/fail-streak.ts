// 定时任务「连续失败 N 次才提醒」：连续失败次数记在 gmv_max_sync_state.note 开头，不加表字段（1217.663）。
// note 形如「成功 …」或「失败（连续 3 次）…」；旧格式「失败 …」当 1 次。

/** 建联表 U 列刷新：每小时一次（新加坡 08:00–21:00，一天 14 轮），连续失败 6 轮 ≈ 半天才提醒，之后每再满 6 轮提醒一次。 */
export const XINPIN_U_ALERT_EVERY = 6;

export function failStreak(prevNote: string | null | undefined, ok: boolean): number {
  if (ok) return 0;
  const m = String(prevNote ?? "").match(/^失败（连续 (\d+) 次）/);
  const prev = m ? Number(m[1]) : /^失败/.test(String(prevNote ?? "")) ? 1 : 0;
  return prev + 1;
}

export function streakNote(streak: number, summary: string): string {
  return (streak === 0 ? `成功 ${summary}` : `失败（连续 ${streak} 次）${summary}`).slice(0, 2000);
}

export const shouldAlert = (streak: number, every = XINPIN_U_ALERT_EVERY) => streak > 0 && streak % every === 0;
