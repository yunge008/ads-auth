// 店铺数据导出记录：文件存本浏览器 IndexedDB，保留 24 小时（负责人 2026-12-03 定：存本机，不占服务器）
// 过期删除只在页面打开时执行（打开即清 + 打开期间每 10 分钟清一次）；过期记录不显示
import { exportName } from "@/lib/exportName";
export type ExportLogItem = { site: string; state: "wait" | "run" | "done" | "err"; msg: string };
export type ExportFile = { name: string; blob: Blob };
export type ExportRun = {
  id: string;
  at: number; // 导出时间（ms）
  kind: string;
  sites: string[];
  period: string;
  log: ExportLogItem[];
  files: ExportFile[];
};

export const EXPORT_TTL_MS = 24 * 60 * 60 * 1000;
const DB = "tts-export-history", STORE = "runs";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return open().then((db) => new Promise<T | undefined>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(req ? req.result : undefined); };
    t.onerror = () => { db.close(); reject(t.error); };
    t.onabort = () => { db.close(); reject(t.error); };
  }));
}

export async function saveExportRun(run: ExportRun): Promise<void> {
  await tx("readwrite", (s) => { s.put(run); });
}

/** 未过期记录（新→旧），顺手删掉过期的 */
export async function listExportRuns(): Promise<ExportRun[]> {
  const all = (await tx<ExportRun[]>("readonly", (s) => s.getAll() as IDBRequest<ExportRun[]>)) ?? [];
  const now = Date.now();
  const expired = all.filter((r) => now - r.at >= EXPORT_TTL_MS);
  if (expired.length) await tx("readwrite", (s) => { for (const r of expired) s.delete(r.id); });
  return all.filter((r) => now - r.at < EXPORT_TTL_MS).sort((a, b) => b.at - a.at);
}

export function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = exportName(name);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
