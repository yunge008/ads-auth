import { invokeFn } from "@/lib/api";

/** 达人筛选与任务包（1230.854）：页面 ↔ Edge Function outreach-packages */
export type FmCol = { k: string; name: string; type: "n" | "t" };
export type Meta = {
  me: string; can_assign: boolean; can_import: boolean; bds: string[];
  sites: { site: string; region: string; days: number }[]; all_regions: string[];
  regions: { region: string; cols: FmCol[]; file_name: string | null; rows: number | null; imported_at: string | null; imported_by: string | null }[];
};
export type Reason = "own" | "lock" | "reply" | "cool";
export type PickRow = { handle: string; nickname: string; d: Record<string, string | number>; owner: string | null; last_out: string | null; lock_bd: string | null; reason: Reason | null };
export type PickRes = { total: number; free: number; counts: Partial<Record<Reason, number>>; rows: PickRow[]; warn: string | null };
export type Cond = { k: string; op: "ge" | "le" | "has"; v: string };
export type PkgState = "open" | "claimed" | "done" | "expired" | "cancelled";
export type Pkg = {
  id: string; site: string; bd: string; name: string; message: string; total: number; state: PkgState; created_by: string;
  created_at: string; expires_at: string; claimed_at: string | null; last_at: string | null; sent: number; blocked: number; failed: number;
};
export type PkgItem = { handle: string; nickname: string; result: "sent" | "blocked" | "failed" | null; reason: string | null; at: string | null };

export async function pk<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  try {
    return await invokeFn<T>("outreach-packages", { action, ...body }, { timeout: 120_000 });
  } catch (e) {
    const m = (e as Error).message;
    throw new Error(/NOT_FOUND/.test(m) ? "后台函数 outreach-packages 尚未部署（待 Lovable 部署）" : m);
  }
}

/** 话术占位符：与插件 content/palace-runner.js 的 renderMessage 同口径（没有昵称用用户名） */
export const renderMessage = (tpl: string, handle: string, nickname: string) => tpl.replace(/\{昵称\}/g, nickname || handle).replace(/\{达人ID\}/g, handle);
export const sgTime = (iso: string) => new Date(new Date(iso).getTime() + 8 * 3600e3).toISOString().slice(5, 16).replace("T", " ");
