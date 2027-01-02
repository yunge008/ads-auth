// 需要授权素材 → 飞书达人建联登记表「素材重新授权」（0102.864，负责人 2027-01-02）：写什么的判定（纯函数，可测）。
// 系统只写 A:J；K「当前进度反馈」、L「当前反馈日期」由同事填，P:W 是另一张旧表，都不碰。已有行只更新 G「状态」。
import { shortSku } from "@/components/ListingTitle";
import type { Mat } from "@/lib/ad-analysis";

export const AUTH_SHEET = { token: "ZWA7s1iqTh63j1t6PJfcuPnunBe", id: "i9Xq25", url: "https://lnihysziqd.feishu.cn/sheets/ZWA7s1iqTh63j1t6PJfcuPnunBe?sheet=i9Xq25" };
/** 表头必须与飞书一致，对不上就停写，防止同事改了列之后写错位置 */
export const AUTH_HEAD = ["国家", "商品ID", "SKU", "视频 ID", "TikTok 昵称", "视频发布时间", "状态", "授权类型", "负责人", "登记时间", "当前进度反馈", "当前反馈日期"];
/** 处理完又失效：进度写了「已授权 / 已重新剪辑」且超过这些天仍需授权 → 另加一行重新跟 */
export const REOPEN_DAYS = 14;

const serial = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86400_000) + 25569;
const s = (x: unknown) => (x == null ? "" : String(x).trim());
/** 飞书日期单元格：序列号 / 2026/9/21 / 2026.05.09 → YYYY-MM-DD */
export function cellDate(x: unknown): string | null {
  const t = s(x);
  if (/^\d{5}(\.\d+)?$/.test(t)) return new Date((Math.floor(Number(t)) - 25569) * 86400_000).toISOString().slice(0, 10);
  const m = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})/.exec(t);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
}

export type AuthPlan = { append: (string | number)[][]; at: number; updates: { row: number; status: string; from: string; vid: string }[]; skipped: number };

/**
 * values = A1 起的整表；items = 本轮需要授权的素材（已按 GMV 降序）；owners = VID → 负责人；
 * latest = VID → 最近 7 天内更新过的中文状态（授权后变「投放中」等也写回，同事一眼看到已解决）
 */
export function planAuthSheet(values: unknown[][], items: Mat[], owners: Map<string, string>, latest: Map<string, string>, today: string): AuthPlan {
  const head = (values[0] ?? []).slice(0, AUTH_HEAD.length).map(s);
  const bad = AUTH_HEAD.findIndex((h, i) => head[i] !== h);
  if (bad >= 0) throw new Error(`「素材重新授权」第 ${bad + 1} 列表头应为「${AUTH_HEAD[bad]}」，现在是「${head[bad] ?? ""}」，已停止写入`);
  let lastRow = 1;
  const rowOf = new Map<string, number>(); // VID → 最后一行（1 起）
  values.forEach((r, i) => {
    if (!i || !(r ?? []).slice(0, AUTH_HEAD.length).some((c) => s(c))) return;
    lastRow = i + 1;
    if (s(r[3])) rowOf.set(s(r[3]), i + 1);
  });
  const updates: AuthPlan["updates"] = [];
  for (const [vid, row] of rowOf) {
    const st = latest.get(vid), from = s(values[row - 1][6]);
    if (st && st !== from) updates.push({ row, status: st, from, vid });
  }
  const append: (string | number)[][] = [];
  let skipped = 0;
  for (const m of items) {
    const row = rowOf.get(m.vid);
    if (row) {
      const r = values[row - 1];
      const done = /已授权|已重新剪辑/.test(s(r[10]));
      const d = cellDate(r[11]) ?? cellDate(r[9]);
      const old = !d || Date.parse(today) - Date.parse(d) > REOPEN_DAYS * 86400_000;
      if (!done || !old) { skipped++; continue; }
    }
    append.push([
      m.site, m.pid.pid, shortSku(m.pid.sku?.split(",")[0]), m.vid, m.nick || m.handle || "", m.posted ? serial(m.posted.slice(0, 10)) : "", m.status,
      m.acct === "OFFICIAL_ACCOUNTS" ? "TikTok Shop 官方账号" : "", owners.get(m.vid) ?? "", serial(today),
    ]);
  }
  // 重新加行的 VID：旧行保持原样，只在新行写状态
  const again = new Set(append.map((r) => String(r[3])));
  return { append, at: lastRow + 1, updates: updates.filter((u) => !again.has(u.vid)), skipped };
}
