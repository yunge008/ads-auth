// 店铺数据导出记录：文件上传私有桶 tts-exports，保留 24 小时，任何电脑登录后可再下载（负责人 2026-12-03 定存服务器）
// 上传走 Edge Function 发的签名上传链接，浏览器直传 Storage（不经函数，避免 150 秒/请求体上限）
import { invokeFn } from "@/lib/api";
import { supabase } from "@/integrations/supabase/client";

export type ExportLogItem = { site: string; state: "wait" | "run" | "done" | "err"; msg: string };
export type ExportFile = { name: string; path: string; size: number };
export type ExportRun = {
  id: string;
  created_at: string;
  expires_at: string;
  created_by: string | null;
  kind: string;
  sites: string[];
  period: string;
  log: ExportLogItem[];
  files: ExportFile[];
};

const BUCKET = "tts-exports";

/** 上传一次导出的全部文件并保存记录；返回上传失败的文件名（文件本身已在本机下载） */
export async function saveExportRun(run: { id: string; label: string; sites: string[]; period: string; log: ExportLogItem[] },
  files: Array<{ name: string; blob: Blob }>): Promise<string[]> {
  const ok: ExportFile[] = [], failed: string[] = [];
  for (const [idx, f] of files.entries()) {
    try {
      const u = await invokeFn<{ path: string; token: string }>("tts-export", { kind: "file_upload_url", run_id: run.id, name: f.name, idx });
      const { error } = await supabase.storage.from(BUCKET).uploadToSignedUrl(u.path, u.token, f.blob, { contentType: f.blob.type || "application/octet-stream" });
      if (error) throw error;
      ok.push({ name: f.name, path: u.path, size: f.blob.size });
    } catch (e) {
      failed.push(`${f.name}：${(e as Error).message}`);
    }
  }
  const log = failed.length ? [...run.log, ...failed.map((m) => ({ site: "上传", state: "err" as const, msg: m }))] : run.log;
  await invokeFn("tts-export", { kind: "runs_save", run_id: run.id, label: run.label, sites: run.sites, period: run.period, log, files: ok });
  return failed;
}

export async function listExportRuns(): Promise<ExportRun[]> {
  const r = await invokeFn<{ runs: ExportRun[] }>("tts-export", { kind: "runs_list" });
  return r.runs ?? [];
}

export async function downloadExportFile(run: ExportRun, f: ExportFile) {
  const r = await invokeFn<{ url: string }>("tts-export", { kind: "file_url", run_id: run.id, path: f.path, name: f.name });
  const a = document.createElement("a");
  a.href = r.url;
  a.download = f.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
