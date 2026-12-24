// 视频发布页 → 服务端路由 /api/public/hooks/video-post（只需 Publish，不用部署 Edge Function）
import { getAdminName, getPasscode } from "@/lib/api";
import { chunkRanges, type Account, type Job, type JobStatus, type Music, type Product, type Stat, type TagGroup } from "@/lib/video-post";

const URL_ = "/api/public/hooks/video-post";
const auth = () => ({ "x-admin-passcode": getPasscode(), "x-admin-name": encodeURIComponent(getAdminName()) });

async function read<T>(res: Response): Promise<T> {
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}
async function call<T = { ok: true }>(action: string, body: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
  return read<T>(await fetch(URL_, { method: "POST", headers: { "Content-Type": "application/json", ...auth() }, body: JSON.stringify({ action, ...body }), signal }));
}
async function put<T>(query: Record<string, string>, type: string, body: Blob, signal?: AbortSignal): Promise<T> {
  return read<T>(await fetch(`${URL_}?${new URLSearchParams(query)}`, { method: "PUT", headers: { "Content-Type": type, ...auth() }, body, signal }));
}

export type JobInput = {
  client_key: string; account_id: string; upload_id: string; mode: "now" | "schedule"; scheduled_at?: string; caption: string; product_id: string; product_title: string; product_image: string | null;
  anchor_title: string; duration_ms: number | null; cover_uri?: string; cover_ms?: number; thumb?: string; music_id?: string; music_title?: string; is_ai: boolean;
};

export const vpApi = {
  apps: () => call<{ apps: { code: string; name: string; ready: boolean }[] }>("apps"),
  authStart: (app: string) => call<{ url: string }>("auth_start", { app }),
  authFinish: (app: string, code: string, state: string) => call<{ username: string; warn: string }>("auth_finish", { app, code, state }),
  authStatus: (state: string) => call<{ status: "waiting" | "saving" | "done" | "failed" }>("auth_status", { state }),
  accounts: () => call<{ accounts: Account[] }>("accounts"),
  saveAccount: (id: string, daily_limit: number | null) => call("account_save", { id, daily_limit }),
  refreshAccount: (id: string) => call("account_refresh", { id }),
  disconnect: (id: string) => call("account_disconnect", { id }),
  products: (b: { account_id: string; page_token: string }) => call<{ products: Product[]; next: string | null; total: number | null }>("products", b),
  music: (b: { account_id: string; q: string; page_token: string; search_id: string }) => call<{ music: Music[]; next: string | null; search_id: string }>("music", b),
  jobs: (b: { group: string; account_id: string; from: string; to: string; q: string; page: number; size: number }) =>
    call<{ jobs: Job[]; total: number; counts: Record<string, number> }>("jobs", b),
  createJob: (b: JobInput) => call<{ id: string }>("job_create", b),
  syncJobs: (ids: string[]) => call<{ jobs: Job[] }>("job_sync", { ids }),
  stats: (ids: string[]) => call<{ stats: Record<string, Stat>; notes: string[] }>("job_stats", { ids }),
  updateJob: (id: string, caption: string, scheduled_at?: string) => call("job_update", { id, caption, scheduled_at }),
  cancelJob: (id: string) => call("job_cancel", { id }),
  publishJob: (id: string) => call<{ status: JobStatus }>("job_publish", { id }),
  resolveJob: (id: string, published: boolean) => call("job_resolve", { id, published }),
  tags: () => call<{ groups: TagGroup[] }>("tags"),
  saveTags: (g: { id?: string; name: string; tags: string[] }) => call("tag_save", g),
  deleteTags: (id: string) => call("tag_delete", { id }),
  cover: (accountId: string, img: Blob, signal?: AbortSignal) => put<{ cover_uri: string }>({ kind: "cover", account: accountId }, img.type, img, signal),
};

/** 分片上传；单片断网自动重试 2 次。onProgress 0–1 */
export async function uploadVideo(accountId: string, file: File, mime: string, onProgress: (p: number) => void, signal?: AbortSignal): Promise<string> {
  const { upload_id } = await call<{ upload_id: string }>("upload_init", { account_id: accountId, file_name: file.name, size: file.size, mime }, signal);
  const ranges = chunkRanges(file.size);
  let done = false;
  for (let i = 0; i < ranges.length; i++) {
    const [a, b] = ranges[i];
    for (let t = 0; ; t++) {
      try {
        done = (await put<{ done: boolean }>({ upload: upload_id, chunk: String(i + 1) }, mime, file.slice(a, b), signal)).done;
        break;
      } catch (e) {
        if (signal?.aborted || t >= 2) throw e;
        await new Promise((r) => setTimeout(r, 1500 * (t + 1)));
      }
    }
    onProgress(b / file.size);
  }
  if (!done) throw new Error("上传没有完成，重试一次");
  return upload_id;
}
