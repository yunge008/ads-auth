// 「评论查看 → 导出 Judge.me」→ 服务端路由 review-judgeme
import { getAdminName, getPasscode, setPasscode } from "@/lib/api";
import type { JmProduct, JmRow } from "@/lib/judgeme";

export type JmCode = { code: string; ok: number; ok_img: number; pending: number; dropped: number; exported: number };
export type JmExported = { file: string; created_at: string; created_by: string | null; n: number; handles: string | null; undone_at: string | null };
export type JmSummary = { products: JmProduct[]; codes: JmCode[]; files: JmExported[] };

async function post<T>(body: unknown): Promise<T> {
  const res = await fetch("/api/public/hooks/review-judgeme", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-admin-passcode": getPasscode(), "x-admin-name": encodeURIComponent(getAdminName()) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401 && j.error === "用户名或密码错误") {
    setPasscode("");
    window.dispatchEvent(new Event("tt-passcode-invalid"));
  }
  if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}

export const judgemeApi = {
  summary: () => post<JmSummary>({ action: "summary" }),
  rows: (codes: string[]) => post<{ rows: JmRow[] }>({ action: "rows", codes }).then((r) => r.rows),
  fileRows: (file: string) => post<{ rows: JmRow[] }>({ action: "rows", file }).then((r) => r.rows),
  export: (file: string, ids: string[], handles: string[]) => post<{ n: number }>({ action: "export", file, ids, handles }),
  undo: (file: string) => post<{ n: number }>({ action: "undo", file }),
};
