// 归因管理「数据就绪度」各行状态：每晚 23:00 定时同步与手动同步，取较新的一次（1225.794）。
// 手动结果单独存 gmv_max_sync_state 的 manual_sync:<kind> 行，不碰定时任务的 feishu_nightly_sync 行。

export const MANUAL_SYNC_KINDS = ["creators", "targets", "handovers", "hist-old", "hist-editors"] as const;
export type ManualSyncKind = (typeof MANUAL_SYNC_KINDS)[number];
export type SyncTone = "ok" | "warn" | "bad";
export type StateRow = { note: string | null; last_synced_at: string | null } | null;
export type SyncResult = { tone: SyncTone; text: string; at: string };

export const isManualSyncKind = (k: unknown): k is ManualSyncKind => MANUAL_SYNC_KINDS.includes(k as ManualSyncKind);
export const manualSyncId = (k: ManualSyncKind) => `manual_sync:${k}`;

/** note 形如「ok 完成 · 11 条」，开头是结果等级 */
export const manualNote = (tone: SyncTone, text: string) => `${tone} ${text}`.slice(0, 500);

export function parseManual(row: StateRow | undefined): SyncResult | null {
  const m = /^(ok|warn|bad) ([\s\S]*)$/.exec(row?.note ?? "");
  return m && row?.last_synced_at ? { tone: m[1] as SyncTone, text: m[2], at: row.last_synced_at } : null;
}

export const newerSync = (a: SyncResult | null | undefined, b: SyncResult | null | undefined): SyncResult | null =>
  !a || !b ? (a ?? b ?? null) : Date.parse(b.at) > Date.parse(a.at) ? b : a;

export const NIGHTLY_LABEL = { creators: "同步达人登记", targets: "同步 GMV 目标", handovers: "同步站点交接" } as const;

const STALE_MS = 26 * 3600 * 1000;

/** 某一行的圆点颜色 + 状态文字。fmt：时间显示格式。 */
export function syncRowStatus(
  k: keyof typeof NIGHTLY_LABEL,
  nightly: StateRow | undefined,
  manual: SyncResult | null | undefined,
  fmt: (iso: string) => string,
  now = Date.now(),
): { tone: SyncTone | "idle"; text: string } {
  const at = nightly?.last_synced_at;
  const prefix = `${NIGHTLY_LABEL[k]}：`;
  const body = at ? (nightly?.note ?? "").split(" | ").find((x) => x.startsWith(prefix))?.slice(prefix.length) : undefined;
  const auto: SyncResult | null =
    at && body !== undefined
      ? // 与手动同步一致：目标 0 条算警告
        { tone: body.startsWith("失败") ? "bad" : k === "targets" && body.startsWith("0 条") ? "warn" : "ok", text: body, at }
      : null;
  const last = newerSync(auto, manual);
  if (!last) return { tone: "idle", text: at ? `${fmt(at)} 未跑此步` : "无同步记录" };
  const stale = now - Date.parse(last.at) > STALE_MS;
  return {
    tone: stale && last.tone === "ok" ? "warn" : last.tone,
    text: `${fmt(last.at)}${last === manual ? " 手动" : ""}${stale ? " · 超过 26 小时未跑" : ""} · ${last.text}`,
  };
}
